/** Which review comments show where. */

import type { CommentPlace, ReviewComment } from '@shared/types'
import { passesFilter, placeOf, type AppState } from '../store'

/** Is this path (from the paper's folder) a round's ledger? */
export function isLedgerFile(path: string, reviewsDir: string): boolean {
  if (!path.startsWith(reviewsDir + '/')) return false
  return path.endsWith('/comments.json') || /^issues\/\d+\.json$/.test(path.slice(reviewsDir.length + 1))
}

export interface PlacedComment {
  comment: ReviewComment
  place: CommentPlace
}

/** The comments that pass the filter and whose sentence is in `file`, top to bottom. */
export function commentsIn(state: Pick<AppState, 'comments' | 'places' | 'commentFilter'>, file: string | null): PlacedComment[] {
  if (!file) return []
  const out: PlacedComment[] = []
  for (const comment of state.comments) {
    if (!passesFilter(comment, state.commentFilter)) continue
    const place = placeOf(state, comment)
    if (place && place.file === file && place.state !== 'gone') out.push({ comment, place })
  }
  return out.sort((a, b) => a.place.line - b.place.line || a.comment.seq - b.comment.seq)
}

/**
 * The comments that pass the filter and are about text that is no longer anywhere:
 * those that were on `file`, and those whose file is itself gone (which would
 * otherwise have no file to be listed with).
 */
export function removedFrom(
  state: Pick<AppState, 'comments' | 'places' | 'commentFilter' | 'texts'>,
  file: string | null,
): ReviewComment[] {
  if (!file) return []
  return state.comments.filter((c) => {
    if (!passesFilter(c, state.commentFilter) || placeOf(state, c)?.state !== 'gone' || !c.anchor) return false
    return c.anchor.file === file || !(c.anchor.file in state.texts)
  })
}
