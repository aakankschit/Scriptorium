# Scriptorium, the desktop app

One window for a Quarto manuscript: its files, an editor, and a rendered preview that follows what you write. The `scriptorium` Python package is its backend.

Built so far: the shell, editor and preview; review comments beside the text; the reply to a round kept in a Google Doc; and an assistant in the window (Claude, ChatGPT, Gemini or a local model, each on your own sign-in); figure cells run from the editor, with the paper's Python environment shown, checked and chosen in the window; a New Paper window; and the PDF set as a journal sets it, with the bundle a journal is sent.

The app runs on macOS 13 or later on Apple silicon and Windows 10/11 (x64). On Windows, it uses the standard window frame and menu bar. Choose **File › Exit** to quit. [Keyboard shortcuts](#keyboard-shortcuts)

## What it does now

- **New Paper.** **New Paper…** on the opening screen, or **File › New Paper…**, makes a paper's folder with everything the app and the `scriptorium` command expect in it: the manuscript and one file per section, the figure helpers and an example figure with its data, the settings, the review folder, and the paper's own Python project. The window is laid out as a new-project window usually is: the templates on the left (the generic preprint, and one for each journal the backend knows; a journal you added in **Journals…** is among them, and a paper for it is laid out as its publisher's papers are and then made that journal's, figure sizes included), the fields in the middle, and on the right the folder that will be made, which changes as you choose.
  - **The fields.** A title; where to put it (a folder you choose, and the paper's own folder name, offered from the title); the author's name and email (from git's settings), ORCID and affiliation; a senior author if that is someone else; whether there is a Supporting Information document; the Python; and whether figure exports and review PDFs go in Git LFS.
  - **The Python** is one of three: a new uv environment in the paper's folder, built from the paper's `pyproject.toml` (with **Build it now** ticked, uv downloads the packages, which can take a minute; unticked, it is left for `uv sync` or the status bar's fix later); a conda environment on this computer, which the paper's settings then name; or decided later.
  - **Create** first checks the fields and the folder, and says what is wrong beside the field it is wrong in: a folder that exists with things in it is refused, as is one you cannot write in. Then it runs `scriptorium new` (the same command as in a terminal, which makes the first commit too), showing what it prints as it goes, and opens the paper. If it stops with an error the window stays, with what was printed and what was and was not made (the files, the environment, the commit); **Back to the Fields** keeps what you typed.
  - Nothing about the layout is kept in the app: the templates, the defaults and the tree all come from the backend (`scriptorium new --describe` and `scriptorium new NAME --tree`), so a template that changes shows as it is.
  - **Working in a folder you already have.** To place files directly inside an existing empty folder without creating a nested subfolder, tick **Put files straight into this folder** in **New Paper…**, choose **File › New Paper in This Folder…**, or click **New Paper in This Folder…** when that empty folder is open. To initialize an existing non-empty folder (writing `scriptorium.toml` and `code/figlib.py` without modifying existing drafts), choose **File › Set Up This Folder…** or click **Set Up This Folder…** in the unconfigured folder view (`paper.init`).
- **References from Zotero.** Type `@` in a `.qmd` and the paper's references that match are listed; the last row searches the Zotero app on this computer. **References › Insert Citation…** opens a palette with the paper's references and Zotero's: an item the paper lacks is added to its `references.bib` and cited under that entry's key, written in braces when Pandoc needs them (`[@{smith:2021:J.Chem.}]`). Keys the paper does not have are underlined, and the status bar counts them (`33 references · 2 not found`); click it for the paper's `.bib` files, the Zotero library and collection the paper is linked to, and **Refresh from Zotero**. Zotero is only read, and a closed Zotero changes nothing else. How it works, and what it needs in Zotero: [docs/references.md](../docs/references.md).
- **Files and outline.** The sidebar lists the manuscript and the files it includes, in document order, then the Supporting Information and the other sources. The outline shows the headings of the whole document; click one to go there.
- **Editor.** CodeMirror, with Markdown, YAML front matter, Python cells and maths highlighted. A file changed by another program is reloaded; if you were editing it, you are asked which version to keep.
- **Preview.** Every save renders the document to HTML and reloads the preview in place. The status bar shows rendering, rendered in N s, or failed. A failed render keeps the last good preview and shows the error in the render log.
- **Scroll sync.** The preview scrolls to the sentence the cursor is on. Double-click a sentence in the preview to go to its source line. The link button in the preview's bar turns following off.
- **PDF.** **Render › Render PDF** renders the PDF with the paper's own settings and shows it in the PDF tab.
- **The paper's Python.** The status bar always names the Python that runs the paper's code cells: `Python 3.12 · .venv (uv)`, `Python 3.11 · conda TACTICS`, `Python 3.14 · Homebrew`. The preview, the PDF and a cell run by itself all use that one interpreter. The dot beside it is green when it has what the paper needs and amber when it does not, with the trouble in a few words (`lacks 2 packages`, `not found`). Click it for the **Python environment** dialog (also **Render › Python Environment…**).
  - **What is in use.** The kind of environment (one made by uv, another venv, a conda environment, or a Python that is in no environment, such as Homebrew's), its version, the interpreter's path, and whether the paper's settings name it or it was chosen automatically.
  - **How it is chosen.** The `python` key in `scriptorium.toml` accepts a path, `"uv"` or `"conda:NAME"`. New papers default to `"uv"`, which selects `.venv/bin/python` on macOS and `.venv\Scripts\python.exe` on Windows. With no key, Scriptorium looks in the paper's folder (`.venv` first), then uses the path `uv sync` would create for a uv project, then checks for the conda environment named in `environment.yml`, then looks for Python on `PATH`. The app passes the chosen interpreter to Quarto through `QUARTO_PYTHON` with its environment activated.
  - **What is missing.** The interpreter is run once and asked which packages it has. A paper with Python cells needs Jupyter's parts for Quarto to run them (`ipykernel`, `nbclient`, `nbformat`, `pyyaml`, and `jupyter-cache` when `_quarto.yml` caches), and whatever its own code imports: `matplotlib`, and the imports of the figure helpers and of the cells. A paper with no Python cells needs nothing, and is not told to install anything. What is missing is said in a sentence, with the one command that adds it for that kind of environment (`uv add …` in a uv project, `uv pip install --python …` for a bare uv environment, `… -m pip install …` for a venv, `conda install -n NAME …` for conda, or `-p FOLDER` when the environment belongs to another conda install or is kept in a folder of its own, with `mamba` or `micromamba` in its place when that is what is installed) and a **Copy** button. Packages are never installed into a Python that is in no environment: there the command makes the paper a `.venv`, with everything the paper needs. Run the command from the paper's folder in Terminal or PowerShell. The app checks the environment again when you return to its window.
  - **Or run it here.** *run it here…* under the command shows it once more, exactly as it will be run: each program by its full path, and conda told not to stop and ask (`-y`). Nothing has run yet. **Run** runs that command and no other, in the paper's folder, without a shell; the dialog closes and what the command prints goes to the log drawer, where the render log is (**Show the render log** puts it away). When it ends the environment is checked again, and the preview rendered if nothing is missing any more. Before running, the app asks the backend afresh what the fix is, and refuses if it is no longer the command you were shown. A fix whose program was not found (a uv environment with no `uv` on your PATH) can only be copied.
  - **A kernel of another Python.** If a Jupyter kernel is registered for your whole account (`ipykernel install --user` makes one) and starts some other interpreter, Quarto may run the cells with that one, whatever is chosen here. The dialog says so, with the command that removes it. A venv that has its own kernel is not affected: Quarto prefers the kernel of the environment in use.
  - **Choosing another.** The environments found on this computer are listed: those in the paper's folder, conda's (asked of `conda`, `mamba` or `micromamba`, whichever is installed; if it does not answer, taken from its own record of them, `~/.conda/environments.txt`, and its `envs` folders, and the dialog says so), and the other Pythons on your PATH. Choosing one writes the `python` key into `scriptorium.toml` in the form that still means the same on a coauthor's computer (`uv`, `conda:NAME`, a path from the paper's folder), changing nothing else in the file; then the environment is checked and the preview rendered again with it. **Automatic** takes the key out. **Choose another interpreter…** takes any `python` by its file. **Check again** looks at everything afresh.
- **Figure cells.** In a `.qmd`, each Python cell that can be run by itself has a **Run** button on its opening line. That is every cell with a label, its own (`#| label: fig-x`) or its figure block's (`::: {#fig-x}`); the setup cell, the one that loads the figure helpers, runs before each and is not run alone. Where two cells stand under one label (a figure block split into a cell that loads and a cell that draws), the first has the button: it is the one the backend runs for that label.
  - **Run** runs that one cell with the paper's Python, as `scriptorium fig run` does, in about a second and without rendering the paper. What it drew shows in a block under the cell, with the time it took; a cell slower than the paper's limit (`max_cell_seconds`) is flagged. A cell that fails shows the end of its error there instead, pointing at the line of the paper. If the failure is a missing package, the block leads to the Python environment dialog.
  - A cell is run as the file has it on disk. With unsaved edits in the file the button reads **Save & Run** and does both, so what runs is what you see. After further edits the block stays, marked as being of the cell as it was.
  - The picture is the preview the backend writes to `.scriptorium/preview/` in the paper's folder; `figures/` is not touched by a run.
  - A line that places a figure from a file (`![…](figures/x.png){#fig-x}`, or `![](figures/fig-x)` with the extension left to the format) has the picture under it, small. **▾ picture** at the end of the line puts it away. The pictures are read again after each render, which is when the cells export them.
- **Setup warnings.** The checks `scriptorium doctor` makes are run when a paper is opened and after its files change. If any need attention, the status bar counts them (`3 setup warnings`); click for the list, grouped by what they are about, each with what to do (also **Render › Check the Paper's Setup…**). What doctor says about figure cells is not counted, and is marked as for later, until the paper has a Python cell. The Python is left out of this list: the status bar shows it all the time.
- **Journal formats.** With the PDF showing, the button beside **Preview | PDF** says which format it is set in, and opens the formats the backend lists (`format.list`), by journal: the paper's own journal first (the one `journal` in `scriptorium.toml` names), then the paper's own format, then the other journals. Each journal has its layouts in plain words (**Journal layout**, **Submission layout**, and for some a **Template layout**), with what the backend says of each, and which one the journal is sent. A format the installed LaTeX cannot set is greyed, with what it lacks.
  - Choosing one renders the PDF in it. The backend makes the app's copy of the paper ready (`format.prepare` puts a Quarto extension and a metadata file under the copy's `_extensions/`; nothing goes in the paper, and its `_quarto.yml` is not touched), and Quarto is run with what the backend says to run. Open **Render notes** above the finished PDF to read the notes, including the bibliography entries whose notes the reference style prints. The render log names the format, and carries the backend's notes (that a reference to a section reads "the Methods section" in a journal that does not number sections, say).
  - Each format's PDF is kept by itself in the app's cache, so going back to another format shows its last render at once. The choice is remembered for the paper. A document a journal has no layout for is set in the paper's own format, and the log says so.
- **Export Submission.** **File › Export Submission…** builds what a journal is sent: the manuscript as one LaTeX file, its figures, the bibliography, the PDF those files give, the Supporting Information as a PDF, and a manifest. You choose the journal (the paper's own first), the layout (the one the journal is sent, unless you choose another), the folder to write in, and whether to make a `.zip` as well: the one to upload, which holds what the journal's publisher takes in one (for ACS the LaTeX file and what it reads, with the PDFs left in the folder; for RSC everything), as the manifest says.
  - The folder is outside the paper's own: one beside it is offered (`<paper>-<journal>-submission`), and one inside the paper is refused. An earlier bundle in it is replaced; other files in it, or a `.zip` of its name that an export did not make, are refused.
  - The backend does the work (`export.run`, some minutes: it renders the paper, then compiles the bundle's own files twice to prove they are enough), and what it says it is doing shows as it goes. It cannot be stopped half way.
  - Afterwards the window shows where the bundle is, its manifest (which lists what the journal's author guidelines ask for, with the day they were read, and what was not checked), the backend's notes, and anything left to fix before it is sent; **Show in Finder** on macOS or **Show in Explorer** on Windows reveals the `.zip` or folder. A bundle that does not compile is not written: the window says so, with the lines of the LaTeX log the backend returns.
- **Journals.** **Journals…**, at the foot of the PDF's format menu and beside the journal in Export Submission, lists every journal the backend knows (`journal.list`): its names and publisher, where it comes from (it comes with Scriptorium, you added it, or it is a file of the paper's), and how it is typeset on this computer, or why it cannot be (the LaTeX files that are missing, or what is wrong with its definition). The paper's own journal is first.
  - **Journal of Cheminformatics** comes with Scriptorium. If its template is missing, choose **Download template…**. After you agree, Scriptorium downloads the LaTeX template from Springer Nature’s website and keeps it in your Scriptorium settings folder for your papers.
  - **Add a journal**, five ways. *An ACS journal*: any journal the installed achemso class knows, found by typing part of its name (`org lett`, `chem mater`), not its code. *An RSC journal*: by its name. For *A Springer Nature journal*, enter its name and choose its reference style. *A definition file*: a `.toml` you wrote. *A Quarto journal format*: a folder that holds the extension, or `org/name` on GitHub. A journal you add goes into your own folder of journals, which the window names, and from then on is in the format menu and the export window.
  - A format named as `org/name` would be downloaded. The window says so first (what, from where, with `quarto add`) and sends nothing to the backend until you press **Download and add it**.
  - **Remove…** takes one of your own out, after a second press. A journal that comes with Scriptorium cannot be removed.
  - **Use for this paper** makes a journal the paper's own: the one `journal` line of `scriptorium.toml`. The paper's figures are drawn at sizes kept in the paper's own settings, so if those are not the journal's, the window shows the two side by side and asks: **Make the figures follow the journal** rewrites the sizes (every figure is then drawn again at the next render), **Keep the paper's sizes** leaves them. A paper that sets no figure sizes at all draws its figures at the figure helpers' defaults; the window says so, shows the journal's sizes, and offers to write them into `scriptorium.toml`. Sizes the paper keeps as an inline table (`figure = {…}`) are not rewritten: the window says to change them by hand.
- **Review comments.** A paper with review rounds gets a comments column beside the editor. Each comment of the open file sits level with the sentence it is about, which the editor marks. Click a card to open it: the reviewer's mark on the page (click to enlarge), their words, your response, and buttons for Applied, Defer and Decline.
  - **Importing a review.** Choose **Review › Import Review…** (or **Import…** in the sidebar's **Reviews** section) and choose, paste, or drop an annotated PDF or returned Word `.docx` files. Scriptorium inspects annotations and any `scriptorium send` build stamp first, copies the file into `reviews/<round>/` (leaving the original untouched), crops annotations, and anchors comments beside their source lines immediately.
  - The cards follow their sentences as you type, before you save. A comment whose sentence is no longer anywhere is listed under **Removed text**, not beside the wrong line.
  - The sidebar's **Reviews** section lists the rounds with their open counts, and the comments in document order. Click a round to show only that round. **Open** and **All** at the top of the column choose whether closed comments show.
  - A status or a response is written to the round's `comments.json` straight away, as `scriptorium ledger set` does, and `comments.md` is regenerated. Nothing else writes to the ledger, except **Review › Record Where Comments Are Now** (what `scriptorium locate --all` does). A ledger changed by another program is read again.
- **Reply.** With review rounds, the pane beside the editor has a **Reply** tab next to **Paper** (the preview). Reply keeps a round's comment/response table in a Google Doc, for the reviewer to read, and is where that Doc is written and discussed.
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
- **History and versions.** Bars beside the lines changed since the last version; **History › Compare with the Last Version** and **Compare With…** (before the assistant's last turn, what each coauthor read, a named or any earlier version), each change with **Put back**; **Save a Version…** with the files you tick and an optional name; **Push Versions…** after saying where to and what; a **History** list in the sidebar with Compare, Copy text and Restore the paper; every assistant turn with **Review** and **Undo**; and for each review comment the change made for it, whether a later change replaced it, and the passage layer by layer. Nothing commits or pushes unless you ask. How it works: [docs/history.md](../docs/history.md).
- **An assistant in the window.** The pane at the window's right edge is a chat about the open paper with the assistant you choose. It is a pane of its own, beside the preview and the reply, so the rendered paper or the responses stay in view while you talk. Use **Assistant › Show or Hide Assistant** or the spark button to open the pane. The assistant works on the same files you do: the prose and the figure cells in the `.qmd` files (as edits that wait for you or are made at once, as you choose) and the responses in the review ledger (**Draft with …** on a row of the reply asks it to propose one, recorded only when you agree). Each one is its maker's own command-line agent, started in the paper's folder and signed in by you in that program, so it runs on the plan you already pay for. The app starts the program and listens; it never sees or keeps the sign-in.
  - **Who.** The button at the top of the tab says who you are talking to, on which model, and how hard it thinks, and opens those three choices.

    | Assistant | Runs through | Signed in with |
    |---|---|---|
    | Claude | Claude Code, which comes inside the app | the sign-in Claude Code has on this computer (your Claude plan), or an Anthropic API key |
    | ChatGPT | Codex (`codex app-server`) | `codex login`, with your ChatGPT plan |
    | Gemini | Antigravity (`agy acp`, the Agent Client Protocol) | `agy`, with your Google account |
    | On this Mac / On this PC | Codex, pointed at Ollama | nothing: the model runs here and nothing leaves the computer |

    The app shows how to install or sign in to a missing or signed-out CLI. Select **Check again** after setup. Choosing another assistant starts a new chat. [Assistant setup](../docs/install.md#4-assistants-in-the-window-agentic-clis)
  - **Model and effort.** The models are the ones each program says it has, under their own names, the assistant's default first. Effort is how long the model thinks before it answers; the levels are the model's own, and **Auto** (where the program does not say what the default is) leaves it to the model. Both apply from the next message.
  - **How Claude signs in.** *Sign-in and keys* (the gear) offers two ways. **Your Claude plan** uses the sign-in Claude Code already has; usage counts against that plan's limits. **An Anthropic API key** is charged to your Anthropic account for what it uses: the key is encrypted by Keychain on macOS or DPAPI on Windows, kept on this computer only, handed to Claude's process and to nothing else, and never shown again. Either way, before a word is sent the app asks the process what it is running on, and a chat that would run on anything other than what you chose is stopped.
  - **A note on terms.** Anthropic and OpenAI both allow you to run their agent under your own plan on your own computer, which is all this does. Both forbid an app from offering plan sign-in to other people, so a copy of this app given to someone else should use API keys, or their own installed programs and sign-ins.
  - **What goes along.** A message carries what you have in front of you: the file, the cursor's line, any selected text, and the review comment in hand. The chip above the message box shows it; its ✕ sends one message without it. Unsaved edits are saved first, so the assistant reads what you see.
  - **How much it does without asking.** The button under the message box names the mode and changes it. The choice is for the assistant in use, takes hold at once in a chat under way (something already waiting still waits for its answer), and is kept between launches. It is the mode in force whatever mode your own settings in those programs name.
    - **Ask first.** An edit is shown where it would land: the editor shows the file as it would read, with the removed and added text marked, and **Accept**, **Reject** and **Back to the file** above it. The chat shows the same change as a diff. A command waits on a card with **Allow once**, **Always in this chat** and **Deny…**; a denial can say why, and the assistant is told.
    - **Accept edits.** An edit to one of the paper's own files is made at once. It is shown under its line in the chat as the lines taken out and put in, and the editor shows the file as it now is. Commands that change something still wait on a card. So does an edit to a file that is not the paper's own: one outside the paper's folder (or reached through a link that leads out of it), one in a folder or under a name that starts with a dot (`.git`, `.venv`, `.gitignore`), and the review ledger, which is changed only through the `scriptorium` command.
    - **Auto.** The assistant's own program decides what is routine, so what this means differs by assistant, and the choice says which:
      - *Claude*: Claude Code's auto mode. It checks each action itself, goes ahead with routine edits and commands, and asks when it is unsure.
      - *ChatGPT and local models*: Codex goes ahead inside its sandbox, which lets it write in the paper's folder and nowhere else and keeps it off the network, and asks before stepping outside. It has no check for risk: it can delete a file of the paper without asking.
      - *Gemini*: none. Antigravity gives the app no check of its own to leave commands to, so the choice is shown as unavailable.
    - Claude starts in Auto and the others in Accept edits. With a Claude model that Claude Code offers no check for, Auto is shown as unavailable and Accept edits is in force until a model that has one is chosen. If Claude Code does not take up a mode it was asked for, the chat says so, and it goes on asking.
    - Questions come as choices to click, with room for an answer of your own, in every mode. Reading files, `git status`/`diff`/`log` and `scriptorium ledger show`/`list`/`summary` need no say in any mode.
    - An edit made without asking is taken back like any other: the app records the paper before and after every turn, whatever the mode, and **Undo** under the turn puts its files back (see History and versions above).
  - **From a comment card.** **Ask …** starts a message about that comment. **Fix with …** hands the comment over to be resolved: Claude through the review-walk skill, the others by being told the steps. The edits wait for you like any other.
  - **Only Claude.** Your CLAUDE.md, skills and plugins (the scriptorium plugin among them) apply to Claude as they do in a terminal, and Claude alone has the window's four tools: `editor_state`, `open_location`, `show_comment`, `refresh_preview`. The others work from the context each message carries. Codex and Antigravity run with their own configuration, hooks and plugins.
  - **Local models.** Any model Ollama has can be chosen, but an agent's instructions and tools are a lot for a small model: below about 7 billion parameters it tends never to answer, and the picker says so. One made for tool use (the ones Ollama recommends for coding agents) is the place to start.
  - **The rest.** Answers stream in. **Stop** ends the turn under way and keeps the chat. A message sent while the assistant is at work waits its turn. With an API key the bar shows what the chat has cost so far, as Claude Code estimates it; on a plan there is no price to show. **New chat** starts over; the last chat about a paper with each assistant can be gone back to.
  - Claude Code's own executable comes inside the app (about 320 MB of its size), so the app does not depend on a `claude` installed elsewhere.

### Keyboard shortcuts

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

## Renders never write in the paper

Quarto renders in a *shadow* of the paper. It lives in `~/Library/Caches/Scriptorium/shadows/` on macOS and `%LOCALAPPDATA%\Scriptorium\Cache\shadows\` on Windows. The documents and `_quarto.yml` are copied there. The shadow links to the other files and folders, copying files on Windows when links are unavailable. Quarto's generated files go into the shadow. You can delete the cache folder and Scriptorium will rebuild it on the next render.

The preview numbers sections only if the PDF does, so a paper with hand-typed section numbers is not numbered twice.

With figure cells, three things do write in the paper's folder:

- **A render, through the paper's own code.** In the shadow, `figures/` is a link to the paper's `figures/`. A cell that calls `export(fig, "fig-x")` therefore writes `figures/fig-x.pdf`, `.png` (and the journal's format) into the paper, as it does under `quarto render` in a terminal: those files are what the document shows. That is the cell's doing, not the app's, and it is all a render leaves there: the cell cache (`.jupyter_cache/`), the export records (`.scriptorium/exports/`) and Quarto's own files stay in the shadow, and Python is told not to leave a `__pycache__` beside the paper's modules.
- **A cell run by itself.** The backend runs it in the paper's folder and writes the picture to `.scriptorium/preview/<label>.png` (with what `export()` writes in a preview, beside it and in `.scriptorium/preview-exports/`). Python may leave `code/__pycache__/` there too. `scriptorium init` tells you to put both in `.gitignore`.
- **Choosing an environment** writes the one `python` line of `scriptorium.toml`.

## Build and run

To build from a checkout, install Node.js and the usual prerequisites, including Quarto. Release builds use Node.js 22. [Installing](../docs/install.md)

From the repository root, install the backend from the checkout and the app's dependencies.

```sh
uv tool install -e '.[google]' --force
cd app
npm install
```

If PowerShell blocks `npm.ps1`, use `npm.cmd` in place of `npm`.

| Build | macOS | Windows |
|---|---|---|
| Unpacked app | `npm run dist` | `npm run dist:win` |
| Installer | `npm run dist:dmg` | `npm run dist:nsis` |

The unpacked apps are `dist/mac-arm64/Scriptorium.app` and `dist\win-unpacked\Scriptorium.exe`. Open the app and choose **File › Open Paper…**, or pass the paper's folder when you launch it. A paper opens in one window at a time.

**macOS**

```bash
open -a "$PWD/dist/mac-arm64/Scriptorium.app" --args "$HOME/path/to/paper"
```

**Windows (PowerShell)**

```powershell
.\dist\win-unpacked\Scriptorium.exe "$HOME\path\to\paper"
```

The installers are `dist/Scriptorium-<version>-arm64.dmg` and `dist\Scriptorium-<version>-x64-Setup.exe`. [Installing a released copy](../README.md#install)

While working on the app itself, `npm run dev` starts it with live reload.

## Tests

```sh
npm test            # unit tests (vitest)
npm run e2e         # builds, then drives the real app on a scratch paper (Playwright)
npm run typecheck
```

The end-to-end tests need Quarto and a LaTeX installation. Their windows open without taking the keyboard. `e2e/debug.mjs` opens the app on any folder and saves a picture of the window, which is how to look at a change.

No test talks to an assistant or to Google, spends anything, or sees your key or any sign-in: every test launch runs Claude on a stand-in, and the other assistants' programs are stand-ins (`e2e/fake-codex.mjs`, `e2e/fake-acp.mjs`) or "not installed". The exception is opt-in: `SCRIPTORIUM_LIVE=claude,chatgpt,gemini npx vitest run tests/live.test.ts` has a three-message exchange with each named assistant on a made-up paper, on your own plans; `SCRIPTORIUM_LIVE=claude-modes` has the real Claude Code make an edit in each mode.

Every test launch runs in Ask first, so that each edit and command waits, unless the test names another mode (`launch(paper, undefined, { mode })`; `mode: null` leaves each assistant in its usual one, as on a first launch). `e2e/modes.spec.ts` is where the modes themselves are tried: the stand-ins keep to the permission mode or approval policy they are given, as the real programs do. The Claude tests run the app on a stand-in for the Agent SDK (`e2e/fake-claude.mjs`), which streams words, asks for approvals and puts questions as a real session does; there the key is kept in memory only.

To point the end-to-end test runner at the unpacked app, set `SCRIPTORIUM_PACKAGED` to the executable path. In the other examples below, set environment variables with `$env:NAME = 'value'` if you are using PowerShell.

**macOS**

```bash
SCRIPTORIUM_PACKAGED="$PWD/dist/mac-arm64/Scriptorium.app/Contents/MacOS/Scriptorium" npx playwright test
```

**Windows (PowerShell)**

```powershell
$env:SCRIPTORIUM_PACKAGED = "$PWD\dist\win-unpacked\Scriptorium.exe"
npx playwright test
Remove-Item Env:SCRIPTORIUM_PACKAGED
```

No test touches a real Python environment or runs the real conda. The environments are stand-ins made in temporary folders (`tests/standins.py` in the repository root, shared with the backend's tests): real venvs with nothing installed from anywhere, a `matplotlib` that draws a PNG without being matplotlib, and a `conda` that lists the environments it was given and does nothing else. The test paper's manuscript names Quarto's `markdown` engine, so its preview renders without Jupyter. One check is on real tools and runs only when asked for: `SCRIPTORIUM_TEST_PYTHON=/path/to/python npx playwright test e2e/figures.spec.ts` renders the repository's fixture paper through Jupyter and runs its figure cell, with an interpreter of yours that has Jupyter, jupyter-cache, matplotlib and pandas. Nothing is installed into it.

The journal formats in the tests are stand-ins too (`tests/serve_fake_formats.py`: the real backend, with a made-up journal whose PDF is the paper's ordinary one under a subtitle that names the format, and a bundle that is a few small files), so no journal's LaTeX class is needed. The same stand-in answers for the journals themselves (listing, achemso's list, adding, removing, choosing the paper's): nothing is downloaded, asked to fetch a format it only writes down that it was, and your own folder of journals is neither read nor written. One test runs the Journals window on the real backend, with a temporary folder as your own journals: a journal is added in each way that downloads nothing (a Springer Nature journal by name and reference style, an RSC journal by name, an ACS journal from the installed achemso class, a definition file, a made-up Quarto format in a folder), one is made the paper's, and they are removed. `SCRIPTORIUM_REAL_FORMATS=1 npx playwright test e2e/formats.spec.ts` adds the one check on the real thing: a paper whose journal is JCTC has its PDF set with the journal's class and a bundle built and proved, which takes some minutes. New papers are made in temporary folders by the real `scriptorium new`, with the step that builds the uv environment left out, under a git identity of the tests' own. `SCRIPTORIUM_REAL_UV=1 npx playwright test e2e/newPaper.spec.ts` adds the one check that builds it: a paper is made with **Build it now** (uv downloads the template's packages into the new paper's `.venv`), opens, renders its preview through Jupyter, and has its example figure's cell run.

`SCRIPTORIUM_SHOTS=folder` saves pictures of the window as the tests go, and `SCRIPTORIUM_THEME=dark` runs them in the dark theme.

No test talks to the Zotero app on your computer. Every launch points the backend at an address where nothing answers (Zotero is "not open"), or, in `e2e/references.spec.ts`, at a stand-in (`tests/fakezotero.py` in the repository root, started with `uv run`) holding made-up items, whose log of requests the tests read to check that Zotero is only read. Every launch runs this checkout's backend (`uv run --project <repository> scriptorium`), not whichever `scriptorium` is on the PATH, unless a test names a stand-in backend of its own.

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

Settings are kept in `~/Library/Application Support/Scriptorium/settings.json` on macOS and `%APPDATA%\Scriptorium\settings.json` on Windows. The `backendCommand` setting defaults to `scriptorium`.
