import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron, type ElectronApplication, type Page } from '@playwright/test'
import type { MenuAction } from '../src/shared/types'

export const APP_DIR = path.resolve(__dirname, '..')
/** The Scriptorium repository: the backend's sources, and its stand-in for Google. */
export const REPO_DIR = path.resolve(APP_DIR, '..')

const FILES: Record<string, string> = {
  '_quarto.yml': `project:
  type: default
  output-dir: _output

bibliography: references.bib

format:
  html:
    toc: true
    number-sections: true
  pdf:
    number-sections: false
    keep-tex: true
`,
  'references.bib': `@article{smith2020,
  author = {Smith, Ada},
  title = {Adaptive selection},
  journal = {Journal of Tests},
  year = {2020},
  volume = {1},
  pages = {1--2}
}
`,
  'manuscript.qmd': `---
title: "A paper for testing"
abstract: |
  Adaptive selection recovers more top compounds than legacy selection.
---

{{< include sections/_introduction.qmd >}}

{{< include sections/_results.qmd >}}
`,
  'sections/_introduction.qmd': `# 1. Introduction {#sec-intro}

Ultralarge libraries hold billions of products that nobody can score one by one.
Thompson sampling searches over reagents instead of products [@smith2020].
A library of $10^{9}$ products needs only a small fraction to be scored.

${Array.from({ length: 30 }, (_, i) => `Filler sentence number ${i + 1} keeps the page long enough to scroll.`).join('\n\n')}

## 1.1 Scope

This closing sentence of the introduction sits far down the page.
`,
  'sections/_results.qmd': `# 2. Results {#sec-results}

Recovery rose as the window widened, as @sec-intro said it would.
The advantage held on every library in the panel.
`,
  'SI.qmd': `---
title: "Supporting Information"
---

# S1. Extra methods

The warmup scores a random sample of the library.
`,
  'manuscript.tex': '% the rendered LaTeX the paper tracks; a preview must not touch it\n',
  '.gitignore': '_output/\n.scriptorium/\n',
  'scriptorium.toml': 'root = "manuscript.qmd"\n\n[coauthors.WJ]\nname = "Willem Jespers"\nemail = "wj@example.org"\n',
}

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
}

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function ledgerComment(seq: number, file: string, line: number, text: string, fields: Record<string, unknown> = {}) {
  return {
    id: `WJ1.0${seq}`, seq, page: seq, type: 'Highlight', source_ref: null, author: 'Willem Jespers',
    created: '2026-10-04T08:41', comment: `Comment number ${seq} from the reviewer.`, quote: text.slice(0, 24),
    quote_kind: 'highlight', context: text, replies: [], rect: null, crop: null, crop_size: null,
    anchor: { file, line, text, score: 100, method: 'fuzzy', candidates: [] },
    current: { file, line, state: 'same', checked: '2026-10-05' },
    kind: null, status: 'open', response: '', links: {}, group: null, proposal: null, resolved_in: null, flags: [],
    ...fields,
  }
}

/** A round of comments on the test paper: two open ones in the introduction (the second far down), one open in
 * the results, and one applied whose sentence has since been cut from the introduction. */
function ledgerFiles(): Record<string, string | Buffer> {
  const intro = 'sections/_introduction.qmd'
  const round = 'reviews/2026-10-02_jespers'
  const data = {
    schema: 2,
    round: { prefix: 'WJ1', reviewer: 'Willem Jespers', round: 1, received: '2026-10-02', source: 'pdf', send_id: null,
      pdf: 'annotated.pdf', pages: 3, pdf_sha256: '0'.repeat(64) },
    comments: [
      ledgerComment(1, intro, 4, 'Thompson sampling searches over reagents instead of products [@smith2020].',
        { crop: 'crops/WJ1.01.png', crop_size: [1, 1], links: { related: ['WJ1.03'] } }),
      ledgerComment(2, intro, 69, 'This closing sentence of the introduction sits far down the page.'),
      ledgerComment(3, 'sections/_results.qmd', 4, 'The advantage held on every library in the panel.'),
      ledgerComment(4, intro, 5, 'A limitations sentence that was cut from the paper some time ago.',
        { status: 'applied', response: 'Cut, as suggested.' }),
    ],
  }
  return {
    [`${round}/comments.json`]: JSON.stringify(data, null, 1) + '\n',
    [`${round}/crops/WJ1.01.png`]: ONE_PIXEL_PNG,
  }
}

/** A small prose-only paper in a fresh git repository; with `reviews`, it has a round of comments.
 * With `sent` too, the round records the commit its reviewer read, and the text has been revised since. */
export function makePaper(options: { reviews?: boolean; sent?: boolean } = {}): string {
  const repo = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-e2e-')), 'test-paper')
  for (const [rel, text] of Object.entries({ ...FILES, ...(options.reviews ? ledgerFiles() : {}) })) {
    const file = path.join(repo, rel)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A')
  const commit = (message: string): string =>
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', message)
  commit('draft')
  if (options.reviews && options.sent) {
    const ledger = path.join(repo, 'reviews/2026-10-02_jespers/comments.json')
    const data = JSON.parse(readFileSync(ledger, 'utf8'))
    data.round.sent = git(repo, 'rev-parse', 'HEAD')
    writeFileSync(ledger, JSON.stringify(data, null, 1) + '\n')
    const results = path.join(repo, 'sections/_results.qmd')
    writeFileSync(results, readFileSync(results, 'utf8').replace('held on every library', 'held on all six libraries'))
    git(repo, 'add', '-A')
    commit('revise after the review')
  }
  return repo
}

/** A comment of the test paper's round, as its ledger has it on disk. */
export function ledgerEntry(repo: string, id: string): Record<string, unknown> {
  const data = JSON.parse(readFileSync(path.join(repo, 'reviews/2026-10-02_jespers/comments.json'), 'utf8'))
  return data.comments.find((c: { id: string }) => c.id === id)
}

export function gitStatus(repo: string): string {
  return git(repo, 'status', '--porcelain')
}

export interface Running {
  app: ElectronApplication
  page: Page
  userData: string
  /** The folder the stand-in for Google reads and writes, when the app was launched with one. */
  google: string
}

export interface LaunchOptions {
  /** Run the backend on a stand-in for Google (tests/serve_fake_google.py): signed in, or not yet.
   * 'real' is for the live check alone: the installed backend, with whoever is signed in to Google. */
  google?: 'in' | 'out' | 'real'
}

/** What the stand-in for Google holds: its files with their text, who they are shared with, how many uploads it took. */
export interface GoogleState {
  files: Record<string, { name: string; mimeType: string; trashed: boolean; text: string }>
  perms: { file: string; emailAddress: string; role: string; message: string | null; notify: string }[]
  uploads: number
}

export function googleState(running: Running): GoogleState {
  const file = path.join(running.google, 'state.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { files: {}, perms: [], uploads: 0 }
}

/** The Docs the stand-in holds that are not in its bin. */
export function googleDocs(running: Running): { id: string; name: string; text: string }[] {
  return Object.entries(googleState(running).files)
    .filter(([, f]) => f.mimeType === 'application/vnd.google-apps.document' && !f.trashed)
    .map(([id, f]) => ({ id, name: f.name, text: f.text }))
}

/** Break the stand-in (`fail`), or put files in its bin (`trash`), from its next request on. */
export function googleControl(running: Running, control: { fail?: 'expired' | 'offline'; trash?: string[] }): void {
  writeFileSync(path.join(running.google, 'control.json'), JSON.stringify(control))
}

/** Where the app writes a rendered file (it renders in a shadow of the paper, in its cache). */
export function rendered(running: Running, file: string): string {
  const shadows = path.join(running.userData, 'cache', 'shadows')
  const [only] = existsSync(shadows) ? readdirSync(shadows) : []
  return path.join(shadows, only ?? 'none', '_output', file)
}

export async function launch(paper: string | null, userData?: string, options: LaunchOptions = {}): Promise<Running> {
  const data = userData ?? mkdtempSync(path.join(os.tmpdir(), 'scriptorium-data-'))
  const { SCRIPTORIUM_PAPER: _paper, ELECTRON_RENDERER_URL: _url, ...env } = process.env as Record<string, string>
  const google = path.join(data, 'google')
  mkdirSync(google, { recursive: true })
  if (options.google && options.google !== 'real') {
    const settings = path.join(data, 'settings.json')
    const saved = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}
    const command = `uv run --project "${REPO_DIR}" python "${path.join(REPO_DIR, 'tests', 'serve_fake_google.py')}"`
    writeFileSync(settings, JSON.stringify({ ...saved, backendCommand: command }))
    if (!existsSync(path.join(google, 'control.json'))) googleControl({ google } as Running, {})
    if (options.google === 'out') writeFileSync(path.join(google, 'control.json'), JSON.stringify({ signed_in: false }))
  }
  const app = await _electron.launch({
    args: [APP_DIR, ...(paper ? [paper] : [])],
    cwd: APP_DIR,
    env: {
      ...env,
      SCRIPTORIUM_USER_DATA: data,
      SCRIPTORIUM_CACHE: path.join(data, 'cache'),
      SCRIPTORIUM_NO_FOCUS: '1',
      // no test sees the real sign-in to Google: without the stand-in, nobody is signed in
      ...(options.google === 'real' ? {} : { SCRIPTORIUM_CONFIG_DIR: path.join(google, 'config'), SCRIPTORIUM_FAKE_GOOGLE: google }),
    },
  })
  const page = await app.firstWindow()
  return { app, page, userData: data, google }
}

/** Save a picture of the window as the compositor draws it, when SCRIPTORIUM_SHOTS names a folder. */
export async function shot(running: Running, name: string): Promise<void> {
  const dir = process.env.SCRIPTORIUM_SHOTS
  if (!dir) return
  mkdirSync(dir, { recursive: true })
  const png = await running.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'),
  )
  writeFileSync(path.join(dir, name + '.png'), Buffer.from(png, 'base64'))
}

/** End the app without the "save your changes?" question, which a test cannot answer. */
export async function quit(running: Running): Promise<void> {
  await running.app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await running.app.close().catch(() => {})
}

/** Choose a menu command, as its keyboard shortcut would. */
export async function menu(app: ElectronApplication, action: MenuAction): Promise<void> {
  await app.evaluate(({ BrowserWindow }, a) => {
    BrowserWindow.getAllWindows()[0].webContents.send('menu', a)
  }, action)
}

/** Run a script inside the preview that is showing, and give back its result. */
export function inPreview<T>(page: Page, script: string): Promise<T> {
  return page.evaluate((code) => {
    const views = [...document.querySelectorAll('webview')] as unknown as {
      executeJavaScript: (code: string) => Promise<unknown>
      offsetParent: unknown
    }[]
    const showing = views.find((v) => v.offsetParent !== null)
    if (!showing) throw new Error('no preview is showing')
    return showing.executeJavaScript(code)
  }, script) as Promise<T>
}
