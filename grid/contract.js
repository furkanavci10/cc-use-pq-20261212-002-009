export class StationError extends Error {
  constructor(code, detail) {
    super(code + ': ' + detail)
    this.code = code
  }
}

export function requireThat(condition, code, detail) {
  if (!condition) throw new StationError(code, detail)
}

export function object(value, required, optional = []) {
  requireThat(value !== null && typeof value === 'object' && !Array.isArray(value),
    'SHAPE', 'expected object')
  for (const key of required) {
    requireThat(Object.hasOwn(value, key), 'MISSING', key)
  }
  for (const key of Object.keys(value)) {
    requireThat(required.includes(key) || optional.includes(key), 'UNKNOWN', key)
  }
}

export function id(value) {
  requireThat(typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(value),
    'IDENTIFIER', String(value))
  return value
}

export function integer(value, low, high, name) {
  requireThat(Number.isSafeInteger(value) && value >= low && value <= high,
    'RANGE', name)
  return value
}

function array(data, max, name) {
  requireThat(Array.isArray(data) && data.length > 0 && data.length <= max,
    'SIZE', name)
}

function unique(values, name) {
  requireThat(new Set(values).size === values.length, 'DUPLICATE', name)
}

function fleet(cmd) {
  object(cmd, ['op', 'key', 'racks'])
  array(cmd.racks, 128, 'racks')
  for (const rack of cmd.racks) {
    object(rack, ['id', 'base', 'floor', 'step', 'rank'])
    id(rack.id)
    integer(rack.base, 1, 1_000_000, 'base')
    integer(rack.floor, 0, rack.base, 'floor')
    integer(rack.step, 1, rack.base, 'step')
    integer(rack.rank, 0, 255, 'rank')
  }
  unique(cmd.racks.map(r => r.id), 'rack')
}

function order(cmd) {
  object(cmd, ['op', 'key', 'window', 'after', 'request'], ['loss'])
  id(cmd.window)
  if (cmd.after !== null) id(cmd.after)
  integer(cmd.request, 0, 128_000_000, 'request')
  if (cmd.loss === undefined) return
  array(cmd.loss, 128, 'loss')
  for (const row of cmd.loss) {
    object(row, ['rack', 'samples'])
    id(row.rack)
    array(row.samples, 4, 'samples')
    for (const seq of row.samples) integer(seq, 1, 4, 'sample number')
    unique(row.samples, 'sample number')
  }
  unique(cmd.loss.map(item => item.rack), 'loss rack')
}

function reading(cmd) {
  object(cmd, ['op', 'key', 'window', 'rack', 'rev', 'watts', 'quality'])
  id(cmd.window)
  id(cmd.rack)
  integer(cmd.rev, 1, 1_000_000, 'revision')
  integer(cmd.watts, 0, 2_000_000, 'watts')
  requireThat(['good', 'suspect'].includes(cmd.quality), 'QUALITY', cmd.quality)
}

export function checkCommand(cmd) {
  object(cmd, ['op', 'key'], Object.keys(cmd ?? {}))
  id(cmd.key)
  switch (cmd.op) {
    case 'configure':
      return fleet(cmd)
    case 'dispatch':
      return order(cmd)
    case 'meter':
      return reading(cmd)
    case 'close':
      object(cmd, ['op', 'key', 'window', 'version'])
      id(cmd.window)
      integer(cmd.version, 1, Number.MAX_SAFE_INTEGER, 'version')
      return
    default:
      throw new StationError('OPERATION', String(cmd.op))
  }
}
