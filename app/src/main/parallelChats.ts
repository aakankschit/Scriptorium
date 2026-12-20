import { CHAT_LIMIT, type ChatAnswer, type ChatEvent, type DraftChatConfig, type DraftFile, type PaperInfo } from '@shared/types'
import type { ChatSession, ChatSetup } from './assistant'
import { ChatDraft } from './chatDraft'
import type { ChatArchive } from './chatArchive'
import type { ChatState } from '@shared/chatWorkspace'

export interface DraftContext {
  config: DraftChatConfig
  cwd: string
  previous?: ChatState
  emit: ChatSetup['emit']
}

interface Thread {
  config: DraftChatConfig
  draft?: ChatDraft
  opening?: Promise<ChatDraft>
  previous?: ChatState
  session?: ChatSession
  turn?: symbol
  owner?: symbol
  starting: boolean
  running: boolean
  applying: boolean
  publish: ChatSetup['emit']
}

/** One instance per paper window. The original chat works on the paper, and each
 * additional conversation owns a persistent provider session and a private tree. */
export class ParallelChats {
  private readonly threads = new Map<string, Thread>()

  constructor(private readonly archive?: ChatArchive) {
    for (const saved of archive?.workspace?.drafts ?? []) {
      if (saved.started) this.threads.set(saved.config.id, {
        config: { ...saved.config }, previous: saved.chat, running: false, applying: false, starting: false, publish: () => {},
      })
    }
  }

  private async open(row: Thread, paths: string[]): Promise<ChatDraft> {
    if (row.draft) return row.draft
    const { id, repo } = row.config
    // A stopped startup can overlap a retry. Share the same copy operation.
    row.opening ??= this.archive
      ? ChatDraft.open(repo, paths, this.archive.draftPath(id), !!row.previous)
      : ChatDraft.create(repo, paths)
    try {
      const draft = await row.opening
      if (this.threads.get(id) === row) row.draft = draft
      return draft
    } finally {
      row.opening = undefined
    }
  }

  get size(): number { return this.threads.size }

  async send(info: Pick<PaperInfo, 'repo' | 'documents' | 'others'>, config: DraftChatConfig, text: string, create: (context: DraftContext) => Promise<ChatSession>, publish: ChatSetup['emit']): Promise<void> {
    const { id } = config
    if (!id || !text.trim() || info.repo !== config.repo) throw new Error('Open the original paper to continue this chat.')
    let row = this.threads.get(id)
    if (!row) {
      if (this.size >= CHAT_LIMIT - 1) throw new Error('Close a chat before starting another.')
      row = { config: { ...config }, running: false, applying: false, starting: false, publish }
      this.threads.set(id, row)
    }
    if (row.running || row.applying) throw new Error('Wait for the current task to finish.')
    if (config.provider !== row.config.provider || config.agent !== row.config.agent || config.repo !== row.config.repo) {
      throw new Error('Start a new chat to change assistant or agent.')
    }
    const thread = row
    thread.publish = publish
    const live = () => this.threads.get(id) === thread
    const token = Symbol()
    thread.turn = token
    thread.starting = true
    thread.running = true
    thread.config.mode = config.mode
    try {
      if (!thread.draft) {
        const paths = [...info.documents.flatMap((doc) => doc.files.map((f) => f.path)), ...info.others]
        await this.open(thread, paths)
        if (!live() || thread.turn !== token) return
      }
      if (!thread.session) {
        const owner = Symbol()
        thread.owner = owner
        const session = await create({
          config: thread.config, cwd: thread.draft!.cwd, previous: thread.previous,
          emit: (event: ChatEvent) => {
            if (!live() || thread.owner !== owner) return
            if (event.type === 'result' || (event.type === 'phase' && event.phase === 'off')) thread.running = false
            if (event.type === 'phase' && event.phase === 'off') {
              thread.session = undefined
              thread.owner = undefined
              const latest = this.archive?.workspace?.drafts.find((d) => d.config.id === id)
              if (latest?.chat.sessionId) thread.previous = latest.chat
            }
            thread.publish(event)
          },
        })
        if (!live() || thread.turn !== token || thread.owner !== owner) return session.close()
        thread.session = session
      }
      thread.starting = false
      await thread.session.send(text)
    } catch (error) {
      if (!live() || thread.turn !== token) return
      if (!thread.session) thread.owner = undefined
      thread.running = false
      thread.starting = false
      throw error
    }
  }

  async stop(id: string): Promise<void> {
    const row = this.threads.get(id)
    if (!row?.running) return
    if (row.starting) {
      row.starting = false
      row.turn = undefined
      row.owner = undefined
      row.running = false
      row.publish({ type: 'result', ok: false, stopped: true, costUsd: 0, seconds: 0 })
    } else await row.session?.interrupt()
  }

  answer(id: string, askId: string, answer: ChatAnswer): void {
    this.threads.get(id)?.session?.answer(askId, answer)
  }

  async changes(id: string): Promise<DraftFile[]> {
    const row = this.threads.get(id)
    if (!row || row.running || (!row.draft && !row.previous)) return []
    return (await this.open(row, [])).changes()
  }

  async apply(id: string, change: DraftFile, commit: (provider: string, write: () => void) => Promise<void>): Promise<void> {
    const row = this.threads.get(id)
    if (!row?.draft || row.running || row.applying) throw new Error('Wait for this chat to finish.')
    const draft = row.draft
    row.applying = true
    try {
      await commit(row.config.provider, () => {
        if (this.threads.get(id) !== row) throw new Error('This draft was closed.')
        draft.apply(change)
      })
    } finally {
      row.applying = false
    }
  }

  disconnectClaude(): void {
    for (const [id, row] of this.threads) {
      if (row.config.provider !== 'claude') continue
      if (row.starting) void this.stop(id)
      row.session?.close()
    }
  }

  async close(id: string, discard = true): Promise<void> {
    const row = this.threads.get(id)
    if (!row) return
    this.threads.delete(id)
    try {
      row.session?.close()
    } finally {
      const draft = row.draft ?? await row.opening?.catch(() => undefined)
      await draft?.dispose()
      if (discard && this.archive) await ChatDraft.discard(this.archive.draftPath(id))
    }
  }

  async clear(): Promise<void> {
    await Promise.all([...this.threads.keys()].map((id) => this.close(id, false)))
  }
}
