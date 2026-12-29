/** What every editor buffer is set up with: language, look, keys. */

import { commentLabel } from '../lib/issues'
import { unifiedMergeView } from '@codemirror/merge'
import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { python, pythonLanguage } from '@codemirror/lang-python'
import { yaml, yamlFrontmatter, yamlLanguage } from '@codemirror/lang-yaml'
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  LanguageDescription,
  syntaxHighlighting,
  syntaxTree,
} from '@codemirror/language'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, StateEffect, StateField, type Extension, type Range } from '@codemirror/state'
import {
  Decoration,
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  MatchDecorator,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { Tag, tags as t } from '@lezer/highlight'
import type { MarkdownConfig } from '@lezer/markdown'
import { lineFirstDiff } from '../lib/lineDiff'
import { changeBarsCompartment } from './changeBars'
import { commentButton } from './commentButton'
import { citationExtension, type CitationSource } from './citations'
import { figureExtension, type FigureSource } from './figures'

const mathTag = Tag.define()
const DOLLAR = 36
const BACKSLASH = 92
const isSpace = (code: number): boolean => code === 32 || code === 9 || code === 10

/**
 * Maths between dollar signs, as Pandoc reads it. Without this the Markdown
 * parser sees the underscores and stars of a formula as emphasis.
 */
const mathSyntax: MarkdownConfig = {
  defineNodes: [{ name: 'InlineMath', style: mathTag }],
  parseInline: [
    {
      name: 'InlineMath',
      parse(cx, next, pos) {
        if (next !== DOLLAR) return -1
        const display = cx.char(pos + 1) === DOLLAR
        const start = pos + (display ? 2 : 1)
        if (!display && (start >= cx.end || isSpace(cx.char(start)))) return -1
        for (let i = start; i < cx.end; i++) {
          const ch = cx.char(i)
          if (ch === BACKSLASH) i++
          else if (ch === DOLLAR) {
            if (display) {
              if (cx.char(i + 1) === DOLLAR) return cx.addElement(cx.elt('InlineMath', pos, i + 2))
            } else if (i > start && !isSpace(cx.char(i - 1))) {
              return cx.addElement(cx.elt('InlineMath', pos, i + 1))
            }
          }
        }
        return -1
      },
    },
  ],
}

const codeLanguages = [
  LanguageDescription.of({ name: 'python', alias: ['py'], support: python() }),
  LanguageDescription.of({ name: 'yaml', alias: ['yml'], support: yaml() }),
]

/** The language for a file, by its extension. */
export function languageFor(path: string): Extension {
  if (/\.(qmd|md|markdown)$/i.test(path)) {
    return yamlFrontmatter({
      content: markdown({
        base: markdownLanguage,
        extensions: [mathSyntax],
        // a Quarto cell opens with ```{python}: take the name out of the braces
        codeLanguages: (info) => {
          const name = /^\{?\s*([\w-]+)/.exec(info)?.[1] ?? ''
          return LanguageDescription.matchLanguageName(codeLanguages, name)
        },
      }),
    })
  }
  if (/\.ya?ml$/i.test(path)) return yaml()
  if (/\.py$/i.test(path)) return python()
  return []
}

const highlight = HighlightStyle.define([
  { tag: t.heading1, fontWeight: '700', fontSize: '1.3em' },
  { tag: t.heading2, fontWeight: '700', fontSize: '1.15em' },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--syn-link)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)', fontSize: '0.92em' },
  { tag: mathTag, fontFamily: 'var(--font-mono)', fontSize: '0.92em', color: 'var(--syn-math)' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--syn-dim)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syn-dim)', fontStyle: 'italic' },
  { tag: t.quote, color: 'var(--syn-dim)' },
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null, t.atom], color: 'var(--syn-number)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syn-function)' },
  { tag: [t.propertyName, t.definition(t.propertyName)], color: 'var(--syn-property)' },
  { tag: [t.className, t.typeName], color: 'var(--syn-function)' },
  { tag: t.invalid, color: 'var(--danger)' },
])

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'var(--bg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-prose)', fontSize: '14.5px', lineHeight: '1.65', overflow: 'auto' },
  '.cm-content': { padding: '14px 0 40vh', caretColor: 'var(--accent)' },
  '.cm-line': { padding: '0 22px 0 10px' },
  '.cm-gutters': {
    backgroundColor: 'var(--bg)',
    color: 'var(--text-faint)',
    border: 'none',
    fontFamily: 'var(--font-mono)',
    fontSize: '11.5px',
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 14px', minWidth: '34px' },
  '.cm-activeLine': { backgroundColor: 'var(--line-active)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--text-dim)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'var(--selection)',
  },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '1.5px' },
  '.cm-mono-line': { fontFamily: 'var(--font-mono)', fontSize: '12.5px', backgroundColor: 'var(--code-bg)' },
  '.cm-cite': { color: 'var(--syn-cite)' },
  '.cm-cite-unknown': {
    textDecoration: 'underline wavy var(--busy)',
    textDecorationSkipInk: 'none',
    textUnderlineOffset: '3px',
  },
  '.cm-include': { color: 'var(--syn-link)' },
  '.cm-flash': { animation: 'cm-flash 1.6s ease-out' },
  '.cm-comment-line': { boxShadow: 'inset 3px 0 0 var(--comment-edge)', backgroundColor: 'var(--comment-line)' },
  '.cm-comment-selected': { boxShadow: 'inset 3px 0 0 var(--comment-edge-strong)', backgroundColor: 'var(--comment-line-strong)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--match)' },
  '.cm-searchMatch': { backgroundColor: 'var(--match)', outline: '1px solid var(--match-border)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--match-strong)' },
  '.cm-panels': { backgroundColor: 'var(--bg-raised)', color: 'var(--text)', borderBottom: '1px solid var(--border)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panel.cm-search': { padding: '6px 10px', fontFamily: 'var(--font-ui)', fontSize: '12px' },
  '.cm-textfield': {
    backgroundColor: 'var(--bg)',
    color: 'var(--text)',
    border: '1px solid var(--border-strong)',
    borderRadius: '5px',
    padding: '2px 6px',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--bg)',
    color: 'var(--text)',
    border: '1px solid var(--border-strong)',
    borderRadius: '5px',
  },
  '.cm-tooltip': { backgroundColor: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: '6px' },
})

const monoLine = Decoration.line({ class: 'cm-mono-line' })
const MONO_NODES = new Set(['FencedCode', 'CodeBlock', 'Frontmatter', 'FrontmatterContent', 'HTMLBlock', 'Table'])

/** Code cells, the front matter and tables in the fixed-width font, as blocks. */
const monoBlocks = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = this.build(view)
    }
    update(update: ViewUpdate): void {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = this.build(update.view)
      }
    }
    build(view: EditorView): DecorationSet {
      const marks: Range<Decoration>[] = []
      const done = new Set<number>()
      for (const { from, to } of view.visibleRanges) {
        syntaxTree(view.state).iterate({
          from,
          to,
          enter: (node) => {
            if (!MONO_NODES.has(node.name)) return
            const first = view.state.doc.lineAt(Math.max(node.from, from)).number
            const last = view.state.doc.lineAt(Math.min(node.to, to)).number
            for (let n = first; n <= last; n++) {
              const line = view.state.doc.line(n)
              if (!done.has(line.from)) {
                done.add(line.from)
                marks.push(monoLine.range(line.from))
              }
            }
            return false
          },
        })
      }
      return Decoration.set(marks, true)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

// as Pandoc reads a citation (lib/citations.ts): `@{key}`, or a bare key by its grammar, which may start
// with a digit or `_` and does not take in punctuation that ends it
const citeMatcher = new MatchDecorator({
  regexp: /(?<![\w.])@(?:\{[^{}\n]+\}|[A-Za-z0-9_](?:[A-Za-z0-9_]|[:.#$%&\-+?<>~/](?=[A-Za-z0-9_]))*)/g,
  decoration: Decoration.mark({ class: 'cm-cite' }),
})
const includeMatcher = new MatchDecorator({
  regexp: /\{\{<\s*include\s+[^\s>]+\s*>\}\}/g,
  decoration: Decoration.mark({ class: 'cm-include' }),
})

function matchPlugin(matcher: MatchDecorator): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(view: EditorView) {
        this.decorations = matcher.createDeco(view)
      }
      update(update: ViewUpdate): void {
        this.decorations = matcher.updateDeco(update, this.decorations)
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )
}

/** Briefly mark a line, to show where a jump landed. */
export const flashLine = StateEffect.define<number | null>()

const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes)
    for (const effect of tr.effects) {
      if (effect.is(flashLine)) {
        value = effect.value === null ? Decoration.none : Decoration.set([Decoration.line({ class: 'cm-flash' }).range(effect.value)])
      }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** A line a review comment is about. */
export interface CommentMark {
  /** 1-based. */
  line: number
  selected: boolean
}

/** Replace the marks on the lines that comments are about. */
export const setCommentMarks = StateEffect.define<CommentMark[]>()

const commentLine = Decoration.line({ class: 'cm-comment-line' })
const commentLineSelected = Decoration.line({ class: 'cm-comment-line cm-comment-selected' })

const commentField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes) // until they are worked out again, the marks move with the text
    for (const effect of tr.effects) {
      if (!effect.is(setCommentMarks)) continue
      const lines = new Map<number, boolean>()
      for (const mark of effect.value) {
        if (mark.line >= 1 && mark.line <= tr.state.doc.lines) lines.set(mark.line, lines.get(mark.line) || mark.selected)
      }
      value = Decoration.set(
        [...lines].sort((a, b) => a[0] - b[0]).map(([line, selected]) => (selected ? commentLineSelected : commentLine).range(tr.state.doc.line(line).from)),
      )
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** Words changed for a review comment, as they stand in the text: marked, with the comment's ID after them. */
export interface ChangeMark {
  from: number
  to: number
  comment: string
  record: string
}

export const setChangeMarks = StateEffect.define<ChangeMark[]>()

let onChangeChip: ((comment: string, record: string) => void) | null = null

/** What a click on a change's comment ID does (shows the passage's layers). */
export function setChangeChipHandler(fn: (comment: string, record: string) => void): void {
  onChangeChip = fn
}

class ChangeChip extends WidgetType {
  constructor(
    readonly comment: string,
    readonly record: string,
  ) {
    super()
  }
  eq(other: ChangeChip): boolean {
    return other.comment === this.comment && other.record === this.record
  }
  toDOM(): HTMLElement {
    const chip = document.createElement('button')
    chip.className = 'cm-change-chip'
    chip.textContent = commentLabel(this.comment)
    chip.title = `Changed for ${commentLabel(this.comment)}. Click for this passage layer by layer.`
    chip.onmousedown = (e) => {
      e.preventDefault()
      onChangeChip?.(this.comment, this.record)
    }
    return chip
  }
  ignoreEvent(): boolean {
    return true
  }
}

/** One edit the reviewer is inspecting. Clear it as soon as the buffer changes. */
export const inspectEdit = StateEffect.define<{ from: number; to: number } | null>()

const inspectedEdit = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    if (tr.docChanged) return Decoration.none
    for (const effect of tr.effects) {
      if (!effect.is(inspectEdit)) continue
      if (!effect.value) return Decoration.none
      const { from, to } = effect.value
      if (from < 0 || to < from || to > tr.state.doc.length) return Decoration.none
      return Decoration.set([from === to
        ? Decoration.line({ class: 'cm-inspected-line' }).range(tr.state.doc.lineAt(from).from)
        : Decoration.mark({ class: 'cm-inspected-edit' }).range(from, to)])
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field),
})

const changeMarkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    // words edited since they were marked are no longer the comment's change as made: their mark goes
    if (tr.docChanged) value = value.update({ filter: (from, to) => !tr.changes.touchesRange(from, to) }).map(tr.changes)
    for (const effect of tr.effects) {
      if (!effect.is(setChangeMarks)) continue
      const ranges: Range<Decoration>[] = []
      for (const m of [...effect.value].sort((a, b) => a.from - b.from)) {
        if (m.from < 0 || m.to > tr.state.doc.length || m.from >= m.to) continue
        ranges.push(Decoration.mark({ class: 'cm-comment-change', attributes: { 'data-comment': m.comment } }).range(m.from, m.to))
        ranges.push(Decoration.widget({ widget: new ChangeChip(m.comment, m.record), side: 1 }).range(m.to))
      }
      value = Decoration.set(ranges, true)
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** Where a buffer's comparison with another version of its file goes, when one is on. */
export const compareCompartment = new Compartment()

/** A file compared, as it is typed in, with `original` (an earlier version of it): what was there
 * is shown struck above what replaced it, with a button that puts it back. */
export function compareExtension(original: string): Extension {
  return unifiedMergeView({
    original,
    highlightChanges: true,
    gutter: true,
    syntaxHighlightDeletions: false,
    diffConfig: { override: lineFirstDiff },
    mergeControls: (type, action) => {
      const button = document.createElement('button')
      if (type === 'accept') {
        // "accept" would make the change part of what is compared with: there is nothing to accept here
        button.hidden = true
        return button
      }
      button.className = 'cm-put-back'
      button.textContent = 'Put back'
      button.title = 'Put back what was here'
      button.onmousedown = (event) => {
        event.preventDefault()
        action(event)
      }
      return button
    },
  })
}

export interface BufferHooks {
  onDocChange: () => void
  onSelection: () => void
  /** Lines changed height or place: anything laid out beside them has to follow. */
  onLayout: () => void
}

/** `figures` gives a Quarto file its Run buttons, cell outputs and figure pictures; `citations`
 * gives a Markdown or Quarto file its list of references after `@`, and marks keys it lacks. */
export function bufferExtensions(path: string, hooks: BufferHooks, figures?: FigureSource, citations?: CitationSource): Extension {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    history(),
    drawSelection(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ activateOnTyping: false }),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    EditorView.lineWrapping,
    EditorState.tabSize.of(4),
    languageFor(path),
    syntaxHighlighting(highlight),
    monoBlocks,
    matchPlugin(citeMatcher),
    matchPlugin(includeMatcher),
    flashField,
    commentField,
    /\.(qmd|md|markdown)$/i.test(path) ? commentButton : [],
    changeMarkField,
    inspectedEdit,
    compareCompartment.of([]),
    changeBarsCompartment.of([]),
    figures && /\.(qmd|md|markdown)$/i.test(path) ? figureExtension(figures) : [],
    citations && /\.(qmd|md|markdown)$/i.test(path) ? citationExtension(citations) : [],
    theme,
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) hooks.onDocChange()
      if (update.docChanged || update.selectionSet) hooks.onSelection()
      if (update.docChanged || update.geometryChanged || update.heightChanged || update.viewportChanged) hooks.onLayout()
    }),
  ]
}

/** A file as an edit would leave it, with what the edit changes marked against the text
 * as it is now: removed text shown struck where it stood, added text highlighted.
 * It is for looking at, not typing in. */
export function proposalExtensions(path: string, before: string, onLayout: () => void): Extension {
  return [
    lineNumbers(),
    drawSelection(),
    EditorView.lineWrapping,
    EditorState.tabSize.of(4),
    languageFor(path),
    syntaxHighlighting(highlight),
    monoBlocks,
    flashField,
    theme,
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    unifiedMergeView({ original: before, mergeControls: false, highlightChanges: true, gutter: true, diffConfig: { override: lineFirstDiff } }),
    EditorView.updateListener.of((update) => {
      if (update.geometryChanged || update.heightChanged || update.viewportChanged) onLayout()
    }),
  ]
}

// kept so the language packages' base languages are bundled once
export const knownLanguages = [pythonLanguage, yamlLanguage]
