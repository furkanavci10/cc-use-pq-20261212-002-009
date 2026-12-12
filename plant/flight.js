import { randomUUID } from 'node:crypto'
import { controller, digest } from './image.js'

export function readFrames(stack) {
  const frames = []
  const pattern = /wasm:\/\/wasm\/([0-9a-f]+):wasm-function\[(\d+)\]:0x([0-9a-f]+)/i
  for (const line of String(stack).split('\n')) {
    const match = pattern.exec(line)
    if (!match) {
      if (frames.length) break
      continue
    }
    frames.push({
      image: match[1],
      fn: Number(match[2]),
      pc: Number.parseInt(match[3], 16)
    })
  }
  return frames
}

export class Bench {
  #module
  #build
  #label

  constructor(label = 'ridge.1') {
    const image = controller(label)
    this.#module = new WebAssembly.Module(image)
    this.#build = digest(image)
    this.#label = label
  }

  run(args, missing = []) {
    if (!Array.isArray(args) || args.length !== 4 ||
        !args.every(v => Number.isInteger(v) && v >= 0 && v <= 1_000_000_000)) {
      throw new RangeError('expected four unsigned power values')
    }
    if (args[0] < args[1]) throw new RangeError('below protected floor')
    const silent = new Set(missing)
    const observations = []
    let count = 0
    let instance
    const tap = (site, value) => {
      const seq = ++count
      if (silent.has(seq)) return
      const frames = readFrames(new Error().stack)
      const cell = new DataView(instance.exports.state.buffer)
      observations.push({
        seq, site, value, frames,
        register: cell.getInt32(0, true)
      })
    }
    instance = new WebAssembly.Instance(this.#module, { plant: { tap } })
    const memory = new DataView(instance.exports.state.buffer)
    memory.setInt32(0, args[0], true)
    const returned = instance.exports.adjust(...args)
    return {
      flight: randomUUID(),
      build: this.#build,
      label: this.#label,
      args: [...args],
      count,
      observations,
      returned,
      register: memory.getInt32(0, true)
    }
  }
}
