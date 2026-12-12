import { controller, digest } from '../plant/image.js'
import { decode, locate } from './decode.js'
import { predict } from './replay.js'

const meaning = new Map([
  [1, 'entry'], [2, 'floor'], [3, 'ramp'],
  [4, 'limited'], [5, 'requested'], [6, 'commit']
])

function compareFrames(sample, expected, model, images, flag) {
  const frames = sample.frames
  if (!Array.isArray(frames) || frames.length === 0) {
    flag('no-stack')
    return
  }
  if (frames.length !== expected.frames.length) flag('stack-depth')
  let target = 0
  for (const [level, frame] of frames.entries()) {
    const wanted = expected.frames[level]
    if (!frame || !Number.isSafeInteger(frame.pc)) {
      flag('bad-frame')
      continue
    }
    if (typeof frame.image !== 'string' || !/^[0-9a-f]+$/i.test(frame.image)) {
      flag('bad-image')
    } else {
      images.add(frame.image)
    }
    const found = locate(model, frame.pc)
    if (found.kind !== 'instruction') {
      flag(found.kind)
    } else if (found.fn !== frame.fn) {
      flag('wrong-function')
    } else if (found.op !== 'call' || found.arg !== target) {
      flag('not-call-edge')
    } else if (wanted?.pc !== frame.pc || wanted.fn !== frame.fn) {
      flag('wrong-path')
    }
    target = frame.fn
  }
}

export class Examiner {
  #model
  #id
  constructor(label = 'ridge.1') {
    const bytes = controller(label)
    this.#id = digest(bytes)
    this.#model = decode(bytes)
  }

  examine(record, args) {
    const model = this.#model
    const prediction = predict(model, args)
    const issues = []
    const images = new Set()
    const seen = new Set()
    const timeline = []
    const note = (code, seq = 0) => issues.push({ code, seq })
    if (record.build !== this.#id || record.label !== model.label) note('wrong-build')
    if (record.count !== prediction.events.length) note('wrong-count')
    if (!Array.isArray(record.args) || record.args.length !== args.length ||
        args.some((v, i) => record.args[i] !== v)) note('wrong-input')
    if (record.returned !== prediction.returned) note('return-disagrees')
    if (record.register !== prediction.register) note('register-disagrees')
    let last = 0
    for (const sample of record.observations) {
      const seq = sample?.seq
      if (!Number.isInteger(seq) || seq < 1 || seq > prediction.events.length) {
        note('bad-sequence')
        continue
      }
      if (seen.has(seq)) note('duplicate', seq)
      if (seq < last) note('reordered', seq)
      seen.add(seq)
      last = seq
      const expected = prediction.events[seq - 1]
      const flag = code => note(code, seq)
      if (sample.site !== expected.site) flag('wrong-site')
      if (sample.value !== expected.value) flag('wrong-value')
      if (sample.register !== expected.register) flag('wrong-cell')
      compareFrames(sample, expected, model, images, flag)
      timeline.push({
        seq,
        action: meaning.get(sample.site) ?? 'unknown',
        value: sample.value,
        pc: sample.frames?.[0]?.pc ?? null
      })
    }
    if (images.size > 1) note('mixed-images')
    const gaps = prediction.events.filter(e => !seen.has(e.seq)).map(e => e.seq)
    const status = issues.length ? 'conflict' : gaps.length ? 'partial' : 'verified'
    return { status, issues, gaps, timeline }
  }

  context(pc, radius = 2) {
    const found = locate(this.#model, pc)
    if (found.kind !== 'instruction') return found
    const { code } = this.#model.functions[found.fn]
    const index = code.findIndex(i => i.pc === pc)
    return {
      ...found,
      nearby: code.slice(Math.max(0, index - radius), index + radius + 1)
    }
  }
}

export function coverage(records, examiner = new Examiner()) {
  const calls = new Map()
  const counts = { verified: 0, partial: 0, conflict: 0 }
  for (const { flight, args } of records) {
    const review = examiner.examine(flight, args)
    counts[review.status]++
    if (review.status === 'conflict') continue
    for (const sample of flight.observations) {
      for (const { fn, pc } of sample.frames) {
        if (!calls.has(pc)) {
          calls.set(pc, { fn, pc, hits: 0, flights: new Set() })
        }
        const row = calls.get(pc)
        row.hits++
        row.flights.add(flight.flight)
      }
    }
  }
  return {
    counts,
    calls: [...calls.values()]
      .sort((a, b) => a.pc - b.pc)
      .map(row => ({ ...row, flights: row.flights.size }))
  }
}
