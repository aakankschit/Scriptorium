/** A comparison of two versions of a file that looks at lines first and only then inside the
 * lines that differ.
 *
 * CodeMirror's merge view compares letter by letter and, to stay quick, gives up when the
 * part of two long texts that differs is large: a paper with small edits spread through it
 * then comes back as one change covering most of the file. Lines that are the same in both
 * are cheap to find, and what is left between them is short enough to compare closely. */

import { Change, diff } from '@codemirror/merge'

/** Inside a stretch of changed lines: close, but not for ever (a paragraph rewritten from scratch). */
const INSIDE = { scanLimit: 10_000, timeout: 50 }
/** When there are too many different lines to name each with one character. */
const WHOLE = { scanLimit: 100_000, timeout: 300 }

export function lineFirstDiff(a: string, b: string): readonly Change[] {
  if (a === b) return []
  // Each text with a line end after its last line, so that every line is "its words and a line end".
  const la = a.split('\n')
  const lb = b.split('\n')
  const names = new Map<string, number>()
  const encode = (lines: string[]): string | null => {
    let out = ''
    for (const line of lines) {
      let n = names.get(line)
      if (n === undefined) names.set(line, (n = names.size))
      const code = n + 0x20
      if (code >= 0xd800) return null // surrogates are not characters of their own
      out += String.fromCharCode(code)
    }
    return out
  }
  const ea = encode(la)
  const eb = encode(lb)
  if (ea === null || eb === null) return diff(a, b, WHOLE)

  const starts = (lines: string[]): number[] => {
    const at = [0]
    for (const line of lines) at.push(at[at.length - 1] + line.length + 1)
    return at
  }
  const sa = starts(la)
  const sb = starts(lb)
  const out: Change[] = []
  for (const lines of diff(ea, eb)) {
    let fromA = sa[lines.fromA]
    let fromB = sb[lines.fromB]
    // Take in the line end before the stretch on both sides: at the end of a file, where one side has no
    // line of its own left, it is that line end that was added or removed.
    if (fromA > 0 && fromB > 0) {
      fromA--
      fromB--
    }
    const toA = Math.min(sa[lines.toA], a.length)
    const toB = Math.min(sb[lines.toB], b.length)
    if (fromA > toA || fromB > toB) continue
    for (const c of diff(a.slice(fromA, toA), b.slice(fromB, toB), INSIDE)) {
      out.push(new Change(fromA + c.fromA, fromA + c.toA, fromB + c.fromB, fromB + c.toB))
    }
  }
  return out
}

/** Lines that differ between two texts: each stretch as line numbers from 0, `to` not included. A
 * stretch with nothing on one side is lines added (`fromA === toA`) or taken out (`fromB === toB`). */
export interface LineChunk {
  fromA: number
  toA: number
  fromB: number
  toB: number
}

export function lineChunks(a: string, b: string): LineChunk[] {
  if (a === b) return []
  // a file that was empty (or not there): every line is added
  if (a === '') return [{ fromA: 0, toA: 0, fromB: 0, toB: b.split('\n').length }]
  const la = a.split('\n')
  const lb = b.split('\n')
  const names = new Map<string, number>()
  const encode = (lines: string[]): string | null => {
    let out = ''
    for (const line of lines) {
      let n = names.get(line)
      if (n === undefined) names.set(line, (n = names.size))
      const code = n + 0x20
      if (code >= 0xd800) return null
      out += String.fromCharCode(code)
    }
    return out
  }
  const ea = encode(la)
  const eb = encode(lb)
  if (ea === null || eb === null) {
    // too many different lines to name: one stretch from the first line that differs to the last
    let start = 0
    while (start < la.length && start < lb.length && la[start] === lb[start]) start++
    let ea2 = la.length
    let eb2 = lb.length
    while (ea2 > start && eb2 > start && la[ea2 - 1] === lb[eb2 - 1]) ea2--, eb2--
    return [{ fromA: start, toA: ea2, fromB: start, toB: eb2 }]
  }
  return diff(ea, eb, WHOLE).map((c) => ({ fromA: c.fromA, toA: c.toA, fromB: c.fromB, toB: c.toB }))
}
