# Scriptorium, the desktop app

One window for a Quarto manuscript: its files, an editor, and a rendered preview that follows what you write. The `scriptorium` Python package is its backend.

Built so far: the shell, editor and preview; review comments beside the text; and the reply to a round kept in a Google Doc. Claude in the window and figure cells come next.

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
- **Reply.** With review rounds, the right pane has two tabs: **Paper** (the preview) and **Reply** (`⌥⌘G`). Reply keeps a round's comment/response table in a Google Doc, for the reviewer to read.
  - **Make the Google Doc** puts the table in a Doc in your Drive, in the paper's own folder there. Nothing goes to Google before you press it, and only you can open the Doc until you share it.
  - From then on the Doc's text is replaced, at the same link, a few seconds after a response or a status changes, whether you changed it on a card or something else changed the ledger. **Update automatically** turns that off; the pane then says the Doc is behind and offers **Update now**.
  - The pane shows the Doc as Google has it, fetched after each update (a read-only copy; **Open in Google Docs** opens the real one in your browser). Above it: how many comments are answered, which are not, and who the Doc is shared with.
  - **Share…** takes email addresses, the access they get (comment, view or edit) and a message. Google emails them the link. The people the paper has an address for are offered by name.
  - If the Google sign-in has expired, Google cannot be reached, or the Doc was deleted in Drive, the pane and the status bar say so, with the way past it (sign in again, try again, make a new Doc). A deleted Doc is never made again by itself.
  - **The diff.** **Build the diff** makes the PDF the table points into: the paper as it is now against the version the reviewer read, added text blue, deleted text red, each comment's ID in the margin beside its passage. With it, the table's *Now at* column gives a page and line of the diff; without it, only a source file and line. The **Table | Diff** switch shows the PDF in the pane.
    - It takes a few minutes the first time (both versions are rendered, then LaTeX runs on the difference) and seconds when the text has not changed. Answering comments is not held up meanwhile, and answers written during a build are kept.
    - The text is rendered in a copy of the paper in the app's cache, like the preview, so the paper's own `.tex` and PDFs are not rewritten. The PDF itself goes to the round's folder (`reviews/<round>/diff.pdf`).
    - When the Doc is next updated, the diff goes to Drive with it, linked from the top of the table, and whoever has the Doc is given the diff too.
    - The pane says when the diff is behind (the text changed, or statuses changed and its margin colours are old) and offers **Update the diff**. The share dialog warns if the diff is missing or behind.
    - A round whose PDF had no Scriptorium stamp does not record which version was read, and gets no diff here. `scriptorium diff WJ3 --since COMMIT` in a terminal builds one from a commit you name.
  - The ledger records the Doc and the diff (`round.publish` and `round.diff` in `comments.json`, and the Drive folder in `reviews/sends.json`), as `scriptorium publish` and `scriptorium diff` do. The other reply files (`response.docx`, `replied.pdf`) are still made by `scriptorium respond` in a terminal.
  - Google needs the backend's `[google]` part and a sign-in: `scriptorium google login --client FILE` the first time (`scriptorium google -h` says where the file comes from). After that the pane's **Sign in to Google** button is enough.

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

No test talks to Google or sees your sign-in. The Reply tests run the real backend on a stand-in for Google (`tests/serve_fake_google.py` in the repository root, started with `uv run`), which records what it was sent for the tests to read.

One check does use the real Google, and runs only when asked for:

```sh
SCRIPTORIUM_LIVE_GOOGLE=1 npx playwright test e2e/live-google.spec.ts
```

It works on a made-up paper with whoever is signed in (`scriptorium google status`): it makes a folder, a Doc and a diff PDF named "Scriptorium live check", shares them with nobody, checks that the Doc is replaced in place and shown in the pane, and puts all three in the Drive's bin.

## Layout

| Folder | What is in it |
|---|---|
| `src/main/` | The main process: the backend process, the render queue, the shadow, the file watcher |
| `src/preload/` | The bridge to the window (`index.ts`) and the script that runs inside the preview (`preview.ts`) |
| `src/renderer/` | The window: React components, the editor, the store |
| `src/shared/` | Types, the JSON-RPC client, and the text matching behind scroll sync |

Settings are kept in `~/Library/Application Support/Scriptorium/settings.json`. `backendCommand` there sets how the backend is started (default `scriptorium`).
