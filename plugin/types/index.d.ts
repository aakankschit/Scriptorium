// The review pane's state: what the ledger files say, as the pane draws it.

export type ReviewItem = {
  id: string
  round: string
  reviewer: string
  /** Where the round came from: pdf, docx or gdoc. */
  source: string
  /** The page in the version they read; null for Word and Google Docs, which have none. */
  page: number | null
  /** "p.12", or the document ("SI") for a comment with no page. */
  where: string
  type: string
  status: string
  kind: string | null
  comment: string
  quote: string
  file: string | null
  line: number | null
  state: string | null
  sourceNow: string
  response: string
  links: string
  hasConflict: boolean
  crop: string | null
  cropSize: number[] | null
  /** Where the comment sits in the round's diff PDF, e.g. "diff p.5 L12". */
  diffAt: string | null
  needsReview: boolean
  /** A Word or Google suggested edit: the sentence as sent, and as suggested. */
  suggestion: { old: string; new: string } | null
  rank: number
}

export type RoundSummary = { prefix: string; reviewer: string; open: number; total: number }

/** The paper the session is in: its folder, root document and reviews folder (from scriptorium.toml),
 * and whether the scriptorium CLI answered (null: not asked yet). */
export type Paper = { dir: string; root: string; reviewsDir: string; cli: boolean | null }

declare module 'claude-code' {
  interface PluginState {
    scriptorium: {
      items: Shaped<ReviewItem[]>
      rounds: Shaped<RoundSummary[]>
      selected: string | null
      showAll: boolean
      paper: Shaped<Paper | null>
    }
  }
}
