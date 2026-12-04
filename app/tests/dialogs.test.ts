/** The state behind the Export Submission, Journals and New Paper windows, with the main process stood in for. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackendAnswer, NewPaperOffer, NewPaperResult, PaperFormat, PaperInfo } from '../src/shared/types'

// the window's modules take `window.api` when they are loaded
const api = vi.hoisted(() => {
  const api = {
    backendTry: vi.fn(),
    pickExportFolder: vi.fn(),
    exportManifest: vi.fn(),
    refreshPaper: vi.fn(),
    newPaperOffer: vi.fn(),
    newPaperCheck: vi.fn(),
    newPaperTree: vi.fn(),
    createPaper: vi.fn(),
    stopCreatingPaper: vi.fn(),
  }
  Object.assign(globalThis, { window: { api } })
  return api
})
vi.mock('../src/renderer/src/actions', () => ({ notify: vi.fn(), renderPdf: vi.fn(), openPaper: vi.fn() }))

import { loadFormats, openExport, pickExportFolder, runExport, setExportField } from '../src/renderer/src/formats'
import { addJournal, askToFetchTemplate, cancelFetch, fetchTemplate, closeJournals, openJournals, removeJournal } from '../src/renderer/src/journals'
import { closeNewPaper, createPaper, openNewPaper, setAnswer, stopCreating } from '../src/renderer/src/newPaper'
import { get, set } from '../src/renderer/src/store'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const ok = <T>(result: T): BackendAnswer<T> => ({ ok: true, result })

const REPO = '/Users/ada/papers/test-paper'
const FORMATS = [
  { id: 'jtest-submission', label: 'J. Tests', detail: 'submission layout', journal: 'jtest', journal_name: 'Journal of Tests', short_name: 'J. Tests', layout: 'submission', sends: true, own: true, family: false, available: true, missing: [] },
] as unknown as PaperFormat[]

beforeEach(() => {
  vi.clearAllMocks()
  set({ info: { repo: REPO } as unknown as PaperInfo, formats: FORMATS, exporting: null, journals: null, newPaper: null })
})

describe('the Export Submission window', () => {
  it('opens when first-launch format detection finishes after the menu request', async () => {
    set({ formats: [] })
    const probe = deferred<BackendAnswer<PaperFormat[]>>()
    api.backendTry.mockReturnValueOnce(probe.promise)
    const loading = loadFormats()
    const opening = openExport()
    expect(get().exporting).toBeNull()
    probe.resolve(ok(FORMATS))
    await Promise.all([loading, opening])
    expect(get().exporting).toMatchObject({ journal: 'jtest', phase: 'form' })
    expect(api.backendTry).toHaveBeenCalledTimes(1)
  })

  it('is left as it is when asked for again while an export runs, and the export goes on', async () => {
    openExport()
    const run = deferred<BackendAnswer<unknown>>()
    api.backendTry.mockReturnValueOnce(run.promise)
    void runExport()
    set({ exporting: { ...get().exporting!, log: 'Rendering the paper…' } })
    openExport()
    expect(get().exporting).toMatchObject({ phase: 'running', log: 'Rendering the paper…' })
    // nor can a second export be started from it
    await runExport()
    expect(api.backendTry).toHaveBeenCalledTimes(1)
    api.exportManifest.mockResolvedValue('MANIFEST')
    run.resolve(ok({ folder: '/Users/ada/papers/out', files: ['manuscript.tex'], checks: [], problems: [], notes: [], zip: null }))
    await flush()
    expect(get().exporting).toMatchObject({ phase: 'done', manifest: 'MANIFEST' })
  })

  it('keeps the choices made in it when asked for again', () => {
    openExport()
    setExportField({ zip: false, folder: '/Users/ada/elsewhere' })
    openExport()
    expect(get().exporting).toMatchObject({ zip: false, folder: '/Users/ada/elsewhere', phase: 'form' })
  })

  it('stops saying what was wrong with the folder once the folder is changed', async () => {
    openExport()
    setExportField({ folder: 'to-send' })
    await runExport()
    expect(get().exporting?.error).toBe('Give the whole path of the folder.')
    expect(api.backendTry).not.toHaveBeenCalled()
    // typed
    setExportField({ folder: '/Users/ada/to-send' })
    expect(get().exporting?.error).toBeNull()
    // or chosen with Choose…
    setExportField({ folder: REPO + '/inside' })
    await runExport()
    expect(get().exporting?.error).toMatch(/^That is inside the paper’s own folder/)
    api.pickExportFolder.mockResolvedValue('/Users/ada/chosen')
    await pickExportFolder()
    expect(get().exporting).toMatchObject({ folder: '/Users/ada/chosen', error: null })
    // another field leaves it
    setExportField({ folder: 'again' })
    await runExport()
    setExportField({ zip: false })
    expect(get().exporting?.error).toBe('Give the whole path of the folder.')
  })
})

describe('the Journals window', () => {
  const answers = (method: string): Promise<BackendAnswer<unknown>> | BackendAnswer<unknown> =>
    method === 'journal.list' ? ok({ journals: [], folder: '/Users/ada/.config/scriptorium/journals', paper: {} }) : ok([])

  it('downloads only after consent, once, and refreshes the journal and format lists', async () => {
    api.backendTry.mockImplementation(answers)
    openJournals()
    await flush()
    api.backendTry.mockClear()
    askToFetchTemplate('sn-article')
    cancelFetch()
    await fetchTemplate()
    expect(api.backendTry).not.toHaveBeenCalled()
    askToFetchTemplate('sn-article')
    await Promise.all([fetchTemplate(), fetchTemplate()])
    expect(api.backendTry.mock.calls).toEqual([['journal.template.fetch', { name: 'sn-article' }], ['journal.list'], ['format.list']])
  })

  it('reads the format lists again after a journal is added, though the window was closed meanwhile', async () => {
    const added = deferred<BackendAnswer<unknown>>()
    api.backendTry.mockImplementation((method: string) => (method === 'journal.add' ? added.promise : answers(method)))
    openJournals()
    const adding = addJournal({ extension: 'quarto-journals/elsevier', fetch: true })
    closeJournals()
    api.backendTry.mockClear()
    added.resolve(ok({ journal: { key: 'elsevier', name: 'Elsevier' }, notes: [] }))
    expect(await adding).toBe(true)
    expect(api.backendTry.mock.calls.map((call) => call[0])).toContain('format.list')
    expect(get().journals).toBeNull()
  })

  it('reads them again after a journal is removed, though the window was closed meanwhile', async () => {
    const removed = deferred<BackendAnswer<unknown>>()
    api.backendTry.mockImplementation((method: string) => (method === 'journal.remove' ? removed.promise : answers(method)))
    openJournals()
    const removing = removeJournal('elsevier')
    closeJournals()
    api.backendTry.mockClear()
    removed.resolve(ok({ key: 'elsevier', notes: [] }))
    await removing
    expect(api.backendTry.mock.calls.map((call) => call[0])).toContain('format.list')
    expect(get().journals).toBeNull()
  })

  it('does not read them when the backend refused', async () => {
    api.backendTry.mockImplementation((method: string) => (method === 'journal.add' ? { ok: false, message: 'no such journal', kind: null } : answers(method)))
    openJournals()
    await flush()
    api.backendTry.mockClear()
    expect(await addJournal({ rsc: 'Chemical Nonsense' })).toBe(false)
    expect(api.backendTry.mock.calls.map((call) => call[0])).toEqual(['journal.add'])
    expect(get().journals?.error).toBe('no such journal')
  })
})

describe('the New Paper window', () => {
  const OFFER = {
    templates: [{ id: 'generic', name: 'Generic preprint (no journal yet)' }],
    defaults: { title: 'TODO working title', journal: 'generic', author_name: 'TODO lead author', affiliation: 'TODO affiliation', include_si: true, python_version: '3.13', use_lfs: true },
    help: {},
    identity: { author_name: 'Ada Author', author_email: 'ada@example.org' },
    layout_keys: ['journal', 'include_si', 'use_lfs'],
    tools: { uv: true, git: true, git_lfs: true },
    conda: [],
    parent: '/Users/ada/papers',
  } as unknown as NewPaperOffer
  const MADE: NewPaperResult = { ok: false, code: 3, stopped: false, path: '/Users/ada/papers/a-paper', error: null, made: { folder: true, paper: false, environment: false, commit: false } } as unknown as NewPaperResult

  beforeEach(() => {
    api.newPaperTree.mockResolvedValue([])
    api.newPaperCheck.mockResolvedValue(null)
  })
  afterEach(() => {
    vi.useRealTimers()
    closeNewPaper()
  })

  it('keeps what was typed when it is asked for again while it is open or still asking', async () => {
    const first = deferred<NewPaperOffer>()
    api.newPaperOffer.mockReturnValueOnce(first.promise)
    void openNewPaper()
    void openNewPaper() // a second ⌘N while it asks the backend
    expect(api.newPaperOffer).toHaveBeenCalledTimes(1)
    first.resolve(OFFER)
    await flush()
    setAnswer('title', 'A paper')
    await openNewPaper() // and once it shows the fields
    expect(api.newPaperOffer).toHaveBeenCalledTimes(1)
    expect(get().newPaper?.answers?.title).toBe('A paper')
  })

  it('drops the answer to an opening that was closed, when it comes after the next opening’s', async () => {
    const first = deferred<NewPaperOffer>()
    const second = deferred<NewPaperOffer>()
    api.newPaperOffer.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    void openNewPaper()
    closeNewPaper()
    void openNewPaper()
    second.resolve(OFFER)
    await flush()
    setAnswer('title', 'A paper')
    first.resolve({ ...OFFER, defaults: { ...OFFER.defaults, title: 'Late' } })
    await flush()
    expect(get().newPaper?.answers?.title).toBe('A paper')
  })

  it('asks again when it could not ask before', async () => {
    api.newPaperOffer.mockRejectedValueOnce(new Error('The backend is too old.')).mockResolvedValueOnce(OFFER)
    await openNewPaper()
    expect(get().newPaper?.error).toBe('The backend is too old.')
    await openNewPaper()
    expect(get().newPaper).toMatchObject({ error: null, offer: OFFER })
  })

  it('makes one paper from a double-click on Create, and the second click does not stop it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-12T10:00:00.000Z'))
    api.newPaperOffer.mockResolvedValue(OFFER)
    await openNewPaper()
    setAnswer('title', 'A paper')
    const looked = deferred<string | null>()
    api.newPaperCheck.mockReturnValueOnce(looked.promise)
    const making = deferred<NewPaperResult>()
    api.createPaper.mockReturnValueOnce(making.promise)
    const pressed = createPaper()
    void createPaper() // the second click, while the folder is looked at
    looked.resolve(null)
    await flush()
    expect(api.createPaper).toHaveBeenCalledTimes(1)
    expect(get().newPaper?.phase).toBe('creating')
    // Stop has taken Create's place: the second click of a quick double-click lands on it, and does nothing
    void createPaper()
    vi.setSystemTime(new Date('2026-11-12T10:00:00.300Z'))
    stopCreating()
    expect(api.stopCreatingPaper).not.toHaveBeenCalled()
    expect(api.createPaper).toHaveBeenCalledTimes(1)
    // a press meant for it still stops it
    vi.setSystemTime(new Date('2026-11-12T10:00:00.600Z'))
    stopCreating()
    expect(api.stopCreatingPaper).toHaveBeenCalledTimes(1)
    making.resolve({ ...MADE, stopped: true })
    await pressed
    expect(get().newPaper?.phase).toBe('failed')
  })

  it('can be pressed again once a press has come to nothing', async () => {
    api.newPaperOffer.mockResolvedValue(OFFER)
    await openNewPaper()
    setAnswer('title', 'A paper')
    api.newPaperCheck.mockResolvedValueOnce('a-paper already exists there and has things in it.')
    await createPaper()
    expect(get().newPaper).toMatchObject({ phase: 'form', folderProblem: 'a-paper already exists there and has things in it.' })
    api.createPaper.mockResolvedValueOnce(MADE)
    await createPaper()
    expect(api.createPaper).toHaveBeenCalledTimes(1)
  })
})
