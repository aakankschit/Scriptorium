// Build on the target OS with Node 22. Set TOOLCHAIN_CACHE to reuse upstream archives.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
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
const output = join(vendor, platform)
const toolchainId = createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
// The TeX marker tracks upstream pins. Rebuild the installed wheel and notices when
// their local inputs change too (including dirty, unpublished backend changes).
const inputs = createHash('sha256').update(toolchainId)
async function fingerprint(path) {
  const entries = await readdir(path, { withFileTypes: true })
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const child = join(path, entry.name)
    if (entry.isDirectory() && entry.name !== '__pycache__') await fingerprint(child)
    if (entry.isFile() && !entry.name.endsWith('.pyc') && entry.name !== 'template.bundle') inputs.update(relative(app, child)).update(await readFile(child))
  }
}
await fingerprint(resolve(app, '../src/scriptorium'))
const filters = resolve(app, '../packaging/jinja2-ansible-filters')
await fingerprint(filters)
for (const file of ['../hatch_build.py', '../pyproject.toml', '../uv.lock', 'resources/THIRD-PARTY-NOTICES',
  'scripts/fetch-toolchain.mjs', 'scripts/check-installed.py', 'scripts/trim-python.py', 'scripts/toolchain-notices.py', 'scripts/uv-notices.py']) inputs.update(await readFile(join(app, file)))
const buildId = inputs.digest('hex')
const required = ['TinyTeX.tar.gz', 'THIRD-PARTY-NOTICES', ...(windows
  ? ['python/python.exe', 'quarto/bin/quarto.exe', 'uv/uv.exe', 'git/cmd/git.exe', 'git/bin/bash.exe', 'gh/bin/gh.exe']
  : ['python/bin/python3', 'quarto/bin/quarto', 'uv/uv', 'git/bin/git', 'gh/bin/gh'])]
const previous = await readFile(join(output, 'manifest.json'), 'utf8').then(JSON.parse).catch(() => ({}))
const exists = path => access(path).then(() => true, () => false)
function checkInstalled(root) {
  run(join(root, 'python', windows ? 'python.exe' : 'bin/python3'),
    ['-I', '-B', join(app, 'scripts/check-installed.py'), root, join(app, 'toolchain.json')])
}
if (previous.toolchainId === toolchainId && previous.buildId === buildId &&
    (await Promise.all(required.map(name => exists(join(output, name))))).every(Boolean)) {
  checkInstalled(output)
  console.log('Toolchain is current:', output)
  process.exit(0)
}
const stage = await mkdtemp(join(vendor, '.build-'))
const work = await mkdtemp(join(tmpdir(), 'scriptorium-build-'))
function run(command, args, options = {}) {
  execFileSync(command, args, { stdio: 'inherit', ...options })
}
async function archive(pin, { optional = false, dir = cache } = {}) {
  const name = decodeURIComponent(basename(new URL(pin.url).pathname))
  const file = join(dir, name === 'Cargo.lock' ? pin.sha256 + '-' + name : name)
  const cached = await exists(file)
  const candidate = cached ? file : join(dir, '.download-' + randomUUID())
  try {
    if (!cached) {
      try {
        const response = await fetch(pin.url, optional ? { signal: AbortSignal.timeout(30000) } : {})
        if (!response.ok) throw Error(pin.url + ' HTTP ' + response.status)
        await pipeline(response.body, createWriteStream(candidate))
      } catch (error) {
        if (!optional) throw error
        console.warn('Download unavailable:', error.message)
        return null
      }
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

// Both v0.4.0 installers already contain the two original Springer files. If
// the publisher is down, extract only those files from a verified release.
async function springerFiles() {
  const files = [
    ['sn-jnl.cls', 'tex/latex/springer'],
    ['bst/sn-basic.bst', 'bibtex/bst/springer'],
  ]
  const local = join(work, 'TinyTeX/texmf-local')
  const springer = await archive(manifest.springer, { optional: true })
  if (springer) {
    for (const [member, folder] of files) {
      const rel = 'sn-article-template/' + member
      run('tar', ['-xf', springer, '-C', work, rel])
      await mkdir(join(local, folder), { recursive: true })
      await copyFile(join(work, rel), join(local, folder, basename(member)))
    }
  } else {
    console.log('Recovering Springer files from Scriptorium v0.4.0')
    const installer = await archive(manifest.springer.fallback[platform], { dir: work })
    const members = files.map(([member, folder]) => 'TinyTeX/texmf-local/' + folder + '/' + basename(member))
    const extract = tex => run('tar', ['-xzf', tex, '-C', work, ...members])
    if (windows) {
      run('7z', ['e', '-y', '-o' + work, installer, 'app-64.7z', '-r'])
      run('7z', ['e', '-y', '-o' + work, join(work, 'app-64.7z'), 'TinyTeX.tar.gz', '-r'])
      extract(join(work, 'TinyTeX.tar.gz'))
    } else {
      const mount = join(work, 'release')
      await mkdir(mount)
      run('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, installer])
      try {
        extract(join(mount, 'Scriptorium.app/Contents/Resources/toolchain/TinyTeX.tar.gz'))
      } finally {
        run('hdiutil', ['detach', mount])
      }
    }
  }
  for (const [member, folder] of files) {
    const name = basename(member)
    const bytes = await readFile(join(local, folder, name))
    if (createHash('sha256').update(bytes).digest('hex') !== manifest.springer.files[name]) {
      throw Error('SHA-256 mismatch for ' + name)
    }
  }
}
try {
  for (const [name, pin] of Object.entries(pins)) {
    const file = await archive(pin)
    const dest = name === 'tinytex' ? work : join(stage, name)
    await mkdir(dest, { recursive: true })
    // The macOS gh archive wraps everything in one folder; the Windows one does not.
    const strip = name === 'python' || (name === 'uv' && !windows) || (name === 'gh' && !windows)
    if (windows && file.endsWith('.exe')) {
      run('7z', ['x', '-t7z', '-y', '-o' + dest, file])
      continue
    }
    run('tar', ['-xf', file, '-C', dest, ...(strip ? ['--strip-components', '1'] : [])])
  }
  const python = join(stage, 'python', windows ? 'python.exe' : 'bin/python3')
  const uv = join(stage, 'uv', windows ? 'uv.exe' : 'uv')
  const env = { ...process.env, UV_PYTHON: python, UV_PYTHON_DOWNLOADS: 'never', UV_CACHE_DIR: join(cache, 'uv-build-cache') }
  const cwd = resolve(app, '..')
  const gitBin = join(stage, 'git', windows ? 'cmd' : 'bin')
  env.PATH = gitBin + (windows ? ';' : ':') + process.env.PATH
  env.GIT_EXEC_PATH = join(stage, 'git', ...(windows ? ['ucrt64'] : []), 'libexec/git-core')
  run(uv, ['build', '--python', python, '--wheel', '--out-dir', work], { cwd, env })
  const wheel = (await readdir(work)).find(f => f.startsWith('scriptorium-') && f.endsWith('.whl'))
  run(uv, ['build', filters, '--python', python, '--wheel', '--out-dir', work], { cwd, env })
  const filterWheel = (await readdir(work)).find(f => f.startsWith('jinja2_ansible_filters-') && f.endsWith('.whl'))
  const constraints = join(work, 'constraints.txt')
  run(uv, ['export', '--locked', '--no-dev', '--extra', 'google', '--no-emit-project',
    '--no-emit-package', 'jinja2-ansible-filters', '--no-hashes', '--output-file', constraints], { cwd, env, stdio: ['ignore', 'ignore', 'inherit'] })
  // Install from the two built wheels and locked constraints. Project source
  // overrides apply to uv sync, while this installer is wheel-only.
  run(uv, ['pip', 'install', '--no-config', '--only-binary', ':all:', '--python', python, '--constraint', constraints,
    join(work, wheel) + '[google]', join(work, filterWheel)], { cwd, env })

  if (platform === 'darwin-arm64') await rm(join(stage, 'quarto/bin/tools/x86_64'), { recursive: true })
  run(python, ['-I', '-B', join(app, 'scripts/trim-python.py')])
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
  await springerFiles()
  if (windows) run('cmd.exe', ['/d', '/c', 'mktexlsr'], { env: texEnv })
  else run(join(texBin, 'mktexlsr'), [], { env: texEnv })
  run('tar', ['-czf', join(stage, 'TinyTeX.tar.gz'), '-C', work, 'TinyTeX'])
  run(python, ['-I', '-B', join(app, 'scripts/toolchain-notices.py'), stage, join(work, 'TinyTeX'), platform, join(cache, 'tex-docs')])
  run(python, ['-I', '-B', join(app, 'scripts/uv-notices.py'), uv, await archive(manifest.uvCargoLock),
    join(cache, 'crates'), join(stage, 'THIRD-PARTY-NOTICES')])
  await writeFile(join(stage, 'manifest.json'), JSON.stringify({ ...manifest, toolchainId, buildId }, null, 2) + '\n')
  checkInstalled(stage)
  const backup = join(vendor, '.previous-' + randomUUID())
  const replace = await exists(output)
  if (replace) await rename(output, backup)
  try {
    await rename(stage, output)
  } catch (error) {
    if (replace) await rename(backup, output)
    throw error
  }
  if (replace) await rm(backup, { recursive: true, force: true })
  console.log(output)
} finally {
  await rm(stage, { recursive: true, force: true })
  await rm(work, { recursive: true, force: true })
}
