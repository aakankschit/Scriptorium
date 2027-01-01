/** Opening a paper in a window that has one, with the main process and the rest of the window stood in for. */

import { describe, expect, it, vi } from 'vitest'
import type { PaperInfo } from '../src/shared/types'
import type { ExportState } from '../src/renderer/src/formats'
import type { JournalsState } from '../src/renderer/src/journals'

const api = vi.hoisted(() => {
  const api = {
    openPaper: vi.fn(),
    backendTry: vi.fn(async (method: string, _params?: unknown) =>
      method === 'versions.timeline' ? { ok: true, result: [] } : { ok: false }),
    read: vi.fn(async () => ({ text: '# A paper\n' })),
    setDirty: vi.fn(),
    render: vi.fn(async () => {}),
    updateSettings: vi.fn(async () => {}),
  }
  Object.assign(globalThis, { window: { api } })
  return api
})
vi.mock('../src/renderer/src/editor/controller', () => ({
  editor: { closeAll: vi.fn(), has: vi.fn(() => false), load: vi.fn(), show: vi.fn(), goto: vi.fn(), focus: vi.fn(), onChange: vi.fn() },
}))
vi.mock('../src/renderer/src/chat', () => ({ listenToChat: vi.fn(), loadAgents: vi.fn(), newChat: vi.fn(), showChat: vi.fn(), toggleChat: vi.fn() }))
vi.mock('../src/renderer/src/figures', () => ({ refreshThumbs: vi.fn(), resetFigures: vi.fn(), runCellAtCursor: vi.fn() }))
vi.mock('../src/renderer/src/formats', () => ({ listenToExport: vi.fn(), loadFormats: vi.fn(), openExport: vi.fn() }))
vi.mock('../src/renderer/src/newPaper', () => ({ listenToNewPaper: vi.fn(), openNewPaper: vi.fn() }))
vi.mock('../src/renderer/src/python', () => ({
  checkPaperSoon: vi.fn(),
  environmentDescribed: vi.fn(),
  loadEnvironment: vi.fn(),
  lookOnReturn: vi.fn(),
  openChecks: vi.fn(),
  openPython: vi.fn(),
}))
vi.mock('../src/renderer/src/reply', () => ({ buildDiff: vi.fn(), resetReply: vi.fn(), showReply: vi.fn(), updateNow: vi.fn() }))
const references = vi.hoisted(() => ({
  listenToReferences: vi.fn(() => []),
  openCitePalette: vi.fn(),
  openReferences: vi.fn(),
  refreshFromZotero: vi.fn(),
  reloadRefsSoon: vi.fn(),
  resetReferences: vi.fn(),
}))
vi.mock('../src/renderer/src/references', () => references)
vi.mock('../src/renderer/src/reviews', () => ({ isLedgerFile: vi.fn(), loadReviews: vi.fn(), locateComments: vi.fn(), reloadReviewsSoon: vi.fn(), scheduleRelocate: vi.fn() }))

import { openPaper } from '../src/renderer/src/actions'
import { get, set } from '../src/renderer/src/store'
import { loadTimeline } from '../src/renderer/src/versions'

const OTHER = {
  repo: '/Users/ada/papers/other-paper',
  name: 'other-paper',
  documents: [{ path: 'manuscript.qmd', files: [{ path: 'manuscript.qmd' }] }],
  others: [],
  env: null,
  reviews_dir: 'reviews',
} as unknown as PaperInfo

describe('opening another paper', () => {
  it('closes the Journals window, which marks the last paper’s journal and would write into this one’s settings', async () => {
    const journals = { list: null, error: null, busy: null, adding: null, acs: null, notes: [], fetchAsk: null, templateAsk: null, sizes: null } satisfies JournalsState
    set({ phase: 'ready', journals, exporting: { phase: 'form' } as unknown as ExportState })
    api.openPaper.mockResolvedValue({ info: OTHER, backend: { state: 'ready' }, renders: [] })
    await openPaper(OTHER.repo)
    expect(get()).toMatchObject({ phase: 'ready', info: OTHER, journals: null, exporting: null })
    // and reads this paper's references afresh (Zotero is not asked)
    expect(references.resetReferences).toHaveBeenCalled()
  })

  it('shows the last paper asked for when an earlier opening was overtaken, and not that one’s failure', async () => {
    let failFirst!: (e: Error) => void
    api.openPaper.mockImplementationOnce(() => new Promise((_resolve, reject) => (failFirst = reject)))
    api.openPaper.mockResolvedValueOnce({ info: OTHER, backend: { state: 'ready' }, renders: [] })
    const first = openPaper('/Users/ada/papers/first-paper')
    await openPaper(OTHER.repo)
    // the main process closes the overtaken one and says so: the window already shows the other paper
    failFirst(new Error('Another paper was opened in this window.'))
    await first
    expect(get()).toMatchObject({ phase: 'ready', info: OTHER, openError: null })
  })
})

it('keeps the requested history page when a background refresh starts before it arrives', async () => {
  set({ timelineScope: 'paper', timelineLimit: 80 })
  const older = loadTimeline(160)
  const refresh = loadTimeline()
  await Promise.all([older, refresh])
  expect(api.backendTry).toHaveBeenLastCalledWith('versions.timeline', { limit: 161 })
  expect(get().timelineLimit).toBe(160)
})
