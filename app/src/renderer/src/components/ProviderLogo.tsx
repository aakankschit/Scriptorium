import type { AssistantId } from '@shared/types'

// Bundled with the renderer so the provider picker also works offline.
const logos: Record<AssistantId, string> = {
  claude: 'claude-color.svg',
  chatgpt: 'openai.svg',
  gemini: 'gemini-color.svg',
  local: 'ollama.svg',
}

/** Adjacent text already names the assistant. */
export function ProviderLogo({ id, size = 20 }: { id: AssistantId; size?: number }) {
  return <img className="provider-logo" data-provider={id} src={`./providers/${logos[id]}`}
    width={size} height={size} alt="" draggable={false} />
}
