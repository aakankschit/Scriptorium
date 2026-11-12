import { useMemo, useState } from 'react'
import { openFile } from '../actions'
import { fuzzyScore } from '../lib/fuzzy'
import { allFiles, set, useStore } from '../store'

export function QuickOpen() {
  const info = useStore((s) => s.info)
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState(0)
  const files = useMemo(() => [...new Set(allFiles(info))], [info])
  const matches = useMemo(() => {
    if (!query.trim()) return files
    return files
      .map((path) => ({ path, score: fuzzyScore(query.trim(), path) }))
      .filter((m) => m.score >= 0)
      .sort((a, b) => a.score - b.score)
      .map((m) => m.path)
  }, [files, query])
  const close = (): void => set({ quickOpen: false })
  const choose = (path: string | undefined): void => {
    close()
    if (path) void openFile(path)
  }
  return (
    <div className="overlay" onMouseDown={close}>
      <div className="palette" role="dialog" aria-label="Go to file" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          placeholder="Go to file…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setPicked(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close()
            else if (e.key === 'Enter') choose(matches[picked])
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setPicked((p) => Math.min(p + 1, matches.length - 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setPicked((p) => Math.max(p - 1, 0))
            }
          }}
        />
        <ul role="listbox">
          {matches.map((path, i) => (
            <li
              key={path}
              role="option"
              aria-selected={i === picked}
              className={i === picked ? 'picked' : ''}
              onMouseEnter={() => setPicked(i)}
              onClick={() => choose(path)}
            >
              {path}
            </li>
          ))}
          {!matches.length && <li className="none">No file matches.</li>}
        </ul>
      </div>
    </div>
  )
}
