import { existsSync } from 'node:fs'
import path from 'node:path'

/** Claude Code's executable in the packaged app, where it sits outside the archive. */
export function bundledClaudePath(resourcesPath: string, platform = process.platform, arch = process.arch, exists: (file: string) => boolean = existsSync): string | undefined {
  const file = path.join(
    resourcesPath,
    'app.asar.unpacked',
    'node_modules',
    '@anthropic-ai',
    `claude-agent-sdk-${platform}-${arch}`,
    platform === 'win32' ? 'claude.exe' : 'claude',
  )
  return exists(file) ? file : undefined
}
