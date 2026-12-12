import { requireThat } from './contract.js'

export class Readback {
  #plan
  #history = new Map()
  #closed = false
  #version = 1

  constructor(plan) {
    this.#plan = plan
    for (const row of plan.rows) this.#history.set(row.rack, new Map())
  }

  get version() {
    return this.#version
  }

  get closed() {
    return this.#closed
  }

  history(rack) {
    const revisions = this.#history.get(rack)
    requireThat(revisions, 'NO_RACK', rack)
    return [...revisions.values()].sort((a, b) => a.rev - b.rev)
  }

  accept(cmd) {
    const series = this.#history.get(cmd.rack)
    requireThat(series, 'NO_RACK', cmd.rack)
    const known = series.get(cmd.rev)
    if (known) {
      requireThat(known.watts === cmd.watts && known.quality === cmd.quality,
        'CONFLICTING_READING', cmd.rack)
      return 'known'
    }
    requireThat(!this.#closed, 'CLOSED', cmd.window)
    const latest = this.history(cmd.rack).at(-1)
    const { rev, watts, quality } = cmd
    series.set(rev, { rev, watts, quality })
    this.#version++
    return latest && latest.rev > rev ? 'historical' : 'current'
  }

  #assess(row) {
    const current = this.history(row.rack).at(-1) ?? null
    const observed = current ? row.base - current.watts : null
    const flags = []
    if (row.proof.status !== 'verified') flags.push('trace-' + row.proof.status)
    if (!current) flags.push('absent')
    if (current?.quality === 'suspect') flags.push('suspect')
    if (current && current.watts < row.lower) flags.push('below-envelope')
    if (current && current.watts > row.upper) flags.push('above-envelope')
    const qualified = flags.length === 0
    const credited = qualified ? Math.min(row.reduction, Math.max(0, observed)) : 0
    return {
      rack: row.rack,
      setpoint: row.setpoint,
      ordered: row.reduction,
      current,
      observed,
      flags,
      credited,
      variance: current ? current.watts - row.setpoint : null,
      unsupported: row.reduction - credited
    }
  }

  report() {
    const rows = this.#plan.rows.map(r => this.#assess(r))
    const outstanding = rows.filter(r => r.current === null).map(r => r.rack)
    const supported = rows.reduce((sum, r) => sum + r.credited, 0)
    const credited = Math.min(this.#plan.request, supported)
    const deficit = this.#plan.request - credited
    const disputed = rows.filter(r => r.flags.length).map(r => r.rack)
    let result = 'fulfilled'
    if (outstanding.length) result = 'waiting'
    else if (deficit) result = 'deficit'
    else if (disputed.length) result = 'qualified-with-exceptions'
    return {
      window: this.#plan.window,
      version: this.#version,
      closed: this.#closed,
      request: this.#plan.request,
      ordered: this.#plan.ordered,
      supported,
      credited,
      surplus: supported - credited,
      deficit,
      outstanding,
      disputed,
      result,
      rows
    }
  }

  close(cmd) {
    requireThat(!this.#closed, 'CLOSED', cmd.window)
    requireThat(this.#version === cmd.version, 'STALE_STATEMENT', cmd.window)
    const pending = this.report().outstanding
    requireThat(!pending.length, 'METER_PENDING', pending.join(','))
    this.#closed = true
    this.#version++
    return this.report()
  }
}

export function balance(statements) {
  const totals = {
    closed: 0, open: 0, settled: 0, provisional: 0,
    obligation: 0, deficit: 0, disputed: 0
  }
  for (const statement of statements) {
    if (statement.closed) {
      totals.closed++
      totals.settled += statement.credited
      totals.obligation += statement.request
      totals.deficit += statement.deficit
    } else {
      totals.open++
      totals.provisional += statement.credited
    }
    totals.disputed += statement.disputed.length
  }
  return totals
}
