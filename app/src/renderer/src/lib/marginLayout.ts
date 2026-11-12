/** Placing comment cards beside the lines they belong to. */

export interface CardBox {
  id: string
  /** Where the card's line is, from the top of the document. */
  top: number
  height: number
}

/**
 * The top of each card. A card sits level with its line unless the one above
 * is in the way, in which case it goes just under it. The selected card always
 * sits level with its line: the cards above it move up to make room, and the
 * ones below move down.
 */
export function layoutCards(cards: CardBox[], gap: number, selected?: string | null): Record<string, number> {
  const order = cards.map((card, index) => ({ card, index })).sort((a, b) => a.card.top - b.card.top || a.index - b.index)
  const boxes = order.map((o) => o.card)
  const tops = new Array<number>(boxes.length)
  const pinned = selected ? boxes.findIndex((b) => b.id === selected) : -1
  const start = pinned >= 0 ? pinned : 0
  if (boxes.length) tops[start] = boxes[start].top
  for (let i = start + 1; i < boxes.length; i++) {
    tops[i] = Math.max(boxes[i].top, tops[i - 1] + boxes[i - 1].height + gap)
  }
  for (let i = start - 1; i >= 0; i--) {
    tops[i] = Math.min(boxes[i].top, tops[i + 1] - boxes[i].height - gap)
  }
  return Object.fromEntries(boxes.map((b, i) => [b.id, tops[i]]))
}
