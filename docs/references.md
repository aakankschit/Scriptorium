# References from Zotero

Scriptorium takes references from the Zotero app on your own computer. You cite while you write, and the entry goes into the paper's `references.bib` as Zotero exports it; the key written in your text is that entry's own. You never leave the editor, and you never make up a key.

Everything stays on your computer. Scriptorium asks the Zotero app running beside it, at `http://127.0.0.1:23119`, and only reads: it never adds, changes or deletes anything in your library. The only file it writes is the paper's own `.bib`, plus one `[zotero]` table in `scriptorium.toml`.

## What it needs

- **Zotero 9 or later**, open. Zotero keeps each item's citation key itself since version 9; earlier versions do not, and Scriptorium says so.
- **One setting in Zotero.** In Zotero's Settings, under Advanced, switch on "Allow other applications on this computer to communicate with Zotero". Until it is on, Zotero refuses, and Scriptorium tells you which setting to change.
- **A bibliography the paper names**, as Quarto reads it: `bibliography: references.bib` in `_quarto.yml` (or in a document's front matter). New references are added to the first `.bib` the paper names.
- **Better BibTeX** is optional. If it is installed, the paper's entries are exported with it; if not, with Zotero's own BibTeX export. The exporter a paper uses is written into its settings the first time a reference is taken from Zotero, so the entries keep one style.

Zotero being closed changes nothing else: the editor, the preview and the paper's own references work as before, and the palette still lists and inserts the references the paper has.

## Citing from the editor

In a `.qmd` or `.md` file, type `@` and the start of a key, a name or a word of a title. A list of the paper's references that match opens by itself, with the authors and year beside each key, and the title and journal beside the highlighted one. Enter writes the key. The last row, **Search Zotero for "…"**, opens the citation palette with what you typed.

The list does not open in a code cell, inline code, the front matter, maths, a link's address or an e-mail address, nor for a cross-reference (`@fig-`, `@tbl-`, `@sec-` and Quarto's other prefixes).

A key is written as Pandoc can read it. Pandoc reads a bare key only up to its last letter, digit or `_`: in `[@smith:2021:J.Chem.]` the final period is not part of the key, and the citation is not found. Such a key is written in braces, `[@{smith:2021:J.Chem.}]`, which Pandoc reads whole.

**Keys the paper does not have** get a wavy underline in the warning colour, and the status bar says how many there are in the file you are in (`33 references · 2 not found`). Pandoc tells capitals apart, so `@smith2020` is not found when the `.bib` has `Smith2020`: that is marked too, and resting the mouse on it says how the file spells the key. Resting on a known key shows its authors, year, title and journal; on an unknown one, a **Find in Zotero…** button opens the palette with that key, to replace it with what you choose. Cross-references are never marked. Nothing is marked until the paper's references have been read, or in a paper with no `.bib`.

## The citation palette

**References › Insert Citation…** (`⇧⌘C`) opens the palette over the file you are writing in. It has one search box and two groups under it:

- **In this paper**: the paper's references that match every word you type, at once.
- **In Zotero**: what Zotero finds for the same words, a moment after you stop typing, from each of your libraries (a group library's name is shown). An item the paper already has is not listed again.

Up and down move, Enter inserts the highlighted row, and a click inserts the row clicked. Tab picks a row and shows it as a chip above the list (Tab on it again puts it back); Enter then inserts every picked row, in the order you picked them, as one citation: `[@a; @b]`. Escape closes the palette.

Where the citation goes:

- in place of what you were typing, when you came from the list or from **Find in Zotero…**;
- inside a citation you are already in (`[see @a, p. 3|]`), added before its `]`;
- otherwise as a new `[@key]` at the cursor.

It is one edit, which `⌘Z` undoes.

An item from Zotero the paper does not have is first added to the paper's `.bib`. If that file is open with unsaved edits, it is saved first, so your edits and the new entry are both kept. The key written into the text is the key of the entry that was added, never a key from the search row. If the `.bib` already has that key for a different work, nothing is written for it: the palette says so in the backend's words and stays open.

When Zotero is not open, or its setting is off, or it is too old, the foot of the palette says so, with **Try again**.

## Linking a library, and Refresh

**References › References and Zotero…**, or a click on the status bar's `33 references`, opens the References dialog. It lists the paper's `.bib` files with how many entries each has, and says plainly what is wrong with them: an entry that is never closed, or a key that is in them twice.

Under **Zotero** you can link the paper to a **Library** (My Library or a group) and, if you like, a **Collection** in it (sub-collections are listed under their parents). The choice is written at once. Unlink clears it. A linked library is where citation keys are looked for first; without one, every library is searched.

**Refresh from Zotero** (also **References › Refresh from Zotero**) brings the paper's entries up to date:

- each entry whose key Zotero has is replaced by Zotero's current export of it, unless Zotero's item under that key is a different work (a different DOI, or else a different title), which is listed as a conflict and left alone;
- an entry is left untouched when the only difference is in what a reference manager keeps for itself (where the PDF is on this computer, the abstract, tags), so a refresh on a coauthor's computer does not rewrite the file;
- with a linked collection, the collection's items the paper lacks are added;
- entries Zotero does not have, such as ones you wrote by hand, are left as they are and listed;
- nothing is ever deleted, and everything else in the file (comments, `@string`s, the order of entries, the blank lines) stays as it was.

The dialog then says what happened in a sentence (`3 updated, 2 added, 28 unchanged`), with the keys Zotero does not have, any conflicts and failures, and anything that was skipped and why.

## One writer per file

If Better BibTeX already exports to the paper's `.bib` by itself (an automatic export), turn that export off in Zotero before using this. Two programs writing one file overwrite each other's changes.

## The `[zotero]` table

The paper's settings, in `scriptorium.toml`:

```toml
[zotero]
library = "group:123456"     # "user" for My Library; searched first, and where Refresh looks first
collection = "ABCD2345"      # optional: Refresh adds this collection's items
exporter = "better-bibtex"   # or "zotero"; written the first time references are taken from Zotero
```

The window writes `library` and `collection` when you link and unlink; Scriptorium writes `exporter` once. You can also edit the table by hand.

## From the command line

The same, from the paper's folder:

```sh
scriptorium refs list                    # the entries of the paper's .bib files
scriptorium refs status                  # whether Zotero can be read, and its libraries
scriptorium refs search stacking 2021    # search Zotero; a row the paper has says (in this paper)
scriptorium refs add smith2020 user/ABCD2345   # by citation key, or by library/item
scriptorium refs refresh                 # bring the paper's .bib up to date with Zotero
scriptorium refs link --library user --collection ABCD2345
scriptorium refs link --none             # unlink
```

`add` and `refresh` print what happened to each key, and end with exit status 1 when anything failed or conflicted.
