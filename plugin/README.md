# Scriptorium for Claude Code

The Claude Code side of [Scriptorium](../README.md). The `scriptorium` command does the bookkeeping (sends, diffs, reading comments, the ledger, the reply package); this plugin adds the steps that need judgment, as skills and agents that call it, and a pane to browse comments beside the conversation.

It needs [Claude Code](https://claude.com/product/claude-code) (`curl -fsSL https://claude.ai/install.sh | bash` or `brew install --cask claude-code`) and the `scriptorium` command installed (`uv tool install "<path to Scriptorium>[google]"`, see [docs/install.md](../docs/install.md)); in a paper whose CLI is missing, the status line says so.

| Skill | When |
|---|---|
| `send-round` | send a version to coauthors (PDF, Word, their own Google Docs), with a diff for each since what they last read |
| `review-intake` | comments came back (annotated PDF, Word files, Google Docs): number, anchor, check uncertain locations, triage |
| `review-walk` | work through a round with the author: mechanical fixes in one batch, then each group, rewrites drafted for approval |
| `respond` | the reply: comment/response table, diff with comment IDs in its margin, replied PDF; publish to Google Docs |
| `qmd-figure` | figures as code cells beside the prose: set up, preview one in a second, port script-made figures, check after a render |

| Agent | Model | Does |
|---|---|---|
| `comment-reader` | Haiku | places comments intake could not anchor with confidence |
| `triager` | Sonnet | kinds, links (repeats, related, conflicts), groups, exact proposals for mechanical fixes |
| `drafter` | Opus | replacement lines and a reply per comment, in the paper's conventions; proposes only |
| `ledger-keeper` | Haiku | locations after edits, resolving commits, status, importing old transcripts |
| `figure-porter` | Sonnet | moves one script-made figure into a cell and checks it pixel by pixel |
| `render-checker` | Sonnet | renders and reports broken references, missing or low-dpi images, slow cells |

`/comments` opens the pane: the selected comment (its page crop for a PDF; for Word and Google Docs its document and any suggested edit), its source line now and where it sits in the diff, with `f` to hand it to Claude, `a`/`d`/`x`/`o` to set its status, `n`/`p` to move, `v` to show closed ones. Status changes go through `scriptorium ledger set`.

Run sessions on Sonnet (`/model sonnet`); the agents pick their own models.

## Install

Requires [Claude Code](https://claude.com/product/claude-code) and the `scriptorium` CLI (see [Installing](../docs/install.md)):

```bash
claude plugin marketplace add aakankschit/Scriptorium   # or the path of a local checkout
claude plugin install scriptorium@scriptorium
```

After pulling changes, `/reload-plugins` (or a new session) picks them up.

## Develop

```bash
claude plugin validate plugin
claude plugin test plugin        # the pane's tests, tests/pane.test.ts
```
