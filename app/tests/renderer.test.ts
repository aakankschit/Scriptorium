import { describe, expect, it } from 'vitest'
import { headings, headingTitle } from '../src/renderer/src/lib/outline'
import { fuzzyScore } from '../src/renderer/src/lib/fuzzy'

describe('headings', () => {
  it('lists ATX headings with their level and line', () => {
    const text = '# Introduction {#sec-intro}\n\nText.\n\n## 1.1 *Scope* of `this`\n\n### Deep ###\n'
    expect(headings(text)).toEqual([
      { level: 1, title: 'Introduction', line: 1 },
      { level: 2, title: '1.1 Scope of this', line: 5 },
      { level: 3, title: 'Deep', line: 7 },
    ])
  })

  it('skips the front matter and code cells', () => {
    const text = ['---', 'title: T', '# not a heading: a YAML comment', '---', '', '```{python}', '# a Python comment', '```', '', '~~~', '# also code', '~~~', '', '# Real'].join('\n')
    expect(headings(text)).toEqual([{ level: 1, title: 'Real', line: 14 }])
  })

  it('needs a space after the marks', () => {
    expect(headings('#hashtag\n#| label: x\n####### seven')).toEqual([])
  })

  it('cleans a title', () => {
    expect(headingTitle('See [the docs](https://example.org) **now** {.unnumbered}')).toBe('See the docs now')
  })
})

describe('fuzzyScore', () => {
  it('matches letters in order, and prefers them together', () => {
    expect(fuzzyScore('intro', 'sections/_introduction.qmd')).toBeGreaterThanOrEqual(0)
    expect(fuzzyScore('intro', 'sections/_introduction.qmd')).toBeLessThan(fuzzyScore('intro', 'index_notes_ready_overview.qmd'))
    expect(fuzzyScore('xyz', 'manuscript.qmd')).toBe(-1)
    expect(fuzzyScore('SI', 'SI.qmd')).toBe(1)
  })
})
