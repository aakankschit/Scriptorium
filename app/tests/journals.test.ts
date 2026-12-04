import { describe, expect, it } from 'vitest'
import { missingWords } from '../src/renderer/src/lib/formats'
import { extensionKind, listed, originWords, searchAcs, sizeRows, sizesQuestion, standing, writtenWords } from '../src/renderer/src/lib/journals'
import type { AcsJournal, JournalRow, JournalUse } from '../src/shared/types'

const row = (key: string, more: Partial<JournalRow> = {}): JournalRow => ({
  key, name: `Journal ${key}`, short_name: key.toUpperCase(), publisher: 'A Society', kind: 'achemso', typeset: 'with ACS’s achemso class', family: 'acs', origin: 'shipped',
  source: `/j/${key}.toml`, own: false, layouts: ['journal', 'submission'], sends: 'submission', available: true, missing: [], problem: null, removable: false, ...more,
})

describe('the journals on this Mac', () => {
  it('are listed with the paper’s own first, then the author’s, then those that ship', () => {
    const rows = [row('zeta'), row('mine', { origin: 'personal', removable: true }), row('alpha'), row('paper', { own: true }), row('file', { origin: 'paper' })]
    expect(listed(rows).map((j) => j.key)).toEqual(['paper', 'file', 'mine', 'alpha', 'zeta'])
    expect(rows.map((j) => originWords(j))).toEqual(['Comes with Scriptorium', 'Added by you', 'Comes with Scriptorium', 'Comes with Scriptorium', 'A file of this paper'])
  })

  it('say whether they can be typeset here, and if not, why', () => {
    expect(standing(row('jcheminf', { available: false, kind: 'springer', fetch_template: 'sn-article' }))).toEqual({ ok: false, words: 'It is typeset with Springer Nature’s LaTeX template, which is not on this computer.' })
    expect(standing(row('a'))).toEqual({ ok: true, words: 'with ACS’s achemso class' })
    expect(standing(row('b', { available: false, missing: ['achemso.cls'] }))).toEqual({ ok: false, words: 'This Mac’s LaTeX lacks achemso.cls.' })
    // a definition that cannot be used says so itself, whatever else is listed
    expect(standing(row('c', { available: false, kind: null, layouts: [], problem: 'its definition has no [format] table' }))).toEqual({ ok: false, words: 'its definition has no [format] table' })
    expect(missingWords({ available: false, missing: ['x.sty'], problem: 'the file does not parse' })).toBe('the file does not parse')
  })
})

describe('finding an ACS journal by its name', () => {
  const acs: AcsJournal[] = [
    { code: 'orlef7', name: 'Org. Lett.', types: ['letter'], key: null },
    { code: 'cmatex', name: 'Chem. Mater.', types: ['article'], key: null },
    { code: 'jctcce', name: 'J. Chem. Theory Comput.', types: ['article'], key: 'jctc' },
    { code: 'jmcmar', name: 'J. Med. Chem.', types: ['article'], key: null },
  ]
  const found = (typed: string): string[] => searchAcs(acs, typed).map((j) => j.name)

  it('matches the start of the name’s words, in any order, with or without the full stops', () => {
    expect(found('')).toHaveLength(4)
    expect(found('org lett')).toEqual(['Org. Lett.'])
    expect(found('chem')).toEqual(['Chem. Mater.', 'J. Chem. Theory Comput.', 'J. Med. Chem.'])
    expect(found('J. Chem.')).toEqual(['J. Chem. Theory Comput.', 'J. Med. Chem.'])
    expect(found('theory chem')).toEqual(['J. Chem. Theory Comput.'])
    expect(found('physics')).toEqual([])
    expect(found('jmcmar')).toEqual(['J. Med. Chem.']) // the code, for whoever knows it
  })
})

describe('a Quarto journal format', () => {
  it('is a folder here, or a name on GitHub that would be downloaded', () => {
    expect(extensionKind('/Users/ada/formats/elsevier')).toBe('folder')
    expect(extensionKind('~/formats/elsevier')).toBe('folder')
    expect(extensionKind('./elsevier')).toBe('folder')
    expect(extensionKind('quarto-journals/elsevier')).toBe('github')
    expect(extensionKind(' quarto-journals/elsevier@v1.2 ')).toBe('github')
    expect(extensionKind('elsevier')).toBeNull()
    expect(extensionKind('https://github.com/quarto-journals/elsevier')).toBeNull()
    expect(extensionKind('')).toBeNull()
  })
})

describe('figure sizes that are not the journal’s', () => {
  it('are shown side by side, in words', () => {
    const use: JournalUse = {
      journal: 'jctc', was: null, changed: true, notes: [],
      figure: { kept: { single_column_cm: { paper: 8.5, journal: 8.25 }, dpi: { paper: 300, journal: 600 }, submission_format: { paper: 'pdf', journal: 'tiff' }, bleed_mm: { paper: 0, journal: 3 } }, written: {} },
    }
    expect(sizeRows(use)).toEqual([
      { name: 'A one-column figure', paper: '8.5 cm', journal: '8.25 cm' },
      { name: 'Resolution', paper: '300 dpi', journal: '600 dpi' },
      { name: 'The format figures are sent in', paper: 'pdf', journal: 'tiff' },
      { name: 'bleed mm', paper: '0', journal: '3' },
    ])
  })
})

describe('the figure sizes, once a journal is the paper’s', () => {
  const use = (figure: JournalUse['figure']): JournalUse => ({ journal: 'dd', was: null, changed: true, figure, notes: [] })
  const rsc = { single_column_cm: 8.3, double_column_cm: 17.1, dpi: 600 }

  it('are asked about when the paper’s own differ from the journal’s', () => {
    const differ = use({ paper: { single_column_cm: 8.5, dpi: 600 }, journal: rsc, kept: { single_column_cm: { paper: 8.5, journal: 8.3 } }, written: {} })
    expect(sizesQuestion(differ)).toBe('differ')
    expect(sizeRows(differ)).toEqual([{ name: 'A one-column figure', paper: '8.5 cm', journal: '8.3 cm' }])
  })

  it('are asked about when the paper has none, since its figures are then drawn at defaults', () => {
    const unset = use({ paper: {}, journal: rsc, kept: {}, written: {} })
    expect(sizesQuestion(unset)).toBe('unset')
    expect(sizeRows(unset)).toEqual([
      { name: 'A one-column figure', paper: 'not set', journal: '8.3 cm' },
      { name: 'A two-column figure', paper: 'not set', journal: '17.1 cm' },
      { name: 'Resolution', paper: 'not set', journal: '600 dpi' },
    ])
  })

  it('are not asked about when they are the journal’s already, or the journal has none', () => {
    expect(sizesQuestion(use({ paper: rsc, journal: rsc, kept: {}, written: {} }))).toBeNull()
    expect(sizesQuestion(use({ paper: {}, journal: {}, kept: {}, written: {} }))).toBeNull()
    expect(sizesQuestion(use({ kept: {}, written: {} }))).toBeNull()
    expect(sizeRows(use({ paper: rsc, journal: rsc, kept: {}, written: {} }))).toEqual([])
  })

  it('are said in words once written', () => {
    const written = use({ paper: rsc, journal: rsc, kept: {}, written: { single_column_cm: { from: null, to: 8.3 }, dpi: { from: 300, to: 600 } } })
    expect(writtenWords(written)).toBe('A one-column figure 8.3 cm, Resolution 600 dpi')
    expect(writtenWords(use({ kept: {}, written: {} }))).toBe('')
  })
})
