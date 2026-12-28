/** Pure helpers for deterministic writing check summaries and multi-step writing workflows. */

import type { CheckFinding, CheckReport, WorkflowStage } from '@shared/types'

export const CHECK_LABELS: Record<string, string> = {
  citations: 'citations',
  one_sentence_per_line: '1-sentence/line',
  ai_tells: 'AI tells',
  todos: 'TODOs',
  python_syntax: 'Python syntax',
  figure_cells: 'figure cells',
}

export function checkLabel(name: string): string {
  return CHECK_LABELS[name] ?? name
}

/** Compact one-line summary badges for a CheckReport. */
export function checkBadges(report: CheckReport): { check: string; label: string; count: number; ok: boolean }[] {
  return report.checks.map((check) => {
    const count = report.counts[check] ?? 0
    return { check, label: checkLabel(check), count, ok: count === 0 }
  })
}

/** Format deterministic check findings into a concise bullet list for an agent prompt. */
export function formatFindings(findings: CheckFinding[], limit = 25): string {
  const shown = findings.slice(0, limit)
  const lines = shown.map((f) => `- ${f.file}:${f.line} [${f.check}] ${f.message}`)
  if (findings.length > limit) lines.push(`- …and ${findings.length - limit} more issue(s).`)
  return lines.join('\n')
}

/** Message sent when the author clicks "Ask agent to fix" on a turn's check strip. */
export function fixChecksPrompt(report: CheckReport): string {
  return [
    'Please fix these deterministic check findings in the files you just edited (keep edits minimal and preserve intent):',
    '',
    formatFindings(report.findings),
  ].join('\n')
}

export interface WorkflowRun {
  agentKey: string
  agentName: string
  goal: string
  stages: WorkflowStage[]
  index: number
  status: 'running' | 'waiting' | 'done' | 'stopped'
  stageSummaries: Record<string, string>
  editedFiles: string[]
  checkReport: CheckReport | null
}

export function startWorkflowRun(agentKey: string, agentName: string, stages: WorkflowStage[], goal: string): WorkflowRun {
  return {
    agentKey,
    agentName,
    goal,
    stages,
    index: 0,
    status: 'running',
    stageSummaries: {},
    editedFiles: [],
    checkReport: null,
  }
}

/** Build the self-contained prompt for the workflow's current stage, carrying the author's
 * original goal, prior stage output, and any deterministic check findings. */
export function stagePrompt(run: WorkflowRun): string {
  const stage = run.stages[run.index]
  const parts: string[] = [
    `[Workflow: ${run.agentName} — Stage ${run.index + 1}/${run.stages.length}: ${stage.title}]`,
    '',
    `Author's goal: ${run.goal}`,
    '',
    `Stage instructions: ${stage.prompt}`,
  ]
  if (run.index > 0) {
    const prev = run.stages[run.index - 1]
    const summary = run.stageSummaries[prev.id]?.trim()
    if (summary) {
      const clipped = summary.length > 3500 ? summary.slice(0, 3500) + '\n…' : summary
      parts.push('', `Output from Stage ${run.index} (${prev.title}):`, clipped)
    }
  }
  if (run.checkReport && stage.checks?.length) {
    parts.push(
      '',
      run.checkReport.ok
        ? `Deterministic checks (${run.checkReport.checks.join(', ')}): all clear across ${run.checkReport.files.join(', ')}.`
        : `Deterministic check findings (${run.checkReport.findings.length} issue(s)):\n${formatFindings(run.checkReport.findings)}`,
    )
  }
  return parts.join('\n')
}
