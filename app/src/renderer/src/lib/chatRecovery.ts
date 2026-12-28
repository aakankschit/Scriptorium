import type { ChatItem, ChatState } from '@shared/chatWorkspace'
import { applyEvent } from './transcript'

/** Provider processes start numbering tools and asks from scratch. Namespace
 * archived IDs, including the tool reference on its decision card. */
export function recoverChat(saved: ChatState, input: string) {
  const tools = new Map<string, string>()
  const queued: string[] = []
  let interrupted = saved.phase === 'running'
  for (const [index, item] of saved.items.entries()) {
    if (item.kind === 'tool') tools.set(item.id, 'previous-tool-' + index)
  }
  const items: ChatItem[] = []
  for (const [index, item] of saved.items.entries()) {
    switch (item.kind) {
      case 'user':
        if (item.waiting) queued.push(item.text)
        else items.push(item)
        break
      case 'tool':
        if (item.state === 'running') interrupted = true
        items.push({ ...item, id: tools.get(item.id)!, state: item.state === 'running' ? 'failed' : item.state })
        break
      case 'ask':
        if (item.state === 'waiting') interrupted = true
        items.push({
          ...item, id: 'previous-ask-' + index, state: item.state === 'waiting' ? 'withdrawn' : item.state,
          ask: { ...item.ask, toolId: tools.get(item.ask.toolId) ?? 'previous-call-' + index },
        })
        break
      case 'assistant':
        if (item.streaming) interrupted = true
        items.push({ ...item, streaming: false })
        break
      default: items.push(item)
    }
  }
  let chat: ChatState = { ...saved, items, phase: 'off' }
  if (interrupted || queued.length) {
    chat = applyEvent(chat, {
      type: 'note',
      text: 'The previous turn was interrupted. No pending action was approved.' +
        (queued.length ? ' Queued messages are in the message box for you to review.' : ''),
    })
  }
  return { chat, input: [...queued, input].filter(Boolean).join('\n\n') }
}
