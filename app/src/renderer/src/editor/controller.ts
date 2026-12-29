/** The editor: one CodeMirror view, and a buffer (text, undo history, cursor)
 * for every open file. React draws around it; the text itself lives here. */

import { EditorSelection, EditorState, type StateEffect, type Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { insertCitation } from '../lib/citations'
import { countUnknown, refreshCitations, type CitationSource } from './citations'
import { bufferExtensions, compareCompartment, compareExtension, flashLine, inspectEdit, proposalExtensions, setChangeMarks, setCommentMarks, type ChangeMark, type CommentMark } from './extensions'
import { setCommentButtonHidden } from './commentButton'
import { changeBars, changeBarsCompartment } from './changeBars'
import { refreshFigures, type FigureSource } from './figures'

export interface CursorInfo {
  path: string
  /** 1-based. */
  line: number
  column: number
  lineText: string
}

type Listener<T> = (value: T) => void

export class EditorController {
  private view: EditorView | null = null
  private buffers = new Map<string, EditorState>()
  private saved = new Map<string, Text>()
  /** Where each buffer was scrolled to when it was last showing. */
  private scrolls = new Map<string, StateEffect<unknown>>()
  private current: string | null = null
  private changeListeners = new Set<Listener<string>>()
  private cursorListeners = new Set<Listener<CursorInfo>>()
  private layoutListeners = new Set<() => void>()
  private scrollListeners = new Set<() => void>()
  private readonly onScrolled = (): void => this.scrollListeners.forEach((fn) => fn())
  private flashTimer: ReturnType<typeof setTimeout> | undefined
  /** The file whose proposed edit the view shows in place of its buffer, if any. */
  private proposal: string | null = null
  private proposalListeners = new Set<Listener<string | null>>()
  /** The files whose buffers are compared with another version. */
  private compared = new Map<string, boolean>()
  /** Each file's text at the last version, for the bars beside the lines changed since; null for none. */
  private baselines = new Map<string, string | null>()
  /** Where each file's buffer reads its cell runs and figure pictures from. */
  private figureSource: ((path: string) => FigureSource) | null = null
  /** Where Markdown buffers read the paper's references. */
  private citationSource: CitationSource | null = null

  /** Name where buffers get what their figure cells show. It applies to files loaded from then on. */
  setFigureSource(source: (path: string) => FigureSource): void {
    this.figureSource = source
  }

  /** Name where buffers get the paper's references. It applies to files loaded from then on. */
  setCitationSource(source: CitationSource): void {
    this.citationSource = source
  }

  /** The paper's references have changed: mark the citations of the showing file again. A buffer that
   * is not showing is marked again when it is next shown. */
  refreshCitations(): void {
    if (this.view && this.current && !this.proposal) this.view.dispatch({ effects: refreshCitations.of(null) })
  }

  /** How many citations of a file the paper's references do not have, spelled so; null for a file
   * that is not open. */
  unknownCitations(path: string): number | null {
    const state = this.state(path)
    if (!state || !/\.(qmd|md|markdown)$/i.test(path)) return null
    return countUnknown(state, this.citationSource?.keys() ?? null)
  }

  /** Whether the showing file is Markdown or Quarto that can be typed in now (not a proposed edit). */
  canCite(path: string | null): boolean {
    return !!path && path === this.current && !!this.view && !this.proposal && /\.(qmd|md|markdown)$/i.test(path)
  }

  /** The text from `from` to `to` of the showing file, or null when nothing is showing. */
  slice(from: number, to: number): string | null {
    if (!this.view || this.proposal) return null
    const doc = this.view.state.doc
    return from >= 0 && to <= doc.length && from <= to ? doc.sliceString(from, to) : null
  }

  /** Cite `keys` in the showing file, as one edit that can be undone, the cursor after it: in place of
   * `replace` (a citation being typed, or a key to replace), else where the cursor is. False when there
   * is no file to write in. A key that cannot be cited throws, and nothing is written. The keyboard is
   * left where it is: the palette that asked may stay open. */
  cite(path: string, keys: string[], replace?: { from: number; to: number }): boolean {
    const view = this.view
    if (!view || path !== this.current || this.proposal) return false
    const state = view.state
    const change = insertCitation(state.doc.toString(), state.selection.main.head, keys, replace)
    view.dispatch({
      changes: change,
      selection: EditorSelection.cursor(change.from + change.insert.length),
      scrollIntoView: true,
      userEvent: 'input.complete',
    })
    return true
  }

  /** What a file's figure cells show has changed (a run ended, a picture came): draw them again.
   * A buffer that is not showing is drawn again when it is next shown. */
  refreshFigures(path: string): void {
    if (this.view && path === this.current && !this.proposal) this.view.dispatch({ effects: refreshFigures.of(null) })
  }

  get active(): string | null {
    return this.current
  }

  onChange(fn: Listener<string>): () => void {
    this.changeListeners.add(fn)
    return () => this.changeListeners.delete(fn)
  }

  onCursor(fn: Listener<CursorInfo>): () => void {
    this.cursorListeners.add(fn)
    return () => this.cursorListeners.delete(fn)
  }

  /** Told when lines of the showing file change height or place, and when another file is shown. */
  onLayout(fn: () => void): () => void {
    this.layoutListeners.add(fn)
    return () => this.layoutListeners.delete(fn)
  }

  onScroll(fn: () => void): () => void {
    this.scrollListeners.add(fn)
    return () => this.scrollListeners.delete(fn)
  }

  /** Told when a proposed edit starts or stops being shown (with its file, or null). */
  onProposal(fn: Listener<string | null>): () => void {
    this.proposalListeners.add(fn)
    return () => this.proposalListeners.delete(fn)
  }

  get proposing(): string | null {
    return this.proposal
  }

  /** Show, in place of a file's buffer, the file as an edit would leave it: the changes
   * marked against `before`. Nothing can be typed, and the buffer underneath is not touched. */
  showProposal(path: string, before: string, after: string, line?: number): void {
    if (!this.view || !this.buffers.has(path)) return
    if (this.proposal) this.endProposal()
    this.show(path)
    this.buffers.set(path, this.view.state)
    this.scrolls.set(path, this.view.scrollSnapshot())
    this.proposal = path
    this.view.setState(EditorState.create({ doc: after, extensions: proposalExtensions(path, before, () => this.emitLayout()) }))
    if (line) this.goto(line, false)
    this.proposalListeners.forEach((fn) => fn(path))
    this.emitLayout()
  }

  /** Go back from a proposed edit to the file's own buffer. */
  endProposal(): void {
    const path = this.proposal
    if (!path) return
    this.proposal = null
    const back = this.buffers.get(path)
    if (this.view && back && this.current === path) {
      this.view.setState(back)
      const scroll = this.scrolls.get(path)
      this.view.dispatch({ effects: scroll ? [scroll, refreshFigures.of(null), refreshCitations.of(null)] : [refreshFigures.of(null), refreshCitations.of(null)] })
    }
    this.proposalListeners.forEach((fn) => fn(null))
    this.emitCursor()
    this.emitLayout()
  }

  /** Compare a file's buffer, as it is typed in, with `original` (an earlier version of the file);
   * null shows the file plain again. */
  compare(path: string, original: string | null): void {
    const state = this.state(path)
    if (!state) return
    // while it is compared, the comparison says it all: no bars beside it
    const effects = [
      compareCompartment.reconfigure(original === null ? [] : compareExtension(original)),
      changeBarsCompartment.reconfigure(original === null ? changeBars(this.baselines.get(path) ?? null) : []),
    ]
    if (path === this.current && this.view && !this.proposal) this.view.dispatch({ effects })
    else this.buffers.set(path, state.update({ effects }).state)
    this.compared.set(path, original !== null)
    if (path === this.current) this.emitLayout()
  }

  /** The file's text at the last version (null: there is none): bars mark the lines changed since. */
  setBaseline(path: string, original: string | null): void {
    const state = this.state(path)
    if (!state || (this.baselines.has(path) && this.baselines.get(path) === original)) return
    this.baselines.set(path, original)
    if (this.compared.get(path)) return
    const effects = changeBarsCompartment.reconfigure(changeBars(original))
    if (path === this.current && this.view && !this.proposal) this.view.dispatch({ effects })
    else this.buffers.set(path, state.update({ effects }).state)
  }

  /** Whether a file's buffer is being compared with another version. */
  comparing(path: string): boolean {
    return this.compared.get(path) === true
  }

  /** Put the editor in `parent`. */
  attach(parent: HTMLElement): void {
    this.detach()
    const state = this.current ? this.buffers.get(this.current) : undefined
    this.view = new EditorView({ parent, state: state ?? EditorState.create({ doc: '' }) })
    this.view.scrollDOM.addEventListener('scroll', this.onScrolled, { passive: true })
    if (state) this.view.focus()
    this.emitLayout()
  }

  detach(): void {
    if (!this.view) return
    this.endProposal()
    if (this.current) this.buffers.set(this.current, this.view.state)
    this.view.scrollDOM.removeEventListener('scroll', this.onScrolled)
    this.view.destroy()
    this.view = null
  }

  /** Mark the lines of the showing file that comments are about. */
  setCommentMarks(marks: CommentMark[]): void {
    this.view?.dispatch({ effects: setCommentMarks.of(marks) })
  }

  /** Mark the words of the showing file that were changed for a comment and still stand. */
  setChangeMarks(path: string, marks: ChangeMark[]): void {
    if (this.view && path === this.current && !this.proposal) this.view.dispatch({ effects: setChangeMarks.of(marks) })
  }

  /** How far down the document each line starts, in pixels; null with no file showing. */
  lineTops(lines: number[]): number[] | null {
    const view = this.view
    if (!view || !this.current) return null
    const doc = view.state.doc
    return lines.map((line) => view.lineBlockAt(doc.line(Math.max(1, Math.min(line, doc.lines))).from).top)
  }

  /** Where the top of the document is on the screen (above the editor once it is scrolled). */
  documentTop(): number | null {
    return this.view && this.current ? this.view.documentTop : null
  }

  scrollBy(pixels: number): void {
    if (this.view) this.view.scrollDOM.scrollTop += pixels
  }

  private emitLayout(): void {
    this.layoutListeners.forEach((fn) => fn())
  }

  has(path: string): boolean {
    return this.buffers.has(path)
  }

  paths(): string[] {
    return [...this.buffers.keys()]
  }

  /** Make a buffer for a file, from its text on disk. */
  load(path: string, text: string): void {
    if (this.buffers.has(path)) return
    const state = EditorState.create({
      doc: text,
      extensions: bufferExtensions(
        path,
        {
          onDocChange: () => this.changeListeners.forEach((fn) => fn(path)),
          onSelection: () => this.emitCursor(),
          onLayout: () => this.emitLayout(),
        },
        this.figureSource?.(path),
        this.citationSource ?? undefined,
      ),
    })
    this.buffers.set(path, state)
    this.saved.set(path, state.doc)
  }

  /** Show a file's buffer in the view. */
  show(path: string): void {
    this.endProposal() // choosing a file is choosing to look at the file
    const next = this.buffers.get(path)
    if (!next || path === this.current) return
    if (this.view && this.current && this.buffers.has(this.current)) {
      this.buffers.set(this.current, this.view.state)
      this.scrolls.set(this.current, this.view.scrollSnapshot())
    }
    this.current = path
    if (this.view) {
      this.view.setState(next)
      const scroll = this.scrolls.get(path)
      // what the figure cells show may have changed while the buffer was put away
      this.view.dispatch({ effects: [scroll ?? EditorView.scrollIntoView(next.selection.main.head, { y: 'start' }), refreshFigures.of(null), refreshCitations.of(null)] })
    }
    this.emitCursor()
    this.emitLayout()
  }

  close(path: string): void {
    if (this.proposal === path) this.endProposal()
    this.buffers.delete(path)
    this.saved.delete(path)
    this.scrolls.delete(path)
    this.compared.delete(path)
    this.baselines.delete(path)
    if (this.current === path) {
      this.current = null
      this.view?.setState(EditorState.create({ doc: '' }))
      this.emitLayout()
    }
  }

  closeAll(): void {
    for (const path of this.paths()) this.close(path)
  }

  /** A file's own buffer: what the view holds, unless the view is showing a proposed edit over it. */
  private state(path: string): EditorState | undefined {
    return path === this.current && this.view && !this.proposal ? this.view.state : this.buffers.get(path)
  }

  text(path: string): string | undefined {
    return this.state(path)?.doc.toString()
  }

  isDirty(path: string): boolean {
    const state = this.state(path)
    const saved = this.saved.get(path)
    return !!state && !!saved && !state.doc.eq(saved)
  }

  /** The buffer's text is now what is on disk. */
  markSaved(path: string): void {
    const state = this.state(path)
    if (state) this.saved.set(path, state.doc)
  }

  /** The text last read from or written to disk. */
  savedText(path: string): string | undefined {
    return this.saved.get(path)?.toString()
  }

  /** Replace a buffer with new text from disk, keeping the cursor where it can. */
  replaceFromDisk(path: string, text: string): void {
    const state = this.state(path)
    if (!state) return
    if (state.doc.toString() === text) {
      this.saved.set(path, state.doc)
      return
    }
    const head = Math.min(state.selection.main.head, text.length)
    const tr = state.update({
      changes: { from: 0, to: state.doc.length, insert: text },
      selection: EditorSelection.cursor(head),
    })
    // before the change is announced, so that the buffer is not taken for edited
    this.saved.set(path, tr.state.doc)
    if (path === this.current && this.view && !this.proposal) this.view.dispatch(tr)
    else this.buffers.set(path, tr.state)
  }

  /** Replace `from`–`to` of a file's buffer with `insert`, as one edit that Undo takes back. */
  replaceRange(path: string, from: number, to: number, insert: string): boolean {
    const state = this.state(path)
    if (!state || from < 0 || to > state.doc.length || from > to) return false
    const spec = { changes: { from, to, insert }, selection: EditorSelection.cursor(from + insert.length), scrollIntoView: true, userEvent: 'input' }
    if (path === this.current && this.view && !this.proposal) this.view.dispatch(spec)
    else {
      this.buffers.set(path, state.update(spec).state)
      this.changeListeners.forEach((fn) => fn(path))
    }
    return true
  }

  inspect(path: string, range: { from: number; to: number } | null): void {
    const view = this.view
    if (view && path === this.current && !this.proposal) {
      if (!range) view.dispatch({ effects: inspectEdit.of(null) })
      else if (range.from >= 0 && range.from <= range.to && range.to <= view.state.doc.length) {
        view.dispatch({
          selection: EditorSelection.cursor(range.from),
          effects: [inspectEdit.of(range), EditorView.scrollIntoView(range.from, { y: 'center' })],
        })
        view.focus()
      }
    } else if (!range) {
      // The old banner can unmount after the next tab is already showing.
      const state = this.buffers.get(path)
      if (state) this.buffers.set(path, state.update({ effects: inspectEdit.of(null) }).state)
    }
  }

  /** Move the cursor to a line of the file that is showing, and bring it into view. */
  goto(line: number, focus = true): void {
    const view = this.view
    if (!view) return
    const target = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)))
    view.dispatch({
      selection: EditorSelection.cursor(target.from),
      effects: [EditorView.scrollIntoView(target.from, { y: 'center' }), flashLine.of(target.from)],
    })
    clearTimeout(this.flashTimer)
    this.flashTimer = setTimeout(() => this.view?.dispatch({ effects: flashLine.of(null) }), 1600)
    if (focus) view.focus()
  }

  focus(): void {
    this.view?.focus()
  }

  /** The text selected in the showing file, if any, with the lines it runs over. */
  selection() {
    if (!this.view) return null
    const { from, to } = this.view.state.selection.main
    if (from === to) return null
    const doc = this.view.state.doc
    const start = doc.lineAt(from)
    const end = doc.lineAt(to)
    return {
      from, to, text: doc.sliceString(from, to), fromLine: start.number, toLine: end.number,
      fromColumn: from - start.from + 1, toColumn: to - end.from + 1,
    }
  }

  /** Hide the Comment button beside the selection, or show it again. */
  hideCommentButton(hidden: boolean): void {
    setCommentButtonHidden(hidden, this.view)
  }

  /** Preserve a selected passage. Without one, a secondary click targets the word under the pointer. */
  commentRangeAt(x: number, y: number) {
    const view = this.view
    if (!view || !this.current || this.proposal) return null
    const pos = view.posAtCoords({ x, y })
    const selection = view.state.selection.main
    const range = !selection.empty && (pos === null || (pos >= selection.from && pos <= selection.to))
      ? selection
      : pos === null ? null : view.state.wordAt(pos)
    if (!range || !view.state.sliceDoc(range.from, range.to).trim()) return null
    return { path: this.current, from: range.from, to: range.to, text: view.state.doc.toString() }
  }

  /** The selection of the showing file, as offsets into its text, with the text; null when nothing is selected. */
  selectionRange(): { path: string; from: number; to: number; text: string } | null {
    if (!this.view || !this.current || this.proposal) return null
    const { from, to } = this.view.state.selection.main
    if (from === to) return null
    return { path: this.current, from, to, text: this.view.state.doc.toString() }
  }

  cursor(): CursorInfo | null {
    if (!this.view || !this.current) return null
    const head = this.view.state.selection.main.head
    const line = this.view.state.doc.lineAt(head)
    return { path: this.current, line: line.number, column: head - line.from + 1, lineText: line.text }
  }

  private emitCursor(): void {
    const info = this.cursor()
    if (info) this.cursorListeners.forEach((fn) => fn(info))
  }
}

export const editor = new EditorController()
