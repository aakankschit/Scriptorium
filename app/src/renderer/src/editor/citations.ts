/** Citations in the editor: the list of the paper's references while a key is typed after `@`, a
 * wavy underline under a key the paper's references do not have, and what a key is when the mouse
 * rests on it.
 *
 * Only prose counts: an `@` in a code cell, inline code, the front matter, maths, a URL or an HTML
 * comment is not a citation, and the syntax tree says where those are. The paper's references are
 * kept outside the editor's state and read through `CitationSource`: they change without the text
 * changing (a .bib file is saved, a reference is added), and `refreshCitations` says when. */

import { completionStatus, pickedCompletion, startCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState, StateEffect, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, hoverTooltip, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import type { RefEntry } from '@shared/types'
import { citationsIn, citeText, insideOpenSpan, isCrossRef, knownAs, matchReferences, partialAt, partialEnd, shortCredit, type CitationToken, type KeyIndex } from '../lib/citations'

/** Where the editor reads the paper's references, and whom it tells to look in Zotero. */
export interface CitationSource {
  /** The paper's references, or null when there are none to go by: not loaded yet, a backend too old
   * to read them, or a paper with no .bib. Nothing is marked or listed then. */
  entries(): readonly RefEntry[] | null
  /** The same, as keys to look a cited key up in. */
  keys(): KeyIndex | null
  /** Open the citation palette on `query`; what is chosen there replaces `range` of the text. */
  onSearch(query: string, range: { from: number; to: number }): void
}

/** The paper's references have changed: mark the keys again. */
export const refreshCitations = StateEffect.define<null>()

/** Syntax that is not prose: an `@` inside one of these is not a citation. */
const NOT_PROSE = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'CodeText',
  'Frontmatter',
  'FrontmatterContent',
  'InlineMath',
  'URL',
  'Autolink',
  'Comment',
  'CommentBlock',
  'HTMLBlock',
  'HTMLTag',
  'ProcessingInstructionBlock',
])

/** Whether the `@` at `pos` stands in prose. */
export function inProse(state: EditorState, pos: number, tree = syntaxTree(state)): boolean {
  for (let node: { name: string; parent: unknown } | null = tree.resolveInner(pos, 1); node; node = node.parent as typeof node) {
    if (NOT_PROSE.has(node.name)) return false
  }
  return true
}

/** The citations of the lines from `from` to `to` that stand in prose, cross-references included. */
export function citationTokens(state: EditorState, from = 0, to = state.doc.length, tree = syntaxTree(state)): CitationToken[] {
  const doc = state.doc
  const out: CitationToken[] = []
  for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n++) {
    const line = doc.line(n)
    if (!line.text.includes('@')) continue
    for (const token of citationsIn(line.text)) {
      const at = { ...token, from: token.from + line.from, to: token.to + line.from }
      if (inProse(state, at.from, tree)) out.push(at)
    }
  }
  return out
}

/** The citations the paper's references do not have, spelled so: what is underlined. */
export function unknownCitations(state: EditorState, keys: KeyIndex | null, from = 0, to = state.doc.length, tree = syntaxTree(state)): CitationToken[] {
  if (!keys) return []
  return citationTokens(state, from, to, tree).filter((t) => !isCrossRef(t.key) && knownAs(keys, t.key).as !== 'known')
}

/** How many citations of a whole buffer are not found, read with as much of the syntax tree as can be had. */
export function countUnknown(state: EditorState, keys: KeyIndex | null): number {
  if (!keys) return 0
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state)
  return unknownCitations(state, keys, 0, state.doc.length, tree).length
}

const unknownMark = Decoration.mark({ class: 'cm-cite-unknown' })

function marksPlugin(source: CitationSource): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = this.build(view)
      }
      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state) ||
          update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshCitations)))
        ) {
          this.decorations = this.build(update.view)
        }
      }
      build(view: EditorView): DecorationSet {
        const keys = source.keys()
        if (!keys) return Decoration.none
        const marks: Range<Decoration>[] = []
        for (const { from, to } of view.visibleRanges) {
          for (const token of unknownCitations(view.state, keys, from, to)) marks.push(unknownMark.range(token.from, token.to))
        }
        return Decoration.set(marks, true)
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** What a reference is, in the few lines a tooltip or a completion's side panel has. */
function describe(entry: RefEntry): HTMLElement {
  const box = el('div', 'cm-cite-info')
  const credit = shortCredit(entry.authors, entry.year)
  if (credit) box.append(el('div', 'cm-cite-credit', credit))
  if (entry.title) box.append(el('div', 'cm-cite-title', entry.title))
  if (entry.container) box.append(el('div', 'cm-cite-container', entry.container))
  if (!box.childNodes.length) box.append(el('div', 'cm-cite-container', `${entry.key} in ${entry.file}`))
  return box
}

/** The citation being typed at the cursor, if it stands in prose: where it starts and where a choice
 * made for it ends (past the `}` the editor closes `@{` with). */
function typedAt(state: EditorState): { from: number; to: number; typed: string } | null {
  const sel = state.selection.main
  if (!sel.empty) return null
  const line = state.doc.lineAt(sel.head)
  const partial = partialAt(line.text, sel.head - line.from)
  if (!partial) return null
  const from = line.from + partial.from
  if (!inProse(state, from) || insideOpenSpan(line.text.slice(0, partial.from))) return null
  return { from, to: line.from + partialEnd(line.text, partial), typed: partial.typed }
}

/** The completion list for a key being typed: the paper's references that match, and last, a way to
 * look in Zotero. Accepting a reference writes it as Pandoc can read it, in the file's spelling. */
function completions(source: CitationSource) {
  const complete = (context: CompletionContext): CompletionResult | null => {
    const entries = source.entries()
    if (!entries) return null
    const at = typedAt(context.state)
    if (!at || at.to < context.pos) return null
    const choose = (write: (view: EditorView, range: { from: number; to: number }) => void) => (view: EditorView, completion: Completion) => {
      // the text may have moved on since the list was made: take the citation as it is now
      const now = typedAt(view.state) ?? at
      write(view, now)
      void completion
    }
    const options: Completion[] = matchReferences(entries, at.typed, 50).map((entry) => {
      const option: Completion = {
        label: entry.key,
        detail: shortCredit(entry.authors, entry.year),
        info: () => describe(entry),
        type: 'cite',
        apply: choose((view, range) => {
          const insert = citeText(entry.key)
          view.dispatch({
            changes: { from: range.from, to: range.to, insert },
            selection: EditorSelection.cursor(range.from + insert.length),
            userEvent: 'input.complete',
            annotations: pickedCompletion.of(option),
          })
        }),
      }
      return option
    })
    options.push({
      label: at.typed ? `Search Zotero for "${at.typed}"…` : 'Search Zotero…',
      type: 'cite-search',
      apply: choose((_view, range) => source.onSearch(at.typed, range)),
    })
    // worked out again at once as the key is typed: the list never stands waiting, so Enter always takes a row
    return { from: at.from, options, filter: false, update: (_result, _from, _to, next) => complete(next) }
  }
  return complete
}

/** Typing a key after `@` opens the list by itself; nothing else does (`activateOnTyping` stays off). */
function startOnCitation(source: CitationSource): Extension {
  return EditorView.updateListener.of((update) => {
    if (!update.docChanged || !update.transactions.some((tr) => tr.isUserEvent('input.type'))) return
    if (completionStatus(update.state) !== null || !source.entries()) return
    if (!typedAt(update.state)) return
    const view = update.view
    // not inside this update: a dispatch is not allowed while one is under way
    queueMicrotask(() => {
      if (completionStatus(view.state) === null && typedAt(view.state)) startCompletion(view)
    })
  })
}

/** What a citation is, when the mouse rests on it. */
function hover(source: CitationSource): Extension {
  return hoverTooltip((view, pos) => {
    const keys = source.keys()
    if (!keys) return null
    const line = view.state.doc.lineAt(pos)
    const token = citationTokens(view.state, line.from, line.to).find((t) => t.from <= pos && pos <= t.to)
    if (!token || isCrossRef(token.key)) return null
    const known = knownAs(keys, token.key)
    return {
      pos: token.from,
      end: token.to,
      above: true,
      create: () => {
        const dom = el('div', 'cm-cite-hover')
        if (known.as === 'known' && known.entry) {
          dom.append(describe(known.entry))
          return { dom }
        }
        dom.dataset.state = known.as
        if (known.as === 'case' && known.entry) {
          dom.append(
            el(
              'div',
              'cm-cite-missing',
              `The paper’s references spell this key ${known.entry.key}. Pandoc tells capitals apart, so it does not find ${token.key}.`,
            ),
          )
        } else {
          dom.append(el('div', 'cm-cite-missing', `${token.key} is not in the paper’s references.`))
        }
        const find = el('button', 'cm-cite-find', 'Find in Zotero…')
        find.type = 'button'
        find.addEventListener('mousedown', (e) => e.preventDefault())
        find.addEventListener('click', (e) => {
          e.preventDefault()
          source.onSearch(token.key, { from: token.from, to: token.to })
        })
        dom.append(find)
        return { dom }
      },
    }
  })
}

/** Completion, marks and hover for one Markdown or Quarto buffer. */
export function citationExtension(source: CitationSource): Extension {
  // made once: the completion list knows its sources by identity, and a new one on every look would
  // never be taken for the source it is already asking
  const data = [{ autocomplete: completions(source) }]
  return [
    EditorState.languageData.of(() => data),
    startOnCitation(source),
    marksPlugin(source),
    hover(source),
  ]
}
