import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { Station } from '../station.js'
import { inspectCase } from '../archive/case.js'
import { controller } from '../plant/image.js'

const setup = {
  op: 'configure', key: 'start',
  racks: [{ id: 'north', base: 200, floor: 80, step: 25, rank: 2 }]
}
const command = {
  op: 'dispatch', key: 'send', after: null, window: 'rain', request: 30
}

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ridge-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'audit.db')
}

function call(args, input = '') {
  return spawnSync(process.execPath, ['cli.js', ...args], { encoding: 'utf8', input })
}

function batch(...commands) {
  return commands.map(r => JSON.stringify(r)).join('\n') + '\n'
}

test('restart keeps the original flight and historical statement', t => {
  const path = temporary(t)
  const first = new Station(path)
  first.submit(setup)
  const saved = first.submit(command)
  const old = first.view().trace('rain', 'north')
  first.close()
  const second = new Station(path)
  t.after(() => second.close())
  assert.deepEqual(second.submit(command), saved)
  assert.deepEqual(second.view().trace('rain', 'north'), old)
  assert.equal(second.view(1).overview().head, null)
  const next = second.submit({ ...command, key: 'k', window: 'fog', after: 'rain' })
  assert.equal(next.receipt.racks[0].previous, 175)
  assert.equal(next.receipt.racks[0].setpoint, 170)
  assert.equal(second.view().journal().length, 3)
  assert.throws(() => second.view(4), /RANGE/)
  assert.throws(() => second.compare('rain', 3, 2), /BAD_INTERVAL/)
})

test('two independent writers cannot both append a successor to one head', async t => {
  const path = temporary(t)
  const s = new Station(path)
  s.submit(setup)
  s.close()
  function submit(window) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['cli.js', 'serve', path])
      let text = ''
      child.stdout.on('data', chunk => { text += chunk })
      child.on('error', reject)
      child.on('close', status => resolve({ status, row: JSON.parse(text) }))
      child.stdin.end(batch({ ...command, window, key: window }))
    })
  }
  const results = await Promise.all([submit('p'), submit('q')])
  const winner = results.find(r => r.status === 0)
  const loser = results.find(r => r.status === 1)
  assert.equal(winner.row.result.position, 2)
  assert.equal(loser.row.error.code, 'STALE_HEAD')
  const restored = new Station(path)
  assert.equal(restored.view().overview().head, winner.row.result.receipt.window)
  restored.close()
})

test('damage to an old record blocks even a historical inquiry and further writes', t => {
  const path = temporary(t)
  const s = new Station(path)
  s.submit(setup)
  s.submit(command)
  s.close()
  const db = new DatabaseSync(path)
  db.exec("UPDATE journal SET payload='{}' WHERE position=2")
  db.close()
  const damaged = new Station(path)
  t.after(() => damaged.close())
  assert.throws(() => damaged.view(1), /BAD_SEAL/)
  assert.throws(() => damaged.submit(setup), /BAD_SEAL/)
})

test('deleting the final entry is detectable via the checkpoint', t => {
  const path = temporary(t)
  const s = new Station(path)
  s.submit(setup)
  s.submit(command)
  s.close()
  const db = new DatabaseSync(path)
  db.exec('DELETE FROM journal WHERE position=2')
  db.close()
  const damaged = new Station(path)
  assert.throws(() => damaged.view(), /BROKEN_HEAD/)
  damaged.close()
})

test('portable case replays without access to the shift database', t => {
  const file = temporary(t) + '.json'
  const s = new Station()
  s.submit(setup)
  const saved = s.submit(command)
  const bundle = s.export()
  const initial = s.export(1)
  s.close()
  assert.equal(inspectCase(initial).overview.head, null)
  const result = inspectCase(bundle, saved.seal)
  assert.equal(result.pinned, true)
  assert.equal(result.overview.head, 'rain')
  assert.deepEqual(result.exceptions[0].flags, ['absent'])
  assert.throws(() => inspectCase(initial, saved.seal), /CASE_REFERENCE/)
  writeFileSync(file, JSON.stringify(bundle))
  const audited = call(['audit', file, saved.seal])
  assert.equal(audited.status, 0)
  assert.deepEqual(JSON.parse(audited.stdout), result)
  bundle.records[1].event.flights[0][1].observations[0].value++
  assert.throws(() => inspectCase(bundle), /CASE_SEAL/)
  bundle.records.pop()
  assert.throws(() => inspectCase(bundle), /CASE_LENGTH/)
})

test('CLI reports errors per line and continues without consuming an invalid key', t => {
  const path = temporary(t)
  const input = batch(setup) + 'not json\n' +
    batch({ ...command, request: -1 }, command, { op: 'inquiry', window: 'rain' })
  const proc = call(['serve', path], input)
  assert.equal(proc.status, 1)
  const rows = proc.stdout.trim().split('\n').map(s => JSON.parse(s))
  assert.equal(rows.length, 5)
  assert.equal(rows[1].error.code, 'JSON')
  assert.equal(rows[2].error.code, 'RANGE')
  assert.equal(rows[3].result.position, 2)
  assert.equal(rows[4].result.data.unassigned, 5)
  const more = call(['serve', path], batch(
    { op: 'order', window: 'rain' },
    { op: 'trace', window: 'rain', rack: 'north' },
    { op: 'coverage', at: 1 },
    { op: 'export' }
  ))
  assert.equal(more.status, 0)
  const [order, trace, coverage, record] = more.stdout.trim().split('\n').map(JSON.parse)
  assert.equal(order.result.data.ordered, 25)
  assert.equal(trace.result.data.proof.status, 'verified')
  assert.equal(coverage.result.data.calls.length, 0)
  assert.equal(inspectCase(record.result).position, 2)
})

test('image command exports the actual executable and refuses overwrite', t => {
  const file = temporary(t) + '.wasm'
  const proc = call(['image', file])
  assert.equal(proc.status, 0)
  assert.deepEqual(readFileSync(file), controller())
  assert.equal(call(['image', file]).status, 1)
})
