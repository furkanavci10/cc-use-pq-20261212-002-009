import { requireThat } from '../grid/contract.js'

function constraint(row) {
  const result = {
    rack: row.rack,
    flight: row.flight.flight,
    requested: row.requested,
    awarded: row.awarded,
    carried: row.mandatory,
    refused: row.requested - row.awarded,
    evidence: row.proof.status
  }
  if (row.proof.status !== 'verified') {
    return { ...result, reason: 'unresolved', gaps: row.proof.gaps }
  }
  const [, boundary, decision, commit] = row.proof.timeline
  const reason = decision.action === 'limited' ? boundary.action : 'satisfied'
  return {
    ...result,
    reason,
    limit: boundary.value,
    boundaryPc: boundary.pc,
    decisionPc: decision.pc,
    commitPc: commit.pc
  }
}

function account(plan, meter) {
  const statement = meter.report()
  const physical = []
  const evidence = []
  const metering = []
  let recovered = 0
  let grossLoss = 0
  for (const [index, row] of plan.rows.entries()) {
    const reading = statement.rows[index]
    const source = constraint(row)
    if (source.refused) physical.push(source)
    if (row.previous < row.setpoint) recovered += row.setpoint - row.previous
    if (reading.unsupported === 0) continue
    const item = {
      rack: row.rack,
      flight: row.flight.flight,
      loss: reading.unsupported,
      flags: reading.flags,
      variance: reading.variance,
      rev: reading.current?.rev ?? null
    }
    grossLoss += item.loss
    if (row.proof.status !== 'verified') evidence.push(item)
    else metering.push(item)
  }
  const coveredByExcess = Math.min(plan.excess, grossLoss)
  const unsupported = grossLoss - coveredByExcess
  requireThat(plan.short + unsupported === statement.deficit,
    'UNBALANCED', plan.window)
  return {
    window: plan.window,
    closed: statement.closed,
    deficit: statement.deficit,
    unassigned: plan.short,
    unsupported,
    grossLoss,
    coveredByExcess,
    recovered,
    physical,
    evidence,
    metering
  }
}

function priorityPath(plan, rack) {
  const index = plan.rows.findIndex(r => r.rack === rack)
  requireThat(index !== -1, 'NO_RACK', rack)
  const ahead = plan.rows.slice(0, index).map(constraint)
  const subject = constraint(plan.rows[index])
  const taken = ahead.reduce((n, r) => n + r.awarded, 0)
  const uncertainty = ahead.filter(r => r.evidence !== 'verified').map(r => r.rack)
  const mandatory = plan.rows.filter(r => r.mandatory > 0).map(r => ({
    rack: r.rack, watts: r.mandatory, previous: r.previous
  }))
  return {
    position: index + 1,
    ahead,
    taken,
    uncertainty,
    mandatory,
    subject
  }
}

export function investigate(shift, window, rack) {
  const { plan, meter } = shift.window(window)
  const settlement = account(plan, meter)
  if (rack === undefined) return settlement
  const allocation = priorityPath(plan, rack)
  const lineage = []
  let cursor = plan
  let linked = true
  while (cursor) {
    const row = cursor.rows.find(r => r.rack === rack)
    const prior = cursor.after === null ? null : shift.window(cursor.after).plan
    const earlier = prior?.rows.find(r => r.rack === rack)
    requireThat((earlier?.setpoint ?? row.base) === row.previous,
      'DISCONTINUITY', cursor.window)
    const current = shift.window(cursor.window).meter.report()
    const reading = current.rows.find(r => r.rack === rack)
    if (row.proof.status !== 'verified') linked = false
    lineage.push({
      window: cursor.window,
      flight: row.flight.flight,
      previous: row.previous,
      setpoint: row.setpoint,
      contribution: reading.credited,
      observed: reading.current?.watts ?? null,
      closed: current.closed,
      lastAward: row.last,
      proof: row.proof.status,
      linked
    })
    cursor = prior
  }
  return {
    settlement,
    allocation,
    lineage,
    complete: linked && allocation.uncertainty.length === 0
  }
}
