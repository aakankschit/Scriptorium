---
name: send-round
description: Send a version of the paper to coauthors with Scriptorium. Checks the text is committed and renders cleanly, sends a stamped PDF (and Word copies or each coauthor's own Google Docs when they comment there), with a diff for each coauthor against the version they last read, records and tags the send, and says what to send to whom. Invoke when the user wants to send a draft out, or asks who has which version.
---

# Send a round

`scriptorium send` makes the copies coauthors read and records exactly which commit they are, so their comments come back anchored to that text and their next diff shows every change since. Run from the paper's root folder. If `scriptorium` is not found, tell the user to install it (`uv tool install "<path to Scriptorium>[google]"`) and stop.

## 1. Who, and how they comment

- **Recipients** by the initials their comment IDs use (`--to JS,JD`). Names and emails come from `_authors.yml`, or `[coauthors.XX]` in `scriptorium.toml` for anyone else; `scriptorium status` lists who has which version.
- **How each comments.** The PDF is always made (annotating it in any PDF viewer works for everyone). Add, if anyone needs it:
  - `--formats docx`: Word copies of the manuscript and SI, for comments and tracked changes in Word;
  - `--formats gdoc`: each coauthor's own Google Doc of each document, in the paper's Drive folder, with their diff PDF beside it. Needs `scriptorium google login` once per computer (the user runs it; it opens their browser).
  - `--share` (with gdoc) shares each coauthor's Docs with them as a commenter, and Google emails them the links. **This emails people: ask the user before adding it.** Every recipient needs an email in `_authors.yml` or `scriptorium.toml`; send stops before rendering if one is missing.
- **A note** for the record and the tag: `-m "first full draft"`.

## 2. Before sending

1. `git status`: send refuses uncommitted text (the copy must match a commit). Suggest committing; never commit for the user without asking.
2. Optionally spawn `render-checker` (Sonnet): broken references, missing images, renumbered figures are better caught before coauthors see them.
3. `scriptorium send --to <...> [--formats ...] --dry-run`: shows what will be made, and for each coauthor whether they get a diff (since the version they last read) or none (their first, or no text change). Show the user this plan.

## 3. Send

On the user's go-ahead, the same command without `--dry-run`. It renders the paper (a minute or more), then:
- writes `reviews/sent/<date>_<commit>/`: the stamped PDF, each document's `.tex` (the baseline of every later diff), Word copies, and `<paper>-<date>-diff-for-JS.pdf` for each coauthor with an earlier version;
- with gdoc, uploads each coauthor's Docs (and shares them with `--share`);
- records the send in `reviews/sends.json`, tags the commit `sent/<date>`, and commits the record.

## 4. Tell the user what to send

Nothing is emailed except Google's sharing emails. List, per coauthor: the PDF (or Word files) to attach, their diff PDF if they have one, and their Google Doc links if made. Suggest `git push --follow-tags` if the paper has a remote. When comments come back, the `review-intake` skill takes them in.
