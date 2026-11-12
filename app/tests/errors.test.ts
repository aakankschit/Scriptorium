/** An error from the main process, as the window words it. */

import { describe, expect, it } from 'vitest'
import { unwrapped } from '../src/renderer/src/lib/errors'

describe('an error from the main process', () => {
  it('loses Electron’s wrapping and the name of its class', () => {
    expect(unwrapped("Error invoking remote method 'paper:open': RpcFailure: Cannot find \"scriptorium\".")).toBe('Cannot find "scriptorium".')
    expect(unwrapped("Error invoking remote method 'new:offer': Error: Cannot find \"scriptorium\".")).toBe('Cannot find "scriptorium".')
  })

  it('keeps what the backend itself named, and words that were never wrapped', () => {
    expect(unwrapped("Error invoking remote method 'backend:call': RpcFailure: KeyError: 'figure'")).toBe("KeyError: 'figure'")
    expect(unwrapped('error: no journal profile')).toBe('error: no journal profile')
  })
})
