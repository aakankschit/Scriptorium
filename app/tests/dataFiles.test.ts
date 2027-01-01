import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { dataFiles } from '../src/main/dataFiles'

const paper = {
  repo: path.resolve('sample-paper'),
  documents: [{
    path: 'manuscript.qmd', title: 'Paper',
    files: [{ path: 'included.txt', depth: 1, include_line: 4 }],
  }],
  others: ['_quarto.yml', 'notes.txt'],
  reviews_dir: 'feedback',
}

describe('data files in the sidebar', () => {
  it('finds tables, arrays and compressed inputs throughout the project', () => {
    const paths = ['results/run 2/summary.CSV.gz', 'samples.xlsx', 'matrix.npz', 'results/run 1/summary.CSV.gz',
      'observations.json', 'a.h5', 'experiments/b.parquet', 'data/raw/scan.abc', 'data/raw/001']
    expect(dataFiles(paper, [...paths, 'figures/result.png', 'analysis.py'])).toEqual([...paths].sort())
  })

  it('respects configured input folders without matching a similarly named folder', () => {
    const config = { figures: { data_dirs: ['./runs/one/', path.join(paper.repo, 'samples'), '../external'] } }
    const files = ['runs/one/raw/signal.spc', 'runs/one-more/signal.spc', 'samples/trace', 'external/sample.bin']
    expect(dataFiles({ ...paper, config }, files)).toEqual(['runs/one/raw/signal.spc', 'samples/trace'])
    expect(dataFiles(paper, files)).toEqual([])
  })

  it('leaves editor sources, review records, hidden files, metadata and render artifacts out', () => {
    expect(dataFiles(paper, [
      'notes.txt', 'included.txt', 'data/section.qmd', 'data/raw/README.md', 'data/.hidden/trace.bin',
      'feedback/issues/3.json', 'feedback/round/comments.json', 'manuscript_files/lib/library.json',
      '.env.json', '.quarto/session.json', '_extensions/publisher/fields.json', 'tables/_output/values.csv',
      'data/raw/.DS_Store', 'data/raw/~$workbook.xlsx', 'client_secret_1.json', 'package-lock.json',
    ])).toEqual([])
  })
})
