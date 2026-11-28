import { useEffect, useState } from 'react'
import { terminalName } from '../lib/platform'
import { useStore } from '../store'

export function CopyButton({ text }: { text: string }) {
  const platform = useStore((s) => s.platform)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <button className="chip-button" title={`Copy the command, to paste into ${terminalName(platform)}`} onClick={() => void window.api.copy(text).then(() => setCopied(true))}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}
