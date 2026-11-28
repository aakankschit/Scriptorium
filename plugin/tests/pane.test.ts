import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const PDF_ROUND = {
  schema: 2,
  round: { prefix: 'WJ3', reviewer: 'Willem Jespers', initials: 'WJ', round: 3, source: 'pdf', diff: { pdf: 'diff.pdf' } },
  comments: [
    {
      id: 'WJ3.01', seq: 1, page: 12, status: 'open', kind: 'wording', type: 'Highlight',
      comment: 'Better say "A schematic overview of"', quote: 'schematic rather than benchmark data',
      anchor: { file: 'sections/_methods.qmd', line: 2 },
      current: { file: 'sections/_methods.qmd', line: 2, state: 'same' },
      response: '', links: { related: ['DM2.37'] }, crop: 'crops/WJ3.01.png', crop_size: [1400, 300], flags: [],
      diff: { page: 3, line: 12, view: 'now' },
    },
    {
      id: 'WJ3.02', seq: 2, page: 1, status: 'open', kind: 'wording', type: 'Highlight',
      comment: 'Explain abbreviation', quote: 'GMIC',
      anchor: { file: 'manuscript.qmd', line: 4 },
      current: { file: 'manuscript.qmd', line: 4, state: 'same' },
      response: '', links: {}, crop: null, crop_size: null, flags: [],
    },
    {
      id: 'WJ3.03', seq: 3, page: 14, status: 'noted', kind: 'praise', type: 'Text',
      comment: 'The build up from figure 1 to figure 4 is excellent', quote: 'Figure',
      anchor: { file: 'sections/_methods.qmd', line: 1 },
      current: { file: 'sections/_methods.qmd', line: 1, state: 'same' },
      response: '', links: {}, crop: null, crop_size: null, flags: [],
    },
  ],
}

// A round from Word: no pages; a tracked change is a suggestion
const WORD_ROUND = {
  schema: 2,
  round: { prefix: 'DM1', reviewer: 'David L. Mobley', initials: 'DM', round: 1, source: 'docx', pdf: null },
  comments: [
    {
      id: 'DM1.01', seq: 1, page: null, type: 'Suggestion', document: 'SI', status: 'open', kind: null,
      comment: '(suggested) The warmup first scores a random sample.', quote: 'The warmup scores a random sample.',
      anchor: { file: 'sections/si/_extra.qmd', line: 3 },
      current: { file: 'sections/si/_extra.qmd', line: 3, state: 'same' },
      suggestion: { old: 'The warmup scores a random sample.', new: 'The warmup first scores a random sample.' },
      response: '', links: {}, crop: null, crop_size: null, flags: [],
    },
  ],
}

const FILES: Record<string, string> = {
  'scriptorium.toml': 'root = "manuscript.qmd"\nreviews_dir = "rounds"\n\n[coauthors.XY]\nname = "X"\n',
  'manuscript.qmd': '---\ntitle: "T"\n---\nWe introduce the GMIC.\n\n{{< include sections/_methods.qmd >}}\n',
  'SI.qmd': '---\ntitle: "SI"\n---\n\n{{< include sections/si/_extra.qmd >}}\n',
  'sections/_methods.qmd': 'Figure caption.\nA schematic rather than benchmark data: beliefs.\n',
  'sections/si/_extra.qmd': '# Extra\n\nThe warmup scores a random sample.\n',
  'rounds/2026-10-02_jespers/comments.json': JSON.stringify(PDF_ROUND),
  'rounds/2026-11-08_mobley/comments.json': JSON.stringify(WORD_ROUND),
}

type Entry = { name: string; kind: 'file' | 'dir' | 'other'; size: number; mtimeMs: number; isLink: boolean }
const f = (name: string): Entry => ({ name, kind: 'file', size: 1, mtimeMs: 1, isLink: false })
const d = (name: string): Entry => ({ name, kind: 'dir', size: 0, mtimeMs: 1, isLink: false })
const DIRS: Record<string, Entry[]> = {
  '.': [f('scriptorium.toml'), f('manuscript.qmd'), f('SI.qmd'), d('rounds'), d('sections')],
  rounds: [d('2026-10-02_jespers'), d('2026-11-08_mobley')],
}

const SHOWN = { isFullscreen: true, columns: 200 }

const PANE = {
  title: 'Review comments',
  isFocused: true,
  bodyColumns: 80,
  placement: 'dock' as const,
  scroll: { offset: 0, bodyRows: 60 },
  view: {},
}

function repo(on: On, runs: (readonly string[])[], statuses: (string | undefined)[], cli = true): void {
  // Calls on `$` answer `{ value }`; these stand in for the engine's own, over
  // a fake paper at /Users/me/paper, the session started in its sections/ folder.
  const rel = (p: string): string => (p === '/Users/me/paper' ? '.' : p.replace(/^\/Users\/me\/paper\//, ''))
  on('fs.exists', (_$, e) => ({ value: rel(e.path) in FILES || rel(e.path) in DIRS }))
  on('fs.read', (_$, e) => {
    const text = FILES[rel(e.path)]
    if (text === undefined) throw new Error(`no such file: ${e.path}`)
    return { value: text }
  })
  on('fs.list', (_$, e) => ({ value: DIRS[rel(e.path)] ?? [] }))
  on('fs.stat', (_$, e) => ({
    value: { kind: rel(e.path) in DIRS ? ('dir' as const) : ('file' as const), size: 1, mtimeMs: 1, isLink: false },
  }))
  on('session.cwd', () => ({ value: '/Users/me/paper/sections' }))
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  on('ui.status', (_$, e) => {
    statuses.push(e.text)
    return { value: undefined }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('process.run', (_$, e) => {
    runs.push(e.argv)
    expect(e.init?.cwd).toBe('/Users/me/paper')
    const missing = !cli && e.argv.includes('--version')
    return {
      value: {
        exitCode: missing ? 127 : 0, stdout: missing ? '' : 'scriptorium 0.1.0', stderr: '',
        isStdoutTruncated: false, isStderrTruncated: false,
      },
    }
  })
}

async function openPane($: Engine, surface: 'terminal' | 'desktop', args = '', focused = true) {
  await $.command.run({ command: 'comments', args, origin: { kind: 'composer' }, presentation: SHOWN })
  return $.ui.mount({
    plugin: 'scriptorium', surface, component: 'Pane', requestId: 'review-comments',
    props: { ...PANE, isFocused: focused },
  })
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`finds the paper above the session's folder and lists open comments in document order (${surface})`,
    async ($, on) => {
      const runs: (readonly string[])[] = []
      const statuses: (string | undefined)[] = []
      repo(on, runs, statuses)
      const ui = await openPane($, surface)
      const rows = await ui.findAll({ type: 'Button', key: undefined, text: /(WJ3|DM1)\.0\d/ })
      const keys = rows.map(r => r.key).filter(k => k?.startsWith('row-'))
      // the root document, its included section, then the SI; praise (noted) is hidden
      expect(keys).toEqual(['row-WJ3.02', 'row-WJ3.01', 'row-DM1.01'])
      expect(statuses.at(-1)).toBe('review: 3 open (WJ3 2/3, DM1 1/1)')
      expect(runs.some(argv => argv.join(' ') === 'scriptorium --version')).toBe(true)
    })

  test(`shows where a comment sits in the diff PDF (${surface})`, async ($, on) => {
    repo(on, [], [])
    const ui = await openPane($, surface, 'WJ3.01')
    const hits = await ui.findAll({ type: 'Text', text: /diff p\.3 L12/ })
    expect(hits.length).toBeGreaterThan(0)
  })

  // A PDF comment's page crop is drawn as an image in the terminal (an earlier
  // version named a local `h` here, hid the JSX factory, and the pane drew nothing)
  test(`a PDF comment with a page crop draws the crop (${surface})`, async ($, on) => {
    repo(on, [], [])
    const ui = await openPane($, surface, 'WJ3.01')
    expect((await ui.findAll({ type: 'Text', text: /Better say/ })).length).toBeGreaterThan(0)
    const images = await ui.findAll({ type: 'Image' })
    expect(images.length).toBe(surface === 'terminal' ? 1 : 0)
  })

  test(`a Word suggestion shows its document and both versions of the sentence (${surface})`, async ($, on) => {
    repo(on, [], [])
    const ui = await openPane($, surface, 'DM1.01')
    expect((await ui.findAll({ type: 'Text', text: /David L\. Mobley · SI · Word/ })).length).toBeGreaterThan(0)
    expect((await ui.findAll({ type: 'Text', text: /suggested: The warmup first scores/ })).length).toBeGreaterThan(0)
    expect((await ui.findAll({ type: 'Text', text: /as sent: The warmup scores/ })).length).toBeGreaterThan(0)
  })

  test(`marking a comment applied runs scriptorium ledger set in the paper's folder (${surface})`, async ($, on) => {
    const runs: (readonly string[])[] = []
    repo(on, runs, [])
    const ui = await openPane($, surface, 'WJ3.01')
    await ui.press({ key: 'applied' })
    const call = runs.find(argv => argv.includes('set'))
    expect(call).toEqual(['scriptorium', 'ledger', 'set', 'WJ3.01', '--status', 'applied'])
  })

  // In the pilot a fix was sent, the keyboard went back to the prompt, and
  // the next `f` was typed to Claude: the pane says when its keys are off.
  test(`without the keyboard the pane says how to get its keys back (${surface})`, async ($, on) => {
    repo(on, [], [])
    const off = await openPane($, surface, 'WJ3.01', false)
    expect((await off.findAll({ type: 'Text', text: /ctrl\+x tab/ })).length).toBeGreaterThan(0)
    await off.unmount()
    const focused = await $.ui.mount({
      plugin: 'scriptorium', surface, component: 'Pane', requestId: 'review-comments', props: PANE,
    })
    expect((await focused.findAll({ type: 'Text', text: /ctrl\+x tab/ })).length).toBe(0)
  })

  test(`fix sends the comment to Claude and the pane keeps working while Claude is busy (${surface})`,
    async ($, on) => {
      repo(on, [], [])
      const sent: string[] = []
      // Claude is mid-turn: a plugin's prompt waits, so the submit never settles here
      on('prompt.submit', (_$, e) => {
        sent.push(e.text)
        return new Promise(() => undefined)
      })
      const ui = await openPane($, surface, 'WJ3.01')
      await ui.press({ key: 'fix with Claude' })
      expect(sent).toEqual(['Use the scriptorium:review-walk skill to address review comment WJ3.01.'])
      await ui.press({ key: 'next' })
      expect((await ui.findAll({ type: 'Text', text: /suggested: The warmup first scores/ })).length)
        .toBeGreaterThan(0)
    })

  test(`without the CLI it says how to install it and changes nothing (${surface})`, async ($, on) => {
    const runs: (readonly string[])[] = []
    const statuses: (string | undefined)[] = []
    repo(on, runs, statuses, false)
    const ui = await openPane($, surface, 'WJ3.01')
    expect(statuses.at(-1)).toMatch(/scriptorium CLI not installed: uv tool install/)
    await ui.press({ key: 'applied' })
    expect(runs.some(argv => argv.includes('set'))).toBe(false)
  })
}
