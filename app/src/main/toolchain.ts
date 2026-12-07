import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Settings, ToolKey, ToolRow } from '@shared/types'
import { envWithPath, findPathKey, splitCommand, which } from './env'

interface Options {
  resources?: string
  vendor: string
  home: string
  platform: NodeJS.Platform
  arch: string
}
type Manifest = { toolchainId: string; platforms?: Record<string, Record<string, { version: string }>> }

export function resolveToolchain(settings: Settings, base: NodeJS.ProcessEnv, o: Options) {
  const win = o.platform === 'win32'
  const p = win ? path.win32 : path.posix
  const target = o.platform + '-' + o.arch
  const root = [o.resources && p.join(o.resources, 'toolchain'), p.join(o.vendor, target)]
    .find((dir): dir is string => !!dir && existsSync(dir))
  let manifest: Manifest | undefined
  if (root) {
    try { manifest = JSON.parse(readFileSync(p.join(root, 'manifest.json'), 'utf8')) } catch { /* incomplete installation */ }
  }
  const versions = manifest?.platforms?.[target]
  const support = win ? base.LOCALAPPDATA || p.join(o.home, 'AppData', 'Local') : p.join(o.home, 'Library', 'Application Support')
  const tex = p.join(support, 'Scriptorium', 'TinyTeX')
  const texBin = p.join(tex, 'bin', win ? 'windows' : 'universal-darwin')
  const archive = root && p.join(root, 'TinyTeX.tar.gz')
  const core = root && p.join(root, win ? 'git/ucrt64/libexec/git-core' : 'git/libexec/git-core')
  const rows: ToolRow[] = []
  const find = (command: string) => which(command, base, o.platform)
  const texAvailable = !!(archive && existsSync(archive) && typeof manifest?.toolchainId === 'string' && manifest.toolchainId)
  function tool(key: ToolKey, label: string, name: string, bundled: string | undefined, version?: string): ToolRow {
    const setting = settings[key]?.trim()
    const choice = key === 'backendOverride' ? splitCommand(setting || '')[0] : setting
    let source: ToolRow['source'] = 'missing'
    let location = choice || ''
    if (choice) {
      const selected = find(key === 'texBin' ? p.join(choice, name) : choice)
      if (selected) {
        source = 'own'
        location = key === 'texBin' ? p.dirname(selected) : selected
      }
    } else if (bundled && (key === 'texBin' ? texAvailable : find(bundled))) {
      source = 'bundled'
      location = bundled
    } else {
      const system = find(name)
      if (system) {
        source = 'own'
        location = key === 'texBin' ? p.dirname(system) : system
      }
    }
    const row = { key, label, source, path: location, version, override: !!setting }
    rows.push(row)
    return row
  }
  const inRoot = (relative: string) => root && p.join(root, relative)
  const backend = tool('backendOverride', 'Backend', 'scriptorium', inRoot(win ? 'python/python.exe' : 'python/bin/python3'))
  // Quarto releases have shipped both a native Windows launcher and a .cmd launcher.
  const quartoExe = inRoot(win ? 'quarto/bin/quarto.exe' : 'quarto/bin/quarto')
  const quartoBundled = win && quartoExe && !find(quartoExe) ? inRoot('quarto/bin/quarto.cmd') : quartoExe
  const quarto = tool('quartoPath', 'Quarto', 'quarto', quartoBundled, versions?.quarto?.version)
  const latex = tool('texBin', 'LaTeX', win ? 'lualatex.exe' : 'lualatex', texBin, versions?.tinytex?.version)
  const uv = tool('uvPath', 'uv', 'uv', inRoot(win ? 'uv/uv.exe' : 'uv/uv'), versions?.uv?.version)
  const git = tool('gitPath', 'Git', 'git', inRoot(win ? 'git/cmd/git.exe' : 'git/bin/git'), versions?.git?.version)
  const lfs = tool('lfsPath', 'Git LFS', 'git-lfs', inRoot(win ? 'git/ucrt64/bin/git-lfs.exe' : 'git/libexec/git-core/git-lfs'), versions?.['git-lfs']?.version)
  // gh gets no PATH entry: an assistant's shell must not find it through the app (contract section 2).
  const gh = tool('ghPath', 'GitHub CLI', 'gh', inRoot(win ? 'gh/bin/gh.exe' : 'gh/bin/gh'), versions?.gh?.version)
  // Dedicated bundle directories precede general-purpose directories such as /usr/local/bin.
  // git-core also contains git, so it must follow the selected git frontend.
  const commands = [quarto, uv, git]
  const ordered = [...commands.filter(t => t.source === 'bundled'), ...commands.filter(t => t.source === 'own' && t.override)]
  const dirs = ordered.map(t => p.dirname(t.path))
  if (lfs.path && lfs.source !== 'missing') dirs.push(p.dirname(lfs.path))
  if (git.source === 'bundled' && core) dirs.push(core)
  if (win && latex.source === 'bundled') dirs.push(p.join(tex, 'tlpkg/tlperl/bin'))
  if (latex.path) dirs.push(latex.path)
  const inherited = (base[findPathKey(base, o.platform)] || '').split(p.delimiter)
  const searchPath = [...new Set([...dirs, ...inherited].filter(Boolean))].join(p.delimiter)
  const env = envWithPath(base, searchPath, o.platform)
  delete env.SCRIPTORIUM_TEX_BIN
  delete env.SCRIPTORIUM_TOOLCHAIN
  delete env.SCRIPTORIUM_GH
  if (root) {
    env.SCRIPTORIUM_TOOLCHAIN = root
    const python = inRoot(win ? 'python/python.exe' : 'python/bin/python3')!
    if (find(python)) env.SCRIPTORIUM_BUNDLED_PYTHON = python
    if (win) env.CLAUDE_CODE_GIT_BASH_PATH ??= p.join(root, 'git/bin/bash.exe')
  }
  if (git.source === 'bundled') env.GIT_EXEC_PATH = lfs.override && lfs.source === 'own' ? p.dirname(lfs.path) : core
  else if (git.path) delete env.GIT_EXEC_PATH
  if (gh.source !== 'missing') env.SCRIPTORIUM_GH = gh.path
  if (latex.path) env.SCRIPTORIUM_TEX_BIN = latex.path
  if (latex.source === 'bundled') env.SCRIPTORIUM_TEX_OWNED = '1'
  else delete env.SCRIPTORIUM_TEX_OWNED
  const args = splitCommand(settings.backendOverride.trim() || 'scriptorium')
  const argv = backend.source === 'bundled' ? [backend.path, '-I', '-B', '-m', 'scriptorium'] : [backend.path || args[0], ...args.slice(1)]
  const preparation = latex.source === 'bundled' && archive && manifest ? { archive, tex, id: manifest.toolchainId } : null
  return { rows, argv, env, quarto: quarto.path, uv: uv.path, preparation }
}
