// Independent interpreter for the controller's integer subset.
// Its predicted events never replace actual observations.
export function predict(model, args) {
  let register = args[0]
  let fuel = 4096
  const events = []
  const calls = []
  const visited = []

  function invoke(fn, input) {
    const routine = model.functions[fn]
    if (!routine || routine.inputs !== input.length) throw new Error('call signature')
    if (calls.length > 32) throw new Error('call depth')
    if (fn === 0) {
      events.push({
        seq: events.length + 1,
        site: input[0],
        value: input[1],
        frames: calls.slice().reverse(),
        register
      })
      return
    }

    const locals = [...input, ...Array(routine.locals).fill(0)]
    const stack = []
    function pop() {
      if (!stack.length) throw new Error('operand underflow')
      return stack.pop()
    }
    let index = 0
    while (index < routine.code.length) {
      if (--fuel < 0) throw new Error('instruction budget')
      const ins = routine.code[index++]
      const { pc, op, arg } = ins
      visited.push(pc)
      switch (op) {
        case 'const':
          stack.push(arg)
          break
        case 'get':
          stack.push(locals[arg])
          break
        case 'set':
          locals[arg] = pop()
          break
        case 'if':
          if (pop() === 0) index = ins.jump
          break
        case 'else':
          index = ins.jump
          break
        case 'end':
          break
        case 'sub': {
          const right = pop()
          stack.push((pop() - right) | 0)
          break
        }
        case 'lt': {
          const right = pop()
          stack.push(Number(pop() < right))
          break
        }
        case 'gt': {
          const right = pop()
          stack.push(Number(pop() > right))
          break
        }
        case 'store': {
          const value = pop()
          if (pop() + ins.offset !== 0) throw new Error('unexpected register')
          register = value
          break
        }
        case 'call': {
          const target = model.functions[arg]
          const start = stack.length - target.inputs
          if (start < 0) throw new Error('missing arguments')
          calls.push({ pc, fn })
          const value = invoke(arg, stack.splice(start))
          calls.pop()
          if (target.outputs) stack.push(value)
          break
        }
        default:
          throw new Error('unhandled instruction')
      }
    }
    if (stack.length !== routine.outputs) throw new Error('return arity')
    return stack[0]
  }

  const returned = invoke(model.entry, args)
  return { events, returned, register, visited }
}
