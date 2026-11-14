# History: what changed, taking it back, and what was changed for each comment

Scriptorium keeps two kinds of history for a paper, and keeps them apart.

- **Checkpoints** are taken by the app: the whole paper before and after each of the assistant's turns, and before anything is restored. They are commits kept in the paper's own `.git` under `refs/scriptorium/`. Your branch, your staged files, your stash and your uncommitted work are not touched by them, and an ordinary `git push` does not send them. Checkpoints older than 30 days are dropped (the newest 100 are always kept).
- **Commits** are yours. The app does not commit for you, apart from what it already did (the first commit of a new paper, and the record of a send).

History needs the paper's folder to be the top of a git repository, and git-lfs when the paper uses it. Where that is not so, the status bar says "History off" and the rest of the app works as before.

## In the window

- **Status bar**: how many files differ from the last commit. Click it for the list.
- **History ▸ Compare with the Last Commit** (⇧⌘D): each open file is shown with what was there struck above what replaced it. **Put back** returns one change; **Restore this file…** returns the whole file, after a checkpoint of the paper as it is.
- **Under a turn in the chat**: the files the turn changed, with **Review** (the files compared with how they were before the turn) and **Undo**. Undo first says what will happen to each file. A file you have changed since the turn is left as it is. The review ledger is never rolled back.

## What was changed for each comment

A comment in the ledger can carry `changes`: the words taken out and the words put in for it. They are recorded

- when the assistant edits the text in a turn started from the comment's card (**Ask** or **Fix with**);
- when you mark a comment **applied**: the changes not yet tied to a comment are listed, and you tick the ones made for it.

From these the app says, on each card and on each row of the Reply tab, whether a comment's change still **stands**, was **edited later** (and for which comment), or is **no longer in the text**. A paragraph that was moved or rewrapped still stands.

- An edit the assistant asks to make names the comments whose changes it would rewrite, with the response you gave there. It informs; accepting is still your choice.
- The sidebar lists **Overlaps**: passages more than one comment has to do with.
- On a Reply row whose change was replaced, **Add a note to the response** adds a sentence naming the comment the later change was made for. The Google Doc is rebuilt from the responses, so the note reaches it like any other response.

## From the command line, and for the assistants

```
scriptorium history status            the last commit and the files changed since
scriptorium history turns             the assistant's turns that can be taken back
scriptorium history undo [--dry-run]  take back the last turn, file by file
scriptorium history restore REV -- PATH
scriptorium history list | checkpoint | changed A [B] | show REV PATH
```

Every assistant is told to use `scriptorium history undo` and `restore`, behind the usual approval, and never `git checkout`, `git reset`, `git stash` or `git clean`.

## Limits

- A checkpoint does not hold files git ignores (`data/raw/`, `.scriptorium/`), anything outside the paper's folder, or an untracked file over 50 MB that is not in Git LFS.
- If an assistant runs `git commit` or `git reset` itself, a checkpoint cannot put your branch back.
- Checkpoints are on the same disk as the paper: a safety net, not a backup.
