import { canonical } from './journal.js'
import { Shift } from './shift.js'
import { digest } from '../plant/image.js'
import { object, requireThat, integer, id } from '../grid/contract.js'

const format = 'ridge-case-1'
const zero = '0'.repeat(64)

export function pack(snapshot) {
  return {
    format,
    position: snapshot.position,
    seal: snapshot.seal,
    records: snapshot.records
  }
}

function validateFlight(flight) {
  object(flight, ['flight', 'build', 'label', 'args', 'count',
    'observations', 'returned', 'register'])
  requireThat(typeof flight.flight === 'string' &&
    /^[0-9a-f-]{36}$/.test(flight.flight), 'CASE_FLIGHT', 'identity')
  requireThat(Array.isArray(flight.observations) && flight.observations.length <= 4,
    'CASE_SAMPLES', flight.flight)
  for (const sample of flight.observations) {
    object(sample, ['seq', 'site', 'value', 'register', 'frames'])
    requireThat(Array.isArray(sample.frames) && sample.frames.length <= 16,
      'CASE_STACK', flight.flight)
    for (const frame of sample.frames) object(frame, ['pc', 'fn', 'image'])
  }
}

function validateRow(row, position, previous) {
  object(row, ['position', 'seal', 'event'])
  requireThat(row.position === position, 'CASE_SEQUENCE', position)
  const event = row.event
  object(event, ['command', 'receipt'], ['flights'])
  if (event.command?.op === 'dispatch') {
    requireThat(Array.isArray(event.flights), 'CASE_DISPATCH', position)
    for (const pair of event.flights) {
      requireThat(Array.isArray(pair) && pair.length === 2, 'CASE_PAIR', position)
      id(pair[0])
      validateFlight(pair[1])
    }
  } else {
    requireThat(!Object.hasOwn(event, 'flights'), 'EXTRA_FLIGHT', position)
  }
  const expected = digest('ridge/v1\n' + position + '\n' + previous + '\n' + canonical(event))
  requireThat(row.seal === expected, 'CASE_SEAL', position)
  return expected
}

export function inspectCase(bundle, reference) {
  object(bundle, ['format', 'position', 'seal', 'records'])
  requireThat(bundle.format === format, 'CASE_FORMAT', bundle.format)
  requireThat(Array.isArray(bundle.records), 'CASE_RECORDS', 'expected array')
  integer(bundle.position, 0, Number.MAX_SAFE_INTEGER, 'position')
  requireThat(bundle.records.length === bundle.position, 'CASE_LENGTH', bundle.position)
  let previous = zero
  for (const [index, row] of bundle.records.entries()) {
    previous = validateRow(row, index + 1, previous)
  }
  requireThat(previous === bundle.seal, 'CASE_HEAD', bundle.position)
  if (reference !== undefined) {
    requireThat(reference === previous, 'CASE_REFERENCE', bundle.position)
  }
  const shift = new Shift(bundle.records)
  const overview = shift.overview()
  const evidence = shift.coverage()
  const exceptions = []
  for (const win of overview.windows) {
    const { plan, meter } = shift.window(win.window)
    const report = meter.report()
    for (const [i, row] of plan.rows.entries()) {
      const { flags } = report.rows[i]
      if (flags.length === 0) continue
      exceptions.push({
        window: win.window,
        rack: row.rack,
        flight: row.flight.flight,
        gaps: row.proof.gaps,
        issues: row.proof.issues,
        flags
      })
    }
  }
  return {
    position: bundle.position,
    seal: previous,
    pinned: reference !== undefined,
    overview,
    evidence,
    exceptions
  }
}
