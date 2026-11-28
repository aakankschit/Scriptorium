/** Which `@` of a Quarto buffer is a citation: the editor's syntax tree, in an EditorState without a view. */

import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { citationTokens, countUnknown, inProse, unknownCitations } from '../src/renderer/src/editor/citations'
import { languageFor } from '../src/renderer/src/editor/extensions'
import { keyIndex } from '../src/renderer/src/lib/citations'
import type { RefEntry } from '../src/shared/types'

const DOC = [
  '---',
  'title: "Sent by ada@example.org about @fm"',
  'bibliography: references.bib',
  '---',
  '',
  'Prose cites @known and [@Known; @nobody, p. 3] and -@{smith:2021:J.Chem.} too.',
  'Inline `code @incode` and maths $x@inmath$ and $$@display$$ stay out.',
  'A URL https://example.org/@inurl and <https://example.org/@inauto> and [a link](https://x.org/@inlink).',
  'Mail ada@example.org, a figure @fig-scatter, and <!-- @incomment --> are not citations.',
  '',
  '```{python}',
  'x = "@incell"',
  '```',
  '',
  '    @indented code',
  '',
  'Last line cites @known.',
].join('\n')

const entry = (key: string): RefEntry => ({ key, type: 'article', title: '', authors: '', year: '', container: '', doi: '', line: 1, file: 'references.bib' })

function stateOf(doc: string, path = 'paper.qmd'): EditorState {
  const state = EditorState.create({ doc, extensions: [languageFor(path)] })
  const tree = ensureSyntaxTree(state, doc.length, 5000)
  expect(tree).not.toBeNull()
  // A transaction publishes the completed parse to the state's syntax tree.
  const parsedState = state.update().state
  expect(syntaxTree(parsedState)).toBe(tree)
  return parsedState
}

describe('citations in the editor', () => {
  const state = stateOf(DOC)

  it('are only the ones in prose: not code cells, inline code, the front matter, maths, URLs or comments', () => {
    expect(citationTokens(state).map((t) => t.key)).toEqual(['known', 'Known', 'nobody', 'smith:2021:J.Chem.', 'fig-scatter', 'known'])
  })

  it('are marked when the paper lacks them, or has them only in another case; cross-references never', () => {
    const keys = keyIndex([entry('known'), entry('smith:2021:J.Chem.')])
    expect(unknownCitations(state, keys).map((t) => DOC.slice(t.from, t.to))).toEqual(['@Known', '@nobody'])
    expect(countUnknown(state, keys)).toBe(2)
  })

  it('are not marked at all before the index has loaded', () => {
    expect(unknownCitations(state, null)).toEqual([])
    expect(countUnknown(state, null)).toBe(0)
  })

  it('tell prose from what is not, at the @', () => {
    expect(inProse(state, DOC.indexOf('@known'))).toBe(true)
    for (const at of ['@incell', '@incode', '@inmath', '@fm', '@inurl', '@incomment', '@indented']) expect(inProse(state, DOC.indexOf(at)), at).toBe(false)
  })
})
