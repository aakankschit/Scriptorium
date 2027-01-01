import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  'scriptorium.toml': 'root = "manuscript.qmd"\n\n[coauthors.JS]\nname = "John Smith"\nemail = "js@example.org"\n',
}

/** What a paper with figure cells has besides: a section with a cell that draws, one that fails, and a
 * figure placed from a file. The manuscript names the markdown engine, so the preview renders without
 * Jupyter (its cells are shown, not run): the environments these tests use are stand-ins with no Jupyter. */
const FIGURE_FILES: Record<string, string> = {
  'manuscript.qmd': `---
title: "A paper for testing"
engine: markdown
abstract: |
  Adaptive selection recovers more top compounds than legacy selection.
---

{{< include sections/_introduction.qmd >}}

{{< include sections/_results.qmd >}}

{{< include sections/_figures.qmd >}}
`,
  'sections/_figures.qmd': `# 3. Figures {#sec-figures}

Recovery rises as the window widens.

\`\`\`{python}
#| label: fig-line
import matplotlib.pyplot as plt
fig, ax = plt.subplots()
ax.plot([1, 2, 3], [2, 4, 8])
\`\`\`

::: {#fig-broken}
\`\`\`{python}
import matplotlib.pyplot as plt
raise ValueError("no data for the scatter plot")
\`\`\`

A figure whose cell fails.
:::

![Scores of the chosen products.](figures/scatter.png){#fig-scatter}

The scores agree across the panel.
`,
  '.gitignore': '_output/\n.scriptorium/\n.venv/\n',
}

/** The stand-ins for Python environments, shared with the backend's tests (tests/standins.py). */
function standin(...args: string[]): string {
  return execFileSync('python3', [path.join(REPO_DIR, 'tests', 'standins.py'), ...args], { encoding: 'utf8' }).trim()
}

/** A real venv in `dir`, without pip and with nothing downloaded. `packages` are made importable: `matplotlib`
 * as a stand-in that draws a PNG, the rest as empty packages. With `uv` it is marked as uv marks its own.
 * Returns its interpreter. */
export function makeVenv(dir: string, options: { uv?: boolean; packages?: string[] } = {}): string {
  return standin('venv', dir, ...(options.uv ? ['--uv'] : []), '--with', (options.packages ?? []).join(','))
}

/** A folder laid out like a conda install, with an environment for each name (and its packages), and a
 * `conda` that lists them and does nothing else. Returns that program, for `launch`'s `conda`. */
export function makeConda(root: string, envs: Record<string, string[]>): string {
  return standin('conda', root, ...Object.entries(envs).map(([name, packages]) => `${name}=${packages.join(',')}`))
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
    id: `JS1.0${seq}`, seq, page: seq, type: 'Highlight', source_ref: null, author: 'John Smith',
    created: '2026-10-04T08:41', comment: `Comment number ${seq} from the reviewer.`, quote: text.slice(0, 24),
    quote_kind: 'highlight', context: text, replies: [], rect: null, crop: null, crop_size: null,
    anchor: { file, line, text, score: 100, method: 'fuzzy', candidates: [] },
    current: { file, line, state: 'same', checked: '2026-10-05' },
    kind: null, status: 'open', response: '', links: {}, group: null, proposal: null, resolved_in: null, flags: [],
    ...fields,
  }
}

/** A round of comments on the test paper: two open ones in the introduction (the second far down), one open in
 * the results, and one applied whose sentence has since been cut from the introduction.
 * With figure cells, also mark the sentence above the first cell. */
function ledgerFiles(figures = false): Record<string, string | Buffer> {
  const intro = 'sections/_introduction.qmd'
  const round = 'reviews/2026-10-02_smith'
  const data = {
    schema: 2,
    round: { prefix: 'JS1', reviewer: 'John Smith', round: 1, received: '2026-10-02', source: 'pdf', send_id: null,
      pdf: 'annotated.pdf', pages: 3, pdf_sha256: '0'.repeat(64) },
    comments: [
      ledgerComment(1, intro, 4, 'Thompson sampling searches over reagents instead of products [@smith2020].',
        { crop: 'crops/JS1.01.png', crop_size: [1, 1], links: { related: ['JS1.03'] } }),
      ledgerComment(2, intro, 69, 'This closing sentence of the introduction sits far down the page.'),
      ledgerComment(3, 'sections/_results.qmd', 4, 'The advantage held on every library in the panel.'),
      ledgerComment(4, intro, 5, 'A limitations sentence that was cut from the paper some time ago.',
        { status: 'applied', response: 'Cut, as suggested.' }),
      ...(figures ? [ledgerComment(5, 'sections/_figures.qmd', 3, 'Recovery rises as the window widens.')] : []),
    ],
  }
  return {
    [`${round}/comments.json`]: JSON.stringify(data, null, 1) + '\n',
    [`${round}/crops/JS1.01.png`]: ONE_PIXEL_PNG,
  }
}

/** A small prose-only paper in a fresh git repository; with `reviews`, it has a round of comments.
 * With `sent` too, the round records the commit its reviewer read, and the text has been revised since.
 * With `figures`, it has figure cells, a figure file, and its own environment in .venv: one made by uv,
 * with (a stand-in for) matplotlib and nothing of Jupyter. */
export function makePaper(options: { reviews?: boolean; sent?: boolean; figures?: boolean } = {}): string {
  const repo = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-e2e-')), 'test-paper')
  const files = { ...FILES, ...(options.figures ? FIGURE_FILES : {}), ...(options.reviews ? ledgerFiles(options.figures) : {}) }
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(repo, rel)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  if (options.figures) {
    mkdirSync(path.join(repo, 'figures'))
    copyFileSync(path.join(REPO_DIR, 'tests', 'fixture-paper', 'figures', 'scatter.png'), path.join(repo, 'figures', 'scatter.png'))
    makeVenv(path.join(repo, '.venv'), { uv: true, packages: ['matplotlib'] })
  }
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A')
  const commit = (message: string): string =>
    git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', message)
  commit('draft')
  if (options.reviews && options.sent) {
    const ledger = path.join(repo, 'reviews/2026-10-02_smith/comments.json')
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
  const data = JSON.parse(readFileSync(path.join(repo, 'reviews/2026-10-02_smith/comments.json'), 'utf8'))
  return data.comments.find((c: { id: string }) => c.id === id)
}

export function gitStatus(repo: string): string {
  return git(repo, 'status', '--porcelain')
}

/** The backend of this checkout. The `scriptorium` on the PATH may be another checkout's, without what is tested here. */
export const BACKEND_COMMAND = `uv run --project "${REPO_DIR}" scriptorium`
/** Where no Zotero answers: every launch without the stand-in points the backend here, never at the real one (port 23119). */
export const NO_ZOTERO = 'http://127.0.0.1:9'

/** What the stand-in for Zotero holds (tests/fakezotero.py): made-up libraries, items and collections. */
export interface ZoteroState {
  mode?: 'ok' | 'off'
  version?: string
  better_bibtex?: string | null
  groups?: { id: number; name: string }[]
  items?: Record<string, unknown>[]
  collections?: { library: string; key: string; name: string; parent: string | null }[]
}

export interface ZoteroStandIn {
  url: string
  /** Its state file, read again on every request; `<state>.log` has the requests, one JSON line each. */
  state: string
  process: ChildProcess
}

/** What the stand-in for GitHub (tests/fakegh.py, installed by `python tests/fakegh.py --install`) keeps in its
 * folder: `state.json` (who is signed in, the repositories, their issues), `control.json` (how it fails) and
 * `calls.jsonl` (every call it was asked, one JSON line each). Read and change them with `githubState`,
 * `githubControl` and `githubCalls`. The app's `ghPath` setting names `launcher`. */
export interface GitHubStandIn {
  folder: string
  launcher: string
}

/** What a test seeds the stand-in for GitHub with (`launch(..., { github })`). Everyone is made up. */
export interface GitHubSeed {
  /** Who is signed in; null for nobody (the default of a launch with no `github` option). Default 'jsmith'. */
  login?: string | null
  /** Their name. Default 'John Smith'. */
  name?: string
  /** The repositories, by `owner/name`. The facts are `FakeGitHub.add_repo`'s: private, has_issues, can_push,
   * default_branch, assignees (logins, or {login, name}), labels, description, updated, association. */
  repos?: Record<string, {
    private?: boolean
    has_issues?: boolean
    can_push?: boolean
    default_branch?: string
    assignees?: (string | { login: string; name?: string | null })[]
    labels?: (string | { name: string; color?: string; description?: string })[]
    description?: string | null
    updated?: string
    association?: string
    /** `FakeGitHub.add_issue`'s fields (title, body, author, assignees, labels, association, created, updated, state,
     * state_reason, pull_request), and its `comments`: `FakeGitHub.add_comment`'s (body, author, association, created). */
    issues?: Record<string, unknown>[]
  }>
  /** What the stand-in is told to do from the start (`control.json`): fail, fail_after, delay, login_delay, page_size. */
  control?: Record<string, unknown>
}

export interface Running {
  app: ElectronApplication
  /** The stand-in for GitHub: in every launch, signed out unless the launch said otherwise. */
  github: GitHubStandIn
  /** The stand-in for Zotero, when the app was launched with one. */
  zotero: ZoteroStandIn | null
  page: Page
  userData: string
  /** The folder the stand-in for Google reads and writes, when the app was launched with one. */
  google: string
  /** Where the stand-ins for Codex and the ACP agent say what they were started with and asked. */
  agents: string
  /** The folder the stand-in for Claude writes what it was started with, and its chats. */
  claude: string
  /** Where the stand-in for the journal formats writes what it was asked (calls.json) and reads what to do (control.json). */
  formats: string
}

/** What the stand-in for the journal formats has been asked, in order. */
export function formatCalls(running: Running): { what: string; [key: string]: unknown }[] {
  const file = path.join(running.formats, 'calls.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
}

/** What the stand-in for Claude was last started with. The key itself is never written: only its last four characters. */
export function claudeStarted(running: Running): Record<string, any> {
  return JSON.parse(readFileSync(path.join(running.claude, 'started.json'), 'utf8'))
}

export interface LaunchOptions {
  /** Use the application's tool selection and optionally isolate its home and PATH. */
  toolchain?: { env: Record<string, string>; emptyGitIdentity?: boolean }
  /** Run the backend on a stand-in for Google (tests/serve_fake_google.py): signed in, or not yet.
   * 'real' is for the live check alone: the installed backend, with whoever is signed in to Google. */
  google?: 'in' | 'out' | 'real'
  /** Run the chat on a stand-in for Claude (e2e/fake-claude.mjs): no model, no network, no cost.
   * `source` is the credential the stand-in says it started on, to test that anything but the key is refused. */
  claude?: boolean | { source?: string; plan?: string; auto?: false }
  /** Stand-ins for the other assistants' programs (e2e/fake-codex.mjs, e2e/fake-acp.mjs, e2e/fake-ollama.mjs). Without them, those programs are "not installed". */
  codex?: boolean | 'signed-out'
  acp?: boolean
  ollama?: number
  /** How much every assistant does unasked. Left out, it is "ask": every edit and command waits, as before there
   * were modes. Null leaves the setting out, so each assistant is in its usual mode, as on a first launch. */
  mode?: 'ask' | 'edits' | 'auto' | null
  /** Run the backend on stand-ins for the journal formats (tests/serve_fake_formats.py): a made-up journal whose
   * PDF is the paper's ordinary one with a subtitle, and a bundle that is a few small files. No journal's LaTeX is needed. */
  formats?: boolean
  /** The conda program the backend finds (from `makeConda`). Without one, it finds a conda that has no environments. */
  conda?: string
  /** Run a stand-in for Zotero (tests/fakezotero.py) holding this, and point the backend at it. Without it, the
   * backend is pointed where nothing answers: Zotero is "not open". No test reaches the real Zotero. */
  zotero?: ZoteroState
  /** Seed the stand-in for GitHub (tests/fakegh.py) with this: signed in as John Smith unless `login` says otherwise.
   * Every launch has the stand-in, signed out when this is left out: no test reaches GitHub, or the `gh` of whoever is
   * at this computer (the `ghPath` setting names the stand-in, which wins over a `gh` on the PATH). The state is kept
   * when the same data folder is launched again, unless this is given again. */
  github?: GitHubSeed
}

/** What the stand-in for Google holds: its files with their text, who they are shared with, how many uploads it took. */
/** A comment in a Doc, as Drive holds it. */
export interface GoogleComment {
  id: string
  author: { displayName: string; me: boolean }
  content: string
  createdTime: string
  resolved: boolean
  deleted: boolean
  quotedFileContent?: { mimeType: string; value: string }
  replies: { id?: string; content?: string; action?: string }[]
}

/** A comment as a reader of the Doc made it in Google Docs, on the words they had selected. */
export function googleComment(id: string, content: string, quoted = '', author = 'John Smith'): GoogleComment {
  return {
    id, author: { displayName: author, me: false }, content, createdTime: '2026-11-09T09:00:00.000Z', resolved: false, deleted: false,
    quotedFileContent: { mimeType: 'text/html', value: quoted }, replies: [],
  }
}

export interface GoogleState {
  files: Record<string, { name: string; mimeType: string; trashed: boolean; text: string; comments: GoogleComment[] }>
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

/** Break the stand-in (`fail`), put files in its bin (`trash`), or put comments in a Doc as its readers
 * would (`comments`, by the Doc's ID), from its next request on. */
export function googleControl(
  running: Running,
  control: { fail?: 'expired' | 'offline'; trash?: string[]; comments?: Record<string, GoogleComment[]> },
): void {
  writeFileSync(path.join(running.google, 'control.json'), JSON.stringify(control))
}

/** Where the app writes a rendered file (it renders in a shadow of the paper, in its cache). */
export function rendered(running: Running, file: string): string {
  const shadows = path.join(running.userData, 'cache', 'shadows')
  const [only] = existsSync(shadows) ? readdirSync(shadows) : []
  return path.join(shadows, only ?? 'none', '_output', file)
}

function testGitConfig(dir: string): string {
  const file = path.join(dir, 'gitconfig')
  writeFileSync(file, '[user]\n\tname = Test Author\n\temail = test@example.org\n[init]\n\tdefaultBranch = main\n')
  return file
}

/** A conda that answers that there are no environments. */
function emptyConda(dir: string): string {
  const conda = path.join(dir, 'conda')
  writeFileSync(conda, '#!/bin/sh\necho \'{"envs": []}\'\n')
  chmodSync(conda, 0o755)
  return conda
}

/** Start the stand-in for Zotero on `state` (written to a file in `dir`), and wait for the address it serves on. */
async function startZotero(dir: string, state: ZoteroState): Promise<ZoteroStandIn> {
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'state.json')
  writeFileSync(file, JSON.stringify(state))
  // in a process group of its own, so that stopping it stops the Python under `uv run` too
  const child = spawn('uv', ['run', '--project', REPO_DIR, 'python', path.join(REPO_DIR, 'tests', 'fakezotero.py'), '--state', file], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const url = await new Promise<string>((resolve, reject) => {
    let out = ''
    let err = ''
    const timer = setTimeout(() => reject(new Error(`the stand-in for Zotero did not start: ${err}`)), 30_000)
    child.stdout!.setEncoding('utf8').on('data', (chunk: string) => {
      out += chunk
      const line = out.split('\n').find((l) => l.trim().startsWith('{'))
      if (!line) return
      clearTimeout(timer)
      resolve(JSON.parse(line).url)
    })
    child.stderr!.setEncoding('utf8').on('data', (chunk: string) => (err += chunk))
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`the stand-in for Zotero stopped (exit ${code}): ${err}`))
    })
  })
  child.removeAllListeners('exit')
  return { url, state: file, process: child }
}

function stopZotero(zotero: ZoteroStandIn | null): void {
  const pid = zotero?.process.pid
  if (!pid || zotero.process.exitCode !== null) return
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    // gone already
  }
}

/** The requests the stand-in for Zotero has had, in order. */
export function zoteroRequests(running: Running): { method: string; path: string; body: string }[] {
  const log = running.zotero ? running.zotero.state + '.log' : ''
  if (!log || !existsSync(log)) return []
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

/** Give the stand-in for Zotero what it holds from its next request on. */
export function setZotero(running: Running, state: ZoteroState): void {
  if (!running.zotero) throw new Error('this app was launched without the stand-in for Zotero')
  writeFileSync(running.zotero.state, JSON.stringify(state))
}

/** The python that runs the stand-ins written in Python: the packaged one when the tests run on a built app, else this checkout's. */
export function standInPython(): { program: string; args: string[] } {
  const packaged = process.env.SCRIPTORIUM_PACKAGED_PYTHON
  return packaged ? { program: packaged, args: ['-I', '-B'] } : { program: 'uv', args: ['run', '--project', REPO_DIR, 'python'] }
}

/** Make the stand-in for GitHub in `dir` (its launcher, state, control and call log) and seed it. */
function startGitHub(dir: string, seed: GitHubSeed | undefined): GitHubStandIn {
  mkdirSync(dir, { recursive: true })
  // the installer writes a signed-in state of its own when there is none: look before it does
  const first = !existsSync(path.join(dir, 'state.json'))
  const python = standInPython()
  const env = { ...process.env, UV_PYTHON_DOWNLOADS: 'never' }
  const script = path.join(REPO_DIR, 'tests', 'fakegh.py')
  const launcher = execFileSync(python.program, [...python.args, script, '--install', dir], { env, encoding: 'utf8' }).trim().split('\n').at(-1)!
  if (seed || first) {
    const code = [
      'import json, sys',
      'from pathlib import Path',
      `sys.path.insert(0, ${JSON.stringify(path.join(REPO_DIR, 'tests'))})`,
      'from fakegh import FakeGitHub',
      'folder, spec = Path(sys.argv[1]), json.loads(sys.argv[2])',
      'gh = FakeGitHub(folder)',
      'with gh.edit() as st:',
      "    st['login'] = spec['login'] or 'jsmith'",
      "    st['name'] = spec['name']",
      "    st['signed_in'] = bool(spec['login'])",
      "    st['repos'] = {}",
      "for slug, facts in spec['repos'].items():",
      "    issues = facts.pop('issues', [])",
      '    gh.add_repo(slug, **facts)',
      '    for issue in issues:',
      "        comments = issue.pop('comments', [])",
      '        number = gh.add_issue(slug, **issue)',
      '        for comment in comments:',
      '            gh.add_comment(slug, number, **comment)',
      "if spec['control']:",
      "    gh.control(**spec['control'])",
    ].join('\n')
    const spec = { login: seed ? (seed.login === undefined ? 'jsmith' : seed.login) : null, name: seed?.name ?? 'John Smith', repos: seed?.repos ?? {}, control: seed?.control ?? {} }
    execFileSync(python.program, [...python.args, '-c', code, dir, JSON.stringify(spec)], { env, encoding: 'utf8' })
  }
  return { folder: dir, launcher }
}

/** What the stand-in for GitHub holds now: who is signed in, the repositories with their issues and comments. */
export function githubState(running: Running): { login: string; name: string; signed_in: boolean; repos: Record<string, any> } {
  return JSON.parse(readFileSync(path.join(running.github.folder, 'state.json'), 'utf8'))
}

/** Every call the stand-in for GitHub has had, in order: `{argv, request, fail}`, request being
 * `{method, path, query, body, paginate, slurp, hostname}` for an `api` call. Empty when none was made. */
export function githubCalls(running: Running): { argv: string[]; request: { method: string; path: string; query: Record<string, string>; body: any } | null; fail: string | null }[] {
  const file = path.join(running.github.folder, 'calls.jsonl')
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
}

/** Change what the stand-in for GitHub does from its next call on: `{ fail: 'offline' | 'signed-out' | 'forbidden' | null,
 * fail_after, delay, login_delay, page_size }`. The keys not named stay as they are. */
export function githubControl(running: Running, change: Record<string, unknown>): void {
  const file = path.join(running.github.folder, 'control.json')
  const now = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  // `fail_after` counts from now, as FakeGitHub.control() does: `_from` is how many network calls the stand-in has counted
  const counter = path.join(running.github.folder, 'count.txt')
  const from = change.fail_after != null ? { _from: existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0 } : {}
  writeFileSync(file, JSON.stringify({ ...now, ...change, ...from }))
}

export async function launch(paper: string | null, userData?: string, options: LaunchOptions = {}): Promise<Running> {
  const data = userData ?? mkdtempSync(path.join(os.tmpdir(), 'scriptorium-data-'))
  const { SCRIPTORIUM_PAPER: _paper, ELECTRON_RENDERER_URL: _url, ...env } = process.env as Record<string, string>
  // the backend is this checkout's, unless a stand-in names its own (or a test has set a command of its own).
  // The live check with the real Google ('real') keeps the installed backend, signed in as it is.
  const packagedPython = process.env.SCRIPTORIUM_PACKAGED_PYTHON
  if (!packagedPython && !options.google && !options.formats && !options.toolchain) {
    const settings = path.join(data, 'settings.json')
    const saved = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}
    if (!(saved.backendOverride ?? saved.backendCommand) || (!('backendOverride' in saved) && saved.backendCommand === 'scriptorium')) writeFileSync(settings, JSON.stringify({ ...saved, backendOverride: BACKEND_COMMAND }))
  }
  // GitHub is a stand-in in every launch, and the app is told to use it through its own setting, which wins over
  // a `gh` on the PATH (the backend is handed the resolved path as SCRIPTORIUM_GH)
  const github = startGitHub(path.join(data, 'github'), options.github)
  {
    const settings = path.join(data, 'settings.json')
    const saved = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}
    writeFileSync(settings, JSON.stringify({ ...saved, ghPath: github.launcher }))
  }
  const zotero = options.zotero ? await startZotero(path.join(data, 'zotero'), options.zotero) : null
  const google = path.join(data, 'google')
  mkdirSync(google, { recursive: true })
  if (options.google && options.google !== 'real') {
    const settings = path.join(data, 'settings.json')
    const saved = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}
    const python = packagedPython ? `"${packagedPython}" -I -B` : `uv run --project "${REPO_DIR}" python`
    const command = `${python} "${path.join(REPO_DIR, 'tests', 'serve_fake_google.py')}"`
    writeFileSync(settings, JSON.stringify({ ...saved, backendOverride: command }))
    if (!existsSync(path.join(google, 'control.json'))) googleControl({ google } as Running, {})
    if (options.google === 'out') writeFileSync(path.join(google, 'control.json'), JSON.stringify({ signed_in: false }))
  }
  const formats = path.join(data, 'formats')
  if (options.formats) {
    const settings = path.join(data, 'settings.json')
    const saved = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}
    const command = `uv run --project "${REPO_DIR}" python "${path.join(REPO_DIR, 'tests', 'serve_fake_formats.py')}"`
    writeFileSync(settings, JSON.stringify({ ...saved, backendOverride: command }))
    mkdirSync(formats, { recursive: true })
  }
  if (options.mode !== null) {
    const settings = path.join(data, 'settings.json')
    const saved = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}
    // only on a first launch: a later one keeps what the window was left set to
    if (!saved.choices) {
      const choice = { model: null, effort: null, mode: options.mode ?? 'ask' }
      writeFileSync(settings, JSON.stringify({ ...saved, choices: { claude: choice, chatgpt: choice, gemini: choice, local: choice } }))
    }
  }
  const claude = path.join(data, 'claude')
  const agents = path.join(data, 'agents')
  mkdirSync(agents, { recursive: true })
  const how = typeof options.claude === 'object' ? options.claude : {}
  // Claude signs in by key in these tests unless one names a plan (the plan may be '', for "Claude Code is not signed in")
  if (how.plan === undefined) {
    const settings = path.join(data, 'settings.json')
    const saved = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}
    if (saved.claudeAuth === undefined) writeFileSync(settings, JSON.stringify({ ...saved, claudeAuth: 'key' }))
  }
  const node = process.execPath
  const stand = (file: string): string => `"${node}" "${path.join(APP_DIR, 'e2e', file)}"`
  // No test ever starts a real assistant or sees a real sign-in: Claude is always the stand-in, and the other
  // programs are stand-ins when asked for and otherwise "not installed".
  const fake = {
    SCRIPTORIUM_FAKE_CLAUDE: path.join(APP_DIR, 'e2e', 'fake-claude.mjs'),
    SCRIPTORIUM_FAKE_CLAUDE_LOG: claude,
    ...(how.source ? { SCRIPTORIUM_FAKE_CLAUDE_SOURCE: how.source } : {}),
    ...(how.plan ? { SCRIPTORIUM_FAKE_CLAUDE_PLAN: how.plan } : {}),
    // a Claude Code that will not check its own actions here: asked for "auto", it stays as it was and says so
    ...(how.auto === false ? { SCRIPTORIUM_FAKE_CLAUDE_AUTO: 'no' } : {}),
    // a login from elsewhere on this computer: it must not reach a chat that is on the key
    CLAUDE_CODE_OAUTH_TOKEN: 'a-token-from-elsewhere',
    SCRIPTORIUM_CODEX: options.codex ? stand('fake-codex.mjs') : '/nowhere/codex',
    SCRIPTORIUM_ACP: options.acp ? stand('fake-acp.mjs') : '/nowhere/agy acp',
    SCRIPTORIUM_OLLAMA: `http://127.0.0.1:${options.ollama ?? 9}`,
    SCRIPTORIUM_FAKE_AGENT_LOG: agents,
    ...(options.codex === 'signed-out' ? { SCRIPTORIUM_FAKE_CODEX: 'signed-out' } : {}),
  }
  // SCRIPTORIUM_PACKAGED names a built app's executable, to run the same tests on the build that is handed over
  const built = process.env.SCRIPTORIUM_PACKAGED
  let app: ElectronApplication
  try {
    app = await _electron.launch({
      ...(built ? { executablePath: built, args: paper ? [paper] : [] } : { args: [APP_DIR, ...(paper ? [paper] : [])] }),
      cwd: APP_DIR,
      env: {
        ...env,
        ...fake,
        ...options.toolchain?.env,
        SCRIPTORIUM_USER_DATA: data,
        SCRIPTORIUM_CACHE: path.join(data, 'cache'),
        SCRIPTORIUM_NO_FOCUS: '1',
        SCRIPTORIUM_FAKE_FORMATS: formats,
        // git as the tests' own author: a paper made in a test is committed without the identity of whoever is at this computer
        GIT_CONFIG_GLOBAL: options.toolchain?.emptyGitIdentity ? path.join(data, 'no-git-config') : testGitConfig(data),
        // no test runs the real conda or lists the environments of whoever is at this computer
        SCRIPTORIUM_CONDA: options.conda ?? emptyConda(data),
        // no test sees the real sign-in to Google: without the stand-in, nobody is signed in. This folder is also where the
        // app keeps what it has read from GitHub (the issues of each paper, `papers/<key>/issues-cache.json`), so every
        // launch but the live-Google one gets a scratch folder, and no test writes into the real one. The live-Google
        // spec must keep its real sign-in there; it opens a paper with no GitHub remote and the stand-in GitHub signed
        // out, so no issue cache is written (a refresh that fails leaves the cache as it was).
        ...(options.google === 'real' ? {} : { SCRIPTORIUM_CONFIG_DIR: path.join(google, 'config'), SCRIPTORIUM_FAKE_GOOGLE: google }),
        // no test reaches the Zotero of whoever is at this computer: the stand-in, or nothing
        SCRIPTORIUM_ZOTERO: zotero?.url ?? NO_ZOTERO,
        // no test reaches GitHub: the stand-in, and for any `gh` that is run by mistake an empty configuration and no token
        SCRIPTORIUM_GH: github.launcher,
        SCRIPTORIUM_FAKE_GH: github.folder,
        GH_CONFIG_DIR: path.join(data, 'gh-config'),
        GH_TOKEN: '',
        GITHUB_TOKEN: '',
        GH_ENTERPRISE_TOKEN: '',
        GITHUB_ENTERPRISE_TOKEN: '',
      },
    })
  } catch (e) {
    stopZotero(zotero)
    throw e
  }
  // the stand-in goes when the app does, however it ends
  app.on('close', () => stopZotero(zotero))
  const page = await app.firstWindow()
  // SCRIPTORIUM_THEME=dark runs the tests with the window in its dark theme, to look at their pictures in it
  const theme = process.env.SCRIPTORIUM_THEME
  if (theme === 'dark' || theme === 'light') await page.emulateMedia({ colorScheme: theme })
  return { app, github, zotero, page, userData: data, google, claude, agents, formats }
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
  stopZotero(running.zotero)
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

/** Make the app's own git commands (a clone of https://github.com/SLUG.git) read the bare repository `bare` on disk instead:
 * an `insteadOf` line in the test's own git configuration, never the real one. */
export function redirectGitHub(running: Running, slug: string, bare: string): void {
  appendFileSync(path.join(running.userData, 'gitconfig'), `[url "${bare}"]\n\tinsteadOf = https://github.com/${slug}.git\n`)
}
