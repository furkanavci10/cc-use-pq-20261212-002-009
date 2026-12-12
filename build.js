import { readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { controller, digest } from './plant/image.js'
import { decode } from './evidence/decode.js'

for (const file of readdirSync('.', { recursive: true })) {
  if (!file.endsWith('.js') || file.includes('node_modules')) continue
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' })
}
const bytes = controller()
const compiled = new WebAssembly.Module(bytes)
const model = decode(bytes)
console.log({
  digest: digest(bytes),
  length: bytes.length,
  exports: WebAssembly.Module.exports(compiled),
  instructions: model.offsets.size
})
