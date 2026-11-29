"""The paper's references and Zotero (src/scriptorium/refs.py, files and Zotero half):
on the small `paper` fixture, with the stand-in Zotero of fakezotero.py, then through a
real `scriptorium serve` and the `refs` command. The text-only functions of refs.py are
tested elsewhere. Every item, key and name here is made up."""

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
import threading
import tomllib
from pathlib import Path

import pytest

from fakezotero import FakeZotero
from scriptorium import config as kitconfig
from scriptorium import refs, server
from scriptorium.zotero import Zotero
from test_server import Client
from test_zotero import article, state

HAND = """% Written by hand. Keep this comment, and the blank lines.
@string{jex = {Journal of Examples}}

@article{smith2021,
  title = {Stacking Gaussian processes},
  author = {Smith, Jane},
  journal = jex,
  volume = {1},
  doi = {10.1000/EXAMPLE},
  year = {2021}
}

@misc{mine2000, title = {My own notes, which are not in Zotero}, year = {2000}}
"""


def cfg_of(paper: Path) -> dict:
    return kitconfig.load(paper, strict=False)


@pytest.fixture
def bibpaper(paper) -> Path:
    q = paper / "_quarto.yml"
    q.write_text(q.read_text() + "bibliography: references.bib\n")
    (paper / "references.bib").write_bytes(HAND.encode())
    return paper


@pytest.fixture
def fake(monkeypatch):
    with FakeZotero(state()) as z:
        monkeypatch.setenv("SCRIPTORIUM_ZOTERO", z.url)
        yield z


def bib(paper: Path) -> str:
    return (paper / "references.bib").read_bytes().decode()


def settings_of(paper: Path) -> dict:
    return tomllib.loads((paper / "scriptorium.toml").read_text()).get("zotero") or {}


# ---------------------------------------------------------------------------
# P1, P2: the .bib files, read without Zotero
# ---------------------------------------------------------------------------

def test_the_bib_files_are_the_projects_then_each_documents_each_once(bibpaper):
    (bibpaper / "SI.qmd").write_text("---\ntitle: SI\nbibliography: [si.bib, references.bib]\n---\n\nText.\n")
    (bibpaper / "si.bib").write_text("@misc{si1, title = {Only in the SI}}\n")
    cfg = cfg_of(bibpaper)
    assert refs.bib_files(cfg) == [(bibpaper / "references.bib").resolve(), (bibpaper / "si.bib").resolve()]
    assert refs.target(cfg) == (bibpaper / "references.bib").resolve()


def test_a_paper_without_a_bibliography_has_no_target(paper):
    assert refs.bib_files(cfg_of(paper)) == [] and refs.target(cfg_of(paper)) is None
    info = refs.index(cfg_of(paper))
    assert info["files"] == [] and info["target"] is None and info["entries"] == []
    assert len(info["problems"]) == 1 and "bibliography: references.bib" in info["problems"][0]


def test_the_index_lists_entries_duplicates_and_unclosed_ones_and_asks_zotero_nothing(bibpaper, fake):
    (bibpaper / "SI.qmd").write_text("---\ntitle: SI\nbibliography: si.bib\n---\n\nText.\n")
    (bibpaper / "si.bib").write_text("@misc{Mine2000, title = {Again}}\n\n@article{open1, title = {never closed}\n")
    info = refs.index(cfg_of(bibpaper))
    assert info["files"] == ["references.bib", "si.bib"] and info["target"] == "references.bib"
    assert [(e["key"], e["file"], e["line"]) for e in info["entries"]] == [
        ("smith2021", "references.bib", 4), ("mine2000", "references.bib", 13), ("Mine2000", "si.bib", 1),
        ("open1", "si.bib", 3)]
    first = info["entries"][0]
    assert first["title"] == "Stacking Gaussian processes" and first["authors"] == "Smith" and first["year"] == "2021"
    assert info["duplicates"] == ["mine2000"]
    assert len(info["problems"]) == 1 and "si.bib" in info["problems"][0] and "open1" in info["problems"][0]
    assert fake.requests == []


# ---------------------------------------------------------------------------
# P3: writing a file
# ---------------------------------------------------------------------------

def test_write_replaces_whole_keeps_the_permission_bits_and_skips_an_equal_text(tmp_path):
    f = tmp_path / "references.bib"
    f.write_bytes(b"@misc{a, title = {A}}\r\n")
    if os.name != "nt":
        f.chmod(0o640)
    assert refs.write(f, "@misc{a, title = {A}}\r\n") is False
    before = f.stat()
    assert refs.write(f, "@misc{a, title = {A}}\r\n") is False and f.stat().st_mtime_ns == before.st_mtime_ns
    assert refs.write(f, "@misc{a, title = {Ä}}\r\n") is True
    assert f.read_bytes() == "@misc{a, title = {Ä}}\r\n".encode()
    if os.name != "nt":
        assert stat.S_IMODE(f.stat().st_mode) == 0o640
    assert f.stat().st_ino != before.st_ino, "put in place by os.replace, not written into"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["references.bib"]
    new = tmp_path / "new.bib"
    assert refs.write(new, "x\n") is True and new.read_text() == "x\n"


def test_a_failed_write_leaves_the_file_and_no_temporary(tmp_path, monkeypatch):
    f = tmp_path / "references.bib"
    f.write_text("old\n")
    monkeypatch.setattr(os, "replace", lambda a, b: (_ for _ in ()).throw(OSError("disk full")))
    with pytest.raises(OSError):
        refs.write(f, "new\n")
    assert f.read_text() == "old\n" and sorted(p.name for p in tmp_path.iterdir()) == ["references.bib"]


# ---------------------------------------------------------------------------
# P4, P5: adding
# ---------------------------------------------------------------------------

def test_add_by_key_by_library_item_and_by_object_appends_and_keeps_every_byte(bibpaper, fake):
    res = refs.add(cfg_of(bibpaper), ["jones2020", "group:111111/BBBB2222", {"library": "user", "item": "AAAA3333"}])
    assert res["added"] == ["jones2020", "lab2022", "smith:2021:J.Chem."]
    assert res["keys"] == ["jones2020", "lab2022", "smith:2021:J.Chem."]
    assert res["present"] == [] and res["conflicts"] == [] and res["failed"] == []
    assert res["file"] == "references.bib" and res["exporter"] == "better-bibtex" and res["note"] is None
    text = bib(bibpaper)
    assert text.startswith(HAND.rstrip() + "\n\n@article{jones2020,\n  title = {A {{Made-up}} Survey},") or \
        text.startswith(HAND.rstrip() + "\n\n@article{jones2020,\n  title = {A Made-up Survey},")
    assert text.endswith("}\n") and not text.endswith("\n\n") and text.count("\n}\n\n@article{") == 2
    assert settings_of(bibpaper) == {"exporter": "better-bibtex"}, "the exporter is written the first time"
    assert (bibpaper / "scriptorium.toml").read_text().startswith('root = "manuscript.qmd"\nreviews_dir = "reviews"\n')


def test_the_key_asked_for_is_matched_exactly_never_by_a_substring_hit(bibpaper, fake):
    fake.state["items"].insert(0, article("user", "AAAA0000", "jones2020a", "Mentions jones2020 in its title"))
    res = refs.add(cfg_of(bibpaper), ["jones202", "jones2020"])
    assert res["keys"] == [None, "jones2020"] and res["added"] == ["jones2020"]
    assert res["failed"] == [{"wanted": "jones202", "why": "Zotero has no item with the citation key jones202"}]
    assert "jones2020a" not in bib(bibpaper)


def test_a_key_the_file_has_for_the_same_work_is_present_as_the_file_spells_it(bibpaper, fake):
    (bibpaper / "references.bib").write_text(HAND.replace("{smith2021,", "{Smith2021,"))
    fake.state["items"][0]["citationKey"] = "smith2021"
    before = bib(bibpaper)
    res = refs.add(cfg_of(bibpaper), ["smith2021"])
    assert res["present"] == ["Smith2021"] and res["keys"] == ["Smith2021"] and res["added"] == []
    assert bib(bibpaper) == before


def test_a_key_the_file_has_for_another_work_is_a_conflict_and_the_file_keeps_its_entry(bibpaper, fake):
    fake.state["items"][0].update(DOI="10.1000/a-different-work", title="Something else entirely")
    before = bib(bibpaper)
    res = refs.add(cfg_of(bibpaper), ["smith2021", "jones2020"])
    assert res["keys"] == [None, "jones2020"] and res["added"] == ["jones2020"]
    assert res["conflicts"] == [{"key": "smith2021",
                                 "why": "the paper's .bib already has a different work under the key smith2021"}]
    assert bib(bibpaper).startswith(before.rstrip() + "\n\n@article{jones2020,")
    assert "a-different-work" not in bib(bibpaper)


def test_the_key_given_back_is_the_exported_entrys(bibpaper, fake):
    fake.state["items"].append(article("user", "NOKEY111", None, "A keyless item"))
    toml = bibpaper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[zotero]\nexporter = "zotero"\n')
    res = refs.add(cfg_of(bibpaper), ["user/NOKEY111"])
    assert res["keys"] == ["smith_keyless_2021"] and res["added"] == ["smith_keyless_2021"]
    assert "\n@article{smith_keyless_2021,\n\ttitle = {A keyless item}," in bib(bibpaper)
    # under Better BibTeX an item without a citation key cannot be exported
    toml.write_text(toml.read_text().replace('"zotero"', '"better-bibtex"'))
    res = refs.add(cfg_of(bibpaper), [{"library": "user", "item": "NOKEY111"}])
    assert res["keys"] == [None] and res["failed"] == [{"wanted": {"library": "user", "item": "NOKEY111"},
                                                         "why": "it has no citation key in Zotero"}]


def test_without_better_bibtex_the_exporter_is_zotero_and_a_paper_without_settings_gets_them(bibpaper, fake):
    (bibpaper / "scriptorium.toml").unlink()
    fake.state["better_bibtex"] = None
    res = refs.add(cfg_of(bibpaper), ["jones2020"])
    assert res["exporter"] == "zotero" and res["note"] is None
    assert "@article{jones2020,\n\ttitle = {A made-up survey}," in bib(bibpaper)
    assert settings_of(bibpaper) == {"exporter": "zotero"}


def test_a_paper_on_better_bibtex_without_it_running_takes_zotero_this_once_and_says_so(bibpaper, fake):
    toml = bibpaper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[zotero]\nexporter = "better-bibtex"\n')
    settings = toml.read_text()
    fake.state["better_bibtex"] = None
    res = refs.add(cfg_of(bibpaper), ["jones2020"])
    assert res["exporter"] == "zotero" and "Better BibTeX" in res["note"] and res["added"] == ["jones2020"]
    assert toml.read_text() == settings


def test_add_needs_a_bibliography_and_a_closed_file(paper, bibpaper, fake):
    (bibpaper / "_quarto.yml").write_text("project:\n  output-dir: _output\n")
    with pytest.raises(SystemExit) as e:
        refs.add(cfg_of(bibpaper), ["jones2020"])
    assert "bibliography: references.bib" in str(e.value.code)
    (bibpaper / "_quarto.yml").write_text("bibliography: references.bib\n")
    broken = HAND + "\n@article{open1, title = {never closed}\n"
    (bibpaper / "references.bib").write_bytes(broken.encode())
    with pytest.raises(SystemExit) as e:
        refs.add(cfg_of(bibpaper), ["jones2020"])
    assert "open1" in str(e.value.code) and bib(bibpaper) == broken
    assert fake.requests == [], "nothing could be added: Zotero was not asked"


def test_zotero_is_asked_without_the_lock_and_the_file_written_with_it(bibpaper, fake):
    seen: list[tuple[str, int]] = []

    class Watch:
        def __init__(self):
            self.lock = threading.Lock()

        def __enter__(self):
            self.lock.acquire()
            seen.append(("in", len(fake.requests)))

        def __exit__(self, *exc):
            seen.append(("out", len(fake.requests)))
            self.lock.release()

    refs.add(cfg_of(bibpaper), ["jones2020"], lock=Watch())
    assert seen[0][0] == "in" and seen[0][1] == seen[1][1] == len(fake.requests) > 0
    assert "jones2020" in bib(bibpaper)


def test_the_linked_library_is_looked_in_first(bibpaper, fake):
    fake.state["items"].append(article("group:111111", "BBBB3333", "jones2020", "A made-up survey", last="Jones",
                                       DOI="10.1000/other", volume="99"))
    toml = bibpaper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[zotero]\nlibrary = "group:111111"\n')
    refs.add(cfg_of(bibpaper), ["jones2020"])
    assert "volume = {99}" in bib(bibpaper)


# ---------------------------------------------------------------------------
# P7: refreshing
# ---------------------------------------------------------------------------

def test_refresh_updates_from_zotero_keeps_what_zotero_lacks_and_deletes_nothing(bibpaper, fake):
    z = Zotero(fake.url)
    current, _ = z.export([z.item("user", "AAAA2222")], "better-bibtex")
    (bibpaper / "references.bib").write_bytes((HAND + "\n" + current[("user", "AAAA2222")] + "\n").encode())
    before = bib(bibpaper)
    res = refs.refresh(cfg_of(bibpaper))
    assert res["updated"] == ["smith2021"] and res["unchanged"] == 1 and res["unknown"] == ["mine2000"]
    assert res["added"] == [] and res["conflicts"] == [] and res["failed"] == [] and res["skipped"] is None
    assert res["exporter"] == "better-bibtex" and res["file"] == "references.bib"
    after = bib(bibpaper)
    head = before[:before.index("@article{smith2021")]
    assert after.startswith(head + "@article{smith2021,\n  title = {Stacking {{Gaussian}} Processes},")
    assert after.endswith(before[before.index("\n\n@misc{mine2000"):])
    assert "volume = {35}" in after and "volume = {1}" not in after


def test_refresh_takes_the_first_match_that_is_the_same_work_and_reports_one_that_is_none(bibpaper, fake):
    fake.state["items"][0].update(DOI="10.1000/someone-elses", title="Not the paper's work")   # user's smith2021
    fake.state["items"][1].update(citationKey="mine2000", title="A different mine", DOI="10.1000/x")
    res = refs.refresh(cfg_of(bibpaper))
    assert res["updated"] == ["smith2021"], "the group's smith2021 is the paper's work"
    assert "volume = {35}" in bib(bibpaper) and "someone-elses" not in bib(bibpaper)
    assert res["conflicts"] == [{"key": "mine2000",
                                 "why": "Zotero's item under the key mine2000 is a different work from the paper's "
                                        "entry"}]
    assert "{mine2000, title = {My own notes, which are not in Zotero}" in bib(bibpaper)


def test_refresh_adds_the_linked_collections_items(bibpaper, fake):
    fake.state["collections"] = [{"library": "group:111111", "key": "PAPERAAA", "name": "Paper A", "parent": None},
                                 {"library": "group:111111", "key": "SUBAAAAA", "name": "Sub", "parent": "PAPERAAA"}]
    fake.state["items"][5]["collections"] = ["PAPERAAA"]   # the group's smith2021: already in the paper
    fake.state["items"][6]["collections"] = ["SUBAAAAA"]   # lab2022
    toml = bibpaper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[zotero]\nlibrary = "group:111111"\ncollection = "PAPERAAA"\n')
    res = refs.refresh(cfg_of(bibpaper))
    assert res["added"] == ["lab2022"] and res["updated"] == ["smith2021"]
    assert bib(bibpaper).endswith("Zotero}, year = {2000}}\n\n@article{lab2022,\n  title = {Stacking In The Lab},\n  author = {Lee, Jane},"
                                  "\n  year = 2022,\n  journal = {Journal of Examples},\n  volume = {35}\n}\n")


def test_refresh_without_better_bibtex_rewrites_nothing_but_still_adds_the_collection(bibpaper, fake):
    fake.state["better_bibtex"] = None
    fake.state["collections"] = [{"library": "user", "key": "PAPERAAA", "name": "Paper A", "parent": None}]
    fake.state["items"][1]["collections"] = ["PAPERAAA"]
    toml = bibpaper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[zotero]\nlibrary = "user"\ncollection = "PAPERAAA"\n'
                                       'exporter = "better-bibtex"\n')
    before = bib(bibpaper)
    res = refs.refresh(cfg_of(bibpaper))
    assert res["updated"] == [] and "Better BibTeX" in res["skipped"]
    assert res["added"] == ["jones2020"]
    assert bib(bibpaper) == before.rstrip() + "\n\n" + "@article{jones2020,\n\ttitle = {A made-up survey}," + \
        bib(bibpaper).split("@article{jones2020,\n\ttitle = {A made-up survey},", 1)[1]


def test_refresh_goes_on_without_a_linked_library_or_collection_this_computer_lacks(bibpaper, fake):
    toml = bibpaper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[zotero]\nlibrary = "group:999999"\ncollection = "GONEAAAA"\n')
    res = refs.refresh(cfg_of(bibpaper))
    assert "group:999999" in res["skipped"] and res["updated"] == ["smith2021"] and res["added"] == []
    toml.write_text(toml.read_text().replace("group:999999", "user"))
    res = refs.refresh(cfg_of(bibpaper))
    assert "GONEAAAA" in res["skipped"] and res["added"] == []
    assert not any("/groups/999999" in r["path"] for r in fake.requests)


# ---------------------------------------------------------------------------
# P8: linking
# ---------------------------------------------------------------------------

def test_link_checks_with_zotero_then_writes_the_settings(bibpaper, fake):
    fake.state["collections"] = [{"library": "group:111111", "key": "PAPERAAA", "name": "Paper A", "parent": None}]
    toml = bibpaper / "scriptorium.toml"
    before = toml.read_text()
    with pytest.raises(SystemExit) as e:
        refs.link(cfg_of(bibpaper), "group:999999", None)
    assert "group:999999" in str(e.value.code)
    with pytest.raises(SystemExit) as e:
        refs.link(cfg_of(bibpaper), "group:111111", "NOTTHERE")
    assert "NOTTHERE" in str(e.value.code) and toml.read_text() == before
    now = refs.link(cfg_of(bibpaper), "group:111111", "PAPERAAA")
    assert now == {"library": "group:111111", "collection": "PAPERAAA", "exporter": "better-bibtex"}
    assert refs.link_of(cfg_of(bibpaper)) == now
    assert toml.read_text().startswith(before)
    assert refs.link(cfg_of(bibpaper), "user", None) == {"library": "user", "collection": None,
                                                         "exporter": "better-bibtex"}
    requests = len(fake.requests)
    assert refs.link(cfg_of(bibpaper), None, None) == {"library": None, "collection": None, "exporter": "better-bibtex"}
    assert len(fake.requests) == requests, "unlinking asks Zotero nothing"
    assert tomllib.loads(toml.read_text())["zotero"] == {"exporter": "better-bibtex"}


def test_link_of_reads_the_settings(paper):
    assert refs.link_of(cfg_of(paper)) == {"library": None, "collection": None, "exporter": None}


# ---------------------------------------------------------------------------
# The server's methods, through a real `scriptorium serve`
# ---------------------------------------------------------------------------

@pytest.fixture
def served(bibpaper, fake):
    c = Client(bibpaper, env={**os.environ, "SCRIPTORIUM_ZOTERO": fake.url})
    yield c
    if c.proc.poll() is None:
        c.close()


def test_opening_the_paper_and_listing_its_references_ask_zotero_nothing(served, fake):
    served.result("paper.open")
    listed = served.result("refs.list")
    assert [e["key"] for e in listed["entries"]] == ["smith2021", "mine2000"]
    assert listed["target"] == "references.bib" and listed["files"] == ["references.bib"]
    assert listed["link"] == {"library": None, "collection": None, "exporter": None}
    assert listed["duplicates"] == [] and listed["problems"] == []
    assert fake.requests == []


def test_the_server_says_how_zotero_is_and_searches_it(served, fake):
    st = served.result("zotero.status")
    assert st["state"] == "ok" and st["version"] == "10.0.9" and st["better_bibtex"] == "9.0.77"
    assert [lib["id"] for lib in st["libraries"]] == ["user", "group:111111", "group:222222"]
    assert st["exporter"] == "better-bibtex" and st["link"]["library"] is None
    rows = served.result("zotero.search", q="stacking")
    assert [(r["key"], r["library_name"], r["in_paper"]) for r in rows] == [
        ("smith2021", "My Library", True), ("far2019", "Second Group", False), ("lab2022", "Lab Group", False)]
    assert served.result("zotero.search", q="stacking", library="group:111111", limit=1)[0]["item"] == "BBBB1111"
    assert served.result("zotero.collections", library="user") == []
    assert served.call("zotero.search")["error"]["message"] == "error: q is needed"


def test_the_server_adds_refreshes_and_links(served, bibpaper, fake):
    fake.state["collections"] = [{"library": "user", "key": "PAPERAAA", "name": "Paper A", "parent": None}]
    fake.state["items"][2]["collections"] = ["PAPERAAA"]
    added = served.result("refs.add", items=["jones2020", "nobody1999"])
    assert added["keys"] == ["jones2020", None] and added["failed"][0]["wanted"] == "nobody1999"
    assert served.result("zotero.link", library="user", collection="PAPERAAA") == {
        "library": "user", "collection": "PAPERAAA", "exporter": "better-bibtex"}
    refreshed = served.result("refs.refresh")
    assert refreshed["added"] == ["smith:2021:J.Chem."] and refreshed["updated"] == ["smith2021"]
    assert refreshed["unchanged"] == 1 and refreshed["unknown"] == ["mine2000"]
    assert served.result("refs.list")["link"] == {"library": "user", "collection": "PAPERAAA",
                                                  "exporter": "better-bibtex"}
    assert served.result("zotero.link", library=None, collection=None)["library"] is None


def test_the_server_says_zotero_is_closed_as_the_app_can_tell(bibpaper):
    c = Client(bibpaper)   # SCRIPTORIUM_ZOTERO: nothing there
    try:
        assert c.result("zotero.status")["state"] == "closed"
        err = c.call("refs.add", items=["jones2020"])["error"]
        assert err["code"] == server.COMMAND_ERROR and err["data"] == "closed"
        assert err["message"] == "error: Zotero is not open. Open Zotero and try again."
        assert c.result("refs.list")["entries"]
    finally:
        c.close()


# ---------------------------------------------------------------------------
# The command line
# ---------------------------------------------------------------------------

def run_refs(paper: Path, url: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, "-m", "scriptorium", "refs", *args], cwd=paper, capture_output=True,
                          text=True, env={**os.environ, "SCRIPTORIUM_ZOTERO": url}, timeout=60)


def test_the_refs_command(bibpaper, fake):
    r = run_refs(bibpaper, fake.url, "search", "stacking")
    assert r.returncode == 0, r.stderr
    lines = r.stdout.splitlines()
    assert lines[0] == "smith2021  Smith  2021  Stacking Gaussian processes  user/AAAA1111  (in this paper)"
    assert lines[1] == "far2019  Far  2019  Stacking far away  group:222222/CCCC1111"
    r = run_refs(bibpaper, fake.url, "add", "jones2020", "nobody1999")
    assert r.returncode == 1
    assert "jones2020  added to references.bib" in r.stdout and "nobody1999  failed:" in r.stdout
    r = run_refs(bibpaper, fake.url, "add", "jones2020")
    assert r.returncode == 0 and "jones2020  already in references.bib" in r.stdout
    r = run_refs(bibpaper, fake.url, "list")
    assert r.returncode == 0 and [ln.split("  ")[0] for ln in r.stdout.splitlines()] == ["smith2021", "mine2000",
                                                                                          "jones2020"]
    r = run_refs(bibpaper, fake.url, "link", "--library", "user")
    assert r.returncode == 0 and "library: user" in r.stdout
    r = run_refs(bibpaper, fake.url, "refresh")
    assert r.returncode == 0 and "smith2021  updated" in r.stdout and "mine2000  not in Zotero" in r.stdout
    r = run_refs(bibpaper, fake.url, "status")
    assert r.returncode == 0 and "Zotero: ok (version 10.0.9)" in r.stdout
    r = run_refs(bibpaper, "http://127.0.0.1:9", "status")
    assert r.returncode == 1 and "Zotero is not open" in r.stdout
    fake.state["items"][1].update(DOI="10.1000/changed", title="Changed beyond recognition")
    r = run_refs(bibpaper, fake.url, "add", "jones2020")
    assert r.returncode == 1 and "jones2020  conflict:" in r.stdout


# ---------------------------------------------------------------------------
# Refresh reads each library's listing, not a search per key: how many requests it sends
# ---------------------------------------------------------------------------

def listings(fake: FakeZotero, library_prefix: str) -> list[str]:
    return [r["path"] for r in fake.requests
            if r["path"].startswith(library_prefix + "/items/top?") and "format=bibtex" in r["path"]]


def exports(fake: FakeZotero) -> list[dict]:
    return [json.loads(r["body"]) for r in fake.requests
            if r["path"] == "/better-bibtex/json-rpc" and json.loads(r["body"])["method"] == "item.export"]


def big_group(n: int) -> list[dict]:
    """A group of `n` top-level items, the paper's keys among the first: one standalone attachment in each page."""
    out = []
    for i in range(n):
        if i % 300 == 299:
            out.append({"library": "group:111111", "key": f"ATT{i:05d}", "itemType": "attachment",
                        "title": f"Scan {i}.pdf"})
        else:
            out.append(article("group:111111", f"G{i:07d}", f"group{i}", f"Group work {i}", DOI=f"10.1000/g{i}"))
    return out


def paper_with(paper: Path, keys: list[str], items: list[dict]) -> None:
    by_key = {it.get("citationKey"): it for it in items}
    (paper / "references.bib").write_text("\n\n".join(
        f"@article{{{k},\n  title = {{{by_key[k]['title'] if k in by_key else 'Hand-written ' + k}}},\n"
        f"  volume = {{1}}\n}}" for k in keys) + "\n")


def test_refresh_sends_no_search_and_stops_paging_once_every_key_is_seen(bibpaper, fake):
    fake.state["items"] = big_group(1000)    # 4 pages of 300
    keys = [f"group{i}" for i in range(0, 280, 8)]   # 35 entries, all on the group's first page
    paper_with(bibpaper, keys, fake.state["items"])
    toml = bibpaper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[zotero]\nlibrary = "group:111111"\n')
    res = refs.refresh(cfg_of(bibpaper))
    assert res["updated"] == keys and res["unknown"] == [] and res["failed"] == [] and res["conflicts"] == []
    assert not any("q=" in r["path"] for r in fake.requests), "no search at all"
    assert listings(fake, "/api/groups/111111") == ["/api/groups/111111/items/top?format=bibtex&limit=300&start=0"]
    assert listings(fake, "/api/users/0") == [] and listings(fake, "/api/groups/222222") == [], \
        "every key was settled in the first library"
    assert [e["params"] for e in exports(fake)] == [[keys, "Better BibTeX", 111111]]


def test_refresh_reads_on_to_the_next_library_for_a_key_only_it_has(bibpaper, fake):
    fake.state["items"] = big_group(700) + [article("group:222222", "CCCC1111", "far2019", "Stacking far away",
                                                    last="Far", date="2019")]
    keys = ["group5", "far2019", "handmade1"]   # in the first library, only in the last, in none
    paper_with(bibpaper, keys, fake.state["items"])
    res = refs.refresh(cfg_of(bibpaper))
    assert res["updated"] == ["group5", "far2019"] and res["unknown"] == ["handmade1"]
    assert not any("q=" in r["path"] for r in fake.requests)
    # the user's library has no top-level item: one page; the group of 700 is read to its end (ceil(700/300) = 3)
    # because two keys are still unsettled; the last group is read once
    assert len(listings(fake, "/api/users/0")) == 1
    assert listings(fake, "/api/groups/111111") == [f"/api/groups/111111/items/top?format=bibtex&limit=300&start={s}"
                                                    for s in (0, 300, 600)]
    assert len(listings(fake, "/api/groups/222222")) == 1
    assert [e["params"] for e in exports(fake)] == [[["group5"], "Better BibTeX", 111111],
                                                    [["far2019"], "Better BibTeX", 222222]]


def test_refresh_requests_stay_bounded_by_the_libraries_size_not_the_papers(bibpaper, fake):
    fake.state["items"] = big_group(1000)
    keys = [f"group{i}" for i in range(0, 1000, 23) if i % 300 != 299] + [f"nowhere{i}" for i in range(20)]
    paper_with(bibpaper, keys, fake.state["items"])
    toml = bibpaper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[zotero]\nexporter = "zotero"\n')
    res = refs.refresh(cfg_of(bibpaper))
    assert len(res["updated"]) == len(keys) - 20 and len(res["unknown"]) == 20
    assert not any("q=" in r["path"] for r in fake.requests) and exports(fake) == [], \
        "with Zotero's exporter the listing's entries are the fresh ones"
    for library, top in (("/api/users/0", 0), ("/api/groups/111111", 1000), ("/api/groups/222222", 0)):
        assert len(listings(fake, library)) <= -(-top // 300) + 1
    assert "\n@article{group23,\n\ttitle = {Group work 23}," in "\n" + bib(bibpaper)


def test_a_failed_better_bibtex_call_falls_back_to_one_key_at_a_time(bibpaper, fake):
    fake.state["items"] = big_group(10)
    # Zotero's listing has ghost1 (the entry's key); Better BibTeX knows no such key, so the call fails whole
    fake.state["items"][2]["zotero_bibtex"] = "\n@article{ghost1,\n\ttitle = {Group work 2}\n}\n"
    keys = ["group1", "ghost1", "group3"]
    paper_with(bibpaper, ["group1", "group3"], fake.state["items"])
    with open(bibpaper / "references.bib", "a") as fh:
        fh.write("\n@article{ghost1,\n  title = {Group work 2}\n}\n")
    res = refs.refresh(cfg_of(bibpaper))
    assert res["updated"] == ["group1", "group3"]
    assert res["failed"] == [{"key": "ghost1", "library": "group:111111", "item": None,
                              "why": "Better BibTeX: not found: ghost1"}]
    assert [e["params"][0] for e in exports(fake)] == [keys, ["group1"], ["ghost1"], ["group3"]]


# ---------------------------------------------------------------------------
# Amendment to R15: fields a reference manager keeps for itself do not make an update
# ---------------------------------------------------------------------------

PRIVATE_BIB = """% hand
@article{amend2021,
  title = {A made-up amendment},
  doi = {10.1000/amend},
  file = {/Users/someone/Zotero/storage/AAAA1111/amend.pdf},
  year = {2021}
}
"""


def test_amended_r15_a_differing_file_field_only_leaves_the_entry_unchanged():
    fresh = PRIVATE_BIB.split("\n", 1)[1].replace("/Users/someone/Zotero/storage/AAAA1111",
                                                  "/home/coauthor/Zotero/storage/BBBB2222")
    text, report = refs.merge_refresh(PRIVATE_BIB, {"amend2021": fresh})
    assert text is PRIVATE_BIB or text == PRIVATE_BIB
    assert text.encode() == PRIVATE_BIB.encode()
    assert report["unchanged"] == ["amend2021"] and report["updated"] == []


def test_amended_r15_a_differing_file_and_title_is_an_update_with_the_fresh_text_entire():
    fresh = ("@article{amend2021,\n\ttitle = {A made-up amendment, revised},\n\tdoi = {10.1000/amend},\n"
             "\tfile = {/home/coauthor/Zotero/storage/BBBB2222/amend.pdf},\n\tyear = {2021}\n}")
    text, report = refs.merge_refresh(PRIVATE_BIB, {"amend2021": fresh})
    assert report["updated"] == ["amend2021"]
    assert text == "% hand\n" + fresh + "\n"


@pytest.mark.parametrize("fresh", [
    # the private fields taken away
    "@article{amend2021,\n  title = {A made-up amendment},\n  doi = {10.1000/amend},\n  year = {2021}\n}",
    # others added
    "@article{amend2021,\n  title = {A made-up amendment},\n  doi = {10.1000/amend},\n"
    "  file = {/Users/someone/Zotero/storage/AAAA1111/amend.pdf},\n  abstract = {A long abstract.},\n"
    "  keywords = {made-up, test},\n  year = {2021}\n}",
])
def test_amended_r15_private_fields_added_or_removed_and_nothing_else_is_unchanged(fresh):
    text, report = refs.merge_refresh(PRIVATE_BIB, {"amend2021": fresh})
    assert report["unchanged"] == ["amend2021"] and text == PRIVATE_BIB


def test_amended_r15_a_refresh_from_another_computers_zotero_rewrites_nothing(bibpaper, fake):
    fake.state["items"][0]["zotero_bibtex"] = "\n" + PRIVATE_BIB.split("\n", 1)[1].replace(
        "amend2021", "smith2021").replace("A made-up amendment", "Stacking Gaussian processes").replace(
        "10.1000/amend", "10.1000/example")
    toml = bibpaper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[zotero]\nexporter = "zotero"\n')
    refs.refresh(cfg_of(bibpaper))
    once = bib(bibpaper)
    fake.state["items"][0]["zotero_bibtex"] = fake.state["items"][0]["zotero_bibtex"].replace(
        "/Users/someone/Zotero/storage/AAAA1111", "/home/coauthor/Zotero/storage/CCCC3333")
    res = refs.refresh(cfg_of(bibpaper))
    assert res["updated"] == [] and res["unchanged"] == 1 and bib(bibpaper) == once
