---
name: review-intake
description: Turn a coauthor's comments (an annotated PDF, the Word files they sent back, or the Google Docs they commented in) into a numbered, source-anchored round in the paper's review ledger. Numbers comments JS3.01-style, anchors each to its .qmd source line at the version they read, turns Word tracked changes and Google suggested edits into one suggestion per sentence, then has agents resolve uncertain anchors and triage the round. Invoke when comments come back on a draft.
---

# Review intake

Makes `reviews/<received>_<surname>/comments.json`, the ledger every later step works from, with `comments.md` (a generated table) beside it, and for a PDF `crops/`. Comment IDs are the coauthor's initials, their round and a number in document order (`JS1.01`). Everything goes through the `scriptorium` command; run it from the paper's root folder (the one holding `scriptorium.toml`). If `scriptorium` is not found, tell the user to install it (`uv tool install "<path to Scriptorium>[google]"`) and stop.

## 1. What came back, and from whom

From the user's message (the file names, the email), establish only what is missing:

- **Who.** Their initials as the paper knows them (`--from JS`): names and emails come from `_authors.yml` or `[coauthors.XX]` in `scriptorium.toml`. `scriptorium status` shows who was sent which version.
- **What.** One of:
  - an annotated PDF;
  - the Word files they sent back, one per document (`manuscript.docx`, `SI.docx`), given together;
  - their Google Docs, which `scriptorium send --formats gdoc` made: nothing to download.
- **Date received**, if the email's date differs from the comments' own (`--received YYYY-MM-DD`).

The version they read comes from the copy itself: `send` stamps the commit on every PDF page and in each Word file's properties, and records the Google Docs in `reviews/sends.json`. Pass `--commit <sha>` only for a copy that was not made by `send` (check `git log` around the date it went out); without either, anchoring uses today's text, which is fine when little has moved.

## 2. Take it in

```bash
scriptorium intake ~/Downloads/annotated.pdf --from JS
scriptorium intake ~/Downloads/manuscript.docx ~/Downloads/SI.docx --from JS
scriptorium intake --gdoc --from JS          # the Docs last sent to JS (or --gdoc 2026-11-08 for that send)
```

Options: `--round N` (default: their next), `--reviewer "Full Name"` for someone not in the paper's people, `--author "Name"` to keep only one person's marks from a shared file, `--diff on|off` (PDF: treat red struck text as latexdiff's), `--force` to rebuild a round, `--no-crops` (PDF).

Google needs `scriptorium google login` once per computer; if intake says it is not signed in, ask the user to run it (it opens their browser).

Check the printed summary against what the coauthor said they left:
- **The count.** Fewer usually means a reply thread (folded into its comment) or an empty stray note (dropped). In Google Docs, the user's own comments in their Doc are left out on purpose.
- **Suggested edits** (Word tracked changes, Google suggestions) are counted separately: one per sentence, however many keystrokes it took.
- **Marked resolved by the coauthor**: kept, flagged `resolved_in_source`.
- **Repeats and off-page notes** are reported by ID; repeats are already `duplicate`.
- **"need a location check"** lists the uncertain anchors.

## 3. Resolve uncertain anchors (Haiku)

If any comment needs a location check, spawn the `comment-reader` agent in the foreground and wait for it:

> Resolve the anchors of: <IDs>.

For more than about 15 IDs, split them across two or three agents run in parallel.

## 4. Triage (Sonnet)

Spawn the `triager` agent and wait for it:

> Triage round <prefix>. Earlier rounds without a ledger are in reviews/*.md.

## 5. Report

Run `scriptorium ledger summary` and `scriptorium ledger groups --round <prefix>`, then tell the user:
- the comment count, how many are anchored, suggestions, duplicates and praise
- each conflict between coauthors, in one line
- the groups, in document order, and how many mechanical proposals are ready
- that `/comments` opens the comment pane, and the `review-walk` skill works through the round

Do not start fixing comments here; that is `review-walk`.
