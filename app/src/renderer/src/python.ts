/** The paper's Python in the window: what is in use and what it lacks, the list to choose
 * from, writing the choice, and doctor's findings about the paper's setup. */

import type { DoctorReport, EnvList, PaperInfo, PythonEnv } from '@shared/types'
import { notify, requestRender, setLayout } from './actions'
import { get, set } from './store'
import { unwrapped } from './lib/errors'

const api = window.api
let checkSeq = 0
let listSeq = 0
let doctorTimer: ReturnType<typeof setTimeout> | undefined
let doctorSeq = 0
/** The environment as `paper.open` last described it, to tell when it has changed. */
let described = ''
let lastLook = 0

/** A paper was opened: show its Python as its files describe it, then run it to see what it has. */
export function loadEnvironment(info: PaperInfo): void {
  described = JSON.stringify(info.env ?? null)
  set({ env: info.env ?? null, envChecking: false, envError: null, envList: null, envChoosing: null, envOpen: false, doctor: null, doctorChecking: false, checksOpen: false, taskLog: null, taskRunning: false })
  void checkEnv()
  checkPaperSoon(1200)
}

/** The backend described the paper again (a file was saved). If its Python, or what the paper needs
 * of it, is not what it was, look again. */
export function environmentDescribed(info: PaperInfo): void {
  const now = JSON.stringify(info.env ?? null)
  if (now === described) return
  described = now
  const shown = get().env
  // another interpreter is shown at once; the same one keeps what is known of it until the new answer comes
  if (!shown || shown.python !== info.env?.python || !info.env?.exists) set({ env: info.env ?? null })
  void checkEnv()
  checkPaperSoon(1200)
}

/** Run the paper's Python and ask what it has. */
export async function checkEnv(): Promise<void> {
  const seq = ++checkSeq
  set({ envChecking: true })
  const answer = await api.backendTry<PythonEnv>('env.current')
  if (seq !== checkSeq) return // a later look is under way
  if (answer.ok) set({ env: answer.result, envChecking: false, envError: null })
  else set({ envChecking: false, envError: answer.message })
}

async function loadList(): Promise<void> {
  const seq = ++listSeq
  const answer = await api.backendTry<EnvList>('env.list')
  if (seq !== listSeq) return
  if (answer.ok) set({ envList: answer.result })
  else set({ envError: answer.message })
}

export function openPython(): void {
  set({ envOpen: true, checksOpen: false, envError: null })
  void lookAgain()
}

export function closePython(): void {
  set({ envOpen: false })
}

/** Look at everything afresh: the paper's files, its Python, and the environments on this computer. */
export async function lookAgain(): Promise<void> {
  lastLook = Date.now()
  set({ envList: null })
  await api.refreshPaper().catch(() => {})
  await Promise.all([checkEnv(), loadList()])
}

/** The window was come back to: an environment may have been made or added to in Terminal meanwhile. */
export function lookOnReturn(): void {
  if (get().phase !== 'ready' || Date.now() - lastLook < 4000) return
  lastLook = Date.now()
  void api
    .refreshPaper()
    .catch(() => {})
    .then(() => {
      // a Python that was fine is not run again each time the window is clicked on
      if (get().envOpen || get().env?.ok !== true) void checkEnv()
      if (get().envOpen) void loadList()
    })
}

/** Make an environment the paper's: write it into the paper's settings ("" for the automatic
 * choice), check it, and render the preview again with it. */
export async function chooseEnv(setting: string): Promise<void> {
  if (get().envChoosing !== null) return
  set({ envChoosing: setting, envError: null })
  const answer = await api.backendTry<PythonEnv>('env.set', { python: setting })
  if (!answer.ok) {
    set({ envChoosing: null, envError: answer.message })
    return
  }
  checkSeq++ // this answer is newer than any look still under way
  set({ env: answer.result, envChecking: false })
  // the render queue takes the paper's Python from what the main process knows of the paper
  const info = await api.refreshPaper().catch(() => null)
  if (info) described = JSON.stringify(info.env ?? null)
  set({ envChoosing: null })
  requestRender('html')
  void loadList()
  checkPaperSoon(600)
}

/** Choose an interpreter by its file, for one the search did not find. */
export async function pickInterpreter(): Promise<void> {
  const file = await api.pickInterpreter()
  if (file) await chooseEnv(file)
}

/**
 * Run the command that fixes the paper's Python, here instead of in Terminal. The author has been
 * shown `shown`, the exact command, and has pressed Run: the main process runs that and nothing
 * else. What it prints goes to the log drawer, which is opened; the dialog gets out of its way.
 */
export async function runFix(shown: string): Promise<void> {
  if (get().taskRunning) return
  set({ taskRunning: true, taskLog: '', envOpen: false, envError: null })
  setLayout({ logOpen: true }, false)
  let code: number | null = null
  let failure: string | null = null
  try {
    code = await api.runFix(shown)
  } catch (e) {
    failure = unwrapped(e instanceof Error ? e.message : String(e))
  }
  set({ taskRunning: false })
  await lookAgain()
  const env = get().env
  if (failure) notify(failure)
  else if (code !== 0) notify('The command did not finish. What it printed is in the log.')
  else if (env?.ok) {
    notify(`${env.label} now has what this paper needs.`, 'info')
    requestRender('html')
  } else notify('The command finished, but something is still missing. See the Python environment.', 'info')
}

// ---------------------------------------------------------------------------
// Doctor
// ---------------------------------------------------------------------------

/** Have doctor look the paper over, once things have been quiet for a moment. */
export function checkPaperSoon(delay = 2500): void {
  clearTimeout(doctorTimer)
  doctorTimer = setTimeout(() => void checkPaper(), delay)
}

export async function checkPaper(): Promise<void> {
  clearTimeout(doctorTimer)
  if (get().phase !== 'ready') return
  const seq = ++doctorSeq
  set({ doctorChecking: true })
  const answer = await api.backendTry<DoctorReport>('doctor')
  if (seq !== doctorSeq) return
  // a doctor that could not run says nothing: the last findings stay
  set(answer.ok ? { doctor: answer.result, doctorChecking: false } : { doctorChecking: false })
}

export function openChecks(): void {
  set({ checksOpen: true, envOpen: false })
  void checkPaper()
}
