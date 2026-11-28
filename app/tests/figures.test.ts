import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { figureCandidates } from '../src/main/paper'
import { renderEnv } from '../src/main/quarto'
import { cellAt, figureLines, offered, parseCells, runnable } from '../src/renderer/src/lib/cells'
import { codeParts, doctorSections, envTitle, envTone, fixCount, kindWords, needsWords, ranIn, shortPath, shownGroups, sourceWords, typeset } from '../src/renderer/src/lib/pyenv'
import type { DoctorReport, EnvList, PythonEnv } from '../src/shared/types'

const QMD = [
  '# Results', //                                  1
  '', //                                           2
  '```{python}', //                                3
  '#| include: false',
  'from figlib import *',
  '```', //                                        6
  '',
  '```{python}', //                                8
  '#| label: fig-line',
  "#| fig-cap: 'A line'",
  'fig, ax = plt.subplots()',
  '#| not an option: code has begun',
  '```', //                                        13
  '',
  '::: {#fig-block .column-page}', //              15
  '````{python}', //                               16
  'print("```")',
  '````', //                                       18
  '',
  '![](figures/fig-block)', //                     20
  ':::',
  '',
  '```{r}', //                                     23
  '#| label: fig-r',
  'plot(1)',
  '```',
  '',
  '```{python}', //                                28
  'print("no label")',
  '```',
  '',
  '```python', //                                  32: shown, not run
  'x = 1',
  '```',
].join('\n')

describe('parseCells', () => {
  const cells = parseCells(QMD)

  it('finds the cells Quarto runs, with the lines of their fences', () => {
    expect(cells.map((c) => [c.start, c.end, c.lang, c.label, c.setup])).toEqual([
      [3, 6, 'python', null, true],
      [8, 13, 'python', 'fig-line', false],
      [16, 18, 'python', 'fig-block', false],
      [23, 26, 'r', 'fig-r', false],
      [28, 30, 'python', null, false],
    ])
  })

  it('takes the label from the cell, else from the figure block around it, and leaves the options out of the code', () => {
    expect(cells[1].source).toBe('fig, ax = plt.subplots()\n#| not an option: code has begun')
    expect(cells[2].source).toBe('print("```")')
    // a block that has ended names nothing
    expect(cells[4].label).toBeNull()
  })

  it('offers a cell to run only if it is Python, labelled, finished, and not the setup cell', () => {
    expect(cells.filter(runnable).map((c) => c.label)).toEqual(['fig-line', 'fig-block'])
    const typing = parseCells('Text.\n\n```{python}\n#| label: fig-new\nfig, ax = plt.subplots()\n\nMore text that the open cell has swallowed.')
    expect(typing).toHaveLength(1)
    expect([typing[0].closed, typing[0].end, runnable(typing[0])]).toEqual([false, 7, false])
    expect(runnable(parseCells('```{python}\n#| label: setup-figures\nimport x\n```')[0])).toBe(false)
  })

  it('finds the cell a line is in', () => {
    expect(cellAt(cells, 11)?.label).toBe('fig-line')
    expect(cellAt(cells, 8)?.label).toBe('fig-line')
    expect(cellAt(cells, 13)?.label).toBe('fig-line')
    expect(cellAt(cells, 14)).toBeNull()
    expect(cellAt(cells, 4)).toBeNull() // the setup cell is not run alone
    expect(cellAt(cells, 29)).toBeNull() // nor one without a label: the backend finds a cell by its label
  })

  it('offers to run only the first of two cells under one label, the one the backend runs for it', () => {
    const split = [
      '::: {#fig-example}', //                         1
      '```{python}', //                                2: the data
      'data = load()',
      '```', //                                        4
      '',
      '```{python}', //                                6: the plotting, under the same label
      'fig, ax = plt.subplots()',
      '```', //                                        8
      ':::',
      '',
      '::: {#fig-outer}', //                           11
      '```{python}', //                                12: its own label, inside fig-outer
      '#| label: fig-inner',
      'x = 1',
      '```',
      '```{python}', //                                16: labelled fig-outer, which the backend finds in the cell above
      'y = 2',
      '```',
      ':::',
    ].join('\n')
    const cells = parseCells(split)
    expect(cells.map((c) => [c.start, c.label, c.div, offered(cells, c)])).toEqual([
      [2, 'fig-example', 'fig-example', true],
      [6, 'fig-example', 'fig-example', false],
      [12, 'fig-inner', 'fig-outer', true],
      [16, 'fig-outer', 'fig-outer', false],
    ])
    expect(cellAt(cells, 3)?.start).toBe(2)
    expect(cellAt(cells, 7)).toBeNull()
    expect(cellAt(cells, 17)).toBeNull()
    // one cell to a label, as the template has it: each runnable one is offered
    const plain = parseCells(QMD)
    expect(plain.filter((c) => offered(plain, c)).map((c) => c.label)).toEqual(['fig-line', 'fig-block'])
  })

  it('reads Windows line endings', () => {
    expect(parseCells('```{python}\r\n#| label: fig-a\r\nx = 1\r\n```\r\n').map((c) => [c.label, c.source, c.closed])).toEqual([['fig-a', 'x = 1', true]])
  })
})

describe('figureLines', () => {
  it('finds the lines that place a picture from the paper’s folder', () => {
    const text = [
      '---',
      'title: "![not](in/front-matter.png)"',
      '---',
      '',
      '![**Scores.** Each point is a library.](figures/scatter.png){#fig-scatter width=80%}',
      'A sentence with ![an inline one](figures/inline.png) is left alone.',
      '![](figures/fig-demo)',
      '  ![With a title](<figures/with space.png> "Title")',
      '![On the web](https://example.org/x.png){#fig-web}',
      '```{python}',
      '# ![in code](figures/code.png)',
      '```',
      '~~~',
      '![in a plain block](figures/plain.png)',
      '~~~',
    ].join('\n')
    expect(figureLines(text)).toEqual([
      { line: 5, path: 'figures/scatter.png', id: 'fig-scatter' },
      { line: 7, path: 'figures/fig-demo', id: null },
      { line: 8, path: 'figures/with space.png', id: null },
    ])
  })

  it('reads a caption with brackets in it: a citation, an interval', () => {
    const text = [
      '![Scores from [@smith2020].](figures/a.png){#fig-a}',
      '![Recovery on $[0,1]$, as in [@lee2021; @kim2022].](figures/b.png)',
      '![[**A**] and [**B**]](<figures/c d.png>){#fig-c}',
    ].join('\n')
    expect(figureLines(text)).toEqual([
      { line: 1, path: 'figures/a.png', id: 'fig-a' },
      { line: 2, path: 'figures/b.png', id: null },
      { line: 3, path: 'figures/c d.png', id: 'fig-c' },
    ])
  })
})

describe('figureCandidates', () => {
  it('looks from the paper’s folder, then from the section file’s own', () => {
    expect(figureCandidates('figures/scatter.png', 'sections/_methods.qmd')).toEqual(['figures/scatter.png', 'sections/figures/scatter.png'])
    expect(figureCandidates('figures/a%20b.png', 'manuscript.qmd')).toEqual(['figures/a b.png'])
    expect(figureCandidates('../figures/x.png', 'sections/_a.qmd')).toEqual(['../figures/x.png', 'figures/x.png'])
  })

  it('tries the picture formats for a path with no extension, and for a PDF', () => {
    expect(figureCandidates('figures/fig-demo', 'manuscript.qmd')).toEqual([
      'figures/fig-demo.png',
      'figures/fig-demo.jpg',
      'figures/fig-demo.jpeg',
      'figures/fig-demo.gif',
      'figures/fig-demo.webp',
      'figures/fig-demo.svg',
    ])
    expect(figureCandidates('figures/fig-demo.pdf', 'manuscript.qmd')[0]).toBe('figures/fig-demo.png')
  })
})

describe('renderEnv', () => {
  const systemPath = ['/usr/bin', '/bin'].join(path.delimiter)
  const base = { PATH: systemPath, HOME: '/Users/me' }

  it('names the paper’s Python to Quarto and puts its environment in use', () => {
    const env = renderEnv(base, { python: '/paper/.venv/bin/python', activate: { path: '/paper/.venv/bin', vars: { VIRTUAL_ENV: '/paper/.venv' } } })
    expect(env).toEqual({
      PATH: ['/paper/.venv/bin', systemPath].join(path.delimiter),
      HOME: '/Users/me',
      QUARTO_PYTHON: '/paper/.venv/bin/python',
      VIRTUAL_ENV: '/paper/.venv',
      PYTHONDONTWRITEBYTECODE: '1', // a render leaves no __pycache__ beside the paper's own modules
    })
    expect(base.PATH).toBe(systemPath)
  })

  it('only names a Python that is in no environment, and changes nothing without one', () => {
    expect(renderEnv(base, { python: '/opt/homebrew/bin/python3', activate: null })).toEqual({ ...base, QUARTO_PYTHON: '/opt/homebrew/bin/python3', PYTHONDONTWRITEBYTECODE: '1' })
    expect(renderEnv(base, null)).toEqual(base)
    expect(renderEnv(base, { python: null, activate: null })).toEqual(base)
  })
})

const ENV: PythonEnv = {
  python: '/paper/.venv/bin/python', setting: null, source: 'auto', why: "the environment in this paper's .venv folder",
  kind: 'uv', name: '.venv', label: 'Python 3.12 · .venv (uv)', prefix: '/paper/.venv', version: '3.12.4', exists: true,
  in_paper: true, project: true, activate: null, cells: true,
  needs: { render: [{ module: 'ipykernel', package: 'ipykernel', why: "Quarto's Jupyter engine", have: true }], figures: [{ module: 'matplotlib', package: 'matplotlib', why: 'figure cells', have: true }] },
  checked: true, ok: true, missing: { render: [], figures: [] }, problem: null, trouble: null, fix: null, notes: [], tools: { uv: true, conda: null },
}

describe('the environment in words', () => {
  it('is fine, wrong, or not looked at yet', () => {
    expect(envTone(null)).toBe('idle')
    expect(envTone(ENV)).toBe('ok')
    expect(envTone({ ...ENV, checked: false, ok: null })).toBe('idle')
    expect(envTone({ ...ENV, ok: false })).toBe('warn')
    expect(envTone({ ...ENV, exists: false, ok: null })).toBe('warn')
    expect(envTone({ ...ENV, python: null })).toBe('warn')
  })

  it('says what kind of thing the interpreter belongs to', () => {
    expect(kindWords(ENV)).toBe('this paper’s own environment, which uv builds from its pyproject.toml')
    expect(kindWords({ ...ENV, project: false })).toBe('an environment in this paper’s folder, made by uv')
    expect(kindWords({ kind: 'venv', name: 'env', project: false, in_paper: false })).toBe('a virtual environment (venv)')
    expect(kindWords({ kind: 'conda', name: 'TACTICS', project: false, in_paper: false })).toBe('the conda environment TACTICS')
    expect(kindWords({ kind: 'system', name: 'Homebrew', project: false, in_paper: false })).toMatch(/^Homebrew’s Python, .* not an environment$/)
    expect(kindWords({ kind: null, name: '', project: false, in_paper: false })).toBe('a Python that is not there')
  })

  it('says whether the paper names it or it was found', () => {
    expect(sourceWords(ENV)).toBe('Chosen automatically (the environment in this paper’s .venv folder). The paper’s settings name no Python.')
    expect(sourceWords({ source: 'setting', setting: 'conda:TACTICS', why: '' })).toBe('Set for this paper: python = "conda:TACTICS" in scriptorium.toml.')
  })

  it('says what is known of what the paper needs', () => {
    expect(needsWords(ENV)).toBe('It has what this paper needs: ipykernel, matplotlib.')
    expect(needsWords({ ...ENV, checked: false, ok: null })).toBe('Checking what it has…')
    expect(needsWords({ ...ENV, cells: false })).toBe('This paper has no Python cells yet, so nothing is needed of its Python.')
    expect(needsWords({ ...ENV, ok: false })).toBe('') // the problem's own sentence says it
    expect(needsWords({ ...ENV, exists: false })).toBe('')
  })

  it('gives the status bar a tooltip with the path and the trouble', () => {
    expect(envTitle(ENV).split('\n')).toEqual(['/paper/.venv/bin/python', 'It has what this paper’s Python cells need.', 'Click to see or change the Python environment.'])
    expect(envTitle({ ...ENV, ok: false, problem: "This environment lacks matplotlib, which the paper's figure code imports." })).toContain('the paper’s figure code')
  })

  it('sets apostrophes as the window does, and leaves quoted names alone', () => {
    expect(typeset("Quarto's engine can't find 'matplotlib' in the paper's .venv")).toBe("Quarto’s engine can’t find 'matplotlib' in the paper’s .venv")
  })

  it('shortens paths under the paper and under home', () => {
    expect(shortPath('/Users/me/paper/.venv/bin/python', '/Users/me/paper')).toBe('.venv/bin/python')
    expect(shortPath('/Users/me/envs/x/bin/python', '/Users/me/paper')).toBe('~/envs/x/bin/python')
    expect(shortPath('/opt/homebrew/bin/python3', '/Users/me/paper')).toBe('/opt/homebrew/bin/python3')
  })

  it('shows the groups that have something in them', () => {
    const list = {
      groups: [
        { id: 'paper', title: 'p', envs: [] },
        { id: 'conda', title: 'c', envs: [], note: '`conda env list` failed (exit 1)' },
        { id: 'other', title: 'o', envs: [{ python: '/usr/bin/python3' }] },
      ],
    } as unknown as EnvList
    expect(shownGroups(list).map((g) => g.id)).toEqual(['conda', 'other'])
    expect(shownGroups(null)).toEqual([])
  })

  it('says how long a cell took', () => {
    expect([ranIn(0.84), ranIn(9.96), ranIn(12.4)]).toEqual(['0.8 s', '10.0 s', '12 s'])
  })
})

describe('doctor’s findings', () => {
  const report: DoctorReport = {
    cells: false,
    items: [
      { level: 'ok', text: 'root document manuscript.qmd', group: 'paper' },
      { level: 'fix', text: 'latexdiff not found, so `scriptorium diff` cannot mark changes: `tlmgr install latexdiff`', group: 'paper' },
      { level: 'fix', text: 'no code/figlib.py: run `scriptorium init`', group: 'figures' },
      { level: 'ok', text: 'no `freeze:` in _quarto.yml', group: 'figures' },
      { level: 'note', text: 'no Git LFS rules in .gitattributes', group: 'repo' },
      { level: 'ok', text: 'no secrets in files git would commit', group: 'repo' },
    ],
  }

  it('does not count what is said about figure cells until the paper has some', () => {
    expect(fixCount(report)).toBe(1)
    expect(fixCount({ ...report, cells: true })).toBe(2)
    expect(fixCount(null)).toBe(0)
  })

  it('lists them by what they are about', () => {
    expect(doctorSections(report).map((s) => [s.id, s.title, s.later, s.fixes.length, s.notes.length, s.passed])).toEqual([
      ['paper', 'The paper', false, 1, 0, 1],
      ['figures', 'Figure cells', true, 1, 0, 1],
      ['repo', 'The repository', false, 0, 1, 1],
    ])
    expect(doctorSections({ ...report, cells: true })[1].later).toBe(false)
    expect(doctorSections({ cells: true, items: report.items.filter((i) => i.group !== 'repo') }).map((s) => s.id)).toEqual(['paper', 'figures'])
  })

  it('sets a command apart from the words around it', () => {
    expect(codeParts('no code/figlib.py: run `scriptorium init`')).toEqual([
      { text: 'no code/figlib.py: run ', code: false },
      { text: 'scriptorium init', code: true },
    ])
    expect(codeParts('plain')).toEqual([{ text: 'plain', code: false }])
  })
})
