import { describe, expect, it } from 'vitest'
import type { ReviewInspect, ReviewIntakeResult, ReviewRound } from '../src/shared/types'
import {
  editReviewFields, inspectionSummary, inspectionVersion, intakeNotice, reviewFields, reviewInspectPayload,
  reviewIntakePayload, reviewPathText, reviewTarget, splitReviewPaths,
} from '../src/renderer/src/intake'

const inspected: ReviewInspect = {
  source: 'pdf', files: ['/tmp/returned.pdf'], pages: 5, annotations: 3, comments: 3, suggestions: 0,
  authors: ['Willem Jespers'], diff_pdf: false, commit: '1234567890', dirty: false, commit_known: true,
  sent: { id: '2026-11-15', to: ['WJ'] },
  coauthors: [{ initials: 'WJ', name: 'Willem Jespers', email: null }, { initials: 'DM', name: 'David L. Mobley', email: 'dm@example.org' }],
  suggested: { from_initials: 'WJ', reviewer: 'Willem Jespers', initials: 'WJ', round: 1, prefix: 'WJ1', folder: '2026-11-28_jespers', received: '2026-11-28', exists: false },
}

const prior: ReviewRound = {
  prefix: 'DM2', reviewer: 'David L. Mobley', round: 2, received: '2026-11-28', source: 'docx',
  folder: '2026-11-28_mobley', total: 1, counts: { open: 1 }, open: 1,
}

describe('review paths', () => {
  it('splits comma and newline lists while preserving quoted separators and spaces', () => {
    expect(splitReviewPaths(`  /tmp/a copy.pdf, '/tmp/comments, revised.docx'\r\n"/tmp/supplement.docx" `)).toEqual([
      '/tmp/a copy.pdf', '/tmp/comments, revised.docx', '/tmp/supplement.docx',
    ])
    expect(splitReviewPaths(', , \n ')).toEqual([])
    expect(splitReviewPaths("/tmp/Jespers's PDF.pdf")).toEqual(["/tmp/Jespers's PDF.pdf"])
  })

  it('round-trips paths from the native chooser and preserves hyphens and backslashes', () => {
    const paths = ['/tmp/a copy, returned.docx', '/tmp/with "quotes".docx', 'C:\\Users\\Last-Name\\return.docx']
    expect(splitReviewPaths(reviewPathText(paths))).toEqual(paths)
    expect(reviewInspectPayload(paths)).toEqual({ paths })
  })
})

describe('review fields', () => {
  it('starts with the detected reviewer and fills both fields when a coauthor is selected', () => {
    expect(reviewFields(inspected, {})).toEqual({ coauthor: 'WJ', reviewer: 'Willem Jespers', initials: 'WJ', round: '' })
    const edits = editReviewFields(inspected, {}, 'coauthor', 'DM')
    const fields = reviewFields(inspected, edits)
    expect(fields).toEqual({ coauthor: 'DM', reviewer: 'David L. Mobley', initials: 'DM', round: '' })
    const target = reviewTarget(inspected, fields, [prior])
    expect(target).toMatchObject({ prefix: 'DM3', folder: '2026-11-28_mobley-r3', exists: false, valid: true })
    expect(reviewIntakePayload(inspected, fields, target.round, false)).toEqual({
      paths: inspected.files, from_: 'DM', reviewer: 'David L. Mobley', initials: 'DM', round: 3, force: false,
    })
  })

  it('keeps manually set initials when the reviewer changes and previews an explicit round', () => {
    let edits = editReviewFields(inspected, {}, 'reviewer', 'A B. Cohen')
    expect(reviewFields(inspected, edits)).toMatchObject({ coauthor: '', reviewer: 'A B. Cohen', initials: 'AC' })
    edits = editReviewFields(inspected, edits, 'initials', 'cz')
    edits = editReviewFields(inspected, edits, 'reviewer', 'Ariana Cohen')
    edits = editReviewFields(inspected, edits, 'round', '4')
    const fields = reviewFields(inspected, edits)
    expect(fields).toMatchObject({ coauthor: '', reviewer: 'Ariana Cohen', initials: 'CZ', round: '4' })
    expect(reviewTarget(inspected, fields, [])).toMatchObject({ prefix: 'CZ4', folder: '2026-11-28_cohen', exists: false })
    expect(reviewTarget(inspected, { ...fields, round: '-4' }, []).valid).toBe(false)
  })

  it('uses the existing folder when the intended prefix is already in the ledger', () => {
    const fields = { coauthor: 'DM', reviewer: 'David Mobley', initials: 'DM', round: '2' }
    expect(reviewTarget(inspected, fields, [{ ...prior, folder: 'earlier-round' }])).toMatchObject({
      prefix: 'DM2', folder: 'earlier-round', exists: true,
    })
    const imported = { ...inspected, suggested: { ...inspected.suggested, exists: true } }
    expect(reviewTarget(imported, reviewFields(imported, {}), [])).toMatchObject({ prefix: 'WJ1', exists: true })
  })
})

describe('review summaries', () => {
  it('shows the counts, diff mode, and whether the draft can be matched', () => {
    expect(inspectionSummary(inspected)).toBe('Annotated PDF · 5 pages · 3 comments')
    expect(inspectionSummary({ ...inspected, diff_pdf: true })).toContain('diff PDF (struck text ignored)')
    expect(inspectionSummary({ ...inspected, source: 'docx', files: ['ms.docx', 'SI.docx'], pages: null, comments: 1, suggestions: 2 })).toBe(
      'Word · 2 files · 1 comment · 2 suggestions',
    )
    expect(inspectionVersion(inspected)).toBe('Matched draft 1234567 sent to WJ.')
    expect(inspectionVersion({ ...inspected, commit: null })).toMatch(/No send stamp found .+ against your current files/)
    expect(inspectionVersion({ ...inspected, commit_known: false })).toContain('missing from this paper’s history')
    expect(inspectionVersion({ ...inspected, dirty: true })).toContain('against your current files')
  })

  it('formats an import notice with the number placed and the outstanding checks', () => {
    const imported: ReviewIntakeResult = {
      prefix: 'WJ1', folder: '2026-11-28_jespers', reviewer: 'Willem Jespers', initials: 'WJ', round: 1,
      source: 'pdf', total: 3, anchored: 3, needs_review: 0, duplicates: 0, diff_pdf: false, sent: null, output: '',
    }
    expect(intakeNotice(imported)).toBe('Imported 3 comments as WJ1 (3 anchored).')
    expect(intakeNotice({ ...imported, anchored: 1, needs_review: 1, duplicates: 1 })).toBe(
      'Imported 3 comments as WJ1 (1 anchored, 1 need a location check, 1 duplicate).',
    )
  })
})
