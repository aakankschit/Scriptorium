import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { outputPath, quartoArgs } from '../src/main/quarto'
import { exportFolderProblem, formatName, journalChoices, layoutName, layoutNote, menuGroups, menuOrder, missingWords, proposedFolder, sentLayout } from '../src/renderer/src/lib/formats'
import { previewJob } from '../src/renderer/src/store'
import { renderKey, type PaperFormat } from '../src/shared/types'

const base = { own: false, family: false, available: true, missing: [] as string[] }
const journal = (key: string, label: string, layout: string, more: Partial<PaperFormat> = {}): PaperFormat => ({
  ...base, id: `${key}-${layout}`, label, detail: `${layout} layout`, journal: key, journal_name: `Journal ${key}`, short_name: label, layout, sends: layout === 'submission', ...more,
})
// as the backend might list them: alphabetical, each journal's layouts in no particular order
const FORMATS: PaperFormat[] = [
  { ...base, id: 'preprint', label: 'Preprint', detail: 'the paper’s own PDF format', journal: null, layout: null },
  journal('dd', 'Digital Discovery', 'journal', { available: false, missing: ['It is being reworked.'] }),
  journal('jcim', 'J. Chem. Inf. Model.', 'submission', { family: true }),
  journal('jcim', 'J. Chem. Inf. Model.', 'journal', { family: true }),
  journal('jctc', 'J. Chem. Theory Comput.', 'plain', { own: true, sends: false }),
  journal('jctc', 'J. Chem. Theory Comput.', 'submission', { own: true }),
  journal('jctc', 'J. Chem. Theory Comput.', 'journal', { own: true }),
]

describe('the formats a paper can be set in', () => {
  it('puts the paper’s journal first, the printed layout before the one that is sent', () => {
    expect(menuOrder(FORMATS).map((f) => f.id)).toEqual(['jctc-journal', 'jctc-submission', 'jctc-plain', 'preprint', 'jcim-journal', 'jcim-submission', 'dd-journal'])
    // with no journal of its own, the paper's own format leads
    expect(menuOrder(FORMATS.map((f) => ({ ...f, own: false, family: false })))[0].id).toBe('preprint')
  })

  it('groups the menu by journal and names each layout in plain words', () => {
    expect(menuGroups(FORMATS).map((g) => [g.title, g.own, g.formats.map(layoutName)])).toEqual([
      ['J. Chem. Theory Comput.', true, ['Journal layout', 'Submission layout', 'Plain layout']],
      ['This paper', false, ['The paper’s own format']],
      ['J. Chem. Inf. Model.', false, ['Journal layout', 'Submission layout']],
      ['Digital Discovery', false, ['Journal layout']],
    ])
    const says = (layout: string, sends: boolean): PaperFormat => journal('jctc', 'J', layout, { detail: `${layout} layout: one column, double spaced`, sends })
    expect(layoutNote(says('submission', true))).toBe('one column, double spaced. This is what the journal is sent.')
    expect(layoutNote(says('template', false))).toBe('one column, double spaced')
    expect(layoutNote(FORMATS[0])).toBe('the paper’s own PDF format')
  })

  it('names a format, and says what one lacks', () => {
    expect(formatName(FORMATS[6])).toBe('J. Chem. Theory Comput., journal layout')
    expect(formatName(FORMATS[0])).toBe('the paper’s own format')
    expect(formatName(undefined)).toBe('the paper’s own format')
    expect(missingWords(FORMATS[1])).toBe('It is being reworked.')
    expect(missingWords({ ...FORMATS[1], missing: ['achemso.cls', 'mciteplus.sty'] })).toBe('This Mac’s LaTeX lacks achemso.cls, mciteplus.sty.')
    expect(missingWords({ available: false, missing: ['sn-basic.bst'], fetch_template: 'sn-article' })).toBe('Missing: sn-basic.bst. Download Springer Nature’s LaTeX template in Journals…')
    expect(missingWords(FORMATS[6])).toBe('')
  })

  it('lists a journal the paper names that this computer lacks: first, as the paper’s own, with why', () => {
    // the entry as `format.list` gives it: no names, no origin, and the reason in `problem`
    const why = 'this paper names the journal `a-coauthors-journal` (in scriptorium.toml), which is not on this computer: it is a journal of someone\'s own, or a name misspelt.'
    const lacking = {
      id: 'a-coauthors-journal-journal', label: 'a-coauthors-journal', detail: `cannot be used: ${why}`, journal: 'a-coauthors-journal', journal_name: 'a-coauthors-journal',
      short_name: null, publisher: null, kind: null, layout: 'journal', sends: true, own: true, family: false, checked: false, origin: null, source: null,
      problem: why, available: false, missing: [],
    } as PaperFormat
    const formats = [...FORMATS.map((f) => ({ ...f, own: false })), lacking]
    const [first, second] = menuGroups(formats)
    expect([first.title, first.own, first.formats.map((f) => [layoutName(f), f.available])]).toEqual(['a-coauthors-journal', true, [['Journal layout', false]]])
    expect(second.title).toBe('This paper')
    expect(missingWords(lacking)).toBe(why)
    // it is still what a submission would be for, so the export window opens on it and says the same
    expect(journalChoices(formats)[0]).toMatchObject({ journal: 'a-coauthors-journal', name: 'a-coauthors-journal', short: 'a-coauthors-journal' })
    expect(missingWords(sentLayout(journalChoices(formats)[0])!)).toBe(why)
  })

  it('offers each journal once for a submission, in the layout it is sent in', () => {
    const choices = journalChoices(FORMATS)
    expect(choices.map((c) => [c.journal, c.name, c.layouts.map((l) => l.layout)])).toEqual([
      ['jctc', 'Journal jctc', ['journal', 'submission', 'plain']],
      ['jcim', 'Journal jcim', ['journal', 'submission']],
      ['dd', 'Journal dd', ['journal']],
    ])
    expect(sentLayout(choices[0])?.id).toBe('jctc-submission')
    expect(sentLayout(choices[2])?.id).toBe('dd-journal') // nothing marked: its last
    expect(sentLayout(undefined)).toBeUndefined()
  })

  it('proposes a folder beside the paper, and refuses one inside it', () => {
    expect(proposedFolder('/Users/ada/papers/my-paper', 'jctc')).toBe('/Users/ada/papers/my-paper-jctc-submission')
    expect(exportFolderProblem('/Users/ada/papers/my-paper-jctc-submission', '/Users/ada/papers/my-paper')).toBeNull()
    expect(exportFolderProblem('/Users/ada/papers/my-paper/out/', '/Users/ada/papers/my-paper')).toMatch(/inside the paper’s own folder/)
    expect(exportFolderProblem('/Users/ada/papers/my-paper', '/Users/ada/papers/my-paper')).toMatch(/inside/)
    expect(exportFolderProblem('  ', '/p')).toBe('Choose a folder to write the submission in.')
    expect(exportFolderProblem('out', '/p')).toBe('Give the whole path of the folder.')
  })
})

describe('a PDF set as a journal', () => {
  it('is a render of its own: its state and its log are kept apart from the paper’s own PDF', () => {
    expect(renderKey({ doc: 'manuscript.qmd', format: 'pdf' })).toBe('manuscript.qmd:pdf')
    expect(renderKey({ doc: 'manuscript.qmd', format: 'pdf', style: 'preprint' })).toBe('manuscript.qmd:pdf')
    expect(renderKey({ doc: 'manuscript.qmd', format: 'pdf', style: 'jctc-journal' })).toBe('manuscript.qmd:pdf:jctc-journal')
    // the preview is one thing whatever the PDF is set in
    expect(renderKey({ doc: 'manuscript.qmd', format: 'html', style: 'jctc-journal' })).toBe('manuscript.qmd:html')
  })

  it('is what the pane asks for when it shows the PDF', () => {
    const state = { previewDoc: 'manuscript.qmd', previewFormat: 'pdf' as const, pdfStyle: 'jctc-journal' }
    expect(previewJob(state)).toEqual({ doc: 'manuscript.qmd', format: 'pdf', style: 'jctc-journal' })
    expect(previewJob(state, 'html')).toEqual({ doc: 'manuscript.qmd', format: 'html' })
    expect(previewJob({ ...state, previewDoc: null })).toBeNull()
  })

  it('leaves the paper’s own render as it was', () => {
    expect(quartoArgs({ doc: 'manuscript.qmd', format: 'pdf', style: 'preprint' }, false)).toEqual(['render', 'manuscript.qmd', '--to', 'pdf'])
    expect(outputPath('/shadow', { doc: 'manuscript.qmd', format: 'pdf', style: 'jctc-journal' }, { project: { 'output-dir': '_output' } })).toBe(path.join('/shadow', '_output', 'manuscript.pdf'))
  })
})
