# Scriptorium, the desktop app

One window for a Quarto manuscript: its files, an editor, and a rendered preview that follows what you write. The `scriptorium` Python package is its backend.

Built so far: the shell, editor and preview; review comments beside the text; the reply to a round kept in a Google Doc; and an assistant in the window (Claude, ChatGPT, Gemini or a local model, each on your own sign-in). Figure cells come next.

## What it does now

- **Files and outline.** The sidebar lists the manuscript and the files it includes, in document order, then the Supporting Information and the other sources. The outline shows the headings of the whole document; click one to go there.
- **Editor.** CodeMirror, with Markdown, YAML front matter, Python cells and maths highlighted. `⌘S` saves, `⌘F` finds, `⌘P` goes to a file. A file changed by another program is reloaded; if you were editing it, you are asked which version to keep.
- **Preview.** Every save renders the document to HTML and reloads the preview in place. The status bar shows rendering, rendered in N s, or failed. A failed render keeps the last good preview and shows the error in the log (`⌥⌘L`).
- **Scroll sync.** The preview scrolls to the sentence the cursor is on. Double-click a sentence in the preview to go to its source line. The link button in the preview's bar turns following off.
- **PDF.** `⇧⌘R` renders the PDF with the paper's own settings and shows it in the PDF tab.
- **Review comments.** A paper with review rounds gets a comments column (`⌥⌘C`) beside the editor. Each comment of the open file sits level with the sentence it is about, which the editor marks. Click a card to open it: the reviewer's mark on the page (click to enlarge), their words, your response, and buttons for Applied, Defer and Decline.
  - The cards follow their sentences as you type, before you save. A comment whose sentence is no longer anywhere is listed under **Removed text**, not beside the wrong line.
  - The sidebar's **Reviews** section lists the rounds with their open counts, and the comments in document order. Click a round to show only that round. **Open** and **All** at the top of the column choose whether closed comments show.
  - A status or a response is written to the round's `comments.json` straight away, as `scriptorium ledger set` does, and `comments.md` is regenerated. Nothing else writes to the ledger, except **Review › Record Where Comments Are Now** (what `scriptorium locate --all` does). A ledger changed by another program is read again.
- **Reply.** With review rounds, the right pane has a **Reply** tab (`⌥⌘G`) beside **Paper** (the preview). Reply keeps a round's comment/response table in a Google Doc, for the reviewer to read, and is where that Doc is written and discussed.
  - **Write | Doc | Diff** chooses what the pane shows. **Write** is the table to work in: one row per comment, in the Doc's order, with the reviewer's words, the status, and your response in a box. A response written here is the same one the comment's card shows beside the text, and is saved on leaving the box. Click a row's ID to see the comment beside its sentence.
  - The Doc is rebuilt from the responses, so they are edited here and not in Google Docs: an edit made in the Doc itself is replaced at the next update.
  - **Comments in the Doc.** What people say in the Doc's own comments is read from Google and shown in **Write**, under the row each is about (worked out from the words the comment was made on), or at the top when it is about the whole reply. Each can be replied to, resolved and reopened from the pane, and **Comment in the Doc** adds one of your own. All of this is posted to the Doc at once, where everyone it is shared with can read it.
    - Google gives an app no way to put a comment beside a place in the text. One made here is listed with the Doc's comments, and one about a row starts with the row's ID (`WJ3.04: …`) so its reader knows what it is about.
    - The comments are read when the tab is opened, after each update, when the window is come back to, and with the refresh button. The line above the table says how many are open and on which rows.
    - To edit or delete a comment you posted, use **Open in Google Docs**.
  - **Make the Google Doc** puts the table in a Doc in your Drive, in the paper's own folder there. Nothing goes to Google before you press it, and only you can open the Doc until you share it.
  - From then on the Doc's text is replaced, at the same link, a few seconds after a response or a status changes, whether you changed it on a card or something else changed the ledger. **Update automatically** turns that off; the pane then says the Doc is behind and offers **Update now**.
  - **Doc** shows the Doc as Google has it, fetched after each update (a read-only copy; **Open in Google Docs** opens the real one in your browser). Above it: how many comments are answered, which are not, and who the Doc is shared with.
  - **Share…** takes email addresses, the access they get (comment, view or edit) and a message. Google emails them the link. The people the paper has an address for are offered by name.
  - If the Google sign-in has expired, Google cannot be reached, or the Doc was deleted in Drive, the pane and the status bar say so, with the way past it (sign in again, try again, make a new Doc). A deleted Doc is never made again by itself.
  - **The diff.** **Build the diff** makes the PDF the table points into: the paper as it is now against the version the reviewer read, added text blue, deleted text red, each comment's ID in the margin beside its passage. With it, the table's *Now at* column gives a page and line of the diff; without it, only a source file and line. **Diff** shows the PDF in the pane.
    - It takes a few minutes the first time (both versions are rendered, then LaTeX runs on the difference) and seconds when the text has not changed. Answering comments is not held up meanwhile, and answers written during a build are kept.
    - The text is rendered in a copy of the paper in the app's cache, like the preview, so the paper's own `.tex` and PDFs are not rewritten. The PDF itself goes to the round's folder (`reviews/<round>/diff.pdf`).
    - When the Doc is next updated, the diff goes to Drive with it, linked from the top of the table, and whoever has the Doc is given the diff too.
    - The pane says when the diff is behind (the text changed, or statuses changed and its margin colours are old) and offers **Update the diff**. The share dialog warns if the diff is missing or behind.
    - A round whose PDF had no Scriptorium stamp does not record which version was read, and gets no diff here. `scriptorium diff WJ3 --since COMMIT` in a terminal builds one from a commit you name.
  - The ledger records the Doc and the diff (`round.publish` and `round.diff` in `comments.json`, and the Drive folder in `reviews/sends.json`), as `scriptorium publish` and `scriptorium diff` do. The other reply files (`response.docx`, `replied.pdf`) are still made by `scriptorium respond` in a terminal.
  - Google needs the backend's `[google]` part and a sign-in: `scriptorium google login --client FILE` the first time (`scriptorium google -h` says where the file comes from). After that the pane's **Sign in to Google** button is enough.
- **An assistant in the window.** The right pane's last tab (`⌥⌘K`) is a chat about the open paper with the assistant you choose. Each one is its maker's own command-line agent, started in the paper's folder and signed in by you in that program, so it runs on the plan you already pay for. The app starts the program and listens; it never sees or keeps the sign-in.
  - **Who.** The button at the top of the tab says who you are talking to, on which model, and how hard it thinks, and opens those three choices.

    | Assistant | Runs through | Signed in with |
    |---|---|---|
    | Claude | Claude Code, which comes inside the app | the sign-in Claude Code has on this Mac (your Claude plan), or an Anthropic API key |
    | ChatGPT | Codex (`codex app-server`) | `codex login`, with your ChatGPT plan |
    | Gemini | Antigravity (`agy acp`, the Agent Client Protocol) | `agy`, with your Google account |
    | On this Mac | Codex, pointed at Ollama | nothing: the model runs here and nothing leaves the computer |

    A program that is missing or signed out is shown as such, with what to run in Terminal; **Check again** looks afresh. A chat is with one assistant: choosing another starts a new one.
  - **Model and effort.** The models are the ones each program says it has, under their own names, the assistant's default first. Effort is how long the model thinks before it answers; the levels are the model's own, and **Auto** (where the program does not say what the default is) leaves it to the model. Both apply from the next message.
  - **How Claude signs in.** *Sign-in and keys* (the gear) offers two ways. **Your Claude plan** uses the sign-in Claude Code already has; usage counts against that plan's limits. **An Anthropic API key** is charged to your Anthropic account for what it uses: the key is encrypted with the Mac's Keychain, kept on this computer only, handed to Claude's process and to nothing else, and never shown again. Either way, before a word is sent the app asks the process what it is running on, and a chat that would run on anything other than what you chose is stopped.
  - **A note on terms.** Anthropic and OpenAI both allow you to run their agent under your own plan on your own computer, which is all this does. Both forbid an app from offering plan sign-in to other people, so a copy of this app given to someone else should use API keys, or their own installed programs and sign-ins.
  - **What goes along.** A message carries what you have in front of you: the file, the cursor's line, any selected text, and the review comment in hand. The chip above the message box shows it; its ✕ sends one message without it. Unsaved edits are saved first, so the assistant reads what you see.
  - **Nothing happens without your say.** An edit is shown where it would land: the editor shows the file as it would read, with the removed and added text marked, and **Accept**, **Reject** and **Back to the file** above it. The chat shows the same change as a diff. A command waits on a card with **Allow once**, **Always in this chat** and **Deny…**; a denial can say why, and the assistant is told. Questions come as choices to click, with room for an answer of your own. Your own settings in those programs do not relax this: here you are asked. Reading files, `git status`/`diff`/`log` and `scriptorium ledger show`/`list`/`summary` need no say.
  - **From a comment card.** **Ask …** starts a message about that comment. **Fix with …** hands the comment over to be resolved: Claude through the review-walk skill, the others by being told the steps. The edits wait for you like any other.
  - **Only Claude.** Your CLAUDE.md, skills and plugins (the scriptorium plugin among them) apply to Claude as they do in a terminal, and Claude alone has the window's four tools: `editor_state`, `open_location`, `show_comment`, `refresh_preview`. The others work from the context each message carries. Codex and Antigravity run with their own configuration, hooks and plugins.
  - **Local models.** Any model Ollama has can be chosen, but an agent's instructions and tools are a lot for a small model: below about 7 billion parameters it tends never to answer, and the picker says so. One made for tool use (the ones Ollama recommends for coding agents) is the place to start.
  - **The rest.** Answers stream in. **Stop** ends the turn under way and keeps the chat. A message sent while the assistant is at work waits its turn. With an API key the bar shows what the chat has cost so far, as Claude Code estimates it; on a plan there is no price to show. **New chat** starts over; the last chat about a paper with each assistant can be gone back to.
  - Claude Code's own executable comes inside the app (about 320 MB of its size), so the app does not depend on a `claude` installed elsewhere.

## Renders never write in the paper

Quarto renders in a *shadow* of the paper, in `~/Library/Caches/Scriptorium/shadows/`. The documents and `_quarto.yml` are copied there; everything else is linked. So a render does not overwrite a tracked `manuscript.tex`, `_output/` or `.gitignore`, and `git status` is the same before and after. Delete the cache folder whenever you like; it is rebuilt on the next render.

The preview numbers sections only if the PDF does, so a paper with hand-typed section numbers is not numbered twice.

## Build and run

Needs Node (built and tested with 25), [Quarto](https://quarto.org), and the `scriptorium` command on your PATH:

```sh
uv tool install -e '.[google]' --force     # from the repository root: the backend
cd app
npm install
npm run dist                               # builds dist/mac-arm64/Scriptorium.app
open dist/mac-arm64/Scriptorium.app
```

Then **File › Open Paper…** and choose the paper's folder. To open one from the command line:

```sh
open -a "$PWD/dist/mac-arm64/Scriptorium.app" --args ~/path/to/paper
```

The app is signed for this computer only. To use it from Applications, drag `Scriptorium.app` there.

While working on the app itself, `npm run dev` starts it with live reload.

## Tests

```sh
npm test            # unit tests (vitest)
npm run e2e         # builds, then drives the real app on a scratch paper (Playwright)
npm run typecheck
```

The end-to-end tests need Quarto and a LaTeX installation. Their windows open without taking the keyboard. `e2e/debug.mjs` opens the app on any folder and saves a picture of the window, which is how to look at a change.

No test talks to an assistant or to Google, spends anything, or sees your key or any sign-in: every test launch runs Claude on a stand-in, and the other assistants' programs are stand-ins (`e2e/fake-codex.mjs`, `e2e/fake-acp.mjs`) or "not installed". The exception is opt-in: `SCRIPTORIUM_LIVE=claude,chatgpt,gemini npx vitest run tests/live.test.ts` has a three-message exchange with each named assistant on a made-up paper, on your own plans. The Claude tests run the app on a stand-in for the Agent SDK (`e2e/fake-claude.mjs`), which streams words, asks for approvals and puts questions as a real session does; there the key is kept in memory only.

To run the end-to-end tests on a built app instead of the development build, name its executable: `SCRIPTORIUM_PACKAGED="$PWD/dist/mac-arm64/Scriptorium.app/Contents/MacOS/Scriptorium" npx playwright test`.

No test talks to Google or sees your sign-in. The Reply tests run the real backend on a stand-in for Google (`tests/serve_fake_google.py` in the repository root, started with `uv run`), which records what it was sent for the tests to read.

One check does use the real Google, and runs only when asked for:

```sh
SCRIPTORIUM_LIVE_GOOGLE=1 npx playwright test e2e/live-google.spec.ts
```

It works on a made-up paper with whoever is signed in (`scriptorium google status`): it makes a folder, a Doc and a diff PDF named "Scriptorium live check", shares them with nobody, checks that the Doc is replaced in place and shown in the pane, posts one comment and one reply in the Doc and checks they are still there after its text is replaced, and puts all three in the Drive's bin.

## Layout

| Folder | What is in it |
|---|---|
| `src/main/` | The main process: the backend process, the render queue, the shadow, the file watcher, the assistants (`assistant.ts`, and `claude.ts`, `codex.ts`, `acp.ts`, `ollama.ts` for each) and the API key (`secrets.ts`) |
| `src/preload/` | The bridge to the window (`index.ts`) and the script that runs inside the preview (`preview.ts`) |
| `src/renderer/` | The window: React components, the editor, the store |
| `src/shared/` | Types, the JSON-RPC client, and the text matching behind scroll sync |

Settings are kept in `~/Library/Application Support/Scriptorium/settings.json`. `backendCommand` there sets how the backend is started (default `scriptorium`).
