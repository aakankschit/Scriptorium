/** The backend behind a paper's window: started again when it goes down, never once it is stopped. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Backend } from '../src/main/backend'
import { backendVersionMismatch } from '../src/renderer/src/lib/backend'
import { RpcFailure } from '../src/shared/jsonrpc'

// a program that is on no PATH, so that nothing is ever run
const nowhere = (): Backend => new Backend('no-such-scriptorium', '/papers/p', { PATH: '/nowhere' })

afterEach(() => vi.restoreAllMocks())

describe('the backend', () => {
  it('is started again by a call when it is down', async () => {
    const backend = nowhere()
    backend.start()
    const start = vi.spyOn(backend, 'start')
    await expect(backend.call('paper.open')).rejects.toBeInstanceOf(RpcFailure)
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('is not started again by a call after it was stopped: the call fails', async () => {
    const backend = nowhere()
    backend.start()
    backend.stop()
    const start = vi.spyOn(backend, 'start')
    await expect(backend.call('format.prepare', { folder: '/cache/shadow' })).rejects.toThrow('The backend was stopped.')
    await expect(backend.call('reply.diff')).rejects.toBeInstanceOf(RpcFailure)
    expect(start).not.toHaveBeenCalled()
  })
})

describe('the app and backend versions', () => {
  it('accepts the same version', () => {
    expect(backendVersionMismatch('0.2.0', '0.2.0')).toBe(false)
  })

  it('warns when either version is newer, including a prerelease difference', () => {
    expect(backendVersionMismatch('0.2.0', '0.1.0')).toBe(true)
    expect(backendVersionMismatch('0.2.0', '0.3.0')).toBe(true)
    expect(backendVersionMismatch('0.2.0', '0.2.0-beta.1')).toBe(true)
  })

  it('waits until it has both versions', () => {
    expect(backendVersionMismatch('', '0.2.0')).toBe(false)
    expect(backendVersionMismatch('0.2.0', undefined)).toBe(false)
    expect(backendVersionMismatch('0.2.0', '')).toBe(false)
  })
})
