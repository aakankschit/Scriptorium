"""Journals of the author's own: the personal folder, the journals achemso knows,
adding one four ways, what is said of a definition that cannot be used, removing
one, and making one a paper's journal. Quarto and LaTeX are stood in for, achemso's
journal files and the Quarto extension are made up (journal_standins.py), and
nothing is ever downloaded. test_formats_e2e.py renders an added journal for real."""

from __future__ import annotations

import json
import shutil
import tomllib
from pathlib import Path

import pytest
import yaml

from scriptorium import cli, config, formats, journals, server

import journal_standins
from conftest import git
from test_server import Client

ACS_FIGURE = config.profile("acs")["figure"]
RSC_FIGURE = config.profile("rsc")["figure"]
NANO = 'extends = "acs"\nname = "ACS Nano"\nshort_name = "ACS Nano"\n\n[format]\nkind = "achemso"\ncode = "ancac3"\n'
BIB = "@article{smith2020,\n  author = {Smith, Ada},\n  title = {A Made-up Title},\n  journal = {J. Tests},\n  year = {2020}\n}\n"


@pytest.fixture(autouse=True)
def a_computer_of_its_own(monkeypatch, tmp_path):
    """Nothing here depends on the LaTeX that is installed or touches the real settings
    folder: every TeX file is "there", achemso's journal files are made-up ones, and
    the personal folder is under the test's own."""
    monkeypatch.setattr(formats, "tex_missing", lambda files: ())
    where = journal_standins.achemso(tmp_path / "texmf" / "achemso")
    monkeypatch.setattr(formats, "achemso_dir", lambda: where)
    monkeypatch.setattr(formats, "_ACS", {})   # (what a run before this one read of another folder)
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "settings"))


@pytest.fixture
def personal(tmp_path) -> Path:
    folder = tmp_path / "settings" / "journals"
    folder.mkdir(parents=True)
    return folder


def row(key: str) -> dict:
    return next(r for r in journals.listing()["journals"] if r["key"] == key)


def meta_of(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------
# The personal folder
# ---------------------------------------------------------------------------

def test_the_personal_folder_is_in_the_authors_settings(tmp_path, monkeypatch):
    assert config.settings_dir() == tmp_path / "settings"
    assert config.personal_journals_dir() == tmp_path / "settings" / "journals"
    assert formats.templates_dir() == tmp_path / "settings" / "templates", "beside the publishers' templates"
    monkeypatch.delenv("SCRIPTORIUM_CONFIG_DIR")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert config.personal_journals_dir() == tmp_path / "xdg" / "scriptorium" / "journals"
    monkeypatch.delenv("XDG_CONFIG_HOME")
    monkeypatch.delenv("APPDATA", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "home"))
    assert config.personal_journals_dir() == tmp_path / "home" / ".config" / "scriptorium" / "journals"


def test_a_personal_journal_is_listed_after_the_shipped_ones_and_found_by_its_name(paper, personal):
    assert list(formats.journals()) == ["dd", "jcheminf", "jcim", "jctc"]
    assert [r["origin"] for r in journals.listing()["journals"]] == ["shipped"] * 4
    (personal / "nano.toml").write_text(NANO)
    known = formats.journals()
    assert list(known) == ["dd", "jcheminf", "jcim", "jctc", "nano"]
    assert [known[k]["origin"] for k in known] == ["shipped"] * 4 + ["personal"]
    assert known["nano"]["source"] == str(personal / "nano.toml") and known["nano"]["family"] == "acs"
    assert known["nano"]["figure"] == ACS_FIGURE and known["nano"]["format"]["code"] == "ancac3"
    assert config.profile("nano")["name"] == "ACS Nano", "a bare name is looked for there too"
    assert config.profile_names() == ["acs", "bmc", "generic", "rsc", "springer", "dd", "jcheminf", "jcim", "jctc"], "what ships is what ships"

    listed = journals.listing()
    assert listed["folder"] == str(personal) and listed["paper"]["journal"] is None
    nano = listed["journals"][-1]
    assert (nano["key"], nano["origin"], nano["removable"], nano["own"]) == ("nano", "personal", True, False)
    assert nano["typeset"] == "the achemso class, as its journal ancac3" and nano["problem"] is None
    assert nano["layouts"] == ["journal", "submission", "template"] and nano["sends"] == "submission"
    assert nano["available"] and nano["missing"] == [] and nano["figure"] == ACS_FIGURE
    assert not any(r["removable"] for r in listed["journals"][:3])

    ids = [f["id"] for f in formats.formats() if f["journal"] == "nano"]
    assert ids == ["nano-journal", "nano-submission", "nano-template"]
    assert {f["origin"] for f in formats.formats() if f["journal"]} == {"shipped", "personal"}

    (paper / "scriptorium.toml").write_text('journal = "nano"\n' + (paper / "scriptorium.toml").read_text())
    assert config.load()["journal_profile"]["format"]["code"] == "ancac3"
    assert row("nano")["own"] and [f["id"] for f in formats.formats() if f["own"]] == ids
    res = formats.prepare(paper, "nano")
    assert res["format"] == "nano-journal" and res["to"] == "scriptorium-acs-pdf"
    assert meta_of(paper / res["documents"][0]["args"][-1])["scriptorium-acs"]["journal"] == "ancac3"


def test_a_personal_file_does_not_take_a_shipped_journals_name(paper, personal):
    (personal / "jctc.toml").write_text(NANO)
    assert formats.journals()["jctc"]["format"]["code"] == "jctcce", "the journal that ships is the one used"
    assert row("jctc")["origin"] == "shipped" and row("jctc")["shadows"] == str(personal / "jctc.toml")
    assert "shadows" not in row("jcim")


# ---------------------------------------------------------------------------
# The journals achemso knows
# ---------------------------------------------------------------------------

def test_achemso_says_which_journals_it_knows():
    cat = formats.acs_catalog()
    assert cat["version"] == "3.14" and sorted(cat["journals"]) == ["aelccp", "ancac3", "jacsat", "jcisd8", "jctcce",
                                                                     "orlef7"]
    known = cat["journals"]
    assert known["jctcce"] == {"code": "jctcce", "name": "J. Chem. Theory Comput.", "numbered": True, "sections": True,
                               "types": ["article"], "default_type": "article", "si": True}
    assert known["jcisd8"]["numbered"] is False
    assert known["ancac3"]["types"] == ["article", "perspective"], "a list written over several lines"
    assert known["jacsat"]["types"] == ["article", "communication"], "the class's own list, when a journal has none"
    assert known["jacsat"]["sections"] and not known["jacsat"]["numbered"], "what is for communications alone is not read"
    assert (known["aelccp"]["types"], known["aelccp"]["default_type"]) == (["letter", "perspective"], "letter")
    assert not known["aelccp"]["sections"] and not known["aelccp"]["si"]
    assert (known["orlef7"]["types"], known["orlef7"]["si"]) == (["communication"], False)

    listed = journals.acs()
    assert listed["achemso"] == "3.14" and listed["problem"] is None
    assert [j["code"] for j in listed["journals"]] == ["aelccp", "ancac3", "jacsat", "jcisd8", "jctcce", "orlef7"], \
        "by name"
    have = {j["code"]: (j["key"], j["origin"]) for j in listed["journals"]}
    assert have["jctcce"] == ("jctc", "shipped") and have["jcisd8"] == ("jcim", "shipped")
    assert have["ancac3"] == (None, None)
    journals.add(acs="ancac3")
    assert {j["code"]: (j["key"], j["origin"]) for j in journals.acs()["journals"]}["ancac3"] == ("ancac3", "personal")


def test_without_achemso_there_is_nothing_to_list_and_the_reason_is_said(monkeypatch, personal):
    monkeypatch.setattr(formats, "achemso_dir", lambda: None)
    assert journals.acs() == {"achemso": None, "folder": None, "journals": [], "problem": journals.NO_ACHEMSO}
    assert "Setup…" in journals.NO_ACHEMSO and "tlmgr install achemso" in journals.NO_ACHEMSO
    with pytest.raises(SystemExit, match="no achemso class"):
        journals.add(acs="ancac3")
    (personal / "odd.toml").write_text(NANO.replace("ancac3", "zzzzz"))
    assert row("odd")["problem"] is None, "a code cannot be checked against an achemso that is not there"


# ---------------------------------------------------------------------------
# Adding
# ---------------------------------------------------------------------------

def test_an_acs_journal_is_added_by_its_code(paper, personal):
    got = journals.add(acs="ancac3")
    dest = personal / "ancac3.toml"
    assert got["key"] == "ancac3" and got["source"] == str(dest)
    text = dest.read_text()
    assert text.startswith("# ACS Nano: added by `scriptorium journal add --acs ancac3` on 20")
    assert "achemso 3.14 keeps for the journal (achemso-ancac3.cfg)" in text
    assert tomllib.loads(text) == {
        "extends": "acs", "name": "ACS Nano", "short_name": "ACS Nano", "publisher": "American Chemical Society",
        "checked": False,
        "format": {"kind": "achemso", "code": "ancac3", "manuscript_types": ["article", "perspective"],
                   "number_sections": False}}
    j = got["journal"]
    assert (j["key"], j["origin"], j["kind"], j["family"], j["publisher"]) == (
        "ancac3", "personal", "achemso", "acs", "American Chemical Society")
    assert j["available"] and j["problem"] is None and j["sends"] == "submission" and j["figure"] == ACS_FIGURE
    assert any("abbreviated title only (ACS Nano)" in n for n in got["notes"])
    res = formats.prepare(paper, "ancac3", layout="submission")
    meta = meta_of(paper / res["documents"][0]["args"][-1])
    assert meta["scriptorium-acs"]["journal"] == "ancac3" and meta["number-sections"] is False

    with pytest.raises(SystemExit, match="you already have a journal `ancac3`.*--replace"):
        journals.add(acs="ancac3")
    journals.add(acs="ancac3", replace=True, name="ACS Nano, in full")
    assert tomllib.loads(dest.read_text())["name"] == "ACS Nano, in full"
    named = journals.add(acs="acs nano", key="nano", short_name="Nano")
    assert named["key"] == "nano" and named["journal"]["short_name"] == "Nano", "by the title achemso has, too"

    letters = journals.add(acs="aelccp")
    assert tomllib.loads((personal / "aelccp.toml").read_text())["format"]["manuscript_types"] == ["letter", "perspective"]
    assert any("prints no section headings for ACS Energy Lett." in n for n in letters["notes"])
    assert any("no Supporting Information layout" in n and "set as a letter" in n for n in letters["notes"])

    with pytest.raises(SystemExit, match="J. Chem. Theory Comput. ships with Scriptorium as `jctc`"):
        journals.add(acs="jctcce")
    with pytest.raises(SystemExit, match="achemso 3.14 has no journal 'nosuch'.*lists the 6 it has"):
        journals.add(acs="nosuch")
    for nothing_or_two in ({}, {"acs": "ancac3", "rsc": "Chemical Science"}):
        with pytest.raises(SystemExit, match="add one journal, from one of"):
            journals.add(**nothing_or_two)


def test_an_rsc_journal_is_added_by_its_name(paper, personal):
    got = journals.add(rsc="  Chemical   Science ")
    assert got["key"] == "chemical-science"
    assert tomllib.loads((personal / "chemical-science.toml").read_text()) == {
        "extends": "rsc", "name": "Chemical Science", "short_name": "Chemical Science",
        "publisher": "Royal Society of Chemistry", "checked": False,
        "format": {"kind": "rsc", "manuscript_types": ["article"], "number_sections": True}}
    j = got["journal"]
    assert j["typeset"] == "Scriptorium's own RSC-style layout" and j["layouts"] == ["journal", "submission"]
    assert j["sends"] == "journal" and j["figure"] == RSC_FIGURE
    assert any("number_sections" in n and "own part of the author guidelines was not read" in n
               for n in got["notes"])
    res = formats.prepare(paper, "chemical-science")
    assert res["format"] == "chemical-science-journal" and res["to"] == "scriptorium-rsc-pdf"
    assert journals.add(rsc="Chemical Science", key="chemsci", short_name="Chem. Sci.")["journal"]["short_name"] == "Chem. Sci."
    with pytest.raises(SystemExit, match="lower-case letters, digits and hyphens"):
        journals.add(rsc="Chemical Science", key="Chem Sci")


BROKEN = {
    "nocode": ('extends = "acs"\nname = "No Code"\n[format]\nkind = "achemso"\n',
               "an achemso journal needs `code` in its [format] table"),
    "oddkind": ('extends = "acs"\n[format]\nkind = "elsevier"\n',
                '`kind = "elsevier"` is not a way Scriptorium typesets a journal; there are: achemso, springer, rsc, quarto'),
    "nokind": ('extends = "acs"\n[format]\ncode = "ancac3"\n', "its [format] table has no `kind`; there are: achemso"),
    "badparent": ('extends = "wiley"\n[format]\nkind = "rsc"\n',
                  "it builds on `wiley` (`extends`), and there is no such profile: the publishers' are acs, bmc, generic, rsc, springer"),
    "wrongcode": ('extends = "acs"\n[format]\nkind = "achemso"\ncode = "zzzzz"\n',
                  "achemso 3.14 on this computer has no journal `zzzzz`"),
    "noformat": ('name = "No format"\n', "it has no [format] table, which says how the journal is typeset"),
    "notoml": ("this is = = not toml\n", "the file is not valid TOML"),
    "noextension": ('extends = "generic"\n[format]\nkind = "quarto"\nextension = "a/b"\nto = "b-pdf"\nfolder = "b"\n',
                    "the Quarto extension a/b is not in"),
    "noto": ('extends = "generic"\n[format]\nkind = "quarto"\nextension = "a/b"\n',
             "a Quarto journal needs `to` in its [format] table"),
    # valid TOML, with a value of the wrong type
    "numberparent": ('extends = 1\n[format]\nkind = "rsc"\n', "names what it builds on (a publisher's profile"),
    "kindlist": ('extends = "rsc"\n[format]\nkind = ["rsc"]\n',
                 '`kind = ["rsc"]` is not a way Scriptorium typesets a journal; there are: achemso, springer, rsc, quarto'),
    "figurenumber": ('extends = "rsc"\nfigure = 5\n[format]\nkind = "rsc"\n', "`figure = 5` should be a table"),
    "oddvalues": ('extends = "rsc"\nname = 5\nfigure.dpi = "high"\n[format]\nkind = "rsc"\nmanuscript_types = "article"\n',
                  '`name = 5` should be a string; `figure.dpi = "high"` should be a number; '
                  '`format.manuscript_types = "article"` should be a list of strings'),
}


def test_a_definition_written_by_hand_is_checked_before_it_is_kept(tmp_path, personal, monkeypatch):
    mine = tmp_path / "written" / "nano.toml"
    mine.parent.mkdir()
    mine.write_text(NANO)
    got = journals.add(file=mine)
    assert got["key"] == "nano" and (personal / "nano.toml").read_text() == NANO and got["journal"]["problem"] is None
    assert journals.add(file=mine, key="nano-2")["journal"]["key"] == "nano-2"

    for key, (text, reason) in BROKEN.items():
        bad = tmp_path / "written" / f"{key}.toml"
        bad.write_text(text)
        with pytest.raises(SystemExit) as stop:
            journals.add(file=bad)
        assert f"{key}.toml cannot be used as a journal: " in str(stop.value) and reason in str(stop.value), key
        assert not (personal / f"{key}.toml").exists(), "nothing that cannot be used is kept"
    bad = tmp_path / "written" / "nocode.toml"
    with pytest.raises(SystemExit, match="needs `code`"):
        journals.add(file=bad, key="nano", replace=True)
    assert (personal / "nano.toml").read_text() == NANO, "and what was there is still there"

    def check_breaks(*_, **__):
        raise RuntimeError("the check itself went wrong")

    with monkeypatch.context() as m:
        m.setattr(formats, "definitions", check_breaks)
        for key, replace in (("nano", True), ("nano-3", False)):
            with pytest.raises(RuntimeError, match="the check itself went wrong"):
                journals.add(file=bad, key=key, replace=replace)
    assert (personal / "nano.toml").read_text() == NANO and not (personal / "nano-3.toml").exists(), \
        "whatever stops the check, nothing unchecked is kept"

    for name, what in (("jctc", "journal"), ("acs", "publisher's profile")):
        clash = tmp_path / "written" / f"{name}.toml"
        clash.write_text(NANO)
        with pytest.raises(SystemExit, match=f"`{name}` is a {what} that ships with Scriptorium"):
            journals.add(file=clash)
    with pytest.raises(SystemExit, match="there is no file"):
        journals.add(file=tmp_path / "nowhere.toml")


def test_a_broken_definition_is_listed_with_the_reason_and_never_used(paper, personal, tmp_path):
    for key, (text, _) in BROKEN.items():
        (personal / f"{key}.toml").write_text(text)
    listed = {r["key"]: r for r in journals.listing()["journals"]}
    for key, (_, reason) in BROKEN.items():
        r = listed[key]
        assert reason in r["problem"], key
        assert (r["available"], r["layouts"], r["sends"], r["missing"]) == (False, [], None, []), key
        assert r["origin"] == "personal" and r["removable"], "it can still be taken out"
    assert listed["nocode"]["name"] == "No Code" and listed["notoml"]["name"] == "notoml"
    assert listed["oddvalues"]["name"] == "oddvalues", "a name that is not a string is not shown"
    assert listed["numberparent"]["family"] is None and listed["kindlist"]["kind"] is None
    assert list(formats.journals()) == ["dd", "jcheminf", "jcim", "jctc"], "what can be typeset"

    all_formats = formats.formats()
    for key, (_, reason) in BROKEN.items():
        mine = [f for f in all_formats if f["journal"] == key]
        assert [f["id"] for f in mine] == [f"{key}-journal"], "listed once, not dropped"
        assert not mine[0]["available"] and reason in mine[0]["problem"] and mine[0]["detail"].startswith("cannot be used: ")
        assert mine[0]["source"] == str(personal / f"{key}.toml")
    assert all(f["available"] and f["problem"] is None for f in all_formats if f["journal"] in ("dd", "jcim", "jctc"))

    for act in (lambda: formats.prepare(paper, "nocode"), lambda: formats.render("nocode"),
                lambda: formats.export("nocode", tmp_path / "bundle"), lambda: journals.use("nocode")):
        with pytest.raises(SystemExit) as stop:
            act()
        assert "the journal nocode cannot be used: an achemso journal needs `code`" in str(stop.value)
        assert str(personal / "nocode.toml") in str(stop.value), "and where to put it right"
    assert not (paper / "_extensions").exists() and not (tmp_path / "bundle").exists()
    with pytest.raises(SystemExit, match="the journal figurenumber cannot be used: `figure = 5` should be a table"):
        journals.use("figurenumber", figure_sizes=True)


def test_a_journal_file_that_is_not_toml_is_said_and_never_stops_the_paper(paper, personal):
    """Hand-edited, as `add` invites (the full name, the figure sizes): the paper still
    opens, and every listing shows the file with what is wrong, including a journal
    that builds on it."""
    (personal / "broken.toml").write_text('name = "Broken\n[format]\nkind = "rsc"\n')
    (personal / "child.toml").write_text('extends = "broken"\nname = "Child"\n[format]\nkind = "rsc"\n')
    (personal / "latin1.toml").write_bytes('name = "Revista Química"\n'.encode("latin-1"))
    toml = paper / "scriptorium.toml"
    settings = toml.read_text()
    toml.write_text('journal = "broken"\n' + settings)
    with pytest.raises(SystemExit, match="broken.toml is not valid TOML"):
        config.load()
    forgiving = config.load(strict=False)
    assert forgiving["journal_problem"].startswith(f"{personal / 'broken.toml'} is not valid TOML (")
    assert forgiving["journal_profile"] == {} and forgiving["coauthors"]["XY"]["name"] == "Xavier Young"

    listed = {r["key"]: r for r in journals.listing()["journals"]}
    assert listed["broken"]["problem"].startswith("the file is not valid TOML (")
    assert listed["latin1"]["problem"].startswith("the file is not valid TOML (")
    child = listed["child"]
    assert child["problem"].startswith("what it builds on (`extends`) cannot be read: ")
    assert f"{personal / 'broken.toml'} is not valid TOML" in child["problem"]
    assert (child["name"], child["family"], child["available"], child["removable"]) == ("Child", "broken", False, True)
    assert journals.acs()["problem"] is None and len(journals.acs()["journals"]) == 6
    unusable = {f["journal"]: f for f in formats.formats() if f.get("problem")}
    assert set(unusable) == {"broken", "child", "latin1"} and unusable["broken"]["own"]
    assert list(formats.journals()) == ["dd", "jcheminf", "jcim", "jctc"]

    c = Client(paper)   # as the app asks: a paper that names the broken file still opens
    try:
        assert c.result("paper.open")["repo"]
        assert {f["journal"] for f in c.result("format.list") if f.get("problem")} == {"broken", "child", "latin1"}
        assert "cannot be read" in next(j for j in c.result("journal.list")["journals"] if j["key"] == "child")["problem"]
    finally:
        c.close()

    toml.write_text("journal = 3\n" + settings)
    assert "not 3" in config.load(strict=False)["journal_problem"], "a journal that is not named in quotes"


# ---------------------------------------------------------------------------
# A Quarto format extension the author brings
# ---------------------------------------------------------------------------

def test_a_quarto_extension_is_added_from_a_folder(tmp_path, personal):
    src = journal_standins.quarto_extension(tmp_path / "src")
    got = journals.add(extension=src)
    assert got["key"] == "jmadeup"
    text = (personal / "jmadeup.toml").read_text()
    assert tomllib.loads(text) == {
        "extends": "generic", "name": "Journal of Made-up Results", "short_name": "Journal of Made-up Results",
        "checked": False,
        "format": {"kind": "quarto", "extension": "madeup/jmadeup", "to": "jmadeup-pdf", "folder": "jmadeup"}}
    assert f"from {src}" in text.splitlines()[0]
    kept = personal / "jmadeup" / "_extensions" / "madeup" / "jmadeup"
    assert sorted(p.name for p in kept.iterdir()) == ["_extension.yml", "jmadeup.cls"], "a copy, kept with the definition"
    j = got["journal"]
    assert j["kind"] == "quarto" and j["typeset"] == "the Quarto format jmadeup-pdf, from the extension madeup/jmadeup"
    assert (j["layouts"], j["sends"], j["available"], j["problem"]) == (["journal"], "journal", True, None)
    assert j["figure"] == config.profile("generic")["figure"]
    assert any("runs code of its own" in n and "trust" in n for n in got["notes"])
    listed = next(f for f in formats.formats() if f["journal"] == "jmadeup")
    assert listed["id"] == "jmadeup-journal" and listed["sends"] and listed["kind"] == "quarto"
    assert listed["detail"] == "journal layout: as the Quarto format jmadeup-pdf sets it"

    again = journals.add(extension=src / "_extensions" / "madeup" / "jmadeup", key="again", name="Made-up, again")
    assert tomllib.loads((personal / "again.toml").read_text())["format"] == {
        "kind": "quarto", "extension": "madeup/jmadeup", "to": "jmadeup-pdf", "folder": "again"}
    assert again["journal"]["name"] == "Made-up, again", "the extension's own folder will do as well"
    plain = journals.add(extension=journal_standins.quarto_extension(tmp_path / "plain", name="plainj", org=None))
    assert (personal / "plainj" / "_extensions" / "plainj" / "_extension.yml").is_file() and plain["journal"]["available"]

    with pytest.raises(SystemExit, match="`jmadeup-html` is not a PDF format.*this extension's is `jmadeup-pdf`"):
        journals.add(extension=src, to="jmadeup-html", key="web")
    with pytest.raises(SystemExit, match="has no format `nope-pdf`; it has: jmadeup-html, jmadeup-pdf"):
        journals.add(extension=src, to="nope-pdf", key="web")
    journal_standins.quarto_extension(src, name="other")
    with pytest.raises(SystemExit, match="holds 2 extensions with a PDF format; say which with --to: jmadeup-pdf, other-pdf"):
        journals.add(extension=src, key="which")
    assert journals.add(extension=src, to="other-pdf")["key"] == "other"
    with pytest.raises(SystemExit, match="no extension in .* gives a PDF format.*it has: webby-html"):
        journals.add(extension=journal_standins.quarto_extension(tmp_path / "web", name="webby", formats=("html",)))
    (tmp_path / "empty").mkdir()
    with pytest.raises(SystemExit, match="holds no Quarto extension"):
        journals.add(extension=tmp_path / "empty")
    with pytest.raises(SystemExit, match="is not a folder on this computer$"):
        journals.add(extension=str(tmp_path / "nowhere"))
    assert not (personal / "web.toml").exists() and not (personal / "which.toml").exists()


def test_an_extension_is_downloaded_only_when_that_is_asked_for(paper, personal, monkeypatch):
    asked: list[str] = []

    def never(spec, scratch):
        raise AssertionError("nothing is downloaded unasked")

    monkeypatch.setattr(journals, "fetch_extension", never)
    with pytest.raises(SystemExit) as stop:
        journals.add(extension="madeup/jmadeup")
    said = str(stop.value)
    assert "is not a folder on this computer" in said and "github.com/madeup/jmadeup" in said
    assert "`quarto add`" in said and "--fetch" in said and "Nothing is downloaded unasked" in said
    assert not list(personal.iterdir())

    def stand_in(spec, scratch):   # (the real one runs `quarto add`, which reaches GitHub: never in a test)
        asked.append(spec)
        return journal_standins.quarto_extension(scratch)

    monkeypatch.setattr(journals, "fetch_extension", stand_in)
    got = journals.add(extension="madeup/jmadeup", fetch=True)
    assert asked == ["madeup/jmadeup"] and got["key"] == "jmadeup" and got["journal"]["available"]
    assert "downloaded from GitHub (github.com/madeup/jmadeup) with `quarto add madeup/jmadeup`" in got["notes"]
    assert "from github.com/madeup/jmadeup" in (personal / "jmadeup.toml").read_text().splitlines()[0]
    assert (personal / "jmadeup" / "_extensions" / "madeup" / "jmadeup" / "jmadeup.cls").is_file()


def test_prepare_copies_a_quarto_extension_and_lets_quarto_install_nothing(paper, personal, tmp_path):
    journals.add(extension=journal_standins.quarto_extension(tmp_path / "src"))
    res = formats.prepare(paper, "jmadeup")
    made = "_extensions/scriptorium/prepared"
    assert (res["format"], res["to"], res["journal"], res["missing"]) == ("jmadeup-journal", "jmadeup-pdf", "jmadeup", [])
    assert res["written"] == ["_extensions/scriptorium/jmadeup", made]
    assert sorted(p.name for p in (paper / "_extensions" / "scriptorium" / "jmadeup").iterdir()) == [
        "_extension.yml", "jmadeup.cls"]
    main, si = res["documents"]
    assert main["args"] == ["--to", "jmadeup-pdf", "--metadata-file", f"{made}/jmadeup-journal.yml"]
    assert main["tex_args"] == ["--to", "jmadeup-pdf", "--metadata-file", f"{made}/jmadeup-journal-tex.yml"]
    assert si["args"][-1] == f"{made}/jmadeup-journal-si.yml" and not main["own"] and not si["own"]
    assert (main["output"], main["tex_output"]) == ("_output/manuscript.pdf", "_output/manuscript.tex")
    meta, keeping = meta_of(paper / main["args"][-1]), meta_of(paper / main["tex_args"][-1])
    assert meta["latex-auto-install"] is False and "keep-tex" not in meta, "nothing is installed into the author's LaTeX"
    assert keeping["latex-auto-install"] is False and keeping["keep-tex"] is True
    assert "\\newunicodechar{α}{\\ensuremath{\\alpha}}" in meta["include-in-header"][0]["text"], \
        "pdfLaTeX, which this extension names, stops at the Greek a paper has in its prose"
    assert any("is typeset by the Quarto extension madeup/jmadeup, which is not Scriptorium's" in n for n in res["notes"])
    assert git(paper, "status", "--porcelain") == "", "what prepare writes ignores itself"

    journals.add(extension=journal_standins.quarto_extension(tmp_path / "lua", name="jlua", engine=None))
    lua = formats.prepare(paper, "jlua")
    assert meta_of(paper / lua["documents"][0]["args"][-1]) == {"latex-auto-install": False}, \
        "an engine that reads Unicode is given no table of characters"

    # the paper has the extension itself: that copy is the one Quarto is to find
    journal_standins.quarto_extension(paper)
    own = formats.prepare(paper, "jmadeup")
    assert own["written"] == [made] and not (paper / "_extensions" / "scriptorium" / "jmadeup").exists()
    assert any("the paper has the Quarto extension jmadeup itself (_extensions/madeup/jmadeup)" in n for n in own["notes"])
    assert (paper / "_extensions" / "madeup" / "jmadeup" / "jmadeup.cls").is_file()

    # ... and a paper can define such a journal in a file of its own, with no copy anywhere else
    (paper / "mine.toml").write_text('extends = "generic"\nname = "Mine"\n\n[format]\nkind = "quarto"\n'
                                     'extension = "madeup/jmadeup"\nto = "jmadeup-pdf"\n')
    (paper / "scriptorium.toml").write_text('journal = "mine.toml"\n' + (paper / "scriptorium.toml").read_text())
    assert (row("mine")["origin"], row("mine")["own"], row("mine")["available"]) == ("paper", True, True)
    assert formats.prepare(paper, "mine")["documents"][0]["args"][1] == "jmadeup-pdf"

    shutil.rmtree(personal / "jmadeup")
    assert "the Quarto extension madeup/jmadeup is not in" in row("jmadeup")["problem"]
    with pytest.raises(SystemExit, match="the journal jmadeup cannot be used: the Quarto extension madeup/jmadeup is not in"):
        formats.prepare(paper, "jmadeup")


def a_pdf(path: Path, producer: str) -> Path:
    from pypdf import PdfWriter
    writer = PdfWriter()
    writer.add_blank_page(595, 842)
    writer.add_metadata({"/Producer": producer})
    writer.write(path)
    return path


def test_a_pdf_says_which_engine_made_it(tmp_path):
    for producer, engine in (("LuaTeX-1.18.0", "lualatex"), ("xdvipdfmx (20240305)", "xelatex"),
                             ("pdfTeX-1.40.26", "pdflatex"), ("", "pdflatex")):
        assert formats.pdf_engine(a_pdf(tmp_path / "x.pdf", producer)) == engine, producer
    (tmp_path / "not.pdf").write_text("not a PDF")
    assert formats.pdf_engine(tmp_path / "not.pdf") == "pdflatex"
    with pytest.raises(SystemExit, match="no LaTeX engine 'tectonic'"):
        formats.compile_alone(tmp_path, "x", engine="tectonic")


@pytest.fixture
def quarto_stood_in(paper, personal, tmp_path, monkeypatch):
    """A paper with a figure and a reference, the made-up extension added, a Quarto that
    builds "a PDF" and keeps the LaTeX when it is told to, and a LaTeX that records
    what it was given. `runs["fail"]` makes the LaTeX fail; `runs["producer"]` is the
    engine Quarto's PDF says it was made by."""
    (paper / "references.bib").write_text(BIB)
    (paper / "_quarto.yml").write_text((paper / "_quarto.yml").read_text() + "bibliography: references.bib\n")
    (paper / "figures").mkdir()
    (paper / "figures" / "fig-a.pdf").write_bytes(b"%PDF fig-a")
    git(paper, "add", "-A")
    git(paper, "commit", "-qm", "a figure and a reference")
    journals.add(extension=journal_standins.quarto_extension(tmp_path / "src"))
    runs: dict = {"quarto": [], "latex": [], "fail": False, "producer": "pdfTeX-1.40.26"}

    def run_quarto(folder, doc, args, python):
        folder = Path(folder)
        meta = meta_of(folder / args[args.index("--metadata-file") + 1])
        runs["quarto"].append((doc, args[1], meta.get("keep-tex", False), meta["latex-auto-install"]))
        assert (folder / "_extensions" / "scriptorium" / "jmadeup" / "_extension.yml").is_file()
        out = folder / "_output"
        out.mkdir(exist_ok=True)
        a_pdf(out / Path(doc).with_suffix(".pdf"), runs["producer"])
        if meta.get("keep-tex"):
            (out / Path(doc).with_suffix(".tex")).write_text(
                "\\documentclass{jmadeup}\n\\begin{document}\n\\begin{figure}\\includegraphics{figures/fig-a.pdf}"
                "\\caption{A}\\end{figure}\n\\cite{smith2020}\n\\bibliographystyle{plainnat}\n"
                "\\bibliography{references}\n\\end{document}\n")

    def compile_alone(folder, stem, bibtex=True, **how):
        folder = Path(folder)
        runs["latex"].append({"stem": stem, "bibtex": bibtex, "how": how, "files": sorted(p.name for p in folder.iterdir())})
        base = {"undefined": [], "warnings": [], "bibtex": {"errors": [], "warnings": []}, "engine": "TeX stand-in"}
        if runs["fail"]:
            return {**base, "ok": False, "steps": ["pdflatex"], "pages": None,
                    "errors": ["./manuscript.tex:1: LaTeX Error: File `jother.cls' not found."]}
        (folder / f"{stem}.pdf").write_bytes(b"%PDF made from these files alone")
        if bibtex:
            (folder / f"{stem}.bbl").write_text("\\begin{thebibliography}{1}\\end{thebibliography}\n")
        return {**base, "ok": True, "steps": ["pdflatex", "bibtex", "pdflatex", "pdflatex"], "errors": [], "pages": 3}

    monkeypatch.setattr(formats, "run_quarto", run_quarto)
    monkeypatch.setattr(formats, "compile_alone", compile_alone)
    monkeypatch.setattr(formats, "tex_tools", lambda *engine: {"version": "TeX stand-in"})
    return runs


def test_a_bundle_for_a_quarto_extension_is_proved_when_it_can_be(paper, quarto_stood_in, tmp_path):
    runs, out = quarto_stood_in, tmp_path / "to-send" / "my-paper-jmadeup"
    res = formats.export("jmadeup", out, say=lambda *_: None)
    assert res["format"] == "jmadeup-journal" and res["problems"] == [] and all(c["ok"] for c in res["checks"])
    assert runs["quarto"] == [("manuscript.qmd", "jmadeup-pdf", True, False), ("SI.qmd", "jmadeup-pdf", True, False)]
    alone, from_bbl = runs["latex"]
    assert alone == {"stem": "manuscript", "bibtex": True, "how": {},
                     "files": ["fig-a.pdf", "jmadeup.cls", "manuscript.tex", "references.bib"]}
    assert from_bbl["files"] == ["fig-a.pdf", "jmadeup.cls", "manuscript.bbl", "manuscript.tex"]
    expected = ["MANIFEST.txt", "SI.pdf", "fig-a.pdf", "jmadeup.cls", "manuscript.bbl", "manuscript.pdf",
                "manuscript.tex", "references.bib"]
    assert sorted(res["files"]) == expected == sorted(p.name for p in out.iterdir())
    assert (out / "manuscript.pdf").read_bytes() == b"%PDF made from these files alone"
    assert (out / "SI.pdf").read_bytes().startswith(b"%PDF-"), "the SI, as Quarto built it"
    tex = (out / "manuscript.tex").read_text()
    assert "\\includegraphics{fig-a.pdf}" in tex and "\\bibliography{references}" in tex and "_extensions" not in tex
    manifest = (out / "MANIFEST.txt").read_text()
    for words in ("Scriptorium submission bundle: Journal of Made-up Results\n",
                  "Typeset   the Quarto format jmadeup-pdf (from the extension madeup/jmadeup, which is not Scriptorium's)\n",
                  "from the Quarto extension madeup/jmadeup: a file it puts beside the LaTeX",
                  "the PDF these files give (3 pages)",
                  "the Supporting Information, as Quarto built it in the same format",
                  "  ok  manuscript.tex compiles on its own",
                  "  - That this layout is what the journal asks for: it is the Quarto extension's",
                  "  - The Supporting Information as LaTeX: it is here as the PDF Quarto built."):
        assert words in manifest, words
    assert git(paper, "status", "--porcelain") == "" and not (paper / "_extensions").exists()

    runs["latex"].clear()
    runs["producer"] = "LuaTeX-1.18.0"
    formats.export("jmadeup", out, zip=False, say=lambda *_: None)
    assert [r["how"] for r in runs["latex"]] == [{"engine": "lualatex"}] * 2, "compiled with the engine Quarto used"


def test_a_bundle_that_cannot_be_proved_is_kept_and_says_so(paper, quarto_stood_in, tmp_path, capsys):
    quarto_stood_in["fail"] = True
    out = tmp_path / "bundle"
    res = formats.export("jmadeup", out, zip=False, say=lambda *_: None)
    assert [c["ok"] for c in res["checks"]] == [False]
    assert res["checks"][0]["what"].startswith("manuscript.tex did not compile on its own here (pdflatex; TeX stand-in)")
    assert res["problems"] == [res["checks"][0]["what"]] and "File `jother.cls' not found" in res["problems"][0]
    assert sorted(res["files"]) == ["MANIFEST.txt", "SI.pdf", "fig-a.pdf", "jmadeup.cls", "manuscript.pdf",
                                    "manuscript.tex", "references.bib"], "no reference list that was never made"
    assert (out / "manuscript.pdf").read_bytes().startswith(b"%PDF-"), "the PDF Quarto built"
    manifest = (out / "MANIFEST.txt").read_text()
    assert "the PDF Quarto built from the paper in this format. It was NOT made from the files here alone" in manifest
    assert "  NO  manuscript.tex did not compile on its own here" in manifest
    assert "To fix before this is sent\n  - manuscript.tex did not compile on its own here" in manifest
    assert formats.main(["export", "--journal", "jmadeup", "--out", str(out), "--no-zip"]) == 1
    assert "to fix: manuscript.tex did not compile on its own here" in capsys.readouterr().out


# ---------------------------------------------------------------------------
# Removing
# ---------------------------------------------------------------------------

def test_a_journal_is_removed_from_the_personal_folder_only(paper, personal, tmp_path):
    journals.add(extension=journal_standins.quarto_extension(tmp_path / "src"))
    journals.add(rsc="Chemical Science")
    got = journals.remove("jmadeup")
    assert got == {"key": "jmadeup", "removed": [str(personal / "jmadeup.toml"), str(personal / "jmadeup")], "notes": []}
    assert sorted(p.name for p in personal.iterdir()) == ["chemical-science.toml"]

    (paper / "scriptorium.toml").write_text('journal = "chemical-science"\n' + (paper / "scriptorium.toml").read_text())
    gone = journals.remove("chemical-science")
    assert gone["removed"] == [str(personal / "chemical-science.toml")]
    assert any('this paper still names it (`journal = "chemical-science"`' in n for n in gone["notes"])
    assert "`chemical-science`" in journals.listing()["paper"]["problem"]

    with pytest.raises(SystemExit, match="`jctc` ships with Scriptorium and cannot be removed"):
        journals.remove("jctc")
    with pytest.raises(SystemExit, match="you have no journal `nosuch` in"):
        journals.remove("nosuch")
    with pytest.raises(SystemExit, match="you have no journal"):
        journals.remove("../../outside")

    # a file put into the folder by hand, under a name that is not a key: removed by the name it is listed under
    (personal / "Nano.toml").write_text(NANO)
    assert (row("Nano")["removable"], row("Nano")["problem"]) == (True, None)
    assert journals.remove("Nano")["removed"] == [str(personal / "Nano.toml")]
    assert list(personal.iterdir()) == [] and "Nano" not in [r["key"] for r in journals.listing()["journals"]]
    (personal.parent / "outside.toml").write_text(NANO)
    (personal / "Odd Name.toml").write_text(NANO)
    for path_like in ("../outside", "Odd Name/../../outside", str(personal.parent / "outside")):
        with pytest.raises(SystemExit, match="you have no journal"):
            journals.remove(path_like)
    assert (personal.parent / "outside.toml").exists(), "never anything outside the folder"
    assert journals.remove("Odd Name")["removed"] == [str(personal / "Odd Name.toml")]

    (paper / "mine.toml").write_text('extends = "rsc"\n[format]\nkind = "rsc"\n')
    (paper / "scriptorium.toml").write_text('journal = "mine.toml"\n')
    with pytest.raises(SystemExit, match="`mine` is this paper's own file"):
        journals.remove("mine")
    assert (paper / "mine.toml").exists()


# ---------------------------------------------------------------------------
# The paper's journal
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("before, value, after", [
    ('root = "m.qmd"\njournal = "acs"   # the publisher\n\n[figures]\ndir = "figures"\n', "jctc",
     'root = "m.qmd"\njournal = "jctc"   # the publisher\n\n[figures]\ndir = "figures"\n'),
    ("root = 'm.qmd'\njournal = 'acs'\n", "ancac3", "root = 'm.qmd'\njournal = \"ancac3\"\n"),
    ('root = "m.qmd"\nlist = [\n  "a",\n]\n\n# people\n[coauthors.XY]\nname = "X"\n', "jctc",
     'root = "m.qmd"\nlist = [\n  "a",\n]\njournal = "jctc"\n\n# people\n[coauthors.XY]\nname = "X"\n'),
    ('# settings\n\n# people\n[coauthors.XY]\nname = "X"\n', "dd",
     '# settings\n\njournal = "dd"\n\n# people\n[coauthors.XY]\nname = "X"\n'),
    ("", "dd", 'journal = "dd"\n'),
    ('root = "m.qmd"\r\njournal = "acs"\r\n', "rsc", 'root = "m.qmd"\r\njournal = "rsc"\r\n'),
    ('root = "m.qmd"\njournal = "acs"\npython = "uv"\n', None, 'root = "m.qmd"\npython = "uv"\n'),
    ('root = "m.qmd"\n', None, 'root = "m.qmd"\n'),
    ('root = "m.qmd"\n[journal_profile]\njournal = "not this one"\n', "jctc",
     'root = "m.qmd"\njournal = "jctc"\n[journal_profile]\njournal = "not this one"\n'),
])
def test_one_line_of_the_settings_changes_and_nothing_else(before, value, after):
    assert journals.edit_key(before, "journal", value) == after
    assert journals.edit_key(after, "journal", value) == after, "and again changes nothing"


def test_a_settings_file_that_cannot_be_changed_safely_is_left_alone():
    with pytest.raises(SystemExit, match="does not parse"):
        journals.edit_key('root = "m.qmd\n', "journal", "jctc")
    with pytest.raises(SystemExit, match="`journal` line of the settings file is not a plain string"):
        journals.edit_key("journal = 3\n", "journal", "jctc")


SETTINGS = '''# The paper's settings.
root = "manuscript.qmd"   # the manuscript
journal = "rsc"  # the publisher

[coauthors.XY]
name = "Xavier Young"

# Figure sizes, copied from the rsc profile.
[journal_profile]
csl = "royal-society-of-chemistry.csl"
figure.single_column_cm = 8.3   # one column
figure.double_column_cm = 17.1
figure.dpi = 600
figure.submission_format = "tiff"
'''


def test_use_writes_the_one_line_and_says_where_the_figure_sizes_differ(paper):
    toml = paper / "scriptorium.toml"
    toml.write_text(SETTINGS)
    got = journals.use("jctc")
    named = SETTINGS.replace('journal = "rsc"  # the publisher', 'journal = "jctc"  # the publisher')
    assert toml.read_text() == named, "one line, and its comment still on it"
    assert (got["journal"], got["was"], got["changed"], got["is_journal"]) == ("jctc", "rsc", True, True)
    assert got["file"] == str(toml)
    theirs = {"single_column_cm": 8.3, "double_column_cm": 17.1, "dpi": 600, "submission_format": "tiff"}
    assert got["figure"] == {
        "paper": theirs, "journal": ACS_FIGURE, "written": {},
        "kept": {"single_column_cm": {"paper": 8.3, "journal": 8.46}, "double_column_cm": {"paper": 17.1, "journal": 17.78}}}
    assert len(got["notes"]) == 1 and "keeps its own figure sizes in scriptorium.toml ([journal_profile])" in got["notes"][0]
    assert "J. Chem. Theory Comput.'s differ: single_column_cm 8.46 (the paper has 8.3), double_column_cm 17.78" in got["notes"][0]
    assert config.load()["journal_profile"]["figure"]["single_column_cm"] == 8.3, "the paper's own table still stands"
    assert row("jctc")["own"] and journals.listing()["paper"] == {"journal": "jctc", "file": str(toml), "problem": None}
    assert journals.use("jctc")["changed"] is False and toml.read_text() == named

    sized = journals.use("jctc", figure_sizes=True)
    assert toml.read_text() == named.replace("figure.single_column_cm = 8.3   # one column",
                                             "figure.single_column_cm = 8.46   # one column").replace(
        "figure.double_column_cm = 17.1", "figure.double_column_cm = 17.78"), "those two values, and nothing else"
    assert sized["changed"] and sized["figure"]["kept"] == {} and sized["figure"]["written"] == {
        "single_column_cm": {"from": 8.3, "to": 8.46}, "double_column_cm": {"from": 17.1, "to": 17.78}}
    assert sized["figure"]["paper"] == {**theirs, "single_column_cm": 8.46, "double_column_cm": 17.78}
    assert "figure sizes were written into scriptorium.toml: single_column_cm 8.3 -> 8.46" in sized["notes"][0]
    assert "keep their size until their cells run again" in sized["notes"][0]
    assert config.load()["journal_profile"]["figure"]["double_column_cm"] == 17.78
    same = journals.use("jcim", figure_sizes=True)
    assert same["figure"]["written"] == {} and same["notes"] == ["The paper's figure sizes are J. Chem. Inf. Model.'s already."]

    # the same sizes, written as a table of their own
    toml.write_text('journal = "rsc"\n\n[journal_profile.figure]\nsingle_column_cm = 8.3\ndpi = 600\n\n[figures]\ndpi = 1\n')
    assert journals.use("jctc", figure_sizes=True)["figure"]["written"] == {"single_column_cm": {"from": 8.3, "to": 8.46}}
    assert toml.read_text() == ('journal = "jctc"\n\n[journal_profile.figure]\nsingle_column_cm = 8.46\ndpi = 600\n\n'
                                '[figures]\ndpi = 1\n')

    # ... and as an inline table, which has no line of each size's own to write: said, and nothing changes
    inline = 'journal = "rsc"\n\n[journal_profile]\nfigure = {single_column_cm = 8.3, dpi = 600}\n'
    toml.write_text(inline)
    with pytest.raises(SystemExit, match=r"could not change the figure sizes .* change them by hand \(\[journal_profile\]\)"):
        journals.use("jctc", figure_sizes=True)
    assert toml.read_text() == inline, "the journal is not changed either: both were asked for"
    assert journals.use("jctc")["figure"]["kept"] == {"single_column_cm": {"paper": 8.3, "journal": 8.46}}


def test_use_for_a_paper_whose_own_table_says_nothing_of_figures(paper):
    """[journal_profile] is there (for the citation style, say) with no figure sizes in it."""
    toml = paper / "scriptorium.toml"
    toml.write_text(toml.read_text() + '\n[journal_profile]\ncsl = "my-style.csl"\n\n[other]\nx = 1\n')
    got = journals.use("dd")
    assert got["figure"]["paper"] == {} and got["figure"]["kept"] == {}
    assert "has no figure sizes of its own" in got["notes"][0]

    named = toml.read_text()
    sized = journals.use("dd", figure_sizes=True)
    text = toml.read_text()
    assert text.startswith(named) and text.endswith("[journal_profile.figure]\n" + "".join(
        f"{k} = {json.dumps(v)}\n" for k, v in RSC_FIGURE.items()))
    now = tomllib.loads(text)
    assert now["journal_profile"] == {"csl": "my-style.csl", "figure": RSC_FIGURE} and now["other"] == {"x": 1}
    assert sized["figure"]["paper"] == RSC_FIGURE and sized["figure"]["written"]["dpi"] == {"from": None, "to": 600}
    # asked again, there is nothing left to write
    again = journals.use("dd", figure_sizes=True)
    assert again["figure"]["written"] == {} and toml.read_text() == text
    assert again["notes"] == ["The paper's figure sizes are Digital Discovery's already."]


def test_use_for_a_paper_with_no_figure_sizes_of_its_own(paper):
    toml = paper / "scriptorium.toml"
    before = toml.read_text()
    got = journals.use("dd")
    assert toml.read_text() == before.replace('reviews_dir = "reviews"\n', 'reviews_dir = "reviews"\njournal = "dd"\n')
    assert got["was"] is None and got["figure"]["paper"] == {} and got["figure"]["journal"] == RSC_FIGURE
    assert "has no figure sizes of its own in scriptorium.toml" in got["notes"][0]
    assert "draw at the figure helpers' defaults, not at Digital Discovery's" in got["notes"][0]

    named = toml.read_text()
    sized = journals.use("dd", figure_sizes=True)
    text = toml.read_text()
    assert text.startswith(named) and "\n[journal_profile]\nfigure.single_column_cm = 8.3\n" in text
    assert tomllib.loads(text)["journal_profile"] == {"figure": RSC_FIGURE} and sized["figure"]["paper"] == RSC_FIGURE
    assert sized["figure"]["written"]["dpi"] == {"from": None, "to": 600} and sized["figure"]["kept"] == {}
    assert tomllib.loads(text)["coauthors"] == {"XY": {"name": "Xavier Young"}}

    assert journals.use("")["journal"] is None and "journal =" not in toml.read_text().split("[journal_profile]")[0]
    publisher = journals.use("acs")
    assert publisher["is_journal"] is False and any("a profile of figure sizes, not a journal" in n for n in publisher["notes"])
    with pytest.raises(SystemExit, match="there is no journal 'nosuch'; there are: dd, jcheminf, jcim, jctc"):
        journals.use("nosuch")
    with pytest.raises(SystemExit, match="there is no file"):
        journals.use("gone.toml")


def test_use_takes_a_file_of_the_papers_and_makes_the_settings_file_if_there_is_none(paper, tmp_path):
    (paper / "journals").mkdir()
    (paper / "journals" / "mine.toml").write_text('extends = "rsc"\nname = "Mine"\n\n[format]\nkind = "rsc"\n')
    got = journals.use(str(paper / "journals" / "mine.toml"))
    assert got["journal"] == "journals/mine.toml" and got["is_journal"], "written as a path from the paper's folder"
    assert row("mine")["origin"] == "paper" and row("mine")["own"]
    elsewhere = tmp_path / "elsewhere.toml"
    elsewhere.write_text('extends = "acs"\n[format]\nkind = "achemso"\ncode = "ancac3"\n')
    assert journals.use(str(elsewhere))["journal"] == str(elsewhere.resolve())

    (paper / "scriptorium.toml").unlink()
    assert journals.use("")["changed"] is False and not (paper / "scriptorium.toml").exists()
    made = journals.use("jctc")
    assert made["changed"] and (paper / "scriptorium.toml").read_text() == (
        "# Scriptorium's settings for this paper.\njournal = \"jctc\"\n")
    assert config.load()["journal"] == "jctc"


# ---------------------------------------------------------------------------
# A paper that names a journal this computer does not have
# ---------------------------------------------------------------------------

def test_a_paper_whose_journal_is_not_on_this_computer_still_lists_its_formats(paper, personal, tmp_path):
    toml = paper / "scriptorium.toml"
    toml.write_text('journal = "someones-own"\n' + toml.read_text())
    with pytest.raises(SystemExit, match="no journal profile 'someones-own'.*scriptorium journal add"):
        config.load()
    forgiving = config.load(strict=False)
    assert "no journal profile 'someones-own'" in forgiving["journal_problem"] and forgiving["journal_profile"] == {}
    assert "journal_problem" not in config.load(tmp_path)

    listed = formats.formats()
    assert [f["id"] for f in listed] == ["preprint", "dd-journal", "dd-submission", "jcheminf-journal", "jcheminf-submission",
                                         "jcim-journal", "jcim-submission",
                                         "jcim-template", "jctc-journal", "jctc-submission", "jctc-template",
                                         "someones-own-journal"]
    assert all(f["available"] for f in listed[:-1] if f["journal"] != "jcheminf")
    gone = listed[-1]
    assert (gone["journal"], gone["own"], gone["available"], gone["missing"]) == ("someones-own", True, False, [])
    assert (gone["origin"], gone["source"], gone["kind"]) == (None, None, None), "it is defined nowhere here"
    reason = "this paper names the journal `someones-own` (in scriptorium.toml), which is not on this computer"
    assert gone["problem"].startswith(reason) and "scriptorium journal add" in gone["problem"]
    assert journals.listing()["paper"]["problem"] == gone["problem"]
    assert [r["key"] for r in journals.listing()["journals"]] == ["dd", "jcheminf", "jcim", "jctc"]

    assert formats.prepare(paper, "preprint")["documents"][0]["args"] == ["--to", "pdf"], "the preprint is untouched by it"
    assert formats.prepare(paper, "jctc")["format"] == "jctc-journal"
    for act in (lambda: formats.prepare(paper, "someones-own"), lambda: formats.render("someones-own"),
                lambda: formats.export("someones-own", tmp_path / "bundle"),
                lambda: formats.export(None, tmp_path / "bundle")):
        with pytest.raises(SystemExit) as stop:
            act()
        assert f"error: the journal someones-own cannot be used: {reason}" in str(stop.value)

    # the same paper where the journal is: nothing is wrong
    (personal / "someones-own.toml").write_text(NANO)
    assert [f["id"] for f in formats.formats() if f["own"]] == ["someones-own-journal", "someones-own-submission",
                                                                 "someones-own-template"]
    assert all(f["problem"] is None for f in formats.formats() if f["journal"])
    (personal / "someones-own.toml").unlink()
    assert journals.use("jctc")["was"] == "someones-own", "and it can be put right from here"
    assert config.load()["journal"] == "jctc" and journals.listing()["paper"]["problem"] is None


def test_a_papers_own_file_that_is_missing_is_said_too(paper, tmp_path):
    (paper / "scriptorium.toml").write_text('journal = "gone.toml"\n' + (paper / "scriptorium.toml").read_text())
    gone = formats.formats()[-1]
    assert gone["id"] == "gone-journal" and gone["origin"] == "paper" and not gone["available"]
    assert "the file is not there" in gone["problem"] and str(paper / "gone.toml") in gone["problem"]
    with pytest.raises(SystemExit, match="the journal gone cannot be used: the file is not there"):
        formats.export(None, tmp_path / "bundle")


# ---------------------------------------------------------------------------
# The server and the command line
# ---------------------------------------------------------------------------

def test_the_app_can_list_add_use_and_remove(paper, personal, tmp_path):
    src = journal_standins.quarto_extension(tmp_path / "src")
    (tmp_path / "nano.toml").write_text(NANO)
    c = Client(paper)
    try:
        listed = c.result("journal.list")
        assert [j["key"] for j in listed["journals"]] == ["dd", "jcheminf", "jcim", "jctc"] and listed["folder"] == str(personal)
        assert set(listed["journals"][0]) >= {"key", "name", "short_name", "publisher", "kind", "typeset", "family",
                                              "origin", "source", "own", "layouts", "sends", "available", "missing",
                                              "problem", "removable", "figure"}
        known = c.result("journal.acs")   # (the server asks the LaTeX that is installed, if any)
        assert set(known) == {"achemso", "folder", "journals", "problem"}
        assert bool(known["journals"]) != bool(known["problem"])

        added = c.result("journal.add", rsc="Chemical Science")
        assert added["key"] == "chemical-science" and added["journal"]["origin"] == "personal"
        byhand = c.result("journal.add", file=str(tmp_path / "nano.toml"))
        assert byhand["key"] == "nano" and (personal / "nano.toml").read_text() == NANO
        brought = c.result("journal.add", extension=str(src), key="made-up")
        assert brought["journal"]["typeset"].startswith("the Quarto format jmadeup-pdf")
        assert (personal / "made-up" / "_extensions" / "madeup" / "jmadeup" / "_extension.yml").is_file()
        unasked = c.call("journal.add", extension="madeup/jmadeup")["error"]
        assert unasked["code"] == server.COMMAND_ERROR and "Nothing is downloaded unasked" in unasked["message"]
        assert "add one journal" in c.call("journal.add")["error"]["message"]
        assert "are strings" in c.call("journal.add", rsc=3)["error"]["message"]
        assert [f["id"] for f in c.result("format.list") if f.get("origin") == "personal"] == [
            "chemical-science-journal", "chemical-science-submission", "made-up-journal", "nano-journal",
            "nano-submission", "nano-template"]

        before = (paper / "scriptorium.toml").read_text()
        used = c.result("journal.use", journal="chemical-science")
        assert used["journal"] == "chemical-science" and used["figure"]["journal"] == RSC_FIGURE
        assert (paper / "scriptorium.toml").read_text() == before.replace(
            'reviews_dir = "reviews"\n', 'reviews_dir = "reviews"\njournal = "chemical-science"\n')
        assert c.result("journal.use", journal="chemical-science", figure_sizes=True)["figure"]["paper"] == RSC_FIGURE
        assert [j["key"] for j in c.result("journal.list")["journals"] if j["own"]] == ["chemical-science"]

        gone = c.result("journal.remove", key="chemical-science")
        assert gone["removed"] == [str(personal / "chemical-science.toml")] and gone["notes"]
        assert "key is needed" in c.call("journal.remove")["error"]["message"]
        assert "ships with Scriptorium" in c.call("journal.remove", key="jctc")["error"]["message"]

        # the paper now names a journal that is not here: the menu still has its formats
        formats_now = c.result("format.list")
        assert formats_now[0]["id"] == "preprint" and formats_now[0]["available"]
        missing = formats_now[-1]
        assert missing["id"] == "chemical-science-journal" and missing["own"] and not missing["available"]
        assert "which is not on this computer" in missing["problem"]
        assert c.result("journal.list")["paper"]["problem"] == missing["problem"]
        copy = tmp_path / "copy"
        shutil.copytree(paper, copy, ignore=shutil.ignore_patterns(".git"))
        assert c.result("format.prepare", folder=str(copy), format="preprint")["documents"][0]["args"] == ["--to", "pdf"]
        for reply in (c.call("format.prepare", folder=str(copy), format="chemical-science"),
                      c.call("export.run", out=str(tmp_path / "bundle")),
                      c.call("export.run", journal="chemical-science", out=str(tmp_path / "bundle"))):
            assert "the journal chemical-science cannot be used: this paper names the journal" in reply["error"]["message"]
        assert c.result("journal.use", journal="")["journal"] is None
        assert all(f["problem"] is None for f in c.result("format.list") if f["journal"])
        assert c.result("ping")["version"], "and the server carries on"
    finally:
        c.close()


def test_the_command_line(paper, personal, tmp_path, capsys):
    for words in ("  journal ", "  journal acs ", "  journal add --acs CODE | --rsc NAME | --file X.toml | --extension FOLDER",
                  "  journal remove KEY", "  journal use KEY"):
        assert words in cli.USAGE, words
    assert cli.main(["journal", "add", "--acs", "ancac3"]) == 0
    said = capsys.readouterr().out
    assert f"added ACS Nano as `ancac3` ({personal / 'ancac3.toml'})" in said
    assert "typeset with the achemso class, as its journal ancac3" in said and "scriptorium journal use ancac3" in said
    assert cli.main(["journal", "add", "--rsc", "Chemical Science", "--json"]) == 0
    assert json.loads(capsys.readouterr().out)["key"] == "chemical-science"
    (personal / "nocode.toml").write_text(BROKEN["nocode"][0])

    assert cli.main(["journal"]) == 0
    text = capsys.readouterr().out
    assert "  ancac3           ACS Nano, American Chemical Society\n" in text
    assert "yours: the achemso class, as its journal ancac3" in text
    assert "ships with Scriptorium: Scriptorium's own RSC-style layout" in text
    assert "yours: CANNOT BE USED: an achemso journal needs `code`" in text and str(personal / "nocode.toml") in text
    assert f"Your own journals are kept in {personal}" in text
    assert cli.main(["journal", "list", "--json"]) == 0
    assert [j["key"] for j in json.loads(capsys.readouterr().out)["journals"]][4:] == ["ancac3", "chemical-science", "nocode"]

    assert cli.main(["journal", "acs"]) == 0
    text = capsys.readouterr().out
    assert "The 6 ACS journals achemso 3.14 knows" in text and "  ancac3   ACS Nano; sections not numbered; takes article, " \
        "perspective; you have it as `ancac3`" in text
    assert "  aelccp   ACS Energy Lett.; no headings; takes letter, perspective\n" in text

    assert cli.main(["journal", "use", "ancac3"]) == 0
    assert "this paper's journal is now ancac3: scriptorium.toml" in capsys.readouterr().out
    assert cli.main(["journal", "use", "chemical-science", "--figure-sizes"]) == 0
    text = capsys.readouterr().out
    assert "this paper's journal is now chemical-science (it was ancac3)" in text
    assert "note: Chemical Science's figure sizes were written into scriptorium.toml" in text
    assert cli.main(["formats"]) == 0
    assert "* chemical-science-journal" in capsys.readouterr().out

    assert cli.main(["journal", "remove", "chemical-science"]) == 0
    text = capsys.readouterr().out
    assert "removed `chemical-science`" in text and "note: this paper still names it" in text
    assert cli.main(["formats"]) == 0
    text = capsys.readouterr().out
    assert "  preprint " in text and "chemical-science-journal" in text and "which is not on this computer" in text
    with pytest.raises(SystemExit, match="the journal chemical-science cannot be used"):
        cli.main(["render", "--format", "chemical-science"])
    with pytest.raises(SystemExit, match="ask for that with --fetch"):
        cli.main(["journal", "add", "--extension", "madeup/jmadeup"])


def test_doctor_says_a_missing_journal_and_carries_on_with_the_other_checks(paper, capsys):
    toml = paper / "scriptorium.toml"
    toml.write_text('journal = "someones-own"\n' + toml.read_text())
    assert cli.main(["doctor"]) == 1
    said = capsys.readouterr().out
    assert "  FIX   this paper names the journal `someones-own` (in scriptorium.toml), which is not on this computer" in said
    assert "Add it here (`scriptorium journal add`)" in said, "in a terminal, the fix is the commands to type"
    assert "root document manuscript.qmd" in said and "thing(s) to fix" in said, "not the end of the checks"
    assert said.count("someones-own") == 1
    with pytest.raises(SystemExit, match="no journal profile 'someones-own'"):
        cli.main(["status"])   # (the other commands still stop at a journal they cannot read)
    toml.write_text(toml.read_text().replace('journal = "someones-own"\n', ""))
    cli.main(["doctor"])
    assert "journal" not in "".join(ln for ln in capsys.readouterr().out.splitlines() if "FIX" in ln)


def test_fetchable_springer_template(paper, tmp_path, monkeypatch):
    from functools import partial
    from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread

    monkeypatch.setattr(formats.texdiff, "which", lambda *args: None)
    assert row("jcheminf")["fetch_template"] == "sn-article"
    assert row("jcheminf")["layouts"] == ["journal", "submission"]
    for layout in ("journal", "submission"):
        choice = formats.find(config.load(), "jcheminf", layout)
        assert choice["available"] is False and choice["missing"] == ["sn-jnl.cls", "sn-basic.bst"]
        assert choice["fetch_template"] == "sn-article"
    for action in (lambda: formats.prepare(paper, "jcheminf"), lambda: formats.render("jcheminf"),
                   lambda: formats.export("jcheminf", tmp_path / "out")):
        with pytest.raises(SystemExit, match="scriptorium template sn-article --fetch"):
            action()
    source = journal_standins.springer_template(tmp_path / "publisher")
    journal_standins.zipped(source, tmp_path / "template.zip")
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=tmp_path)) as http:
        listener = Thread(target=http.serve_forever, daemon=True)
        listener.start()
        try:
            monkeypatch.setitem(formats.TEMPLATES["sn-article"], "url", f"http://127.0.0.1:{http.server_port}/template.zip")
            result = server.journal_template_fetch({"name": "sn-article"})
        finally:
            http.shutdown()
            listener.join()
    assert result == {"name": "sn-article", "folder": str(formats.templates_dir() / "sn-article")}
    assert row("jcheminf")["available"] and "fetch_template" not in row("jcheminf")
    assert formats.main(["template", "sn-article", str(source)]) == 0
    added = server.journal_add({"springer": "Journal of Molecular Modeling", "reference_style": "sn-vancouver-num"})
    assert added["journal"]["family"] == "springer"
    assert added["journal"]["figure"]["single_column_cm"] == 7.6
    assert added["journal"]["figure"]["double_column_cm"] == 16.0
    assert added["journal"]["missing"] == ["sn-vancouver-num.bst"]
    assert journals.use("jcheminf")["journal"] == "jcheminf"


def test_fetch_recovers_a_moved_publisher_download(tmp_path, monkeypatch):
    from functools import partial
    from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread

    source = journal_standins.springer_template(tmp_path / "publisher")
    journal_standins.zipped(source, tmp_path / "new.zip")
    (tmp_path / "support.html").write_text('<a href="new.zip"><span>Article template</span></a>')
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=tmp_path)) as http:
        base = f"http://127.0.0.1:{http.server_port}"
        listener = Thread(target=http.serve_forever, daemon=True)
        listener.start()
        try:
            monkeypatch.setitem(formats.TEMPLATES["sn-article"], "url", base + "/old.zip")
            monkeypatch.setitem(formats.TEMPLATES["sn-article"], "support", base + "/support.html")
            assert formats.main(["template", "sn-article", "--fetch"]) == 0
            (tmp_path / "new.zip").unlink()
            with pytest.raises(SystemExit, match="scriptorium template sn-article FOLDER-OR-ZIP"):
                formats.main(["template", "sn-article", "--fetch"])
            assert formats.template_main("sn-article").is_file()
        finally:
            http.shutdown()
            listener.join()
