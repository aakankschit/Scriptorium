# Review rounds

Managed by Scriptorium; you rarely edit anything here by hand.

- `sends.json` records every version sent: when, to whom, from which commit (also tagged `sent/<date>` in git), and each recipient's diff.
- `sent/<date>_<commit>/` keeps what was sent: the stamped PDF (manuscript, then SI), each document's `.tex`, and a `...-diff-for-XX.pdf` for each recipient who had an earlier version. The `.tex` files are the baselines every later diff is built against, so never delete them.
- Each round of comments gets a folder (`2026-11-02_surname/`) with `comments.json`, the ledger of numbered comments and replies, and views generated from it.

`scriptorium status` summarises who has which version and whose comments are back.
