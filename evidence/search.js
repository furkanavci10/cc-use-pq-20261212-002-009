import { Examiner } from './verdict.js'
import { id, integer, requireThat, object } from '../grid/contract.js'

function matches(frame, pc, parent, index, frames) {
  if (frame.pc !== pc) return false
  if (parent === undefined) return true
  return frames[index + 1]?.pc === parent
}

function collect(row, pc, parent) {
  const hits = []
  for (const sample of row.flight.observations) {
    const { frames, seq, site, value, register } = sample
    const depth = frames.findIndex((f, i) => matches(f, pc, parent, i, frames))
    if (depth === -1) continue
    hits.push({
      seq, site, value, register, depth,
      fn: frames[depth].fn,
      caller: frames[depth + 1]?.pc ?? null
    })
  }
  return hits
}

function checkCall(examiner, pc) {
  integer(pc, 0, 0xffffffff, 'pc')
  const site = examiner.context(pc)
  requireThat(site.kind === 'instruction', 'ADDRESS', site.kind)
  requireThat(site.op === 'call', 'NOT_CALL', pc)
  return site
}

export function search(shift, options) {
  object(options, ['pc'], ['parent', 'rack', 'window'])
  const { pc, parent, rack, window } = options
  const examiner = new Examiner()
  const site = checkCall(examiner, pc)
  if (parent !== undefined) {
    const caller = checkCall(examiner, parent)
    requireThat(caller.arg === site.fn, 'UNRELATED_CALL', parent)
  }
  const fleet = shift.overview()
  if (rack !== undefined) {
    id(rack)
    requireThat(fleet.racks.some(r => r.id === rack), 'NO_RACK', rack)
  }
  const windows = window === undefined ? fleet.windows.map(r => r.window) : [id(window)]
  const observed = []
  const unknown = []
  let excluded = 0
  let inspected = 0
  for (const key of windows) {
    const { plan, meter } = shift.window(key)
    const report = meter.report()
    for (const [i, row] of plan.rows.entries()) {
      if (rack !== undefined && row.rack !== rack) continue
      inspected++
      const identity = {
        window: key,
        rack: row.rack,
        flight: row.flight.flight
      }
      if (row.proof.status === 'conflict') {
        unknown.push({ ...identity, issues: row.proof.issues })
        continue
      }
      const hits = collect(row, pc, parent)
      if (hits.length) {
        observed.push({
          ...identity,
          hits,
          complete: row.proof.status === 'verified',
          credited: report.rows[i].credited,
          closed: report.closed
        })
      } else if (row.proof.gaps.length) {
        unknown.push({ ...identity, gaps: row.proof.gaps })
      } else {
        excluded++
      }
    }
  }
  return {
    site,
    inspected,
    observed,
    unknown,
    excluded
  }
}
