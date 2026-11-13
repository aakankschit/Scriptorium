"""The Zotero client (src/scriptorium/zotero.py) against the stand-in in fakezotero.py:
what it asks, what it makes of the answers, and that it only ever reads. Every item,
key and name here is made up."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from fakezotero import FakeZotero
from scriptorium import formats, zotero
from scriptorium.zotero import Zotero, ZoteroError

TESTS = Path(__file__).resolve().parent


def article(library: str, item: str, key: str | None, title: str, last: str = "Smith", **more) -> dict:
    it = {"library": library, "key": item, "itemType": "journalArticle", "title": title,
          "creators": [{"creatorType": "author", "firstName": "Jane", "lastName": last}], "date": "2021-09",
          "publicationTitle": "Journal of Examples", "volume": "35", "collections": []}
    if key:
        it["citationKey"] = key
    it.update(more)
    return it


def state(**over) -> dict:
    s = {
        "mode": "ok", "version": "10.0.9", "better_bibtex": "9.0.77",
        "groups": [{"id": 222222, "name": "Second Group"}, {"id": 111111, "name": "Lab Group"}],
        "items": [
            article("user", "AAAA1111", "smith2021", "Stacking Gaussian processes", DOI="10.1000/example"),
            article("user", "AAAA2222", "jones2020", "A made-up survey", last="Jones", DOI="10.1000/other"),
            article("user", "AAAA3333", "smith:2021:J.Chem.", "Punctuated keys in practice", last="Marlowe"),
            {"library": "user", "key": "AAAA4444", "itemType": "attachment", "title": "Stacking Gaussian processes.pdf"},
            {"library": "user", "key": "AAAA5555", "itemType": "note", "title": "smith2021 notes"},
            article("group:111111", "BBBB1111", "smith2021", "Stacking Gaussian processes", DOI="10.1000/example"),
            article("group:111111", "BBBB2222", "lab2022", "Stacking in the lab", last="Lee", date="2022-01"),
            article("group:222222", "CCCC1111", "far2019", "Stacking far away", last="Far", date="2019"),
        ],
        "collections": [],
    }
    s.update(over)
    return s


@pytest.fixture
def fake():
    with FakeZotero(state()) as z:
        yield z


def only_reads(z: FakeZotero) -> None:
    """Every request was a read: GET of ping or under /api/, or Better BibTeX's two methods."""
    assert z.requests
    for r in z.requests:
        assert r["headers"].get("User-Agent", "").startswith("scriptorium/")
        assert "Origin" not in r["headers"]
        if r["method"] == "GET":
            assert r["path"] == "/connector/ping" or r["path"].startswith("/api/"), r
        else:
            assert r["method"] == "POST" and r["path"] == "/better-bibtex/json-rpc", r
            assert json.loads(r["body"])["method"] in ("api.ready", "item.export")
            assert "cayw" not in r["path"]


# ---------------------------------------------------------------------------
# Where Zotero is, and what goes wrong (Z1, Z2)
# ---------------------------------------------------------------------------

def test_the_address_comes_from_the_environment_and_tests_never_reach_the_real_zotero(monkeypatch):
    assert zotero.DEFAULT == "http://127.0.0.1:23119"
    assert zotero.base() == "http://127.0.0.1:9", "conftest points every test at nothing"
    monkeypatch.setenv("SCRIPTORIUM_ZOTERO", "http://127.0.0.1:4567/")
    assert zotero.base() == "http://127.0.0.1:4567" and Zotero().base == "http://127.0.0.1:4567"
    monkeypatch.delenv("SCRIPTORIUM_ZOTERO")
    assert zotero.base() == zotero.DEFAULT   # (nothing is sent)


def test_zotero_closed_is_said_plainly():
    z = Zotero("http://127.0.0.1:9", timeout=2)
    with pytest.raises(ZoteroError) as e:
        z.libraries()
    assert e.value.kind == "closed" and str(e.value.code) == "error: Zotero is not open. Open Zotero and try again."
    st = z.status()
    assert st == {"state": "closed", "message": "error: Zotero is not open. Open Zotero and try again.",
                  "version": None, "better_bibtex": None, "libraries": []}
    with pytest.raises(ZoteroError) as e:
        z.better_bibtex()
    assert e.value.kind == "closed"


def test_the_setting_off_answers_403_and_says_which_switch(fake):
    fake.state["mode"] = "off"
    z = Zotero(fake.url)
    with pytest.raises(ZoteroError) as e:
        z.search("stacking")
    assert e.value.kind == "off"
    assert "Allow other applications on this computer to communicate with Zotero" in str(e.value.code)
    assert "Settings" in str(e.value.code) and "Advanced" in str(e.value.code)
    st = z.status()
    assert st["state"] == "off" and st["version"] == "10.0.9" and "Allow other applications" in st["message"]


def test_a_zotero_before_9_is_too_old(fake):
    fake.state["version"] = "8.0.4"
    st = Zotero(fake.url).status()
    assert st["state"] == "old" and "Zotero 9 or later" in st["message"] and "8.0.4" in st["message"]
    with pytest.raises(ZoteroError) as e:
        Zotero(fake.url).libraries()
    assert e.value.kind == "old"


def test_anything_else_unexpected_is_an_error_with_its_status_and_path(fake):
    with pytest.raises(ZoteroError) as e:
        Zotero(fake.url).collections("group:999999")   # no such group: 404
    assert e.value.kind == "error" and "404" in str(e.value.code) and "/api/groups/999999/collections" in str(e.value.code)


def test_status_has_version_better_bibtex_and_libraries_in_order(fake):
    st = Zotero(fake.url).status()
    assert st == {"state": "ok", "message": None, "version": "10.0.9", "better_bibtex": "9.0.77",
                  "libraries": [{"id": "user", "name": "My Library"}, {"id": "group:111111", "name": "Lab Group"},
                                {"id": "group:222222", "name": "Second Group"}]}
    only_reads(fake)


def test_status_never_raises_even_on_nonsense(fake, monkeypatch):
    z = Zotero(fake.url)
    monkeypatch.setattr(z, "libraries", lambda: 1 / 0)
    st = z.status()
    assert st["state"] == "error" and "ZeroDivisionError" in st["message"]


# ---------------------------------------------------------------------------
# Searching (Z3)
# ---------------------------------------------------------------------------

def test_search_takes_libraries_in_turn_one_row_per_work_and_no_attachments(fake):
    rows = Zotero(fake.url).search("stacking")
    # a row from each library in turn (user, then the groups by id); the group's copy of
    # smith2021 (same key and DOI) is the same work, so that group's next row comes next time round
    assert [(r["library"], r["item"]) for r in rows] == [
        ("user", "AAAA1111"), ("group:222222", "CCCC1111"), ("group:111111", "BBBB2222")]
    first = rows[0]
    assert first == {"library": "user", "item": "AAAA1111", "key": "smith2021", "type": "journalArticle",
                     "title": "Stacking Gaussian processes", "creators": "Smith", "year": "2021",
                     "container": "Journal of Examples", "doi": "10.1000/example"}
    only_reads(fake)


def test_search_puts_the_first_library_first_and_can_keep_to_one(fake):
    z = Zotero(fake.url)
    assert [r["library"] for r in z.search("stacking", first="group:222222")] == ["group:222222", "user", "group:111111"]
    assert [r["library"] for r in z.search("stacking", first="group:404")] == ["user", "group:222222", "group:111111"]
    assert [r["item"] for r in z.search("stacking", library="group:111111")] == ["BBBB1111", "BBBB2222"]


def test_a_row_whose_key_is_the_query_comes_first(fake):
    fake.state["items"].insert(0, article("user", "AAAA0000", "jones2020b", "Before jones2020", last="Jones"))
    rows = Zotero(fake.url).search("jones2020")
    assert [r["key"] for r in rows][:2] == ["jones2020", "jones2020b"]


def test_search_matches_creators_too_and_needs_every_word(fake):
    z = Zotero(fake.url)
    assert [r["key"] for r in z.search("marlow")] == ["smith:2021:J.Chem."]   # on a creator, not the key
    assert [r["key"] for r in z.search("smith 2021", library="user")] == ["smith2021", "smith:2021:J.Chem."]
    assert z.search("stacking 1999") == []


def test_an_empty_query_asks_nothing_and_the_limit_holds(fake):
    z = Zotero(fake.url)
    assert z.search("") == [] and z.search("   ") == []
    assert fake.requests == []
    assert len(z.search("stacking", limit=2)) == 2
    asked = [r["path"] for r in fake.requests if "/items/top" in r["path"]]
    assert all("limit=2" in p for p in asked)


def test_two_works_with_one_key_in_two_libraries_both_show(fake):
    fake.state["items"].append(article("group:222222", "CCCC2222", "smith2021", "Something else entirely",
                                       DOI="10.1000/different"))
    rows = Zotero(fake.url).search("smith2021")
    assert {(r["library"], r["item"]) for r in rows} == {("user", "AAAA1111"), ("group:222222", "CCCC2222")}


# ---------------------------------------------------------------------------
# Collections (Z4)
# ---------------------------------------------------------------------------

def test_collections_are_paged_and_their_parents_named(fake):
    cols = [{"library": "user", "key": f"C{n:07d}", "name": f"Collection {n}", "parent": None} for n in range(130)]
    cols[5]["parent"] = "C0000001"
    fake.state["collections"] = cols
    fake.state["items"][0]["collections"] = ["C0000001"]
    got = Zotero(fake.url).collections("user")
    assert len(got) == 130
    assert got[1] == {"key": "C0000001", "name": "Collection 1", "parent": None, "items": 1}
    assert got[5]["parent"] == "C0000001"
    assert [r["path"] for r in fake.requests if "/collections" in r["path"]] == [
        "/api/users/0/collections?limit=100&start=0", "/api/users/0/collections?limit=100&start=100"]


def test_collection_items_include_subcollections_each_item_once_and_are_paged(fake):
    fake.state["collections"] = [
        {"library": "user", "key": "PAPERAAA", "name": "Paper A", "parent": None},
        {"library": "user", "key": "SUBAAAAA", "name": "Methods", "parent": "PAPERAAA"},
        {"library": "user", "key": "DEEPAAAA", "name": "Deeper", "parent": "SUBAAAAA"},
        {"library": "user", "key": "OTHERAAA", "name": "Other", "parent": None},
    ]
    many = [article("user", f"M{n:07d}", f"many{n}", f"Many {n}", collections=["PAPERAAA"]) for n in range(120)]
    fake.state["items"] += many
    fake.state["items"][0]["collections"] = ["SUBAAAAA", "PAPERAAA"]
    fake.state["items"][1]["collections"] = ["DEEPAAAA"]
    fake.state["items"][2]["collections"] = ["OTHERAAA"]
    fake.state["items"][3]["collections"] = ["PAPERAAA"]   # an attachment
    got = Zotero(fake.url).collection_items("user", "PAPERAAA")
    keys = [it["item"] for it in got]
    assert len(keys) == len(set(keys)) == 122
    assert {"AAAA1111", "AAAA2222"} <= set(keys) and "AAAA3333" not in keys and "AAAA4444" not in keys
    assert any("start=100" in r["path"] for r in fake.requests if "/collections/PAPERAAA/items/top" in r["path"])


# ---------------------------------------------------------------------------
# Finding by citation key (Z5)
# ---------------------------------------------------------------------------

def test_find_takes_only_exact_keys_never_a_substring_hit(fake):
    fake.state["items"].insert(0, article("user", "AAAA0000", "smith2021a", "Also smith2021 in the title"))
    z = Zotero(fake.url)
    found = z.find(["smith2021", "smith202", "nobody1999"], ["user", "group:111111"])
    assert [(m["library"], m["item"]) for m in found["smith2021"]] == [("user", "AAAA1111"), ("group:111111", "BBBB1111")]
    assert found["smith202"] == [] and found["nobody1999"] == []
    assert [(m["library"]) for m in z.find(["smith2021"], ["group:111111", "user"])["smith2021"]] == \
        ["group:111111", "user"]


def test_find_url_encodes_keys_with_punctuation(fake):
    found = Zotero(fake.url).find(["smith:2021:J.Chem."], ["user"])
    assert [m["item"] for m in found["smith:2021:J.Chem."]] == ["AAAA3333"]
    assert any("q=smith%3A2021%3AJ.Chem." in r["path"] for r in fake.requests)


def test_find_pages_until_the_key_is_found(fake):
    decoys = [article("user", f"D{n:07d}", f"target{n}x", f"Decoy {n}") for n in range(150)]
    fake.state["items"] = decoys + [article("user", "TTTT1111", "target", "The one"),
                                    article("user", "TTTT2222", "target9", "After")]
    found = Zotero(fake.url).find(["target"], ["user"])
    assert [m["item"] for m in found["target"]] == ["TTTT1111"]
    pages = [r["path"] for r in fake.requests if "/items/top" in r["path"]]
    assert len(pages) == 2 and "start=100" in pages[1]
    fake.requests.clear()
    assert Zotero(fake.url).find(["target"], ["group:111111"]) == {"target": []}


# ---------------------------------------------------------------------------
# Better BibTeX (Z6) and exporting (Z7)
# ---------------------------------------------------------------------------

def test_better_bibtex_answers_with_its_version_or_none(fake):
    assert Zotero(fake.url).better_bibtex() == "9.0.77"
    fake.state["better_bibtex"] = None
    assert Zotero(fake.url).better_bibtex() is None
    fake.state["mode"] = "off"   # /api/ is off; Better BibTeX's own endpoint is not under it
    assert Zotero(fake.url).better_bibtex() is None


def items_of(z: Zotero, *pairs) -> list[dict]:
    return [z.item(lib, item) for lib, item in pairs]


def test_export_with_zotero_is_one_request_per_item_in_zoteros_layout(fake):
    z = Zotero(fake.url)
    its = items_of(z, ("user", "AAAA1111"), ("group:111111", "BBBB2222"))
    fake.requests.clear()
    texts, failed = z.export(its, "zotero")
    assert failed == []
    one = texts[("user", "AAAA1111")]
    assert one.startswith("@article{smith2021,\n\ttitle = {Stacking {Gaussian} processes},") and one.endswith("}")
    assert texts[("group:111111", "BBBB2222")].startswith("@article{lab2022,")
    assert [r["path"] for r in fake.requests] == ["/api/users/0/items/AAAA1111?format=bibtex",
                                                  "/api/groups/111111/items/BBBB2222?format=bibtex"]
    only_reads(fake)


def test_export_with_better_bibtex_is_one_call_per_library_in_its_layout(fake):
    z = Zotero(fake.url)
    its = items_of(z, ("user", "AAAA1111"), ("user", "AAAA2222"), ("group:111111", "BBBB2222"))
    fake.requests.clear()
    texts, failed = z.export(its, "better-bibtex")
    assert failed == []
    assert texts[("user", "AAAA1111")].startswith("@article{smith2021,\n  title = {Stacking {{Gaussian}} Processes},")
    assert "  year = 2021," in texts[("user", "AAAA1111")]
    assert texts[("user", "AAAA2222")].startswith("@article{jones2020,")
    calls = [json.loads(r["body"]) for r in fake.requests]
    assert [c["params"] for c in calls] == [[["smith2021", "jones2020"], "Better BibTeX"],
                                            [["lab2022"], "Better BibTeX", 111111]]
    only_reads(fake)


def test_one_unknown_key_fails_the_call_and_each_item_is_then_asked_alone(fake):
    z = Zotero(fake.url)
    its = items_of(z, ("user", "AAAA1111"), ("user", "AAAA2222"))
    its.append({**its[0], "item": "AAAA9999", "key": "ghost2000"})   # Zotero has it; Better BibTeX does not
    texts, failed = z.export(its, "better-bibtex")
    assert set(texts) == {("user", "AAAA1111"), ("user", "AAAA2222")}
    assert failed == [{"library": "user", "item": "AAAA9999", "why": "Better BibTeX: not found: ghost2000"}]
    assert len(fake.requests) == 2 + 1 + 3   # (the two item lookups) one call for all, then one each


def test_an_item_without_a_citation_key_cannot_go_through_better_bibtex(fake):
    fake.state["items"].append(article("user", "NOKEY111", None, "A keyless item"))
    z = Zotero(fake.url)
    it = z.item("user", "NOKEY111")
    assert it["key"] is None
    texts, failed = z.export([it], "better-bibtex")
    assert texts == {} and failed == [{"library": "user", "item": "NOKEY111", "why": "it has no citation key in Zotero"}]
    texts, failed = z.export([it], "zotero")   # Zotero's own BibTeX makes a key up
    assert failed == [] and texts[("user", "NOKEY111")].startswith("@article{smith_keyless_2021,")


def test_an_answer_that_is_not_one_closed_entry_fails_that_item(fake):
    fake.state["items"][0]["zotero_bibtex"] = "\n@article{smith2021,\n\ttitle = {Unclosed\n"
    fake.state["items"][1]["zotero_bibtex"] = "@article{jones2020, title={One}}\n@article{x, title={Two}}\n"
    fake.state["items"][2]["bbt_bibtex"] = "@article{smith:2021:J.Chem., title = {cut off\n"
    z = Zotero(fake.url)
    its = items_of(z, ("user", "AAAA1111"), ("user", "AAAA2222"), ("user", "AAAA3333"))
    texts, failed = z.export(its, "zotero")
    assert set(texts) == {("user", "AAAA3333")} and [f["item"] for f in failed] == ["AAAA1111", "AAAA2222"]
    texts, failed = z.export(its, "better-bibtex")
    assert set(texts) == {("user", "AAAA1111"), ("user", "AAAA2222")} and [f["item"] for f in failed] == ["AAAA3333"]


def test_an_exporter_by_another_name_is_refused(fake):
    with pytest.raises(SystemExit) as e:
        Zotero(fake.url).export([], "citavi")
    assert "better-bibtex or zotero" in str(e.value.code)


def test_the_client_refuses_to_send_anything_but_reads(fake):
    z = Zotero(fake.url)
    for method, path, body in (("POST", "/api/users/0/items", {}), ("DELETE", "/api/users/0/items/AAAA1111", None),
                               ("GET", "/better-bibtex/cayw", None),
                               ("POST", "/better-bibtex/json-rpc", {"method": "autoexport.add"})):
        with pytest.raises(AssertionError):
            z._send(method, path, body=body)
    assert fake.requests == []


def test_everything_the_client_does_is_a_read(fake):
    fake.state["collections"] = [{"library": "user", "key": "PAPERAAA", "name": "Paper A", "parent": None}]
    fake.state["items"][0]["collections"] = ["PAPERAAA"]
    z = Zotero(fake.url)
    z.status()
    its = z.search("stacking")
    z.collections("user")
    z.collection_items("user", "PAPERAAA")
    z.find(["smith2021"], z.order())
    z.export(its, "zotero")
    z.export(its, "better-bibtex")
    only_reads(fake)
    assert {r["method"] for r in fake.requests} == {"GET", "POST"}


# ---------------------------------------------------------------------------
# The stand-in as a program, as the desktop app's tests start it
# ---------------------------------------------------------------------------

def test_the_stand_in_runs_as_a_program_reading_its_state_file(tmp_path):
    file = tmp_path / "zotero.json"
    file.write_text(json.dumps(state()))
    proc = subprocess.Popen([sys.executable, str(TESTS / "fakezotero.py"), "--state", str(file)],
                            stdout=subprocess.PIPE, text=True, env={**os.environ})
    try:
        url = json.loads(proc.stdout.readline())["url"]
        z = Zotero(url)
        assert [lib["id"] for lib in z.libraries()] == ["user", "group:111111", "group:222222"]
        file.write_text(json.dumps(state(better_bibtex=None, groups=[])))   # read again on every request
        assert z.better_bibtex() is None and [lib["id"] for lib in z.libraries()] == ["user"]
        log = [json.loads(line) for line in Path(f"{file}.log").read_text().splitlines()]
        assert [r["method"] for r in log] == ["GET", "POST", "GET"]
        assert log[1]["path"] == "/better-bibtex/json-rpc" and json.loads(log[1]["body"])["method"] == "api.ready"
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def test_entries_from_both_exporters_read_as_one_entry_each(fake):
    z = Zotero(fake.url)
    its = items_of(z, ("user", "AAAA1111"))
    for exporter in ("zotero", "better-bibtex"):
        text = z.export(its, exporter)[0][("user", "AAAA1111")]
        pieces = formats.bib_pieces(text)
        assert len(pieces) == 1 and pieces[0]["closed"] and pieces[0]["key"] == "smith2021"


def test_an_item_is_read_as_json_or_else_its_key_from_its_bibtex(fake, monkeypatch):
    z = Zotero(fake.url)
    assert z.item("user", "AAAA1111")["key"] == "smith2021"
    assert z.item("user", "ZZZZ9999") is None and z.item("user", "AAAA4444") is None   # none; an attachment
    real = z._send

    def no_json(method, path, query=None, body=None):   # a Zotero that gives no item as JSON
        if method == "GET" and "/items/" in path and not query:
            return 400, {}, b"Invalid format"
        return real(method, path, query, body)

    monkeypatch.setattr(z, "_send", no_json)
    it = z.item("user", "AAAA1111")
    assert (it["library"], it["item"], it["key"], it["doi"], it["year"]) == \
        ("user", "AAAA1111", "smith2021", "10.1000/example", "2021")
    assert z.export([it], "better-bibtex")[1] == []


def test_paths_that_could_leave_the_api_are_not_sent(fake):
    z = Zotero(fake.url)
    for path in ("/api/users/0/items/../../../better-bibtex/cayw", "/api/users/0/items/X?format=json"):
        with pytest.raises(AssertionError):
            z._send("GET", path)
    assert fake.requests == []


# ---------------------------------------------------------------------------
# What a row shows (seen in a real library, which the stand-in's plain items do not have)
# ---------------------------------------------------------------------------

def test_a_row_shows_neither_zoteros_invisible_marks_nor_a_titles_markup():
    row = {"key": "AAAA9999", "meta": {"creatorSummary": "⁨Smith⁩ and ⁨Jones⁩", "parsedDate": "2024"},
           "data": {"itemType": "journalArticle", "citationKey": "smith2024",
                    "title": '<i>In silico</i> screening of H<sub>2</sub>O <span class="nocase">pKa</span> models',
                    "publicationTitle": "Journal of <i>Examples</i>"}}
    item = zotero.item_of("user", row)
    assert item["creators"] == "Smith and Jones"
    assert item["title"] == "In silico screening of H2O pKa models"
    assert item["container"] == "Journal of Examples"


def test_a_title_keeps_its_own_angle_brackets():
    row = {"key": "AAAA9998", "meta": {}, "data": {"itemType": "journalArticle", "title": "When a < b and b > c"}}
    assert zotero.item_of("user", row)["title"] == "When a < b and b > c"
