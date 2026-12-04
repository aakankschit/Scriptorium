import { accessSync, constants, statSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { envWithPath, findPathKey, resolveEnv, which } from '../src/main/env'

vi.mock('node:fs', { spy: true })

const files = new Set([
  'C:\\Program Files\\Tools\\quarto.exe',
  'C:\\Program Files\\Tools\\codex.cmd',
  'C:\\Program Files\\Tools\\activate.bat',
  'C:\\Program Files\\Tools\\exact',
  'C:\\Program Files\\Tools\\exact.exe',
  'C:\\Program Files\\Tools\\folder.exe',
  'C:\\Program Files\\Tools\\folder.cmd',
])
const directories = new Set(['C:\\Program Files\\Tools\\folder', 'C:\\Program Files\\Tools\\folder.exe'])
const winEnv = {
  Path: 'C:\\Missing;"C:\\Program Files\\Tools"',
  Pathext: '.exe;.cmd;.bat',
}

beforeEach(() => {
  const native = (candidate: unknown): string => String(candidate).replaceAll('/', '\\')
  vi.mocked(accessSync).mockImplementation((candidate) => {
    if (!files.has(native(candidate)) && !directories.has(native(candidate))) throw new Error('Not found')
  })
  vi.mocked(statSync).mockImplementation((candidate) => ({
    isFile: () => files.has(native(candidate)) && !directories.has(native(candidate)),
  }) as ReturnType<typeof statSync>)
})

describe('the Windows PATH', () => {
  it('resolves programs and shims in PATHEXT order', () => {
    expect(which('quarto', winEnv, 'win32')).toBe('C:\\Program Files\\Tools\\quarto.exe')
    expect(which('codex', winEnv, 'win32')).toBe('C:\\Program Files\\Tools\\codex.cmd')
    expect(which('activate', winEnv, 'win32')).toBe('C:\\Program Files\\Tools\\activate.bat')
    expect(accessSync).toHaveBeenCalledWith('C:\\Program Files\\Tools\\activate.bat', constants.F_OK)
  })

  it('checks exact files before PATHEXT and skips directories even when they have an extension', () => {
    expect(which('exact', winEnv, 'win32')).toBe('C:\\Program Files\\Tools\\exact')
    expect(which('folder', winEnv, 'win32')).toBe('C:\\Program Files\\Tools\\folder.cmd')
    expect(which('C:/Program Files/Tools/folder.exe', {}, 'win32')).toBeNull()
    expect(which('codex', { ...winEnv, PATHEXT: '.exe' }, 'win32')).toBeNull()
  })

  it('recognizes explicit paths with either separator and can append their PATHEXT', () => {
    expect(which('C:/Program Files/Tools/quarto.exe', {}, 'win32')).toBe('C:/Program Files/Tools/quarto.exe')
    expect(which('C:\\Program Files\\Tools\\codex', { PATHEXT: '.cmd' }, 'win32')).toBe('C:\\Program Files\\Tools\\codex.cmd')
    expect(which('C:/Missing/codex', winEnv, 'win32')).toBeNull()
  })

  it('supplies one PATH key to a child process and keeps the source environment intact', () => {
    const source = { PATH: 'C:\\first', Path: 'C:\\second', PaTh: 'C:\\third', OTHER: 'value' }
    expect(findPathKey({ Path: 'C:\\first' }, 'win32')).toBe('Path')
    expect(envWithPath(source, 'C:\\tools;C:\\first', 'win32')).toEqual({ PATH: 'C:\\tools;C:\\first', OTHER: 'value' })
    expect(envWithPath({ Path: 'C:\\first' }, 'C:\\tools', 'win32')).toEqual({ Path: 'C:\\tools' })
    expect(source).toEqual({ PATH: 'C:\\first', Path: 'C:\\second', PaTh: 'C:\\third', OTHER: 'value' })
    expect(envWithPath(source, '/bin', 'darwin')).toEqual({ ...source, PATH: '/bin' })
  })
})

it('isolates the child PATH from the login shell and conventional tool locations', async () => {
  vi.stubEnv('SCRIPTORIUM_NO_SYSTEM_TOOLS', '1')
  vi.stubEnv('PATH', '/host/tool/bin')
  try {
    const env = await resolveEnv()
    expect(env[findPathKey(env)]).toBe(process.platform === 'win32' ? (process.env.SystemRoot || 'C:\\Windows') + '\\System32' : '/usr/bin:/bin')
  } finally {
    vi.unstubAllEnvs()
  }
})
