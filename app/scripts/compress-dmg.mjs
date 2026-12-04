// dmg-builder accepts UDRO. Apple's converter adds ULMO compression (macOS 10.15+).
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = fileURLToPath(new URL('../', import.meta.url))
const pkg = JSON.parse(await readFile(join(app, 'package.json')))
const output = join(app, 'dist/next')
const dmg = join(output, `${pkg.productName}-${pkg.version}-arm64.dmg`)
const temp = await mkdtemp(join(output, '.compress-'))
try {
  const compressed = join(temp, 'compressed.dmg')
  execFileSync('/usr/bin/hdiutil', ['convert', dmg, '-format', 'ULMO', '-o', compressed], { stdio: 'inherit' })
  execFileSync('/usr/bin/hdiutil', ['verify', compressed], { stdio: 'inherit' })
  await rename(compressed, dmg)
  console.log(dmg, (await stat(dmg)).size, 'bytes')
} finally {
  await rm(temp, { recursive: true, force: true })
}
