/** An error from the main process in its own words: without the wrapping Electron puts round it
 * ("Error invoking remote method 'x': ") and without the name of its class. */
export function unwrapped(text: string): string {
  return text.replace(/^Error invoking remote method '[^']+': (Error: |RpcFailure: )?/, '')
}
