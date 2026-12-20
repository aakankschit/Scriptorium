import { version } from '../package.json'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, makePaper, menu, quit, REPO_DIR, shot } from './helpers'

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { cwd, encoding: 'utf8' }).trim()
}

test('import comments from the Docs sent to a coauthor after signing in', async () => {
  const paper = makePaper()
  const data = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-return-'))
  const google = path.join(data, 'google')
  mkdirSync(google)
  const sentence = readFileSync(path.join(paper, 'sections/_introduction.qmd'), 'utf8').split('\n')[2]
  execFileSync('uv', ['run', 'python', '-c', 'import sys; from pathlib import Path; sys.path.insert(0,"tests"); from wordkit import make; make(Path(sys.argv[1]), [sys.argv[2]])',
    path.join(google, 'manuscript.docx'), sentence], { cwd: REPO_DIR })
  writeFileSync(path.join(google, 'control.json'), JSON.stringify({
    signed_in: false, returned_docs: ['manuscript'],
    comments: { f1: [{ id: 'c1', author: { displayName: 'John Smith' }, content: 'Define ultralarge.', quotedFileContent: { value: sentence } }] },
  }))
  mkdirSync(path.join(paper, 'reviews'))
  const commit = git(paper, 'rev-parse', 'HEAD')
  const send = { id: '2026-10-01', date: '2026-10-01', commit, short: commit.slice(0, 7), to: ['JS'],
    gdocs: { JS: { docs: { manuscript: { id: 'f1', url: 'https://docs.google.com/document/d/f1/edit' } } } } }
  writeFileSync(path.join(paper, 'reviews/sends.json'), JSON.stringify({ schema: 1, sends: [send] }))
  const running = await launch(paper, data, { google: 'in' })
  try {
    const { page } = running
    await expect(page.locator('.file-row').first()).toBeVisible()
    await menu(running.app, 'import-review')
    const dialog = page.getByRole('dialog', { name: 'Import review' })
    await dialog.getByLabel('Source', { exact: true }).selectOption('docs')
    await dialog.getByLabel('Coauthor').selectOption('JS')
    await expect(dialog.getByLabel('Sent version')).toHaveValue('2026-10-01')
    await dialog.getByRole('button', { name: 'Sign in to Google…' }).click()
    const button = dialog.getByRole('button', { name: 'Import', exact: true })
    await expect(button).toBeEnabled()
    await shot(running, 'docs-import')
    await button.click()
    const marker = page.getByRole('button', { name: 'Open comment JS1.01', exact: true })
    await expect(marker).toHaveAttribute('aria-current', 'true')
    await expect(page.locator('.margin')).toHaveCount(0)
    await marker.click()
    await expect(page.locator('.margin .card[data-comment="JS1.01"]')).toContainText('Define ultralarge.')
    await expect(dialog).toHaveCount(0)
  } finally { await quit(running) }
})

test('preview and apply a versioned template, with a backup of local edits', async () => {
  const paper = makePaper()
  const tpl = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-template-'))
  writeFileSync(path.join(tpl, 'copier.yml'), '{}\n')
  writeFileSync(path.join(tpl, '.copier-answers.yml.jinja'), '{{ _copier_answers | to_nice_yaml }}')
  writeFileSync(path.join(tpl, 'style.md'), 'Number section headings.\n')
  git(tpl, 'init', '-q')
  git(tpl, 'add', '-A')
  git(tpl, 'commit', '-qm', 'Initial template')
  writeFileSync(path.join(paper, '.copier-answers.yml'), JSON.stringify({ _src_path: tpl, _commit: git(tpl, 'rev-parse', 'HEAD') }))
  writeFileSync(path.join(paper, 'style.md'), 'Number section headings.\n')
  git(paper, 'add', '.copier-answers.yml', 'style.md')
  git(paper, 'commit', '-qm', 'Record template')
  writeFileSync(path.join(paper, 'notes.md'), 'My notes before updating.\n')
  writeFileSync(path.join(tpl, 'guide.md'), 'New guide\n')
  writeFileSync(path.join(paper, 'style.md'), 'Use short headings.\n')
  writeFileSync(path.join(tpl, 'style.md'), 'Use sentence case for headings.\n')
  git(tpl, 'add', 'guide.md', 'style.md')
  git(tpl, 'commit', '-qm', 'Add guide')
  const running = await launch(paper)
  try {
    const { page } = running
    await expect(page.locator('.file-row').first()).toBeVisible()
    await menu(running.app, 'update-template')
    const dialog = page.getByRole('dialog', { name: 'Update Paper Template' })
    await dialog.getByRole('button', { name: 'Preview original template' }).click()
    await expect(dialog.getByText('guide.md')).toBeVisible()
    expect(existsSync(path.join(paper, 'guide.md'))).toBe(false)
    await shot(running, 'template-preview')
    await dialog.getByRole('button', { name: 'Apply update' }).click()
    await expect(dialog.getByText('Template updated', { exact: true })).toBeVisible()
    expect(readFileSync(path.join(paper, 'guide.md'), 'utf8')).toBe('New guide\n')
    expect(git(paper, 'show', 'HEAD:notes.md')).toBe('My notes before updating.')
    await expect(dialog.getByText('Resolve conflicts in these files')).toBeVisible()
    await shot(running, 'template-conflicts')
    await dialog.getByRole('button', { name: 'style.md' }).click()
    await expect(page.locator('.tab.active')).toContainText('style.md')
  } finally { await quit(running) }
})

test('offers shipped template versions to an older paper', async () => {
  const paper = makePaper()
  const src = path.join(REPO_DIR, 'src/scriptorium/data')
  writeFileSync(path.join(paper, '.copier-answers.yml'), JSON.stringify({ _src_path: src }))
  const running = await launch(paper)
  try {
    await expect(running.page.locator('.file-row').first()).toBeVisible()
    await menu(running.app, 'update-template')
    const dialog = running.page.getByRole('dialog', { name: 'Update Paper Template' })
    await expect(dialog.getByText('Update from the template this app ships')).toBeVisible()
    await dialog.getByLabel('Starting version').selectOption('v0.2.0')
    await expect(dialog.getByRole('button', { name: 'Preview update' })).toBeEnabled()
    await shot(running, 'template-choice')
  } finally { await quit(running) }
})

test('update a shared paper made with an older shipped template', async () => {
  const paper = path.join(mkdtempSync(path.join(os.tmpdir(), 'scriptorium-old-paper-')), 'paper')
  const args = ['-I', '-B', '-m', 'scriptorium', 'new', paper, '--defaults', '--vcs-ref', 'v0.2.0']
  if (process.env.SCRIPTORIUM_PACKAGED_PYTHON) {
    execFileSync(process.env.SCRIPTORIUM_PACKAGED_PYTHON, args, { cwd: REPO_DIR })
  } else {
    execFileSync('uv', ['run', 'python', ...args, '--no-sync'], { cwd: REPO_DIR })
  }
  const settings = path.join(paper, 'scriptorium.toml')
  writeFileSync(settings, readFileSync(settings, 'utf8') + '\n# Keep my notes\n')
  const running = await launch(paper)
  try {
    await expect(running.page.locator('.file-row').first()).toBeVisible()
    // This template's first render writes example figures into the paper.
    // Let it finish before taking the snapshot that Apply must match.
    await expect(running.page.locator('.status-render')).toContainText('Preview rendered', { timeout: 90_000 })
    await menu(running.app, 'update-template')
    const dialog = running.page.getByRole('dialog', { name: 'Update Paper Template' })
    await expect(dialog.getByText('scriptorium.toml', { exact: true })).toBeVisible({ timeout: 60_000 })
    await shot(running, 'shipped-template-preview')
    await dialog.getByRole('button', { name: 'Apply update' }).click()
    await expect(dialog.getByText('Template updated', { exact: true })).toBeVisible({ timeout: 60_000 })
    await shot(running, 'shipped-template-updated')
    expect(readFileSync(settings, 'utf8')).toContain('python = "uv"')
    expect(readFileSync(settings, 'utf8')).toContain('# Keep my notes')
    const answers = readFileSync(path.join(paper, '.copier-answers.yml'), 'utf8')
    expect(answers).toContain('_src_path: scriptorium:paper-template')
    expect(answers).toContain(`_commit: v${version}`)
  } finally { await quit(running) }
})
