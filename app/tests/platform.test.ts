import { describe, expect, it } from 'vitest'
import { exportFolderProblem, missingWords, proposedFolder } from '../src/renderer/src/lib/formats'
import { extensionKind } from '../src/renderer/src/lib/journals'
import { folderBaseName, homePath } from '../src/renderer/src/lib/newPaper'
import { absoluteFileUrl } from '../src/renderer/src/lib/paths'
import { fileManagerLabel, isMac, isWindows, shortcut, terminalName, thisMachine, thisMachinePossessive } from '../src/renderer/src/lib/platform'
import { kindWords, shortPath } from '../src/renderer/src/lib/pyenv'

describe('platform formatting', () => {
  it.each([
    ['sidebar', '⌃⌘S', 'Ctrl+B'],
    ['comments', '⌥⌘C', 'Ctrl+Alt+C'],
    ['preview', '⌥⌘P', 'Ctrl+Alt+P'],
    ['log', '⌥⌘L', 'Ctrl+Alt+L'],
    ['assistant', '⌥⌘K', 'Ctrl+Alt+K'],
    ['reply', '⌥⌘G', 'Ctrl+Alt+G'],
    ['quickOpen', '⌘P', 'Ctrl+P'],
    ['renderHtml', '⌘R', 'Ctrl+R'],
    ['renderPdf', '⇧⌘R', 'Ctrl+Shift+R'],
    ['saveVersion', '⇧⌘S', 'Ctrl+Shift+S'],
    ['runCell', '⇧⌘↩', 'Ctrl+Shift+Enter'],
    ['undo', '⌘Z', 'Ctrl+Z'],
  ] as const)('formats the %s accelerator', (key, mac, nonMac) => {
    expect(shortcut(key)).toBe(mac)
    expect(shortcut(key, 'darwin')).toBe(mac)
    expect(shortcut(key, 'win32')).toBe(nonMac)
    expect(shortcut(key, 'linux')).toBe(nonMac)
  })

  it.each([
    ['darwin', true, false, 'Finder', 'Terminal', 'this Mac', 'this Mac’s'],
    ['win32', false, true, 'Explorer', 'PowerShell', 'this PC', 'this PC’s'],
    ['linux', false, false, 'Files', 'your terminal', 'this computer', 'this computer’s'],
  ] as const)('describes the desktop on %s', (platform, mac, windows, fileManager, terminal, machine, possessive) => {
    expect(isMac(platform)).toBe(mac)
    expect(isWindows(platform)).toBe(windows)
    expect(fileManagerLabel(platform)).toBe(fileManager)
    expect(terminalName(platform)).toBe(terminal)
    expect(thisMachine(platform)).toBe(machine)
    expect(thisMachinePossessive(platform)).toBe(possessive)
  })

  it('uses the platform when describing local tools', () => {
    expect(missingWords({ available: false, missing: ['achemso.cls'] }, 'win32')).toBe('This PC’s LaTeX lacks achemso.cls.')
    const python = { kind: 'system', name: 'System', project: false, in_paper: false } as const
    expect(kindWords(python, 'win32')).toBe('a Python installed on this PC outside a virtual or conda environment')
    expect(kindWords({ ...python, name: 'macOS' })).toBe('the Python that comes with macOS, which is not an environment')
  })
})

describe('Windows paths in the renderer', () => {
  it('encodes drive and UNC preview URLs while preserving POSIX URLs', () => {
    expect(absoluteFileUrl(String.raw`C:\My Papers\Paper #1%.html`, 'win32')).toBe('file:///C:/My%20Papers/Paper%20%231%25.html')
    expect(absoluteFileUrl(String.raw`\\server\shared\Paper #1.pdf`, 'win32')).toBe('file://server/shared/Paper%20%231.pdf')
    expect(absoluteFileUrl('/Users/Ada/Paper #1.pdf')).toBe('file:///Users/Ada/Paper%20%231.pdf')
  })

  it('shortens Windows paths in paper and environment dialogs', () => {
    expect(homePath(String.raw`C:\Users\Ada Lovelace\papers`, 'win32')).toBe(String.raw`~\papers`)
    expect(homePath('D:/USERS/Ada/papers', 'win32')).toBe('~/papers')
    expect(homePath(String.raw`C:\UsersArchive\Ada`, 'win32')).toBe(String.raw`C:\UsersArchive\Ada`)
    expect(folderBaseName('C:\\Users\\Ada\\Paper\\', 'win32')).toBe('Paper')
    expect(shortPath(String.raw`C:\Users\Ada\Paper\.venv\Scripts\python.exe`, 'c:/users/ada/paper', 'win32')).toBe(String.raw`.venv\Scripts\python.exe`)
  })

  it('accepts absolute export paths outside the paper and names a sibling folder', () => {
    const repo = String.raw`C:\Users\Ada\Paper`
    const sibling = String.raw`C:\Users\Ada\Paper-acs-submission`
    expect(proposedFolder(repo, 'acs', 'win32')).toBe(sibling)
    expect(exportFolderProblem(sibling, repo, 'win32')).toBeNull()
    expect(exportFolderProblem(String.raw`\\server\share\bundle`, repo, 'win32')).toBeNull()
    expect(exportFolderProblem('c:/users/ada/paper/submission', repo, 'win32')).toContain('inside the paper’s own folder')
    expect(exportFolderProblem('C:submission', repo, 'win32')).toBe('Give the whole path of the folder.')
  })

  it('distinguishes Windows Quarto extension folders from GitHub names', () => {
    expect(extensionKind(String.raw`C:\Users\Ada\formats\elsevier`, 'win32')).toBe('folder')
    expect(extensionKind(String.raw`\\server\share\elsevier`, 'win32')).toBe('folder')
    expect(extensionKind('quarto-journals/elsevier', 'win32')).toBe('github')
  })
})
