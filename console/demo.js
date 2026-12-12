import { Station } from '../station.js'
import { inspectCase } from '../archive/case.js'
import { contrast } from '../evidence/contrast.js'

export function demonstration() {
  const station = new Station()
  try {
    station.submit({
      op: 'configure', key: 'setup',
      racks: [
        { id: 'air', base: 100, floor: 65, step: 40, rank: 0 },
        { id: 'lake', base: 120, floor: 40, step: 25, rank: 1 }
      ]
    })
    const first = station.submit({
      op: 'dispatch', key: 'dispatch1', after: null, window: 'noon', request: 60,
      loss: [{ rack: 'lake', samples: [2] }]
    })
    const meter = (rack, watts, rev) => station.submit({
      op: 'meter', key: rack + rev, rev, window: 'noon', rack, watts, quality: 'good'
    })
    meter('lake', 95, 1)
    const initial = meter('air', 72, 1)
    meter('air', 65, 2)
    const { version } = station.view().statement('noon')
    const final = station.submit({ op: 'close', window: 'noon', version, key: 'close1' })
    const second = station.submit({
      op: 'dispatch', key: 'dispatch2', after: 'noon', window: 'dusk', request: 10
    })
    const current = station.view()
    const change = contrast(current.trace('noon', 'air'), current.trace('dusk', 'air'))
    const audit = inspectCase(station.export(), current.seal)
    if (audit.evidence.counts.partial !== 1 || final.receipt.credited !== 35 ||
        second.receipt.ordered !== 10 || change.relation !== 'diverged') {
      throw new Error('inconsistent exercise')
    }
    return {
      first: first.receipt,
      correction: station.compare('noon', initial.position, final.position),
      settlement: final.receipt,
      next: second.receipt,
      change,
      audit
    }
  } finally {
    station.close()
  }
}
