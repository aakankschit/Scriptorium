/** Approval for a single tool call. We parse a small inspection-only grammar,
 * never a displayed title, a general shell program or a persistent grant. */
import path from 'node:path'
import { lstatSync, realpathSync } from 'node:fs'
import { readOnlyCommand } from './assistant'

function local(cwd: string, file: string): boolean {
  if (!file || /[\0\r\n]/.test(file) || file.split(path.sep).includes('..')) return false
  const rel = path.relative(cwd, path.resolve(cwd, file))
  if (path.isAbsolute(rel) || rel.split(path.sep).some((s) => s.startsWith('.') || s === 'node_modules')) return false
  try {
    const full = path.resolve(cwd, rel)
    const real = path.relative(realpathSync(cwd), realpathSync(full))
    return !path.isAbsolute(real) && !real.split(path.sep).some((s) => s.startsWith('.') || s === 'node_modules') &&
      !lstatSync(full).isSymbolicLink()
  } catch {
    return false
  }
}

function inspection(cwd: string, line: string): boolean {
  if (!line || /[^a-zA-Z0-9_./,:=+% @'"*?\-]/.test(line)) return false
  const parts = line.match(/"[^"]*"|'[^']*'|[^ "'\t]+/g) ?? []
  if (parts.join(' ') !== line.replace(/ +/g, ' ')) return false
  // Globs may only be literal search patterns, never expanded by the shell.
  if (parts.some((s, i) => /[*?]/.test(s) && (!/^['"]/.test(s) ||
    !(parts[0] === 'find' && ['-iname', '-name'].includes(parts[i - 1]))))) return false
  const [cmd, ...args] = parts.map((s) => s.replace(/^['"]|['"]$/g, ''))
  if (cmd === 'pwd') return !args.length
  if (cmd === 'git' || cmd === 'scriptorium') {
    // No arbitrary git flags, pager commands, output destinations or helper programs.
    if (cmd === 'scriptorium') return readOnlyCommand(line) && args.every((s) =>
      !s.includes('..') && !s.startsWith('/') && !s.includes('=') && (!s.startsWith('-') || s === '--json' || s === '--no-setup'))
    const [op, ...rest] = args
    const separator = rest.indexOf('--')
    if (separator >= 0 && (!['diff', 'log', 'ls-files', 'status'].includes(op) ||
      !rest.splice(separator).slice(1).every((s) => local(cwd, s)))) return false
    return ['status', 'log', 'diff', 'ls-files', 'branch'].includes(op) &&
      rest.every((s) => /^(-[sbp]+|-n\d+|--(?:short|oneline|stat|name-only|name-status|cached|staged|show-current|no-color|no-ext-diff|no-textconv))$/.test(s)) &&
      (op !== 'branch' || rest.every((s) => s === '--show-current'))
  }
  if (['python', 'python3', 'quarto', 'node'].includes(cmd)) return args.length === 1 && args[0] === '--version'
  const allowed: Record<string, RegExp> = {
    ls: /^-[lah1tSr]+$/, cat: /^-[nb]+$/, wc: /^-[cwlm]+$/, head: /^-(?:n)?\d+$/, tail: /^-(?:n)?\d+$/,
    grep: /^-[EinFwch]+$/, rg: /^(?:-[inFwcl]+|--files|--line-number|--fixed-strings|--no-heading|--count)$/,
    sed: /^-n$/, find: /^-(?:name|iname|type|maxdepth|print)$/,
  }
  if (!Object.hasOwn(allowed, cmd)) return false
  if (cmd === 'sed' && (args[0] !== '-n' || !/^\d+(,\d+)?p$/.test(args[1] ?? ''))) return false
  let pattern = ['rg', 'grep'].includes(cmd) && !args.includes('--files')
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg.startsWith('-')) {
      if (['head', 'tail'].includes(cmd) && arg === '-n' && /^\d+$/.test(args[i + 1])) { i++; continue }
      if (!allowed[cmd].test(arg)) return false
      if (cmd === 'find' && arg !== '-print') {
        const value = args[++i] ?? ''
        if (arg === '-type' ? !/^[fd]$/.test(value) : arg === '-maxdepth' ? !/^\d+$/.test(value) : !/^[a-zA-Z0-9_.*?-]+$/.test(value)) return false
      }
    } else if (pattern) pattern = false
    else if (cmd === 'sed' && i === 1) continue
    else if (!local(cwd, arg)) return false
  }
  return !pattern
}

export function inspectionCommand(cwd: string, command: string): boolean {
  if (/[\r\n\0]/.test(command)) return false
  return command.split(/&&|\|/).every((part) => inspection(cwd, part.trim()))
}

interface Request {
  kind?: string
  rawInput?: Record<string, unknown>
  content?: { type: string }[]
  locations?: { path: string }[]
}

export function geminiInspection(cwd: string, call: Request, auto: boolean): boolean {
  if (call.content?.some((part) => part.type === 'diff')) return false
  const raw = call.rawInput ?? {}
  const paths: unknown[] = (call.locations ?? []).map((l) => l.path)
  for (const key of ['path', 'file_path', 'filePath', 'absolute_path', 'AbsolutePath', 'directory', 'DirectoryPath', 'SearchPath', 'cwd', 'Cwd']) {
    if (key in raw) paths.push(raw[key])
  }
  if (paths.some((p) => typeof p !== 'string' || !local(cwd, p))) return false
  const command = raw.command ?? raw.CommandLine
  if (call.kind === 'execute') {
    if (typeof command !== 'string' || !command.trim() || ('command' in raw && 'CommandLine' in raw)) return false
    if (Object.keys(raw).some((key) => !['command', 'CommandLine', 'description', 'cwd', 'Cwd', 'WaitMsBeforeAsync', 'SafeToAutoRun', 'Description'].includes(key))) return false
    if (['cwd', 'Cwd'].some((key) => key in raw && path.resolve(cwd, String(raw[key])) !== path.resolve(cwd))) return false
    return inspectionCommand(cwd, command) && (auto || readOnlyCommand(command))
  }
  if (call.kind !== 'read' && call.kind !== 'search') return false
  if (command !== undefined || Object.keys(raw).some((key) => !/^(?:path|file_path|filePath|absolute_path|AbsolutePath|directory|DirectoryPath|SearchPath|cwd|Cwd|pattern|query|Query|start_line|end_line|StartLine|EndLine|offset|limit|CaseInsensitive|IsRegex|MatchPerLine|Includes|include|glob)$/.test(key))) return false
  for (const key of ['Includes', 'include', 'glob']) {
    if (!(key in raw)) continue
    const patterns = Array.isArray(raw[key]) ? raw[key] : [raw[key]]
    if (patterns.some((s) => typeof s !== 'string' || path.isAbsolute(s) || /(^|[\\/])\.|[\r\n\0]/.test(s))) return false
  }
  return paths.length > 0 || (call.kind === 'search' && [raw.pattern, raw.query, raw.Query].some((term) => typeof term === 'string' && term.trim()))
}
