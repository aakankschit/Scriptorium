export interface ReturnedRound {
  round: string
  comments: number
}

export interface SendPerson {
  initials: string
  name: string
  email: string
  last: { id: string; date: string; short: string; dirty: boolean; tag: string | null; note: string } | null
  rounds: ReturnedRound[]
  earlier: { id: string; rounds: ReturnedRound[] }[]
  unmatched: ReturnedRound[]
}

export function lastVersion(person: SendPerson): string {
  const last = person.last
  if (!last) return 'No version sent yet'
  const version = last.tag || last.short + (last.dirty ? '+dirty' : '')
  return [last.date, version, last.note].filter(Boolean).join(' · ')
}

export function sendOptions(recipients: string[], withoutDiff: string[], note: string, word: boolean, google: boolean, share: boolean) {
  return {
    recipients: recipients.map((initials) => ({ initials, diff: !withoutDiff.includes(initials) })),
    formats: ['pdf', ...(word ? ['docx'] : []), ...(google ? ['gdoc'] : [])],
    note,
    share: google && share,
  }
}
