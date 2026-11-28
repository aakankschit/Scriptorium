/** The models on this Mac: what Ollama has, asked over its local address. */

import type { ChatModel } from '@shared/types'
import type { Found } from './assistant'

export const OLLAMA_MISSING = process.platform === 'win32'
  ? 'Ollama is not running on this PC. Open Ollama from the Start menu (or install it from ollama.com), then choose Check again.'
  : 'Ollama is not running on this Mac. Open the Ollama app (or install it from ollama.com), then choose Check again.'
export const OLLAMA_EMPTY = process.platform === 'win32'
  ? 'Ollama has no models yet. In PowerShell or Windows Terminal, run "ollama pull qwen3.5" (or another model that can use tools), then choose Check again.'
  : 'Ollama has no models yet. In Terminal, run "ollama pull qwen3.5" (or another model that can use tools), then choose Check again.'

interface Tag {
  name: string
  size?: number
  details?: { parameter_size?: string }
}

async function ask<T>(url: string, init: RequestInit | undefined, ms: number): Promise<T> {
  const answer = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
  if (!answer.ok) throw new Error(`${answer.status}`)
  return (await answer.json()) as T
}

/** "3.2B" as 3.2; "560M" as 0.56; null when it is not said. */
function billions(size: string | undefined): number | null {
  const m = /^([\d.]+)\s*([BM])$/i.exec(size ?? '')
  return m ? Number(m[1]) * (m[2].toUpperCase() === 'M' ? 0.001 : 1) : null
}

/** A model in a line: how big it is, and whether it can use tools at all (without them it cannot read or change the paper). */
export function describeLocal(tag: Tag, capabilities: string[] | null): string {
  const parts: string[] = []
  if (tag.details?.parameter_size) parts.push(`${tag.details.parameter_size} parameters`)
  if (tag.size) parts.push(`${(tag.size / 1e9).toFixed(1)} GB`)
  if (capabilities && !capabilities.includes('tools')) parts.push('cannot use tools, so it can only talk')
  // an agent's instructions and tools are a lot to hold: small models lose the thread and never answer
  else if (billions(tag.details?.parameter_size) !== null && billions(tag.details?.parameter_size)! < 7) parts.push('probably too small to work on a paper')
  return parts.join(' · ')
}

export async function lookAtOllama(url: string): Promise<Found> {
  let tags: Tag[]
  try {
    tags = (await ask<{ models?: Tag[] }>(`${url}/api/tags`, undefined, 2000)).models ?? []
  } catch {
    return { state: 'missing', account: null, help: OLLAMA_MISSING, models: [] }
  }
  if (!tags.length) return { state: 'missing', account: null, help: OLLAMA_EMPTY, models: [] }
  const models = await Promise.all(
    tags.map(async (tag): Promise<ChatModel> => {
      const shown = await ask<{ capabilities?: string[] }>(`${url}/api/show`, { method: 'POST', body: JSON.stringify({ model: tag.name }) }, 2000).catch(() => null)
      return { value: tag.name, name: tag.name.replace(/:latest$/, ''), description: describeLocal(tag, shown?.capabilities ?? null), resolved: null, efforts: [], defaultEffort: null }
    }),
  )
  return { state: 'ready', account: `this ${process.platform === 'win32' ? 'PC' : 'Mac'} alone: nothing is sent anywhere`, help: null, models }
}
