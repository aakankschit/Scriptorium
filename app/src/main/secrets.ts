/** The Anthropic API key, kept on this computer and nowhere else.
 *
 * It is encrypted with the operating system's own store (on a Mac, a key in the
 * login Keychain) and written to a file in the app's user-data folder. The
 * window can set it, remove it, and ask whether there is one; it can never read
 * it back. Only the main process reads it, to hand it to Claude's process. */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { KeyStatus } from '@shared/types'

/** How a secret is turned into bytes for the disk, and back. */
export interface Cipher {
  available: () => boolean
  encrypt: (text: string) => Buffer
  decrypt: (data: Buffer) => string
}

/** What an Anthropic API key looks like, loosely: enough to catch a pasted sentence or a truncated key. */
export function looksLikeKey(text: string): boolean {
  return /^sk-ant-[A-Za-z0-9_-]{20,}$/.test(text)
}

export class KeyStore {
  /** With no file, the key lives only as long as the app runs (the tests' store). */
  private memory: string | null = null

  constructor(
    private readonly file: string | null,
    private readonly cipher: Cipher,
  ) {}

  status(): KeyStatus {
    const key = this.read()
    return { present: !!key, hint: key ? key.slice(-4) : null }
  }

  /** The key, for the main process alone. */
  read(): string | null {
    if (!this.file) return this.memory
    if (!existsSync(this.file)) return null
    try {
      return this.cipher.decrypt(readFileSync(this.file)) || null
    } catch {
      return null // written by another user, or the system's store has changed: as good as none
    }
  }

  set(key: string): KeyStatus {
    const clean = key.trim()
    if (!looksLikeKey(clean)) throw new Error('That does not look like an Anthropic API key (they start with "sk-ant-").')
    if (!this.file) this.memory = clean
    else {
      if (!this.cipher.available()) throw new Error('This computer offers no way to keep the key encrypted, so it was not saved.')
      mkdirSync(path.dirname(this.file), { recursive: true })
      writeFileSync(this.file, this.cipher.encrypt(clean), { mode: 0o600 })
    }
    return this.status()
  }

  clear(): KeyStatus {
    this.memory = null
    if (this.file) rmSync(this.file, { force: true })
    return this.status()
  }
}
