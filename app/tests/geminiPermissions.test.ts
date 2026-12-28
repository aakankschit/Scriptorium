import { afterAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { geminiInspection, inspectionCommand } from '../src/main/inspection'

const root = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-permissions-'))
const cwd = path.join(root, 'paper')
mkdirSync(cwd)
for (const name of ['paper.qmd', 'my notes.md', '.env', '../private']) writeFileSync(path.join(cwd, name), 'text')
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('Gemini inspection', () => {
  it.each([
    'pwd', 'ls -la', 'pwd && ls', 'head -n 12 paper.qmd', 'tail -20 paper.qmd',
    'cat "my notes.md" | wc -l', 'sed -n \'2,7p\' paper.qmd', 'rg -n "two words" .', 'rg --files',
    'grep -in text paper.qmd', "find . -type f -name '*.qmd'", 'git diff --stat', 'git branch --show-current',
    'git status --short', 'git log --oneline -n5', 'git diff -- paper.qmd', 'scriptorium history list --json',
    'scriptorium ledger show C1', 'scriptorium fig list', 'python3 --version',
  ])('lets Auto inspect with %s', (command) => {
    expect(inspectionCommand(cwd, command)).toBe(true)
    expect(geminiInspection(cwd, { kind: 'execute', rawInput: { CommandLine: command, Cwd: cwd } }, true)).toBe(true)
  })

  it.each([
    '', 'git reset --hard', 'git branch -D main', 'git log --output=paper.qmd', 'git diff --ext-diff', 'git diff -- ../private',
    'scriptorium history undo', 'scriptorium history show --output x', 'scriptorium fig run', 'scriptorium env use python',
    'cat paper.qmd > copy', 'cat .env', 'cat ../private', 'cat *.qmd', 'cat "$(pwd)"', 'cat `pwd`',
    'ls; rm paper.qmd', 'ls && rm paper.qmd', 'ls | tee paper.qmd', 'ls || pwd', 'ls\npwd', 'ls &',
    'find . -delete', 'find . -exec rm', 'sed -i 2p paper.qmd', 'sed -n 2w paper.qmd',
    'rg --pre command text', 'python3 code.py', 'curl https://example.com', 'bash -c "ls"', 'cat "paper.qmd',
  ])('keeps an approval boundary for %s', (command) => {
    expect(inspectionCommand(cwd, command)).toBe(false)
  })

  it('accepts structured project reads and searches, including in Ask first', () => {
    expect(geminiInspection(cwd, { kind: 'read', rawInput: { AbsolutePath: path.join(cwd, 'paper.qmd'), StartLine: 2 } }, false)).toBe(true)
    expect(geminiInspection(cwd, { kind: 'search', rawInput: { Query: 'text', SearchPath: cwd, Includes: ['*.qmd'] } }, false)).toBe(true)
    expect(geminiInspection(cwd, { kind: 'execute', rawInput: { command: 'ls -la' } }, false)).toBe(false)
  })

  it('checks every path, the operation and the actual input, even when labelled safe', () => {
    const input = { path: 'paper.qmd' }
    for (const call of [
      { kind: 'execute', title: 'ls' }, { kind: 'read' }, { kind: 'search', rawInput: { query: 'text', glob: '../**' } },
      { kind: 'read', rawInput: { ...input, command: 'rm x' } }, { kind: 'read', rawInput: { ...input, extra: true } },
      { kind: 'read', rawInput: input, locations: [{ path: '.env' }] }, { kind: 'read', rawInput: input, content: [{ type: 'diff' }] },
      { kind: 'edit', rawInput: input }, { kind: 'execute', rawInput: { command: 'ls', cwd: root } },
      { kind: 'execute', rawInput: { command: 'ls', CommandLine: 'rm paper.qmd' } },
      { kind: 'execute', rawInput: { command: 'rm paper.qmd', SafeToAutoRun: true } },
    ]) expect(geminiInspection(cwd, call, true)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('rejects symlinks outside the paper', () => {
    symlinkSync(path.join(root, 'private'), path.join(cwd, 'link'))
    expect(inspectionCommand(cwd, 'cat link')).toBe(false)
    expect(geminiInspection(cwd, { kind: 'read', rawInput: { path: 'link' } }, true)).toBe(false)
  })
})
