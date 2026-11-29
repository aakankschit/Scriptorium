/** A command run for the author (the fix for the paper's Python), and the window it was run for closing. */

import { describe, expect, it } from 'vitest'
import { runStep } from '../src/main/paper'

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function until(done: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!done()) {
    if (Date.now() > end) throw new Error('waited too long')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('a command run for the author', () => {
  it('is stopped with what it started when its paper is closed', async () => {
    const closed = new AbortController()
    let log = ''
    // as uv or conda would, it starts a program of its own and waits for it
    const script = `
      const { spawn } = require('node:child_process')
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)'], { windowsHide: true })
      console.log('started', child.pid)
    `
    const step = runStep([process.execPath, '-e', script], process.cwd(), process.env, (text) => (log += text), closed.signal)
    await until(() => /started \d+/.test(log))
    const pid = Number(/started (\d+)/.exec(log)![1])
    try {
      closed.abort()
      expect(await step).toBeNull()
      await until(() => !alive(pid))
    } finally {
      if (alive(pid)) process.kill(pid)
    }
  })

  it('is not started once its paper is closed', async () => {
    const closed = new AbortController()
    closed.abort()
    let log = ''
    expect(await runStep([process.execPath, '-e', 'console.log("should not run")'], process.cwd(), process.env, (text) => (log += text), closed.signal)).toBeNull()
    expect(log).toBe('')
  })

  it('runs to its end and gives its exit code otherwise', async () => {
    let log = ''
    expect(await runStep([process.execPath, '-e', 'console.log("done"); process.exitCode = 3'], process.cwd(), process.env, (text) => (log += text))).toBe(3)
    expect(log).toBe('done\n')
  })
})
