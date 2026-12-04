import { accessSync, existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/main/settings'
import { resolveToolchain } from '../src/main/toolchain'

vi.mock('node:fs', { spy: true })

describe.each(['darwin', 'win32'] as const)('%s toolchain', platform => {
  const win = platform === 'win32'
  const p = win ? path.win32 : path.posix
  const root = win ? 'C:\\Build Folder' : '/Build Folder'
  const arch = win ? 'x64' : 'arm64'
  const options = { platform, arch, home: p.join(root, 'home'), resources: p.join(root, 'resources'), vendor: p.join(root, 'vendor') }
  const system = p.join(root, 'system')
  const base = win ? { Path: system, PATHEXT: '.exe;.cmd', LOCALAPPDATA: p.join(root, 'local') } : { PATH: system }
  const bundle = p.join(options.resources, 'toolchain')
  const vendor = p.join(options.vendor, platform + '-' + arch)
  const python = win ? 'python/python.exe' : 'python/bin/python3'
  const git = win ? 'git/cmd/git.exe' : 'git/bin/git'
  const core = win ? 'git/ucrt64/libexec/git-core' : 'git/libexec/git-core'
  const exe = (name: string) => name + (win ? '.exe' : '')

  function fakeTree(dir: string | null) {
    const files = new Set(['scriptorium', 'quarto', 'git', 'git-lfs', 'lualatex', 'uv'].map(name => p.join(system, exe(name))))
    if (dir) {
      for (const file of [python, git, 'uv/' + exe('uv'), 'quarto/bin/' + exe('quarto'), (win ? 'git/ucrt64/bin' : core) + '/' + exe('git-lfs'), 'TinyTeX.tar.gz']) files.add(p.join(dir, file))
    }
    vi.mocked(existsSync).mockImplementation(file => String(file) === dir || files.has(String(file)))
    vi.mocked(accessSync).mockImplementation(file => { if (!files.has(String(file))) throw new Error('absent') })
    vi.mocked(statSync).mockImplementation(file => ({ isFile: () => files.has(String(file)) }) as ReturnType<typeof statSync>)
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ toolchainId: 'build-01' }))
  }
  it.each([bundle, vendor])('uses the supplied tree in %s ahead of installed tools', dir => {
    fakeTree(dir)
    const tools = resolveToolchain(DEFAULT_SETTINGS, base, options)
    expect(tools.argv).toEqual([p.join(dir, python), '-I', '-B', '-m', 'scriptorium'])
    expect(tools.rows.map(r => r.source)).toEqual(Array(6).fill('bundled'))
    expect(tools.env.SCRIPTORIUM_TOOLCHAIN).toBe(dir)
    expect(tools.env.SCRIPTORIUM_BUNDLED_PYTHON).toBe(p.join(dir, python))
    if (win) {
      expect(tools.env.CLAUDE_CODE_GIT_BASH_PATH).toBe(p.join(dir, 'git/bin/bash.exe'))
      expect(resolveToolchain(DEFAULT_SETTINGS, { ...base, CLAUDE_CODE_GIT_BASH_PATH: 'custom' }, options).env.CLAUDE_CODE_GIT_BASH_PATH).toBe('custom')
    }
    expect(tools.env.GIT_EXEC_PATH).toBe(p.join(dir, core))
    expect(tools.env.SCRIPTORIUM_TEX_OWNED).toBe('1')
    const tex = p.join(win ? base.LOCALAPPDATA! : p.join(options.home, 'Library', 'Application Support'), 'Scriptorium', 'TinyTeX')
    expect(tools.preparation).toEqual({ id: 'build-01', archive: p.join(dir, 'TinyTeX.tar.gz'), tex })
    expect(tools.env.SCRIPTORIUM_TEX_BIN).toBe(p.join(tex, 'bin', win ? 'windows' : 'universal-darwin'))
    expect((tools.env[win ? 'Path' : 'PATH'] || '').split(p.delimiter)).toEqual([
      p.join(dir, 'quarto/bin'), p.join(dir, 'uv'), p.dirname(p.join(dir, git)), ...(win ? [p.join(dir, 'git/ucrt64/bin')] : []), p.join(dir, core),
      ...(win ? [p.join(tex, 'tlpkg/tlperl/bin')] : []), tools.env.SCRIPTORIUM_TEX_BIN, system,
    ])
  })
  it('preserves explicit backend argv, a custom Quarto and a user-owned TeX', () => {
    fakeTree(bundle)
    const tools = resolveToolchain({ ...DEFAULT_SETTINGS, backendOverride: 'scriptorium --verbose', quartoPath: p.join(system, exe('quarto')), texBin: system }, base, options)
    expect(tools.argv).toEqual([p.join(system, exe('scriptorium')), '--verbose'])
    expect(tools.quarto).toBe(p.join(system, exe('quarto')))
    expect(tools.preparation).toBeNull()
    expect(tools.env.SCRIPTORIUM_TEX_BIN).toBe(system)
    expect(tools.env.SCRIPTORIUM_TEX_OWNED).toBeUndefined()
  })
  it('uses the contributor PATH without a payload', () => {
    fakeTree(null)
    const tools = resolveToolchain(DEFAULT_SETTINGS, base, options)
    expect(tools.rows.every(row => row.source === 'own')).toBe(true)
    expect(tools.env.SCRIPTORIUM_TOOLCHAIN).toBeUndefined()
    expect(tools.preparation).toBeNull()
  })
})
