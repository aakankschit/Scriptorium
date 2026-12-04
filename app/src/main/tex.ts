import { spawn } from 'node:child_process'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

export interface TexArchive { archive: string; tex: string; id: string }

/** tar reads the compressed archive on stdin, so progress measures bytes actually consumed. */
export async function prepareTex({ archive, tex, id }: TexArchive, progress: (percent: number) => void) {
  const marker = '.scriptorium-toolchain'
  const parent = path.dirname(tex)
  await fs.mkdir(parent, { recursive: true })
  const installed = async () => (await fs.readFile(path.join(tex, marker), 'utf8').catch(() => null)) === id
  async function clean(prefix: string) {
    for (const name of await fs.readdir(parent)) {
      if (!name.startsWith(prefix)) continue
      const owner = /^TinyTeX\.partial-(\d+)-/.exec(name)
      if (owner) {
        try { process.kill(Number(owner[1]), 0); continue } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ESRCH') continue
        }
      }
      // An interrupted app's tar process can still be writing here when
      // its owner exits. Leave any remaining debris for a later launch.
      await fs.rm(path.join(parent, name), { recursive: true, force: true }).catch(() => {})
    }
  }
  await clean('TinyTeX.partial-')
  if (await installed()) {
    await clean('TinyTeX.old-')
    return
  }
  await fs.rename(tex, tex + '.old-' + Date.now()).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e })
  const partial = await fs.mkdtemp(tex + '.partial-' + process.pid + '-')
  try {
    const size = (await fs.stat(archive)).size
    const input = createReadStream(archive)
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
    const child = spawn(tar, ['-xzf', '-', '--strip-components', '1', '-C', partial], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    let error = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { error = (error + chunk).slice(-2000) })
    input.on('data', () => progress(Math.min(99, Math.floor(input.bytesRead * 100 / size))))
    const closed = new Promise<void>((resolve, reject) => {
      child.on('error', reject)
      child.on('close', code => code === 0 ? resolve() : reject(new Error(error.trim() || 'Could not unpack LaTeX.')))
    })
    const results = await Promise.allSettled([closed, pipeline(input, child.stdin)])
    for (const result of results) if (result.status === 'rejected') throw result.reason
    await fs.writeFile(path.join(partial, marker), id)
    try {
      await fs.rename(partial, tex)
    } catch (error) {
      // Another instance may already have published this complete toolchain.
      if (!(await installed())) throw error
    }
    progress(100)
    await clean('TinyTeX.old-')
  } finally {
    await fs.rm(partial, { recursive: true, force: true })
  }
}
