import type { Layout } from '@shared/types'

export interface Marker {
  id: string
  top: number
}

export interface Bubble {
  ids: string[]
  top: number
}

const BUBBLE_HEIGHT = 24

/** Keep each bubble anchored to its first line, even when a later line is selected. */
export function groupMarkers(markers: readonly Marker[], selected: string | null): Bubble[] {
  const bubbles: Bubble[] = []
  for (const { id, top } of markers.toSorted((a, b) => a.top - b.top)) {
    const last = bubbles.at(-1)
    if (!last || top - last.top >= BUBBLE_HEIGHT) {
      bubbles.push({ ids: [id], top })
    } else if (id === selected) {
      last.ids.unshift(id)
    } else {
      last.ids.push(id)
    }
  }
  return bubbles
}

type CommentLayout = Pick<
  Layout,
  'sidebarOpen' | 'sidebarWidth' | 'dockOpen' | 'dockWidth' | 'chatOpen' | 'chatWidth' | 'marginOpen' | 'marginWidth'
>

export function commentMode(
  layout: CommentLayout,
  viewport: number,
  revealed: boolean
): 'hidden' | 'rail' | 'drawer' | 'inline' {
  if (!layout.marginOpen) return 'hidden'
  if (!revealed) return 'rail'
  return viewport >= reservedWidth(layout) + layout.marginWidth ? 'inline' : 'drawer'
}

/** Reserve 480px for writing and one pixel for each open pane's divider. */
export function reservedWidth(layout: CommentLayout): number {
  let required = 480 + 1
  if (layout.sidebarOpen) required += Math.min(layout.sidebarWidth, 185) + 1
  if (layout.dockOpen) required += Math.min(layout.dockWidth, 335) + 1
  if (layout.chatOpen) required += Math.min(layout.chatWidth, 280) + 1
  return required
}
