/** Types shared by the main process, the preload scripts and the renderer. */

/** One source file of a document, as `paper.open` lists it. */
export interface SourceFile {
  /** Path from the paper's folder, with forward slashes. */
  path: string
  /** 0 for the document itself, 1 for a file it includes, and so on. */
  depth: number
  /** The line of the include that pulls this file in. */
  include_line: number | null
}

/** A document that is rendered on its own: the manuscript, or the SI. */
export interface PaperDocument {
  path: string
  title: string
  files: SourceFile[]
}

/** The answer to the backend's `paper.open`. */
export interface PaperInfo {
  version: string
  repo: string
  name: string
  title: string
  work_dir: string
  documents: PaperDocument[]
  others: string[]
  /** Figure helpers can search additional folders for data, relative to the paper. */
  config?: { figures?: { data_dirs?: string[] } }
  /** The interpreter that runs the paper's code cells. */
  python: string | null
  /** That interpreter described from its files, nothing run: `env.current` adds what it lacks. */
  env: PythonEnv
  reviews_dir: string
  /** The scriptorium plugin for Claude Code, when the backend runs from a checkout that has it. */
  plugin_dir: string | null
  has_config: boolean
  empty?: boolean
}

// ---------------------------------------------------------------------------
// The paper's Python, its figure cells, and its checks
// ---------------------------------------------------------------------------

/** What an interpreter belongs to: a venv made by uv, any other venv, a conda environment, or nothing
 * (the system's own Python, Homebrew's). */
export type EnvKind = 'uv' | 'venv' | 'conda' | 'system'

/** A package the paper needs of its Python. */
export interface EnvNeed {
  /** What is imported. */
  module: string
  /** What is installed to get it. */
  package: string
  /** What asks for it: Quarto's engine, the figure helpers, a section file. */
  why: string
  /** Whether the interpreter has it; absent until it has been run to see. */
  have?: boolean
}

/** The way out of a problem with the environment: a command to run in the paper's folder, a sentence, or both. */
export interface EnvFix {
  /** As it is typed in Terminal. */
  command: string | null
  /** The same steps for the app to run, without a shell: each a program by its full path and its
   * arguments. Null when a program it needs was not found. */
  run: string[][] | null
  /** `run` written out: what is shown before it is run, and what is run. */
  run_command: string | null
  note: string | null
}

/** The paper's Python, as the backend's `paper.open` (from its files alone) and `env.current` (run and asked) describe it. */
export interface PythonEnv {
  python: string | null
  /** The `python` key of scriptorium.toml as written; null when the paper names none. */
  setting: string | null
  /** Named in the paper's settings, or found automatically. */
  source: 'setting' | 'auto'
  /** How the automatic choice was arrived at. */
  why: string
  kind: EnvKind | null
  name: string
  /** "Python 3.12 · .venv (uv)". */
  label: string
  prefix: string | null
  version: string | null
  exists: boolean
  /** The environment is a folder of the paper. */
  in_paper: boolean
  /** It is the .venv of a uv project (a pyproject.toml beside it). */
  project: boolean
  /** What using the environment adds to a process: its bin folder first on PATH, and the variables that name it. */
  activate: { path: string; vars: Record<string, string> } | null
  /** The paper has Python cells. Without any it needs nothing of its Python. */
  cells: boolean
  needs: { render: EnvNeed[]; figures: EnvNeed[] }
  /** The interpreter has been run and asked. */
  checked: boolean
  /** Nothing needed is missing; null until checked. */
  ok: boolean | null
  /** The packages it lacks: for Quarto to run the cells, and for the paper's own figure code. */
  missing: { render: string[]; figures: string[] }
  /** What is wrong, in a sentence. */
  problem: string | null
  /** The same in two or three words, for the status bar: "lacks 2 packages", "not made yet", "not found". */
  trouble: string | null
  fix: EnvFix | null
  notes: string[]
  /** Which of the programs a fix is written with are installed. */
  tools: { uv: boolean; conda: string | null }
}

/** An environment that can be chosen. */
export interface EnvRow {
  python: string
  kind: EnvKind
  name: string
  label: string
  version: string | null
  prefix: string | null
  exists: boolean
  in_paper: boolean
  /** What choosing it writes as the paper's `python` setting. */
  setting: string
  /** It is the one in use. */
  current: boolean
}

export interface EnvGroup {
  id: 'paper' | 'conda' | 'other'
  title: string
  envs: EnvRow[]
  /** Why conda itself could not be asked, when the list was put together from the disk. */
  note?: string | null
}

/** The answer to `env.list`. */
export interface EnvList {
  current: string | null
  setting: string | null
  source: 'setting' | 'auto'
  /** What a paper with no setting gets. */
  auto: { python: string | null; why: string; label: string }
  groups: EnvGroup[]
  tools: { uv: boolean; conda: string | null }
}

/** The answer to `fig.run`: what the cell drew and how long it took, or how it failed. */
export interface FigRun {
  label: string
  python: string | null
  /** The pictures, as paths from the paper's folder. */
  images: string[]
  seconds?: number
  /** It took longer than the paper's `max_cell_seconds`. */
  slow?: boolean
  limit_seconds?: number
  warnings?: string[]
  error?: string
  exit?: number
  /** The end of what a failed cell wrote: its traceback. */
  tail?: string
}

/** One finding of `scriptorium doctor`. */
export interface DoctorItem {
  level: 'ok' | 'fix' | 'note'
  text: string
  /** What it is about: the paper as a whole, its figure cells, or the repository. */
  group: 'paper' | 'figures' | 'repo'
}

export interface DoctorReport {
  items: DoctorItem[]
  /** The paper has Python cells; until it does, what is said about figure cells is for later. */
  cells: boolean
}

// ---------------------------------------------------------------------------
// A new paper
// ---------------------------------------------------------------------------

/** A kind of paper `scriptorium new` can make: the generic preprint, or one for a journal. */
export interface NewPaperTemplate {
  /** The `journal` answer that chooses it. */
  id: string
  name: string
  full_name?: string
  short_name?: string
  publisher?: string
  /** `personal` for a journal the author added (Journals…): the paper is made for its publisher,
   * then made the journal's. */
  origin?: string
}

/** What the New Paper window offers, as `scriptorium new --describe` says it, with the conda
 * environments on this Mac and the folder to offer first. */
export interface NewPaperOffer {
  templates: NewPaperTemplate[]
  defaults: Record<string, string | boolean | null>
  /** What the template says each field is for. */
  help: Record<string, string>
  /** git's own idea of who the author is. */
  identity: { author_name?: string; author_email?: string }
  /** The answers the folder's layout depends on: the tree is asked for again only when one changes. */
  layout_keys: string[]
  tools: { uv: boolean; git: boolean; git_lfs: boolean }
  conda: EnvRow[]
  parent: string
}

/** The New Paper window's fields. */
export interface NewPaperAnswers {
  /** The template: a `journal` id. */
  journal: string
  title: string
  /** The paper's parent folder, or the destination itself when in_place is set. */
  parent: string
  folder: string
  in_place?: boolean
  journal_name: string
  author_name: string
  author_email: string
  author_orcid: string
  affiliation: string
  /** The senior or corresponding author, when that is someone else. */
  pi_name: string
  pi_email: string
  include_si: boolean
  use_lfs: boolean
  /** A new uv environment in the paper's folder, a conda environment of this Mac, or decided later. */
  python: 'uv' | 'conda' | 'later'
  python_version: string
  /** The conda environment, as the paper's `python` setting names it (`conda:NAME`). */
  conda: string
  /** Build the uv environment now (it downloads packages), or leave `uv sync` for later. */
  build: boolean
}

/** What is in the new paper's folder once `scriptorium new` has stopped. */
export interface NewPaperMade {
  /** The folder is there with something in it. */
  folder: boolean
  /** The paper's files were written. */
  paper: boolean
  /** Its uv environment was built. */
  environment: boolean
  /** The first commit was made. */
  commit: boolean
}

export type ToolKey = 'backendOverride' | 'quartoPath' | 'texBin' | 'uvPath' | 'gitPath' | 'lfsPath' | 'ghPath'
export interface ToolRow { key: ToolKey; label: string; source: 'bundled' | 'own' | 'missing'; path: string; version?: string; override: boolean }
export interface SetupState { rows: ToolRow[]; progress: number | null; error: string | null }
export interface NewPaperResult {
  problems?: { step: string; message: string }[]
  ok: boolean
  code: number | null
  /** The author stopped it. */
  stopped: boolean
  path: string
  /** Why nothing was run, when nothing was. */
  error: string | null
  made: NewPaperMade
}

/** A round of a coauthor's comments, as `ledger.rounds` lists it. */
export interface ReviewRound {
  prefix: string
  reviewer: string
  round: number | null
  received: string | null
  source: string | null
  folder: string
  total: number
  counts: Record<string, number>
  /** Comments not yet closed: open, partly applied, or deferred. */
  open: number
}

export interface ReviewCoauthor {
  initials: string
  name: string
  email: string | null
}

export interface ReviewInspect {
  source: 'pdf' | 'docx'
  files: string[]
  pages: number | null
  annotations: number
  comments: number
  suggestions: number
  authors: string[]
  diff_pdf: boolean
  commit: string | null
  dirty: boolean
  commit_known: boolean
  sent: { id: string; to: string[] } | null
  coauthors: ReviewCoauthor[]
  suggested: {
    from_initials: string | null
    reviewer: string
    initials: string
    round: number
    prefix: string
    folder: string
    received: string
    exists: boolean
  }
}

export interface SentDocs {
  send: string
  initials: string
  name: string
  documents: string[]
}

export interface ReviewIntakeResult {
  prefix: string
  folder: string
  reviewer: string
  initials: string
  round: number
  source: ReviewInspect['source'] | 'gdoc'
  total: number
  anchored: number
  needs_review: number
  duplicates: number
  diff_pdf: boolean
  sent: string | null
  output: string
}

export type CommentState = 'same' | 'moved' | 'edited' | 'gone' | 'anchored'

/** Where a comment's sentence is in the sources. */
export interface CommentPlace {
  file: string
  line: number
  state: CommentState | null
}

export interface TextChange {
  old: string
  new: string
  file?: string
  line?: number
}

export interface CommentLinks {
  duplicate_of?: string | null
  repeat_of?: string | null
  related?: string[]
  conflicts?: string[]
}

/** One reviewer comment, as `ledger.comments` gives it. */
export interface ReviewComment {
  id: string
  seq: number
  round: string
  reviewer: string
  author: string | null
  created: string | null
  page: number | null
  type: string | null
  comment: string | null
  quote: string | null
  context: string | null
  replies: { author?: string; text?: string; comment?: string }[] | null
  /** The picture of the page around the comment, as a path from the paper's folder. */
  crop: string | null
  crop_size: [number, number] | null
  kind: string | null
  status: string
  open: boolean
  response: string | null
  links: CommentLinks | null
  group: string | null
  proposal: TextChange | null
  suggestion: TextChange | null
  /** What was changed in the paper for this comment, oldest first. */
  changes: ChangeRecord[] | null
  flags: string[] | null
  updated: string | null
  anchor: { file: string; line: number; text: string } | null
  /** Where the ledger last recorded the sentence. */
  where: CommentPlace | null
  /** The GitHub issue this comment is, for the round of issues; null for every other comment. */
  issue: IssueInfo | null
  /** The reviewer's section and source version, independent of later relocation. */
  original_section?: string | null
  original_url?: string | null
}

export const COMMENT_STATUSES = ['open', 'applied', 'partial', 'answered', 'declined', 'deferred', 'duplicate', 'noted'] as const

/** Where the sign-in to Google stands, from what is kept on this computer. */
export interface GoogleStatus {
  /** Google's client libraries are installed with the backend. */
  installed: boolean
  /** An OAuth client is saved, so signing in needs no file. */
  client: boolean
  signed_in: boolean
  account: string | null
}

export interface ReplyShare {
  /** A coauthor's initials, or the address itself. */
  who: string
  email: string | null
  role: string | null
  date: string | null
}

/** A round's diff PDF: the changes since the version the reviewer read, with each comment's ID in the margin. */
export interface ReplyDiff {
  /** The PDF, in the round's folder. */
  path: string
  built: string | null
  /** What has changed since it was built: the text, or only the statuses that colour its margin IDs. */
  behind: 'text' | 'status' | null
  /** It was built from edits that are not committed. */
  uncommitted: boolean
  /** Its link in Drive, once it has gone up with the Doc. */
  url: string | null
  /** The one in Drive is this build. */
  uploaded: boolean
}

/** One row of a reply's table: the comment it answers, and where the Doc says it is. */
export interface ReplyRow {
  /** The comment the row is for. */
  id: string
  /** Comments that repeat it, folded into the row. */
  also: string[]
  /** The page in the version the reviewer read, or "-". */
  page: string
  section: string
  /** Where the change is now, as the Doc cites it, or "-". */
  now: string
}

/** A reply within a comment thread in a Google Doc. */
export interface ReplyNote {
  id: string | null
  author: string
  /** Written by whoever is signed in to Google here. */
  mine: boolean
  content: string
  created: string | null
  /** A reply that closed the thread, or opened it again. */
  action: 'resolve' | 'reopen' | null
}

/** A comment someone made in a round's Google Doc, with its replies. */
export interface ReplyThread {
  id: string
  author: string
  mine: boolean
  content: string
  created: string | null
  resolved: boolean
  /** The words it was made on, if any. */
  quoted: string | null
  /** The comment whose row it is about; null when it is about the reply as a whole, or cannot be told. */
  about: string | null
  replies: ReplyNote[]
}

/** A round's reply as `reply.rounds` gives it: its Google Doc and how far along the answers are. */
export interface ReplyRound {
  prefix: string
  reviewer: string
  initials: string
  doc: { id: string; url: string | null } | null
  /** The round's diff PDF, once one is built. */
  diff: ReplyDiff | null
  /** The commit the reviewer read, shortened. Without it there is nothing to build a diff against. */
  base: string | null
  published: string | null
  /** The Doc no longer says what the ledger says. */
  stale: boolean
  shared: ReplyShare[]
  /** The table's rows, in the Doc's order. */
  rows: ReplyRow[]
  /** Comments the table has a row for (repeats are folded into the comment they repeat). */
  total: number
  unanswered: string[]
  open: string[]
}

/** Someone the paper knows an address for. */
export interface ReplyPerson {
  initials: string
  name: string | null
  email: string
}

export interface ReplyState {
  rounds: ReplyRound[]
  people: ReplyPerson[]
}

/** Someone who can open a Doc, as Google lists them. */
export interface ReplyAccess {
  email: string | null
  name: string | null
  role: string | null
  type: string | null
}

export const SHARE_ROLES = ['commenter', 'reader', 'writer'] as const
export type ShareRole = (typeof SHARE_ROLES)[number]

/** Trouble the app deals with itself: signing in again, waiting for the network, a Doc deleted in Drive. */
export type TroubleKind = 'sign-in' | 'offline' | 'gone'

/** Why Zotero could not be read: not open, its local API switched off, too old, or something else. */
export type ZoteroTrouble = 'closed' | 'off' | 'old' | 'error'

/** What a backend call came to, for callers that act on the kind of failure. `code` is the JSON-RPC
 * error's code (-32601: the backend has no such method, being older than the app); `zotero` says why
 * Zotero could not be read, when that was the trouble. */
export type BackendAnswer<T> =
  | { ok: true; result: T }
  | { ok: false; message: string; kind: TroubleKind | null; code?: number | null; zotero?: ZoteroTrouble | null; data?: string | null }

// ---------------------------------------------------------------------------
// References, and the Zotero app on this computer
// ---------------------------------------------------------------------------

/** One entry of the paper's .bib files, as `refs.list` reads it. */
export interface RefEntry {
  key: string
  type: string
  title: string
  /** `Smith`, `Smith and Jones`, `Smith et al.`, or "". */
  authors: string
  year: string
  /** The journal, book or publisher. */
  container: string
  doi: string
  /** 1-based line of the entry's `@`. */
  line: number
  /** The .bib file, from the paper's folder. */
  file: string
}

/** The paper's Zotero settings (`[zotero]` in scriptorium.toml), each null when not set. */
export interface ZoteroLink {
  library: string | null
  collection: string | null
  exporter: string | null
}

/** The answer of `refs.list`: the paper's references, read from its files only. */
export interface RefIndex {
  files: string[]
  /** Where references taken from Zotero are written; null when the paper names no bibliography. */
  target: string | null
  entries: RefEntry[]
  duplicates: string[]
  problems: string[]
  link: ZoteroLink
}

export interface ZoteroLibrary {
  /** `user` or `group:<id>`. */
  id: string
  name: string
}

/** The answer of `zotero.status`. */
export interface ZoteroStatus {
  state: 'ok' | ZoteroTrouble
  message: string | null
  version: string | null
  better_bibtex: string | null
  libraries: ZoteroLibrary[]
  link: ZoteroLink
  /** The exporter the paper's entries are written with, or would be; null when it cannot be told. */
  exporter: string | null
}

/** A row of `zotero.search`. */
export interface ZoteroItem {
  library: string
  /** Zotero's own key of the item. */
  item: string
  /** The citation key Zotero keeps for it, if any. */
  key: string | null
  type: string
  title: string
  creators: string
  year: string
  container: string
  doi: string
  library_name: string
  in_paper: boolean
}

/** A collection of a library, as `zotero.collections` lists it. */
export interface ZoteroCollection {
  key: string
  name: string
  parent: string | null
  items: number
}

/** The answer of `refs.add`. */
export interface RefsAdded {
  file: string
  added: string[]
  present: string[]
  conflicts: { key: string; why: string }[]
  failed: { wanted: unknown; why: string }[]
  /** The key to cite for each thing asked for, in order; null where it was not added. */
  keys: (string | null)[]
  exporter: string
  note: string | null
}

/** The answer of `refs.refresh`. */
export interface RefsRefreshed {
  file: string
  updated: string[]
  added: string[]
  unchanged: number
  unknown: string[]
  conflicts: { key: string; why: string }[]
  failed: { key: string | null; library: string; item: string | null; why: string }[]
  exporter: string
  skipped: string | null
}

// ---------------------------------------------------------------------------
// The assistant in the window
// ---------------------------------------------------------------------------

/** Who the author can talk to in the window. Each runs through that maker's own
 * command-line agent, signed in by the author, so it is paid for by the plan they
 * already have: the app never sees or keeps that sign-in. */
export type AssistantId = 'claude' | 'chatgpt' | 'gemini' | 'local'

export const ASSISTANT_IDS: readonly AssistantId[] = ['claude', 'chatgpt', 'gemini', 'local']

/** How much an assistant does before it has the author's say.
 *
 *  - `ask`: every edit, and every command that is not plainly a read, waits.
 *  - `edits`: edits to the paper's own files are made at once; commands that change something still wait.
 *  - `auto`: the provider or Scriptorium's inspection policy decides what can proceed automatically. */
export type ChatMode = 'ask' | 'edits' | 'auto'

export const CHAT_MODES: readonly ChatMode[] = ['ask', 'edits', 'auto']

/** How much a Scriptorium writing agent is allowed to change in the paper:
 *  - `read-only`: reads and critiques only; edits and mutating commands are blocked across all backends.
 *  - `propose-only`: every edit waits for the author's Accept/Reject diff, even in `edits` or `auto` mode.
 *  - `edit`: follows the author's chosen approval mode. */
export type AgentAccess = 'read-only' | 'propose-only' | 'edit'

export type AgentOrigin = 'shipped' | 'personal' | 'paper'

export interface AgentRuleInfo {
  key: string
  name: string
  description: string
  banned_phrases: string[]
  body: string
  origin: AgentOrigin
  source: string
  problem: string | null
  overrides?: AgentOrigin[]
}

export interface WorkflowStage {
  id: string
  title: string
  agent?: string
  prompt: string
  gate?: 'approve'
  checks?: string[]
}

export interface CheckFinding {
  check: string
  file: string
  line: number
  message: string
  snippet: string
  key?: string
  phrase?: string
  pattern?: string
}

export interface CheckReport {
  files: string[]
  checks: string[]
  ok: boolean
  counts: Record<string, number>
  findings: CheckFinding[]
}

export interface AgentInfo {
  key: string
  name: string
  description: string
  extends: string | null
  rules: string[]
  use_paper_style_guide: boolean
  qmd_code_only: boolean
  access: AgentAccess
  context: string[]
  checks: string[]
  preferred_assistant: AssistantId | null
  recommended_effort: string | null
  workflow: WorkflowStage[] | null
  body: string
  origin: AgentOrigin
  source: string
  problem: string | null
  overrides?: AgentOrigin[]
}

export interface AgentList {
  agents: AgentInfo[]
  rules: AgentRuleInfo[]
  folders: Record<AgentOrigin, string>
  rules_folders: Record<AgentOrigin, string>
  paper_agent: string | null
  style_guide: string | null
}

export interface CompiledAgent {
  key: string
  name: string
  description: string
  origin: AgentOrigin
  source: string
  access: AgentAccess
  qmd_code_only: boolean
  checks: string[]
  banned_phrases: string[]
  preferred_assistant: AssistantId | null
  recommended_effort: string | null
  instructions: string
  rules: { key: string; name: string; origin: AgentOrigin; source: string }[]
  style_guide: string | null
  warnings: string[]
  compact: boolean
}

/** Whether an Anthropic API key is kept on this computer. The key itself never leaves the main process. */
export interface KeyStatus {
  present: boolean
  /** Its last four characters, to tell one key from another. */
  hint: string | null
}

/** One setting of how long a model thinks before it answers. */
export interface EffortLevel {
  /** As the assistant's own program names it: low, medium, high, xhigh, max. */
  value: string
  /** What the maker says of it, when it says anything. */
  description: string
}

export interface ChatModel {
  value: string
  name: string
  description: string
  /** The full model id a short name such as "opus" stands for, when the session says. */
  resolved: string | null
  /** The effort levels it offers, least first; none when it has no such setting. */
  efforts: EffortLevel[]
  /** The level it uses when the author has not chosen one. */
  defaultEffort: string | null
  /** Whether the assistant's own check of each action (the `auto` mode) can be used with it; absent when it does not say. */
  auto?: boolean | null
}

/** Where an assistant stands on this computer. */
export type AssistantState =
  /** Not looked at yet. */
  | 'unknown'
  | 'ready'
  /** Its program is here, but nobody is signed in to it. */
  | 'signed-out'
  /** Its program is not installed (or, for local models, not running). */
  | 'missing'

export interface AssistantInfo {
  id: AssistantId
  /** "Claude", "ChatGPT", "Gemini", "On this Mac". */
  name: string
  /** The program that does the work: "Claude Code", "Codex", "Gemini CLI", "Ollama". */
  engine: string
  state: AssistantState
  /** What it runs on, to finish the sentence "It runs on ...": "your Claude Max plan". */
  account: string | null
  /** What to do when it is not ready. */
  help: string | null
  /** The models known so far; the list is filled in when the assistant is first looked at or started. */
  models: ChatModel[]
  /** The author's choice of model; null for the assistant's own default. */
  model: string | null
  /** The author's choice of effort; null for the model's own. */
  effort: string | null
  /** The author's choice of how much it does unasked; null for this assistant's usual. */
  mode: ChatMode | null
  /** The last chat with it about this paper, if it can be continued. */
  last: { sessionId: string; at: string } | null
}

/** How Claude signs in: with the plan Claude Code is signed in to on this computer, or with an API key kept by the app. */
export type ClaudeAuth = 'plan' | 'key'

/** A part of what the assistant said: words, or a tool it used. */
export type ChatBlock =
  | { kind: 'text'; text: string }
  /** `edits`: what an edit changed, worked out from the call itself, for one that was made without asking. */
  | { kind: 'tool'; id: string; name: string; input: Record<string, unknown>; edits?: EditPreview[] }

/** One question the assistant puts to the author, with the choices it offers. */
export interface ChatQuestion {
  question: string
  header: string
  options: { label: string; description: string }[]
  multiSelect: boolean
}

/** A file as it is and as the assistant wants it, for showing what an edit would change. */
export interface EditPreview {
  /** Path from the paper's folder, or absolute for a file outside it. */
  path: string
  before: string
  after: string
  /** The file does not exist yet. */
  created: boolean
}

/** Something the assistant needs the author's say on before it goes on. */
export type ChatAsk =
  | {
      kind: 'tool'
      tool: string
      /** The tool call this is about, as the chat knows it. */
      toolId: string
      /** The sentence the assistant's own program would show, when it gives one. */
      title: string | null
      input: Record<string, unknown>
      /** "Allow for the rest of this chat" can be offered. */
      canAlways: boolean
      /** False when the provider only offers a standing grant. */
      canOnce?: boolean
      /** The files it would change, each as it is and as it would be. The first is the one shown in the editor. */
      edits: EditPreview[]
    }
  | { kind: 'question'; toolId: string; questions: ChatQuestion[] }

/** The author's say: go ahead (once, or for the rest of the chat), don't (with why), or the answers to questions. */
export type ChatAnswer = { allow: 'once' | 'always' } | { deny: string } | { answers: Record<string, string> }

export const CHAT_LIMIT = 4
export interface DraftChatConfig {
  id: string
  repo: string
  provider: AssistantId
  agent: string
  model: string | null
  effort: string | null
  mode: ChatMode
}

export interface DraftFile extends EditPreview {
  deleted: boolean
  conflict: boolean
}

export const REVIEW_LIMIT = 4

export type ChatPhase = 'off' | 'starting' | 'idle' | 'running'

/** What the main process tells the window about the chat, in the order it happens. */
export type ChatEvent =
  | { type: 'phase'; phase: ChatPhase; error?: string }
  | { type: 'init'; sessionId: string; model: string; skills: string[]; plugins: string[] }
  /** More words of the answer under way. */
  | { type: 'delta'; text: string }
  | { type: 'assistant'; id: string; blocks: ChatBlock[] }
  | { type: 'tool-result'; toolId: string; ok: boolean; text: string }
  | { type: 'ask'; id: string; ask: ChatAsk }
  /** A question that was withdrawn before it was answered (the turn was stopped). */
  | { type: 'ask-closed'; id: string }
  /** Something the author should know that is not a failure: a mode the assistant's program did not take up. */
  | { type: 'note'; text: string }
  | { type: 'result'; ok: boolean; costUsd: number; seconds: number; error?: string; stopped?: boolean }
  /** What the turn that just ended changed in the paper's files (sent only when it changed any). */
  | { type: 'turn'; turn: TurnDone }

// ---------------------------------------------------------------------------
// History: checkpoints of the paper, and what was changed for each comment
// ---------------------------------------------------------------------------

/** A file that differs between two versions of the paper. */
export interface HistoryFile {
  path: string
  state: 'added' | 'modified' | 'deleted'
  /** Lines added and deleted; null for a file that is not text. */
  added: number | null
  deleted: number | null
  binary: boolean
}

/** Where the paper stands against its last commit (`history.status`). */
export interface HistoryStatus {
  /** Checkpoints can be taken here. When not, `why` says so in a sentence. */
  ok: boolean
  why: string | null
  branch: string | null
  head: { sha: string; short: string; subject: string; time: string } | null
  changed: HistoryFile[]
}

/** What goes along with a message to the assistant, for the checkpoint taken before it. */
export interface ChatAbout {
  /** The review comment the message was started from (a card's button), so that what the turn
   * changes is recorded as made for it; null for any other message. */
  comment: string | null
  prompt: string
}

/** A turn of the assistant's that changed files, with the checkpoints on each side of it. */
export interface TurnDone {
  turn: string
  before: string
  after: string
  files: HistoryFile[]
  comment: string | null
  /** How many changes were recorded for `comment`. */
  recorded: number
  /** Files too large to be in the turn's checkpoints: the turn cannot be taken back in them. */
  skipped?: string[]
}

/** What `history.undo` did, or with `dry_run` would do, file by file. */
export interface UndoResult {
  reverted: string[]
  /** Files that were already as they were before. */
  already: string[]
  /** Files changed since, which are left as they are. */
  conflicts: string[]
  /** Files of the review ledger, which are never rolled back. */
  protected: string[]
  /** The checkpoint taken first, so that the undo can itself be taken back. */
  checkpoint: string | null
  forgotten?: number
}

export interface RestoreResult {
  restored: string[]
  deleted: string[]
  protected: string[]
  checkpoint: string | null
}

/** Words taken out and words put in for a review comment, with a little of the text around them. */
export interface ChangeRecord {
  id: string
  file: string
  old: string
  new: string
  before: string
  after: string
  at: string
  /** "hand", or the assistant that made it. */
  by: string
  turn: string | null
}

export type ChangeStanding = 'stands' | 'edited' | 'gone'

/** A comment's recorded changes as they are in the paper now (`changes.states`). */
/** Live UTF-16 offsets into the editor buffer. Zero width denotes a deletion or a later edit. */
export interface ChangeLocation {
  line: number | null
  end_line: number | null
  from: number | null
  to: number | null
}

export type LocatedChange = ChangeRecord & ChangeLocation & { state: ChangeStanding | 'revised'; replaced_by: string | null }

export interface ChangeState {
  state: ChangeStanding
  /** The comments whose changes replaced any of this one's. */
  by: string[]
  records: LocatedChange[]
}

/** A change since the baseline that is not tied to a comment yet (`changes.candidates`). */
export interface ChangeCandidate {
  key: string
  file: string
  line: number
  old: string
  new: string
  before: string
  after: string
  /** It is in the paragraph the comment in hand is about. */
  near: boolean
  /** Other comments whose recorded changes it overlaps. */
  touches: string[]
}

/** A passage more than one comment has to do with (`changes.overlaps`). */
export interface Overlap {
  kind: 'replaced' | 'together' | 'conflict'
  file: string | null
  line: number | null
  comments: string[]
  replaced: string | null
  by: string | null
  text: string
}

/** A comment whose standing change an edit would rewrite (`changes.touching`). */
export interface Touched {
  id: string
  reviewer: string
  response: string
  old: string
  new: string
}

/** One state of a passage, oldest first (`changes.layers`): before any recorded change, then after each. */
export interface Layer {
  /** The comment the change was made for; null for the text before the first change. */
  comment: string | null
  record: string | null
  at: string | null
  by: string | null
  file: string
  /** The passage as it read then: a little context, the words, a little context. */
  text: string
  old: string
  new: string
  /** Whether this layer's words are in the text now. */
  state: ChangeStanding | 'revised' | null
  line: number | null
}

/** A commit on the author's branch, as the window names it. */
export interface VersionInfo {
  sha: string
  short: string
  subject: string
  time: string
  /** Who made it (incoming versions from `sync.status`); absent on older backends. */
  author?: string | null
}

/** What `versions.save` made. */
export interface SavedVersion extends VersionInfo {
  branch: string | null
  files: string[]
  tag: string | null
}

/** One entry of the paper's history (`versions.timeline`), newest first. */
export interface TimelineEntry {
  kind: 'version' | 'turn' | 'restore' | 'send'
  /** A commit or checkpoint, as `history.text` and `history.restore` take it. */
  rev: string
  time: string
  title: string
  files: string[]
  // a version. The first parent is null for the root and absent on older backends.
  parent?: string | null
  short?: string
  author?: string
  tags?: string[]
  pushed?: boolean | null
  // a turn
  before?: string
  assistant?: string | null
  comment?: string | null
  // a send
  to?: string[]
  id?: string
}

/** Where the branch stands against its remote (`versions.remote`). */
export interface RemoteStatus {
  ok: boolean
  why: string | null
  branch: string | null
  remote: string | null
  upstream: string | null
  url: string | null
  /** Versions not pushed; null with no upstream. */
  ahead: number | null
  behind: number | null
  unpushed: VersionInfo[]
  last_version: VersionInfo | null
  fetched: boolean
  fetch_error: string | null
}

// ---- GitHub and coauthors (docs/collaboration-contract.md, section 5) ----
// RemoteStatus and VersionInfo are the contract's names for what `versions.remote` gives and for one version.

export interface GitHubAccount { installed: boolean; signed_in: boolean; login: string | null; name: string | null; why: string | null; id?: number | null; email?: string | null }
export interface GitHubRepo { slug: string; url: string; private: boolean; visibility: 'public' | 'private' | 'internal'; has_issues: boolean; can_push: boolean; default_branch: string }
export interface GitHubStatus { account: GitHubAccount; repo: GitHubRepo | null; repo_why: string | null }
export interface GitHubPerson { login: string; name: string | null }
export interface CoauthorLink { initials: string; name: string; email: string | null; github: string | null }
export interface GitHubPeople { me: string | null; assignable: GitHubPerson[]; coauthors: CoauthorLink[] }
export interface GitHubRepoChoice { slug: string; private: boolean; description: string | null; updated: string | null }
export type CommentTemplate = 'free' | 'clarify' | 'evidence' | 'revision'
export interface CommentDraft { form?: { template: CommentTemplate; main: string; detail: string }; key: string; file: string; line: number; end_line: number; quote: string; context: string; comment: string; suggestion: { old: string; new: string } | null; assignees: string[]; created: string; sha: string | null }
export interface IssueInfo { number: number; url: string; state: 'open' | 'closed'; state_reason: string | null; author: string; assignees: string[]; pending: 'held' | 'retry' | null; pending_why: string | null; trusted: boolean; edited: boolean }
export interface SubmitPreview { confirmation: string; author: string; slug: string; url: string; private: boolean; visibility: string; has_issues: boolean; can_push: boolean; count: number; people: { login: string; name: string | null; count: number }[]; unassignable: string[]; unlinked: number; problems: string[] }
export interface SubmitResult { created: { key: string; number: number; url: string; assignees: string[]; dropped: string[]; dropped_why: string | null }[]; failed: { key: string; why: string } | null; remaining: string[] }
export interface IssueSync { synced: string | null; total: number; new: number[]; changed: number[]; pushed: number[]; why: string | null }
/** Why a sync call failed, as the backend names it (the JSON-RPC error's `data`, or `sync.status`'s top-level `kind`). */
export type SyncKind = 'offline' | 'signed-out' | 'no-remote' | 'no-access' | 'unfinished' | 'identity' | 'behind' | 'other'
export interface SyncStatus extends RemoteStatus { kind?: SyncKind | null; state: 'idle' | 'merging'; incoming: VersionInfo[]; incoming_files: string[]; overlap: string[]; identity: { name: string; email: string } | null }
export interface ConflictFile { path: string; kind: 'text' | 'binary' | 'deleted'; base: string | null; ours: string | null; theirs: string | null; merged: string | null }
export type PullResult = { state: 'current' } | { state: 'needs_version'; files: string[] } | { state: 'conflicts'; files: ConflictFile[] } | { state: 'merged'; versions: number; files: string[] }

/** A version the editor can compare with (`versions.targets`). */
export interface CompareTarget {
  rev: string
  label: string
  kind: 'version' | 'turn' | 'send' | 'named' | 'other'
}

/** What the window knows before any chat: who can be talked to, who is chosen, and how Claude signs in. */
export interface ChatStatus {
  current: AssistantId
  assistants: AssistantInfo[]
  claudeAuth: ClaudeAuth
  key: KeyStatus
  /** The active Scriptorium writing agent key (e.g. "general", "drafter", "critic"). */
  agent?: string
  /** Access ceiling enforced for the active agent. */
  agentAccess?: AgentAccess
}

/** An earlier message of a chat that is being continued. */
export interface ChatPast {
  role: 'user' | 'assistant'
  text: string
}

/** What an assistant can ask the window through its `app` tools. */
export type AppToolName = 'editor_state' | 'open_location' | 'show_comment' | 'refresh_preview'

export type RenderFormat = 'html' | 'pdf'
export type RenderStatus = 'idle' | 'queued' | 'rendering' | 'ok' | 'failed'

export interface RenderJob {
  doc: string
  format: RenderFormat
  /** For a PDF: the format to set it in, an id from `format.list` (a journal in one of its layouts).
   * Absent, or `preprint`, is the paper's own PDF format. */
  style?: string
}

/** The paper's own PDF format, as `format.list` names it. */
export const PREPRINT = 'preprint'

/** A way the paper can be typeset, as the backend's `format.list` gives it: the paper's own preprint
 * PDF, or a journal in one of its layouts. */
export interface PaperFormat {
  id: string
  /** The journal's short name, or "Preprint". */
  label: string
  /** The layout in a few words. */
  detail: string
  journal: string | null
  kind?: JournalRow['kind']
  journal_name?: string
  short_name?: string | null
  publisher?: string | null
  layout: string | null
  /** The journal the paper's settings name; `family`: a journal of the publisher they name. */
  own: boolean
  family: boolean
  /** The layout a submission bundle is built in. */
  sends?: boolean
  /** Whether this Mac's LaTeX can set it; `missing` says what it lacks (file names, or a sentence). */
  available: boolean
  missing: string[]
  fetch_template?: string
  /** Why a journal's definition cannot be used at all, in words: shown in place of `missing`. */
  problem?: string | null
}

/** A journal the backend knows, as `journal.list` gives it. */
export interface JournalRow {
  key: string
  name: string
  short_name: string | null
  publisher: string | null
  /** How it is typeset: ACS's achemso class, RSC's layout, Springer Nature's template, or a Quarto format; null for a definition that cannot be used. */
  kind: 'achemso' | 'rsc' | 'springer' | 'quarto' | null
  /** The same in a few words. */
  typeset: string | null
  family: string | null
  /** Comes with Scriptorium, is in the author's own folder of journals, or is a file of the paper's. */
  origin: 'shipped' | 'personal' | 'paper'
  source: string | null
  /** The paper's journal. */
  own: boolean
  layouts: string[]
  sends: string | null
  available: boolean
  missing: string[]
  fetch_template?: string
  /** Why the definition cannot be used, in words. */
  problem: string | null
  removable: boolean
  figure?: Record<string, unknown>
}

export interface JournalList {
  journals: JournalRow[]
  /** The author's own folder of journals. */
  folder: string
  paper: { journal: string | null; file: string | null; problem: string | null }
}

/** A journal of the American Chemical Society as the installed achemso class knows it. */
export interface AcsJournal {
  code: string
  /** Its abbreviated title. */
  name: string
  types: string[]
  /** Its key and origin, when it is a journal here already. */
  key: string | null
  origin?: string | null
}

export interface AcsList {
  achemso: string | null
  journals: AcsJournal[]
  /** That there is no achemso class, when there is none. */
  problem: string | null
}

export type SpringerReferenceStyle = 'sn-basic' | 'sn-mathphys-num' | 'sn-mathphys-ay' | 'sn-vancouver-num' | 'sn-vancouver-ay' | 'sn-nature' | 'sn-chicago' | 'sn-apa' | 'sn-aps'

export interface FetchedTemplate {
  name: string
  folder: string
}

/** One way of adding a journal, as `journal.add` takes it. */
export type JournalSource = { acs: string } | { rsc: string } | { springer: string; reference_style?: SpringerReferenceStyle } | { file: string } | { extension: string; to?: string; fetch?: boolean }

export interface JournalAdded {
  key: string
  source: string
  journal: JournalRow
  notes: string[]
}

/** The answer to `journal.use`: what the paper's journal is now, and where its figure sizes and the journal's differ. */
export interface JournalUse {
  journal: string | null
  was: string | null
  changed: boolean
  figure: {
    /** The sizes the paper's figure cells draw at: its own, from scriptorium.toml. None: they draw at the figure helpers' defaults. */
    paper?: Record<string, unknown>
    /** The journal's own sizes. */
    journal?: Record<string, unknown>
    /** The sizes the paper keeps, where they are not the journal's. */
    kept: Record<string, { paper: unknown; journal: unknown }>
    /** The sizes that were rewritten to the journal's. */
    written: Record<string, { from: unknown; to: unknown }>
  }
  notes: string[]
}

/** The answer to `format.prepare`: what to run in the folder to get each document in the format. */
export interface PreparedFormat {
  format: string
  to: string
  documents: { path: string; role: string; args: string[]; output: string; own?: boolean; notes?: string[] }[]
  notes: string[]
  missing: string[]
}

/** The answer to `export.run`: the bundle a journal is sent, and what was checked of it. */
export interface ExportResult {
  journal: string
  format: string
  folder: string
  zip: string | null
  files: string[]
  checks: { ok: boolean; what: string }[]
  /** What is left to fix in a bundle that was written. */
  problems: string[]
  notes: string[]
}

/** Where one document stands in one format. A failed render keeps the last good output. */
export interface RenderState extends RenderJob {
  notes?: string[]
  status: RenderStatus
  /** How long the last finished render took. */
  seconds?: number
  exitCode?: number | null
  finishedAt?: number
  /** Absolute path of the last good output. */
  output?: string
  /** Goes up by one with every good render, so a viewer knows to reload. */
  outputVersion: number
  /** The end of the log of a failed render. */
  error?: string
}

export interface BackendStatus {
  state: 'starting' | 'ready' | 'down'
  version?: string
  error?: string
}

export interface FileChange {
  path: string
  exists: boolean
}

export interface FileContent {
  text: string
  mtimeMs: number
}

export interface Layout {
  sidebarWidth: number
  dockWidth: number
  marginWidth: number
  /** The assistant's pane, at the window's right edge. */
  chatWidth: number
  /** Independent width for three or four chats next to the editor. */
  chatGridWidth?: number
  sidebarOpen: boolean
  dockOpen: boolean
  /** Show review markers. Opening an individual comment is temporary. */
  marginOpen: boolean
  chatOpen: boolean
  logOpen: boolean
  /** What the dock shows: the rendered paper, or the reply to a round. The assistant has a pane of its own beside it. */
  dockTab: 'paper' | 'reply'
}

export interface PaperMemory {
  commentFilter?: { round: string | null; status: 'open' | 'all' }
  open: string[]
  active: string | null
  previewDoc: string | null
  /** The format the PDF was last set in (a `format.list` id). */
  pdfStyle?: string | null
}

export interface Settings {
  settingsVersion: number
  /** The command that starts the backend; `serve --paper <folder>` is added to it. */
  quartoPath: string
  texBin: string
  uvPath: string
  gitPath: string
  lfsPath: string
  ghPath: string
  backendOverride: string
  recent: string[]
  layout: Layout
  papers: Record<string, PaperMemory>
  /** Bring a round's Google Doc up to date whenever its answers change. */
  replyAuto: boolean
  /** Who the author talks to in the window. */
  assistant: AssistantId
  /** Which Scriptorium writing agent is active ("general", "drafter", "critic", "reviewer", or a custom key). */
  agent?: string
  /** The model, the effort and the mode chosen for each assistant; null leaves it to the assistant's own default
   * (a file saved before there were modes has none). */
  choices: Record<AssistantId, { model: string | null; effort: string | null; mode?: ChatMode | null }>
  /** How Claude signs in. Null until chosen: the plan if Claude Code is signed in to one, otherwise a saved key. */
  claudeAuth: ClaudeAuth | null
  /** The last chat about each paper with each assistant, to go back to (legacy / general agent). */
  chats: Record<string, Partial<Record<AssistantId, { sessionId: string; at: string }>>>
  /** By paper folder and repository: post my status changes to GitHub without asking ("Do this from now on for this paper"). */
  githubPost: Record<string, boolean>
  /** The last chat about each paper keyed by "<assistant>:<agent>" so switching agents keeps each thread. */
  agentChats?: Record<string, Record<string, { sessionId: string; at: string }>>
}

export interface InitialState {
  appVersion: string
  platform: NodeJS.Platform
  /** The paper to open at launch, if any. */
  paper: string | null
  /** file:// URL of the preload script the preview runs. */
  previewPreload: string
  settings: Settings
}

export type MenuAction =
  | 'setup'
  | 'open-paper'
  | 'new-paper-in-folder'
  | 'init-paper'
  | 'save'
  | 'save-all'
  | 'close-tab'
  | 'quick-open'
  | 'toggle-sidebar'
  | 'toggle-dock'
  | 'toggle-margin'
  | 'toggle-log'
  | 'locate-comments'
  | 'send-version'
  | 'who-has-what'
  | 'update-template'
  | 'import-review'
  | 'show-reply'
  | 'update-reply'
  | 'build-diff'
  | 'show-chat'
  | 'toggle-chat'
  | 'new-chat'
  | 'render-html'
  | 'render-pdf'
  | 'run-cell'
  | 'new-paper'
  | 'journal-formats'
  | 'export-submission'
  | 'show-python'
  | 'show-checks'
  | 'save-all-and-close'
  | 'insert-citation'
  | 'show-references'
  | 'refresh-references'
  | 'compare-last'
  | 'compare-with'
  | 'show-changes'
  | 'save-version'
  | 'push-versions'
  | 'show-history'
  | 'open-from-github'
  | 'comment-selection'
  | 'submit-comments'
  | 'sync-issues'
  | 'get-latest'

/** One key for each thing rendered: a document in a format, and for a PDF set as a journal, in which. */
export const renderKey = (job: RenderJob): string =>
  `${job.doc}:${job.format}` + (job.format === 'pdf' && job.style && job.style !== PREPRINT ? `:${job.style}` : '')
