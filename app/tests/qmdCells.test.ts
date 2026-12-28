import { describe, expect, it } from 'vitest'
import { parseQmdCodeCells as mainCells } from '../src/main/qmdScope'
import { extractActiveQmdCell, snippetChange } from '../src/renderer/src/lib/qmdCells'
import { parseQmdCodeCells, qmdCodeEditAllowed } from '../src/shared/qmdCells'

describe('Quarto code targets', () => {
  it('agrees on inclusive line numbers across fence lengths, engines and CRLF', () => {
    const text = [
      'Introduction', '   ~~~ {R, echo=FALSE}', 'x <- 1', '   ~~~~',
      '````{PyThOn}', '```', '~~~~', '`````', '~~~{Julia results}', '~~~',
    ].join('\r\n')
    const cells = parseQmdCodeCells(text)
    expect(cells).toMatchObject([
      { start: 2, end: 4, lang: 'r', label: null, isSetup: false },
      { start: 5, end: 8, lang: 'python' },
      { start: 9, end: 10, lang: 'julia' },
    ])
    expect(mainCells(text)).toEqual(cells)
    for (const { start, end, lang } of cells) {
      for (const line of [start, end]) {
        expect(extractActiveQmdCell(text, line)?.cell).toMatchObject({ startLine: start, endLine: end, lang })
      }
    }
  })

  it('skips engine prefixes, quoted examples and unclosed cells', () => {
    const text = [
      '```{ruby}', '```', '~~~{rust}', '~~~', '```{pythonish}', '```',
      '````markdown', '```{python}', 'example()', '```', '````',
      '~~~{julia}', 'real()', '~~~', '```{python}', 'unfinished()',
    ].join('\n')
    expect(parseQmdCodeCells(text)).toMatchObject([{ start: 12, end: 14 }])
    expect(extractActiveQmdCell(text, 9)).toBeNull()
    expect(extractActiveQmdCell(text, 16)).toBeNull()
  })

  it('keeps exact labels and attaches only the code and distinct setup to a caption', () => {
    const text = [
      '```{python}', '#| label: "setup-data"', 'import pandas', '```',
      'Prose', '::: {#fig-panel}', '```{python}', "#| label: 'fig-recovery'", 'from figlib import export',
      '```', 'Caption', ':::', '::: {#tbl-stats}', '~~~{r}', 'summary(x)', '~~~', ':::',
    ].join('\n')
    expect(parseQmdCodeCells(text)).toMatchObject([
      { label: 'setup-data', isSetup: true }, { label: 'fig-recovery', isSetup: false }, { label: 'tbl-stats' },
    ])
    expect(extractActiveQmdCell(text, 2)?.setupCell).toBeNull()
    expect(extractActiveQmdCell(text, 5)).toBeNull()
    const hit = extractActiveQmdCell(text, 11)
    expect(hit?.cell.numbered).toBe("L7: ```{python}\nL8: #| label: 'fig-recovery'\nL9: from figlib import export\nL10: ```")
    expect(hit?.setupCell?.numbered).toBe('L1: ```{python}\nL2: #| label: "setup-data"\nL3: import pandas\nL4: ```')
  })

  it('uses the cursor to disambiguate a multi-cell figure, never the first matching label', () => {
    const text = ['::: {#fig-two}', '```{r}', 'one()', '```', '```{r}', 'two()', '```', 'Caption', ':::'].join('\n')
    expect(parseQmdCodeCells(text)).toMatchObject([{ label: 'fig-two' }, { label: 'fig-two' }])
    expect(extractActiveQmdCell(text, 6)?.cell.startLine).toBe(5)
    expect(extractActiveQmdCell(text, 8)).toBeNull()
  })

  it('clips long cells around the requested line, with a separate budget for setup', () => {
    const text = [
      '```{python}', 'from figlib import export', 'a'.repeat(100), '```',
      '```{python}', ...Array(100).fill('other()'), 'target()', ...Array(100).fill('later()'), '```',
    ].join('\n')
    const hit = extractActiveQmdCell(text, 106, 80, 35)
    expect(hit?.cell.numbered).toContain('L106: target()')
    expect(hit?.cell.numbered.length).toBeLessThanOrEqual(82)
    expect(hit?.setupCell?.label).toBe('setup')
    expect(hit?.setupCell?.numbered.length).toBeLessThanOrEqual(37)
  })
})

describe('code-only Quarto changes', () => {
  const text = [
    'Introduction', '::: {#fig-pair}', '```{python}', '#| label: first', 'plot()', '```',
    'Caption', '~~~{r}', '#| label: first', 'show()', '~~~', ':::',
    '```text', 'plot()', '```', 'Conclusion', '',
  ].join('\r\n')

  it('allows line additions, deletions, and option edits in different cells with duplicate labels', () => {
    const after = text.replace('label: first', 'label: revised').replace('plot()', 'prepare()\r\nplot()')
      .replace('#| label: first\r\nshow()\r\n', '')
    expect(qmdCodeEditAllowed(text, after)).toBe(true)
    expect(qmdCodeEditAllowed(after, text)).toBe(true)
    expect(qmdCodeEditAllowed('Just prose', 'Just prose')).toBe(true)
  })

  it.each([
    ['prose', text.replace('Introduction', 'Intro')],
    ['caption whitespace', text.replace('Caption', 'Caption ')],
    ['non-executable example', text.replace('text\r\nplot()', 'text\r\nexample()')],
    ['opening fence', text.replace('{python}', '{r}')],
    ['closing fence', text.replace('~~~\r\n:::', '~~~~\r\n:::')],
    ['line endings', text.replaceAll('\r\n', '\n')],
    ['final newline', text.trimEnd()],
    ['extra cell', text.replace('plot()', 'plot()\r\n```\r\n```{python}')],
    ['missing cell', text.replace('~~~{r}\r\n#| label: first\r\nshow()\r\n~~~\r\n', '')],
  ])('rejects changes to %s even alongside a valid code edit', (_, after) => {
    expect(qmdCodeEditAllowed(text, after.replace('plot()', 'draw()'))).toBe(false)
  })

  it('cannot turn an incomplete cell or a fenced example into a writable target', () => {
    for (const source of ['```{python}\nvalue', '````qmd\n```{r}\nvalue\n```\n````', 'value']) {
      expect(qmdCodeEditAllowed(source, source.replace('value', 'other'))).toBe(false)
    }
  })
})

describe('previewing a code-only answer in the editor', () => {
  const text = ['Keep', '```{python}', '#| label: fig-a', 'x = 2', '```', 'Keep', '```{python}', 'x = 2', '```'].join('\n')
  const snippet = { lang: 'python', text: 'x = 3' }

  it('keeps the original options, prose, and every other block', () => {
    const change = snippetChange(text, 2, null, { ...snippet, text: '#| label: wrong\nx = 3' })
    expect(change?.after).toBe(text.replace('x = 2', 'x = 3'))
    expect(snippetChange(text, 8, null, snippet)?.after).toBe(text.slice(0, -9) + 'x = 3\n```')
  })

  it('replaces just a selected expression and refuses selections crossing a fence', () => {
    const from = text.indexOf('2')
    const expr = { lang: 'python', text: 'a + 7' }
    expect(snippetChange(text, 4, { from, to: from + 1 }, expr)?.after).toBe(text.replace('2', 'a + 7'))
    expect(snippetChange(text, 4, { from: 0, to: from + 1 }, expr)).toBeNull()
  })

  it('requires a matching block and rejects changes that break out of it', () => {
    expect(snippetChange(text, 6, null, snippet)).toBeNull()
    expect(snippetChange(text, 4, null, { ...snippet, lang: 'r' })).toBeNull()
    expect(snippetChange(text, 4, null, { ...snippet, text: 'x = 4\n```\nprose' })).toBeNull()
  })
})
