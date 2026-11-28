export function backendVersionMismatch(appVersion: string, backendVersion: string | undefined): boolean {
  return Boolean(appVersion && backendVersion && appVersion !== backendVersion)
}
