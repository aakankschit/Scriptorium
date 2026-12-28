/** Figure cells in the editor: a Run button on the opening line of each cell that can
 * be run by itself, what the last run drew (or how it failed) in a block under the
 * cell, and a small picture under each line that places a figure file.
 *
 * The cells and figure lines are read from the buffer's text on every change, so the
 * buttons follow what is typed. What they show (the runs, the pictures) is kept
 * outside the editor's state and read through `FigureSource`: it changes without the
 * text changing, and `refreshFigures` says when. */

import { StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import { parseQmdCodeCells } from '@shared/qmdCells'
import { figureLines, offered, parseCells } from '../lib/cells'
import { shortcut } from '../lib/platform'
import { ranIn } from '../lib/pyenv'
import { useStore } from '../store'

/** The last run of a cell, as the block under it shows it. */
export interface CellRunView {
  status: 'running' | 'ok' | 'failed'
  /** When it was started: tells one run's block from the next. */
  at: number
  /** The cell's code as it was run, to say when the cell has changed since. */
  source: string
  /** The pictures it drew, as data: URLs. */
  images: string[]
  seconds?: number
  slow?: boolean
  limit?: number
  /** What went wrong, in a line. */
  error?: string
  /** The end of the traceback. */
  tail?: string
  warnings?: string[]
  /** The failure is the environment's (a package is missing), not the cell's. */
  environment?: boolean
}

/** A figure file's picture: a data: URL, or null when there is no such file to show. */
export interface FigureThumb {
  url: string | null
}

/** Where the editor reads what to show for one file, and whom it tells what was clicked. */
export interface FigureSource {
  run(label: string): CellRunView | undefined
  /** Undefined until the picture has been asked for and has come. */
  thumb(path: string): FigureThumb | undefined
  hidden(path: string): boolean
  /** The file has unsaved edits: running a cell will save it first, and the button says so. */
  dirty(): boolean
  onEdit?(line: number): void
  onRun(label: string): void
  onDismiss(label: string): void
  onToggle(path: string): void
  /** A figure line's picture is not here yet. */
  onWantThumb(path: string): void
  onShowEnvironment(): void
}

/** What the source shows has changed: draw the buttons and blocks again. */
export const refreshFigures = StateEffect.define<null>()

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** A button inside the editor: a press must not move the cursor or take the focus from the text. */
function button(className: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
  const node = el('button', className, text)
  node.type = 'button'
  node.title = title
  node.addEventListener('mousedown', (e) => e.preventDefault())
  node.addEventListener('click', (e) => {
    e.preventDefault()
    onClick()
  })
  return node
}

class EditCellButton extends WidgetType {
  constructor(private readonly line: number, private readonly source: FigureSource) {
    super()
  }
  eq(other: EditCellButton): boolean {
    return other.line === this.line && other.source === this.source
  }
  toDOM(): HTMLElement {
    const edit = button('cm-edit-cell', 'Edit', 'Edit this block with the Coding Agent', () => this.source.onEdit?.(this.line))
    edit.setAttribute('aria-label', `Edit code block at line ${this.line} with the Coding Agent`)
    return edit
  }
}

class RunButton extends WidgetType {
  constructor(
    private readonly label: string,
    private readonly running: boolean,
    private readonly dirty: boolean,
    private readonly source: FigureSource,
  ) {
    super()
  }
  eq(other: RunButton): boolean {
    return other.label === this.label && other.running === this.running && other.dirty === this.dirty
  }
  toDOM(): HTMLElement {
    const wrap = el('span', 'cm-cell-run')
    const text = this.running ? 'Running…' : this.dirty ? '▶ Save & Run' : '▶ Run'
    const runShortcut = shortcut('runCell', useStore.getState().platform)
    const title = this.running
      ? `${this.label} is running`
      : this.dirty
        ? `Save this file, then run ${this.label} by itself with the paper’s Python (${runShortcut})`
        : `Run ${this.label} by itself with the paper’s Python (${runShortcut})`
    const run = button('cm-run-button', text, title, () => this.source.onRun(this.label))
    run.disabled = this.running
    run.dataset.label = this.label
    wrap.append(run)
    return wrap
  }
}

class RunOutput extends WidgetType {
  constructor(
    private readonly label: string,
    private readonly run: CellRunView,
    private readonly stale: boolean,
    private readonly source: FigureSource,
  ) {
    super()
  }
  eq(other: RunOutput): boolean {
    return other.label === this.label && other.run.at === this.run.at && other.run.status === this.run.status && other.stale === this.stale
  }
  get estimatedHeight(): number {
    return this.run.status === 'running' ? 34 : this.run.images.length ? 260 : 120
  }
  toDOM(view: EditorView): HTMLElement {
    const run = this.run
    const box = el('div', 'cm-fig-out')
    box.dataset.status = run.status
    box.dataset.label = this.label
    const head = el('div', 'cm-fig-head')
    head.append(el('span', 'cm-fig-name', this.label))
    if (run.status === 'running') head.append(el('span', 'cm-fig-state', 'running…'))
    else if (run.status === 'failed') head.append(el('span', 'cm-fig-state failed', run.error ?? 'failed'))
    else if (run.seconds !== undefined) {
      const slow = !!run.slow
      const text = slow ? `ran in ${ranIn(run.seconds)}, slower than this paper’s limit of ${run.limit ?? 10} s for a cell` : `ran in ${ranIn(run.seconds)}`
      head.append(el('span', 'cm-fig-state' + (slow ? ' slow' : ''), text))
    }
    if (this.stale && run.status !== 'running') head.append(el('span', 'cm-fig-state stale', 'the cell has changed since'))
    head.append(el('span', 'cm-fig-space'))
    if (run.status !== 'running') {
      head.append(button('cm-fig-close', '✕', 'Put this output away', () => this.source.onDismiss(this.label)))
    }
    box.append(head)
    for (const url of run.images) {
      const img = el('img', 'cm-fig-image')
      img.alt = `What ${this.label} drew`
      // drawn at twice its size (see RUN_DPI), shown at its own; the block's height is known only once it has loaded
      img.addEventListener('load', () => {
        img.style.width = Math.round(img.naturalWidth / 2) + 'px'
        view.requestMeasure()
      })
      img.src = url
      box.append(img)
    }
    if (run.status === 'ok' && !run.images.length) box.append(el('div', 'cm-fig-note', 'The cell ran and drew nothing.'))
    if (run.tail) box.append(el('pre', 'cm-fig-error', run.tail))
    if (run.environment) {
      const note = el('div', 'cm-fig-note')
      note.append('The paper’s Python lacks something this cell needs. ')
      note.append(button('cm-fig-link', 'Python environment…', 'See what is missing and how to add it', () => this.source.onShowEnvironment()))
      box.append(note)
    }
    for (const warning of run.warnings ?? []) box.append(el('div', 'cm-fig-note', warning))
    return box
  }
}

class ThumbToggle extends WidgetType {
  constructor(
    private readonly path: string,
    private readonly state: 'shown' | 'hidden' | 'missing' | 'loading',
    private readonly source: FigureSource,
  ) {
    super()
  }
  eq(other: ThumbToggle): boolean {
    return other.path === this.path && other.state === this.state
  }
  toDOM(): HTMLElement {
    const wrap = el('span', 'cm-thumb-toggle')
    if (this.state === 'missing') wrap.append(el('span', 'cm-thumb-missing', 'no picture at this path yet'))
    else if (this.state !== 'loading') {
      const shown = this.state === 'shown'
      const toggle = button('cm-thumb-button', shown ? '▾ picture' : '▸ picture', shown ? 'Hide the picture under this line' : 'Show the picture under this line', () =>
        this.source.onToggle(this.path),
      )
      toggle.setAttribute('aria-expanded', String(shown))
      wrap.append(toggle)
    }
    return wrap
  }
}

class Thumb extends WidgetType {
  constructor(
    private readonly path: string,
    private readonly url: string,
  ) {
    super()
  }
  eq(other: Thumb): boolean {
    return other.path === this.path && other.url === this.url
  }
  get estimatedHeight(): number {
    return 180
  }
  toDOM(view: EditorView): HTMLElement {
    const box = el('div', 'cm-fig-thumb')
    const img = el('img', 'cm-fig-image')
    img.alt = this.path
    img.title = this.path
    img.addEventListener('load', () => view.requestMeasure())
    img.src = this.url
    box.append(img)
    return box
  }
}

function build(state: EditorState, source: FigureSource): DecorationSet {
  const doc = state.doc
  const text = doc.toString()
  const marks: Range<Decoration>[] = []
  const dirty = source.dirty()
  const cells = parseCells(text)
  // the run, and its output, belong to the cell the backend runs for the label: the first under it
  for (const cell of cells) {
    if (!offered(cells, cell) || cell.start > doc.lines || cell.end > doc.lines) continue
    const run = source.run(cell.label)
    marks.push(Decoration.widget({ widget: new RunButton(cell.label, run?.status === 'running', dirty, source), side: 1 }).range(doc.line(cell.start).to))
    if (run) {
      const stale = run.source !== cell.source
      marks.push(Decoration.widget({ widget: new RunOutput(cell.label, run, stale, source), block: true, side: 1 }).range(doc.line(cell.end).to))
    }
  }
  // Editing is also available for unlabelled, setup, R and Julia cells.
  if (source.onEdit) {
    for (const cell of parseQmdCodeCells(text)) {
      marks.push(Decoration.widget({ widget: new EditCellButton(cell.start, source), side: 2 }).range(doc.line(cell.start).to))
    }
  }
  const wanted: string[] = []
  for (const figure of figureLines(text)) {
    if (figure.line > doc.lines) continue
    const at = doc.line(figure.line).to
    const thumb = source.thumb(figure.path)
    if (!thumb) wanted.push(figure.path)
    const hidden = source.hidden(figure.path)
    const shows = !!thumb?.url && !hidden
    const stateName = !thumb ? 'loading' : !thumb.url ? 'missing' : hidden ? 'hidden' : 'shown'
    marks.push(Decoration.widget({ widget: new ThumbToggle(figure.path, stateName, source), side: 1 }).range(at))
    if (shows) marks.push(Decoration.widget({ widget: new Thumb(figure.path, thumb.url!), block: true, side: 2 }).range(at))
  }
  // asked for after this update is over: the answer changes what is shown
  if (wanted.length) queueMicrotask(() => wanted.forEach((path) => source.onWantThumb(path)))
  return Decoration.set(marks, true)
}

/** The buttons, outputs and pictures for one buffer. */
export function figureExtension(source: FigureSource): Extension {
  return StateField.define<DecorationSet>({
    create: (state) => build(state, source),
    update(value, tr) {
      if (tr.docChanged || tr.effects.some((effect) => effect.is(refreshFigures))) return build(tr.state, source)
      return value
    },
    provide: (field) => EditorView.decorations.from(field),
  })
}
