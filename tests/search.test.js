import test from 'node:test'
import assert from 'node:assert/strict'
import { Station } from '../station.js'
import { handle } from '../console/commands.js'

test('call-site search distinguishes actual hits, exclusions and uncertain misses', t => {
  const s = new Station()
  t.after(() => s.close())
  s.submit({
    op: 'configure', key: 'setup',
    racks: [
      { id: 'east', base: 50, floor: 20, step: 5, rank: 1 },
      { id: 'west', base: 50, floor: 48, step: 5, rank: 2 },
      { id: 'spur', base: 50, floor: 10, step: 5, rank: 3 }
    ]
  })
  s.submit({
    op: 'dispatch', key: 'run', window: 'w', after: null, request: 7,
    loss: [{ rack: 'spur', samples: [2] }]
  })
  const view = s.view()
  const trace = view.trace('w', 'east')
  const [tap, caller] = trace.flight.observations[1].frames
  const filter = { pc: tap.pc, parent: caller.pc }
  const data = handle(s, { op: 'search', filter }).data
  assert.equal(data.inspected, 3)
  assert.equal(data.excluded, 1)
  assert.deepEqual(data.unknown.map(x => x.rack), ['spur'])
  assert.equal(data.observed.length, 1)
  assert.equal(data.observed[0].hits[0].value, 5)
  assert.equal(data.observed[0].hits[0].caller, caller.pc)
  const outer = view.search({ pc: caller.pc, rack: 'west' })
  assert.equal(outer.inspected, 1)
  assert.equal(outer.observed[0].hits[0].depth, 1)
  const entry = trace.flight.observations[0].frames[0]
  const partial = view.search({ pc: entry.pc, rack: 'spur' })
  assert.equal(partial.observed[0].complete, false)
  assert.throws(() => view.search({ pc: tap.pc + 1 }), /ADDRESS/)
  assert.throws(() => view.search({ pc: 0 }), /outside/)
  assert.throws(() => view.search({ ...filter, parent: entry.pc }), /UNRELATED_CALL/)
  assert.throws(() => view.search({ pc: tap.pc, rack: 'gone' }), /NO_RACK/)
})
