import { useEffect, useState } from 'react'
import type { EnvNeed, EnvRow, PythonEnv } from '@shared/types'
import { codeParts, doctorSections, envTitle, envTone, fixCount, kindWords, needsWords, shortPath, shownGroups, sourceWords, typeset } from '../lib/pyenv'
import { checkPaper, chooseEnv, closePython, lookAgain, openChecks, openPython, pickInterpreter, runFix } from '../python'
import { set, useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

const GROUP_TITLES = { paper: 'In this paper’s folder', conda: 'Conda environments', other: 'Other Pythons on this Mac' } as const

/** Escape closes the dialog wherever the keyboard is: a button that was just pressed may have gone
 * grey and let go of it. */
function useEscape(close: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close])
}

function closeChecks(): void {
  set({ checksOpen: false })
}

/** The Python in use, always in view. Click it for the Python environment dialog. */
export function EnvStatusItem() {
  const env = useStore((s) => s.env)
  if (!env) return null
  const tone = envTone(env)
  return (
    <button className="status-item status-env" data-tone={tone} title={envTitle(env)} onClick={openPython}>
      <span className="status-dot" />
      {env.label}
      {env.trouble && <span className="status-env-trouble"> · {env.trouble}</span>}
    </button>
  )
}

/** How many things doctor says to fix. Nothing shows while there are none. */
export function DoctorStatusItem() {
  const count = useStore((s) => fixCount(s.doctor))
  if (!count) return null
  return (
    <button className="status-item status-doctor" data-tone="warn" title="What `scriptorium doctor` found in this paper’s setup. Click to see the list." onClick={openChecks}>
      <span className="status-dot" />
      {count} setup {count === 1 ? 'warning' : 'warnings'}
    </button>
  )
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <button className="chip-button" title="Copy the command, to paste into Terminal" onClick={() => void window.api.copy(text).then(() => setCopied(true))}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

function Needs({ title, needs }: { title: string; needs: EnvNeed[] }) {
  if (!needs.length) return null
  return (
    <div className="env-needs">
      <span className="env-needs-title">{title}</span>
      {needs.map((need) => (
        <span key={need.module} className={'env-need' + (need.have === false ? ' lacking' : need.have ? ' has' : '')} title={`Needed by ${need.why}`}>
          {need.have === false ? '✕ ' : need.have ? '✓ ' : ''}
          {need.package}
        </span>
      ))}
    </div>
  )
}

/** Running the fix from here: nothing runs on the first press, which only shows the command as it will
 * be run (each program by its full path); the second runs exactly that. */
function RunHere({ command }: { command: string }) {
  const running = useStore((s) => s.taskRunning)
  const [asking, setAsking] = useState(false)
  if (!asking) {
    return (
      <p className="env-fix-note">
        Run it in Terminal, in the paper’s folder; Scriptorium looks again when you come back. Or{' '}
        <button className="link" disabled={running} onClick={() => setAsking(true)}>
          run it here…
        </button>
      </p>
    )
  }
  return (
    <div className="env-run" role="group" aria-label="Run the command here">
      <p>Scriptorium will run this in the paper’s folder, and show what it prints in the log. It changes the environment named above.</p>
      <code>{command}</code>
      <div className="env-run-buttons">
        <button className="chip-button primary" disabled={running} onClick={() => void runFix(command)}>
          Run
        </button>
        <button className="chip-button" onClick={() => setAsking(false)}>
          Cancel
        </button>
      </div>
    </div>
  )
}

/** What is in use: its kind, version and path, how it came to be chosen, and what it lacks with the way to add it. */
function InUse({ env, repo }: { env: PythonEnv; repo: string }) {
  const checking = useStore((s) => s.envChecking)
  const tone = envTone(env)
  const fine = needsWords(env)
  return (
    <div className="env-current" data-tone={tone}>
      <div className="env-name">
        <span className="status-dot" />
        {env.label}
        {checking && <span className="env-checking">checking…</span>}
      </div>
      {env.python ? (
        <>
          <p className="dialog-text">This is {kindWords(env)}.</p>
          <dl className="env-facts">
            <dt>Interpreter</dt>
            <dd title={env.python}>{shortPath(env.python, repo)}</dd>
            <dt>Chosen</dt>
            <dd>{sourceWords(env)}</dd>
          </dl>
        </>
      ) : null}
      {env.problem && (
        <div className="env-problem" role="alert">
          <p>{typeset(env.problem)}</p>
          {env.fix?.command && (
            <div className="env-fix">
              <code>{env.fix.command}</code>
              <CopyButton text={env.fix.command} />
            </div>
          )}
          {env.fix?.note && <p className="env-fix-note">{typeset(env.fix.note)}</p>}
          {env.fix?.command &&
            (env.fix.run_command ? (
              <RunHere command={env.fix.run_command} />
            ) : (
              <p className="env-fix-note">Run it in Terminal, in the paper’s folder. Scriptorium looks again when you come back.</p>
            ))}
        </div>
      )}
      {!env.problem && fine && <p className="dialog-text env-fine">{fine}</p>}
      {env.exists && env.cells && env.checked && !env.ok && (
        <>
          <Needs title="To render" needs={env.needs.render} />
          <Needs title="For figure cells" needs={env.needs.figures} />
        </>
      )}
      {env.notes.map((note) => (
        <p key={note} className="dialog-text env-note">
          {typeset(note)}
        </p>
      ))}
    </div>
  )
}

function Row({ row, on, inUse, repo }: { row: EnvRow; on: boolean; inUse: boolean; repo: string }) {
  const choosing = useStore((s) => s.envChoosing)
  return (
    <button className={'pick-row env-row' + (on ? ' on' : '')} role="radio" aria-checked={on} disabled={choosing !== null} onClick={() => !on && void chooseEnv(row.setting)}>
      <span className="pick-mark" aria-hidden />
      <span className="pick-text">
        <span className="pick-title">
          {row.label}
          {inUse && !on && <span className="pick-state ready">in use</span>}
          {!row.exists && <span className="pick-state off">broken</span>}
          {choosing === row.setting && <span className="pick-state">choosing…</span>}
        </span>
        <span className="pick-note env-path" title={row.python}>
          {shortPath(row.python, repo)}
        </span>
      </span>
    </button>
  )
}

/** The paper's Python: what is in use and what it lacks, and the environments on this Mac to choose from. */
export function PythonDialog() {
  const env = useStore((s) => s.env)
  const list = useStore((s) => s.envList)
  const error = useStore((s) => s.envError)
  const choosing = useStore((s) => s.envChoosing)
  const repo = useStore((s) => s.info?.repo ?? '')
  const auto = list?.source === 'auto'
  const groups = shownGroups(list)
  useEscape(closePython)
  // drawn only while open; opened from a failed cell's block too, whose link leaves the keyboard in the editor
  const box = useDialogFocus(true)
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && closePython()}>
      <div className="dialog wide" role="dialog" aria-label="Python environment" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>Python environment</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={closePython}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          <h4 className="dialog-section">In use for this paper</h4>
          {env && <InUse env={env} repo={repo} />}
          <p className="dialog-text env-about">The preview, the PDF and each figure cell you run all use this Python.</p>
          {error && (
            <p className="dialog-error" role="alert">
              {error}
            </p>
          )}
          <h4 className="dialog-section">Choose an environment</h4>
          {!list ? (
            <p className="dialog-text">Looking for the environments on this Mac…</p>
          ) : (
            <div role="radiogroup" aria-label="Environment">
              <button className={'pick-row env-row' + (auto ? ' on' : '')} role="radio" aria-checked={auto} disabled={choosing !== null} onClick={() => !auto && void chooseEnv('')}>
                <span className="pick-mark" aria-hidden />
                <span className="pick-text">
                  <span className="pick-title">
                    Automatic
                    {choosing === '' && <span className="pick-state">choosing…</span>}
                  </span>
                  <span className="pick-note">
                    Now {list.auto.label} ({typeset(list.auto.why)}). The paper’s own environment is used when it has one; nothing is written in its settings.
                  </span>
                </span>
              </button>
              {groups.map((group) => (
                <div key={group.id} className="env-group" data-group={group.id}>
                  <div className="env-group-title">{GROUP_TITLES[group.id] ?? group.title}</div>
                  {group.note && <p className="pick-about">{typeset(group.note)}</p>}
                  {group.envs.map((row) => (
                    <Row key={row.python} row={row} on={!auto && row.current} inUse={row.current} repo={repo} />
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
        <footer className="dialog-foot">
          <button className="button" disabled={choosing !== null} onClick={() => void pickInterpreter()}>
            Choose another interpreter…
          </button>
          <button className="button" onClick={() => void lookAgain()}>
            Check again
          </button>
          <span className="spacer" />
          <button className="button primary" onClick={closePython}>
            Done
          </button>
        </footer>
      </div>
    </div>
  )
}

function Finding({ text }: { text: string }) {
  return (
    <>
      {codeParts(text).map((part, i) => (part.code ? <code key={i}>{part.text}</code> : <span key={i}>{part.text}</span>))}
    </>
  )
}

/** What `scriptorium doctor` found: what to fix, by what it is about, then the notes. */
export function ChecksDialog() {
  const report = useStore((s) => s.doctor)
  const checking = useStore((s) => s.doctorChecking)
  const count = fixCount(report)
  const close = closeChecks
  useEscape(close)
  const box = useDialogFocus(true)
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog wide" role="dialog" aria-label="The paper’s setup" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>The paper’s setup</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          {!report ? (
            <p className="dialog-text">{checking ? 'Checking the paper…' : 'The paper has not been checked yet.'}</p>
          ) : (
            <>
              <p className="dialog-text">
                {count === 0 ? 'Nothing needs fixing.' : count === 1 ? 'One thing needs fixing.' : `${count} things need fixing.`} These are the checks{' '}
                <code>scriptorium doctor</code> makes. The Python environment is checked by itself:{' '}
                <button className="link" onClick={openPython}>
                  see it
                </button>
                .
              </p>
              {doctorSections(report).map((section) => (
                <section key={section.id} className={'checks' + (section.later ? ' later' : '')} data-group={section.id}>
                  <h4 className="dialog-section">{section.title}</h4>
                  {section.later && section.fixes.length > 0 && (
                    <p className="pick-about">This paper has no Python cells yet. These matter once it has figure cells, and are not counted until then.</p>
                  )}
                  <ul className="check-list">
                    {section.fixes.map((item) => (
                      <li key={item.text} className="check fix">
                        <Finding text={typeset(item.text)} />
                      </li>
                    ))}
                    {section.notes.map((item) => (
                      <li key={item.text} className="check note">
                        <Finding text={typeset(item.text)} />
                      </li>
                    ))}
                  </ul>
                  {section.passed > 0 && (
                    <p className="check-passed">
                      {section.passed} {section.passed === 1 ? 'check' : 'checks'} passed.
                    </p>
                  )}
                </section>
              ))}
            </>
          )}
        </div>
        <footer className="dialog-foot">
          <button className="button" disabled={checking} onClick={() => void checkPaper()}>
            {checking ? 'Checking…' : 'Check again'}
          </button>
          <span className="spacer" />
          <button className="button primary" onClick={close}>
            Done
          </button>
        </footer>
      </div>
    </div>
  )
}
