"""Word copies: `send --formats docx` stamps them, and `intake` takes back the
comments and tracked changes a coauthor made in them. Quarto is stood in for
(conftest's `fake_tex` writes a Word file of the paragraphs); the coauthor's
edits are made by tests/wordkit.py the way Word records them."""

from __future__ import annotations

import json
import shutil

import pytest

import wordkit
from conftest import git
from scriptorium import ledger, respond, review, wordfile
from test_respond import round_dir, table_rows
from test_sends import TODAY, annotate, edit_and_commit, registry, send

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")
P1 = "Adaptive selection recovers more top compounds than legacy selection."
P2 = "The advantage grows as the recovery window widens."


def test_the_reader_gets_comments_replies_and_one_suggestion_per_sentence(tmp_path):
    src = wordkit.make(tmp_path / "a.docx", ["Methods", f"{P1} {P2}", "The warmup scores a random sample."])
    (wordkit.Reviewer(src)
     .comment("recovery window", "Which window?", replies=[("Lead Author", "The top-100 one.")])
     .comment("random sample", "How random?", done=True)
     .replace("more top", "more of the top")
     .insert("compounds", " (2.3 times as many)")
     .delete(" legacy")
     .replace("widens", "grows wider")
     .save(tmp_path / "b.docx"))
    doc = wordfile.read(tmp_path / "b.docx")
    assert doc.paras[1].sent == f"{P1} {P2}", "the text as sent: deletions kept, insertions out"
    assert "more of the top compounds (2.3 times as many) than selection" in doc.paras[1].now

    cs = wordfile.comment_items(doc)
    assert [(c["comment"], c["quote"], c["quote_kind"]) for c in cs] == [
        ("Which window?", "recovery window", "highlight"), ("How random?", "random sample", "highlight")]
    assert cs[0]["replies"] == [{"author": "Lead Author", "text": "The top-100 one.", "date": "2026-11-07T09:30"}]
    assert cs[0]["context"] == [P2] and cs[1]["flags"] == ["resolved_in_source"]

    sg = wordfile.suggestion_items(doc)
    assert len(sg) == 2, "three marks in the first sentence are one suggestion; the second sentence is another"
    assert sg[0]["suggestion"] == {"old": P1, "new": "Adaptive selection recovers more of the top compounds "
                                                      "(2.3 times as many) than selection."}
    assert sg[1]["suggestion"] == {"old": P2, "new": "The advantage grows as the recovery window grows wider."}
    assert sg[0]["comment"].startswith("(suggested) Adaptive") and sg[0]["author"] == "Willem Jespers"


def test_a_comment_on_a_point_is_about_its_sentence(tmp_path):
    src = wordkit.make(tmp_path / "a.docx", [f"{P1} {P2}"])
    r = wordkit.Reviewer(src)
    parent, run = r._split("recovery")
    at = list(parent).index(run)
    ref = wordkit.ET.Element(wordkit.q(wordkit.W, "r"))
    wordkit.ET.SubElement(ref, wordkit.q(wordkit.W, "commentReference"), {wordkit.q(wordkit.W, "id"): "7"})
    parent.insert(at, ref)
    c = wordkit.ET.SubElement(r.comments, wordkit.q(wordkit.W, "comment"), {wordkit.q(wordkit.W, "id"): "7",
                                                                             wordkit.q(wordkit.W, "author"): "WJ"})
    wordkit.ET.SubElement(wordkit.ET.SubElement(wordkit.ET.SubElement(c, wordkit.q(wordkit.W, "p")),
                                                wordkit.q(wordkit.W, "r")), wordkit.q(wordkit.W, "t")).text = "Cite?"
    r.save(tmp_path / "b.docx")
    (item,) = wordfile.comment_items(wordfile.read(tmp_path / "b.docx"))
    assert (item["quote"], item["quote_kind"]) == (P2, "line")


def test_the_stamp_survives_and_can_be_updated(tmp_path):
    f = wordkit.make(tmp_path / "a.docx", ["Text."])
    wordfile.stamp(f, {"build": "abc1234567", "send": "2026-11-08", "document": "manuscript"})
    wordfile.stamp(f, {"send": "2026-11-08-2"})
    assert wordfile.read_stamp(f) == {"build": "abc1234567", "send": "2026-11-08-2", "document": "manuscript"}
    assert wordkit.text(f) == "Text.", "the document itself is untouched"


def sent_docx(repo, stem: str) -> "Path":  # noqa: F821
    s = registry(repo)[-1]
    return repo / "reviews" / s["dir"] / s["documents"][stem]["docx"]


def test_word_copies_go_out_stamped_and_come_back_as_a_round(paper, diffs, capsys):
    assert send("--to", "WJ", "--formats", "docx") == 0
    s = registry(paper)[0]
    assert s["formats"] == ["pdf", "docx"] and s["documents"]["SI"]["docx"] == f"my-paper-{TODAY}-SI.docx"
    ms, si = sent_docx(paper, "manuscript"), sent_docx(paper, "SI")
    assert wordfile.read_stamp(ms) == {"build": s["short"], "send": s["id"], "document": "manuscript", "for": "WJ"}
    assert ms.name in s["sha256"], "the Word copies are part of the send's record"

    edit_and_commit(paper, "The advantage grows", "The advantage clearly grows")   # text moves on after sending
    (wordkit.Reviewer(ms).comment("recovery window widens", "Which window?")
     .replace("more top", "more of the top").save(paper / "wj-manuscript.docx"))
    wordkit.Reviewer(si).comment("random sample", "How random?").save(paper / "wj-si.docx")
    capsys.readouterr()
    # SI given first: the round still runs manuscript first
    assert review.main(["intake", str(paper / "wj-si.docx"), str(paper / "wj-manuscript.docx"), "--from", "WJ"]) == 0
    out = capsys.readouterr().out
    assert f"stamped build {s['short']}: anchoring against the text the coauthor read" in out
    assert "1 suggested edits" in out and f"sent {s['id']} to WJ" in out

    rd = round_dir(paper, "WJ1")
    data = ledger.load(rd)
    r = data["round"]
    assert (data["schema"], r["source"], r["send_id"], r["sent"]) == (2, "docx", s["id"], s["short"])
    assert [f["file"] for f in r["files"]] == ["manuscript.docx", "SI.docx"] and (rd / "SI.docx").exists()
    got = [(c["id"], c["type"], c["document"], c["anchor"]["file"], c["anchor"]["line"], c["page"])
           for c in data["comments"]]
    assert got == [("WJ1.01", "Suggestion", "manuscript", "sections/_intro.qmd", 3, None),
                   ("WJ1.02", "Comment", "manuscript", "sections/_intro.qmd", 4, None),
                   ("WJ1.03", "Comment", "SI", "sections/si/_extra.qmd", 3, None)]
    c2 = data["comments"][1]
    assert c2["current"]["state"] == "edited", "anchored as sent, then carried to the edited sentence"
    assert data["comments"][0]["suggestion"]["new"].startswith("Adaptive selection recovers more of the top")
    assert not any("needs_review" in c["flags"] for c in data["comments"])

    assert ledger.main(["show", "WJ1.01"]) == 0
    assert "suggested: “Adaptive selection recovers more top" in capsys.readouterr().out
    assert respond.main(["respond", "WJ1", "--no-docx", "--no-diff"]) == 0
    rows = table_rows((rd / "response.md").read_text(encoding="utf-8"))
    assert [r[1] for r in rows] == ["-", "-", "-"], "no pages in a Word copy"
    assert rows[2][2] == "SI: Extra methods"
    assert not (rd / "replied.pdf").exists() and review.main(["reply-pdf", "WJ1"]) == 1


def test_a_word_file_without_a_stamp_is_matched_by_its_name_or_the_working_tree(paper, fake_tex, capsys, tmp_path):
    assert send("--to", "WJ", "--formats", "docx") == 0
    ms = sent_docx(paper, "manuscript")
    plain = tmp_path / ms.name
    wordkit.Reviewer(wordkit.make(plain, wordkit.text(ms).splitlines())).comment(
        "recovery window", "Which?").save(plain)
    capsys.readouterr()
    assert review.main(["intake", str(plain), "--from", "WJ"]) == 0
    assert "stamped build" in capsys.readouterr().out, "the file's name names the send"
    other = wordkit.Reviewer(wordkit.make(tmp_path / "notes.docx", wordkit.text(ms).splitlines())).comment(
        "recovery window", "Which?").save(tmp_path / "notes.docx")
    assert review.main(["intake", str(other), "--from", "DM"]) == 0
    assert "no Scriptorium stamp" in capsys.readouterr().out


def test_old_ledgers_upgrade_on_load_and_migrate_writes_them(paper, fake_tex, capsys):
    assert send("--to", "WJ") == 0
    s = registry(paper)[0]
    annotate(paper / "reviews" / s["dir"] / s["pdf"], paper / "wj.pdf", "recovery window widens", "Which window?")
    assert review.main(["intake", str(paper / "wj.pdf"), "--from", "WJ", "--no-crops"]) == 0
    rd = round_dir(paper, "WJ1")
    raw = json.loads((rd / "comments.json").read_text())
    assert raw["schema"] == 2 and raw["round"]["source"] == "pdf" and raw["round"]["send_id"] == s["id"]
    assert raw["comments"][0]["source_ref"] == raw["comments"][0]["xref"]
    # as a schema 1 ledger was written
    raw["schema"] = 1
    for k in ("source", "send_id"):
        raw["round"].pop(k)
    raw["comments"][0].pop("source_ref")
    (rd / "comments.json").write_text(json.dumps(raw))
    up = ledger.load(rd)
    assert (up["schema"], up["round"]["source"], up["comments"][0]["source_ref"]) == (2, "pdf", raw["comments"][0]["xref"])
    capsys.readouterr()
    assert ledger.main(["migrate"]) == 0
    assert f"WJ1: schema 1 -> 2, came back on {s['id']}" in capsys.readouterr().out
    assert json.loads((rd / "comments.json").read_text())["round"]["send_id"] == s["id"]
    assert ledger.main(["migrate"]) == 0 and "0 round(s) rewritten" in capsys.readouterr().out


def test_send_refuses_unknown_formats_and_share_without_gdoc(paper, fake_tex, capsys):
    assert send("--to", "WJ", "--formats", "pdf,odt") == 1
    assert send("--to", "WJ", "--share") == 1
    assert "add gdoc to --formats" in capsys.readouterr().out
    assert not (paper / "reviews" / "sends.json").exists()
    git(paper, "status")
