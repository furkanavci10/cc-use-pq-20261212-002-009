import { isDeepStrictEqual } from 'node:util'
import { Examiner, coverage } from '../evidence/verdict.js'
import { checkCommand, requireThat } from '../grid/contract.js'
import { schedule, retrace, summarize } from '../grid/dispatch.js'
import { Readback, balance } from '../grid/meter.js'

export class Shift {
  #racks = null
  #head = null
  #windows = new Map()
  #examiner = new Examiner()
  #ids = new Set()

  constructor(records) {
    for (const { event, position } of records) {
      checkCommand(event.command)
      const restored = this.apply(event.command, null, event.flights)
      requireThat(isDeepStrictEqual(restored.receipt, event.receipt),
        'REPLAY_MISMATCH', position)
    }
  }

  window(name) {
    const entry = this.#windows.get(name)
    requireThat(entry, 'NO_WINDOW', name)
    return entry
  }

  #execute(command, bench, flights) {
    requireThat(this.#racks, 'UNCONFIGURED', command.window)
    requireThat(!this.#windows.has(command.window), 'WINDOW_EXISTS', command.window)
    let plan
    if (bench) {
      const run = (rack, args, lost) => bench.run(args, lost)
      plan = schedule(this.#racks, this.#head, command, run, this.#examiner)
    } else {
      requireThat(flights?.length === this.#racks.length, 'FLIGHT_COUNT', command.window)
      plan = retrace(this.#racks, this.#head, command, new Map(flights), this.#examiner)
    }
    for (const row of plan.rows) {
      const id = row.flight.flight
      requireThat(typeof id === 'string' && id.length && !this.#ids.has(id),
        'REUSED_FLIGHT', row.rack)
      this.#ids.add(id)
    }
    this.#head = plan
    this.#windows.set(plan.window, { plan, meter: new Readback(plan) })
    return {
      command,
      flights: plan.rows.map(r => [r.rack, r.flight]),
      receipt: summarize(plan)
    }
  }

  apply(command, bench, flights) {
    switch (command.op) {
      case 'configure':
        requireThat(!this.#racks, 'ALREADY_CONFIGURED', command.key)
        this.#racks = command.racks
        return {
          command,
          receipt: {
            size: this.#racks.length,
            capacity: this.#racks.reduce((sum, rack) => sum + rack.base, 0)
          }
        }
      case 'dispatch':
        return this.#execute(command, bench, flights)
      case 'meter': {
        const { meter } = this.window(command.window)
        const disposition = meter.accept(command)
        return {
          command,
          receipt: { disposition, version: meter.version, closed: meter.closed }
        }
      }
      case 'close': {
        const { meter } = this.window(command.window)
        return { command, receipt: meter.close(command) }
      }
      default:
        throw new Error('unknown journal operation')
    }
  }

  overview() {
    const statements = [...this.#windows.values()].map(w => w.meter.report())
    return {
      racks: this.#racks ?? [],
      head: this.#head?.window ?? null,
      totals: balance(statements),
      windows: statements.map(({ rows, ...rest }) => rest)
    }
  }

  trace(window, rack) {
    const { plan, meter } = this.window(window)
    const row = plan.rows.find(r => r.rack === rack)
    requireThat(row, 'NO_RACK', rack)
    const contexts = new Map()
    for (const observation of row.flight.observations) {
      for (const frame of observation.frames) {
        contexts.set(frame.pc, this.#examiner.context(frame.pc))
      }
    }
    return {
      window, ...row,
      instructions: [...contexts.values()],
      readings: meter.history(rack),
      assessment: meter.report().rows.find(r => r.rack === rack)
    }
  }

  coverage(window) {
    const plans = window ? [this.window(window)] : [...this.#windows.values()]
    return coverage(plans.flatMap(item => item.plan.rows), this.#examiner)
  }
}
