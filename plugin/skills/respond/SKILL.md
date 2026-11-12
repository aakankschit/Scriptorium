---
name: respond
description: Build the reply to a coauthor's round of comments with Scriptorium, once the walk is done and committed. Refreshes anchors, writes the comment/response table (markdown and Word), the diff since the version they read with every comment ID in its margin, and their own PDF with your replies threaded in; combines everyone who read one version into one table; optionally publishes the table to a Google Doc and shares it. Invoke when the user wants to send responses back.
---

# Respond to a round

Everything here is generated from the ledger, so it can be rebuilt any time: change a reply with `scriptorium ledger set`, then run this again. Run from the paper's root folder. If `scriptorium` is not found, tell the user to install it (`uv tool install "<path to Scriptorium>[google]"`) and stop.

## 1. Before building

1. Open comments: `scriptorium ledger list --open --round <R>`. Every comment the coauthor will read needs a response; offer the `review-walk` skill for any still open, or confirm with the user that they go out as open.
2. The fixes should be committed (`git status`): the diff stamps the commit it was built from, and an uncommitted build is marked `+dirty`. Suggest committing; do not commit without asking.
3. `scriptorium locate`, so every comment's line is where its sentence is now.

## 2. Build

```bash
scriptorium respond <R>              # one coauthor's round, e.g. WJ1
scriptorium respond <send id>        # everyone who commented on that version, e.g. 2026-11-08
```

In the round's folder (or `reviews/responses-<send>.*` for a send):
- `response.md` and `response.docx`: the table, one row per comment in document order: ID, page (blank for Word and Google rounds), section, their comment and the passage it is on, the response, the status, and where the change is now (`diff p. 5, l. 12`).
- `diff.pdf`: every change since the version they read, manuscript and SI, each comment ID in the right margin beside its passage (red open, green resolved). Built once and reused while the text is unchanged, so running again after editing replies takes seconds.
- `replied.pdf`, for a PDF round: their own PDF with each comment numbered and the reply threaded under it.

Check its output: comments it could not find in the diff (their "Now at" falls back to the source line), comments still without a response, and any LaTeX errors. `--no-diff` skips the diff (no LaTeX needed); `--rebuild` forces a fresh one.

`scriptorium ledger letter <R>` writes `letter.md`, the same replies as a point-by-point letter by section, for a coauthor or journal that wants prose rather than a table.

## 3. Send it back

Tell the user what to send: `response.docx` (or the markdown pasted into an email), `diff.pdf`, and `replied.pdf` for someone who annotates PDFs.

Or publish the table as a Google Doc, with the diff PDF beside it in the paper's Drive folder. Publishing again updates the same Doc, so its link stays good:

```bash
scriptorium publish <R> --dry-run          # what would be uploaded and shared
scriptorium publish <R> [--share]          # --share gives the coauthor commenter access; Google emails them
```

`--share` emails the coauthor: **ask the user before using it.** Publishing needs `scriptorium google login` once per computer. After publishing, suggest committing `reviews/` so the Doc's ID is kept.
