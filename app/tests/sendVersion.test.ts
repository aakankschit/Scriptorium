import { describe, expect, it } from 'vitest'
import { lastVersion, sendOptions, type SendPerson } from '../src/renderer/src/lib/sendVersion'

describe('Send a Version', () => {
  it('includes only selected recipients and applies their own diff choices', () => {
    expect(sendOptions(['WJ', 'AS'], ['AS', 'DM'], 'Second draft', true, true, false)).toEqual({
      recipients: [
        { initials: 'WJ', diff: true },
        { initials: 'AS', diff: false },
      ],
      formats: ['pdf', 'docx', 'gdoc'],
      share: false,
      note: 'Second draft',
    })
  })

  it('requires Google Docs for email sharing and always keeps the PDF', () => {
    expect(sendOptions(['WJ'], [], '', false, false, true)).toMatchObject({ formats: ['pdf'], share: false })
    expect(sendOptions(['WJ'], [], '', false, true, true)).toMatchObject({ formats: ['pdf', 'gdoc'], share: true })
  })
})

describe('Who Has What', () => {
  const person: SendPerson = { initials: 'WJ', name: 'Willem Jespers', email: '', last: null, rounds: [], earlier: [], unmatched: [] }
  it('shows an unsent coauthor, a tagged version, and an untagged dirty copy', () => {
    expect(lastVersion(person)).toBe('No version sent yet')
    const last = { id: '2026-12-04', date: '2026-12-04', short: 'abc123', dirty: false, tag: 'sent/v3', note: 'Third draft' }
    expect(lastVersion({ ...person, last })).toBe('2026-12-04 · sent/v3 · Third draft')
    expect(lastVersion({ ...person, last: { ...last, tag: null, dirty: true, note: '' } })).toBe('2026-12-04 · abc123+dirty')
  })
})
