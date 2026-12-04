/** The New Paper window: what it offers, its fields, the tree the answers would make, and
 * making the paper. */

import type { NewPaperAnswers, NewPaperOffer, NewPaperResult } from '@shared/types'
import { notify, openPaper } from './actions'
import { afterNote, fieldErrors, firstAnswers, folderBaseName, folderName, layoutKey } from './lib/newPaper'
import { get, set } from './store'
import { unwrapped } from './lib/errors'

const api = window.api

export interface NewPaperState {
  retrying?: boolean
  /** What can be asked for; null while the backend is being asked. */
  offer: NewPaperOffer | null
  /** Why the window cannot offer anything (the backend is missing or too old). */
  error: string | null
  answers: NewPaperAnswers | null
  /** The author has typed a folder name: it no longer follows the title. */
  folderTyped: boolean
  /** What is in the way of making the folder, as the main process found it. */
  folderProblem: string | null
  /** The files the answers would make; null until the backend has said. */
  tree: string[] | null
  treeError: string | null
  /** Create was pressed with something still wrong: the fields say what. */
  pressed: boolean
  phase: 'form' | 'creating' | 'failed'
  log: string
  result: NewPaperResult | null
}

let treeFor = ''
let treeTimer: ReturnType<typeof setTimeout> | undefined
let checkTimer: ReturnType<typeof setTimeout> | undefined
let checkSeq = 0
/** Counts the times the window was opened: the backend's answer to an earlier opening is dropped. */
let openSeq = 0
/** Create was pressed and has not finished: a second press, the other half of a double-click, does nothing. */
let pressing = false
/** When the Stop button took Create's place. */
let stopShownAt = 0
/** For this long after it appears, Stop does nothing: the second click of a double-click on Create lands on it. */
const STOP_DELAY = 500

function state(): NewPaperState | null {
  return get().newPaper
}

function change(part: Partial<NewPaperState>): void {
  const now = state()
  if (now) set({ newPaper: { ...now, ...part } })
}

function message(e: unknown): string {
  return unwrapped(e instanceof Error ? e.message : String(e))
}

export function listenToNewPaper(): () => void {
  return api.onNewPaperLog((text) => {
    const now = state()
    if (now) change({ log: (now.log + text).slice(-200_000) })
  })
}

/** Open the window, and ask the backend what a new paper can be asked for. A window already open, or
 * still asking, is left as it is, with what has been typed in it; one that could not ask asks again. */
export async function openNewPaper(options?: { inPlace?: boolean; parent?: string }): Promise<void> {
  const now = state()
  if (now && !now.error) return
  const seq = ++openSeq
  treeFor = ''
  set({
    newPaper: { offer: null, error: null, answers: null, folderTyped: false, folderProblem: null, tree: null, treeError: null, pressed: false, phase: 'form', log: '', result: null },
  })
  try {
    const offer = await api.newPaperOffer(options?.parent)
    if (seq !== openSeq || !state()) return
    const answers = firstAnswers(offer, Boolean(options?.inPlace))
    change({ offer, answers })
    if (answers.in_place) checkFolderSoon()
    loadTree()
  } catch (e) {
    if (seq === openSeq) change({ error: message(e) })
  }
}

export function closeNewPaper(): void {
  if (state()?.phase === 'creating' || state()?.retrying) return // it is stopped first, by its own button
  clearTimeout(treeTimer)
  clearTimeout(checkTimer)
  checkSeq++
  set({ newPaper: null })
}

/** A field was changed. The folder's name follows the title until it is typed itself. */
export function setAnswer<K extends keyof NewPaperAnswers>(key: K, value: NewPaperAnswers[K]): void {
  const now = state()
  if (!now?.answers) return
  const answers = { ...now.answers, [key]: value }
  let folderTyped = now.folderTyped
  if (key === 'folder') folderTyped = true
  if (key === 'title' && !folderTyped) answers.folder = folderName(String(value))
  change({ answers, folderTyped })
  if (key === 'title' || key === 'folder' || key === 'parent' || key === 'in_place') checkFolderSoon()
  loadTree()
}

export async function pickParent(): Promise<void> {
  const now = state()
  if (!now?.answers) return
  const folder = await api.pickNewPaperParent(now.answers.parent, now.answers.in_place)
  if (folder) setAnswer('parent', folder)
}

function checkFolderSoon(): void {
  clearTimeout(checkTimer)
  checkSeq++
  checkTimer = setTimeout(() => void checkFolder(), 250)
}

async function checkFolder(): Promise<string | null> {
  clearTimeout(checkTimer)
  const answers = state()?.answers
  if (!answers) return null
  const seq = ++checkSeq
  const problem = answers.in_place || answers.folder.trim()
    ? await api.newPaperCheck(answers.parent, answers.folder, answers.in_place).catch(message)
    : null
  if (seq === checkSeq) change({ folderProblem: problem })
  return problem
}

/** Ask the backend for the tree again, if an answer the layout depends on has changed. */
function loadTree(): void {
  const now = state()
  if (!now?.offer || !now.answers) return
  const folder = now.answers.in_place ? folderBaseName(now.answers.parent, get().platform) : ''
  const key = JSON.stringify([openSeq, layoutKey(now.answers, now.offer.layout_keys), folder])
  if (key === treeFor) return
  treeFor = key
  clearTimeout(treeTimer)
  treeTimer = setTimeout(async () => {
    const answers = state()?.answers
    if (!answers) return
    try {
      const files = await api.newPaperTree(answers)
      if (treeFor === key) change({ tree: files, treeError: null })
    } catch (e) {
      if (treeFor === key) change({ tree: null, treeError: message(e) })
    }
  }, 150)
}

/** Make the paper: check the fields and the folder first, then run `scriptorium new`, showing
 * what it prints, and open the paper it made. A failure stays on screen with what was made. */
export async function createPaper(): Promise<void> {
  const now = state()
  if (!now?.answers || now.phase === 'creating' || pressing) return
  // set before the folder is looked at, so that a second press while it is cannot pass
  pressing = true
  const seq = openSeq
  try {
    change({ pressed: true })
    if (Object.keys(fieldErrors(now.answers)).length) return
    if (await checkFolder()) return
    // the window may have been closed, or closed and opened again, while the folder was looked at
    const answers = state()?.answers
    if (seq !== openSeq || !answers) return
    change({ phase: 'creating', log: '', result: null })
    stopShownAt = Date.now()
    let result: NewPaperResult
    try {
      result = await api.createPaper(answers)
    } catch (e) {
      result = { ok: false, code: null, stopped: false, path: '', error: message(e), made: { folder: false, paper: false, environment: false, commit: false } }
    }
    if (!state()) return
    if (!result.ok || result.problems?.length) {
      change({ phase: 'failed', result })
      return
    }
    await openMade(result, answers)
  } finally {
    pressing = false
  }
}

/** Open in this window if it is already showing the destination or has no paper. */
export async function openMade(result: NewPaperResult, answers: NewPaperAnswers): Promise<void> {
  const note = afterNote(result, answers)
  set({ newPaper: null })
  const { phase, info } = get()
  if (phase === 'ready' && info?.repo !== result.path) api.newWindow(result.path)
  else {
    await openPaper(result.path)
    if (note) notify(note, 'info')
  }
}

export function stopCreating(): void {
  if (Date.now() - stopShownAt < STOP_DELAY) return
  void api.stopCreatingPaper()
}

/** Back from a failure to the fields, as they were. */
export function backToForm(): void {
  change({ phase: 'form', result: null, pressed: false })
  checkFolderSoon()
}

export async function retrySync() {
  const now = state()
  if (!now?.result || !now.answers || now.retrying) return
  const result = now.result
  change({ retrying: true })
  try {
    if (!await api.retrySync()) return
    const updated = { ...result, problems: result.problems?.filter(p => p.step !== 'uv-sync'), made: { ...result.made, environment: true } }
    if (state()?.result !== result) return
    if (updated.problems?.length) change({ result: updated })
    else await openMade(updated, now.answers)
  } catch (e) {
    if (state()?.result === result) change({ result: { ...result, error: message(e) } })
  } finally {
    change({ retrying: false })
  }
}
