/** The editor: one CodeMirror view, and a buffer (text, undo history, cursor)
 * for every open file. React draws around it; the text itself lives here. */

import { EditorSelection, EditorState, type StateEffect, type Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { bufferExtensions, flashLine, setCommentMarks, type CommentMark } from './extensions'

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
    if (this.current) this.buffers.set(this.current, this.view.state)
    this.view.scrollDOM.removeEventListener('scroll', this.onScrolled)
    this.view.destroy()
    this.view = null
  }

  /** Mark the lines of the showing file that comments are about. */
  setCommentMarks(marks: CommentMark[]): void {
    this.view?.dispatch({ effects: setCommentMarks.of(marks) })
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
      extensions: bufferExtensions(path, {
        onDocChange: () => this.changeListeners.forEach((fn) => fn(path)),
        onSelection: () => this.emitCursor(),
        onLayout: () => this.emitLayout(),
      }),
    })
    this.buffers.set(path, state)
    this.saved.set(path, state.doc)
  }

  /** Show a file's buffer in the view. */
  show(path: string): void {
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
      this.view.dispatch({ effects: scroll ?? EditorView.scrollIntoView(next.selection.main.head, { y: 'start' }) })
    }
    this.emitCursor()
    this.emitLayout()
  }

  close(path: string): void {
    this.buffers.delete(path)
    this.saved.delete(path)
    this.scrolls.delete(path)
    if (this.current === path) {
      this.current = null
      this.view?.setState(EditorState.create({ doc: '' }))
      this.emitLayout()
    }
  }

  closeAll(): void {
    for (const path of this.paths()) this.close(path)
  }

  private state(path: string): EditorState | undefined {
    return path === this.current && this.view ? this.view.state : this.buffers.get(path)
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
    if (path === this.current && this.view) this.view.dispatch(tr)
    else this.buffers.set(path, tr.state)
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
