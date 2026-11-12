/** Figure cells' runs and figure lines' pictures, as the window keeps them for the editor, with the main
 * process and the editor stood in for. */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackendAnswer, FigRun } from '../src/shared/types'
import type { FigureSource } from '../src/renderer/src/editor/figures'

const { api, editor } = vi.hoisted(() => {
  const api = { backendTry: vi.fn(), image: vi.fn(), figure: vi.fn() }
  Object.assign(globalThis, { window: { api } })
  // what the window registers with the editor: where each file's buffer reads its runs and pictures
  const editor = {
    source: null as ((file: string) => FigureSource) | null,
    setFigureSource: vi.fn((source: (file: string) => FigureSource) => {
      editor.source = source
    }),
    refreshFigures: vi.fn(),
    isDirty: vi.fn(() => false),
    text: vi.fn((): string | undefined => undefined),
    cursor: vi.fn(() => null),
  }
  return { api, editor }
})
vi.mock('../src/renderer/src/actions', () => ({ notify: vi.fn(), save: vi.fn(async () => true) }))
vi.mock('../src/renderer/src/editor/controller', () => ({ editor }))
vi.mock('../src/renderer/src/python', () => ({ checkEnv: vi.fn(), openPython: vi.fn() }))

import { refreshThumbs, resetFigures, runCell } from '../src/renderer/src/figures'
import { set } from '../src/renderer/src/store'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
const source = (file: string): FigureSource => editor.source!(file)

const RESULTS = 'sections/_results.qmd'
const CELL = ['::: {#fig-example}', '```{python}', 'fig, ax = plt.subplots()', '```', ':::'].join('\n')

beforeEach(() => {
  vi.clearAllMocks()
  resetFigures()
  set({ texts: { [RESULTS]: CELL }, tabs: [], active: null })
})

describe('a cell run', () => {
  it('that ends after another paper was opened is not shown in it', async () => {
    const ran = deferred<BackendAnswer<FigRun>>()
    api.backendTry.mockReturnValueOnce(ran.promise)
    const running = runCell(RESULTS, 'fig-example')
    expect(source(RESULTS).run('fig-example')?.status).toBe('running')
    // the other paper has a file of the same name, with a cell of the same label
    resetFigures()
    ran.resolve({ ok: true, result: { label: 'fig-example', seconds: 0.4, images: ['.scriptorium/preview/fig-example.png'], slow: false, limit_seconds: 10 } as unknown as FigRun })
    await running
    expect(source(RESULTS).run('fig-example')).toBeUndefined()
    expect(api.image).not.toHaveBeenCalled()
  })

  it('that could not be run is not said in another paper either', async () => {
    const ran = deferred<BackendAnswer<FigRun>>()
    api.backendTry.mockReturnValueOnce(ran.promise)
    const running = runCell(RESULTS, 'fig-example')
    resetFigures()
    ran.resolve({ ok: false, message: 'The backend stopped.', kind: null })
    await running
    expect(source(RESULTS).run('fig-example')).toBeUndefined()
  })

  it('that ends in the same paper is shown', async () => {
    api.backendTry.mockResolvedValueOnce({ ok: true, result: { label: 'fig-example', seconds: 0.4, images: ['a.png'], slow: false, limit_seconds: 10 } })
    api.image.mockResolvedValueOnce('data:image/png;base64,AAAA')
    await runCell(RESULTS, 'fig-example')
    expect(source(RESULTS).run('fig-example')).toMatchObject({ status: 'ok', images: ['data:image/png;base64,AAAA'], source: 'fig, ax = plt.subplots()' })
  })
})

describe('the pictures under figure lines', () => {
  it('are read again after a render in every open file, not only the one showing', async () => {
    set({ tabs: ['manuscript.qmd', RESULTS], active: 'manuscript.qmd' })
    api.figure.mockResolvedValue(null) // nothing exported yet
    source('manuscript.qmd').onWantThumb('figures/fig-a.png')
    source(RESULTS).onWantThumb('figures/fig-example')
    await flush()
    expect(source(RESULTS).thumb('figures/fig-example')).toEqual({ url: null })
    // the render exported them
    api.figure.mockImplementation(async (written: string) => ({ path: written + '.png', url: `data:${written}` }))
    refreshThumbs()
    await flush()
    expect(source('manuscript.qmd').thumb('figures/fig-a.png')).toEqual({ url: 'data:figures/fig-a.png' })
    expect(source(RESULTS).thumb('figures/fig-example')).toEqual({ url: 'data:figures/fig-example' })
  })

  it('of a file that has been closed are asked for again when it is opened again', async () => {
    set({ tabs: ['manuscript.qmd', RESULTS], active: 'manuscript.qmd' })
    api.figure.mockResolvedValue({ path: 'figures/fig-example.png', url: 'data:old' })
    source(RESULTS).onWantThumb('figures/fig-example')
    await flush()
    set({ tabs: ['manuscript.qmd'] })
    refreshThumbs()
    await flush()
    expect(api.figure).toHaveBeenCalledTimes(1)
    // undefined: the editor asks for it when the file is drawn again
    expect(source(RESULTS).thumb('figures/fig-example')).toBeUndefined()
  })

  it('that come after another paper was opened are dropped', async () => {
    const read = deferred<{ path: string; url: string } | null>()
    api.figure.mockReturnValueOnce(read.promise)
    source(RESULTS).onWantThumb('figures/fig-example')
    resetFigures()
    read.resolve({ path: 'figures/fig-example.png', url: 'data:the-last-paper' })
    await flush()
    expect(source(RESULTS).thumb('figures/fig-example')).toBeUndefined()
  })
})
