# Scriptorium, the desktop app

One window for a Quarto manuscript: its files, an editor, and a rendered preview that follows what you write. The `scriptorium` Python package is its backend.

[Download Scriptorium for macOS or Windows](../README.md#download-and-install). Both installers include the backend, Python, Quarto, TinyTeX, uv, Git and Git LFS.

## Starting a paper

- **New Paper…** (or **File › New Paper…**) creates a paper folder with sections, figure helpers, an example figure, review folder, and Python project from a preprint or journal template.
- Choose a uv environment, an existing conda environment, or decide later; fields and folder paths are validated before `scriptorium new` runs.
- Use **New Paper in This Folder…** to scaffold directly into an existing empty folder, or **Set Up This Folder…** to initialize an existing non-empty folder without touching drafts.
- **File › Update Paper Template…** previews the files that would change. For an older paper, confirm or choose its starting version. **Apply update** saves the current paper as a version first and lists any conflicts to resolve.

![Update Paper Template listing the files that would change](../docs/images/template-update.webp)

Details: [Starting a paper in the desktop app](../docs/app-papers.md).

## Editor and preview

- **Files and outline.** The sidebar lists the manuscript and included files in document order, followed by Supporting Information and other sources. The outline lists all headings; click one to jump there.
- **Data files.** In **Files › Data files**, click a filename to copy its path relative to the paper folder. Paste it straight into a code cell. The list updates when files are added, renamed or removed.
- **Editor.** CodeMirror with Markdown, YAML front matter, Python cells, and maths highlighting. External file changes reload automatically, or ask which version to keep if you were editing.
- **Preview and scroll sync.** Every save renders HTML in place (keeping the last good preview on error) and follows your cursor; double-click a sentence in the preview to jump to its source line.
- **PDF.** **Render › Render PDF** builds the PDF with the paper's own settings in the PDF tab. Renders run in a cache shadow so Quarto never writes generated files into the paper folder.
- **Changes.** Select an earlier version or assistant edit and choose **Build diff** to see a PDF with additions in blue and deletions in red brackets. You can also choose **PDF diff** on a completed edit.

Details: [How renders work](../docs/app-renders.md).

## Figures and the paper's Python

- The status bar always names the Python running your code cells, with a green or amber dot; click it (or **Render › Python Environment…**) to inspect, fix missing packages, or switch environments.
- Labeled Python figure cells get a **Run** (or **Save & Run**) button that runs that single cell in about a second without rendering the paper, showing the preview image and timing inline.
- Image lines (`![…](figures/x.png){#fig-x}`) show a collapsible inline thumbnail refreshed after each render.

Details: [Python environments and figure cells](../docs/app-python.md).

## References

- Type `@` in a `.qmd` to autocomplete from the paper's `.bib` or search your local Zotero app; **References › Insert Citation…** opens the full citation palette.
- Missing Zotero items are exported into `references.bib` and cited under their real key (braced when Pandoc requires it, such as `[@{smith:2021:J.Chem.}]`).
- Unknown keys are underlined and counted in the status bar (`33 references · 2 not found`); click the count to inspect `.bib` files, link a Zotero library or collection, or **Refresh from Zotero**.

Details: [References from Zotero](../docs/references.md).

## Review rounds and replies

- **Review › Send a Version…** prepares a stamped PDF for selected coauthors. Add Word files for tracked changes or separate Google Docs for online comments. Preview the recipients, formats and sharing before recording the send.
- **Review › Who Has What** shows each coauthor’s version and review status. Open **Import Review…** from their row to select that reviewer automatically.
- **Review › Import Review…** accepts annotated PDFs, Word comments and tracked changes, and Google Docs comments and suggestions. Comments appear beside the passages they refer to.
- **Review › Show Reply** opens the response table. Record your decision and response for each comment. Choose **Export reply…** for Word and Markdown tables. For PDF rounds, it also writes the reviewer’s PDF with your responses threaded under their annotations.
- From the Reply pane you can also publish a shared Google Doc. **Review › Build the Diff** compares the current paper with the version the reviewer read.

[Review guide](../docs/app-reviews.md) · [Optional terminal commands](../docs/command.md#review-and-template-windows)

## History and versions

- Change bars beside edited lines, side-by-side diffs (**History › Compare with the Last Version** and **Compare With…**), and explicit **Save a Version…** and **Push Versions…** (nothing commits or pushes unless you ask).
- Every assistant turn is checkpointed with **Review** and **Undo**, and the **History** sidebar lets you compare, copy text, or restore the paper.
- Per-comment change tracking shows whether a comment's edit still stands, was replaced later, or can be inspected layer by layer.

Details: [History and versions](../docs/history.md).

## Journal formats and export

- Switch between the paper's own format and journal layouts (**Journal layout**, **Submission layout**, **Template layout**) from the PDF tab's format menu without editing `_quarto.yml`.
- **File › Export Submission…** builds and verifies the upload bundle (`.tex`, figures, `.bib`, PDF, Supporting Information PDF, manifest, and optional `.zip`).
- **Journals…** lists available journals, lets you add ACS, RSC, Springer Nature, `.toml`, or Quarto extension journals, and updates `scriptorium.toml` (and optionally figure sizes) for the paper.

Details: [Journal formats](../docs/journal-formats.md#in-the-desktop-app).

## The assistant

In a [build from `main`](../docs/development.md#build-and-run), choose an **Agent** in the assistant pane to change how it works. Try **Manuscript Critic** for a read-only review, **Scientific Drafter** for proposed edits or **Coding Agent** for figure code. Open **Manage agents & rules…** to customize a role or save one with your paper. [Try the Methods Reviewer](../docs/custom-agents.md#try-the-methods-reviewer).

- Open the right-edge assistant pane (**Assistant › Show or Hide Assistant** or the spark button) to chat with Claude, ChatGPT (Codex), Gemini (Antigravity), or a local Ollama model on your own sign-in.
- Select prose or click **Edit** beside a Quarto code block and request changes in the same chat. Switch between writing and coding agents under the model picker. In **Ask first**, review and accept edits where they land.
- Open **Reviews** to get a read-only second opinion while you work. **Use in chat** turns the findings into an editable request.
- Messages carry the file, cursor line, selection and active review comment. **Ask …**, **Fix with …** and **Draft with …** connect comment cards and Reply rows to the assistant.
- Choose **New chat** to stack two conversations beside the editor and preview. **Expand** opens the wide view. Three or four chats use the preview space and keep the source editor available. **Show preview** brings the paper back without stopping the chats. Reopen the same paper to resume all four, including unsent messages and unapplied edits. Extra chats use private copies. Review and apply their changes file by file.
- Choose **Ask first**, **Accept edits**, or **Auto** per assistant. Gemini Auto handles routine reads and inspection commands and asks before edits.

Details: [The assistant in the window](../docs/app-assistant.md).

## Setup warnings

- `scriptorium doctor` checks run when a paper opens and after files change. If anything needs attention, the status bar counts the warnings (`3 setup warnings`); click it (or choose **Render › Check the Paper's Setup…**) for the grouped list and fixes.
- Figure-cell warnings are not counted (and are marked as for later) until the paper has a Python cell.
- Python status is shown separately in the status bar at all times rather than in this list.

## Keyboard shortcuts

| Action | macOS | Windows |
|---|---|---|
| New Paper | `⌘N` | `Ctrl+N` |
| Save | `⌘S` | `Ctrl+S` |
| Save All | `⌥⌘S` | `Ctrl+Alt+S` |
| Find in the editor | `⌘F` | `Ctrl+F` |
| Go to File | `⌘P` | `Ctrl+P` |
| Undo | `⌘Z` | `Ctrl+Z` |
| Toggle Sidebar | `⌃⌘S` | `Ctrl+B` |
| Toggle Comments | `⌥⌘C` | `Ctrl+Alt+C` |
| Toggle Preview | `⌥⌘P` | `Ctrl+Alt+P` |
| Toggle Render Log | `⌥⌘L` | `Ctrl+Alt+L` |
| Show or Hide Assistant | `⌥⌘K` | `Ctrl+Alt+K` |
| Show Reply | `⌥⌘G` | `Ctrl+Alt+G` |
| Render Preview | `⌘R` | `Ctrl+R` |
| Render PDF | `⇧⌘R` | `Ctrl+Shift+R` |
| Run Figure Cell | `⇧⌘↩` | `Ctrl+Shift+Enter` |
| Insert Citation | `⇧⌘C` | `Ctrl+Shift+C` |
| Export Submission | `⇧⌘E` | `Ctrl+Shift+E` |
| Compare with the Last Version | `⇧⌘D` | `Ctrl+Shift+D` |
| Save a Version | `⇧⌘S` | `Ctrl+Shift+S` |

## Building and testing

Use Node.js 22 and run these commands from the repository root.

```sh
cd app
npm ci
npm run dist:dmg
```

The macOS build fetches and verifies the pinned toolchain, builds the backend from this checkout and writes the app and DMG under `dist/next/`. Use `npm run toolchain` to prepare the tools separately. `TOOLCHAIN_CACHE` selects a download cache.

The installed toolchain includes `THIRD-PARTY-NOTICES` with component versions and licence texts. Native Windows packaging uses `npm run dist:nsis` on the Windows runner. [Development and tests](../docs/development.md#build-and-run)
