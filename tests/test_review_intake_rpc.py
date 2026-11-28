"""Review intake through the same JSON-RPC subprocess the desktop app runs."""

from __future__ import annotations

import json
from pathlib import Path

import pymupdf
import pytest

import wordkit
from conftest import git
from scriptorium import server
from test_intake_word import sent_docx
from test_sends import annotate, registry, send
from test_server import Client


@pytest.fixture
def client(paper):
    c = Client(paper)
    yield c
    assert c.close() == 0
    assert c.proc.stdout.read() == "", "there is no output outside RPC replies"


SENTENCE = "The advantage grows as the recovery window widens."


def review_pdf(path: Path, *, annotated: bool = True, stamp: str | None = None, author: str = "Willem Jespers") -> Path:
    with pymupdf.open() as doc:
        page = doc.new_page()
        page.insert_text((72, 72), SENTENCE)
        if stamp:
            page.insert_text((72, 730), f"scriptorium build {stamp}", fontsize=8)
        if annotated:
            mark = page.add_highlight_annot(page.search_for("recovery window"))
            mark.set_info(title=author, content="Which window?", creationDate="D:20261128100500+00'00'")
            mark.update()
        doc.save(path)
    return path


def test_inspect_a_stamped_pdf_finds_its_send_and_recipient(paper, fake_tex, client, tmp_path):
    assert send("--to", "WJ") == 0
    sent = registry(paper)[0]
    original = paper / "reviews" / sent["dir"] / sent["pdf"]
    returned = tmp_path / "annotated.pdf"
    annotate(original, returned, "recovery window widens", "Which window?", author="Other account")
    before = git(paper, "status", "--porcelain")

    result = client.result("review.inspect", paths=[str(returned)])
    assert result["source"] == "pdf" and result["files"] == [str(returned)]
    assert (result["pages"], result["annotations"], result["comments"], result["suggestions"]) == (2, 1, 1, 0)
    assert result["authors"] == ["Other account"] and not result["diff_pdf"]
    assert (result["commit"], result["commit_known"], result["dirty"]) == (sent["short"], True, False)
    assert result["sent"] == {"id": sent["id"], "to": ["WJ"]}
    assert {"initials": "WJ", "name": "Willem Jespers", "email": "wj@example.org"} in result["coauthors"]
    suggested = result["suggested"]
    assert (suggested["from_initials"], suggested["reviewer"], suggested["round"], suggested["prefix"]) == (
        "WJ", "Willem Jespers", 1, "WJ1")
    assert not suggested["exists"] and not (paper / "reviews" / suggested["folder"]).exists()
    assert git(paper, "status", "--porcelain") == before


def test_inspect_an_unstamped_pdf_infers_a_coauthor_by_name(client, tmp_path):
    pdf = review_pdf(tmp_path / "returned.pdf", author="Jespers")
    result = client.result("review.inspect", paths=[str(pdf)])
    assert result["commit"] is None and result["sent"] is None and not result["commit_known"] and not result["dirty"]
    assert result["authors"] == ["Jespers"]
    assert result["suggested"] == {
        "from_initials": "WJ", "reviewer": "Willem Jespers", "initials": "WJ", "round": 1, "prefix": "WJ1",
        "folder": "2026-11-28_jespers", "received": "2026-11-28", "exists": False,
    }


def test_inspect_reports_a_dirty_stamp_separately_from_the_known_commit(client, paper, tmp_path):
    commit = git(paper, "rev-parse", "--short", "HEAD")
    pdf = review_pdf(tmp_path / "returned.pdf", stamp=f"{commit}+dirty")
    result = client.result("review.inspect", paths=[str(pdf)])
    assert (result["commit"], result["commit_known"], result["dirty"]) == (commit, True, True)


def test_an_unannotated_pdf_can_be_inspected_but_cannot_be_imported(client, paper, tmp_path):
    pdf = review_pdf(tmp_path / "empty.pdf", annotated=False)
    result = client.result("review.inspect", paths=[str(pdf)])
    assert result["pages"] == 1 and result["annotations"] == result["comments"] == result["suggestions"] == 0
    assert result["authors"] == []
    assert client.call("review.intake", paths=[str(pdf)])["error"]["message"] == "no annotations found"
    assert not (paper / "reviews").exists()


@pytest.mark.parametrize("method", ["review.inspect", "review.intake"])
def test_rpc_rejects_missing_mixed_or_multiple_pdf_sources(method, client, tmp_path):
    pdf = review_pdf(tmp_path / "annotated.pdf")
    docx = wordkit.make(tmp_path / "returned.docx", [SENTENCE])
    cases = [(None, "paths"), ([], "paths"), ([1], "paths"), ([str(tmp_path / "missing.pdf")], "no file"),
             ([str(pdf), str(docx)], "choose one annotated PDF"), ([str(pdf), str(pdf)], "choose one annotated PDF")]
    for paths, message in cases:
        error = client.call(method, paths=paths)["error"]
        assert error["code"] == server.COMMAND_ERROR and message in error["message"]
    assert client.result("ping")["version"]


def test_inspect_and_import_word_files_returned_from_a_send(client, paper, fake_tex, tmp_path):
    assert send("--to", "WJ", "--formats", "docx") == 0
    sent = registry(paper)[0]
    manuscript = wordkit.Reviewer(sent_docx(paper, "manuscript")).comment("recovery window", "Which window?").replace(
        "widens", "grows wider").save(tmp_path / "annotated.docx")
    si = wordkit.Reviewer(sent_docx(paper, "SI")).comment("random sample", "How random?").save(tmp_path / "si.docx")
    paths = [str(si), str(manuscript)]
    result = client.result("review.inspect", paths=paths)
    assert result["source"] == "docx" and result["pages"] is None and not result["diff_pdf"]
    assert (result["annotations"], result["comments"], result["suggestions"], result["authors"]) == (3, 2, 1, ["Willem Jespers"])
    assert (result["commit"], result["commit_known"], result["dirty"]) == (sent["short"], True, False)
    assert result["sent"] == {"id": sent["id"], "to": ["WJ"]}
    assert result["suggested"]["prefix"] == "WJ1" and result["suggested"]["received"] == "2026-11-07"
    assert client.result("ledger.rounds") == []

    imported = client.result("review.intake", paths=paths)
    assert imported["total"] == imported["anchored"] == 3
    rd = paper / "reviews" / imported["folder"]
    assert (rd / "manuscript.docx").read_bytes() == manuscript.read_bytes()
    assert (rd / "SI.docx").read_bytes() == si.read_bytes()
    assert not (rd / "crops").exists()


def test_intake_copies_crops_and_creates_live_ledger_with_explicit_fields(client, paper, tmp_path):
    pdf = review_pdf(tmp_path / "annotated.pdf", stamp=git(paper, "rev-parse", "--short", "HEAD"))
    before = (pdf.read_bytes(), pdf.stat().st_mtime_ns)
    result = client.result("review.intake", paths=[str(pdf)], reviewer="New Reader", initials="nr", round=3)
    assert (result["prefix"], result["folder"], result["reviewer"], result["initials"], result["round"]) == (
        "NR3", "2026-11-28_reader", "New Reader", "NR", 3)
    assert (result["source"], result["total"], result["anchored"], result["needs_review"], result["duplicates"]) == ("pdf", 1, 1, 0, 0)
    assert "NR3: 1 comments from 1 pages" in result["output"] and "stamped build" in result["output"]
    rd = paper / "reviews" / result["folder"]
    assert (rd / "annotated.pdf").read_bytes() == before[0]
    assert (pdf.read_bytes(), pdf.stat().st_mtime_ns) == before
    ledger = json.loads((rd / "comments.json").read_text())
    assert (rd / ledger["comments"][0]["crop"]).is_file()
    (comment,) = client.result("ledger.comments", round="NR3")
    assert comment["id"] == "NR3.01" and comment["where"]["file"] == "sections/_intro.qmd"
    assert client.result("ping")["version"]


def test_intake_requires_force_to_rebuild_the_existing_round(client, paper, tmp_path):
    pdf = review_pdf(tmp_path / "annotated.pdf")
    paths = [str(pdf)]
    first = client.result("review.intake", paths=paths)
    client.result("ledger.set", id="WJ1.01", status="deferred", response="Response already drafted.")
    ledger = paper / "reviews" / first["folder"] / "comments.json"
    before = ledger.read_bytes()
    info = client.result("review.inspect", paths=paths)["suggested"]
    assert info["exists"] and info["prefix"] == "WJ1" and info["folder"] == first["folder"]
    assert "exists" in client.call("review.intake", paths=paths)["error"]["message"]
    assert ledger.read_bytes() == before

    assert client.call("review.intake", paths=paths, force="false")["error"]["message"] == "error: force must be a boolean"
    rebuilt = client.result("review.intake", paths=paths, force=True)
    assert rebuilt["prefix"] == "WJ1" and rebuilt["folder"] == first["folder"]
    assert ledger.read_bytes() != before and len(client.result("ledger.rounds")) == 1
