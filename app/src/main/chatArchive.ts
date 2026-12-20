import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ASSISTANT_IDS, CHAT_LIMIT, type ChatPast } from '@shared/types'
import type { ChatState, ChatWorkspace, PaperChoice } from '@shared/chatWorkspace'

function validChat(c: ChatState): boolean {
  return !!c && Number.isSafeInteger(c.seq) && c.seq >= 0 &&
    (c.sessionId === null || typeof c.sessionId === 'string') && Array.isArray(c.items) &&
    c.items.every((i) => i && typeof i.id === 'string' && (
      i.kind === 'user' || i.kind === 'assistant' || i.kind === 'note' ? typeof i.text === 'string'
      : i.kind === 'turn' ? Array.isArray(i.turn?.files)
      : i.kind === 'ask' ? (i.ask?.kind === 'tool' ? Array.isArray(i.ask.edits) : Array.isArray(i.ask?.questions))
      : i.kind === 'tool' && typeof i.name === 'string' && !!i.input))
}

function validChoice(c: PaperChoice): boolean {
  return !!c && ASSISTANT_IDS.includes(c.provider) && typeof c.agent === 'string' &&
    [c.model, c.effort].every((v) => v === null || typeof v === 'string') &&
    (c.mode === null || ['auto', 'edits', 'ask'].includes(c.mode))
}

function validId(id: string): boolean {
  return typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
}

function check(data: ChatWorkspace, repo: string): void {
  if (data?.version !== 1 || data.repo !== repo || !validChoice(data.paper) || !validChat(data.chat) ||
      typeof data.input !== 'string' || typeof data.context !== 'boolean' || !Array.isArray(data.drafts) || data.drafts.length >= CHAT_LIMIT ||
      !data.drafts.every((d) => d && validChoice(d.config) && d.config.repo === repo && validId(d.config.id) &&
        Number.isInteger(d.number) && d.number >= 2 && d.number <= CHAT_LIMIT && typeof d.input === 'string' &&
        typeof d.started === 'boolean' && typeof d.context === 'boolean' && typeof d.unread === 'boolean' && validChat(d.chat)) ||
      new Set(data.drafts.map((d) => d.config.id)).size !== data.drafts.length ||
      new Set(data.drafts.map((d) => d.number)).size !== data.drafts.length ||
      !['paper', 'all', ...data.drafts.map((d) => d.config.id)].includes(data.view)) {
    throw new Error('The saved chat workspace is invalid or belongs to another paper.')
  }
}

/** One profile and canonical paper path own a workspace. No paper or provider
 * supplied strings are used as filenames. Each private copy has a stable cwd. */
export class ChatArchive {
  readonly dir: string
  readonly file: string
  workspace: ChatWorkspace | null = null

  constructor(profile: string, readonly repo: string) {
    const name = createHash('sha256').update(repo).digest('hex')
    this.dir = path.join(profile, 'chat-workspaces', name)
    this.file = path.join(this.dir, 'conversations.json')
    for (const dir of [path.dirname(this.dir), this.dir]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (!lstatSync(dir).isDirectory()) throw new Error('Invalid chat storage directory.')
    }
  }

  draftPath(id: string): string {
    if (!validId(id)) throw new Error('Invalid chat identifier.')
    return path.join(this.dir, id)
  }

  load(): ChatWorkspace | null {
    const stat = lstatSync(this.file, { throwIfNoEntry: false })
    if (!stat) return null
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Invalid chat workspace file.')
    const data: ChatWorkspace = JSON.parse(readFileSync(this.file, 'utf8'))
    check(data, this.repo)
    this.workspace = data
    return data
  }

  save(data: ChatWorkspace): void {
    check(data, this.repo)
    const tmp = path.join(this.dir, randomUUID() + '.tmp')
    try {
      writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
      renameSync(tmp, this.file)
      this.workspace = data
    } finally {
      rmSync(tmp, { force: true })
    }
  }
}

/** ACP implementations without session/load can carry a bounded conversation
 * into a fresh session. Never include pending messages, tool output or grants. */
export function recentConversation(chat?: ChatState): ChatPast[] {
  const history: ChatPast[] = []
  let remaining = 32000
  if (!chat) return history
  for (let i = chat.items.length - 1; i >= 0 && remaining > 0 && history.length < 40; i--) {
    const item = chat.items[i]
    if ((item.kind === 'user' && !item.waiting) || (item.kind === 'assistant' && !item.streaming)) {
      const text = item.text.slice(-remaining)
      history.unshift({ role: item.kind, text })
      remaining -= text.length
    }
  }
  return history
}
