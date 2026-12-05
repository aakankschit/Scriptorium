/** Journal formats in the window: the list of formats the paper can be set in, the one the PDF is
 * set in, and building the bundle of files a journal is sent. */

import { PREPRINT, type ExportResult, type PaperFormat } from '@shared/types'
import { notify, renderPdf } from './actions'
import { exportFolderProblem, journalChoices, proposedFolder, sentLayout } from './lib/formats'
import { get, set } from './store'

const api = window.api
let listSeq = 0
let formatsReady = Promise.resolve()

export interface ExportState {
  journal: string
  /** The format id of the layout to send. */
  format: string
  folder: string
  /** The author has changed the folder: it no longer follows the journal. */
  folderTyped: boolean
  zip: boolean
  phase: 'form' | 'running' | 'done' | 'failed'
  /** What the backend printed while it worked. */
  log: string
  result: ExportResult | null
  manifest: string | null
  error: string | null
}

/** Ask the backend which formats the paper can be set in. The PDF goes back to the paper's own
 * format if the one remembered is no longer offered. */
export function loadFormats(): Promise<void> {
  const seq = ++listSeq
  formatsReady = api.backendTry<PaperFormat[]>('format.list').then(answer => {
    if (seq !== listSeq) return
    // An older backend has no such method: the PDF uses the paper's own format.
    const formats = answer.ok ? answer.result : []
    const style = get().pdfStyle
    set({ formats, pdfStyle: formats.some((f) => f.id === style && f.available) ? style : PREPRINT })
  })
  return formatsReady
}

/** Set the PDF in another format, and render it. */
export async function choosePdfStyle(id: string): Promise<void> {
  const format = get().formats.find((f) => f.id === id)
  if (!format || !format.available) return
  set({ pdfStyle: id })
  const { info, settings, tabs, active, previewDoc } = get()
  if (info && settings) {
    const papers = { ...settings.papers, [info.repo]: { ...settings.papers[info.repo], open: tabs, active, previewDoc, pdfStyle: id } }
    set({ settings: { ...settings, papers } })
    void api.updateSettings({ papers })
  }
  await renderPdf()
}

// ---------------------------------------------------------------------------
// The bundle a journal is sent
// ---------------------------------------------------------------------------

export function listenToExport(): () => void {
  return api.onBackendLog((text) => {
    const now = get().exporting
    if (now?.phase === 'running') set({ exporting: { ...now, log: (now.log + text).slice(-100_000) } })
  })
}

function change(part: Partial<ExportState>): void {
  const now = get().exporting
  if (now) set({ exporting: { ...now, ...part } })
}

/** Open the Export Submission window, on the paper's own journal if it has one. A window already open is
 * left as it is: an export running in it goes on, and choices made in it stay. */
export async function openExport(): Promise<void> {
  const repo = get().info?.repo
  if (!repo || get().exporting) return
  if (!get().formats.length) await formatsReady
  const { formats, info, exporting, platform } = get()
  if (info?.repo !== repo || exporting) return
  const choices = journalChoices(formats)
  if (!choices.length) {
    notify('There is no journal format to export in. The backend lists none for this paper.')
    return
  }
  const first = choices[0]
  set({
    exporting: {
      journal: first.journal,
      format: sentLayout(first)?.id ?? first.layouts[0].id,
      folder: proposedFolder(info.repo, first.journal, platform),
      folderTyped: false,
      zip: true,
      phase: 'form',
      log: '',
      result: null,
      manifest: null,
      error: null,
    },
  })
}

export function closeExport(): void {
  if (get().exporting?.phase !== 'running') set({ exporting: null })
}

export function setExportJournal(journal: string): void {
  const { formats, info, exporting, platform } = get()
  const choice = journalChoices(formats).find((c) => c.journal === journal)
  if (!choice || !info || !exporting) return
  change({ journal, format: sentLayout(choice)?.id ?? choice.layouts[0].id, ...(exporting.folderTyped ? {} : { folder: proposedFolder(info.repo, journal, platform) }) })
}

/** A field was changed. What was wrong with the folder, said when Export was pressed, goes with the folder. */
export function setExportField(part: Partial<Pick<ExportState, 'format' | 'folder' | 'zip'>>): void {
  change({ ...part, ...('folder' in part ? { folderTyped: true, error: null } : {}) })
}

export async function pickExportFolder(): Promise<void> {
  const now = get().exporting
  if (!now) return
  const folder = await api.pickExportFolder(now.folder)
  if (folder) setExportField({ folder })
}

/** Build the bundle. The backend renders the paper, compiles the bundle on its own to prove it,
 * and writes nothing if it does not compile: that comes back as an error with the lines of the
 * LaTeX log that say why. */
export async function runExport(): Promise<void> {
  const { exporting: now, info, formats, platform } = get()
  if (!now || !info || now.phase === 'running') return
  const problem = exportFolderProblem(now.folder, info.repo, platform)
  if (problem) {
    change({ error: problem })
    return
  }
  const layout = formats.find((f) => f.id === now.format)?.layout ?? undefined
  change({ phase: 'running', log: '', error: null, result: null, manifest: null })
  const answer = await api.backendTry<ExportResult>('export.run', { journal: now.journal, out: now.folder.trim(), layout, zip: now.zip })
  if (!get().exporting) return
  if (!answer.ok) {
    change({ phase: 'failed', error: answer.message })
    return
  }
  const manifest = await api.exportManifest(answer.result.folder).catch(() => null)
  change({ phase: 'done', result: answer.result, manifest })
}

export function showExported(): void {
  const result = get().exporting?.result
  if (result) void api.showInFinder(result.zip ?? result.folder)
}

/** Back to the fields, after a failure or to build another. */
export function exportAgain(): void {
  change({ phase: 'form', error: null })
}
