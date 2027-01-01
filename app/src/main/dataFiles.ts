import path from 'node:path'
import type { PaperInfo } from '@shared/types'

// Tables, arrays and other common inputs can live anywhere in the paper.
const DATA_EXTENSIONS = new Set([
  '.csv', '.tsv', '.tab', '.txt', '.dat', '.json', '.jsonl', '.ndjson', '.geojson',
  '.parquet', '.feather', '.arrow', '.orc', '.xls', '.xlsx', '.xlsm', '.ods',
  '.npy', '.npz', '.h5', '.hdf', '.hdf5', '.mat', '.nc', '.netcdf', '.fits', '.xyz',
  '.sav', '.dta', '.sas7bdat', '.rds', '.rdata', '.rda', '.pkl', '.pickle',
  '.sqlite', '.sqlite3', '.db', '.duckdb',
])
const INTERNAL = /(^|\/)(\.|_extensions\/|_output\/|_site\/|_freeze\/|_book\/|~\$)|(~|\.swp|\.tmp)$/i
const METADATA = /^(package(-lock)?\.json|tsconfig\.json|client_secret.*\.json|credentials\.json|requirements.*\.txt|readme(\.\w+)?|license(\.\w+)?)$/i

type Paper = Pick<PaperInfo, 'repo' | 'documents' | 'others' | 'reviews_dir' | 'config'>

/** Classify names from the existing paper scan. Settings never cause a walk outside the paper. */
export function dataFiles(info: Paper, files: string[]): string[] {
  const folder = (dir: string) => path.relative(info.repo, path.resolve(info.repo, dir)).split(path.sep).join('/') + '/'
  const configured = info.config?.figures?.data_dirs
  const inputs = Array.isArray(configured) ? configured.filter((d) => typeof d === 'string').map(folder) : []
  const reviews = typeof info.reviews_dir === 'string' ? info.reviews_dir : 'reviews'
  const excluded = [folder(reviews), ...info.documents.map((doc) => doc.path.replace(/\.qmd$/i, '_files/'))]
  const sources = new Set([...info.others, ...info.documents.flatMap((doc) => doc.files.map((f) => f.path))])
  return files.filter((file) => {
    if (sources.has(file) || INTERNAL.test(file) || excluded.some((dir) => file.startsWith(dir))) return false
    const name = path.posix.basename(file)
    if (METADATA.test(name)) return false
    const ext = path.posix.extname(name.replace(/\.(gz|bz2|xz|zip|zst)$/i, '')).toLowerCase()
    if (DATA_EXTENSIONS.has(ext)) return true
    // Raw measurements can have instrument-specific extensions or none at all.
    return !/\.(qmd|md|py|r|ipynb)$/i.test(file) &&
      (/(^|\/)data\//i.test(file) || inputs.some((dir) => file.startsWith(dir)))
  }).sort()
}
