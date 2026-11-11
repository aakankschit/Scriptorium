/** The comments people make in a reply's Google Doc: which row each belongs under,
 * and how they are worded in the pane. */

import type { ReplyRow, ReplyThread } from '@shared/types'

/** A comment's words as the pane shows them. One made here about a row starts, in
 * Google, with the row's ID (Google has no place in the text for it); under its
 * row, that ID is already said. */
export function said(thread: Pick<ReplyThread, 'content' | 'about'>): string {
  const lead = thread.about ? thread.about + ':' : null
  return lead && thread.content.startsWith(lead) ? thread.content.slice(lead.length).trimStart() : thread.content
}

/** The words a comment was made on, when they say more than which row it is about. */
export function quotedWords(thread: Pick<ReplyThread, 'quoted' | 'about'>): string | null {
  const words = thread.quoted?.trim()
  return words && words !== thread.about ? words : null
}

export interface PlacedThreads {
  /** Each row's comments, by the ID of the comment the row answers. */
  byRow: Record<string, ReplyThread[]>
  /** Those about the reply as a whole, or about a row the table does not have. */
  loose: ReplyThread[]
}

/** Open comments before resolved ones; within each, in the order given (oldest first). */
function openFirst(threads: ReplyThread[]): ReplyThread[] {
  return [...threads.filter((t) => !t.resolved), ...threads.filter((t) => t.resolved)]
}

export function placeThreads(threads: ReplyThread[], rows: ReplyRow[]): PlacedThreads {
  const known = new Set(rows.map((r) => r.id))
  const byRow: Record<string, ReplyThread[]> = {}
  const loose: ReplyThread[] = []
  for (const thread of openFirst(threads)) {
    if (thread.about && known.has(thread.about)) (byRow[thread.about] ??= []).push(thread)
    else loose.push(thread)
  }
  return { byRow, loose }
}

export interface OpenThreads {
  count: number
  /** The rows that have an open comment, in the table's order. */
  rows: string[]
  /** How many open comments are about the reply as a whole. */
  loose: number
}

/** The comments that still wait for an answer or to be resolved. */
export function openThreads(threads: ReplyThread[], rows: ReplyRow[]): OpenThreads {
  const placed = placeThreads(
    threads.filter((t) => !t.resolved),
    rows,
  )
  return {
    count: threads.filter((t) => !t.resolved).length,
    rows: rows.map((r) => r.id).filter((id) => placed.byRow[id]?.length),
    loose: placed.loose.length,
  }
}

/** Who wrote something, as the pane names them. */
export function byWhom(note: { author: string; mine: boolean }): string {
  return note.mine ? 'You' : note.author || 'Someone'
}
