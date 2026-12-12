import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { Station } from './station.js'
import { controller } from './plant/image.js'
import { inspectCase } from './archive/case.js'
import { handle, failure } from './console/commands.js'
import { demonstration } from './console/demo.js'

async function write(value) {
  if (!process.stdout.write(JSON.stringify(value) + '\n')) {
    await once(process.stdout, 'drain')
  }
}

async function serve(file) {
  const station = new Station(file)
  const stream = createInterface({ input: process.stdin, crlfDelay: Infinity })
  let number = 0
  try {
    for await (const line of stream) {
      number++
      if (!line.trim()) continue
      let result
      try {
        result = handle(station, JSON.parse(line))
      } catch (error) {
        process.exitCode = 1
        await write({ line: number, error: failure(error) })
        continue
      }
      await write({ line: number, result })
    }
  } finally {
    stream.close()
    station.close()
  }
}

async function main(args) {
  const [action, path, reference] = args
  if (action === 'demo' && args.length === 1) return write(demonstration())
  if (action === 'serve' && args.length === 2) return serve(path)
  if (action === 'image' && args.length === 2) {
    writeFileSync(path, controller(), { flag: 'wx' })
    return
  }
  if (action === 'audit' && [2, 3].includes(args.length)) {
    const data = readFileSync(path, 'utf8')
    return write(inspectCase(JSON.parse(data), reference))
  }
  throw new Error('use demo | serve FILE | image FILE | audit FILE [SEAL]')
}

main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify(failure(error)))
  process.exitCode = 1
})
