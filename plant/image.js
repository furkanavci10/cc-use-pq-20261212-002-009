import { createHash } from 'node:crypto'

// Emit a small, fixed controller. Only the build label is variable.
function size(n) {
  const octets = []
  do {
    const group = n & 127
    n >>>= 7
    octets.push(n ? group | 128 : group)
  } while (n)
  return octets
}

function packet(bytes) {
  return [...size(bytes.length), ...bytes]
}

function name(text) {
  return packet([...Buffer.from(text)])
}

function section(id, ...entries) {
  return [id, ...packet([...size(entries.length), ...entries.flat()])]
}

const i32 = 0x7f
const end = 0x0b
const otherwise = 0x05
const branch = [0x04, i32]
const get = i => [0x20, i]
const set = i => [0x21, i]
const literal = i => [0x41, i]
const call = i => [0x10, i]
const sub = 0x6b
const lt = 0x48
const gt = 0x4a

function signature(inputs, outputs) {
  return [
    0x60, inputs, ...Array(inputs).fill(i32),
    outputs, ...Array(outputs).fill(i32)
  ]
}

function body(locals, code) {
  const decl = locals ? [1, locals, i32] : [0]
  return packet([...decl, ...code.flat(), end])
}

function observe(site, value) {
  return [...literal(site), ...value, ...call(0)]
}

// Return the maximum legal reduction, with the binding constraint as witness.
const allowance = body(1, [
  get(0), get(1), sub, set(3),
  get(3), get(2), lt, branch,
    observe(2, get(3)),
    get(3),
  otherwise,
    observe(3, get(2)),
    get(2),
  end
])

// A shared helper means the observation alone cannot identify its caller.
const choose = body(0, [
  get(0), get(1), gt, branch,
    observe(4, get(1)),
    get(1),
  otherwise,
    observe(5, get(0)),
    get(0),
  end
])

const dispatch = body(3, [
  observe(1, get(0)),
  get(0), get(1), get(2), call(1), set(4),
  get(3), get(4), call(2), set(5),
  get(0), get(5), sub, set(6),
  literal(0), get(6), [0x36, 2, 0],
  observe(6, get(6)),
  get(6)
])

export function controller(label = 'ridge.1') {
  if (typeof label !== 'string' || !/^[a-z0-9.-]{1,160}$/.test(label)) {
    throw new TypeError('invalid build label')
  }
  const bytes = Buffer.from([
    0, 97, 115, 109, 1, 0, 0, 0,
    0, ...packet([...name('ridge'), ...Buffer.from(label)]),
    ...section(1, signature(2, 0), signature(3, 1), signature(2, 1), signature(4, 1)),
    ...section(2, [...name('plant'), ...name('tap'), 0, 0]),
    ...section(3, [1], [2], [3]),
    ...section(5, [1, 1, 1]),
    ...section(7,
      [...name('adjust'), 0, 3],
      [...name('state'), 2, 0]),
    ...section(10, allowance, choose, dispatch)
  ])
  return bytes
}

export function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}
