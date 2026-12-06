#!/usr/bin/env python3
"""End-to-end test of a review round on tests/fixture-paper.

    uv run pytest tests/test_review_e2e.py   (SCRIPTORIUM_TEST_PYTHON=<kernel python>)

Copies the fixture into a fresh git repository, sends a stamped review copy
(scriptorium send), has a "reviewer" annotate it (make_annotations.py),
edits the sources as an author would, then runs intake and checks numbering,
anchoring against the stamped commit, the carry-forward to the edited text,
duplicates, reply threads and stray clicks; then every ledger command, the
diff PDF against the version sent, the response letter citing it, the
comment/response table and its Word copy, and the replied PDF; last, a second round annotated on the diff PDF itself. Needs git,
Quarto, a Jupyter kernel and LaTeX (with latexdiff).
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import pytest

from conftest import CLI, FIXTURE, TESTS
from pdfkit import highlight
from pypdf import PdfReader
from scriptorium.pdf import Document

pytestmark = pytest.mark.e2e
failures: list[str] = []
ENV: dict = {}


def run(argv, cwd, ok=(0,), timeout=900):
    r = subprocess.run([str(x) for x in argv], cwd=cwd, capture_output=True, text=True, timeout=timeout, env=ENV or None)
    if r.returncode not in ok:
        print(r.stdout[-3000:], r.stderr[-3000:], sep="\n")
        raise SystemExit(f"FAILED (exit {r.returncode}): {' '.join(map(str, argv))}")
    return r


def expect(cond: bool, what: str) -> None:
    print(("  pass  " if cond else "  FAIL  ") + what)
    if not cond:
        failures.append(what)


def line_of(path: Path, text: str) -> int:
    for n, line in enumerate(path.read_text().splitlines(), 1):
        if text in line:
            return n
    raise SystemExit(f"{text!r} not in {path}")


def test_review_round(kernel_python, e2e_env):
    ENV.clear()
    ENV.update(e2e_env)
    failures.clear()
    a = type("Args", (), {"python": kernel_python, "keep": False})()

    tmp = Path(tempfile.mkdtemp(prefix="scriptorium-review-"))
    paper = tmp / "paper"
    shutil.copytree(FIXTURE, paper)
    py = sys.executable
    led = [*CLI, "ledger"]
    rev = list(CLI)
    print(f"fixture copy: {paper}")

    print("set up and send a stamped copy")
    init = [*CLI, "init", "--journal", "rsc", "--data-dir", "data"]
    run(init + (["--python", a.python] if a.python else []), paper)
    for cmd in (["git", "init", "-q"], ["git", "config", "user.email", "t@example.org"],
                ["git", "config", "user.name", "Test"], ["git", "add", "-A"], ["git", "commit", "-qm", "draft 1"]):
        run(cmd, paper)
    sha = run(["git", "rev-parse", "--short=10", "HEAD"], paper).stdout.strip()
    run([*CLI, "send", "--to", "AL"], paper)
    sent = json.loads((paper / "reviews" / "sends.json").read_text())["sends"]
    folder = paper / "reviews" / sent[0]["dir"]
    copies = list(folder.glob("*.pdf"))
    expect(len(copies) == 1, f"send kept a stamped copy: {[c.name for c in copies]}")
    stamp = run(["pdftotext", copies[0], "-"], paper).stdout
    expect(f"scriptorium build {sha}" in stamp, "the copy carries the commit stamp")
    expect((folder / "manuscript.tex").exists(), "send kept the .tex beside it, as the diff baseline")

    print("the reviewer annotates; the author keeps editing")
    ann = paper / "annotated-by-ada.pdf"
    want = json.loads(run([py, TESTS / "make_annotations.py", copies[0], ann], paper).stdout)
    methods = paper / "sections" / "_methods.qmd"
    at_commit = {w["sentence"]: None for w in want if w.get("sentence")}
    for s in at_commit:
        for f in (paper / "manuscript.qmd", methods, paper / "sections" / "_results.qmd"):
            if s in f.read_text():
                at_commit[s] = (str(f.relative_to(paper)), line_of(f, s))
    text = methods.read_text()
    text = text.replace("# Methods\n\n", "# Methods\n\nThis section describes the benchmark.\n", 1)
    text = text.replace("A warmup phase scores a small random sample before the adaptive search begins.",
                        "A warmup phase first scores a small random sample of products before the adaptive search begins.")
    # a citation and inline math inside a changed sentence: the constructs that break ulem-based diffs
    text = text.replace("may score before it stops.", "may score before it stops, at most $10^{4}$ per library [@doe2020].")
    methods.write_text(text)
    root_qmd = paper / "manuscript.qmd"
    root_qmd.write_text(root_qmd.read_text().replace("  The advantage grows as the recovery window widens.\n", ""))

    print("intake")
    out = run(rev + ["intake", ann, "--reviewer", "Ada Lovelace"], paper).stdout
    expect(f"stamped build {sha}" in out, "intake read the stamp and anchored against that commit")
    rd = next((paper / "reviews").glob("*_lovelace/comments.json"), None) or next((paper / "reviews").glob("*/comments.json"))
    data = json.loads(rd.read_text())
    cs = data["comments"]
    expect(data["round"]["prefix"] == "AL1", f"round prefix AL1 (got {data['round']['prefix']})")
    expect(len(cs) == 7, f"7 comments, the reply folded in and the stray click dropped (got {len(cs)})")
    expect([c["id"] for c in cs] == [f"AL1.0{i}" for i in range(1, 8)], "IDs AL1.01 to AL1.07 in page order")
    for w in want:
        c = next((c for c in cs if c["comment"].startswith(w["comment"])), None)
        if c is None:
            expect(False, f"comment {w['comment']!r} extracted")
            continue
        if w.get("duplicate"):
            if c["status"] != "duplicate":
                c = next((x for x in cs if x["comment"].startswith(w["comment"]) and x["status"] == "duplicate"), c)
            expect(c["status"] == "duplicate", f"{c['id']}: the off-page copy is marked duplicate")
            continue
        f, line = at_commit[w["sentence"]]
        anc = c["anchor"] or {}
        expect((anc.get("file"), anc.get("line")) == (f, line) and "needs_review" not in c["flags"],
               f"{c['id']} anchored to {f}:{line} at the sent commit (got {anc.get('file')}:{anc.get('line')})")
        if w.get("reply"):
            expect(any(r["text"] == w["reply"] for r in c["replies"]), f"{c['id']}: reply thread kept")
    moved = [c for c in cs if c["anchor"] and c["anchor"]["file"].endswith("_methods.qmd")]
    expect(all(c["current"]["line"] == c["anchor"]["line"] + 1 for c in moved if c["current"]["state"] != "duplicate"),
           "every Methods anchor carried forward past the inserted line")
    warm = next(c for c in cs if c["comment"].startswith("How large") and c["status"] != "duplicate")
    expect(warm["current"]["state"] == "edited", f"the reworded sentence is marked edited (got {warm['current']['state']})")
    expect(all((rd.parent / c["crop"]).exists() for c in cs), "a crop for every comment")

    print("ledger")
    first = cs[0]["id"]
    run(led + ["set", first, "--status", "applied", "--kind", "content", "--response", "Added: up to 5% of the library."], paper)
    run(led + ["link", cs[1]["id"], "--related", first], paper)
    run(led + ["set", cs[2]["id"], "--status", "answered", "--response", "Products scored, out of one million."], paper)
    show = run(led + ["show", first], paper).stdout
    expect("applied" in show and "source:" in show, "show prints status and the source line now")
    summ = run(led + ["summary"], paper).stdout
    expect("open / 7" in summ, f"summary: {summ.strip()}")
    groups = run(led + ["groups"], paper).stdout
    expect("_methods.qmd" in groups, "groups lists open comments by paragraph")
    md = (rd.parent / "comments.md").read_text()
    expect("AL1.01" in md and "applied" in md, "comments.md regenerated after each change")

    print("diff against the version sent")
    out = run(rev + ["diff", "AL1"], paper).stdout
    print("  " + out.strip().replace("\n", "\n  "))
    expect("kept when it was sent" in out, "the baseline is the .tex send kept")
    expect((rd.parent / "diff.pdf").exists(), "diff.pdf built")
    data = json.loads(rd.parent.joinpath("comments.json").read_text())
    cs = data["comments"]
    live = [c for c in cs if c["status"] != "duplicate"]
    expect(all(c.get("diff") for c in live), f"every comment found in the diff: "
           f"{[c['id'] for c in live if not c.get('diff')]} missing")
    warm = next(c for c in live if c["comment"].startswith("How large"))
    expect((warm.get("diff") or {}).get("view") == "now" and (warm.get("diff") or {}).get("line"),
           f"the reworded sentence is found as it reads now, with a line number ({warm.get('diff')})")
    cut = next(c for c in live if c["comment"].startswith("By how much"))
    expect((cut.get("diff") or {}).get("view") == "removed", f"the deleted abstract sentence is found struck ({cut.get('diff')})")
    spans = [s for p in Document(rd.parent / "diff.pdf") for s in p.spans]
    marks = {"red": 0, "blue": 0, "ids": []}
    for span in spans:
        color = span["color"]
        red, green, blue = color >> 16 & 255, color >> 8 & 255, color & 255
        if red > 150 and green < 90 and blue < 90:
            marks["red"] += 1
        if blue > 150 and red < 90 and green < 90:
            marks["blue"] += 1
        if span["text"].startswith("AL1."):
            marks["ids"].append(span["text"])
    expect(marks["red"] > 0 and marks["blue"] > 0, f"deletions red and additions blue ({marks['red']}, {marks['blue']} spans)")
    expect(sorted(marks["ids"]) == sorted(c["id"] for c in live), f"each comment's ID in the margin ({marks['ids']})")
    run(led + ["letter", "AL1"], paper)
    letter = (rd.parent / "letter.md").read_text()
    expect("Added: up to 5% of the library." in letter and "Title and abstract" in letter,
           "response letter by section, with the responses")
    expect("| ID | Status | Where |" in letter and f"See diff p. {warm['diff']['page']}, line {warm['diff']['line']}" in letter,
           "the letter indexes every comment and cites its place in the diff")
    expect("removed text shown struck" in letter, "the letter says when the passage was cut")

    print("respond: the comment/response table")
    out = run(rev + ["respond", "AL1", "--author", "The authors"], paper).stdout
    print("  " + out.strip().replace("\n", "\n  "))
    table = (rd.parent / "response.md").read_text()
    expect("| ID | p. | Section | Comment | Response | Status | Now at |" in table, "response.md has the table's columns")
    expect(f"diff p. {warm['diff']['page']}, l. {warm['diff']['line']}" in table and "(removed)" in table,
           "Now at gives each comment's page and line in the diff")
    expect("| Methods |" in table and "| Title and abstract |" in table, "each row names its section")
    expect("reusing the diff built" in out, "respond reuses the diff `diff AL1` just built")
    docx = rd.parent / "response.docx"
    expect(docx.exists() and docx.stat().st_size > 5000, "and writes a Word copy")

    print("reply PDF")
    run(rev + ["reply-pdf", "AL1", "--author", "The authors"], paper)
    annotations = [ref.get_object() for page in PdfReader(rd.parent / "replied.pdf").pages
                   for ref in page.annotations or []]
    replies = [a for a in annotations if "/IRT" in a and a.get("/T") == "The authors"]
    res = {"numbered": sum(str(a.get("/Contents", "")).startswith("[AL1.") for a in annotations),
           "replies": len(replies), "cited": sum("(diff p." in a["/Contents"] for a in replies)}
    expect(res == {"numbered": 7, "replies": 7, "cited": 7}, f"replied.pdf: every comment numbered and answered, "
           f"each reply citing its diff page ({res})")

    print("round 2, annotated on the diff PDF")
    for cmd in (["git", "add", "-A"], ["git", "commit", "-qm", "draft 2"]):
        run(cmd, paper)
    sha2 = run(["git", "rev-parse", "--short=10", "HEAD"], paper).stdout.strip()
    expect("reusing" not in run(rev + ["diff", "AL1"], paper).stdout, "a new commit means a new diff (its stamp)")
    full2 = run(["git", "rev-parse", "HEAD"], paper).stdout.strip()
    expect((paper / ".scriptorium" / "tex" / full2 / "manuscript.tex").exists(),
           "a diff built from a commit keeps that .tex as the next round's baseline")
    ann2 = paper / "diff-annotated.pdf"
    highlight(rd.parent / "diff.pdf", ann2, "small random sample", "Better. Say how small.", "Ada Lovelace")
    out = run(rev + ["intake", ann2, "--reviewer", "Ada Lovelace"], paper).stdout
    expect(f"stamped build {sha2}" in out, "intake reads the diff PDF's stamp")
    r2 = json.loads(next(p for p in (paper / "reviews").glob("*/comments.json")
                         if json.loads(p.read_text())["round"]["prefix"] == "AL2").read_text())
    c2 = r2["comments"]
    want_line = line_of(methods, "first scores a small random sample")
    expect(len(c2) == 1 and (c2[0]["anchor"] or {}).get("line") == want_line and "AL1." not in c2[0]["context"],
           f"AL2.01 anchored to _methods.qmd:{want_line}, margin IDs kept out of its text "
           f"(got {(c2[0]['anchor'] or {}).get('line') if c2 else None})")

    print("a round sent before .tex files were kept")
    kept = folder / "manuscript.tex"
    kept.rename(paper / "kept.tex.bak")
    out = run(rev + ["diff", "AL1"], paper).stdout
    expect("rendering it again" in out and (rd.parent / "diff.pdf").exists(),
           "with no kept .tex, the sent commit is rendered again in a worktree")
    wts = run(["git", "worktree", "list"], paper).stdout.strip().splitlines()
    expect(len(wts) == 1, f"the temporary worktree is removed ({len(wts)} listed)")

    print("locate after more edits")
    methods.write_text("<!-- note -->\n" + methods.read_text())
    loc = run(rev + ["locate"], paper).stdout
    expect("anchor(s) changed" in loc and "moved" in loc, "locate follows the moved sentences")
    stale = run(led + ["letter", "AL1"], paper).stderr
    expect("sources changed after diff.pdf was built" in stale, "the letter warns when the diff is out of date")

    if not a.keep:
        shutil.rmtree(tmp, ignore_errors=True)
    assert not failures, f"{len(failures)} check(s) failed:\n  " + "\n  ".join(failures)
