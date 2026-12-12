import test from 'node:test'
import assert from 'node:assert/strict'
import { Station } from '../station.js'
import { handle } from '../console/commands.js'
import { contrast } from '../evidence/contrast.js'
import { demonstration } from '../console/demo.js'

const racks = [
  { id: 'a', base: 100, floor: 30, step: 20, rank: 1 },
  { id: 'b', base: 100, floor: 85, step: 20, rank: 1 },
  { id: 'c', base: 50, floor: 0, step: 50, rank: 5 }
]

function open(t, fleet = racks) {
  const station = new Station()
  t.after(() => station.close())
  station.submit({ op: 'configure', key: 'install', racks: fleet })
  return station
}

function order(window, after, request, loss) {
  const cmd = { op: 'dispatch', key: window, window, after, request }
  if (loss) cmd.loss = loss
  return cmd
}

function read(window, rack, rev, watts, quality = 'good') {
  return { op: 'meter', key: window + rack + rev, rack, rev, watts, window, quality }
}

test('a missing ramp observation denies credit without reallocating real power', t => {
  const s = open(t)
  const cmd = order('first', null, 50, [{ rack: 'a', samples: [2] }])
  const run = s.submit(cmd)
  assert.deepEqual(run.receipt.racks.map(r => r.reduction), [20, 15, 15])
  assert.deepEqual(run.receipt.racks.map(r => r.proof), ['partial', 'verified', 'verified'])
  assert.equal(run.receipt.short, 0)
  for (const row of run.receipt.racks) s.submit(read('first', row.id, 1, row.setpoint))
  const view = s.view()
  const statement = view.statement('first')
  assert.equal(statement.credited, 30)
  assert.deepEqual(statement.disputed, ['a'])
  assert.equal(statement.deficit, 20)
  assert.equal(view.trace('first', 'a').proof.timeline.length, 3)
  const inquiry = view.inquiry('first', 'c')
  assert.equal(inquiry.allocation.taken, 35)
  assert.deepEqual(inquiry.allocation.uncertainty, ['a'])
  assert.equal(inquiry.complete, false)
  assert.equal(inquiry.settlement.evidence[0].loss, 20)
  assert.equal(inquiry.settlement.physical[0].reason, 'unresolved')
  assert.equal(inquiry.settlement.physical[1].reason, 'floor')
  assert.equal(view.coverage().counts.partial, 1)
  assert.deepEqual(s.submit(cmd), run)
  assert.equal(s.view().position, 5)
})

test('same-rank allocation rotates and later readings never change issued setpoints', t => {
  const s = open(t)
  s.submit(order('dawn', null, 10))
  const noon = s.submit(order('noon', 'dawn', 12))
  assert.deepEqual(noon.receipt.racks.map(r => r.id), ['b', 'a', 'c'])
  assert.deepEqual(noon.receipt.racks.map(r => r.reduction), [12, 0, 0])
  s.submit(read('dawn', 'a', 1, 98))
  assert.deepEqual(s.view().order('noon'), noon.receipt)
  const dusk = s.submit(order('dusk', 'noon', 5))
  assert.equal(dusk.receipt.racks[0].id, 'a')
  const { lineage } = s.view().inquiry('dusk', 'a')
  assert.deepEqual(lineage.map(r => r.setpoint), [95, 100, 90])
  assert.deepEqual(lineage.map(r => r.contribution), [0, 0, 2])
  assert.equal(lineage[2].observed, 98)
})

test('recovery is rate limited even after the target goes to zero', t => {
  const s = open(t, [racks[0]])
  s.submit(order('one', null, 50))
  s.submit(order('two', 'one', 60))
  const three = s.submit(order('three', 'two', 0))
  assert.equal(three.receipt.held, 20)
  assert.equal(three.receipt.excess, 20)
  assert.equal(three.receipt.ordered, 20)
  assert.equal(three.receipt.short, 0)
  const insight = s.view().inquiry('three', 'a')
  assert.equal(insight.settlement.coveredByExcess, 20)
  assert.equal(insight.settlement.deficit, 0)
  assert.equal(insight.settlement.recovered, 20)
  assert.equal(insight.allocation.mandatory[0].watts, 20)
  s.submit(read('three', 'a', 1, 80))
  const report = s.view().statement('three')
  assert.equal(report.surplus, 20)
  assert.equal(report.credited, 0)
  const four = s.submit(order('four', 'three', 0))
  assert.equal(four.receipt.racks[0].setpoint, 100)
})

test('readback revisions, frozen views, stale close and terminal settlement', t => {
  const s = open(t, [racks[0]])
  s.submit(order('peak', null, 25))
  const close = { op: 'close', key: 'seal', window: 'peak', version: 1 }
  assert.throws(() => s.submit(close), /METER_PENDING/)
  const latest = read('peak', 'a', 3, 84)
  s.submit(latest)
  const early = s.view()
  assert.equal(early.statement('peak').credited, 16)
  const missing = s.submit(read('peak', 'a', 1, 82))
  assert.equal(missing.receipt.disposition, 'historical')
  assert.equal(s.view().statement('peak').credited, 16)
  const same = s.submit({ ...latest, key: 'resend' })
  assert.equal(same.receipt.disposition, 'known')
  assert.equal(same.receipt.version, 3)
  assert.throws(() => s.submit({ ...latest, key: 'other', watts: 90 }), /CONFLICTING/)
  s.submit(read('peak', 'a', 4, 80, 'suspect'))
  assert.equal(s.view().statement('peak').credited, 0)
  assert.equal(early.statement('peak').credited, 16)
  assert.throws(() => s.submit({ ...close, version: 3 }), /STALE_STATEMENT/)
  s.submit(read('peak', 'a', 5, 80))
  const sealed = s.submit({ ...close, version: 5 })
  assert.equal(sealed.receipt.deficit, 5)
  assert.equal(sealed.receipt.closed, true)
  assert.throws(() => s.submit(read('peak', 'a', 6, 82)), /CLOSED/)
  assert.equal(s.view().overview().totals.settled, 20)
  assert.equal(s.view().overview().totals.provisional, 0)
  assert.equal(s.view(early.position).statement('peak').credited, 16)
  const diff = s.compare('peak', early.position)
  assert.equal(diff.changes.length, 1)
  assert.equal(diff.changes[0].change, 4)
  assert.equal(diff.actions.length, 5)
  assert.deepEqual(s.view().trace('peak', 'a').readings.map(r => r.rev), [1, 3, 4, 5])
})

test('meter outside the commanded envelope is not proof of overdelivery', t => {
  const s = open(t)
  s.submit(order('peak', null, 10))
  s.submit(read('peak', 'a', 1, 70))
  s.submit(read('peak', 'b', 1, 110))
  s.submit(read('peak', 'c', 1, 35))
  const statement = s.view().statement('peak')
  assert.deepEqual(statement.rows[0].flags, ['below-envelope'])
  assert.deepEqual(statement.rows[1].flags, ['above-envelope'])
  assert.equal(statement.rows[2].observed, 15)
  assert.equal(statement.rows[2].credited, 0)
  assert.equal(statement.credited, 0)
  s.submit(read('peak', 'a', 2, 81))
  const fixed = s.view().statement('peak')
  assert.equal(fixed.credited, 10)
  assert.equal(fixed.result, 'qualified-with-exceptions')
})

test('identical output does not imply an identical branch', t => {
  const s = open(t, [racks[0]])
  s.submit(order('x', null, 20))
  s.submit(order('reset', 'x', 0))
  s.submit(order('y', 'reset', 21))
  const view = s.view()
  const report = contrast(view.trace('x', 'a'), view.trace('y', 'a'))
  assert.equal(report.sameSetpoint, true)
  assert.equal(report.relation, 'diverged')
  assert.equal(report.firstObserved.kind, 'branch')
  assert.equal(report.commonPrefix, 2)
  assert.equal(report.firstObserved.seq, 3)
  assert.equal(report.inputChanges[0].key, 'requested')
  const identical = contrast(view.trace('x', 'a'), view.trace('x', 'a'))
  assert.equal(identical.relation, 'identical-observations')
})

test('gaps before divergence prevent definitive first attribution', t => {
  const s = open(t, [racks[0]])
  s.submit(order('x', null, 5, [{ rack: 'a', samples: [1] }]))
  s.submit(order('y', 'x', 10))
  const left = { window: 'x', rack: 'a' }
  const right = { window: 'y', rack: 'a' }
  const report = handle(s, { op: 'contrast', left, right }).data
  assert.equal(report.relation, 'earlier-unknown')
  assert.equal(report.commonPrefix, 0)
  const same = handle(s, { op: 'contrast', left, right: left }).data
  assert.equal(same.relation, 'insufficient')
  assert.equal(same.firstObserved, null)
})

test('invalid orders leave no partial window and may reuse rejected keys', t => {
  const s = open(t)
  const bad = [
    [order('w', 'other', 5), /STALE_HEAD/],
    [order('w', null, -1), /RANGE/],
    [order('w', null, 1, [{ rack: 'x', samples: [1] }]), /NO_RACK/],
    [order('w', null, 1, [{ rack: 'a', samples: [1, 1] }]), /DUPLICATE/],
    [{ ...order('w', null, 0), watts: 3 }, /UNKNOWN/],
    [read('w', 'a', 1, 10), /NO_WINDOW/],
    [read('w', 'a', 0, 10), /RANGE/],
    [read('w', 'a', 1, 10, 'maybe'), /QUALITY/]
  ]
  for (const [cmd, issue] of bad) assert.throws(() => s.submit(cmd), issue)
  assert.equal(s.view().position, 1)
  const receipt = s.submit(order('w', null, 200))
  assert.equal(receipt.receipt.short, 115)
  assert.throws(() => s.submit(order('w', null, 201)), /KEY_CONFLICT/)
  assert.throws(() => s.submit({ ...order('w', 'w', 5), key: 'next' }), /WINDOW_EXISTS/)
  assert.equal(s.view().position, 2)
})

test('demo checks a corrected reading and a distinguishable missing witness', () => {
  const data = demonstration()
  assert.equal(data.correction.changes[0].change, 7)
  assert.equal(data.audit.pinned, true)
  assert.equal(data.settlement.deficit, 25)
  assert.equal(data.audit.evidence.counts.verified, 3)
  assert.deepEqual(data.audit.exceptions[0].gaps, [2])
})
