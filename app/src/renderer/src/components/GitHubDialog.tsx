import { useEffect, useState } from 'react'
import { askSignOut, cancelSignIn, cancelSignOut, closeGitHub, linkCoauthor, loadGitHub, loadPeople, openOnGitHub, signInToGitHub, signOutOfGitHub } from '../issues'
import { useStore } from '../store'
import { useDialogFocus } from './dialogFocus'
import { CloseIcon } from './icons'

export function CodeBox({ code, url }: { code: string; url: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="github-code" role="status">
      <p className="dialog-text">Open GitHub and type this code there to sign in:</p>
      <div className="github-code-digits" aria-label="One-time code">
        {code}
      </div>
      <div className="github-code-actions">
        <button className="button" onClick={() => void window.api.copy(code).then(() => setCopied(true))}>
          {copied ? 'Copied' : 'Copy'}
        </button>
        <button className="button primary" onClick={() => openOnGitHub(url)}>
          Open GitHub
        </button>
      </div>
    </div>
  )
}

function SignIn() {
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
      <p className="dialog-text">Signing in lets you send comments as issues and read the ones your coauthors made. GitHub gives a one-time code to type in your browser.</p>
      <button className="button primary" onClick={() => void signInToGitHub()}>
        Sign in to GitHub
      </button>
    </>
  )
}

function Account() {
  const account = useStore((s) => s.github?.account)
  const out = useStore((s) => s.githubSignOut)
  if (!account) return <p className="dialog-text">Looking…</p>
  if (!account.installed) {
    return <p className="dialog-text">{account.why ?? 'GitHub’s sign-in program is not installed with this copy of Scriptorium.'}</p>
  }
  if (account.signed_in) {
    return (
      <>
        <p className="dialog-text github-account-line">
          <span>
            Signed in as <b>@{account.login}</b>
            {account.name ? ` (${account.name})` : ''}.
            {account.why ? ` ${account.why}` : ''}
          </span>
          {out.phase !== 'asking' && (
            <button className="button" disabled={out.phase === 'working'} onClick={askSignOut}>
              Sign out
            </button>
          )}
        </p>
        {out.phase === 'asking' && (
          <div className="github-signout" role="group" aria-label="Sign out of GitHub">
            <p className="dialog-text">
              This signs this computer out of GitHub, for Scriptorium and for the <code>gh</code> command in Terminal too, because the sign-in is shared. Your drafts and the paper stay as they are.
            </p>
            <div className="github-code-actions">
              <button className="button primary" onClick={() => void signOutOfGitHub()}>
                Sign out of GitHub
              </button>
              <button className="button" onClick={cancelSignOut}>
                Stay signed in
              </button>
            </div>
          </div>
        )}
        {out.phase === 'working' && <p className="dialog-text github-waiting">Signing out…</p>}
        {out.phase === 'failed' && (
          <p className="dialog-error" role="alert">
            {out.why}
          </p>
        )}
        {out.note && <p className="dialog-text github-waiting">{out.note}</p>}
      </>
    )
  }
  return (
    <>
      {out.note && <p className="dialog-text github-waiting">{out.note}</p>}
      <SignIn />
    </>
  )
}

function Repository() {
  const github = useStore((s) => s.github)
  if (!github) return null
  const repo = github.repo
  if (!repo) return <p className="dialog-text">{github.repo_why ?? 'This paper is not on GitHub yet.'}</p>
  return (
    <dl className="github-facts">
      <dt>Repository</dt>
      <dd>
        <button className="link" onClick={() => openOnGitHub(repo.url)}>
          {repo.slug}
        </button>
      </dd>
      <dt>Who can see it</dt>
      <dd>{repo.visibility === 'public' ? 'Public: anyone' : repo.visibility === 'internal' ? 'Internal: your organization' : 'Private: only people it is shared with'}</dd>
      <dt>Issues</dt>
      <dd>{repo.has_issues ? 'On' : 'Turned off for this repository, so comments cannot be sent'}</dd>
      <dt>Your access</dt>
      <dd>{repo.can_push ? 'You can send versions here' : 'You can read this repository but not send versions'}</dd>
      <dt>Main branch</dt>
      <dd>{repo.default_branch}</dd>
    </dl>
  )
}

function Coauthors() {
  const people = useStore((s) => s.githubPeople)
  const github = useStore((s) => s.github)
  if (!github?.account.signed_in || !github.repo) return null
  if (!people) return <p className="dialog-text">Reading the coauthors…</p>
  if (!people.coauthors.length) return <p className="dialog-text">The paper lists no coauthors yet.</p>
  return (
    <ul className="github-coauthors">
      {people.coauthors.map((c) => {
        const known = c.github && people.assignable.some((p) => p.login.toLowerCase() === c.github!.toLowerCase())
        return (
          <li key={c.initials}>
            <span className="github-coauthor-name">
              {c.name}
              <span className="github-coauthor-initials"> {c.initials}</span>
            </span>
            <select aria-label={`GitHub login of ${c.name}`} value={c.github ?? ''} onChange={(e) => void linkCoauthor(c.initials, e.target.value)}>
              <option value="">Not linked</option>
              {c.github && !known && <option value={c.github}>{c.github}</option>}
              {people.assignable.map((p) => (
                <option key={p.login} value={p.login}>
                  {p.name ? `${p.name} (${p.login})` : p.login}
                </option>
              ))}
            </select>
          </li>
        )
      })}
    </ul>
  )
}

/** Your GitHub account, the paper's repository, and which coauthor is which person on GitHub. */
export function GitHubDialog() {
  const open = useStore((s) => s.githubOpen)
  const signedIn = useStore((s) => !!s.github?.account.signed_in)
  const box = useDialogFocus(open)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      closeGitHub()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  if (!open) return null
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && closeGitHub()}>
      <div className="dialog wide" role="dialog" aria-modal="true" aria-label="GitHub" tabIndex={-1} ref={box}>
        <header className="dialog-head">
          <span>GitHub</span>
          <span className="spacer" />
          <button className="icon-button" aria-label="Close" onClick={closeGitHub}>
            <CloseIcon />
          </button>
        </header>
        <div className="dialog-body">
          <h4 className="dialog-section">Your account</h4>
          <Account />
          <h4 className="dialog-section">This paper’s repository</h4>
          <Repository />
          {signedIn && (
            <>
              <h4 className="dialog-section">Coauthors on GitHub</h4>
              <p className="pick-about">Link each coauthor to their GitHub login, so that their comments show their name and issues can be assigned to them.</p>
              <Coauthors />
            </>
          )}
        </div>
        <footer className="dialog-foot">
          <button
            className="button"
            onClick={() => {
              void loadGitHub()
              void loadPeople()
            }}
          >
            Check again
          </button>
          <span className="spacer" />
          <button className="button primary" onClick={closeGitHub}>
            Done
          </button>
        </footer>
      </div>
    </div>
  )
}
