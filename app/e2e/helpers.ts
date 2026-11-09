import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron, type ElectronApplication, type Page } from '@playwright/test'
import type { MenuAction } from '../src/shared/types'

export const APP_DIR = path.resolve(__dirname, '..')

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
  '.gitignore': '_output/\n',
  'scriptorium.toml': 'root = "manuscript.qmd"\n',
}

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
}

/** A small prose-only paper in a fresh git repository. */
export function makePaper(): string {
  const repo = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-e2e-')), 'test-paper')
  for (const [rel, text] of Object.entries(FILES)) {
    const file = path.join(repo, rel)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A')
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'draft')
  return repo
}

export function gitStatus(repo: string): string {
  return git(repo, 'status', '--porcelain')
}

export interface Running {
  app: ElectronApplication
  page: Page
  userData: string
}

/** Where the app writes a rendered file (it renders in a shadow of the paper, in its cache). */
export function rendered(running: Running, file: string): string {
  const shadows = path.join(running.userData, 'cache', 'shadows')
  const [only] = existsSync(shadows) ? readdirSync(shadows) : []
  return path.join(shadows, only ?? 'none', '_output', file)
}

export async function launch(paper: string | null, userData?: string): Promise<Running> {
  const data = userData ?? mkdtempSync(path.join(os.tmpdir(), 'scriptorium-data-'))
  const { SCRIPTORIUM_PAPER: _paper, ELECTRON_RENDERER_URL: _url, ...env } = process.env as Record<string, string>
  const app = await _electron.launch({
    args: [APP_DIR, ...(paper ? [paper] : [])],
    cwd: APP_DIR,
    env: { ...env, SCRIPTORIUM_USER_DATA: data, SCRIPTORIUM_CACHE: path.join(data, 'cache'), SCRIPTORIUM_NO_FOCUS: '1' },
  })
  const page = await app.firstWindow()
  return { app, page, userData: data }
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
