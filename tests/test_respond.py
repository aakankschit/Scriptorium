"""`scriptorium respond`: the comment/response table, its Word copy, the diff it
cites and the combined table for a send. Quarto and latexdiff are replaced by
stand-ins (from test_sends) whose diff PDF carries the new text, so comments can
be found in it; tests/test_review_e2e.py runs the real thing."""

from __future__ import annotations

import re
import shutil
import zipfile
from pathlib import Path

import pymupdf
import pytest

from scriptorium import ledger, respond, review, texdiff
from test_sends import TODAY, annotate, edit_and_commit, registry, send

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")
HEADER = "| ID | p. | Section | Comment | Response | Status | Now at |"


def intake(pdf: Path, ini: str) -> None:
    assert review.main(["intake", str(pdf), "--from", ini, "--no-crops"]) == 0


def set_(cid: str, *args: str) -> None:
    assert ledger.main(["set", cid, *args]) == 0


def first_send_copy(repo: Path) -> Path:
    s = registry(repo)[0]
    return repo / "reviews" / s["dir"] / s["pdf"]


def round_dir(repo: Path, prefix: str) -> Path:
    return ledger.find_round(repo / "reviews", prefix)


def table_rows(md: str) -> list[list[str]]:
    lines = md.splitlines()
    start = lines.index(HEADER) + 2
    return [[c.strip() for c in re.split(r"(?<!\\)\|", ln)[1:-1]] for ln in lines[start:] if ln.startswith("|")]


def test_respond_writes_the_table_the_diff_and_the_replied_pdf(paper, diffs, capsys):
    assert send("--to", "WJ,DM", "-m", "first full draft") == 0
    annotate(first_send_copy(paper), paper / "a.pdf", "recovery window widens", "Which window?")
    annotate(paper / "a.pdf", paper / "wj.pdf", "random sample", "How random?")
    intake(paper / "wj.pdf", "WJ")
    set_("WJ1.01", "--status", "applied", "--response", "It now says the top-100 window.")
    edit_and_commit(paper, "the recovery window widens", "the top-100 recovery window widens")
    capsys.readouterr()

    assert respond.main(["respond", "wj1", "--no-docx"]) == 0
    out = capsys.readouterr().out
    rd = round_dir(paper, "WJ1")
    md = (rd / "response.md").read_text(encoding="utf-8")
    assert md.startswith("# Responses to Willem Jespers, round 1\n")
    assert f"Your comments on the version sent {TODAY} (commit `{registry(paper)[0]['short']}`)" in md
    assert "2 comments: 1 open, 1 applied." in md and "`diff.pdf`" in md
    rows = table_rows(md)
    assert [r[0] for r in rows] == ["WJ1.01", "WJ1.02"], "document order: the paper, then the SI"
    assert rows[0][1:4] == ["1", "Introduction", "Which window? *(on “recovery window widens.”)*"]
    assert rows[0][4:6] == ["It now says the top-100 window.", "applied"]
    assert rows[0][6] == "diff p. 1", "found in the diff as the sentence reads now"
    assert rows[1][2] == "SI: Extra methods" and rows[1][4:6] == ["*No response yet.*", "open"]
    assert (rd / "diff.pdf").exists() and (rd / "replied.pdf").exists()
    assert "WJ1: response.md, diff.pdf, replied.pdf" in out and "no final response yet (1): WJ1.02" in out

    replies = [a for p in pymupdf.open(rd / "replied.pdf") for a in p.annots()
               if (a.info or {}).get("title") == "Lead Author"]
    assert len(replies) == 2, "replies are signed with the paper's first author"

    # Respond again after a status change: the same diff, only the margin IDs recoloured.
    n = len(diffs)
    set_("WJ1.02", "--status", "answered", "--response", "Uniformly at random; now said.")
    assert respond.main(["respond", "WJ1", "--no-docx"]) == 0
    assert len(diffs) == n, "nothing changed in the text, so the diff is not built again"
    assert "reusing the diff built" in capsys.readouterr().out
    ids = {s["text"]: s["color"] for p in pymupdf.open(rd / "diff.pdf") for b in p.get_text("dict")["blocks"]
           for ln in b.get("lines", []) for s in ln["spans"] if s["text"].startswith("WJ1.")}
    assert set(ids) == {"WJ1.01", "WJ1.02"} and all(c >> 8 & 255 > 100 and c >> 16 & 255 < 50 for c in ids.values()), \
        f"both IDs green now that both are resolved: {ids}"

    ledger_file = rd / "comments.json"
    inode = ledger_file.stat().st_ino
    assert review.main(["diff", "WJ1"]) == 0
    assert len(diffs) == n and ledger_file.stat().st_ino == inode

    edit_and_commit(paper, "The warmup scores", "The warmup first scores", "sections/si/_extra.qmd")
    assert respond.main(["respond", "WJ1", "--no-docx"]) == 0
    assert len(diffs) > n, "the text changed, so the diff is built again"


def test_everyone_who_read_a_send_gets_one_table(paper, diffs, capsys):
    assert send("--to", "WJ,DM") == 0
    copy = first_send_copy(paper)
    annotate(copy, paper / "wj.pdf", "recovery window widens", "Which window?")
    annotate(copy, paper / "dm.pdf", "more top compounds", "Quantify.", author="David L. Mobley")
    intake(paper / "wj.pdf", "WJ")
    intake(paper / "dm.pdf", "DM")
    set_("DM1.01", "--status", "applied", "--response", "Now 2.3 times as many.")
    capsys.readouterr()

    assert respond.main(["respond", "WJ1", "--no-docx"]) == 0
    out = capsys.readouterr().out
    combined = paper / "reviews" / f"responses-{TODAY}.md"
    assert combined.exists() and f"everyone on {TODAY}" in out
    md = combined.read_text(encoding="utf-8")
    assert md.startswith(f"# Responses to comments on the version sent {TODAY}\n")
    assert "Comments from David L. Mobley (DM1, received" in md and "and Willem Jespers (WJ1, received" in md
    assert "\n*T*\n" in md, "the paper's title"
    assert [r[0] for r in table_rows(md)] == ["DM1.01", "WJ1.01"], "one table, in document order"
    assert (paper / "reviews" / f"responses-{TODAY}-diff.pdf").exists()
    dm = round_dir(paper, "DM1")
    assert not (dm / "response.md").exists() and "diff" not in ledger.load(dm)["round"], \
        "the other reviewer's round is left as it was"

    assert respond.main(["respond", TODAY, "--no-docx", "--no-diff"]) == 0
    md = combined.read_text(encoding="utf-8")
    assert "Now at* is the source file and line" in md
    assert table_rows(md)[0][6] == "sections/_intro.qmd:3", "applied, so Now at gives its line"

    intro = paper / "sections" / "_intro.qmd"
    intro.write_text("\n" + intro.read_text(encoding="utf-8"))
    assert respond.main(["respond", TODAY, "--no-docx", "--no-diff"]) == 0
    assert table_rows(combined.read_text(encoding="utf-8"))[0][6] == "sections/_intro.qmd:4"
    assert ledger.load(dm)["comments"][0]["current"]["line"] == 4
    assert ledger.load(round_dir(paper, "WJ1"))["comments"][0]["current"]["line"] == 5


def test_respond_refreshes_applied_and_open_comments_without_diff(paper, diffs):
    assert send("--to", "WJ") == 0
    annotate(first_send_copy(paper), paper / "a.pdf", "recovery window widens", "Which window?")
    annotate(paper / "a.pdf", paper / "wj.pdf", "random sample", "How random?")
    intake(paper / "wj.pdf", "WJ")
    set_("WJ1.01", "--status", "applied", "--response", "Clarified the window.")
    rd = round_dir(paper, "WJ1")
    comments = ledger.load(rd)["comments"]
    for c in comments:
        src = paper / c["anchor"]["file"]
        src.write_text("\n" + src.read_text(encoding="utf-8"))

    t, _ = respond.respond("WJ1", paper / "reviews", diff=False, docx=False)
    updated = t.rounds[0][1]["comments"]
    assert [(c["status"], c["current"]["state"], c["current"]["line"]) for c in updated] == [
        ("applied", "moved", comments[0]["anchor"]["line"] + 1),
        ("open", "moved", comments[1]["anchor"]["line"] + 1),
    ]
    rows = table_rows((rd / "response.md").read_text(encoding="utf-8"))
    assert rows[0][-1] == "sections/_intro.qmd:5" and rows[1][-1] == "-"
    ledger_file = rd / "comments.json"
    inode = ledger_file.stat().st_ino
    assert respond.main(["respond", "WJ1", "--no-diff", "--no-docx"]) == 0
    assert ledger_file.stat().st_ino == inode


@pytest.mark.parametrize("status, expected", [("applied", "removed"), ("partial", "removed"), ("open", "-")])
def test_respond_shows_removed_anchors_without_diff(paper, diffs, status, expected):
    assert send("--to", "WJ") == 0
    annotate(first_send_copy(paper), paper / "wj.pdf", "recovery window widens", "Which window?")
    intake(paper / "wj.pdf", "WJ")
    set_("WJ1.01", "--status", status)
    rd = round_dir(paper, "WJ1")
    anchor = ledger.load(rd)["comments"][0]["anchor"]
    src = paper / anchor["file"]
    src.write_text(src.read_text(encoding="utf-8").replace(anchor["text"] + "\n", ""))

    assert respond.main(["respond", "WJ1", "--no-diff", "--no-docx"]) == 0
    assert ledger.load(rd)["comments"][0]["current"]["state"] == "gone"
    assert table_rows((rd / "response.md").read_text(encoding="utf-8"))[0][-1] == expected


def test_a_round_with_no_stamp_has_no_diff_and_cites_source_lines(paper, diffs, capsys):
    texdiff.render(paper, paper / "manuscript.qmd")   # an unstamped PDF, as if from quarto render
    annotate(paper / "_output" / "manuscript.pdf", paper / "wj.pdf", "recovery window widens", "Which window?")
    intake(paper / "wj.pdf", "WJ")
    set_("WJ1.01", "--status", "applied", "--response", "Done.")
    assert respond.main(["respond", "WJ1", "--no-docx"]) == 0
    cap = capsys.readouterr()
    assert "does not record which commit" in cap.err and "no diff, so *Now at* gives source lines" in cap.out
    md = (round_dir(paper, "WJ1") / "response.md").read_text(encoding="utf-8")
    assert "Your comments received" in md and table_rows(md)[0][6] == "sections/_intro.qmd:4"
    assert not diffs


def test_reviewer_text_is_literal_and_repeats_fold_into_one_row(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "sections").mkdir()
    (tmp_path / "manuscript.qmd").write_text("---\ntitle: T\nabstract: A.\n---\n\n{{< include sections/_r.qmd >}}\n")
    (tmp_path / "sections" / "_r.qmd").write_text(
        "# Results\n\n```{python}\n# not a heading\n```\n\n## Benchmark {#sec-b}\n\nA sentence.\n")

    def c(cid, line, comment, **kw):
        return {"id": cid, "seq": int(cid[-2:]), "page": 2, "comment": comment, "quote": kw.get("quote", ""),
                "quote_kind": "highlight", "status": kw.get("status", "open"), "response": kw.get("response", ""),
                "links": kw.get("links", {}), "anchor": {"file": kw.get("file", "sections/_r.qmd"), "line": line},
                "current": None}
    data = {"round": {"prefix": "WJ1"}, "comments": [
        c("WJ1.01", 9, "Costs $5 | <b>bold</b> *star* @ref [x]", quote="A sentence."),
        c("WJ1.02", 9, "Costs $5 | <b>bold</b> *star* @ref [x]", status="duplicate", links={"duplicate_of": "WJ1.01"}),
        c("WJ1.03", 2, "Title?", file="manuscript.qmd", status="declined", response="Kept | as is."),
    ]}
    docs = [tmp_path / "manuscript.qmd"]
    rs = respond.rows([data], respond.Sections(docs, tmp_path), with_diff=False)
    assert [r["id"] for r in rs] == ["WJ1.03", "WJ1.01 (also WJ1.02)"]
    assert rs[0]["section"] == "Title and abstract" and rs[1]["section"] == "Results › Benchmark"
    assert rs[1]["comment"] == r"Costs \$5 \| \<b\>bold\</b\> \*star\* \@ref \[x\] *(on “A sentence.”)*"
    assert rs[0]["response"] == r"Kept \| as is." and rs[0]["now"] == "-"
    lines = respond.table(rs)
    assert lines[0] == HEADER and all(ln.count("|") - ln.count(r"\|") == 8 for ln in lines)


def test_headings_skip_code_and_front_matter(tmp_path):
    f = tmp_path / "x.qmd"
    f.write_text("---\ntitle: T\n---\n\n# Methods\n\n````{python}\n```\n# fenced\n```\n````\n\n### Detail\n\nText.\n"
                 "\n# Results\n\nMore.\n")
    assert respond.headings_at(str(f), 2) is None
    assert respond.headings_at(str(f), 9) == ["Methods"], "a # line inside a code block is not a heading"
    assert respond.headings_at(str(f), 15) == ["Methods", "Detail"]
    assert respond.headings_at(str(f), 19) == ["Results"]


def test_the_letter_is_letter_md_now(paper, diffs):
    assert send("--to", "WJ") == 0
    annotate(first_send_copy(paper), paper / "wj.pdf", "recovery window widens", "Which window?")
    intake(paper / "wj.pdf", "WJ")
    assert ledger.main(["letter", "WJ1"]) == 0
    rd = round_dir(paper, "WJ1")
    assert (rd / "letter.md").exists() and not (rd / "response.md").exists()


def test_unknown_targets_are_refused(paper, diffs):
    with pytest.raises(SystemExit, match="neither a round"):
        respond.resolve("ZZ9", paper / "reviews")
    assert send("--to", "WJ") == 0
    with pytest.raises(SystemExit, match="no comments have come back"):
        respond.resolve(TODAY, paper / "reviews")


@pytest.mark.skipif(not respond.pandoc_cmd(), reason="needs Quarto or pandoc")
def test_the_word_copy_is_landscape_with_a_ruled_table(tmp_path):
    md = tmp_path / "r.md"
    md.write_text("# Responses\n\nIntro, with an @ that is not a citation.\n\n" + HEADER + "\n"
                  + "|" + "|".join("-" * w for _, w in respond.COLUMNS) + "|\n"
                  + "| WJ1.01 | 1 | Results | " + "long comment " * 12 + "| " + "long reply " * 12
                  + "| applied | diff p. 2, l. 4 |\n")
    out = respond.to_docx(md, tmp_path / "r.docx", tmp_path / "work")
    with zipfile.ZipFile(out) as z:
        doc = z.read("word/document.xml").decode()
        styles = z.read("word/styles.xml").decode()
    assert 'w:orient="landscape"' in doc
    widths = [int(w) for w in re.findall(r'<w:gridCol w:w="(\d+)"', doc)]
    assert len(widths) == 7 and widths[3] > 3 * widths[1], "column widths follow the dashes"
    assert abs(sum(widths) - respond.TEXT_WIDTH) < 10, "and fill the landscape page"
    assert "<w:tblBorders>" in doc, "Quick Look needs direct table rules"
    assert "insideH" in styles and "@ that is not" in doc
    assert (tmp_path / "work" / respond.REFERENCE_DOCX).exists(), "the styled reference is made once and kept"


def test_desktop_export_includes_tables_and_annotated_pdf(paper, diffs):
    from scriptorium import server

    assert send("--to", "WJ,DM") == 0
    for ini in ["DM", "WJ"]:
        annotate(first_send_copy(paper), paper / f"{ini}.pdf", "recovery window widens", "Which window?")
        intake(paper / f"{ini}.pdf", ini)
    result = server.reply_export({"round": "WJ1"})
    outputs = [Path(name) for name in result["files"]]
    assert all(file.is_file() for file in outputs)
    expected = {"replied.pdf", "response.md", f"responses-{TODAY}.md"}
    if respond.pandoc_cmd():
        expected.update({"response.docx", f"responses-{TODAY}.docx"})
        assert result["problems"] == []
    else:
        assert result["problems"] == ["Word needs Quarto or pandoc on PATH."]
    assert {file.name for file in outputs} == expected
