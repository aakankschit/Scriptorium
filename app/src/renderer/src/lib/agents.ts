/** Pure helpers for Scriptorium writing agents and reusable scientific writing rulesets. */

import YAML from 'yaml'
import type { AgentAccess, AgentInfo, AgentList, AgentOrigin, AgentRuleInfo, AssistantId } from '@shared/types'

export const DEFAULT_AGENT_KEY = 'general'

export const ASSISTANT_OPTIONS: { value: AssistantId | ''; label: string; short: string }[] = [
  { value: '', label: 'Any active harness (stay on current)', short: '' },
  { value: 'claude', label: 'Claude (Claude Code)', short: 'Claude Code' },
  { value: 'chatgpt', label: 'ChatGPT (Codex)', short: 'Codex' },
  { value: 'gemini', label: 'Gemini (Antigravity)', short: 'Antigravity' },
  { value: 'local', label: 'Local model (Ollama via Codex)', short: 'Local' },
]

export function assistantHarnessLabel(id?: AssistantId | null): string {
  if (!id) return ''
  return ASSISTANT_OPTIONS.find((o) => o.value === id)?.short ?? id
}

export const ACCESS_OPTIONS: { value: AgentAccess; label: string; note: string }[] = [
  { value: 'propose-only', label: 'Propose only', note: 'Every edit waits for your Accept/Reject diff, even in Accept edits or Auto.' },
  { value: 'read-only', label: 'Read-only', note: 'Reads and critiques only; edits and mutating commands are blocked across all models.' },
  { value: 'edit', label: 'Follow approval mode', note: 'Uses whatever approval mode you chose for the active assistant.' },
]

export const CONTEXT_OPTIONS: { value: string; label: string; note: string }[] = [
  { value: 'journal', label: 'Journal profile', note: 'Target journal name and publisher from scriptorium.toml.' },
  { value: 'outline', label: 'Paper outline', note: 'Excerpt of _outline.qmd when present.' },
  { value: 'bib_keys', label: 'Bibliography keys', note: 'Valid citation keys from the paper’s .bib file(s).' },
  { value: 'code_env', label: 'Python & code layout', note: 'Configured Python interpreter, pyproject.toml, and files in code/ and data/processed/.' },
  { value: 'figures', label: 'Figure cells & specs', note: 'Inventory of executable figure cells across .qmd files and journal column widths / DPI.' },
]

export const CHECK_OPTIONS: { value: string; label: string; note: string }[] = [
  { value: 'citations', label: 'Citation keys', note: 'Verify every [@key] exists in the bibliography.' },
  { value: 'one_sentence_per_line', label: 'One sentence per line', note: 'Flag multi-sentence prose lines in .qmd files.' },
  { value: 'ai_tells', label: 'AI tells', note: 'Scan prose against banned phrases in active rulesets.' },
  { value: 'todos', label: 'TODO markers', note: 'List unresolved TODO(...) placeholders.' },
  { value: 'python_syntax', label: 'Python syntax', note: 'Check AST syntax in .py scripts and {python} cells inside .qmd files.' },
  { value: 'figure_cells', label: 'Figure cells', note: 'Check {python} figure cells for duplicate labels and missing export() calls.' },
]

export function currentAgent(list: AgentList | null, key?: string | null): AgentInfo | null {
  if (!list) return null
  const want = key || DEFAULT_AGENT_KEY
  return list.agents.find((a) => a.key === want) ?? list.agents.find((a) => a.key === DEFAULT_AGENT_KEY) ?? list.agents[0] ?? null
}

export function agentAccessLabel(access: AgentAccess): string {
  if (access === 'read-only') return 'Read-only'
  if (access === 'propose-only') return 'Propose only'
  return 'Normal'
}

export function agentAccessNote(access: AgentAccess): string {
  return ACCESS_OPTIONS.find((o) => o.value === access)?.note ?? ''
}

export function originLabel(origin: AgentOrigin): string {
  if (origin === 'paper') return 'This paper'
  if (origin === 'personal') return 'Personal'
  return 'Built-in'
}

/** Convert a display name into a valid agent/ruleset key (lowercase letters, digits, hyphens). */
export function slugifyKey(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-_]+$/g, '')
}

export interface AgentDraft {
  name: string
  description: string
  rules: string[]
  use_paper_style_guide: boolean
  qmd_code_only: boolean
  access: AgentAccess
  context: string[]
  checks: string[]
  preferred_assistant: AssistantId | ''
  recommended_effort: string
  body: string
}

export function draftFromAgent(agent?: AgentInfo | null): AgentDraft {
  if (!agent) {
    return {
      name: '',
      description: '',
      rules: ['scientific-writing'],
      use_paper_style_guide: true,
      qmd_code_only: false,
      access: 'propose-only',
      context: ['journal', 'outline', 'bib_keys'],
      checks: ['citations', 'one_sentence_per_line', 'ai_tells'],
      preferred_assistant: '',
      recommended_effort: 'high',
      body: '',
    }
  }
  return {
    name: agent.name,
    description: agent.description,
    rules: [...agent.rules],
    use_paper_style_guide: agent.use_paper_style_guide,
    qmd_code_only: agent.qmd_code_only,
    access: agent.access,
    context: [...agent.context],
    checks: [...agent.checks],
    preferred_assistant: agent.preferred_assistant ?? '',
    recommended_effort: agent.recommended_effort ?? '',
    body: agent.body,
  }
}

export function buildAgentMarkdown(draft: AgentDraft): string {
  const meta: Record<string, unknown> = {
    name: draft.name.trim(),
    description: draft.description.trim(),
    rules: draft.rules,
    use_paper_style_guide: draft.use_paper_style_guide,
    ...(draft.qmd_code_only ? { qmd_code_only: true } : {}),
    access: draft.access,
    context: draft.context,
    checks: draft.checks,
  }
  if (draft.preferred_assistant) meta.preferred_assistant = draft.preferred_assistant
  if (draft.recommended_effort.trim()) meta.recommended_effort = draft.recommended_effort.trim()
  const front = YAML.stringify(meta).trim()
  const body = draft.body.trim()
  return body ? `---\n${front}\n---\n\n${body}\n` : `---\n${front}\n---\n`
}

export interface RuleDraft {
  name: string
  description: string
  banned_phrases: string
  body: string
}

export function draftFromRule(rule?: AgentRuleInfo | null): RuleDraft {
  if (!rule) {
    return { name: '', description: '', banned_phrases: '', body: '' }
  }
  return {
    name: rule.name,
    description: rule.description,
    banned_phrases: rule.banned_phrases.join('\n'),
    body: rule.body,
  }
}

export function buildRuleMarkdown(draft: RuleDraft): string {
  const phrases = draft.banned_phrases
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const meta: Record<string, unknown> = {
    name: draft.name.trim(),
    description: draft.description.trim(),
    banned_phrases: phrases,
  }
  const front = YAML.stringify(meta).trim()
  const body = draft.body.trim()
  return body ? `---\n${front}\n---\n\n${body}\n` : `---\n${front}\n---\n`
}
