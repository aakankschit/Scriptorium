import { useEffect, useRef, type RefObject } from 'react'

/**
 * A dialog takes the keyboard when it opens, so that nothing typed while it is open reaches the editor
 * behind it. The dialog's own box is focused (it is drawn with tabIndex -1), unless a field inside it
 * already has the keyboard (one drawn with autoFocus keeps it). When the dialog closes, the keyboard goes
 * back to where it was, if that is still there and nothing else has taken it since.
 *
 * `open` is whether the dialog is showing: a dialog that is always mounted and draws nothing while closed
 * takes the keyboard each time it opens. Give the returned ref to the dialog's box.
 */
export function useDialogFocus(open: boolean): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null)
  // kept in a ref, not in the effect: React's strict mode runs the effect twice, and the second run finds
  // the keyboard already in the dialog
  const before = useRef<Element | null>(null)
  useEffect(() => {
    const dialog = box.current
    if (!open || !dialog) {
      before.current = null
      return
    }
    if (!dialog.contains(document.activeElement)) {
      before.current = document.activeElement
      dialog.focus()
    }
    return () => {
      // by now the dialog is gone, and the keyboard with it, unless another dialog has taken it
      const back = before.current
      const now = document.activeElement
      if (back instanceof HTMLElement && back.isConnected && (!now || now === document.body)) back.focus()
    }
  }, [open])
  return box
}
