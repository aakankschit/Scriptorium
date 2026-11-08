# Review rounds

Managed by Scriptorium; you rarely edit anything here by hand.

- `sends.json` records every version sent: when, to whom, from which commit (also tagged `sent/<date>` in git), and each recipient's diff.
- `sent/<date>_<commit>/` keeps what was sent: the stamped PDF (manuscript, then SI), each document's `.tex`, and a `...-diff-for-XX.pdf` for each recipient who had an earlier version. The `.tex` files are the baselines every later diff is built against, so never delete them.
- Each round of comments gets a folder (`2026-11-02_surname/`) with what came back (`annotated.pdf`, or `manuscript.docx` and `SI.docx` from Word or a Google Doc's export), `comments.json`, the ledger of numbered comments and replies, and files generated from it: `comments.md` (the working view), and from `scriptorium respond`, `response.md` and `response.docx` (the comment/response table), `diff.pdf` (changes since the version they read, comment IDs in the margin) and `replied.pdf` (their PDF with your replies). `scriptorium ledger letter` writes `letter.md`, the same replies as a letter.
- `responses-<send>.md` (and `.docx`, `-diff.pdf`) puts everyone's comments on one version in one table, when more than one coauthor commented on it.
- `send --formats docx,gdoc` keeps the Word copies in `sent/` and records each coauthor's Google Docs in `sends.json`.
- `scriptorium publish` records each Google Doc and diff PDF it uploads (in `comments.json`, or `sends.json` for a send, which also holds the paper's Drive folder), so the next publish updates the same Doc.

`scriptorium status` summarises who has which version and whose comments are back.
