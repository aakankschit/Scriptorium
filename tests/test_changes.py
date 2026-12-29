"""`scriptorium.changes`: what was changed for each review comment, whether it
still stands, and what replaced it. The text is made up."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from scriptorium import changes

WELL = "The method reproduces experimental hydration free energies well."
RMSE = "The method reproduces experimental hydration free energies with an RMSE of 1.1 kcal/mol (n = 42)."
TABLE = "The method reproduces experimental hydration free energies closely (Table 2)."
INTRO = "Hydration free energies were computed for 42 neutral solutes."
OUTRO = "Here the free energy of transfer from gas to water is meant throughout the text."
# One paragraph on one line, as some authors write: two comments each change a few of its words.
LONG = ("Solvation models are judged by how well they reproduce measured free energies. "
        "Our method was tested on a set of small molecules and performs well on most of them. "
        "The largest errors are found for charged solutes, where the reference data are also sparse. "
        "We therefore report the neutral and the charged subsets separately in what follows.")


def page(*paragraphs: str) -> str:
    return "\n\n".join(paragraphs) + "\n"


def only(found: list[dict]) -> dict:
    assert len(found) == 1, found
    return found[0]


def record(old: str, new: str) -> dict:
    """The one change between two versions of a text, as it would be recorded."""
    return only(changes.spans(old, new))


# ---------------------------------------------------------------------------
# spans
# ---------------------------------------------------------------------------

def test_a_change_is_the_words_taken_out_and_put_in_with_the_text_around_them():
    s = record(page(INTRO, WELL, OUTRO), page(INTRO, RMSE, OUTRO))
    assert (s["old"], s["new"]) == ("well", "with an RMSE of 1.1 kcal/mol (n = 42)")
    assert s["before"].endswith("experimental hydration free energies ") and s["after"].startswith(". Here the free energy")
    assert s["line"] == 3


def test_identical_and_rewrapped_text_has_no_changes():
    assert changes.spans(page(LONG), page(LONG)) == []
    wrapped = LONG.replace(". ", ".\n")
    assert changes.spans(page(INTRO, LONG), page(INTRO, wrapped)) == []
    assert changes.spans(page(INTRO, wrapped), page(INTRO, LONG)) == []
    assert changes.spans(page(INTRO, LONG), page(INTRO, "", LONG)) == [], "a blank line more is not a change of words"


def test_words_put_in_and_words_taken_out():
    put = record(page(INTRO, OUTRO), page(INTRO, OUTRO.replace("is meant", "is always meant")))
    assert (put["old"], put["new"]) == ("", "always")
    took = record(page(INTRO, OUTRO), page(INTRO, OUTRO.replace(" throughout the text", "")))
    assert (took["old"], took["new"]) == ("throughout the text", "")


def test_changes_far_apart_in_one_long_line_are_separate_and_close_ones_are_one():
    a = LONG.replace("small molecules", "642 small molecules").replace("sparse", "scarce")
    first, second = changes.spans(page(LONG), page(a))
    assert (first["old"], first["new"], second["old"], second["new"]) == ("", "642", "sparse", "scarce")
    b = LONG.replace("neutral and the charged", "charged and the neutral")
    joined = record(page(LONG), page(b))
    assert joined["old"] == "neutral and the charged" and joined["new"] == "charged and the neutral"


def test_a_bracket_both_versions_share_stays_with_the_words_it_closes():
    s = record(page(INTRO, RMSE), page(INTRO, TABLE))
    assert (s["old"], s["new"]) == ("with an RMSE of 1.1 kcal/mol (n = 42)", "closely (Table 2)")
    s = record(page("We used (in all runs) a cutoff."), page("We used (throughout) a cutoff."))
    assert (s["old"], s["new"]) == ("in all runs", "throughout"), "balanced as it is: nothing is taken in"


def test_a_rewrap_with_one_word_changed_is_that_one_change():
    wrapped = LONG.replace(". ", ".\n").replace("sparse", "scarce")
    s = record(page(LONG), page(wrapped))
    assert (s["old"], s["new"]) == ("sparse", "scarce")


# ---------------------------------------------------------------------------
# state: does a recorded change still stand?
# ---------------------------------------------------------------------------

BEFORE = page(INTRO, WELL, OUTRO)
AFTER = page(INTRO, RMSE, OUTRO)
QUANTIFIED = record(BEFORE, AFTER)
EXTRA = "A further paragraph says that the agreement holds closely for alcohols and amines alike."

STATES = [
    ("as it was made", QUANTIFIED, AFTER, "stands"),
    ("the paragraph moved to the end", QUANTIFIED, page(INTRO, OUTRO, RMSE), "stands"),
    ("the paragraph moved to the start", QUANTIFIED, page(RMSE, INTRO, OUTRO), "stands"),
    ("the file rewrapped", QUANTIFIED, AFTER.replace(" ", "\n", 9).replace("of 1.1", "of\n1.1"), "stands"),
    ("other words of the sentence changed", QUANTIFIED, AFTER.replace("The method reproduces", "Our approach recovers"), "stands"),
    ("the words replaced", QUANTIFIED, page(INTRO, TABLE, OUTRO), "edited"),
    ("the words put back as they were", QUANTIFIED, BEFORE, "edited"),
    ("the number changed", QUANTIFIED, AFTER.replace("1.1", "1.3"), "edited"),
    ("the paragraph deleted", QUANTIFIED, page(INTRO, OUTRO), "gone"),
    ("the file deleted", QUANTIFIED, None, "gone"),
    ("the file emptied", QUANTIFIED, "", "gone"),
]


@pytest.mark.parametrize("why,rec,text,expected", STATES, ids=[s[0] for s in STATES])
def test_whether_a_change_still_stands(why, rec, text, expected):
    assert changes.state(rec, text)["state"] == expected


def test_a_standing_change_is_found_where_it_is_now():
    moved = page(INTRO, OUTRO, RMSE)
    st = changes.state(QUANTIFIED, moved)
    assert st["line"] == 5 and moved[st["start"]:st["end"]] == "with an RMSE of 1.1 kcal/mol (n = 42)"


def test_two_comments_changing_different_words_of_one_long_line_both_stand():
    one = LONG.replace("small molecules", "642 small molecules")
    both = one.replace("sparse", "scarce")
    first, second = record(page(LONG), page(one)), record(page(one), page(both))
    assert changes.state(first, page(both))["state"] == "stands"
    assert changes.state(second, page(both))["state"] == "stands"
    close = one.replace("and performs well", "and performs acceptably")   # eight words on from the first change
    assert changes.state(first, page(close))["state"] == "stands"


def test_a_short_word_found_elsewhere_does_not_make_a_replaced_change_stand():
    """"closely" was put in for one comment and then replaced; the same word stands in
    another paragraph, which must not be taken for the change."""
    made = record(page(INTRO, WELL, EXTRA), page(INTRO, WELL.replace("well", "closely"), EXTRA))
    assert made["new"] == "closely"
    later = page(INTRO, RMSE, EXTRA)
    assert "closely" in later
    assert changes.state(made, later)["state"] == "edited"
    assert changes.state(made, page(INTRO, WELL.replace("well", "closely"), EXTRA))["state"] == "stands"


def test_words_taken_out_stand_until_they_are_put_back():
    cut = record(page(INTRO, OUTRO), page(INTRO, OUTRO.replace(" throughout the text", "")))
    shorter = page(INTRO, OUTRO.replace(" throughout the text", ""))
    assert changes.state(cut, shorter)["state"] == "stands"
    assert changes.state(cut, page(OUTRO.replace(" throughout the text", ""), INTRO))["state"] == "stands", "moved"
    assert changes.state(cut, page(INTRO, OUTRO))["state"] == "edited", "the words are back"
    assert changes.state(cut, page(INTRO))["state"] != "edited", "the sentence is gone, the words with it"


def test_words_put_in_stand_until_they_are_taken_out():
    put = record(page(INTRO, OUTRO), page(INTRO, OUTRO.replace("is meant", "is always meant")))
    assert changes.state(put, page(INTRO, OUTRO.replace("is meant", "is always meant")))["state"] == "stands"
    assert changes.state(put, page(INTRO, OUTRO))["state"] == "edited"


def test_a_long_change_found_once_stands_whatever_is_around_it_now():
    sentence = "We repeated every calculation with three independent random seeds."
    made = record(page(INTRO, OUTRO), page(INTRO, sentence, OUTRO))
    elsewhere = page("A new opening paragraph.", "Something else entirely. " + sentence + " And more after it.")
    assert changes.state(made, elsewhere)["state"] == "stands"


# ---------------------------------------------------------------------------
# which later change replaced it
# ---------------------------------------------------------------------------

def test_the_change_that_replaced_another_is_named():
    quantified = {**QUANTIFIED, "at": "2026-11-02T10:00:00Z"}
    shortened = {**record(AFTER, page(INTRO, TABLE, OUTRO)), "at": "2026-11-12T10:00:00Z"}
    elsewhere = {**record(page(INTRO, OUTRO), page(INTRO, OUTRO.replace("is meant", "is always meant"))),
                 "at": "2026-11-13T10:00:00Z"}
    assert changes.replaced_by(quantified, [elsewhere, shortened]) is shortened
    assert changes.replaced_by(quantified, [elsewhere]) is None
    assert changes.replaced_by(shortened, [elsewhere]) is None


def test_putting_deleted_words_back_replaces_the_deletion():
    cut = {**record(page(INTRO, OUTRO), page(INTRO, OUTRO.replace(" throughout the text", ""))), "at": "2026-11-02T10:00:00Z"}
    back = {**record(page(INTRO, OUTRO.replace(" throughout the text", "")), page(INTRO, OUTRO)), "at": "2026-11-03T10:00:00Z"}
    assert changes.replaced_by(cut, [back]) is back


# ---------------------------------------------------------------------------
# The ledger: two reviewers' rounds on one paper
# ---------------------------------------------------------------------------

def entry(prefix: str, n: int, line: int, text: str, **fields) -> dict:
    return {"id": f"{prefix}.{n:02d}", "seq": n, "page": 1, "type": "Highlight", "author": prefix, "created": None,
            "comment": f"Comment {n}", "quote": text, "context": text, "replies": [], "crop": None,
            "anchor": {"file": "sections/_results.qmd", "line": line, "text": text, "score": 100.0, "method": "fuzzy",
                       "candidates": []},
            "current": {"file": "sections/_results.qmd", "line": line, "state": "same", "checked": "2026-11-01"},
            "kind": None, "status": "open", "response": "", "links": {}, "group": None, "proposal": None,
            "resolved_in": None, "flags": [], **fields}


@pytest.fixture
def rounds(paper) -> Path:
    """JS's third round and JD's second, both on the results section."""
    (paper / "sections" / "_results.qmd").write_text(BEFORE, encoding="utf-8", newline="\n")
    (paper / "manuscript.qmd").write_text("---\ntitle: T\n---\n\n{{< include sections/_intro.qmd >}}\n\n"
                                          "{{< include sections/_results.qmd >}}\n", encoding="utf-8", newline="\n")
    reviews = paper / "reviews"
    for folder, prefix, who, comments in (
            ("2026-10-20_smith", "JS3", "John Smith", [entry("JS3", 8, 3, WELL), entry("JS3", 11, 5, OUTRO)]),
            ("2026-10-28_doe", "JD2", "Jane Doe", [entry("JD2", 19, 3, WELL), entry("JD2", 7, 1, INTRO)])):
        rd = reviews / folder
        rd.mkdir(parents=True)
        (rd / "comments.json").write_text(json.dumps({
            "schema": 2, "round": {"prefix": prefix, "reviewer": who, "round": int(prefix[-1]), "received": folder[:10],
                                   "source": "pdf", "send_id": None, "pdf": "annotated.pdf", "pages": 3,
                                   "pdf_sha256": "0" * 64},
            "comments": comments}), encoding="utf-8", newline="\n")
    return reviews


def results(paper: Path, text: str | None = None) -> str:
    path = paper / "sections" / "_results.qmd"
    if text is not None:
        path.write_text(text, encoding="utf-8", newline="\n")
    return path.read_text(encoding="utf-8")


def edit_for(reviews: Path, paper: Path, cid: str, new_text: str, by: str = "hand") -> list[dict]:
    """Change the results section and record what changed for comment `cid`."""
    old = results(paper)
    results(paper, new_text)
    return changes.record_edit(reviews, cid, "sections/_results.qmd", old, new_text, by=by)


def test_existing_windows_change_paths_work_with_either_buffer_spelling(paper, rounds):
    cid = "JS3.08"
    file, old_file = "sections/_results.qmd", r"sections\_results.qmd"
    changes.record_edit(rounds, cid, file, BEFORE, AFTER, by="hand", turn="t1")
    rd, data, c = changes.L.locate_id(rounds, cid)
    c["changes"][0]["file"] = old_file
    (rd / "comments.json").write_text(json.dumps(data), encoding="utf-8", newline="\n")

    for spelling in (file, old_file):
        buffers = {spelling: AFTER}
        entry = changes.states(rounds, buffers)[cid]
        assert entry["state"] == "stands"
        assert entry["records"][0]["file"] == file
        assert buffers == {spelling: AFTER}
    assert changes.record_edit(rounds, cid, old_file, BEFORE, AFTER, by="hand") == []
    assert changes.forget(rounds, turn="t1", files=[old_file]) == 1


def test_a_recorded_change_is_kept_in_the_ledger_once(paper, rounds):
    made = edit_for(rounds, paper, "JS3.08", AFTER)
    assert [(r["old"], r["new"], r["by"], r["file"]) for r in made] == [
        ("well", "with an RMSE of 1.1 kcal/mol (n = 42)", "hand", "sections/_results.qmd")]
    assert changes.record_edit(rounds, "JS3.08", "sections/_results.qmd", BEFORE, AFTER, by="hand") == [], "not twice"
    kept = json.loads((rounds / "2026-10-20_smith" / "comments.json").read_text())["comments"][0]["changes"]
    assert len(kept) == 1 and kept[0]["id"] == made[0]["id"] and kept[0]["at"].endswith("Z")


def test_a_change_replaced_for_another_comment_says_which(paper, rounds):
    edit_for(rounds, paper, "JS3.08", AFTER)
    assert changes.states(rounds)["JS3.08"]["state"] == "stands"
    edit_for(rounds, paper, "JD2.19", page(INTRO, TABLE, OUTRO), by="claude")
    st = changes.states(rounds)
    assert (st["JS3.08"]["state"], st["JS3.08"]["by"]) == ("edited", ["JD2.19"])
    assert st["JS3.08"]["records"][0]["replaced_by"] == "JD2.19"
    assert (st["JD2.19"]["state"], st["JD2.19"]["by"]) == ("stands", [])
    assert changes.note("JS3.08", st["JS3.08"]) == "This passage was revised again later, in response to comment JD2.19."
    assert changes.note("JD2.19", st["JD2.19"]) == ""


def test_text_not_yet_saved_is_read_instead_of_the_file(paper, rounds):
    edit_for(rounds, paper, "JS3.08", AFTER)
    unsaved = {"sections/_results.qmd": page(INTRO, TABLE, OUTRO)}
    assert changes.states(rounds, unsaved)["JS3.08"]["state"] == "edited"
    assert changes.states(rounds)["JS3.08"]["state"] == "stands"


def test_a_comments_own_second_change_is_not_an_overwrite(paper, rounds):
    edit_for(rounds, paper, "JS3.08", AFTER)
    edit_for(rounds, paper, "JS3.08", AFTER.replace("1.1", "1.3"))
    st = changes.states(rounds)["JS3.08"]
    assert st["state"] == "stands" and st["by"] == []
    assert sorted(r["state"] for r in st["records"]) == ["revised", "stands"]


def test_an_edit_by_hand_that_no_comment_owns_still_shows(paper, rounds):
    edit_for(rounds, paper, "JS3.08", AFTER)
    results(paper, page(INTRO, TABLE, OUTRO))
    st = changes.states(rounds)["JS3.08"]
    assert (st["state"], st["by"]) == ("edited", [])
    assert changes.note("JS3.08", st) == "This passage was revised again later."


def test_an_edit_about_to_be_made_names_the_comments_whose_changes_it_rewrites(paper, rounds):
    edit_for(rounds, paper, "JS3.08", AFTER)
    (rd, data, c) = changes.L.locate_id(rounds, "JS3.08")
    changes.L.set_fields(rounds, "JS3.08", response="We now state the RMSE and sample size in the text.")
    hits = changes.touching(rounds, "sections/_results.qmd", AFTER, page(INTRO, TABLE, OUTRO), but="JD2.19")
    assert [(h["id"], h["response"]) for h in hits] == [("JS3.08", "We now state the RMSE and sample size in the text.")]
    assert changes.touching(rounds, "sections/_results.qmd", AFTER, AFTER.replace("42 neutral", "42 small neutral")) == []
    assert changes.touching(rounds, "sections/_results.qmd", AFTER, page(INTRO, TABLE, OUTRO), but="JS3.08") == [], \
        "an edit for the same comment is not a warning"
    inside = AFTER.replace("an RMSE of 1.1", "an overall RMSE of 1.1")
    assert [h["id"] for h in changes.touching(rounds, "sections/_results.qmd", AFTER, inside)] == ["JS3.08"], \
        "words put into the middle of the change"
    assert changes.touching(rounds, "sections/_other.qmd", AFTER, page(INTRO, TABLE, OUTRO)) == []


def test_overlaps_list_what_was_replaced_what_stands_together_and_what_triage_linked(paper, rounds):
    edit_for(rounds, paper, "JS3.08", AFTER)
    edit_for(rounds, paper, "JD2.19", page(INTRO, TABLE, OUTRO))
    # Two comments whose changes both stand in the last paragraph.
    edit_for(rounds, paper, "JS3.11", page(INTRO, TABLE, OUTRO.replace("is meant", "is always meant")))
    edit_for(rounds, paper, "JD2.07", page(INTRO, TABLE, OUTRO.replace("is meant", "is always meant").replace("from gas", "from the gas")))
    found = changes.overlaps(rounds)
    assert [(o["kind"], o["comments"], o["replaced"], o["by"], o["line"]) for o in found] == [
        ("replaced", ["JS3.08", "JD2.19"], "JS3.08", "JD2.19", 3),
        ("together", ["JD2.07", "JS3.11"], None, None, 5)]
    assert [o["kind"] for o in changes.overlaps(rounds, "JS3")] == ["replaced", "together"]

    rd, data, c = changes.L.locate_id(rounds, "JS3.11")
    c["links"] = {"conflicts": ["JD2.19"]}
    changes.L.save(rd, data)
    kinds = [(o["kind"], o["comments"]) for o in changes.overlaps(rounds)]
    assert ("conflict", ["JD2.19", "JS3.11"]) in kinds and len(kinds) == 3


def test_recorded_changes_can_be_dropped_one_by_one_or_by_turn(paper, rounds):
    one = edit_for(rounds, paper, "JS3.08", AFTER)[0]
    old = results(paper)
    new = page(INTRO, RMSE, OUTRO.replace("is meant", "is always meant"))
    results(paper, new)
    changes.record_edit(rounds, "JS3.11", "sections/_results.qmd", old, new, by="claude", turn="t1")
    assert changes.forget(rounds, turn="t1") == 1 and "JS3.11" not in changes.states(rounds)
    assert changes.forget(rounds, cid="JS3.08", record=one["id"]) == 1 and changes.states(rounds) == {}
    assert changes.forget(rounds, turn="t1") == 0


# ---------------------------------------------------------------------------
# With the paper's history: changes not tied to a comment yet, and turns
# ---------------------------------------------------------------------------

from scriptorium import history  # noqa: E402
from test_server import Client  # noqa: E402


def test_changes_made_by_hand_are_offered_until_they_are_tied_to_a_comment(paper, rounds):
    changes.ensure_baseline(paper)
    assert changes.candidates(paper, rounds, "JS3.08") == []
    results(paper, page(INTRO, RMSE, OUTRO.replace("is meant", "is always meant")))
    first, second = changes.candidates(paper, rounds, "JS3.08")
    assert (first["old"], first["new"], first["near"], first["line"]) == ("well", "with an RMSE of 1.1 kcal/mol (n = 42)", True, 3)
    assert (second["old"], second["new"], second["near"]) == ("", "always", False)

    out = changes.attribute(paper, rounds, "JS3.08", [first["key"]])
    assert len(out["added"]) == 1 and out["left"] == 1 and out["added"][0]["by"] == "hand"
    assert [c["new"] for c in changes.candidates(paper, rounds, "JS3.11")] == ["always"], "the other is still on offer"
    assert changes.states(rounds)["JS3.08"]["state"] == "stands"


def test_a_change_made_on_top_of_another_names_the_words_it_replaced(paper, rounds):
    """The baseline has "well"; JS3.08 made it the RMSE; then by hand it became "closely (Table 2)".
    What is offered for the second change replaces the RMSE, not "well", so JS3.08 is seen as replaced."""
    changes.ensure_baseline(paper)
    results(paper, page(INTRO, RMSE, OUTRO.replace("is meant", "is always meant")))
    rmse = changes.candidates(paper, rounds, "JS3.08")[0]
    changes.attribute(paper, rounds, "JS3.08", [rmse["key"]])   # "always" is left, so the baseline stays
    results(paper, page(INTRO, TABLE, OUTRO.replace("is meant", "is always meant")))
    offered = changes.candidates(paper, rounds, "JD2.19")
    table = next(c for c in offered if c["new"] == "closely (Table 2)")
    assert table["old"] == "with an RMSE of 1.1 kcal/mol (n = 42)"
    changes.attribute(paper, rounds, "JD2.19", [table["key"]])
    st = changes.states(rounds)
    assert (st["JS3.08"]["state"], st["JS3.08"]["by"]) == ("edited", ["JD2.19"])
    assert st["JD2.19"]["state"] == "stands"


def test_when_nothing_is_left_the_baseline_moves_to_now(paper, rounds):
    changes.ensure_baseline(paper)
    was = changes.baseline(paper)
    results(paper, AFTER)
    only_one = only(changes.candidates(paper, rounds, "JS3.08"))
    assert changes.attribute(paper, rounds, "JS3.08", [only_one["key"]])["left"] == 0
    assert changes.baseline(paper) != was
    assert changes.candidates(paper, rounds) == []
    results(paper, page(INTRO, TABLE, OUTRO))
    assert only(changes.candidates(paper, rounds))["old"] == "with an RMSE of 1.1 kcal/mol (n = 42)"


def test_the_ledger_and_files_that_are_not_text_are_never_offered(paper, rounds):
    changes.ensure_baseline(paper)
    changes.L.set_fields(rounds, "JS3.08", response="A response.")
    (paper / "references.bib").write_text("@article{new2026, title = {Fetched from Zotero}}\n",
                                          encoding="utf-8", newline="\n")
    (paper / "figure.png").write_bytes(b"\x89PNG\x00\x01")
    (paper / "notes.txt").write_text("not a source of the paper\n", encoding="utf-8", newline="\n")
    assert changes.candidates(paper, rounds) == []


def test_what_a_turn_changed_is_recorded_for_its_comment_and_is_not_offered_again(paper, rounds):
    changes.ensure_baseline(paper)
    before = history.checkpoint(paper, kind="turn-before", meta={"turn": "t1"})
    results(paper, AFTER)
    after = history.checkpoint(paper, kind="turn-after", meta={"turn": "t1"})
    made = changes.record_turn(paper, rounds, "JS3.08", before["id"], after["id"], by="claude", turn="t1")
    assert [(r["old"], r["new"], r["by"], r["turn"]) for r in made] == [("well", "with an RMSE of 1.1 kcal/mol (n = 42)", "claude", "t1")]
    assert changes.candidates(paper, rounds) == [], "the record accounts for it"
    assert changes.record_turn(paper, rounds, "JS3.08", before["id"], after["id"], by="claude", turn="t1") == []


def test_the_server_records_a_turn_and_takes_it_back(paper, rounds):
    c = Client(paper)
    try:
        assert c.result("changes.begin")["ok"] is True
        status = c.result("history.status")
        assert status["ok"] and status["branch"] == "main" and "sections/_results.qmd" in [f["path"] for f in status["changed"]]
        before = c.result("history.checkpoint", kind="turn-before", meta={"turn": "t1", "comment": "JS3.08"})
        results(paper, AFTER)
        (paper / "sections" / "_new.qmd").write_text("A file the turn made.\n", encoding="utf-8", newline="\n")
        c.result("ledger.set", id="JS3.08", response="Done.")
        after = c.result("history.checkpoint", kind="turn-after", meta={"turn": "t1", "comment": "JS3.08"})
        files = c.result("history.changed", a=before["id"], b=after["id"])
        assert [(f["path"], f["state"]) for f in files] == [("sections/_new.qmd", "added"), ("sections/_results.qmd", "modified")], \
            "the ledger is not listed: it is never rolled back"
        turn = c.result("history.turns")[0]
        assert (turn["turn"], turn["before"], turn["after"], len(turn["files"])) == ("t1", before["id"], after["id"], 2)

        kept = c.result("changes.record_turn", comment="JS3.08", before=before["id"], after=after["id"], by="claude", turn="t1")
        assert kept["added"] == 2, "the changed sentence, and the sentence of the file the turn made"
        assert sorted(r["new"] for r in kept["comment"]["changes"]) == ["A file the turn made.", "with an RMSE of 1.1 kcal/mol (n = 42)"]
        assert c.result("changes.states")["JS3.08"]["state"] == "stands"
        assert c.result("history.text", rev=before["id"], path="sections/_results.qmd") == {"text": BEFORE}
        assert c.result("history.text", rev=before["id"], path="sections/_new.qmd") == {"text": None}
        hits = c.result("changes.touching", file="sections/_results.qmd", before=AFTER, after=page(INTRO, TABLE, OUTRO), comment="JD2.19")
        assert [h["id"] for h in hits] == ["JS3.08"]

        plan = c.result("history.undo", before=before["id"], after=after["id"], dry_run=True)
        assert plan["reverted"] == ["sections/_new.qmd", "sections/_results.qmd"] and plan["checkpoint"] is None
        assert results(paper) == AFTER, "a dry run writes nothing"
        done = c.result("history.undo", before=before["id"], after=after["id"], turn="t1")
        assert done["reverted"] == plan["reverted"] and done["conflicts"] == [] and done["forgotten"] == 2
        assert results(paper) == BEFORE and not (paper / "sections" / "_new.qmd").exists()
        assert c.result("changes.states") == {}, "the turn's record went with it"
        entry = next(x for x in c.result("ledger.comments") if x["id"] == "JS3.08")
        assert entry["response"] == "Done.", "the response written during the turn stays"
        assert c.result("changes.note", comment="JS3.08") == {"note": ""}

        back = c.result("history.restore", rev=done["checkpoint"], paths=["sections/_results.qmd"])
        assert back["restored"] == ["sections/_results.qmd"] and results(paper) == AFTER
    finally:
        c.close()


def test_the_server_offers_and_ties_changes_made_by_hand(paper, rounds):
    c = Client(paper)
    try:
        c.result("changes.begin")
        results(paper, AFTER)
        offered = c.result("changes.candidates", comment="JS3.08")
        assert [(o["new"], o["near"]) for o in offered] == [("with an RMSE of 1.1 kcal/mol (n = 42)", True)]
        tied = c.result("changes.attribute", comment="JS3.08", keys=[offered[0]["key"]])
        assert (tied["added"], tied["left"]) == (1, 0) and tied["comment"]["changes"][0]["by"] == "hand"
        results(paper, page(INTRO, TABLE, OUTRO))
        assert c.result("changes.states")["JS3.08"]["state"] == "edited"
        assert c.result("changes.note", comment="JS3.08") == {"note": "This passage was revised again later."}
        assert len(c.result("changes.candidates")) == 1
        c.result("changes.dismiss")
        assert c.result("changes.candidates") == []
    finally:
        c.close()


def test_history_is_off_outside_a_repository_and_nothing_breaks(tmp_path, monkeypatch):
    folder = tmp_path / "loose"
    folder.mkdir()
    (folder / "manuscript.qmd").write_text("---\ntitle: T\n---\n\nText.\n", encoding="utf-8", newline="\n")
    monkeypatch.chdir(folder)
    c = Client(folder)
    try:
        assert c.result("changes.begin")["ok"] is False
        status = c.result("history.status")
        assert status["ok"] is False and status["why"] and status["changed"] == []
        assert c.result("changes.states") == {} and c.result("changes.overlaps") == []
        assert "error" in c.call("history.checkpoint", kind="turn-before")
    finally:
        c.close()


def test_a_whole_file_a_turn_wrote_is_not_kept_as_a_comments_change(paper, rounds):
    before = history.checkpoint(paper, kind="turn-before", meta={"turn": "t2"})
    (paper / "sections" / "_long.qmd").write_text(" ".join(f"Sentence {i} of a long new section." for i in range(400)) + "\n",
                                                 encoding="utf-8", newline="\n")
    results(paper, AFTER)
    after = history.checkpoint(paper, kind="turn-after", meta={"turn": "t2"})
    made = changes.record_turn(paper, rounds, "JS3.08", before["id"], after["id"], by="claude", turn="t2")
    assert [r["file"] for r in made] == ["sections/_results.qmd"]


def test_an_undo_that_leaves_a_file_keeps_the_record_of_that_file(paper, rounds):
    c = Client(paper)
    try:
        c.result("changes.begin")
        before = c.result("history.checkpoint", kind="turn-before", meta={"turn": "t3"})
        results(paper, AFTER)
        intro = paper / "sections" / "_intro.qmd"
        intro.write_text(intro.read_text(encoding="utf-8").replace("widens", "grows wider"), encoding="utf-8", newline="\n")
        after = c.result("history.checkpoint", kind="turn-after", meta={"turn": "t3"})
        assert c.result("changes.record_turn", comment="JS3.08", before=before["id"], after=after["id"], by="claude", turn="t3")["added"] == 2
        results(paper, AFTER.replace("42 neutral", "42 small neutral"))   # the author goes on in one of the two files
        done = c.result("history.undo", before=before["id"], after=after["id"], turn="t3")
        assert (done["reverted"], done["conflicts"], done["forgotten"]) == (["sections/_intro.qmd"], ["sections/_results.qmd"], 1)
        left = c.result("changes.states")["JS3.08"]
        assert [(r["file"], r["state"]) for r in left["records"]] == [("sections/_results.qmd", "stands")]
    finally:
        c.close()


def test_a_passage_layer_by_layer_from_before_any_change_to_now(paper, rounds):
    edit_for(rounds, paper, "JS3.08", AFTER)
    edit_for(rounds, paper, "JD2.19", page(INTRO, TABLE, OUTRO), by="claude")
    for asked in ("JS3.08", "JD2.19"):   # the same passage, from either comment
        layers = changes.layers(rounds, asked)
        assert [layer["comment"] for layer in layers] == [None, "JS3.08", "JD2.19"]
        first, js, jd = layers
        assert first["new"] == "well" and "hydration free energies well" in first["text"]
        assert js["new"] == "with an RMSE of 1.1 kcal/mol (n = 42)" and js["state"] == "edited"
        assert jd["state"] == "stands" and jd["by"] == "claude" and "closely (Table 2)" in jd["text"]
        assert jd["line"] == 3


def test_layers_follow_the_text_not_yet_saved_and_name_an_unknown_change(paper, rounds):
    made = edit_for(rounds, paper, "JS3.08", AFTER)
    assert [layer["state"] for layer in changes.layers(rounds, "JS3.08", made[0]["id"])] == [None, "stands"]
    unsaved = {"sections/_results.qmd": page(INTRO, TABLE, OUTRO)}
    assert changes.layers(rounds, "JS3.08", buffers=unsaved)[-1]["state"] != "stands"
    assert changes.layers(rounds, "JD2.07") == []
    with pytest.raises(SystemExit):
        changes.layers(rounds, "JS3.08", "no-such-record")


def test_a_plain_history_undo_drops_what_the_last_turn_recorded_for_a_comment(paper, rounds, monkeypatch):
    """The assistants are told to run `scriptorium history undo` without --turn: the last turn's
    records go with its files, as they do when the app undoes it."""
    from scriptorium import cli, history
    monkeypatch.chdir(paper)
    before = history.checkpoint(paper, kind="turn-before", meta={"turn": "t9", "comment": "JS3.08"})["id"]
    results(paper, AFTER)
    after = history.checkpoint(paper, kind="turn-after", meta={"turn": "t9", "comment": "JS3.08"})["id"]
    assert changes.record_turn(paper, rounds, "JS3.08", before, after, by="claude", turn="t9")
    assert cli.main(["history", "undo", "--dry-run"]) == 0
    assert "JS3.08" in changes.states(rounds), "a dry run drops nothing"
    assert cli.main(["history", "undo"]) == 0
    assert results(paper) == BEFORE
    assert "JS3.08" not in changes.states(rounds)


def test_a_turn_that_rewrote_another_comments_change_is_found_after_it(paper, rounds):
    """An assistant in Accept edits or Auto edits without asking: the warning comes from the turn's checkpoints."""
    from scriptorium import history
    edit_for(rounds, paper, "JS3.08", AFTER)
    before = history.checkpoint(paper, kind="turn-before", meta={"turn": "t1", "comment": "JD2.19"})["id"]
    results(paper, page(INTRO, TABLE, OUTRO))
    (paper / "sections" / "_intro.qmd").write_text("A new introduction.\n", encoding="utf-8", newline="\n")
    after = history.checkpoint(paper, kind="turn-after", meta={"turn": "t1", "comment": "JD2.19"})["id"]
    found = changes.turn_touched(paper, rounds, before, after, but="JD2.19")
    assert [(t["id"], t["file"], t["new"]) for t in found] == [
        ("JS3.08", "sections/_results.qmd", "with an RMSE of 1.1 kcal/mol (n = 42)")]
    assert changes.turn_touched(paper, rounds, before, after, but="JS3.08") == [], "a comment's own change is not reported"
    quiet = history.checkpoint(paper, kind="turn-before", meta={"turn": "t2"})["id"]
    results(paper, page(INTRO, TABLE, OUTRO + " More."))
    done = history.checkpoint(paper, kind="turn-after", meta={"turn": "t2"})["id"]
    assert changes.turn_touched(paper, rounds, quiet, done) == [], "words no comment changed"


def test_visit_uses_current_editor_text_and_utf16_ranges(paper, rounds):
    made = only(edit_for(rounds, paper, "JS3.08", AFTER))
    c = Client(paper)
    try:
        params = dict(comment="JS3.08", file=made["file"], record=made["id"])
        # A duplicate without the surrounding sentence and a non-BMP symbol before the real edit.
        text = "🧪 " + made["new"] + "\n\n" + AFTER.replace("RMSE of", "RMSE\nof")
        pos = c.result("changes.locate", **params, text=text)
        assert (pos["line"], pos["end_line"], pos["state"]) == (5, 6, "stands")
        raw = text.encode("utf-16-le")
        assert raw[pos["from"] * 2:pos["to"] * 2].decode("utf-16-le") == made["new"].replace("RMSE of", "RMSE\nof")
        shown = c.result("changes.states", buffers={made["file"]: text})["JS3.08"]["records"][0]
        assert all(shown[k] == v for k, v in pos.items())
        gone = c.result("changes.locate", **params, text="")
        assert gone["state"] == "gone" and gone["from"] is None
        assert "no longer linked" in c.call("changes.locate", **{**params, "file": "other.qmd"}, text=text)["error"]["message"]
        assert results(paper) == AFTER
    finally:
        c.close()


def test_identical_substitutions_are_independently_selectable(paper, rounds):
    before = page("We used a uniform prior in the first analysis.", INTRO, OUTRO, "The second dataset used a uniform prior for comparison.")
    results(paper, before)
    changes.set_baseline(paper)
    results(paper, before.replace("uniform", "weak"))
    options = changes.candidates(paper, rounds, "JS3.08")
    assert len(options) == len({option["key"] for option in options}) == 2
    assert changes.attribute(paper, rounds, "JS3.08", [options[0]["key"]])["left"] == 1
    changes.attribute(paper, rounds, "JS3.08", [options[1]["key"]])
    edits = changes.states(rounds)["JS3.08"]["records"]
    assert [r["line"] for r in edits] == [1, 7]
