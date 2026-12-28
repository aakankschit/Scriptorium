/** Figure cells in the window: running one, keeping what it drew for the editor to show
 * under it, and the small pictures under the lines that place a figure file. */

import type { FigRun } from '@shared/types'
import { notify, save } from './actions'
import { editCodeCell } from './chat'
import { editor } from './editor/controller'
import type { CellRunView, FigureThumb } from './editor/figures'
import { cellAt, parseCells } from './lib/cells'
import { checkEnv, openPython } from './python'
import { get, useStore } from './store'

const api = window.api
/** A cell's picture is drawn at twice the size it is shown at, so that it is sharp on a Mac's screen. */
const RUN_DPI = 300
/** Each file's cell runs, by label. */
const runs = new Map<string, Record<string, CellRunView>>()
/** Each figure line's picture, by its file and the path written on the line. */
const thumbs = new Map<string, FigureThumb>()
const asked = new Set<string>()
const hidden = new Set<string>()
const key = (file: string, path: string): string => file + '\n' + path
/** Counts the papers opened. A run or a picture that comes back after another paper was opened is
 * dropped: the same file name there is another file. */
let paperSeq = 0

editor.setFigureSource((file) => ({
  run: (label) => runs.get(file)?.[label],
  thumb: (path) => thumbs.get(key(file, path)),
  hidden: (path) => hidden.has(key(file, path)),
  dirty: () => editor.isDirty(file),
  onEdit: /\.qmd$/i.test(file) ? (line) => void editCodeCell(line) : undefined,
  onRun: (label) => void runCell(file, label),
  onDismiss: (label) => {
    const { [label]: _gone, ...rest } = runs.get(file) ?? {}
    runs.set(file, rest)
    editor.refreshFigures(file)
  },
  onToggle: (path) => {
    const k = key(file, path)
    if (hidden.has(k)) {
      hidden.delete(k)
      void loadThumb(file, path, true) // shown again: as the file is now
    } else hidden.add(k)
    editor.refreshFigures(file)
  },
  onWantThumb: (path) => void loadThumb(file, path),
  onShowEnvironment: openPython,
}))

// the Run buttons say "Save & Run" while the file has unsaved edits: saving changes that without changing the text
useStore.subscribe((state, before) => {
  if (state.active && state.dirty[state.active] !== before.dirty[state.active]) editor.refreshFigures(state.active)
})

function setRun(file: string, label: string, run: CellRunView): void {
  runs.set(file, { ...runs.get(file), [label]: run })
  editor.refreshFigures(file)
}

async function loadThumb(file: string, path: string, again = false): Promise<void> {
  const k = key(file, path)
  if (asked.has(k) && !again) return
  asked.add(k)
  const seq = paperSeq
  let url: string | null = null
  try {
    url = (await api.figure(path, file))?.url ?? null
  } catch {
    // unreadable is shown as missing
  }
  if (seq !== paperSeq) return
  if (thumbs.get(k)?.url === url && thumbs.has(k)) return
  thumbs.set(k, { url })
  editor.refreshFigures(file)
}

/** The figure files may have been written again (a render exports them): read the pictures of every open
 * file afresh, not only the showing one's, since another tab shows what it has kept when it is chosen. A file
 * that is no longer open has its pictures asked for again if it is opened again. */
export function refreshThumbs(): void {
  const open = new Set(get().tabs)
  for (const k of [...asked]) {
    const [file, path] = k.split('\n')
    if (open.has(file)) void loadThumb(file, path, true)
    else {
      asked.delete(k)
      thumbs.delete(k)
    }
  }
}

/** A paper was opened: nothing of the last one's cells or pictures applies. */
export function resetFigures(): void {
  paperSeq++
  runs.clear()
  thumbs.clear()
  asked.clear()
  hidden.clear()
}

/**
 * Run one figure cell by itself, with the paper's Python, and show what it drew under it.
 * The backend runs the cell as the file has it on disk, so a file with unsaved edits is
 * saved first (the button says "Save & Run" then): what runs is what is on screen.
 */
export async function runCell(file: string, label: string): Promise<void> {
  if (runs.get(file)?.[label]?.status === 'running') return
  const seq = paperSeq
  if (editor.isDirty(file) && !(await save(file))) return
  if (seq !== paperSeq) return
  const cell = parseCells(editor.text(file) ?? get().texts[file] ?? '').find((c) => c.label === label)
  const at = Date.now()
  const source = cell?.source ?? ''
  setRun(file, label, { status: 'running', at, source, images: [] })
  const answer = await api.backendTry<FigRun>('fig.run', { file, label, dpi: RUN_DPI })
  if (seq !== paperSeq) return // another paper was opened while it ran
  if (!answer.ok) {
    setRun(file, label, { status: 'failed', at, source, images: [], error: 'could not be run', tail: answer.message })
    return
  }
  const res = answer.result
  if (res.error) {
    // the interpreter could not be started, or a module the cell (or the helpers) imports is not installed
    const environment = res.exit === 127 || /ModuleNotFoundError|No module named/.test(res.tail ?? '')
    setRun(file, label, { status: 'failed', at, source, images: [], error: res.error === 'cell failed' ? 'failed' : res.error, tail: res.tail?.trimEnd(), environment })
    // the Python may have gone or lost a package since it was last looked at
    if (environment) void checkEnv()
    return
  }
  const images: string[] = []
  for (const rel of res.images) {
    try {
      images.push(await api.image(rel))
    } catch {
      // a picture that cannot be read is left out; the time still shows
    }
  }
  if (seq !== paperSeq) return
  setRun(file, label, { status: 'ok', at, source, images, seconds: res.seconds, slow: res.slow, limit: res.limit_seconds, warnings: res.warnings })
}

/** Run the cell the cursor is in. */
export async function runCellAtCursor(): Promise<void> {
  const at = editor.cursor()
  if (!at) return
  const cell = cellAt(parseCells(editor.text(at.path) ?? ''), at.line)
  if (cell) await runCell(at.path, cell.label)
  else notify('Put the cursor in a Python cell that has a label, then run it.', 'info')
}
