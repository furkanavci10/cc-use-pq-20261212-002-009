import { requireThat } from '../grid/contract.js'

function compareSample(left, right) {
  if (!left || !right) return 'unknown'
  if (left.site !== right.site) return 'branch'
  if (left.value !== right.value) return 'value'
  if (left.register !== right.register) return 'register'
  if (left.frames.length !== right.frames.length) return 'depth'
  for (const [i, frame] of left.frames.entries()) {
    const other = right.frames[i]
    if (other.fn !== frame.fn || other.pc !== frame.pc) return 'edge'
  }
  return 'same'
}

function spot(sample) {
  if (!sample) return null
  return {
    value: sample.value,
    register: sample.register,
    site: sample.site,
    chain: sample.frames.map(f => [f.fn, f.pc])
  }
}

function inputChanges(left, right) {
  const keys = ['upper', 'floor', 'downwardRange', 'requested']
  const changes = []
  for (const [i, key] of keys.entries()) {
    if (left.args[i] === right.args[i]) continue
    changes.push({ key, left: left.args[i], right: right.args[i] })
  }
  return changes
}

export function contrast(left, right) {
  requireThat(left.flight.build === right.flight.build, 'INCOMPARABLE', 'build')
  for (const item of [left, right]) {
    requireThat(item.proof.status !== 'conflict', 'INCOMPARABLE', item.rack)
  }
  const a = new Map(left.flight.observations.map(s => [s.seq, s]))
  const b = new Map(right.flight.observations.map(s => [s.seq, s]))
  const changes = []
  let first = null
  let prefix = 0
  const count = Math.max(left.flight.count, right.flight.count)
  for (let seq = 1; seq <= count; seq++) {
    const l = a.get(seq)
    const r = b.get(seq)
    const kind = compareSample(l, r)
    if (kind === 'same') {
      if (prefix === seq - 1) prefix++
      continue
    }
    const row = { seq, kind, left: spot(l), right: spot(r) }
    if (first === null && kind !== 'unknown') first = row
    changes.push(row)
  }
  let relation = 'identical-observations'
  if (first) {
    relation = first.seq === prefix + 1 ? 'diverged' : 'earlier-unknown'
  } else if (prefix !== count) {
    relation = 'insufficient'
  }
  return {
    relation,
    left: left.flight.flight,
    right: right.flight.flight,
    commonPrefix: prefix,
    firstObserved: first,
    inputChanges: inputChanges(left, right),
    sameSetpoint: left.setpoint === right.setpoint,
    sameCredit: left.assessment.credited === right.assessment.credited,
    changes
  }
}
