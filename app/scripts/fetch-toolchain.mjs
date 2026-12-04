// Build on the target OS with Node 22. Set TOOLCHAIN_CACHE to reuse upstream archives.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const app = fileURLToPath(new URL('../', import.meta.url))
const vendor = join(app, 'vendor')
const platform = process.platform + '-' + process.arch
const manifest = JSON.parse(await readFile(join(app, 'toolchain.json')))
const pins = manifest.platforms[platform]
if (!pins) throw Error('Unsupported build platform ' + platform)
const windows = process.platform === 'win32'
const cache = resolve(process.env.TOOLCHAIN_CACHE || join(vendor, '.cache'))
await mkdir(cache, { recursive: true })
await mkdir(vendor, { recursive: true })
const stage = await mkdtemp(join(vendor, '.build-'))
const work = await mkdtemp(join(tmpdir(), 'scriptorium-build-'))
const output = join(vendor, platform)
const exists = path => access(path).then(() => true, () => false)
function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: 'inherit', ...options })
}
async function archive(pin) {
  const file = join(cache, decodeURIComponent(basename(new URL(pin.url).pathname)))
  const cached = await exists(file)
  const candidate = cached ? file : join(cache, '.download-' + randomUUID())
  try {
    if (!cached) {
      const response = await fetch(pin.url)
      if (!response.ok) throw Error(pin.url + ' HTTP ' + response.status)
      await pipeline(response.body, createWriteStream(candidate))
    }
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(candidate)) hash.update(bytes)
    if (hash.digest('hex') !== pin.sha256) throw Error('SHA-256 mismatch for ' + file)
    if (!cached) await rename(candidate, file)
    return file
  } finally {
    if (!cached) await rm(candidate, { force: true })
  }
}
try {
  if (await exists(output)) throw Error('Move the previous build aside first: ' + output)
  for (const [name, pin] of Object.entries(pins)) {
    const file = await archive(pin)
    const dest = name === 'tinytex' ? work : join(stage, name)
    await mkdir(dest, { recursive: true })
    const strip = name === 'python' || (name === 'uv' && !windows)
    run('tar', ['-xf', file, '-C', dest, ...(strip ? ['--strip-components', '1'] : [])])
  }
  const python = join(stage, 'python', windows ? 'python.exe' : 'bin/python3')
  const uv = join(stage, 'uv', windows ? 'uv.exe' : 'uv')
  const env = { ...process.env, UV_PYTHON_DOWNLOADS: 'never', UV_CACHE_DIR: join(work, 'uv-cache') }
  const cwd = resolve(app, '..')
  run(uv, ['build', '--python', python, '--wheel', '--out-dir', work], { cwd, env })
  const wheel = (await readdir(work)).find(f => f.endsWith('.whl'))
  const constraints = join(work, 'constraints.txt')
  run(uv, ['export', '--frozen', '--no-dev', '--extra', 'google', '--no-emit-project',
    '--no-hashes', '--output-file', constraints], { cwd, env, stdio: ['ignore', 'ignore', 'inherit'] })
  run(uv, ['pip', 'install', '--python', python, '--constraint', constraints,
    join(work, wheel) + '[google]'], { cwd, env })

  const texBin = join(work, 'TinyTeX/bin', windows ? 'windows' : 'universal-darwin')
  const texEnv = { ...process.env, HOME: work, USERPROFILE: work,
    PATH: texBin + (windows ? ';' + process.env.PATH : ':/usr/bin:/bin') }
  const tlArgs = ['--repository', manifest.texRepository, 'install', ...manifest.texPackages]
  if (windows) {
    // cmd must resolve tlmgr.bat; avoid embedding the build path in its command text.
    run('cmd.exe', ['/d', '/c', 'tlmgr.bat', ...tlArgs], { env: texEnv })
  } else {
    run(join(texBin, 'tlmgr'), tlArgs, { env: texEnv })
  }
  // The two publisher files the built-in Journal of Cheminformatics layout uses.
  const springer = await archive(manifest.springer)
  const local = join(work, 'TinyTeX/texmf-local')
  for (const [member, folder] of [
    ['sn-jnl.cls', 'tex/latex/springer'],
    ['bst/sn-basic.bst', 'bibtex/bst/springer'],
  ]) {
    const rel = 'sn-article-template/' + member
    run('tar', ['-xf', springer, '-C', work, rel])
    await mkdir(join(local, folder), { recursive: true })
    await copyFile(join(work, rel), join(local, folder, basename(member)))
  }
  if (windows) run('cmd.exe', ['/d', '/c', 'mktexlsr'], { env: texEnv })
  else run(join(texBin, 'mktexlsr'), [], { env: texEnv })
  run('tar', ['-czf', join(stage, 'TinyTeX.tar.gz'), '-C', work, 'TinyTeX'])
  await rename(stage, output)
  console.log(output)
} finally {
  await rm(stage, { recursive: true, force: true })
  await rm(work, { recursive: true, force: true })
}
