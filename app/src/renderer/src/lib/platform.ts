const SHORTCUTS = {
  sidebar: ['⌃⌘S', 'Ctrl+B'],
  comments: ['⌥⌘C', 'Ctrl+Alt+C'],
  preview: ['⌥⌘P', 'Ctrl+Alt+P'],
  log: ['⌥⌘L', 'Ctrl+Alt+L'],
  assistant: ['⌥⌘K', 'Ctrl+Alt+K'],
  reply: ['⌥⌘G', 'Ctrl+Alt+G'],
  quickOpen: ['⌘P', 'Ctrl+P'],
  renderHtml: ['⌘R', 'Ctrl+R'],
  renderPdf: ['⇧⌘R', 'Ctrl+Shift+R'],
  saveVersion: ['⇧⌘S', 'Ctrl+Shift+S'],
  runCell: ['⇧⌘↩', 'Ctrl+Shift+Enter'],
  undo: ['⌘Z', 'Ctrl+Z'],
} as const

export type ShortcutKey = keyof typeof SHORTCUTS

export function isMac(platform: NodeJS.Platform = 'darwin'): boolean {
  return platform === 'darwin'
}

export function isWindows(platform: NodeJS.Platform = 'darwin'): boolean {
  return platform === 'win32'
}

export function shortcut(key: ShortcutKey, platform: NodeJS.Platform = 'darwin'): string {
  return SHORTCUTS[key][isMac(platform) ? 0 : 1]
}

export function fileManagerLabel(platform: NodeJS.Platform = 'darwin'): string {
  return isMac(platform) ? 'Finder' : isWindows(platform) ? 'Explorer' : 'Files'
}

export function terminalName(platform: NodeJS.Platform = 'darwin'): string {
  return isMac(platform) ? 'Terminal' : isWindows(platform) ? 'PowerShell' : 'your terminal'
}

export function thisMachine(platform: NodeJS.Platform = 'darwin'): string {
  return isMac(platform) ? 'this Mac' : isWindows(platform) ? 'this PC' : 'this computer'
}

export function thisMachinePossessive(platform: NodeJS.Platform = 'darwin'): string {
  return `${thisMachine(platform)}’s`
}
