import { isWindows } from './platform'

export function withForwardSlashes(path: string): string {
  return path.replaceAll('\\', '/')
}

/** Windows absolute paths have a drive root or a server and share. */
export function isWindowsAbsolutePath(path: string): boolean {
  return /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+)/i.test(withForwardSlashes(path))
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

/** A local file for the preview, with the drive's colon and the UNC hostname left in place. */
export function absoluteFileUrl(path: string, platform: NodeJS.Platform = 'darwin'): string {
  if (!isWindows(platform)) return `file://${encodePath(path)}`
  const normalized = withForwardSlashes(path)
  if (normalized.startsWith('//')) return `file:${encodePath(normalized)}`
  if (/^[a-z]:\//i.test(normalized)) return `file:///${normalized.slice(0, 2)}${encodePath(normalized.slice(2))}`
  return `file://${encodePath(normalized)}`
}
