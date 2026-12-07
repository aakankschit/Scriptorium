/** The Comment button for the selected words. It sits in a strip left of the text, level with the line the
 * selection ends on, so it never covers any text, and it follows its line as the text scrolls. It is drawn by the
 * editor's view rather than in a gutter, because gutters are hidden from screen readers and the button is not. */

import { StateEffect, type EditorState, type Extension } from '@codemirror/state'
import { EditorView, gutter, ViewPlugin, type ViewUpdate } from '@codemirror/view'

let onClick: (() => void) | null = null
let hidden = false

/** What pressing the button does (starts a comment on the selection). */
export function setCommentButtonHandler(fn: () => void): void {
  onClick = fn
}

const redraw = StateEffect.define<null>()

/** Hide the button (a comment is being written for the selection, or a dialog is open) or show it again. */
export function setCommentButtonHidden(value: boolean, view: EditorView | null): void {
  if (hidden === value) return
  hidden = value
  view?.dispatch({ effects: redraw.of(null) })
}

/** The offset of the selection's last word (not the line break after it); null with nothing selected. */
function endOf(state: EditorState): number | null {
  const { from, to } = state.selection.main
  if (from === to) return null
  let end = to
  while (end > from && /\s/.test(state.sliceDoc(end - 1, end))) end--
  return end > from ? end - 1 : null
}

const plugin = ViewPlugin.fromClass(
  class {
    button: HTMLButtonElement
    constructor(readonly view: EditorView) {
      const button = document.createElement('button')
      button.className = 'cm-comment-button'
      button.setAttribute('aria-label', 'Comment on the selection')
      button.title = 'Comment on the selected words (Alt+Cmd+M, or Ctrl+Alt+M)'
      button.innerHTML =
        '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/></svg>'
      // the mouse must not take the selection away
      button.onmousedown = (e) => e.preventDefault()
      button.onclick = () => onClick?.()
      button.style.display = 'none'
      view.dom.appendChild(button)
      this.button = button
      this.place()
    }
    update(update: ViewUpdate): void {
      if (update.selectionSet || update.docChanged || update.viewportChanged || update.geometryChanged || update.transactions.some((t) => t.effects.some((e) => e.is(redraw)))) this.place()
    }
    place(): void {
      this.view.requestMeasure({
        read: (view) => {
          const at = endOf(view.state)
          if (at === null || hidden) return null
          const line = view.lineBlockAt(at)
          const box = view.dom.getBoundingClientRect()
          const top = view.documentTop + line.top - box.top
          const strip = view.dom.querySelector<HTMLElement>('.cm-comment-gutter')
          const left = strip ? strip.getBoundingClientRect().left - box.left + 2 : 2
          return { left, top, visible: top >= view.scrollDOM.scrollTop - box.top + view.scrollDOM.getBoundingClientRect().top - line.height && top + line.height <= box.height + 1 }
        },
        write: (value) => {
          const style = this.button.style
          if (!value || !value.visible) {
            style.display = 'none'
            return
          }
          style.display = ''
          style.left = value.left + 'px'
          style.top = Math.max(0, value.top + 2) + 'px'
        },
      })
    }
    destroy(): void {
      this.button.remove()
    }
  },
)

/** The strip the button sits in is kept free of text by an empty gutter. */
export const commentButton: Extension = [gutter({ class: 'cm-comment-gutter' }), plugin]
