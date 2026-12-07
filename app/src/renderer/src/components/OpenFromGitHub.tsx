/** Open from GitHub: sign in if needed, a searchable list of the account's repositories, where to put the paper,
 * and the copying with its log. */

import { useEffect, useMemo, useRef } from 'react'
import { cancelSignIn } from '../issues'
import { cloneFolder, filterRepos } from '../lib/sync'
import { since } from '../lib/versionText'
import { isWindows } from '../lib/platform'
import { chooseParent, cloneAndOpen, closeOpenFromGitHub, pickRepo, reloadRepos, setQuery, signInHere } from '../openFromGitHub'
import { useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CodeBox } from './GitHubDialog'
import { CloseIcon } from './icons'

function SignInPanel() {
  const sign = useStore((s) => s.githubSignIn)
  if (sign.phase === 'starting') {
    return (
      <>
        <p className="dialog-text">Asking GitHub for a code…</p>
        <button className="button" onClick={() => void cancelSignIn()}>
          Cancel
        </button>
      </>
    )
  }
  if (sign.phase === 'waiting' && sign.code && sign.url) {
    return (
      <>
        <CodeBox code={sign.code} url={sign.url} />
        <p className="dialog-text github-waiting">Waiting for you to finish in the browser…</p>
        <button className="button" onClick={() => void cancelSignIn()}>
          Cancel
        </button>
      </>
    )
  }
  return (
    <>
      {sign.phase === 'failed' && (
        <p className="dialog-error" role="alert">
          {sign.why}
        </p>
      )}
      <p className="dialog-text">Sign in to GitHub to see the repositories you can open. GitHub gives you a one-time code to type in your browser.</p>
      <button className="button primary" onClick={() => void signInHere()}>
        Sign in to GitHub
      </button>
    </>
  )
}

export function OpenFromGitHub() {
  const state = useStore((s) => s.openFromGitHub)
  const platform = useStore((s) => s.platform)
  const box = useDialogFocus(!!state)
  const log = useRef<HTMLPreElement>(null)
  const open = !!state
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      closeOpenFromGitHub()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  const text = state?.log
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [text])
  const shown = useMemo(() => (state ? filterRepos(state.repos, state.query) : []), [state])
  if (!state) return null
  const { phase } = state
  const where = state.picked && state.parent ? cloneFolder(state.parent, state.picked, isWindows(platform)) : null
  const cloning = phase === 'cloning'
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && closeOpenFromGitHub()}>
      <div className="dialog wide open-github" role="dialog" aria-modal="true" aria-label="Open from GitHub" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>Open from GitHub</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" disabled={cloning} onClick={closeOpenFromGitHub}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          {phase === 'checking' && <p className="dialog-text">Looking…</p>}
          {phase === 'signin' && <SignInPanel />}
          {phase === 'loading' && <p className="dialog-text">Reading your repositories…</p>}
          {phase === 'failed' && (
            <p className="dialog-error" role="alert">
              {state.error}
            </p>
          )}
          {(phase === 'list' || cloning) && (
            <>
              <p className="dialog-text">
                Signed in as <b>@{state.account?.login}</b>. Choose the paper to copy to this computer.
              </p>
              <input
                className="np-input"
                aria-label="Search your repositories"
                placeholder="Search by name or description"
                value={state.query}
                disabled={cloning}
                autoFocus
                spellCheck={false}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="gh-repos" role="list" aria-label="Your repositories">
                {shown.map((r) => (
                  <button
                    key={r.slug}
                    role="listitem"
                    className="gh-repo"
                    aria-pressed={state.picked === r.slug}
                    disabled={cloning}
                    onClick={() => pickRepo(r.slug)}
                  >
                    <span className="gh-repo-name">{r.slug}</span>
                    {r.private && <span className="gh-private">Private</span>}
                    <span className="gh-repo-when">{since(r.updated)}</span>
                    {r.description && <span className="gh-repo-about">{r.description}</span>}
                  </button>
                ))}
                {!shown.length && (
                  <p className="np-hint gh-none">
                    {state.repos.length ? `None of your ${state.repos.length} repositories matches “${state.query.trim()}”.` : 'Your account has no repositories to open.'}
                  </p>
                )}
              </div>
              <div className="field-label gh-where-label">Put it in</div>
              <div className="np-row">
                <input className="np-input" aria-label="The folder to put the paper in" readOnly value={state.parent} placeholder="Choose a folder" />
                <button className="button" disabled={cloning} onClick={() => void chooseParent()}>
                  Choose Folder…
                </button>
              </div>
              {where ? (
                <p className="dialog-text" data-testid="clone-folder">
                  The paper will be made in <code>{where}</code>.
                </p>
              ) : (
                <p className="np-hint">{state.picked ? 'Choose a folder to put it in.' : 'Choose a repository, then a folder to put it in.'}</p>
              )}
              <p className="np-hint">A repository that is not set up for Scriptorium yet still opens, as a plain folder. File, Set Up This Folder… makes it a paper.</p>
              {state.error && (
                <p className="dialog-error" role="alert">
                  {state.error}
                </p>
              )}
              {(cloning || state.log) && (
                <pre className="log-body gh-log" ref={log} aria-label="What is being copied">
                  {state.log || 'Starting…'}
                </pre>
              )}
            </>
          )}
        </div>
        <footer className="dialog-foot">
          {phase === 'failed' && (
            <button className="button" onClick={reloadRepos}>
              Try Again
            </button>
          )}
          <span className="spacer" />
          <button className="button" disabled={cloning} onClick={closeOpenFromGitHub}>
            Cancel
          </button>
          {(phase === 'list' || cloning) && (
            <button className="button primary" disabled={cloning || !state.picked || !state.parent} onClick={() => void cloneAndOpen()}>
              {cloning ? 'Copying…' : 'Clone and Open'}
            </button>
          )}
        </footer>
      </div>
    </div>
  )
}
