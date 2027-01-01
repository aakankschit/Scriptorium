/** GitHub from the main process: the links that may be opened, what the sign-in and clone commands print,
 * cancelling a sign-in, the setting and the menu. The backend is a small program that prints what the real one does. */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { accountFrom, cancelLogin, clone, cloneName, cloneProblem, clonedPath, codeFrom, failureWords, isGitHubUrl, login, loginUnderWay, logoutResult } from '../src/main/github'
import { buildMenuTemplate } from '../src/main/menu'
import { DEFAULT_SETTINGS, SettingsStore } from '../src/main/settings'

vi.mock('electron', () => ({ app: { name: 'Scriptorium' }, BrowserWindow: {}, Menu: {} }))

describe('the links that are opened from the window', () => {
  it('are on github.com over https', () => {
    expect(isGitHubUrl('https://github.com/login/device')).toBe(true)
    expect(isGitHubUrl('https://github.com/jsmith/paper/issues/3#issuecomment-1')).toBe(true)
    expect(isGitHubUrl('https://github.com')).toBe(true)
  })

  it.each([
    'http://github.com/jsmith/paper',
    'https://github.com.evil.example/jsmith',
    'https://evilgithub.com/jsmith',
    'https://www.github.com/jsmith',
    'https://github.com@evil.example/jsmith',
    'https://jsmith:secret@github.com/jsmith',
    'https://github.com:8443/jsmith',
    'https://evil.example/https://github.com/jsmith',
    'file:///Users/jsmith/paper',
    'javascript:alert(1)',
    'github.com/jsmith',
    '//github.com/jsmith',
    ' https://github.com/jsmith',
    'https://github.com/jsmith\n',
    'https://github.com/js mith',
    '',
  ])('are refused: %j', (url) => {
    expect(isGitHubUrl(url)).toBe(false)
  })

  it('are refused when they are not text', () => {
    for (const value of [null, undefined, 42, { href: 'https://github.com/' }, ['https://github.com/']]) expect(isGitHubUrl(value)).toBe(false)
  })
})

describe('what the sign-in and clone commands print', () => {
  it('reads the one-time code line', () => {
    expect(codeFrom('{"code": "ABCD-1234", "url": "https://github.com/login/device"}')).toEqual({ code: 'ABCD-1234', url: 'https://github.com/login/device' })
    expect(codeFrom('{"installed": true, "signed_in": true, "login": "jsmith", "name": "John Smith", "why": null}')).toBeNull()
    expect(codeFrom('Signed in to GitHub as @jsmith.')).toBeNull()
    expect(codeFrom('')).toBeNull()
  })

  it('reads the account line, signed in or not', () => {
    expect(accountFrom('{"installed": true, "signed_in": true, "login": "jsmith", "name": "John Smith", "why": null}')).toEqual({
      installed: true, signed_in: true, login: 'jsmith', name: 'John Smith', id: null, email: null, why: null,
    })
    expect(accountFrom('{"installed": true, "signed_in": true, "login": "jsmith", "name": "John Smith", "id": 1001, "email": "js@example.org", "why": null}')).toMatchObject({ id: 1001, email: 'js@example.org' })
    expect(accountFrom('{"installed": false, "signed_in": false, "login": null, "name": null, "why": "GitHub’s program (gh) is not installed."}')).toMatchObject({
      installed: false, signed_in: false, login: null, why: 'GitHub’s program (gh) is not installed.',
    })
    expect(accountFrom('{"code": "ABCD-1234", "url": "https://github.com/login/device"}')).toBeNull()
    expect(accountFrom('[1]')).toBeNull()
    expect(accountFrom('not json')).toBeNull()
  })

  it('says why a command failed in its last words', () => {
    expect(failureWords('Cloning into x...\nremote: Repository not found.\nCould not find jsmith/nothing on GitHub. Check the name.\n', 'fallback'))
      .toBe('remote: Repository not found. Could not find jsmith/nothing on GitHub. Check the name.')
    expect(failureWords('\u001b[31mYou are not signed in to GitHub.\u001b[0m\n', 'fallback')).toBe('You are not signed in to GitHub.')
    expect(failureWords('  \n', 'It stopped.')).toBe('It stopped.')
  })

  it('reads where a clone put the paper', () => {
    expect(clonedPath('{"path": "/papers/paper"}\n')).toBe('/papers/paper')
    expect(clonedPath('noise\n{"path": "/papers/paper"}\n')).toBe('/papers/paper')
    expect(clonedPath('')).toBeNull()
    expect(clonedPath('{"installed": true}\n')).toBeNull()
  })

  it('names the folder after the repository, and refuses anything that is not owner/name', () => {
    expect(cloneName('jsmith/paper')).toBe('paper')
    expect(cloneName('jsmith/paper.git')).toBe('paper')
    expect(cloneName('jdoe/my.paper_2')).toBe('my.paper_2')
    for (const bad of ['paper', 'jsmith/', '/paper', 'jsmith/..', 'jsmith/a/b', '-x/paper', 'https://github.com/jsmith/paper', 'jsmith/pa per', '--upload-pack=x/paper']) {
      expect(cloneName(bad)).toBeNull()
    }
  })
})

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'scriptorium-github-test-'))
})
afterEach(() => {
  cancelLogin()
  rmSync(dir, { recursive: true, force: true })
})

describe('where a paper may be copied to', () => {
  it('is a folder that exists, with no folder of the repository’s name that has things in it', async () => {
    mkdirSync(path.join(dir, 'empty'))
    mkdirSync(path.join(dir, 'taken'))
    writeFileSync(path.join(dir, 'taken', 'manuscript.qmd'), '# T\n')
    mkdirSync(path.join(dir, 'taken-only-dsstore'))
    mkdirSync(path.join(dir, 'only', 'paper'), { recursive: true })
    writeFileSync(path.join(dir, 'only', 'paper', '.DS_Store'), '')
    writeFileSync(path.join(dir, 'file'), 'x')
    mkdirSync(path.join(dir, 'file-there'))
    writeFileSync(path.join(dir, 'file-there', 'paper'), 'x')
    mkdirSync(path.join(dir, 'taken', 'paper'))
    writeFileSync(path.join(dir, 'taken', 'paper', 'manuscript.qmd'), '# T\n')
    mkdirSync(path.join(dir, 'empty', 'paper'))
    expect(await cloneProblem('jsmith/paper', dir)).toBeNull()
    expect(await cloneProblem('jsmith/paper', path.join(dir, 'empty'))).toBeNull()
    expect(await cloneProblem('jsmith/paper', path.join(dir, 'only'))).toBeNull()
    expect(await cloneProblem('jsmith/paper', path.join(dir, 'taken'))).toBe('paper already exists there and has things in it. Choose another folder, or one that has no paper in it.')
    expect(await cloneProblem('jsmith/paper', path.join(dir, 'file-there'))).toBe('There is already a file called paper there. Choose another folder.')
    expect(await cloneProblem('jsmith/paper', path.join(dir, 'nowhere'))).toBe(`${path.join(dir, 'nowhere')} does not exist.`)
    expect(await cloneProblem('jsmith/paper', path.join(dir, 'file'))).toBe(`${path.join(dir, 'file')} is not a folder.`)
    expect(await cloneProblem('jsmith/paper', 'relative')).toBe('Choose where to put the paper.')
    expect(await cloneProblem('paper', dir)).toBe('Choose a repository by its name on GitHub, such as owner/paper.')
  })
})

/** A backend that behaves as `scriptorium github ...` does, as FAKE tells it to. */
function fakeBackend(): string[] {
  const script = path.join(dir, 'backend.cjs')
  writeFileSync(script, `
const [, , group, what, ...rest] = process.argv
const mode = process.env.FAKE
const code = JSON.stringify({ code: 'ABCD-1234', url: 'https://github.com/login/device' })
const me = JSON.stringify({ installed: true, signed_in: true, login: 'jsmith', name: 'John Smith', why: null })
const out = JSON.stringify({ installed: true, signed_in: false, login: null, name: null, why: 'Signing in did not finish.' })
if (group !== 'github') { console.error('not github: ' + process.argv.slice(2).join(' ')); process.exit(2) }
if (what === 'login') {
  if (rest.join(' ') !== '--json') { console.error('arguments: ' + rest.join(' ')); process.exit(2) }
  if (mode === 'login-fails') { console.error('GitHub’s program (gh) is not installed. Install it, or choose it in Setup.'); process.exit(1) }
  if (mode === 'login-declined') { console.log(code); console.log(out); process.exit(1) }
  console.log(code)
  if (mode === 'login-waits') {
    process.on('SIGTERM', () => { console.log(out); process.exit(1) })
    setInterval(() => {}, 1000)
  } else {
    setTimeout(() => { console.log(me); process.exit(0) }, 50)
  }
} else if (what === 'status') {
  console.log(me)
} else if (what === 'clone') {
  const [slug, dest, flag] = rest
  if (flag !== '--json') { console.error('arguments: ' + rest.join(' ')); process.exit(2) }
  if (mode === 'clone-fails') {
    console.error('Cloning into ' + dest + '...\\r')
    console.error('Could not find ' + slug + ' on GitHub. Check the name, or ask for access.')
    process.exit(1)
  }
  console.error('Cloning into ' + dest + '...')
  console.error('Receiving objects:  50% (1/2)\\rReceiving objects: 100% (2/2), done.\\n')
  console.log(JSON.stringify({ path: dest }))
}
`)
  return [process.execPath, script]
}

describe('signing in', () => {
  const env = (FAKE: string) => ({ ...process.env, FAKE })

  it('gives the code as soon as it is printed and then the account', async () => {
    const codes: unknown[] = []
    const result = await login(fakeBackend(), env('login-ok'), code => codes.push(code)).done
    expect(codes).toEqual([{ code: 'ABCD-1234', url: 'https://github.com/login/device' }])
    expect(result).toEqual({ installed: true, signed_in: true, login: 'jsmith', name: 'John Smith', id: null, email: null, why: null })
    expect(loginUnderWay()).toBe(false)
  })

  it('gives the account that says it is not signed in when the person did not finish', async () => {
    const result = await login(fakeBackend(), env('login-declined'), () => {}).done
    expect(result).toMatchObject({ signed_in: false, login: null, why: 'Signing in did not finish.' })
  })

  it('says what the backend said when it printed no account at all', async () => {
    await expect(login(fakeBackend(), env('login-fails'), () => {}).done).rejects.toThrow('GitHub’s program (gh) is not installed. Install it, or choose it in Setup.')
    expect(loginUnderWay()).toBe(false)
  })

  it('says that the backend is missing', async () => {
    await expect(login(['/nowhere/scriptorium'], process.env, () => {}).done).rejects.toThrow('Cannot find "/nowhere/scriptorium". Choose a backend in Setup.')
    expect(loginUnderWay()).toBe(false)
  })

  it('ends sign-in on Cancel and reports the result of stopping the backend', async () => {
    const codes: unknown[] = []
    const started = login(fakeBackend(), env('login-waits'), code => codes.push(code))
    await vi.waitFor(() => expect(codes).toHaveLength(1))
    expect(loginUnderWay()).toBe(true)
    started.cancel()
    // Windows taskkill /F ends the whole tree without a final line. On POSIX
    // the backend handles SIGTERM and the app keeps its final account message.
    const why = process.platform === 'win32' ? 'Signing in was cancelled.' : 'Signing in did not finish.'
    expect(await started.done).toMatchObject({ signed_in: false, why })
    expect(loginUnderWay()).toBe(false)
  })

  it('is cancelled by cancelLogin when it is the one under way', async () => {
    const codes: unknown[] = []
    const started = login(fakeBackend(), env('login-waits'), code => codes.push(code))
    await vi.waitFor(() => expect(codes).toHaveLength(1))
    cancelLogin()
    expect((await started.done).signed_in).toBe(false)
  })

  it('is one at a time: a second one is refused, and the first goes on', async () => {
    const codes: unknown[] = []
    const first = login(fakeBackend(), env('login-waits'), code => codes.push(code))
    await vi.waitFor(() => expect(codes).toHaveLength(1))
    await expect(login(fakeBackend(), env('login-ok'), () => {}).done).rejects.toThrow('A sign-in to GitHub is already under way.')
    expect(loginUnderWay()).toBe(true)
    first.cancel()
    await first.done
    // and when it is over, another may start
    expect((await login(fakeBackend(), env('login-ok'), () => {}).done).signed_in).toBe(true)
  })

  it('is stopped before it starts when Cancel comes first', async () => {
    const started = login(fakeBackend(), env('login-waits'), () => {})
    started.cancel()
    expect((await started.done).signed_in).toBe(false)
  })
})

describe('copying a repository', () => {
  const env = (FAKE: string) => ({ ...process.env, FAKE })

  it('hands on the lines git writes, whole, and gives the folder', async () => {
    const lines: string[] = []
    const folder = await clone(fakeBackend(), env('clone-ok'), 'jsmith/paper', dir, line => lines.push(line))
    expect(folder).toBe(path.join(dir, 'paper'))
    expect(lines).toEqual([
      `Cloning into ${path.join(dir, 'paper')}...`,
      'Receiving objects:  50% (1/2)',
      'Receiving objects: 100% (2/2), done.',
    ])
  })

  it('fails with the sentence the backend ended on', async () => {
    const lines: string[] = []
    await expect(clone(fakeBackend(), env('clone-fails'), 'jsmith/nothing', dir, line => lines.push(line)))
      .rejects.toThrow('Could not find jsmith/nothing on GitHub. Check the name, or ask for access.')
    expect(lines.at(-1)).toBe('Could not find jsmith/nothing on GitHub. Check the name, or ask for access.')
  })

  it('refuses a folder that exists and has things in it, without running anything', async () => {
    mkdirSync(path.join(dir, 'paper'))
    writeFileSync(path.join(dir, 'paper', 'manuscript.qmd'), '# T\n')
    await expect(clone(['/nowhere/scriptorium'], process.env, 'jsmith/paper', dir, () => {}))
      .rejects.toThrow('paper already exists there and has things in it.')
  })

  it('refuses what is not a repository name', async () => {
    await expect(clone(fakeBackend(), env('clone-ok'), '--upload-pack=x/paper', dir, () => {})).rejects.toThrow('such as owner/paper')
  })
})

describe('the setting for posting status changes', () => {
  it('starts as nobody’s paper', () => {
    expect(DEFAULT_SETTINGS.githubPost).toEqual({})
    const file = path.join(dir, 'settings.json')
    expect(new SettingsStore(file).get().githubPost).toEqual({})
  })

  it('is changed paper by paper and kept', () => {
    const file = path.join(dir, 'settings.json')
    const store = new SettingsStore(file)
    store.update({ githubPost: { '/papers/a': true } })
    store.update({ githubPost: { '/papers/b': false } })
    store.update({ githubPost: { '/papers/a': false } })
    expect(store.get().githubPost).toEqual({ '/papers/a': false, '/papers/b': false })
    store.update({ recent: ['/papers/a'] })
    expect(new SettingsStore(file).get().githubPost).toEqual({ '/papers/a': false, '/papers/b': false })
  })

  it('ignores what is not a yes or no for a paper in a saved file', () => {
    const file = path.join(dir, 'settings.json')
    writeFileSync(file, JSON.stringify({ githubPost: { '/papers/a': true, '/papers/b': 'yes', '/papers/c': null } }))
    expect(new SettingsStore(file).get().githubPost).toEqual({ '/papers/a': true })
    writeFileSync(file, JSON.stringify({ githubPost: ['/papers/a'] }))
    expect(new SettingsStore(file).get().githubPost).toEqual({})
  })
})

describe('the menu items for GitHub and coauthors', () => {
  const options = { newWindow: () => {}, dev: false }
  const items = (menu: MenuItemConstructorOptions[], name: string): MenuItemConstructorOptions[] =>
    menu.find((item) => item.label === name)?.submenu as MenuItemConstructorOptions[]
  const clicks = (item: MenuItemConstructorOptions | undefined): string | undefined => {
    const sent: unknown[] = []
    const win = { webContents: { send: (_channel: string, action: unknown) => sent.push(action) } }
    ;(BrowserWindow as unknown as { getFocusedWindow: () => unknown }).getFocusedWindow = () => win
    ;(item?.click as (() => void) | undefined)?.()
    return sent[0] as string | undefined
  }

  it.each(['darwin', 'win32'] as const)('are where the contract puts them on %s, with their command ids', (platform) => {
    const menu = buildMenuTemplate(options, platform)
    const find = (name: string, label: string) => items(menu, name).find(item => item.label === label)
    expect(clicks(find('File', 'Open from GitHub…'))).toBe('open-from-github')
    expect(clicks(find('Review', 'Comment on Selection'))).toBe('comment-selection')
    expect(clicks(find('Review', 'Submit Comments as Issues…'))).toBe('submit-comments')
    expect(clicks(find('Review', 'Refresh from GitHub'))).toBe('sync-issues')
    expect(clicks(find('History', 'Get the Latest…'))).toBe('get-latest')
    expect(find('Review', 'Comment on Selection')?.accelerator).toBe('CmdOrCtrl+Alt+M')
  })

  it('share no accelerator with another item', () => {
    const accelerators = buildMenuTemplate(options, 'darwin').flatMap(menu => (menu.submenu as MenuItemConstructorOptions[] | undefined) ?? [])
      .map(item => item.accelerator).filter(Boolean)
    expect(new Set(accelerators).size).toBe(accelerators.length)
  })
})


describe('what a sign-out prints', () => {
  it('is the account afterwards, on its last account line', () => {
    const out = '{"installed": true, "signed_in": false, "login": null, "name": null, "why": "You are not signed in to GitHub."}\n'
    expect(logoutResult(out)).toEqual({ installed: true, signed_in: false, login: null, name: null, id: null, email: null, why: 'You are not signed in to GitHub.' })
  })

  it('shows another stored account when gh made it the active one', () => {
    const out = 'noise\n{"installed": true, "signed_in": true, "login": "jdoe", "name": "Jane Doe", "why": null}\n'
    expect(logoutResult(out)).toMatchObject({ signed_in: true, login: 'jdoe', name: 'Jane Doe' })
  })

  it('is null when no line is an account', () => {
    expect(logoutResult('')).toBeNull()
    expect(logoutResult('Signed out of GitHub.\n')).toBeNull()
    expect(logoutResult('{"code": "ABCD-1234", "url": "https://github.com/login/device"}')).toBeNull()
  })
})
