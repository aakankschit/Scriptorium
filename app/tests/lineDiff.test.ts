import { describe, expect, it } from 'vitest'
import { diff } from '@codemirror/merge'
import { lineFirstDiff } from '../src/renderer/src/lib/lineDiff'

/** Apply the changes to `a`: what comes out must be `b`, or the changes do not describe the difference. */
function apply(a: string, b: string, changes: readonly { fromA: number; toA: number; fromB: number; toB: number }[]): string {
  let out = ''
  let at = 0
  for (const c of changes) {
    expect(c.fromA).toBeGreaterThanOrEqual(at)
    out += a.slice(at, c.fromA) + b.slice(c.fromB, c.toB)
    at = c.toA
  }
  return out + a.slice(at)
}

const sentence = (i: number): string => `Sentence number ${i} of the made-up paper says something about solvent ${i * 7}.`
const paper = (n: number): string[] => Array.from({ length: n }, (_, i) => sentence(i))

describe('lineFirstDiff', () => {
  it('describes the difference exactly, at the ends of a file too', () => {
    const cases: [string, string][] = [
      ['x\ny', 'x'],
      ['x', 'x\ny'],
      ['x\ny', 'y'],
      ['y', 'x\ny'],
      ['', 'x'],
      ['x', ''],
      ['x\n', 'x'],
      ['x', 'x\n'],
      ['a\nb\nc\n', 'a\nB\nc\n'],
      ['a\nb\nc', 'c\nb\na'],
      ['one two three\nfour five six\n', 'one 2 three\nfour five six\nseven\n'],
      ['a\n\n\nb', 'a\nb'],
    ]
    for (const [a, b] of cases) expect(apply(a, b, lineFirstDiff(a, b)), JSON.stringify([a, b])).toBe(b)
    expect(lineFirstDiff('same\ntext', 'same\ntext')).toEqual([])
  })

  it('keeps small edits spread through a long paper as small changes', () => {
    const before = paper(700)
    const after = before.map((line, i) => (i % 28 === 3 ? line.replace('solvent', 'the solvent') : line))
    const a = before.join('\n')
    const b = after.join('\n')
    expect(a.length).toBeGreaterThan(50_000)
    const changes = lineFirstDiff(a, b)
    expect(apply(a, b, changes)).toBe(b)
    expect(changes.length).toBe(25)
    expect(Math.max(...changes.map((c) => c.toB - c.fromB))).toBeLessThan(20)
    // the merge view's own setting gives up on the same pair: most of the file as one change
    const theirs = diff(a, b, { scanLimit: 500 })
    expect(Math.max(...theirs.map((c) => c.toB - c.fromB))).toBeGreaterThan(20_000)
  })

  it('finds one changed word in a paragraph kept on one line', () => {
    const line = paper(40).join(' ')
    const a = ['Intro.', line, 'Outro.'].join('\n\n')
    const b = a.replace('solvent 140', 'cosolvent 140')
    const changes = lineFirstDiff(a, b)
    expect(apply(a, b, changes)).toBe(b)
    expect(changes).toHaveLength(1)
    expect(b.slice(changes[0].fromB, changes[0].toB)).toBe('co')
  })
})
