# Review comments, replies, and diffs

When a paper has review rounds, the desktop app shows comments beside the text and adds a **Reply** tab for writing responses, syncing a shared Google Doc, and building the margin-annotated diff PDF.

## Review comments

A paper with review rounds gets a comments column beside the editor. Each comment of the open file sits level with the sentence it is about, which the editor marks.

Click a card to open it and see:

- the reviewer's mark on the page (click to enlarge)
- the reviewer's words and your response
- buttons for **Applied**, **Defer**, and **Decline**

### Importing a review

Choose **Review › Import Review…** (or **Import…** in the sidebar's **Reviews** section) and choose, paste, or drop an annotated PDF or returned Word `.docx` files.

Scriptorium inspects annotations and any `scriptorium send` build stamp first, copies the file into `reviews/<round>/` (leaving the original untouched), crops annotations, and anchors comments beside their source lines immediately.

### Following edits and filtering

- Cards follow their sentences as you type, before you save. A comment whose sentence is no longer anywhere is listed under **Removed text**, not beside the wrong line.
- The sidebar's **Reviews** section lists the rounds with their open counts, and the comments in document order. Click a round to show only that round.
- **Open** and **All** at the top of the column choose whether closed comments show.

### How the ledger is updated

A status or response is written to the round's `comments.json` straight away, as `scriptorium ledger set` does, and `comments.md` is regenerated.

Nothing else writes to the ledger except **Review › Record Where Comments Are Now** (what `scriptorium locate --all` does). A ledger changed by another program is read again automatically.

## Comments from GitHub issues

When a paper is on GitHub, coauthors' comments can arrive as issues. They are a round called **GitHub issues**, and their IDs show as `#42`.

- Cards, status buttons, **Applied / Defer / Decline** and the response box work as for any comment. A response is posted on the issue when the status closes it.
- The Reply tab, `scriptorium respond`, the diff PDF with comment IDs, Google Docs and sends leave this round out. It is answered on GitHub.
- Choose **GitHub issues** in the round list to see only these. **Assigned to me** shows the ones assigned to you.
- On a public repository, an issue from someone who is not a coauthor is marked **not a coauthor**. It has no **Apply**, **Ask**, **Fix with** or **Draft with**, and its text is not given to an assistant.

The steps, and what each button posts, are in [Working with coauthors on GitHub](collaboration.md).

## The Reply tab

With review rounds, the pane beside the editor has a **Reply** tab next to **Paper** (the preview). Reply keeps a round's comment/response table in a Google Doc for the reviewer to read, and is where that Doc is written and discussed.

**Write | Doc | Diff** chooses what the pane shows:

- **Write.** The table to work in: one row per comment in the Doc's order, with the reviewer's words, status, and your response in a box. A response written here is the same one the comment's card shows beside the text, and is saved on leaving the box. Click a row's ID to jump to its sentence.
- **Doc.** The Doc as Google has it, fetched after each update (a read-only copy; **Open in Google Docs** opens the real one in your browser). Above it: how many comments are answered, which are not, and who the Doc is shared with.
- **Diff.** The margin-annotated diff PDF (see [The diff](#the-diff) below).

The Doc is rebuilt from the responses, so edit them here rather than in Google Docs: an edit made in the Doc itself is replaced at the next update.

### Comments in the Doc

What people say in the Doc's own comments is read from Google and shown in **Write**, under the row each is about (worked out from the words the comment was made on), or at the top when it is about the whole reply.

- Each comment can be replied to, resolved, and reopened from the pane, and **Comment in the Doc** adds one of your own. All of this posts to the Doc at once, where everyone it is shared with can read it.
- Google gives an app no way to put a comment beside a place in the text. One made here is listed with the Doc's comments, and one about a row starts with the row's ID (`JS3.04: …`) so its reader knows what it is about.
- Comments are read when the tab is opened, after each update, when the window is come back to, and with the refresh button. The line above the table says how many are open and on which rows.
- To edit or delete a comment you posted, use **Open in Google Docs**.

### Publishing and sharing the Google Doc

- **Make the Google Doc** puts the table in a Doc in your Drive, in the paper's own folder there. Nothing goes to Google before you press it, and only you can open the Doc until you share it.
- From then on the Doc's text is replaced at the same link a few seconds after a response or status changes, whether you changed it on a card or something else changed the ledger.
  **Update automatically** turns that off; the pane then says the Doc is behind and offers **Update now**.
- **Share…** takes email addresses, the access they get (comment, view, or edit), and a message. Google emails them the link. People the paper has an address for are offered by name.
- If the Google sign-in has expired, Google cannot be reached, or the Doc was deleted in Drive, the pane and the status bar say so with the way past it (sign in again, try again, make a new Doc). A deleted Doc is never made again by itself.

### The diff

**Build the diff** makes the PDF the table points into: the paper as it is now against the version the reviewer read, with added text blue, deleted text red, and each comment's ID in the margin beside its passage.

- With a diff built, the table's *Now at* column gives a page and line of the diff; without it, only a source file and line. **Diff** shows the PDF in the pane.
- It takes a few minutes the first time (both versions are rendered, then LaTeX runs on the difference) and seconds when the text has not changed. Answering comments is not held up meanwhile, and answers written during a build are kept.
- The text is rendered in a copy of the paper in the app's cache, like the preview, so the paper's own `.tex` and PDFs are not rewritten. The PDF itself goes to the round's folder (`reviews/<round>/diff.pdf`).
- When the Doc is next updated, the diff goes to Drive with it, linked from the top of the table, and whoever has the Doc is given the diff too.
- The pane says when the diff is behind (the text changed, or statuses changed and its margin colours are old) and offers **Update the diff**. The share dialog warns if the diff is missing or behind.
- A round whose PDF had no Scriptorium stamp does not record which version was read, and gets no diff here. Run `scriptorium diff JS3 --since COMMIT` in a terminal to build one from a commit you name.

### Ledger records and Google setup

The ledger records the Doc and the diff (`round.publish` and `round.diff` in `comments.json`, and the Drive folder in `reviews/sends.json`), as `scriptorium publish` and `scriptorium diff` do.
The other reply files (`response.docx`, `replied.pdf`) are still made by `scriptorium respond` in a terminal.

Google sync needs the backend's `[google]` extra and a sign-in: run `scriptorium google login --client FILE` the first time (`scriptorium google -h` says where the file comes from). After that, the pane's **Sign in to Google** button is enough.
