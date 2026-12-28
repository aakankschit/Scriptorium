/** Markdown as Claude writes it, turned into React elements: no HTML is ever
 * taken from the text, so nothing in a reply can run or load anything. */

import { Fragment, type ReactNode } from 'react'
import { blocks } from './markdownBlocks'

const SAFE_LINK = /^(https?:\/\/|mailto:)/i

/** The marks inside a line: `code`, **bold**, *italic*, [links](https://…). */
export function inline(text: string, key = ''): ReactNode[] {
  const out: ReactNode[] = []
  const pattern = /(`+)([^`]|[^`].*?[^`])\1(?!`)|\*\*([^*]+?)\*\*|(?<![\w*])\*([^*\s][^*]*?)\*(?![\w*])|(?<![\w_])_([^_\s][^_]*?)_(?![\w_])|\[([^\]]+)\]\(([^)\s]+)\)/g
  let last = 0
  let n = 0
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const k = `${key}-${n++}`
    if (m[1]) out.push(<code key={k}>{m[2]}</code>)
    else if (m[3] !== undefined) out.push(<strong key={k}>{inline(m[3], k)}</strong>)
    else if (m[4] !== undefined || m[5] !== undefined) out.push(<em key={k}>{inline(m[4] ?? m[5], k)}</em>)
    else if (SAFE_LINK.test(m[7])) {
      out.push(
        <a key={k} href={m[7]} onClick={(e) => (e.preventDefault(), window.open(m[7]))}>
          {inline(m[6], k)}
        </a>,
      )
    } else out.push(m[0])
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function Markdown({ text, codeAction }: { text: string; codeAction?: (block: { lang: string; text: string }) => ReactNode }) {
  return (
    <div className="md">
      {blocks(text).map((block, i): ReactNode => {
        const key = 'b' + i
        switch (block.kind) {
          case 'code':
            return (
              <Fragment key={key}>
                <pre data-lang={block.lang || undefined}><code>{block.text}</code></pre>
                {block.lang && !block.incomplete && codeAction?.(block)}
              </Fragment>
            )
          case 'heading': {
            const Tag = ('h' + Math.min(6, block.level + 2)) as 'h3' | 'h4' | 'h5' | 'h6'
            return <Tag key={key}>{inline(block.text, key)}</Tag>
          }
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul'
            return (
              <Tag key={key}>
                {block.items.map((item, n) => (
                  <li key={n}>{inline(item, key + n)}</li>
                ))}
              </Tag>
            )
          }
          case 'quote':
            return <blockquote key={key}>{inline(block.text, key)}</blockquote>
          case 'rule':
            return <hr key={key} />
          case 'table':
            return (
              <div key={key} className="md-table">
                <table>
                  <thead>
                    <tr>
                      {block.head.map((cell, n) => (
                        <th key={n}>{inline(cell, key + 'h' + n)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, r) => (
                      <tr key={r}>
                        {row.map((cell, n) => (
                          <td key={n}>{inline(cell, `${key}r${r}c${n}`)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          case 'para':
            return <p key={key}>{inline(block.text, key)}</p>
        }
      })}
    </div>
  )
}
