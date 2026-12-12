import { search } from './evidence/search.js'
import { investigate } from './evidence/inquiry.js'
import { pack } from './archive/case.js'
import { Journal } from './archive/journal.js'
import { Shift } from './archive/shift.js'
import { Bench } from './plant/flight.js'
import { checkCommand, requireThat } from './grid/contract.js'
import { summarize } from './grid/dispatch.js'

export class Station {
  #journal
  #bench = new Bench()

  constructor(file = ':memory:') {
    this.#journal = new Journal(file)
  }

  submit(command) {
    checkCommand(command)
    const row = this.#journal.transact(command, snapshot => {
      const shift = new Shift(snapshot.records)
      return shift.apply(command, this.#bench)
    })
    return {
      position: row.position,
      seal: row.seal,
      receipt: row.event.receipt
    }
  }

  export(position) {
    return pack(this.#journal.snapshot(position))
  }

  view(position) {
    const snapshot = this.#journal.snapshot(position)
    const shift = new Shift(snapshot.records)
    return {
      position: snapshot.position,
      seal: snapshot.seal,
      overview: () => shift.overview(),
      order: window => summarize(shift.window(window).plan),
      statement: window => shift.window(window).meter.report(),
      trace: (window, rack) => shift.trace(window, rack),
      inquiry: (window, rack) => investigate(shift, window, rack),
      search: filter => search(shift, filter),
      coverage: window => shift.coverage(window),
      journal: () => snapshot.records.map(({ position, seal, event }) => ({
        position, seal, command: event.command
      }))
    }
  }

  compare(window, from, to) {
    const snapshot = this.#journal.snapshot(to)
    requireThat(Number.isSafeInteger(from) && from > 0 && from <= snapshot.position,
      'BAD_INTERVAL', from)
    const early = new Shift(snapshot.records.slice(0, from))
    const late = new Shift(snapshot.records)
    const before = early.window(window).meter.report()
    const after = late.window(window).meter.report()
    const changes = []
    for (const [index, oldRow] of before.rows.entries()) {
      const newRow = after.rows[index]
      if (oldRow.current?.rev === newRow.current?.rev) continue
      changes.push({
        rack: oldRow.rack,
        before: oldRow,
        after: newRow,
        change: newRow.credited - oldRow.credited
      })
    }
    const actions = snapshot.records.slice(from)
      .filter(row => row.event.command.window === window)
      .map(({ position, event }) => ({ position, command: event.command }))
    return {
      window,
      from,
      to: snapshot.position,
      before: { credited: before.credited, closed: before.closed },
      after: { credited: after.credited, closed: after.closed },
      changes,
      actions
    }
  }

  close() {
    this.#journal.close()
  }
}
