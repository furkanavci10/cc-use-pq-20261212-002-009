import { contrast } from '../evidence/contrast.js'
import { StationError, integer, id, object, requireThat } from '../grid/contract.js'

function point(value) {
  return integer(value, 0, Number.MAX_SAFE_INTEGER, 'position')
}

function traceRef(value, view) {
  object(value, ['window', 'rack'])
  return view.trace(id(value.window), id(value.rack))
}

export function query(station, input) {
  const { op, at } = input
  if (at !== undefined) point(at)
  if (op === 'compare') {
    object(input, ['op', 'window', 'from'], ['at'])
    return station.compare(id(input.window), point(input.from), at)
  }
  if (op === 'export') {
    object(input, ['op'], ['at'])
    return station.export(at)
  }
  const view = station.view(at)
  const response = data => ({
    position: view.position,
    seal: view.seal,
    data
  })
  switch (op) {
    case 'overview':
    case 'journal':
      object(input, ['op'], ['at'])
      return response(view[op]())
    case 'statement':
    case 'order':
      object(input, ['op', 'window'], ['at'])
      return response(view[op](id(input.window)))
    case 'trace':
      object(input, ['op', 'window', 'rack'], ['at'])
      return response(view.trace(id(input.window), id(input.rack)))
    case 'search':
      object(input, ['op', 'filter'], ['at'])
      return response(view.search(input.filter))
    case 'inquiry':
      object(input, ['op', 'window'], ['at', 'rack'])
      if (input.rack !== undefined) id(input.rack)
      return response(view.inquiry(id(input.window), input.rack))
    case 'coverage':
      object(input, ['op'], ['window', 'at'])
      if (input.window !== undefined) id(input.window)
      return response(view.coverage(input.window))
    case 'contrast':
      object(input, ['op', 'left', 'right'], ['at'])
      return response(contrast(traceRef(input.left, view), traceRef(input.right, view)))
    default:
      throw new StationError('OPERATION', String(op))
  }
}

export function handle(station, input) {
  requireThat(input && typeof input === 'object', 'SHAPE', 'expected object')
  if (['dispatch', 'meter', 'configure', 'close'].includes(input.op)) {
    return station.submit(input)
  }
  return query(station, input)
}

export function failure(error) {
  if (error instanceof StationError) {
    return { code: error.code, message: error.message }
  }
  if (error instanceof SyntaxError) return { code: 'JSON', message: error.message }
  return { code: 'SYSTEM', message: error.message }
}
