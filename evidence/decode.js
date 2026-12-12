const names = new Map([
  [0x04, 'if'], [0x05, 'else'], [0x0b, 'end'],
  [0x10, 'call'], [0x20, 'get'], [0x21, 'set'],
  [0x36, 'store'], [0x41, 'const'], [0x48, 'lt'],
  [0x4a, 'gt'], [0x6b, 'sub']
])

class Cursor {
  constructor(bytes, start = 0, limit = bytes.length) {
    this.bytes = bytes
    this.pos = start
    this.limit = limit
  }

  get more() {
    return this.pos < this.limit
  }

  byte() {
    if (!this.more) throw new Error('unexpected end at ' + this.pos)
    return this.bytes[this.pos++]
  }

  leb(signed = false) {
    let value = 0
    for (let shift = 0; shift <= 28; shift += 7) {
      const b = this.byte()
      value += (b & 127) * 2 ** shift
      if (b & 128) continue
      if (signed && (b & 64)) value -= 2 ** (shift + 7)
      const min = signed ? -2147483648 : 0
      if (value < min || value > min + 4294967295) break
      return value
    }
    throw new Error('bad LEB at ' + this.pos)
  }

  block() {
    const length = this.leb()
    const start = this.pos
    this.pos += length
    if (this.pos > this.limit) throw new Error('section overrun')
    return new Cursor(this.bytes, start, this.pos)
  }

  string() {
    const data = this.block()
    return new TextDecoder('utf-8', { fatal: true })
      .decode(data.bytes.subarray(data.pos, data.limit))
  }

  repeat(read) {
    const count = this.leb()
    if (count > 4096) throw new Error('oversized vector')
    return Array.from({ length: count }, () => read(this))
  }

  expect(value) {
    if (this.byte() !== value) throw new Error('unexpected byte at ' + (this.pos - 1))
  }

  done() {
    if (this.more) throw new Error('trailing bytes at ' + this.pos)
  }
}

function instruction(reader) {
  const pc = reader.pos
  const opcode = reader.byte()
  const op = names.get(opcode)
  if (!op) throw new Error('unsupported instruction at ' + pc)
  const ins = { pc, op }
  if (['get', 'set', 'call'].includes(op)) ins.arg = reader.leb()
  if (op === 'const') ins.arg = reader.leb(true)
  if (op === 'store') {
    ins.alignment = reader.leb()
    ins.offset = reader.leb()
  }
  if (op === 'if') reader.expect(0x7f)
  ins.next = reader.pos
  return ins
}

function readBody(reader) {
  const start = reader.pos
  let locals = 0
  reader.repeat(r => {
    locals += r.leb()
    r.expect(0x7f)
  })
  if (locals > 64) throw new Error('excess locals')
  const code = []
  const open = []
  while (reader.more) {
    const ins = instruction(reader)
    const index = code.length
    code.push(ins)
    if (ins.op === 'if') open.push(ins)
    if (ins.op === 'else') {
      const branch = open.pop()
      if (branch?.op !== 'if') throw new Error('orphan else')
      branch.jump = index + 1
      open.push(ins)
    }
    if (ins.op !== 'end') continue
    if (!open.length) {
      reader.done()
      return { start, limit: reader.limit, locals, code }
    }
    const branch = open.pop()
    if (branch.op !== 'else') throw new Error('missing alternative')
    branch.jump = index + 1
  }
  throw new Error('unterminated function')
}

function signature(r) {
  r.expect(0x60)
  const i32 = c => c.expect(0x7f)
  const inputs = r.repeat(i32).length
  const outputs = r.repeat(i32).length
  if (outputs > 1) throw new Error('multiple returns unsupported')
  return { inputs, outputs }
}

function parseSection(id, r, model) {
  switch (id) {
    case 0:
      if (r.string() !== 'ridge') throw new Error('unknown build section')
      model.label = Buffer.from(r.bytes.subarray(r.pos, r.limit)).toString()
      r.pos = r.limit
      break
    case 1:
      model.types = r.repeat(signature)
      break
    case 2:
      model.imports = r.repeat(c => {
        const module = c.string()
        const field = c.string()
        c.expect(0)
        return { module, field, type: c.leb() }
      })
      break
    case 3:
      model.declarations = r.repeat(c => c.leb())
      break
    case 5:
      r.expect(1)
      r.expect(1)
      r.expect(1)
      r.expect(1)
      break
    case 7:
      model.exports = r.repeat(c => ({
        name: c.string(), kind: c.byte(), index: c.leb()
      }))
      break
    case 10:
      model.bodies = r.repeat(c => readBody(c.block()))
      break
    default:
      throw new Error('unsupported section ' + id)
  }
  r.done()
}

export function decode(bytes) {
  const r = new Cursor(bytes)
  for (const b of [0, 97, 115, 109, 1, 0, 0, 0]) r.expect(b)
  const model = {}
  const sections = new Set()
  while (r.more) {
    const id = r.byte()
    if (sections.has(id)) throw new Error('duplicate section')
    sections.add(id)
    parseSection(id, r.block(), model)
  }
  if (!WebAssembly.validate(bytes)) throw new Error('invalid controller')
  const [tap] = model.imports ?? []
  if (tap?.module !== 'plant' || tap.field !== 'tap' || model.imports.length !== 1) {
    throw new Error('unexpected imports')
  }
  const entry = model.exports?.find(e => e.name === 'adjust' && e.kind === 0)
  if (!entry || !model.label) throw new Error('missing entry or build')
  const functions = [model.types[tap.type]]
  const offsets = new Map()
  for (const [i, body] of model.bodies.entries()) {
    const fn = i + 1
    functions.push({ ...model.types[model.declarations[i]], ...body })
    for (const ins of body.code) offsets.set(ins.pc, { ...ins, fn })
  }
  return { functions, offsets, entry: entry.index, label: model.label }
}

export function locate(model, pc) {
  const exact = model.offsets.get(pc)
  if (exact) return { kind: 'instruction', ...exact }
  for (const ins of model.offsets.values()) {
    if (pc > ins.pc && pc < ins.next) {
      return { kind: 'operand', owner: ins.pc, fn: ins.fn }
    }
  }
  return { kind: 'outside' }
}
