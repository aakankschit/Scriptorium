/** Bars in the margin beside the lines that differ from the last version of the file. A click on one
 * opens what was there below the lines, with Put back and Copy; a click again closes it.
 *
 * The comparison is made again as the text is typed in, line by line (cheap: a line that is the same
 * in both is one character to the comparison). */

import { Compartment, RangeSet, StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, GutterMarker, ViewPlugin, WidgetType, gutter, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { lineChunks, type LineChunk } from '../lib/lineDiff'

export const changeBarsCompartment = new Compartment()

/** Open (or, with null, close) what was there for the stretch of changed lines that starts at line `from` (0-based). */
const openChunk = StateEffect.define<number | null>()
/** The comparison made again, after a pause in typing. */
const setChunks = StateEffect.define<LineChunk[]>()

/** Up to this size a file is compared again on every keystroke; above it, once typing pauses (a long file
 * that differs a lot from its last version takes some milliseconds to compare, too long for each key). */
const AT_ONCE = 40_000
const PAUSE = 250

interface Bars {
  original: string
  chunks: LineChunk[]
  /** The `fromB` of the stretch that is open, if one is. */
  open: number | null
}

function kindOf(c: LineChunk): 'added' | 'deleted' | 'changed' {
  if (c.fromA === c.toA) return 'added'
  if (c.fromB === c.toB) return 'deleted'
  return 'changed'
}

class BarMarker extends GutterMarker {
  constructor(readonly kind: 'added' | 'deleted' | 'changed') {
    super()
  }
  eq(other: BarMarker): boolean {
    return other.kind === this.kind
  }
  toDOM(): HTMLElement {
    const el = document.createElement('div')
    el.className = 'cm-change-bar'
    el.dataset.kind = this.kind
    el.title =
      this.kind === 'added'
        ? 'Added since the last version: click to see, or take out'
        : this.kind === 'deleted'
          ? 'Lines taken out here since the last version: click to see them'
          : 'Changed since the last version: click to see what was there'
    return el
  }
}

const markers = { added: new BarMarker('added'), deleted: new BarMarker('deleted'), changed: new BarMarker('changed') }

/** The lines of the original that a stretch replaced. */
function oldLines(original: string, c: LineChunk): string {
  return original.split('\n').slice(c.fromA, c.toA).join('\n')
}

/** The change that puts a stretch back as it was. */
function putBack(state: EditorState, original: string, c: LineChunk): { from: number; to: number; insert: string } {
  const doc = state.doc
  const old = oldLines(original, c)
  if (c.fromB === c.toB) {
    // lines taken out: they go back in before the line that is there now, or after the last
    if (c.fromB < doc.lines) return { from: doc.line(c.fromB + 1).from, to: doc.line(c.fromB + 1).from, insert: old + '\n' }
    return { from: doc.length, to: doc.length, insert: '\n' + old }
  }
  const from = doc.line(c.fromB + 1).from
  const to = doc.line(c.toB).to
  if (c.fromA === c.toA) {
    // lines added: they go, with one line end
    if (c.toB < doc.lines) return { from, to: doc.line(c.toB + 1).from, insert: '' }
    return { from: Math.max(0, from - 1), to, insert: '' }
  }
  return { from, to, insert: old }
}

class WasThere extends WidgetType {
  constructor(
    readonly original: string,
    readonly chunk: LineChunk,
  ) {
    super()
  }
  eq(other: WasThere): boolean {
    return other.original === this.original && other.chunk.fromA === this.chunk.fromA && other.chunk.toA === this.chunk.toA && other.chunk.fromB === this.chunk.fromB && other.chunk.toB === this.chunk.toB
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div')
    box.className = 'cm-was-there'
    const head = document.createElement('div')
    head.className = 'cm-was-there-head'
    const kind = kindOf(this.chunk)
    const label = document.createElement('span')
    label.textContent = kind === 'added' ? 'Not in the last version.' : 'In the last version:'
    head.append(label)
    const spacer = document.createElement('span')
    spacer.style.flex = '1'
    head.append(spacer)
    const button = (text: string, title: string, run: () => void): void => {
      const b = document.createElement('button')
      b.textContent = text
      b.title = title
      b.onmousedown = (e) => {
        e.preventDefault()
        run()
      }
      head.append(b)
    }
    button(kind === 'added' ? 'Take out' : 'Put back', kind === 'added' ? 'Take these lines out again' : 'Put back what was here in the last version', () => {
      view.dispatch({ changes: putBack(view.state, this.original, this.chunk), effects: openChunk.of(null), userEvent: 'input' })
    })
    if (kind !== 'added') button('Copy', 'Copy what was here', () => void navigator.clipboard.writeText(oldLines(this.original, this.chunk)))
    button('Close', 'Close', () => view.dispatch({ effects: openChunk.of(null) }))
    box.append(head)
    if (kind !== 'added') {
      const old = document.createElement('div')
      old.className = 'cm-was-there-text'
      old.textContent = oldLines(this.original, this.chunk)
      box.append(old)
    }
    return box
  }
  ignoreEvent(): boolean {
    return true
  }
}

function decorations(state: EditorState, bars: Bars): DecorationSet {
  if (bars.open === null) return Decoration.none
  const c = bars.chunks.find((x) => x.fromB === bars.open)
  if (!c) return Decoration.none
  const doc = state.doc
  const above = c.fromB === c.toB && c.fromB === 0 // lines taken out at the very top: shown above the first line
  const widget = Decoration.widget({ widget: new WasThere(bars.original, c), block: true, side: above ? -1 : 1 })
  const at = above ? 0 : doc.line(Math.max(1, Math.min(c.fromB === c.toB ? c.fromB : c.toB, doc.lines))).to
  const ranges: Range<Decoration>[] = [widget.range(at)]
  return Decoration.set(ranges)
}

function barsField(original: string): StateField<Bars> {
  return StateField.define<Bars>({
    create: (state) => ({ original, chunks: lineChunks(original, state.doc.toString()), open: null }),
    update(value, tr) {
      let next = value
      if (tr.docChanged) next = { ...next, chunks: tr.newDoc.length <= AT_ONCE ? lineChunks(next.original, tr.newDoc.toString()) : next.chunks, open: null }
      for (const e of tr.effects) {
        if (e.is(openChunk)) next = { ...next, open: e.value }
        if (e.is(setChunks)) next = { ...next, chunks: e.value }
      }
      return next
    },
    provide: (field) => [
      ViewPlugin.fromClass(
        class {
          timer: ReturnType<typeof setTimeout> | undefined
          constructor(readonly view: EditorView) {}
          update(update: ViewUpdate): void {
            if (!update.docChanged || update.state.doc.length <= AT_ONCE) return
            clearTimeout(this.timer)
            this.timer = setTimeout(() => {
              const { original } = this.view.state.field(field)
              this.view.dispatch({ effects: setChunks.of(lineChunks(original, this.view.state.doc.toString())) })
            }, PAUSE)
          }
          destroy(): void {
            clearTimeout(this.timer)
          }
        },
      ),
      EditorView.decorations.compute([field], (state) => decorations(state, state.field(field))),
      gutter({
        class: 'cm-change-bars',
        markers: (view) => {
          const { chunks } = view.state.field(field)
          const doc = view.state.doc
          const ranges: Range<GutterMarker>[] = []
          for (const c of chunks) {
            const kind = kindOf(c)
            if (kind === 'deleted') {
              const line = doc.line(Math.max(1, Math.min(c.fromB + 1, doc.lines)))
              ranges.push(markers.deleted.range(line.from))
              continue
            }
            for (let n = c.fromB + 1; n <= Math.min(c.toB, doc.lines); n++) ranges.push(markers[kind].range(doc.line(n).from))
          }
          return RangeSet.of(ranges, true)
        },
        domEventHandlers: {
          mousedown(view, block) {
            const n = view.state.doc.lineAt(block.from).number - 1
            const { chunks, open } = view.state.field(field)
            const c = chunks.find((x) => (x.fromB === x.toB ? x.fromB === n || (x.fromB === view.state.doc.lines && n === x.fromB - 1) : n >= x.fromB && n < x.toB))
            if (!c) return false
            view.dispatch({ effects: openChunk.of(open === c.fromB ? null : c.fromB) })
            return true
          },
        },
      }),
    ],
  })
}

/** The bars for a file whose last version reads `original`; null: none (no version, or history off). */
export function changeBars(original: string | null): Extension {
  return original === null ? [] : barsField(original)
}
