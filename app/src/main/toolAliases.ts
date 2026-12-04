import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ToolRow } from '@shared/types'
import { envWithPath, findPathKey, which } from './env'

/** Programs such as Copier and Quarto call other tools by name. If two chosen
 * installations share search directories, give each conflicting command its own
 * PATH entry. Keep each configuration immutable while an open paper uses it. */
export function applyToolAliases(rows: ToolRow[], env: NodeJS.ProcessEnv, cache: string) {
  const commands = { quartoPath: 'quarto', uvPath: 'uv', gitPath: 'git', lfsPath: 'git-lfs' } as const
  const aliases = rows.flatMap(row => {
    if (!(row.key in commands) || row.source === 'missing') return []
    const name = commands[row.key as keyof typeof commands]
    const found = which(name, env)
    if (found && path.relative(found, row.path) === '') return []
    return [{ name, file: row.path }]
  })
  if (!aliases.length) return env
  const key = createHash('sha256').update(JSON.stringify(aliases)).digest('hex')
  const dir = path.join(cache, 'tool-paths', key)
  mkdirSync(dir, { recursive: true })
  for (const { name, file } of aliases) {
    const alias = path.join(dir, name + (process.platform === 'win32' ? path.extname(file) : ''))
    if (existsSync(alias)) continue
    if (process.platform !== 'win32') {
      // Run the original script at its own path so it can locate sibling resources.
      const quoted = "'" + file.replaceAll("'", "'\\''") + "'"
      writeFileSync(alias, '#!/bin/sh\nexec ' + quoted + ' "$@"\n', { mode: 0o755 })
    } else {
      try { symlinkSync(file, alias, 'file') }
      catch (error) {
        // A standalone executable (uv / Git LFS) can also be hardlinked on NTFS
        // when Windows restricts creating symbolic links.
        if (name !== 'uv' && name !== 'git-lfs') throw error
        linkSync(file, alias)
      }
    }
  }
  const next = envWithPath(env, dir + path.delimiter + env[findPathKey(env)])
  if (aliases.some(a => a.name === 'git-lfs') && rows.some(r => r.key === 'lfsPath' && r.override)) next.GIT_EXEC_PATH = dir
  return next
}
