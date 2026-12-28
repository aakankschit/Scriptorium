"""The `scriptorium` command: one entry point over the paper, figure and review tools.

Each subcommand hands its arguments to the module that implements it, so
`scriptorium <command> -h` shows that command's own options.
"""

from __future__ import annotations

import sys
from typing import Callable

from . import __version__

USAGE = f"""\
scriptorium {__version__}: write a Quarto manuscript with its figure code inline,
send versions to coauthors, and work through their comments.

usage: scriptorium <command> [options]      (run from the paper's folder)

Paper setup
  new PATH             scaffold a new paper repository from the template
  update               merge template changes into this paper, keeping your edits
  init                 set an existing paper up: scriptorium.toml, code/figlib.py
  doctor               check rendering tools, the env, caching, figure cells, Git LFS and secrets
  doctor --system      check installed tools without opening a paper
  env                  the Python that runs the paper's cells: what it is and what it lacks
                       (env list: the others on this computer; env use uv|conda:NAME|PATH)
  preview              quarto preview that also re-renders when a section is saved
  config               print the paper's merged settings
  serve                answer the desktop app over JSON-RPC on stdin/stdout

Figures
  fig list QMD         list a file's code cells
  fig show QMD [LABEL] print only a file's code cells with line numbers (no prose)
  fig run QMD LABEL    run one figure cell and write a preview PNG (about a second)
  fig diff OLD NEW     does a ported figure reproduce the original?
  fig check            after a render: references, images, renumbering, sizes

Sending versions
  send --to JS,JD      stamp, tag and record a version, with a diff for each against
                       what they last read; kept in reviews/sent/. --formats docx,gdoc
                       adds Word copies and a Google Doc for each; --share shares them
  status               who was sent which version, and whose comments are back
  diff --for JS        latexdiff PDF (manuscript and SI) since what JS last read
  diff --since REF     ... since any send, tag or commit

Journal formats
  formats              what this paper can be rendered as: its own PDF, and each journal's
                       (--journals: the journals themselves, with name and publisher)
  render --format jctc the paper as a journal sets it (--layout submission for the manuscript
                       layout, --layout template for ACS's plain-article template, --tex
                       for the LaTeX), written to .scriptorium/formats/
  export --journal jctc --out DIR
                       the files a journal is sent, in a folder outside the repository: one
                       .tex, its figures, the .bib and .bbl, the PDF they give, the SI as a
                       PDF and a manifest; compiled on its own first, and zipped
  template             list publisher templates and how to get them
  template sn-article --fetch
                       download and keep the Springer Nature article template
  template NAME PATH   keep a copy of one you downloaded (a folder or the .zip)
  journal              the journals there are: those that ship, your own, the paper's
  journal acs          every ACS journal your achemso class knows, with its code
  journal add --acs CODE | --rsc NAME | --file X.toml | --extension FOLDER | --springer NAME
                       add a journal to your own folder (~/.config/scriptorium/journals):
                       an ACS or RSC journal by name, a definition you wrote, or any
                       journal's Quarto format extension (--extension org/name --fetch
                       downloads one from GitHub with `quarto add`)
  journal remove KEY   take one of yours out again
  journal use KEY      make a journal this paper's (`journal = "KEY"` in scriptorium.toml;
                       --figure-sizes writes its figure sizes there too)

References
  refs list            the entries of the paper's .bib files
  refs status          whether the Zotero app on this computer can be read, and its libraries
  refs search WORDS... search Zotero (every word: title, creators, year, citation key)
  refs add THING...    add references from Zotero: a citation key, or library/item
  refs refresh         bring the paper's .bib up to date with Zotero (nothing is deleted)
  refs link --library L [--collection C] | --none
                       the library searched first, and a collection refresh adds

Writing agents
  agent                list all writing agents and rulesets (built-in, personal, paper)
  agent rules          list reusable scientific writing rulesets
  agent show KEY       inspect one agent's resolved settings and instructions
  agent prompt KEY     print the compiled standing prompt for this paper (--compact for local models)
  agent new KEY        create a custom agent (--from OTHER, --scope personal|paper)
  agent remove KEY     remove a personal or per-paper agent
  agent validate       validate every agent and ruleset file
  check [FILE...]      run deterministic writing checks (citations, one-sentence-per-line, AI tells, TODOs)

Review rounds
  intake PDF --from JS number, crop and anchor a coauthor's annotated PDF
  intake A.docx B.docx --from JS    ... or the Word files they sent back (comments, tracked changes)
  intake --gdoc --from JS           ... or the Google Docs sent to them
  locate               move every anchor to where its sentence sits now
  diff ROUND           latexdiff PDF since the version the reviewer read, IDs in the margin
  respond ROUND        the comment/response table (response.md and .docx), the diff with
                       IDs in the margin, and the replied PDF. A send (respond 2026-11-05)
                       gives one table of everyone's comments on that version
  reply-pdf ROUND      the reviewer's PDF with each comment numbered and answered
  ledger CMD           summary | list | show | set | link | anchor | groups | view | letter | migrate

History (checkpoints kept in the paper's .git; your branch, index and stash are not touched)
  history status       the last commit and the files changed since it
  history turns        the assistant's turns that can be taken back
  history undo         take back the assistant's last turn, file by file; a file changed
                       since is left as it is (--turn ID for another turn, --dry-run to look)
  history restore REV [-- PATH...]
                       put files back as they were at a checkpoint, tag or commit
  history save -m MSG [--name NAME] [-- PATH...]
                       save a version: commit what changed (or only PATH...); what you
                       staged for other files stays staged; --name tags it version/NAME
  history versions [PATH]
                       the timeline: versions, the assistant's turns, restores and sends
  history remote       the remote, and the versions not pushed to it (--fetch asks it first)
  history push         push the branch and its named versions to the remote
  history name REV NAME
                       name a version you saved earlier (tag version/NAME)
  history diff A [B] [-- PATH...]
                       the changes as text, word by word (--lines for line by line)
  history comment ID   the changes recorded for a comment, and whether each still stands
  history list | checkpoint | changed A [B] | show REV PATH

GitHub (through GitHub's own `gh` program; Scriptorium never sees a password)
  github status        who is signed in to GitHub (--json for a program)
  github login         sign in with a one-time code you type on github.com
  github logout        sign this account out of GitHub (--json for a program)
  github repos         the repositories you can open
  github clone SLUG DEST
                       copy a repository (owner/name) to a new folder

Google Docs (one way: the ledger stays the record)
  google login         sign in once per computer; Scriptorium sees only the files it makes
  publish ROUND        the response table as a Google Doc, updated in place on each
                       publish, with the diff PDF beside it; --share gives the reviewer access
  google check         test that a Doc can be updated in place, with a throwaway Doc

Run `scriptorium <command> -h` for a command's options.
"""

REVIEW_GLOBALS = ("--reviews-dir", "--root")
LEDGER_GLOBALS = ("--reviews-dir",)


def hoist(argv: list[str], options: tuple[str, ...]) -> tuple[list[str], list[str]]:
    """Split out the parent-level options (`--reviews-dir X`, `--root=X`) wherever they
    appear, so they can go before the subcommand the module parser expects."""
    front, rest = [], []
    i = 0
    while i < len(argv):
        arg = argv[i]
        name = arg.split("=", 1)[0]
        if name in options and ("=" in arg or i + 1 < len(argv)):
            take = 1 if "=" in arg else 2
            front += argv[i:i + take]
            i += take
        else:
            rest.append(arg)
            i += 1
    return front, rest


def _kit(sub: str) -> Callable[[list[str]], int]:
    def run(argv: list[str]) -> int:
        from . import kit
        return kit.main([sub, *argv], prog="scriptorium")
    return run


def _review(sub: str) -> Callable[[list[str]], int]:
    def run(argv: list[str]) -> int:
        from . import review
        front, rest = hoist(argv, REVIEW_GLOBALS)
        return review.main([*front, sub, *rest], prog="scriptorium")
    return run


def _ledger(argv: list[str]) -> int:
    from . import ledger
    front, rest = hoist(argv, LEDGER_GLOBALS)
    return ledger.main([*front, *rest], prog="scriptorium ledger")


def _history(argv: list[str]) -> int:
    from . import history
    return history.main(argv, prog="scriptorium history")


def _sends(sub: str) -> Callable[[list[str]], int]:
    def run(argv: list[str]) -> int:
        from . import sends
        front, rest = hoist(argv, REVIEW_GLOBALS)
        return sends.main([*front, sub, *rest], prog="scriptorium")
    return run


def _respond(argv: list[str]) -> int:
    from . import respond
    front, rest = hoist(argv, REVIEW_GLOBALS)
    return respond.main([*front, "respond", *rest], prog="scriptorium")


def _gdocs(sub: str) -> Callable[[list[str]], int]:
    def run(argv: list[str]) -> int:
        from . import gdocs
        front, rest = hoist(argv, REVIEW_GLOBALS)
        return gdocs.main([*front, sub, *rest], prog="scriptorium")
    return run


def _scaffold(sub: str) -> Callable[[list[str]], int]:
    def run(argv: list[str]) -> int:
        from . import scaffold
        return scaffold.main([sub, *argv], prog="scriptorium")
    return run


def _journal(argv: list[str]) -> int:
    from . import journals
    return journals.main(argv, prog="scriptorium journal")


def _github(argv: list[str]) -> int:
    from . import github
    return github.main(argv, prog="scriptorium github")


def _formats(sub: str) -> Callable[[list[str]], int]:
    def run(argv: list[str]) -> int:
        from . import formats
        return formats.main([sub, *argv], prog="scriptorium")
    return run


def _doctor(argv: list[str]) -> int:
    from . import doctor
    return doctor.main(argv, prog="scriptorium doctor")


def _config(argv: list[str]) -> int:
    from . import config
    return config.main(argv)


def _env(argv: list[str]) -> int:
    from . import pyenv
    return pyenv.main(argv, prog="scriptorium env")


FIG_USAGE = """\
usage: scriptorium fig <list|show|run|diff|check> ...

  fig list QMD                    list a file's code cells
  fig show QMD [LABEL]            print only the code cells of QMD with line numbers (omitting prose)
  fig run QMD LABEL [--dpi N]     run one figure cell, write .scriptorium/preview/LABEL.png
  fig diff OLD NEW [--out PNG]    compare a figure with the one it should reproduce
  fig check [--pdf] [--tex]       check a rendered manuscript's figures
"""


def _fig(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(FIG_USAGE, end="")
        return 0
    sub, rest = argv[0], argv[1:]
    if sub == "list":
        from . import run_cell
        return run_cell.main([*rest, "--list"], prog="scriptorium fig list")
    if sub == "show":
        from . import run_cell
        return run_cell.show_main(rest, prog="scriptorium fig show")
    if sub == "run":
        from . import run_cell
        return run_cell.main(rest, prog="scriptorium fig run")
    if sub == "diff":
        from . import figdiff
        return figdiff.main(rest, prog="scriptorium fig diff")
    if sub == "check":
        from . import figcheck
        return figcheck.main(rest, prog="scriptorium fig check")
    print(f"scriptorium fig: unknown command {sub!r}\n\n{FIG_USAGE}", end="", file=sys.stderr)
    return 2


def _refs(argv: list[str]) -> int:
    from . import refs
    return refs.main(argv, prog="scriptorium refs")


def _agent(argv: list[str]) -> int:
    from . import agents
    return agents.main(argv, prog="scriptorium agent")


def _check(argv: list[str]) -> int:
    from . import checks
    return checks.main(argv, prog="scriptorium check")


def _serve(argv: list[str]) -> int:
    from . import server
    return server.main(argv, prog="scriptorium serve")


COMMANDS: dict[str, Callable[[list[str]], int]] = {
    "new": _scaffold("new"),
    "update": _scaffold("update"),
    "init": _kit("init"),
    "doctor": _doctor,
    "env": _env,
    "preview": _kit("preview"),
    "send": _sends("send"),
    "status": _sends("status"),
    "config": _config,
    "serve": _serve,
    "fig": _fig,
    "formats": _formats("formats"),
    "render": _formats("render"),
    "export": _formats("export"),
    "template": _formats("template"),
    "journal": _journal,
    "refs": _refs,
    "agent": _agent,
    "check": _check,
    "intake": _review("intake"),
    "locate": _review("locate"),
    "diff": _review("diff"),
    "reply-pdf": _review("reply-pdf"),
    "respond": _respond,
    "publish": _gdocs("publish"),
    "google": _gdocs("google"),
    "ledger": _ledger,
    "history": _history,
    "github": _github,
}


def main(argv: list[str] | None = None) -> int:
    if argv is None and sys.platform == "win32":
        # Windows pipes otherwise use the current ANSI code page.
        for stream in (sys.stdout, sys.stderr):
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8")
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(USAGE, end="")
        return 0
    if argv[0] in ("-V", "--version"):
        print(f"scriptorium {__version__}")
        return 0
    cmd = COMMANDS.get(argv[0])
    if cmd is None:
        print(f"scriptorium: unknown command {argv[0]!r}\n\n{USAGE}", end="", file=sys.stderr)
        return 2
    try:
        return int(cmd(argv[1:]) or 0)
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
