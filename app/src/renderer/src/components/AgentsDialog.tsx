import { useEffect, useState } from 'react'
import type { AgentAccess, AgentInfo, AgentRuleInfo, AssistantId, CompiledAgent } from '@shared/types'
import {
  chooseAgent,
  closeAgentsDialog,
  previewCompiledAgent,
  removeCustomAgent,
  removeCustomRule,
  saveCustomAgent,
  saveCustomRule,
} from '../chat'
import {
  ACCESS_OPTIONS,
  ASSISTANT_OPTIONS,
  agentAccessLabel,
  assistantHarnessLabel,
  buildAgentMarkdown,
  buildRuleMarkdown,
  CHECK_OPTIONS,
  CONTEXT_OPTIONS,
  draftFromAgent,
  draftFromRule,
  originLabel,
  slugifyKey,
  type AgentDraft,
  type RuleDraft,
} from '../lib/agents'
import { ProviderLogo } from './ProviderLogo'
import { homePath } from '../lib/newPaper'
import { useStore } from '../store'
import { CopyButton } from './CopyButton'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

type Tab = 'agents' | 'rules'
type Scope = 'personal' | 'paper'

interface AgentEditState {
  mode: 'new' | 'edit' | 'duplicate'
  key: string
  keyTouched: boolean
  scope: Scope
  draft: AgentDraft
}

interface RuleEditState {
  mode: 'new' | 'edit' | 'duplicate'
  key: string
  keyTouched: boolean
  scope: Scope
  draft: RuleDraft
}

function toggleItem(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value]
}

function AgentEditor({
  state,
  rules,
  styleGuide,
  busy,
  error,
  onChange,
  onSave,
  onCancel,
}: {
  state: AgentEditState
  rules: AgentRuleInfo[]
  styleGuide: string | null
  busy: boolean
  error: string | null
  onChange: (next: AgentEditState) => void
  onSave: () => void
  onCancel: () => void
}) {
  const { draft } = state
  const setDraft = (patch: Partial<AgentDraft>): void => {
    const nextDraft = { ...draft, ...patch }
    const nextKey = !state.keyTouched && patch.name !== undefined && state.mode !== 'edit' ? slugifyKey(patch.name) : state.key
    onChange({ ...state, key: nextKey, draft: nextDraft })
  }
  const canSave = !busy && !!state.key.trim() && !!draft.name.trim()
  return (
    <div className="agent-editor" role="form" aria-label={state.mode === 'edit' ? `Edit ${state.key}` : 'New writing agent'}>
      <div className="agent-editor-head">
        <strong>{state.mode === 'edit' ? `Edit agent: ${state.key}` : state.mode === 'duplicate' ? 'Customize a copy' : 'New custom writing agent'}</strong>
        <span className="spacer" />
        <button className="link" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      <div className="agent-grid">
        <label className="agent-field">
          <span>Display name</span>
          <input
            className="np-input"
            autoFocus
            value={draft.name}
            placeholder="e.g. Methods Drafter"
            onChange={(e) => setDraft({ name: e.target.value })}
          />
        </label>
        <label className="agent-field">
          <span>Key (filename)</span>
          <input
            className="np-input"
            value={state.key}
            disabled={state.mode === 'edit'}
            placeholder="methods-drafter"
            spellCheck={false}
            onChange={(e) => onChange({ ...state, key: e.target.value, keyTouched: true })}
          />
        </label>
        <label className="agent-field">
          <span>Save in</span>
          <select
            className="np-input"
            value={state.scope}
            disabled={state.mode === 'edit'}
            onChange={(e) => onChange({ ...state, scope: e.target.value as Scope })}
          >
            <option value="personal">Personal (all papers on this computer)</option>
            <option value="paper">This paper (agents/ folder)</option>
          </select>
        </label>
        <label className="agent-field">
          <span>Edit guardrail</span>
          <select
            className="np-input"
            value={draft.access}
            onChange={(e) => setDraft({ access: e.target.value as AgentAccess })}
          >
            {ACCESS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="agent-field">
          <span>Default harness</span>
          <select
            className="np-input"
            value={draft.preferred_assistant}
            title="Automatically switches to this harness when you pick this agent; you can still switch manually anytime."
            onChange={(e) => setDraft({ preferred_assistant: e.target.value as AssistantId | '' })}
          >
            {ASSISTANT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="agent-field">
        <span>Description</span>
        <input
          className="np-input"
          value={draft.description}
          placeholder="One-line summary shown in the agent picker"
          onChange={(e) => setDraft({ description: e.target.value })}
        />
      </label>

      <div className="agent-checks-row">
        <fieldset className="agent-fieldset">
          <legend>Writing rulesets</legend>
          {rules.map((r) => (
            <label key={r.key} className="agent-check">
              <input
                type="checkbox"
                checked={draft.rules.includes(r.key)}
                onChange={() => setDraft({ rules: toggleItem(draft.rules, r.key) })}
              />
              <span>
                {r.name} <small>({originLabel(r.origin)})</small>
              </span>
            </label>
          ))}
          <label className="agent-check">
            <input
              type="checkbox"
              checked={draft.use_paper_style_guide}
              onChange={(e) => setDraft({ use_paper_style_guide: e.target.checked })}
            />
            <span>
              Include paper <code>style_guide</code>
              {styleGuide ? <small> ({styleGuide})</small> : <small> (if set in scriptorium.toml)</small>}
            </span>
          </label>
        </fieldset>

        <fieldset className="agent-fieldset">
          <legend>Automatic context</legend>
          {CONTEXT_OPTIONS.map((c) => (
            <label key={c.value} className="agent-check" title={c.note}>
              <input
                type="checkbox"
                checked={draft.context.includes(c.value)}
                onChange={() => setDraft({ context: toggleItem(draft.context, c.value) })}
              />
              <span>{c.label}</span>
            </label>
          ))}
          <label
            className="agent-check"
            title="Limit Quarto context and file edits to executable blocks. Standalone scripts remain available."
          >
            <input
              type="checkbox"
              checked={draft.qmd_code_only}
              onChange={(e) => setDraft({ qmd_code_only: e.target.checked })}
            />
            <span>Only read and edit code blocks in <code>.qmd</code> files</span>
          </label>
        </fieldset>

        <fieldset className="agent-fieldset">
          <legend>Checks</legend>
          {CHECK_OPTIONS.map((c) => (
            <label key={c.value} className="agent-check" title={c.note}>
              <input
                type="checkbox"
                checked={draft.checks.includes(c.value)}
                onChange={() => setDraft({ checks: toggleItem(draft.checks, c.value) })}
              />
              <span>{c.label}</span>
            </label>
          ))}
        </fieldset>
      </div>

      <label className="agent-field">
        <span>Agent instructions (Markdown)</span>
        <textarea
          className="np-input agent-textarea"
          rows={8}
          value={draft.body}
          placeholder="Describe what this agent reads before writing, how it should work, and how it should report back."
          onChange={(e) => setDraft({ body: e.target.value })}
        />
      </label>

      <div className="env-run-buttons">
        <button className="chip-button primary" disabled={!canSave} onClick={onSave}>
          {busy ? 'Saving…' : 'Save agent'}
        </button>
        <button className="chip-button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function RuleEditor({
  state,
  busy,
  error,
  onChange,
  onSave,
  onCancel,
}: {
  state: RuleEditState
  busy: boolean
  error: string | null
  onChange: (next: RuleEditState) => void
  onSave: () => void
  onCancel: () => void
}) {
  const { draft } = state
  const setDraft = (patch: Partial<RuleDraft>): void => {
    const nextDraft = { ...draft, ...patch }
    const nextKey = !state.keyTouched && patch.name !== undefined && state.mode !== 'edit' ? slugifyKey(patch.name) : state.key
    onChange({ ...state, key: nextKey, draft: nextDraft })
  }
  const canSave = !busy && !!state.key.trim() && !!draft.name.trim()
  return (
    <div className="agent-editor" role="form" aria-label={state.mode === 'edit' ? `Edit ruleset ${state.key}` : 'New writing ruleset'}>
      <div className="agent-editor-head">
        <strong>{state.mode === 'edit' ? `Edit ruleset: ${state.key}` : state.mode === 'duplicate' ? 'Customize a copy of this ruleset' : 'New writing ruleset'}</strong>
        <span className="spacer" />
        <button className="link" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      <div className="agent-grid">
        <label className="agent-field">
          <span>Display name</span>
          <input
            className="np-input"
            autoFocus
            value={draft.name}
            placeholder="e.g. Lab Scientific Writing"
            onChange={(e) => setDraft({ name: e.target.value })}
          />
        </label>
        <label className="agent-field">
          <span>Key (filename)</span>
          <input
            className="np-input"
            value={state.key}
            disabled={state.mode === 'edit'}
            placeholder="lab-writing"
            spellCheck={false}
            onChange={(e) => onChange({ ...state, key: e.target.value, keyTouched: true })}
          />
        </label>
        <label className="agent-field">
          <span>Save in</span>
          <select
            className="np-input"
            value={state.scope}
            disabled={state.mode === 'edit'}
            onChange={(e) => onChange({ ...state, scope: e.target.value as Scope })}
          >
            <option value="personal">Personal (all papers on this computer)</option>
            <option value="paper">This paper (rules/ folder)</option>
          </select>
        </label>
      </div>
      <label className="agent-field">
        <span>Description</span>
        <input
          className="np-input"
          value={draft.description}
          placeholder="Short summary of what this ruleset enforces"
          onChange={(e) => setDraft({ description: e.target.value })}
        />
      </label>
      <label className="agent-field">
        <span>Banned phrases / AI-tell patterns (one per line, regex supported)</span>
        <textarea
          className="np-input agent-textarea small"
          rows={4}
          spellCheck={false}
          value={draft.banned_phrases}
          placeholder={'delve\ntapestry\nunderscores? the importance'}
          onChange={(e) => setDraft({ banned_phrases: e.target.value })}
        />
      </label>
      <label className="agent-field">
        <span>Writing rules (Markdown)</span>
        <textarea
          className="np-input agent-textarea"
          rows={9}
          value={draft.body}
          placeholder="## Paragraph & Sentence Structure&#10;- Open each paragraph with a clear topic sentence."
          onChange={(e) => setDraft({ body: e.target.value })}
        />
      </label>
      <div className="env-run-buttons">
        <button className="chip-button primary" disabled={!canSave} onClick={onSave}>
          {busy ? 'Saving…' : 'Save ruleset'}
        </button>
        <button className="chip-button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function PromptPreview({
  agentKey,
  compact,
  compiled,
  error,
  loading,
  onToggleCompact,
  onClose,
}: {
  agentKey: string
  compact: boolean
  compiled: CompiledAgent | null
  error: string | null
  loading: boolean
  onToggleCompact: (compact: boolean) => void
  onClose: () => void
}) {
  return (
    <div className="agent-preview" role="region" aria-label={`Compiled prompt for ${agentKey}`}>
      <div className="agent-editor-head">
        <strong>Compiled prompt: {compiled?.name ?? agentKey}</strong>
        <div className="segmented small" role="tablist" aria-label="Context budget">
          <button role="tab" aria-selected={!compact} className={!compact ? 'on' : ''} onClick={() => onToggleCompact(false)}>
            Cloud
          </button>
          <button role="tab" aria-selected={compact} className={compact ? 'on' : ''} onClick={() => onToggleCompact(true)}>
            Local (compact)
          </button>
        </div>
        <span className="spacer" />
        {compiled?.instructions && <CopyButton text={compiled.instructions} />}
        <button className="link" onClick={onClose}>
          Close preview
        </button>
      </div>
      {loading && <p className="np-hint">Compiling standing instructions for this paper…</p>}
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      {compiled && !loading && (
        <>
          <p className="np-hint">
            Guardrail: <b>{agentAccessLabel(compiled.access)}</b>
            {compiled.qmd_code_only ? ' · .qmd scope: code blocks only' : ''}
            {compiled.preferred_assistant ? ` · Default harness: ${assistantHarnessLabel(compiled.preferred_assistant)}` : ''}
            {compiled.rules.length > 0 ? ` · Rulesets: ${compiled.rules.map((r) => r.name).join(', ')}` : ''}
            {compiled.style_guide ? ` · Style guide: ${compiled.style_guide}` : ''}
          </p>
          {compiled.warnings.length > 0 && (
            <ul className="export-list journal-notes">
              {compiled.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <pre className="agent-preview-code">
            {compiled.instructions || '(No extra instructions: uses Scriptorium’s standard environment prompt only.)'}
          </pre>
        </>
      )}
    </div>
  )
}

function AgentRow({
  agent,
  active,
  busy,
  onUse,
  onPreview,
  onEdit,
  onCustomize,
  onRemove,
}: {
  agent: AgentInfo
  active: boolean
  busy: boolean
  onUse: () => void
  onPreview: () => void
  onEdit: () => void
  onCustomize: () => void
  onRemove: () => void
}) {
  const [removing, setRemoving] = useState(false)
  const removable = agent.origin !== 'shipped'
  const harness = assistantHarnessLabel(agent.preferred_assistant)
  return (
    <div className={'journal-row' + (active ? ' own' : '')} data-agent-key={agent.key}>
      <div className="journal-what">
        <div className="journal-name">
          {agent.name}
          {active && <span className="pick-state ready">active</span>}
          {agent.preferred_assistant && <span className="pick-state unknown"><ProviderLogo id={agent.preferred_assistant} size={14} />{harness}</span>}
          {agent.qmd_code_only && <span className="pick-state unknown">code blocks only</span>}
          {agent.access !== 'edit' && <span className={'agent-badge ' + agent.access}>{agentAccessLabel(agent.access)}</span>}
        </div>
        <div className="journal-note">
          <code>{agent.key}</code> · {originLabel(agent.origin)}
          {agent.rules.length > 0 ? ` · rules: ${agent.rules.join(', ')}` : ''}
        </div>
        {agent.description && <div className="journal-note">{agent.description}</div>}
        {agent.problem && <div className="journal-note wrong">{agent.problem}</div>}
      </div>
      <div className="journal-buttons">
        {removing ? (
          <>
            <button className="chip-button primary" disabled={busy} onClick={() => (setRemoving(false), onRemove())}>
              Remove it
            </button>
            <button className="chip-button" onClick={() => setRemoving(false)}>
              Keep
            </button>
          </>
        ) : (
          <>
            {!active && (
              <button className="chip-button" disabled={busy || !!agent.problem} onClick={onUse}>
                Use
              </button>
            )}
            <button className="chip-button" disabled={busy || !!agent.problem} onClick={onPreview}>
              Preview
            </button>
            {removable ? (
              <button className="chip-button" disabled={busy} onClick={onEdit}>
                Edit
              </button>
            ) : (
              <button className="chip-button" disabled={busy} title="Create an editable personal or per-paper copy of this agent" onClick={onCustomize}>
                Customize…
              </button>
            )}
            {removable && (
              <button className="chip-button" disabled={busy} onClick={() => setRemoving(true)}>
                Remove…
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function RuleRow({
  rule,
  busy,
  onEdit,
  onCustomize,
  onRemove,
}: {
  rule: AgentRuleInfo
  busy: boolean
  onEdit: () => void
  onCustomize: () => void
  onRemove: () => void
}) {
  const [removing, setRemoving] = useState(false)
  const removable = rule.origin !== 'shipped'
  return (
    <div className="journal-row" data-rule-key={rule.key}>
      <div className="journal-what">
        <div className="journal-name">{rule.name}</div>
        <div className="journal-note">
          <code>{rule.key}</code> · {originLabel(rule.origin)}
          {rule.banned_phrases.length > 0 ? ` · ${rule.banned_phrases.length} banned phrases` : ''}
        </div>
        {rule.description && <div className="journal-note">{rule.description}</div>}
        {rule.problem && <div className="journal-note wrong">{rule.problem}</div>}
      </div>
      <div className="journal-buttons">
        {removing ? (
          <>
            <button className="chip-button primary" disabled={busy} onClick={() => (setRemoving(false), onRemove())}>
              Remove it
            </button>
            <button className="chip-button" onClick={() => setRemoving(false)}>
              Keep
            </button>
          </>
        ) : (
          <>
            {removable ? (
              <button className="chip-button" disabled={busy} onClick={onEdit}>
                Edit
              </button>
            ) : (
              <button className="chip-button" disabled={busy} title="Create an editable personal or per-paper copy of this ruleset" onClick={onCustomize}>
                Customize…
              </button>
            )}
            {removable && (
              <button className="chip-button" disabled={busy} onClick={() => setRemoving(true)}>
                Remove…
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export function AgentsDialog() {
  const open = useStore((s) => s.agentsDialogOpen)
  const list = useStore((s) => s.agents)
  const activeKey = useStore((s) => s.assist?.agent ?? 'general')
  const platform = useStore((s) => s.platform)
  const box = useDialogFocus(open)

  const [tab, setTab] = useState<Tab>('agents')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [agentEdit, setAgentEdit] = useState<AgentEditState | null>(null)
  const [ruleEdit, setRuleEdit] = useState<RuleEditState | null>(null)
  const [preview, setPreview] = useState<{ key: string; compact: boolean; compiled: CompiledAgent | null; error: string | null; loading: boolean } | null>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      closeAgentsDialog()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  if (!open) return null

  const openPreview = async (key: string, compact = false): Promise<void> => {
    setPreview({ key, compact, compiled: null, error: null, loading: true })
    const res = await previewCompiledAgent(key, compact)
    setPreview({ key, compact, compiled: res.compiled ?? null, error: res.error ?? null, loading: false })
  }

  const handleSaveAgent = async (): Promise<void> => {
    if (!agentEdit) return
    setBusy(true)
    setError(null)
    const content = buildAgentMarkdown(agentEdit.draft)
    const problem = await saveCustomAgent({
      key: agentEdit.key.trim(),
      scope: agentEdit.scope,
      content,
      replace: agentEdit.mode === 'edit',
    })
    setBusy(false)
    if (problem) setError(problem)
    else setAgentEdit(null)
  }

  const handleRemoveAgent = async (agent: AgentInfo): Promise<void> => {
    if (agent.origin === 'shipped') return
    setBusy(true)
    setError(null)
    const problem = await removeCustomAgent(agent.key, agent.origin)
    setBusy(false)
    if (problem) setError(problem)
    else if (activeKey === agent.key) void chooseAgent('general')
  }

  const handleSaveRule = async (): Promise<void> => {
    if (!ruleEdit) return
    setBusy(true)
    setError(null)
    const content = buildRuleMarkdown(ruleEdit.draft)
    const problem = await saveCustomRule({
      key: ruleEdit.key.trim(),
      scope: ruleEdit.scope,
      content,
      replace: ruleEdit.mode === 'edit',
    })
    setBusy(false)
    if (problem) setError(problem)
    else setRuleEdit(null)
  }

  const handleRemoveRule = async (rule: AgentRuleInfo): Promise<void> => {
    if (rule.origin === 'shipped') return
    setBusy(true)
    setError(null)
    const problem = await removeCustomRule(rule.key, rule.origin)
    setBusy(false)
    if (problem) setError(problem)
  }

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && closeAgentsDialog()}>
      <div className="dialog wide agents-dialog" role="dialog" aria-label="Writing agents and rules" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>Writing agents &amp; rules</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={closeAgentsDialog}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          <div className="agents-toolbar">
            <div className="segmented" role="tablist" aria-label="Agents or rulesets">
              <button role="tab" aria-selected={tab === 'agents'} className={tab === 'agents' ? 'on' : ''} onClick={() => (setTab('agents'), setError(null))}>
                Agents{list ? ` (${list.agents.length})` : ''}
              </button>
              <button role="tab" aria-selected={tab === 'rules'} className={tab === 'rules' ? 'on' : ''} onClick={() => (setTab('rules'), setError(null))}>
                Writing rulesets{list ? ` (${list.rules.length})` : ''}
              </button>
            </div>
            <span className="spacer" />
            {tab === 'agents' ? (
              <button
                className="chip-button primary"
                disabled={busy}
                onClick={() => {
                  setError(null)
                  setPreview(null)
                  setAgentEdit({ mode: 'new', key: '', keyTouched: false, scope: 'personal', draft: draftFromAgent(null) })
                }}
              >
                New agent…
              </button>
            ) : (
              <button
                className="chip-button primary"
                disabled={busy}
                onClick={() => {
                  setError(null)
                  setRuleEdit({ mode: 'new', key: '', keyTouched: false, scope: 'personal', draft: draftFromRule(null) })
                }}
              >
                New ruleset…
              </button>
            )}
          </div>

          {error && !agentEdit && !ruleEdit && (
            <div className="dialog-error" role="alert">
              {error}
            </div>
          )}

          {!list ? (
            <p className="dialog-text">Loading agents and writing rules…</p>
          ) : tab === 'agents' ? (
            <>
              {agentEdit && (
                <AgentEditor
                  state={agentEdit}
                  rules={list.rules}
                  styleGuide={list.style_guide}
                  busy={busy}
                  error={error}
                  onChange={setAgentEdit}
                  onSave={() => void handleSaveAgent()}
                  onCancel={() => (setAgentEdit(null), setError(null))}
                />
              )}
              {preview && (
                <PromptPreview
                  agentKey={preview.key}
                  compact={preview.compact}
                  compiled={preview.compiled}
                  error={preview.error}
                  loading={preview.loading}
                  onToggleCompact={(compact) => void openPreview(preview.key, compact)}
                  onClose={() => setPreview(null)}
                />
              )}
              <p className="dialog-text">
                Every Scriptorium agent works on any linked model (Claude, ChatGPT, Gemini, or local Ollama). Guardrails are enforced by Scriptorium regardless of model.
              </p>
              <div className="journal-list">
                {list.agents.map((agent) => (
                  <AgentRow
                    key={agent.key}
                    agent={agent}
                    active={agent.key === activeKey}
                    busy={busy}
                    onUse={() => void chooseAgent(agent.key)}
                    onPreview={() => void openPreview(agent.key, false)}
                    onEdit={() => {
                      setError(null)
                      setPreview(null)
                      setAgentEdit({
                        mode: 'edit',
                        key: agent.key,
                        keyTouched: true,
                        scope: agent.origin === 'paper' ? 'paper' : 'personal',
                        draft: draftFromAgent(agent),
                      })
                    }}
                    onCustomize={() => {
                      setError(null)
                      setPreview(null)
                      const copyName = `${agent.name} (Custom)`
                      setAgentEdit({
                        mode: 'duplicate',
                        key: `${agent.key}-custom`,
                        keyTouched: false,
                        scope: 'personal',
                        draft: { ...draftFromAgent(agent), name: copyName },
                      })
                    }}
                    onRemove={() => void handleRemoveAgent(agent)}
                  />
                ))}
              </div>
              <p className="np-hint journal-folder">
                Personal agents live in {homePath(list.folders.personal, platform)}. Per-paper agents live in <code>agents/</code> inside this repository and override personal or built-in agents of the same key.
              </p>
            </>
          ) : (
            <>
              {ruleEdit && (
                <RuleEditor
                  state={ruleEdit}
                  busy={busy}
                  error={error}
                  onChange={setRuleEdit}
                  onSave={() => void handleSaveRule()}
                  onCancel={() => (setRuleEdit(null), setError(null))}
                />
              )}
              <p className="dialog-text">
                Rulesets are reusable scientific writing guides attached to one or more agents. Overriding <code>scientific-writing</code> in personal or paper scope updates every built-in writing agent automatically.
              </p>
              <div className="journal-list">
                {list.rules.map((rule) => (
                  <RuleRow
                    key={rule.key}
                    rule={rule}
                    busy={busy}
                    onEdit={() => {
                      setError(null)
                      setRuleEdit({
                        mode: 'edit',
                        key: rule.key,
                        keyTouched: true,
                        scope: rule.origin === 'paper' ? 'paper' : 'personal',
                        draft: draftFromRule(rule),
                      })
                    }}
                    onCustomize={() => {
                      setError(null)
                      setRuleEdit({
                        mode: 'duplicate',
                        key: rule.key,
                        keyTouched: true,
                        scope: 'personal',
                        draft: draftFromRule(rule),
                      })
                    }}
                    onRemove={() => void handleRemoveRule(rule)}
                  />
                ))}
              </div>
              <p className="np-hint journal-folder">
                Personal rulesets live in {homePath(list.rules_folders.personal, platform)}. Per-paper rulesets live in <code>rules/</code> inside this repository.
              </p>
            </>
          )}
        </div>
        <footer className="dialog-foot">
          <span className="spacer" />
          <button className="button primary" onClick={closeAgentsDialog}>
            Done
          </button>
        </footer>
      </div>
    </div>
  )
}
