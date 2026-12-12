import test from 'node:test'
import assert from 'node:assert/strict'
import { controller, digest } from '../plant/image.js'
import { Bench, readFrames } from '../plant/flight.js'
import { decode, locate } from '../evidence/decode.js'
import { predict } from '../evidence/replay.js'
import { Examiner, coverage } from '../evidence/verdict.js'

const bench = new Bench()
const examiner = new Examiner()
const model = decode(controller())
const args = [120, 70, 30, 42]

test('dynamic observations include the calling instruction, not its operand', () => {
  const flight = bench.run(args)
  assert.equal(flight.count, 4)
  assert.equal(flight.returned, 90)
  assert.equal(flight.register, 90)
  assert.equal(flight.build, digest(controller()))
  const [entry, limit, cut, commit] = flight.observations
  assert.deepEqual(limit.frames.map(f => f.fn), [1, 3])
  assert.deepEqual(cut.frames.map(f => f.fn), [2, 3])
  assert.equal(entry.frames.length, 1)
  assert.equal(commit.frames.length, 1)
  assert.equal(limit.value, 30)
  assert.equal(cut.value, 30)
  assert.equal(commit.register, 90)
  assert.equal(cut.register, 120)
  const [head, parent] = limit.frames
  assert.equal(locate(model, head.pc).arg, 0)
  assert.equal(locate(model, parent.pc).arg, 1)
  assert.equal(locate(model, head.pc + 1).kind, 'operand')
  assert.equal(locate(model, 0).kind, 'outside')
  assert.equal(examiner.context(head.pc).nearby[2].op, 'call')
  assert.equal(examiner.context(-1).kind, 'outside')
})

test('version labels relocate code without changing the power result', () => {
  const label = 'x'.repeat(140)
  const moved = new Bench(label).run(args)
  const old = bench.run(args)
  assert.equal(moved.register, old.register)
  assert.notEqual(moved.build, old.build)
  const local = new Examiner(label)
  const foreign = examiner.examine(moved, args)
  assert.equal(local.examine(moved, args).status, 'verified')
  assert.equal(foreign.status, 'conflict')
  assert(foreign.issues.some(row => row.code === 'wrong-build'))
  assert.notEqual(moved.observations[0].frames[0].pc, old.observations[0].frames[0].pc)
  assert.equal(decode(controller(label)).label, label)
  assert.throws(() => controller('../x'), /label/)
})

test('small exhaustive grid agrees with arithmetic and independently executed bytecode', () => {
  const branches = new Set()
  for (let base = 1; base <= 7; base++) {
    for (let floor = 0; floor <= base; floor++) {
      for (const ramp of [1, 3, 8]) {
        for (const want of [0, 1, 3, 7, 9]) {
          const input = [base, floor, ramp, want]
          const run = bench.run(input)
          const prediction = predict(model, input)
          const expected = base - Math.min(base - floor, ramp, want)
          assert.equal(run.returned, expected)
          assert.equal(prediction.register, expected)
          assert.equal(prediction.returned, expected)
          assert.equal(examiner.examine(run, input).status, 'verified')
          for (const sample of run.observations) {
            branches.add(sample.site)
            for (const f of sample.frames) assert(prediction.visited.includes(f.pc))
          }
        }
      }
    }
  }
  assert.deepEqual([...branches].sort(), [1, 2, 3, 4, 5, 6])
})

test('incomplete samples remain incomplete even with matching outputs', () => {
  const one = bench.run(args, [2])
  const none = bench.run(args, [1, 2, 3, 4])
  const a = examiner.examine(one, args)
  const b = examiner.examine(none, args)
  assert.deepEqual(a.gaps, [2])
  assert.deepEqual(a.timeline.map(t => t.seq), [1, 3, 4])
  assert.equal(b.status, 'partial')
  assert.deepEqual(b.timeline, [])
  assert.deepEqual(b.gaps, [1, 2, 3, 4])
  assert.equal(one.returned, none.returned)
  assert.notEqual(one.flight, none.flight)
})

test('wrong but real branch address is distinguished from malformed PC', () => {
  const copy = bench.run(args)
  const other = bench.run([120, 100, 30, 42])
  const target = copy.observations[1].frames[0]
  target.pc = other.observations[1].frames[0].pc
  const codes = () => examiner.examine(copy, args).issues.map(i => i.code)
  assert.deepEqual(codes(), ['wrong-path'])
  target.pc++
  assert.deepEqual(codes(), ['operand'])
  target.pc = 2
  assert.deepEqual(codes(), ['outside'])
  target.pc = copy.observations[0].frames[0].pc
  assert.deepEqual(codes(), ['wrong-function'])
})

test('cross-image, value and stack faults dominate a missing sample', () => {
  const flight = bench.run(args, [1])
  const limit = flight.observations[0]
  limit.frames[1].image += 'ab'
  limit.value++
  limit.register--
  flight.observations[1].frames.pop()
  flight.returned++
  flight.register--
  const report = examiner.examine(flight, args)
  assert.equal(report.status, 'conflict')
  assert.deepEqual(report.gaps, [1])
  assert.deepEqual(report.issues.map(i => i.code).sort(),
    ['mixed-images', 'return-disagrees', 'register-disagrees', 'stack-depth',
      'wrong-cell', 'wrong-value'].sort())
})

test('duplicated and reordered samples cannot increase coverage', () => {
  const bad = bench.run(args)
  bad.observations.reverse()
  bad.observations.push(bad.observations[0])
  const verdict = examiner.examine(bad, args)
  assert(verdict.issues.some(i => i.code === 'duplicate'))
  assert(verdict.issues.some(i => i.code === 'reordered'))
  const partial = bench.run(args, [3])
  const report = coverage([bad, partial].map(flight => ({ args, flight })))
  assert.deepEqual(report.counts, { verified: 0, partial: 1, conflict: 1 })
  assert.equal(report.calls.length, 4)
  assert(report.calls.every(c => c.hits === 1))
})

test('frame extraction stops at a host boundary', () => {
  const raw = [
    'Error', ' at capture (a.js:9:15)',
    ' at wasm://wasm/abc:wasm-function[12]:0x1a',
    ' at host (b.js:1:1)',
    ' at wasm://wasm/def:wasm-function[13]:0x2b'
  ].join('\n')
  assert.deepEqual(readFrames(raw), [{ image: 'abc', fn: 12, pc: 26 }])
  assert.deepEqual(readFrames('host only'), [])
})

test('a truncated or foreign binary cannot supply a code map', () => {
  const bytes = controller()
  for (const n of [1, 8, 23, bytes.length - 1]) {
    assert.throws(() => decode(bytes.subarray(0, n)))
  }
  const malformed = Buffer.from(bytes)
  malformed[8] = 11
  assert.throws(() => decode(malformed), /unsupported section/)
  const op = model.functions[1].code[0]
  malformed.set(bytes)
  malformed[op.pc] = 255
  assert.throws(() => decode(malformed), /unsupported instruction/)
  const overflow = Buffer.concat([bytes.subarray(0, 9), Buffer.alloc(6, 255)])
  assert.throws(() => decode(overflow), /LEB/)
})

test('invalid controls are rejected before conversion to i32', () => {
  assert.throws(() => bench.run([1, 2, 1, 0]), /floor/)
  assert.throws(() => bench.run([5, 1, 1, 2 ** 32]), /unsigned/)
  assert.throws(() => bench.run([1, 0, 0.5, 0]), /unsigned/)
  assert.throws(() => bench.run([1]), /unsigned/)
})
