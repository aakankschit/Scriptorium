import type { ReviewInspect, ReviewIntakeResult, ReviewRound } from '@shared/types'

export interface ReviewFields {
  coauthor: string
  reviewer: string
  initials: string
  round: string
}

type ReviewEdits = Partial<ReviewFields>

/** A single path may contain spaces. Quote paths that contain a list separator. */
export function splitReviewPaths(value: string): string[] {
  const entries = /(?:^|[,\r\n])\s*(?:"((?:[^"]|"")*)"|'((?:[^']|'')*)'|([^,\r\n]+))(?=\s*(?:[,\r\n]|$))/g
  return [...value.matchAll(entries)]
    .map(([, double, single, bare]) => double?.replaceAll('""', '"') ?? single?.replaceAll("''", "'") ?? bare.trim())
    .filter(Boolean)
}

export function reviewPathText(paths: string[]): string {
  return paths.map((path) => /[,\r\n"']/.test(path) || path !== path.trim() ? `"${path.replaceAll('"', '""')}"` : path).join(', ')
}

export function reviewInspectPayload(paths: string[]): { paths: string[] } {
  return { paths }
}

function initialsOf(name: string): string {
  const capitals = name.split(/[\s.]+/).filter((part) => /^\p{Lu}/u.test(part))
  return (capitals.length > 1 ? capitals[0][0] + capitals[capitals.length - 1][0] : name.slice(0, 2)).toUpperCase()
}

export function reviewFields(inspection: ReviewInspect, edits: ReviewEdits): ReviewFields {
  const { suggested, coauthors } = inspection
  const person = coauthors.find((c) => c.initials === suggested.from_initials)
  return { coauthor: person?.initials ?? '', reviewer: suggested.reviewer, initials: suggested.initials, round: '', ...edits }
}

export function editReviewFields(inspection: ReviewInspect, edits: ReviewEdits, key: keyof ReviewFields, value: string): ReviewEdits {
  const fields = reviewFields(inspection, edits)
  if (key === 'coauthor') {
    const person = inspection.coauthors.find((c) => c.initials === value)
    return { coauthor: value, reviewer: person?.name ?? '', initials: person?.initials ?? '' }
  }
  if (key === 'reviewer') {
    const customInitials = !fields.coauthor && edits.initials !== undefined && edits.initials !== initialsOf(fields.reviewer.trim())
    return { ...edits, coauthor: '', reviewer: value, initials: customInitials ? fields.initials : initialsOf(value.trim()) }
  }
  if (key === 'initials') return { ...edits, coauthor: '', reviewer: fields.reviewer, initials: value.toUpperCase() }
  return { ...edits, round: value }
}

export function nextReviewRound(initials: string, rounds: ReviewRound[]): number {
  return rounds.reduce((n, r) => r.prefix === `${initials}${r.round}` ? Math.max(n, (r.round ?? 0) + 1) : n, 1)
}

export function reviewTarget(inspection: ReviewInspect, fields: ReviewFields, rounds: ReviewRound[]) {
  const { suggested } = inspection
  const reviewer = fields.reviewer.trim()
  const initials = fields.initials.trim().toUpperCase()
  const sameInitials = initials === suggested.initials
  const next = nextReviewRound(initials, rounds)
  const defaultRound = sameInitials ? (suggested.exists ? suggested.round : Math.max(next, suggested.round)) : next
  const round = fields.round.trim() ? Number(fields.round) : defaultRound
  const valid = !!reviewer && !!initials && !/[\\/\p{Cc}]/u.test(initials) && Number.isSafeInteger(round) && round > 0
  const prefix = `${initials}${round}`
  const existing = rounds.find((r) => r.prefix === prefix)
  if (existing || (suggested.exists && prefix === suggested.prefix)) {
    return { round, prefix, folder: existing?.folder ?? suggested.folder, exists: true, valid, defaultRound }
  }
  if (prefix === suggested.prefix && reviewer === suggested.reviewer) {
    return { round, prefix, folder: suggested.folder, exists: false, valid, defaultRound }
  }
  const last = (reviewer.split(/\s+/).at(-1) ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  const base = `${suggested.received}_${(last.match(/[a-z0-9]+/g) ?? []).join('-')}`
  const occupied = new Set(rounds.map((r) => r.folder))
  const dated = occupied.has(base) ? `${base}-r${round}` : base
  let folder = dated
  for (let n = 2; occupied.has(folder); n++) folder = `${dated}-${n}`
  return { round, prefix, folder, exists: false, valid, defaultRound }
}

export function reviewIntakePayload(inspection: ReviewInspect, fields: ReviewFields, round: number, force: boolean) {
  return { paths: inspection.files, from_: fields.coauthor || null, reviewer: fields.reviewer.trim(), initials: fields.initials.trim(), round, force }
}

function count(n: number, name: string, plural = `${name}s`): string {
  return `${n} ${n === 1 ? name : plural}`
}

export function inspectionSummary(review: ReviewInspect): string {
  const details = review.source === 'pdf' ? ['Annotated PDF', count(review.pages ?? 0, 'page')] : ['Word', count(review.files.length, 'file')]
  details.push(count(review.comments, 'comment'))
  if (review.source === 'docx') details.push(count(review.suggestions, 'suggestion'))
  if (review.diff_pdf) details.push('diff PDF (struck text ignored)')
  return details.join(' · ')
}

export function inspectionVersion(review: ReviewInspect): string {
  const sha = review.commit?.slice(0, 7)
  if (!sha) return 'No send stamp found — comments will anchor against your current files.'
  if (review.dirty) return `Draft ${sha} was built with uncommitted edits. Comments will anchor against your current files.`
  if (!review.commit_known) return `Draft ${sha} is missing from this paper’s history. Comments will anchor against your current files.`
  return `Matched draft ${sha}${review.sent ? ` sent to ${review.sent.to.join(', ')}` : ''}.`
}

export function intakeNotice(result: ReviewIntakeResult): string {
  const details = [`${result.anchored} anchored`]
  if (result.needs_review) details.push(`${result.needs_review} need a location check`)
  if (result.duplicates) details.push(count(result.duplicates, 'duplicate'))
  return `Imported ${count(result.total, 'comment')} as ${result.prefix} (${details.join(', ')}).`
}
