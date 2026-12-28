import { describe, expect, it } from 'vitest'
import { commentMode, groupMarkers, type Bubble, type Marker } from '../src/renderer/src/lib/commentRail'

describe('groupMarkers', () => {
  it('has no bubbles when there are no marks', () => {
    expect(groupMarkers([], null)).toEqual([])
  })

  it('measures 24px from the first mark, including across zero, without rounding', () => {
    const markers: readonly Marker[] = Object.freeze([
      Object.freeze({ id: 'c', top: 21.5 }),
      Object.freeze({ id: 'b', top: 21.25 }),
      Object.freeze({ id: 'a', top: -2.5 }),
      Object.freeze({ id: 'e', top: 45.5 }),
      Object.freeze({ id: 'd', top: 36 }),
    ])
    expect(groupMarkers(markers, null)).toEqual([
      { top: -2.5, ids: ['a', 'b'] },
      { top: 21.5, ids: ['c', 'd'] },
      { top: 45.5, ids: ['e'] },
    ])
  })

  it('promotes only the selected ID, keeping ties stable and the bubble anchored', () => {
    const markers = [
      { id: 'z', top: 52 },
      { id: 'early', top: 1 },
      { id: 'a', top: 52 },
      { id: 'selected', top: 66 },
      { id: 'first', top: 50 },
      { id: 'last', top: 73 },
    ]
    const ordinary: Bubble[] = [
      { top: 1, ids: ['early'] },
      { top: 50, ids: ['first', 'z', 'a', 'selected', 'last'] },
    ]
    expect(groupMarkers(markers, 'missing')).toEqual(ordinary)
    expect(groupMarkers(markers, 'selected')).toEqual([
      { top: 1, ids: ['early'] },
      { top: 50, ids: ['selected', 'first', 'z', 'a', 'last'] },
    ])
    expect(groupMarkers(markers, null)).toEqual(ordinary)
  })
})

describe('commentMode', () => {
  const layout = Object.freeze({
    marginOpen: true, marginWidth: 320,
    sidebarOpen: false, sidebarWidth: 260,
    dockOpen: false, dockWidth: 500,
    chatOpen: false, chatWidth: 400,
  })

  it('keeps the margin closed even when explicitly revealed', () => {
    const closed = { ...layout, marginOpen: false }
    expect(commentMode(closed, 1200, false)).toBe('hidden')
    expect(commentMode(closed, 1200, true)).toBe('hidden')
  })

  it.each([undefined, false, true])('starts minimized regardless of legacy marginMinimized=%s', (marginMinimized) => {
    const prefs = Object.freeze({ ...layout, marginMinimized })
    expect(commentMode(prefs, 3000, false)).toBe('rail')
    expect(commentMode(prefs, 1200, true)).toBe('inline')
    expect(commentMode(prefs, 600, true)).toBe('drawer')
    expect(commentMode(prefs, 600, false)).toBe('rail')
    expect(commentMode(prefs, 1200, false)).toBe('rail')
  })

  // Each open pane, including the margin itself, has a one-pixel divider.
  const allOpen = { sidebarOpen: true, dockOpen: true, chatOpen: true }
  it.each([
    { name: 'only the margin', panes: {}, minimum: 801 },
    { name: 'capped sidebar', panes: { sidebarOpen: true }, minimum: 987 },
    { name: 'capped dock', panes: { dockOpen: true }, minimum: 1137 },
    { name: 'capped chat', panes: { chatOpen: true }, minimum: 1082 },
    { name: 'all neighbors capped', panes: allOpen, minimum: 1604 },
    {
      name: 'smaller neighbors and a wider margin',
      panes: { ...allOpen, sidebarWidth: 160, dockWidth: 300, chatWidth: 250, marginWidth: 380 },
      minimum: 1574,
    },
  ])('preserves 480px of editor space with $name', ({ panes, minimum }) => {
    const prefs = Object.freeze({ ...layout, ...panes })
    expect(commentMode(prefs, minimum - 1, false)).toBe('rail')
    expect(commentMode(prefs, minimum - 1, true)).toBe('drawer')
    expect(commentMode(prefs, minimum, false)).toBe('rail')
    expect(commentMode(prefs, minimum, true)).toBe('inline')
  })
})
