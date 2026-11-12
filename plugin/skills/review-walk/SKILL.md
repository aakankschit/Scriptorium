---
name: review-walk
description: Work through a round of coauthors' comments with the author, fastest first. Applies the triaged mechanical fixes (including suggested edits that map exactly) in one approved batch, then walks the remaining comments group by group in document order, with the drafter agent proposing rewrites, recording every outcome in the ledger. Invoke after review-intake, to resume a round, or with one comment ID (e.g. "review-walk WJ3.08") to handle a single comment.
---

# Review walk

Resolves ledgered comments with the author. Every outcome is written to the ledger as it happens (`scriptorium ledger set`), so a walk can stop and resume anywhere, and the `/comments` pane shows progress live. Run from the paper's root folder.

**Models.** This walk is meant to run in a Sonnet session. Prose is drafted by the `drafter` agent (Opus); ledger upkeep by `ledger-keeper` (Haiku). Do not draft rewrites in the main session beyond one-word fixes.

## Start

1. `scriptorium locate` so every line number is current.
2. `scriptorium ledger summary`, then `scriptorium ledger groups [--round R]`.
3. Tell the user the plan in a few lines: how many mechanical fixes, how many groups, which conflicts need their decision. If a single ID was given, skip to "Each group" for that comment's group.

## Mechanical batch

Comments with a `proposal` (set by the triager):
1. Show them in one table: ID, file:line, old → new.
2. On approval (the user may drop some), apply each with Edit, checking the `old` text is still on the line. Skip any that no longer match and say so.
3. `scriptorium ledger set <ID> --status applied --response "<what changed>"` for each.

## Conflicts

Before the groups, put each conflict to the user as a decision (AskUserQuestion, with each coauthor's position as an option). Record the decision; pass it to the drafter for the groups it touches.

## Each group, in document order

1. `scriptorium ledger show <ID>` for each comment in the group. Show the user the comments together (coauthor, ID, comment; for a suggestion, the sentence as sent and as suggested) and the current source lines.
2. Pick the route:
   - **A suggested edit** (type `Suggestion`) that reads well: adopt it, with the source's markup put back (the drafter does this when it is more than a word or two).
   - **Rewrite needed:** spawn `drafter` with the IDs and any decision. Show its replacement and replies.
   - **Question only:** draft the reply yourself in one sentence; no edit.
   - **Declining:** state the reason in one sentence for the user to confirm.
   - **Structural** (move, merge, cut sections): propose the plan only; the user decides.
3. On the user's yes (or their edited version), apply with Edit, keeping the file's line convention, then record each comment:
   `scriptorium ledger set <ID> --status applied|answered|declined|partial|deferred --response "<reply>"`
4. Move to the next group.

**Keep the user moving.** While they review one group, spawn the drafter for the next one or two groups in the background, so each proposal is ready when they get there; its result arrives as a message while you work, so carry on with the current group. Run `scriptorium locate` after every few edits so later line numbers stay right.

**Keep the drafter's caveats.** When the drafter flags something (a claim the data may not support, a number that is missing), show it to the user, and either put it in the reply or leave a `TODO` in the text; never drop it.

## Where rework remains (any time)

`scriptorium diff <round>` builds `diff.pdf` in the round folder: every change since the version the coauthor read, with each comment's ID in the right margin beside its passage, coloured by status (red open, amber partial or deferred, green resolved). It renders the paper, so offer it at a pause, not after every group.

## Finish (or pause)

1. `scriptorium ledger summary`: report the counts by status, and list what is still open (`scriptorium ledger list --open`).
2. Suggest a commit. After it, spawn `ledger-keeper` to record `--resolved-in HEAD` on the comments applied this session.
3. Offer the reply package: the `respond` skill.

## Rules

- Never close a comment without a response line: the response is what the coauthor reads.
- Never change a claim, number or citation beyond what the comment asks; anything bigger is the user's call.
- A comment you cannot resolve stays `open` (or `deferred` with a reason). Nothing is silently dropped.
