import { requireThat } from './contract.js'

function compare(a, b) {
  if (a.rank !== b.rank) return a.rank - b.rank
  if (a.last !== b.last) return a.last - b.last
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function envelope(rack, prior) {
  const previous = prior?.setpoint ?? rack.base
  const upper = Math.min(rack.base, previous + rack.step)
  const lower = Math.max(rack.floor, previous - rack.step)
  return {
    ...rack,
    last: prior?.last ?? 0,
    previous,
    upper,
    lower,
    mandatory: rack.base - upper
  }
}

function checkFlight(flight, rack, requested) {
  const setpoint = flight.returned
  requireThat(Number.isSafeInteger(setpoint) && setpoint === flight.register,
    'NO_COMMIT', rack.id)
  requireThat(setpoint >= rack.lower && setpoint <= rack.upper, 'ENVELOPE', rack.id)
  requireThat(setpoint === Math.max(rack.lower, rack.upper - requested),
    'DELIVERY', rack.id)
}

export function schedule(racks, prior, cmd, run, examiner) {
  requireThat(cmd.after === (prior?.window ?? null), 'STALE_HEAD', cmd.window)
  const history = new Map(prior?.rows.map(r => [r.rack, r]))
  const queue = racks.map(r => envelope(r, history.get(r.id))).sort(compare)
  const missing = new Map()
  for (const loss of cmd.loss ?? []) {
    requireThat(queue.some(r => r.id === loss.rack), 'NO_RACK', loss.rack)
    missing.set(loss.rack, loss.samples)
  }
  const ordinal = (prior?.ordinal ?? 0) + 1
  const held = queue.reduce((sum, r) => sum + r.mandatory, 0)
  let remaining = Math.max(0, cmd.request - held)
  const rows = []
  const flights = new Set()
  for (const rack of queue) {
    const spread = rack.upper - rack.previous + rack.step
    const args = [rack.upper, rack.floor, spread, remaining]
    const flight = run(rack.id, args, missing.get(rack.id) ?? [])
    checkFlight(flight, rack, remaining)
    requireThat(!flights.has(flight.flight), 'REUSED_FLIGHT', rack.id)
    flights.add(flight.flight)
    const proof = examiner.examine(flight, args)
    const setpoint = flight.returned
    const awarded = rack.upper - setpoint
    const reduction = rack.base - setpoint
    const last = awarded > 0 ? ordinal : rack.last
    rows.push({
      rack: rack.id,
      base: rack.base,
      previous: rack.previous,
      lower: rack.lower,
      upper: rack.upper,
      mandatory: rack.mandatory,
      requested: remaining,
      awarded,
      reduction,
      setpoint,
      last,
      args,
      flight,
      proof
    })
    remaining -= awarded
  }
  const ordered = rows.reduce((sum, row) => sum + row.reduction, 0)
  return {
    window: cmd.window,
    after: cmd.after,
    ordinal,
    request: cmd.request,
    held,
    ordered,
    excess: Math.max(0, ordered - cmd.request),
    short: remaining,
    rows
  }
}

export function summarize(plan) {
  const { rows, ...totals } = plan
  return {
    ...totals,
    racks: rows.map(row => ({
      id: row.rack,
      previous: row.previous,
      setpoint: row.setpoint,
      reduction: row.reduction,
      proof: row.proof.status,
      flight: row.flight.flight
    }))
  }
}

export function retrace(racks, prior, cmd, flights, examiner) {
  const used = new Set()
  const plan = schedule(racks, prior, cmd, rack => {
    const record = flights.get(rack)
    requireThat(record && !used.has(rack), 'MISSING_FLIGHT', rack)
    used.add(rack)
    return record
  }, examiner)
  requireThat(used.size === flights.size, 'EXTRA_FLIGHT', cmd.window)
  return plan
}
