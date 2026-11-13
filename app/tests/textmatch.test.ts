import { describe, expect, it } from 'vitest'
import {
  bestBlock,
  findSourceLine,
  frontMatterEnd,
  normalize,
  normalizeWithMap,
  sourceChunks,
} from '../src/shared/textmatch'

describe('normalize', () => {
  it('folds typographic quotes, dashes and ellipses to what is typed for them', () => {
    expect(normalize('“Top‑N” — it’s 10–20…')).toBe('"top-n" - it\'s 10-20...')
    expect(normalize('a -- b --- c')).toBe('a - b - c')
  })

  it('folds runs of white space, including non-breaking spaces and line breaks', () => {
    expect(normalize('  one  two\n\tthree  ')).toBe('one two three')
  })

  it('maps each kept character back to where it came from', () => {
    const source = 'A  “B”…'
    const { text, map } = normalizeWithMap(source)
    expect(text).toBe('a "b"...')
    expect(map).toHaveLength(text.length)
    expect(source[map[text.indexOf('b')]]).toBe('B')
    // the three dots all come from the one ellipsis character
    expect(new Set(map.slice(-3)).size).toBe(1)
  })
})

describe('sourceChunks', () => {
  it('gives a plain sentence back whole', () => {
    expect(sourceChunks('Recovery rose as the window widened.')).toEqual(['recovery rose as the window widened.'])
  })

  it('cuts the line where a citation, a cross-reference or maths is rendered as something else', () => {
    expect(sourceChunks('Thompson sampling searches over reagents [@smith2020; @lee2021] and not products.')).toEqual([
      'thompson sampling searches over reagents',
      'and not products.',
    ])
    expect(sourceChunks('Recovery rises with the window (@fig-demo), as @sec-intro said it would.')).toEqual([
      'recovery rises with the window (',
      'said it would.',
    ])
    expect(sourceChunks('A library of $10^{9}$ products needs only a fraction to be scored.')).toEqual([
      'a library of',
      'products needs only a fraction to be scored.',
    ])
  })

  it('cuts a citation of a key in braces as it cuts a bare one', () => {
    expect(sourceChunks('Thompson sampling was shown by @{smith:2021:J.Chem.} to search over reagents.')).toEqual(
      sourceChunks('Thompson sampling was shown by @smith2021 to search over reagents.'),
    )
    expect(sourceChunks('As -@{o’brien 2020} found, recovery rose as the window widened.')).toEqual(['found, recovery rose as the window widened.'])
  })

  it('leaves a dollar amount alone', () => {
    expect(sourceChunks('It costs $5 per query and $10 per library to run.')).toEqual([
      'it costs $5 per query and $10 per library to run.',
    ])
  })

  it('takes markup off and keeps the words', () => {
    expect(sourceChunks('## 1.1 Scope of **this** work {#sec-scope}')).toEqual(['1.1 scope of this work'])
    expect(sourceChunks('- An *adaptive* method, see [the docs](https://example.org){.external}.')).toEqual([
      'an adaptive method, see the docs.',
    ])
    expect(sourceChunks('We call `fit_model` on the snake_case column, at 5\\% cost.')).toEqual([
      'we call fit_model on the snake_case column, at 5% cost.',
    ])
  })

  it('gives nothing for lines that are not prose', () => {
    for (const line of ['', '   ', '```{python}', '#| label: fig-demo', '{{< include sections/_intro.qmd >}}', ':::', '::: {#fig-demo}', '<!-- a note -->', '|---|---|', '$$']) {
      expect(sourceChunks(line), line).toEqual([])
    }
  })

  it('reads a front matter line as its value', () => {
    expect(sourceChunks('title: "A paper for testing"', true)).toEqual(['a paper for testing'])
    expect(sourceChunks('  Adaptive selection recovers more top compounds.', true)).toEqual([
      'adaptive selection recovers more top compounds.',
    ])
    expect(sourceChunks('abstract: |', true)).toEqual([])
  })
})

describe('bestBlock', () => {
  const blocks = [
    'ultralarge libraries hold billions of products.',
    'thompson sampling searches over reagents (smith 2020) and not products.',
    'recovery rose as the window widened.',
  ].map(normalize)

  it('finds the block holding the line, and where its longest chunk is', () => {
    const chunks = sourceChunks('Thompson sampling searches over reagents [@smith2020] and not products.')
    const match = bestBlock(blocks, chunks)
    expect(match?.index).toBe(1)
    expect(match?.chunk).toBe('thompson sampling searches over reagents')
    expect(match?.at).toBe(0)
  })

  it('finds a short heading as a block of its own, not as a word in a sentence', () => {
    const page = ['two adaptive selection methods that decide where to explore.', 'methods', '2 methods', 'methods compared'].map(normalize)
    expect(bestBlock(page, sourceChunks('# Methods {#sec-methods}'))?.index).toBe(1)
    expect(bestBlock(page.slice(2), sourceChunks('# Methods'))?.index).toBe(0)
    expect(bestBlock([page[0], page[3]], sourceChunks('# Methods'))).toBeNull()
  })

  it('does not settle for a few shared words', () => {
    expect(bestBlock(blocks, ['and not products.', 'a sentence that was only just typed and is not rendered yet'])).toBeNull()
    expect(bestBlock(blocks, [])).toBeNull()
  })
})

describe('frontMatterEnd', () => {
  it('is the line after the closing fence, or 0 without front matter', () => {
    expect(frontMatterEnd(['---', 'title: T', '---', '', 'Text'])).toBe(3)
    expect(frontMatterEnd(['# Heading', 'Text'])).toBe(0)
    expect(frontMatterEnd(['---', 'title: never closed'])).toBe(0)
  })
})

describe('findSourceLine', () => {
  const files = [
    {
      path: 'manuscript.qmd',
      text: '---\ntitle: "A paper for testing"\n---\n\n{{< include sections/_results.qmd >}}\n',
    },
    {
      path: 'sections/_results.qmd',
      text: [
        '# 2. Results {#sec-results}',
        '',
        'Recovery rose as the window widened, as @sec-intro said it would.',
        'The advantage held on every library in the panel.',
        '',
        '```{python}',
        'print("The advantage held on every library in the panel.")',
        '```',
      ].join('\n'),
    },
  ]
  const paragraph = normalize(
    'Recovery rose as the window widened, as Section 1 said it would. The advantage held on every library in the panel.',
  )

  it('finds the sentence of a paragraph that was clicked', () => {
    expect(findSourceLine(files, paragraph, paragraph.indexOf('advantage'))).toEqual({ path: 'sections/_results.qmd', line: 4 })
    expect(findSourceLine(files, paragraph, 5)).toEqual({ path: 'sections/_results.qmd', line: 3 })
  })

  it('finds a heading, and the title in the front matter', () => {
    expect(findSourceLine(files, normalize('2. Results'), 3)).toEqual({ path: 'sections/_results.qmd', line: 1 })
    expect(findSourceLine(files, normalize('A paper for testing'), 0)).toEqual({ path: 'manuscript.qmd', line: 2 })
  })

  it('does not take a word in a sentence for the short heading that shares it', () => {
    const sentence = normalize('The advantage held on every library, and the results agree.')
    const withHeading = [{ path: 'a.qmd', text: '# Results\n\nThe advantage held on every library, and the results agree.\n' }]
    expect(findSourceLine(withHeading, sentence, sentence.indexOf('results'))).toEqual({ path: 'a.qmd', line: 3 })
    expect(findSourceLine(withHeading, normalize('Results'), 0)).toEqual({ path: 'a.qmd', line: 1 })
  })

  it('gives null for text that is in no source file', () => {
    expect(findSourceLine(files, normalize('References'), 0)).toBeNull()
  })
})
