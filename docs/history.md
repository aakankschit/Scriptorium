# History: versions, what changed, taking it back, and what was changed for each comment

Scriptorium keeps two kinds of history for a paper, and keeps them apart.

- **Versions** are commits on your branch, and they are yours. The app makes one only when you press **Save a Version**, and pushes only when you press **Push**. (It also commits, as before, the first commit of a new paper and the record of a send.)
- **Checkpoints** are taken by the app: the whole paper before and after each of the assistant's turns, and before anything is restored or undone. They are commits kept in the paper's own `.git` under `refs/scriptorium/`. Your branch, your staged files, your stash and your uncommitted work are not touched by them, and a push does not send them. Checkpoints older than 30 days are dropped (the newest 100 are always kept).

History needs the paper's folder to be the top of a git repository, and git-lfs when the paper uses it. Where that is not so, the status bar says "History off" and the rest of the app works as before.

## In the window

- **Status bar**: how many files differ from the last version (click it for the list and the assistant's latest turns), how long ago the last version was saved (click it to save one), and how many versions are not pushed (click it to push).
- **Bars beside the lines** that changed since the last version: green for added, blue for changed, a red mark where lines were taken out. Click a bar to see what was there, with **Put back** and **Copy**.
- **History ▸ Compare with the Last Version** (⇧⌘D): each open file is shown with what was there struck above what replaced it. **Put back** returns one change; **Restore this file…** returns the whole file, after a checkpoint of the paper as it is.
- **History ▸ Compare With…**: the same against any other version: before the assistant's last turn, what each coauthor read (their latest send), a named version, or any earlier version.
- **History ▸ Save a Version…** (⇧⌘S): a title (a draft is filled in from the comments and files it holds), the changed files with tick boxes, and an optional name such as *submitted* or *revision 1*, kept as the tag `version/<name>` the way sends are kept as `sent/<id>`. Only the ticked files go into the version; files left unticked stay changed, and anything you staged in Terminal stays staged. Your own git hooks run as for any commit.
- **History ▸ Push Versions…**: where to (the remote's address and branch) and what (the versions not pushed), before anything is sent. Named versions and sends go with the versions they mark. **Check the Remote** asks the remote what it has; if it has versions this computer lacks, the dialog says to bring them in first with **History ▸ Get the Latest…**. A paper with no remote is told how to add one.
- **History ▸ Get the Latest…**: brings in the versions coauthors have pushed. Open files are saved first. A file that you changed and that is also coming in is saved as a version first. A checkpoint is taken before the merge, so the paper can be put back. A conflict is settled in **Choose What to Keep**, and **Cancel Getting the Latest…** puts the paper back. The window names who made each incoming version. **Not Now** leaves a conflict for later, and the status bar item **Getting the latest is not finished** opens it again. The status bar shows `↓ n` when versions are waiting. See [Working with coauthors on GitHub](collaboration.md#get-your-coauthors-versions).
- Open **Git history** in the sidebar to see the branch, number of changed files and last known push status. Select the push status to open the remote check. The timeline starts with the latest 80 entries. Filter by kind, switch between **Paper** and **This file**, or search for a title, tag, author, file or commit hash. **Load older activity** keeps the current search.
- Expand a saved version or agent edit and select a linked filename to see the text that changed in that entry. Versions are compared with their first parent. Agent edits show the file immediately before and after the turn. **Compare with draft** compares a version with the files open now. For a turn, the draft comparison starts before the turn.
- **Copy text** copies the file in front as it was then. **Name…** labels a version. **Restore the paper…** lists what would change and takes a checkpoint before restoring files.
- **Under a turn in the chat**, whatever the assistant's mode (Ask first, Accept edits or Auto): the files the turn changed, with **Review** (the files compared with how they were before the turn) and **Undo**. Undo first says what will happen to each file. A file you have changed since the turn is left as it is. The review ledger is never rolled back.

## Seeing changes in the PDF

In **Git history**, choose **Changes as PDF** on a version or assistant edit. The preview opens **Changes** and builds a marked-up PDF of the current paper. You can also start from **PDF diff** in a comparison banner or on a completed assistant turn. [Comparing earlier drafts in the preview](app-renders.md#comparing-earlier-drafts-in-the-preview) describes the comparison points, colors and rebuild controls.

## What was changed for each comment

A comment in the ledger can carry `changes`: the words taken out and the words put in for it. They are recorded

- when the assistant edits the text in a turn started from the comment's card (**Ask** or **Fix with**);
- when you mark a comment **applied**: the changes not yet tied to a comment are listed, and you tick the ones made for it.

From these the app says, on each card and on each row of the Reply tab, whether a comment's change still **stands**, was **edited later** (and for which comment), or is **no longer in the text**. A paragraph that was moved or rewrapped still stands.

- In the editor, the words changed for a comment that still stand are underlined, with the comment's ID after them.
- **Layers**: a passage as it read before any recorded change, then after each change made to it, whichever comment each was for, oldest first. Open it from the ID in the editor, **layers** on a card, or **show layers** on a Reply row. Each layer can be copied; the one before the newest can be put back in place of the newest, as an ordinary edit.
- An edit the assistant asks to make names the comments whose changes it would rewrite, with the response you gave there. It informs; accepting is still your choice, and **reopen** opens the other comment again. For an edit made without asking, the turn’s card shows the warning afterwards. For example, it can say "This turn rewrote text that was changed for JS1.03", worked out from the turn's checkpoints, with **Undo** beside it.
- The sidebar lists **Overlaps**: passages more than one comment has to do with.
- On a Reply row whose change was replaced, **Add a note to the response** adds a sentence naming the comment the later change was made for, and **Draft a new response** asks the assistant for one that fits the text as it is now. The Google Doc is rebuilt from the responses, so either reaches it like any other response.

## From the command line, and for the assistants

```
scriptorium history status            the last version and the files changed since
scriptorium history versions [PATH]   versions, the assistant's turns and sends, newest first
scriptorium history diff REV [-- PATH]   what changed since a version, send or turn, word by word
scriptorium history comment ID        what was changed for a comment, and whether it stands
                                      (--include-untrusted: also text from people who are not coauthors)
scriptorium history save -m TITLE [--name NAME] [-- PATH...]
scriptorium history name REV NAME     name a version (the tag version/NAME)
scriptorium history remote [--fetch]  where the branch stands against its remote
scriptorium history push
scriptorium history get-latest        bring in coauthors' versions (exit 1 when you must act)
scriptorium history turns             the assistant's turns that can be taken back
scriptorium history undo [--dry-run]  take back the last turn, file by file
scriptorium history restore REV [-- PATH...]
scriptorium history list | checkpoint | changed A [B] | show REV PATH
```

Every assistant is told to use `scriptorium history undo` and `restore`, behind the usual approval, and never `git checkout`, `git reset`, `git stash` or `git clean`. `history comment` leaves out the words of a GitHub issue from someone who is not a coauthor, and refuses `--include-untrusted` when an assistant runs it. [Why](collaboration.md#comments-from-people-who-are-not-coauthors). Reading the history (`status`, `versions`, `diff`, `comment`, `remote`) needs no approval; `save`, `name` and `push` are asked about, and the assistants are told to run them only when you ask.

`scriptorium doctor` (and **Check the Paper's Setup…**) notes a paper with no remote, versions not pushed, and a last version more than 14 days old with changes since.

## Limits

- A checkpoint does not hold files git ignores (`data/raw/`, `.scriptorium/`), anything outside the paper's folder, or an untracked file over 50 MB that is not in Git LFS.
- If an assistant runs `git commit` or `git reset` itself, a checkpoint cannot put your branch back.
- Checkpoints are on the same disk as the paper: a safety net, not a backup. Pushed versions are the backup.
- The app merges, and never rebases: nothing rewrites a version that exists. Checkpoints (`refs/scriptorium/`) are never fetched, merged or pushed.
