/** Runs inside the preview. It finds the sentence the editor's cursor is on and
 * scrolls to it, and tells the editor which sentence was double-clicked. */

import { ipcRenderer } from 'electron'
import { bestBlock, normalizeWithMap, type Normalized } from '@shared/textmatch'

const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, figcaption, caption, td, th, dt, dd, blockquote'
/** Parts of a Quarto page that repeat the text without being it: the table of contents, the margins. */
const FURNITURE = 'nav, #TOC, .sidebar, #quarto-header, #title-block-header .quarto-title-meta'
const HIGHLIGHT = 'scriptorium-sync'

interface Block {
  element: Element
  normalized: Normalized
}

/**
 * The text blocks of the page's body, innermost only (a list item's paragraph,
 * not the item too). Read afresh each time: the page's own scripts go on
 * changing it after it loads.
 */
function pageBlocks(): Block[] {
  return [...document.querySelectorAll(BLOCKS)]
    .filter((el) => !el.querySelector(BLOCKS) && !el.closest(FURNITURE))
    .map((element) => ({ element, normalized: normalizeWithMap(element.textContent ?? '') }))
    .filter((b) => b.normalized.text.length > 0)
}

/** The DOM range covering characters [start, end) of an element's text content. */
function rangeOf(element: Element, start: number, end: number): Range | null {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let seen = 0
  let begun = false
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue?.length ?? 0
    if (!begun && start < seen + length) {
      range.setStart(node, start - seen)
      begun = true
    }
    if (begun && end <= seen + length) {
      range.setEnd(node, end - seen)
      return range
    }
    seen += length
  }
  return null
}

let clearTimer: ReturnType<typeof setTimeout> | undefined

function show(range: Range, element: Element): void {
  const rect = range.getBoundingClientRect()
  const box = rect.height ? rect : element.getBoundingClientRect()
  const margin = window.innerHeight * 0.15
  if (box.top < margin || box.bottom > window.innerHeight - margin) {
    window.scrollTo({ top: window.scrollY + box.top - window.innerHeight * 0.3, behavior: 'smooth' })
  }
  CSS.highlights.set(HIGHLIGHT, new Highlight(range))
  clearTimeout(clearTimer)
  clearTimer = setTimeout(() => CSS.highlights.delete(HIGHLIGHT), 1800)
}

ipcRenderer.on('sync:to', (_event, chunks: string[]) => {
  const all = pageBlocks()
  const match = bestBlock(
    all.map((b) => b.normalized.text),
    chunks,
  )
  if (!match) return
  const { element, normalized } = all[match.index]
  const start = normalized.map[match.at]
  const end = normalized.map[match.at + match.chunk.length - 1] + 1
  const range = rangeOf(element, start, end)
  if (range) show(range, element)
})

ipcRenderer.on('scroll:restore', (_event, y: number) => {
  window.scrollTo(0, y)
})

window.addEventListener('dblclick', (event) => {
  const target = event.target instanceof Element ? event.target.closest(BLOCKS) : null
  if (!target || target.closest(FURNITURE)) return
  const normalized = normalizeWithMap(target.textContent ?? '')
  // where in the block's text the click landed
  let offset = 0
  const caret = document.caretPositionFromPoint(event.clientX, event.clientY)
  if (caret && target.contains(caret.offsetNode)) {
    const before = document.createRange()
    before.selectNodeContents(target)
    before.setEnd(caret.offsetNode, caret.offset)
    offset = before.toString().length
  }
  let at = normalized.map.findIndex((original) => original >= offset)
  if (at < 0) at = normalized.text.length
  ipcRenderer.sendToHost('sync:from', { block: normalized.text.slice(0, 20000), at })
})

let scrollTimer: ReturnType<typeof setTimeout> | undefined
window.addEventListener(
  'scroll',
  () => {
    clearTimeout(scrollTimer)
    scrollTimer = setTimeout(() => ipcRenderer.sendToHost('preview:scroll', window.scrollY), 120)
  },
  { passive: true },
)

window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style')
  style.textContent =
    '::highlight(' + HIGHLIGHT + ') { background-color: rgba(255, 204, 0, 0.5); color: inherit; }\n' +
    // in a narrow pane a wide equation scrolls by itself, not the whole page with it
    'span.math.display { display: block; max-width: 100%; overflow-x: auto; overflow-y: hidden; }'
  document.head.appendChild(style)
})
