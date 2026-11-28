import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildCmdLine, execTool, killProcessTree, needsCmdShim, quoteCmdArg, spawnTool } from '../src/main/proc'

vi.mock('node:child_process', { spy: true })

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(spawn).mockReset()
  vi.mocked(execFile).mockReset()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function fakeChild(pid?: number) {
  const events = new EventEmitter()
  return Object.assign(events, { pid, kill: vi.fn(), exitCode: null, signalCode: null }) as unknown as ChildProcess
}

describe('Windows batch shims', () => {
  it('recognizes cmd and bat files on Windows only', () => {
    expect(needsCmdShim('C:\\Program Files\\Quarto\\bin\\quarto.CMD', 'win32')).toBe(true)
    expect(needsCmdShim('setup.bat', 'win32')).toBe(true)
    expect(needsCmdShim('setup.exe', 'win32')).toBe(false)
    expect(needsCmdShim('setup.cmd', 'darwin')).toBe(false)
  })

  it('quotes empty args, whitespace, metacharacters, and trailing backslashes', () => {
    expect(quoteCmdArg('')).toBe('""')
    expect(quoteCmdArg('a & b | c < d > e ^ f')).toBe('"a & b | c < d > e ^ f"')
    expect(quoteCmdArg('C:\\one two\\')).toBe('"C:\\one two\\\\"')
    expect(quoteCmdArg('a" & b')).toBe('"a"" & b"')
    expect(quoteCmdArg('%PATH%')).toBe('"%SCRIPTORIUM_CMD_PERCENT%PATH%SCRIPTORIUM_CMD_PERCENT%"')
    expect(() => quoteCmdArg('first\nsecond')).toThrow('line break')
    expect(buildCmdLine('C:/Program Files/Tools/launch.cmd', ['two words', '']))
      .toBe('""C:\\Program Files\\Tools\\launch.cmd" "two words" """')
  })

  it('wraps the shim in ComSpec for spawn and execFile, hiding the window by default', () => {
    const command = 'C:\\Program Files\\Tools\\launch.cmd'
    const args = ['two words', '%PATH%']
    const comSpec = 'C:\\Windows\\System32\\cmd.exe'
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' }, env: { value: { ComSpec: comSpec } } }))
    vi.mocked(spawn).mockReturnValue(fakeChild())
    vi.mocked(execFile).mockReturnValue(fakeChild())

    const shellArgs = ['/d', '/s', '/c', buildCmdLine(command, args)]
    const options = { shell: true, cwd: 'C:\\Paper', env: { Path: 'C:\\Tools' } } as const
    const settings = {
      cwd: options.cwd, env: { ...options.env, SCRIPTORIUM_CMD_PERCENT: '%' },
      shell: false, windowsVerbatimArguments: true, windowsHide: true,
    }
    spawnTool(command, args, options)
    execTool(command, args, options, () => {})
    expect(spawn).toHaveBeenCalledWith(comSpec, shellArgs, settings)
    expect(execFile).toHaveBeenCalledWith(comSpec, shellArgs, settings, expect.any(Function))

    spawnTool('node.exe', args, { windowsHide: false })
    expect(spawn).toHaveBeenLastCalledWith('node.exe', args, { windowsHide: false })
    execTool('node.exe', args, {}, () => {})
    expect(execFile).toHaveBeenLastCalledWith('node.exe', args, { windowsHide: true }, expect.any(Function))
  })

  it.skipIf(process.platform !== 'win32')('round-trips argv through a native cmd shim in a path with spaces', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium cmd-'))
    const shim = path.join(dir, 'echo args.cmd')
    writeFileSync(path.join(dir, 'echo.cjs'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))')
    writeFileSync(shim, `@echo off\r\n"${process.execPath}" "%~dp0echo.cjs" %*\r\n`)
    const args = ['two words', '', 'a & b | c < d > e ^ f', 'C:\\example dir\\', '%PATH%', 'x" & y']
    try {
      const out = await new Promise<string>((resolve, reject) => {
        execTool(shim, args, {}, (error, stdout) => error ? reject(error) : resolve(stdout))
      })
      expect(JSON.parse(out)).toEqual(args)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('terminating a tool process tree', () => {
  it('sends SIGTERM to a detached macOS group, escalating after the grace period', () => {
    vi.useFakeTimers()
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    const child = fakeChild(42)
    killProcessTree(child, { detached: true, forceAfterMs: 1500, platform: 'darwin' })
    expect(kill).toHaveBeenCalledWith(-42, 'SIGTERM')
    vi.advanceTimersByTime(1500)
    expect(kill).toHaveBeenLastCalledWith(-42, 'SIGKILL')
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('signals a macOS child directly and leaves it alone once it exits', () => {
    vi.useFakeTimers()
    const child = fakeChild(42)
    killProcessTree(child, { forceAfterMs: 1500, platform: 'darwin' })
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    Object.assign(child, { exitCode: 0 })
    vi.advanceTimersByTime(1500)
    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it('uses taskkill on Windows and falls back to the child when taskkill errors', () => {
    const child = fakeChild(42)
    const taskkill = fakeChild(99)
    vi.mocked(spawn).mockReturnValue(taskkill)
    killProcessTree(child, { platform: 'win32' })
    expect(spawn).toHaveBeenCalledWith('taskkill', ['/pid', '42', '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    expect(child.kill).not.toHaveBeenCalled()
    taskkill.emit('error', new Error('taskkill unavailable'))
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('falls back directly to kill on Windows when there is no PID', () => {
    const child = fakeChild()
    killProcessTree(child, { platform: 'win32' })
    expect(spawn).not.toHaveBeenCalled()
    expect(child.kill).toHaveBeenCalledWith()
  })
})
