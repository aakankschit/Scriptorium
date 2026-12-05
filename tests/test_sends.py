"""`scriptorium send`, `status` and `diff --for/--since`, with Quarto and latexdiff
replaced by stand-ins that write small real PDFs. What is tested is the bookkeeping:
the registry, tags, the record commit, which earlier version each recipient's diff
is built against, the dirty check, the status grid, and intake --from on a sent
copy. Needs git; tests/test_sends_e2e.py runs the real thing."""

from __future__ import annotations

import json
import re
import shutil
from datetime import date
from pathlib import Path

import pymupdf
import pytest

from scriptorium import review, sends, texdiff
from conftest import INTRO, git

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")
TODAY = date.today().isoformat()

def send(*args: str) -> int:
    return sends.main(["send", *args])


def registry(repo: Path) -> list[dict]:
    return json.loads((repo / "reviews" / "sends.json").read_text())["sends"]


def edit_and_commit(repo: Path, old: str, new: str, path: str = "sections/_intro.qmd") -> None:
    f = repo / path
    f.write_text(f.read_text().replace(old, new))
    git(repo, "commit", "-qam", f"edit {path}")


def test_a_send_is_stamped_kept_tagged_and_committed(paper, fake_tex, capsys):
    head = git(paper, "rev-parse", "HEAD")
    assert send("--to", "wj,DM", "-m", "first full draft") == 0
    out = capsys.readouterr().out
    (s,) = registry(paper)
    assert (s["id"], s["tag"], s["commit"], s["to"]) == (TODAY, f"sent/{TODAY}", head, ["WJ", "DM"])
    assert s["names"] == {"WJ": "Willem Jespers", "DM": "David L. Mobley"} and s["note"] == "first full draft"
    assert s["diffs"] == {} and "the first version they get" in out

    folder = paper / "reviews" / s["dir"]
    assert folder.name == f"{TODAY}_{head[:10]}"
    assert sorted(p.name for p in folder.iterdir()) == ["SI.tex", "manuscript.tex", f"my-paper-{TODAY}.pdf"]
    assert s["sha256"][s["pdf"]] == sends.sha256(folder / s["pdf"])
    doc = pymupdf.open(folder / s["pdf"])
    assert doc.page_count == 2 and s["documents"]["manuscript"]["pages"] == [1, 1] \
        and s["documents"]["SI"]["pages"] == [2, 2]
    stamp = f"scriptorium build {head[:10]} {TODAY} for WJ, DM"
    assert all(stamp in p.get_text() for p in doc), "every page carries the stamp"
    assert [t[1] for t in doc.get_toc() if t[0] == 1] == ["Manuscript", "Supporting Information"]
    assert "Adaptive selection" in (folder / "manuscript.tex").read_text()

    assert "Willem Jespers" in git(paper, "tag", "-l", "--format=%(contents)", f"sent/{TODAY}")
    assert git(paper, "rev-parse", f"sent/{TODAY}^{{commit}}") == head
    assert git(paper, "log", "-1", "--format=%s") == f"Send {TODAY} to WJ, DM"
    assert git(paper, "status", "--porcelain") == "", "the record is committed; nothing else is touched"


def test_each_recipient_is_diffed_against_the_version_they_last_had(paper, fake_tex, capsys):
    assert send("--to", "WJ,DM") == 0
    first = registry(paper)[0]
    edit_and_commit(paper, "more top compounds", "many more top compounds")
    assert send("--to", "WJ") == 0
    second = registry(paper)[1]
    assert second["id"] == f"{TODAY}-2" and second["tag"] == f"sent/{TODAY}-2"
    assert set(second["diffs"]) == {"WJ"} and second["diffs"]["WJ"]["since"] == first["id"]
    assert len(fake_tex) == 2, "one latexdiff per document"
    assert {b["old_path"] for b in fake_tex} == {paper / "reviews" / first["dir"] / f"{s}.tex" for s in ("manuscript", "SI")}
    assert "many more" in fake_tex[0]["new"] and "many more" not in fake_tex[0]["old"]
    assert (paper / "reviews" / second["dir"] / f"my-paper-{TODAY}-2-diff-for-WJ.pdf").exists()

    fake_tex.clear()
    edit_and_commit(paper, "random sample", "small random sample", "sections/si/_extra.qmd")
    assert send("--to", "WJ,DM,XY") == 0
    out = capsys.readouterr().out
    third = registry(paper)[2]
    assert {k: v["since"] for k, v in third["diffs"].items()} == {"WJ": second["id"], "DM": first["id"]}
    assert "XY (Xavier Young): the first version they get" in out
    assert len(fake_tex) == 4, "WJ and DM last had different versions: a diff each, per document"
    si_for_dm = next(b for b in fake_tex if b["name"] == "diff-SI" and first["dir"] in b["old_path"].as_posix())
    assert "small random" in si_for_dm["new"] and "small random" not in si_for_dm["old"]
    pdf = pymupdf.open(paper / "reviews" / third["dir"] / third["diffs"]["DM"]["pdf"])
    assert pdf.page_count == 2 and "the version you last read" in pdf[0].get_text()


def test_recipients_who_last_had_the_same_version_share_one_diff(paper, fake_tex):
    assert send("--to", "WJ,DM") == 0
    edit_and_commit(paper, "more top", "more of the top")
    assert send("--to", "WJ,DM") == 0
    s = registry(paper)[1]
    assert len(fake_tex) == 2, "built once for both"
    folder = paper / "reviews" / s["dir"]
    a, b = (folder / s["diffs"][i]["pdf"] for i in ("WJ", "DM"))
    assert a.read_bytes() == b.read_bytes() and a != b


def test_sending_the_same_commit_again_needs_no_diff(paper, fake_tex, capsys):
    assert send("--to", "WJ") == 0
    assert send("--to", "WJ") == 0
    assert registry(paper)[1]["diffs"] == {} and fake_tex == []
    assert "already has this text" in capsys.readouterr().out


def test_uncommitted_text_is_refused_but_the_ledger_is_not_text(paper, fake_tex, capsys):
    (paper / "sections" / "_intro.qmd").write_text(INTRO + "An unsaved thought.\n")
    assert send("--to", "WJ") == 1
    assert "sections/_intro.qmd" in capsys.readouterr().out
    git(paper, "checkout", "--", "sections/_intro.qmd")

    (paper / "sections" / "_new.qmd").write_text("New.\n")
    (paper / "manuscript.qmd").write_text((paper / "manuscript.qmd").read_text()
                                          + "\n{{< include sections/_new.qmd >}}\n")
    git(paper, "commit", "-qam", "include a file git does not have")
    assert send("--to", "WJ") == 1
    assert "sections/_new.qmd (not committed)" in capsys.readouterr().out
    git(paper, "add", "sections/_new.qmd")
    git(paper, "commit", "-qm", "add it")

    (paper / "reviews").mkdir()
    (paper / "reviews" / "notes.md").write_text("ledger work\n")
    git(paper, "add", "reviews")
    git(paper, "commit", "-qm", "ledger")
    (paper / "reviews" / "notes.md").write_text("ledger work, edited\n")
    assert send("--to", "WJ") == 0, "edits under reviews/ are not the text"


def test_allow_dirty_stamps_it_and_skips_the_tag(paper, fake_tex, capsys):
    (paper / "sections" / "_intro.qmd").write_text(INTRO + "Draft line.\n")
    assert send("--to", "WJ", "--allow-dirty", "--no-commit") == 0
    s = registry(paper)[0]
    assert s["dirty"] and s["tag"] is None and git(paper, "tag", "-l") == ""
    assert "+dirty" in pymupdf.open(paper / "reviews" / s["dir"] / s["pdf"])[0].get_text()
    assert "recorded in sends.json; commit" in capsys.readouterr().out


def test_dry_run_changes_nothing(paper, fake_tex, capsys):
    assert send("--to", "WJ", "--dry-run") == 0
    assert "dry run: would write" in capsys.readouterr().out
    assert not (paper / "reviews").exists() and git(paper, "tag", "-l") == "" and fake_tex == []


def test_a_failed_diff_leaves_no_half_send(paper, fake_tex, monkeypatch):
    assert send("--to", "WJ") == 0
    edit_and_commit(paper, "more top", "more of the top")

    def broken(*a, **k):
        raise SystemExit("the diff did not compile")
    monkeypatch.setattr(texdiff, "build", broken)
    with pytest.raises(SystemExit, match="did not compile"):
        send("--to", "WJ")
    assert len(registry(paper)) == 1 and git(paper, "tag", "-l") == f"sent/{TODAY}"
    assert len(list((paper / "reviews" / "sent").iterdir())) == 1


def test_baselines_resolve_from_sends_tags_commits_the_cache_and_old_flat_files(paper, fake_tex, monkeypatch):
    assert send("--to", "WJ") == 0
    s = registry(paper)[0]
    cfg = {"repo": str(paper), "work_dir": ".scriptorium"}
    docs = [paper / "manuscript.qmd", paper / "SI.qmd"]
    rd, cache = paper / "reviews", paper / ".scriptorium" / "tex"
    for ref in (s["id"], s["tag"], s["commit"], s["commit"][:8]):
        b = sends.baseline(ref, paper, rd, docs, cache, cfg)
        assert b["send"]["id"] == s["id"] and set(b["texs"]) == {"manuscript", "SI"}, ref
        assert b["label"] == f"{s['id']} ({s['short']})"

    edit_and_commit(paper, "more top", "more of the top")
    head = git(paper, "rev-parse", "HEAD")
    with monkeypatch.context() as m:   # no kept copy: that commit is rendered again, in a worktree
        def render_again(repo, root, extra=(), python=None):
            assert Path(repo) != paper and (Path(repo) / "manuscript.qmd").exists() and "--no-execute" in extra
            # nowhere under a dot-folder: there Quarto would render it without the paper's _quarto.yml
            assert not any(part.startswith(".") for part in Path(repo).parts), repo
            raise SystemExit("stand-in: rendered again")
        m.setattr(texdiff, "render", render_again)
        with pytest.raises(SystemExit, match="rendered again"):
            sends.baseline(head, paper, rd, docs, cache, cfg)
    assert len(git(paper, "worktree", "list").splitlines()) == 1, "the worktree is removed"
    sends.cache_texs(cache, head, {"manuscript": paper / "manuscript.tex", "SI": paper / "SI.tex"})
    b = sends.baseline("HEAD", paper, rd, docs, cache, cfg)
    assert b["send"] is None and b["label"] == head[:10] and all("rendered earlier" in n for n in b["notes"])

    flat = rd / "sent" / f"2026-01-01_{head[:10]}.tex"   # how manuscript-kit kept them
    flat.write_text("old style")
    shutil.rmtree(cache)
    b = sends.baseline(head, paper, rd, [docs[0]], cache, cfg)
    assert b["texs"]["manuscript"] == flat

    tex = sends.baseline(str(flat), paper, rd, docs, cache, cfg)
    assert list(tex["texs"]) == ["manuscript"] and "SI is left out" in tex["notes"][-1]
    with pytest.raises(SystemExit, match="not a send"):
        sends.baseline("no-such-thing", paper, rd, docs, cache, cfg)


def test_diff_for_a_coauthor_uses_their_last_send(paper, fake_tex, capsys):
    assert send("--to", "WJ") == 0
    edit_and_commit(paper, "more top", "more of the top")
    assert review.main(["diff", "--for", "wj"]) == 0
    out = capsys.readouterr().out
    assert "kept when it was sent" in out and "diff-for-WJ.pdf" in out
    pdf = pymupdf.open(paper / "_output" / "diff-for-WJ.pdf")
    assert pdf.page_count == 2 and "the version WJ last read" in pdf[0].get_text()
    head = git(paper, "rev-parse", "HEAD")
    assert (paper / ".scriptorium" / "tex" / head / "SI.tex").exists(), "a clean render is cached as a baseline"

    assert review.main(["diff", "--since", f"sent/{TODAY}", "-o", "x.pdf"]) == 0
    assert (paper / "x.pdf").exists()
    assert review.main(["diff", "--for", "DM"]) == 1
    assert "nothing has been sent to DM" in capsys.readouterr().err
    assert review.main(["diff", "--since", "HEAD"]) == 0
    assert "nothing has changed since" in capsys.readouterr().out
    assert review.main(["diff"]) == 1


def annotate(pdf: Path, out: Path, phrase: str, note: str, author: str = "") -> None:
    doc = pymupdf.open(pdf)
    for page in doc:
        quads = page.search_for(phrase, quads=True)
        if quads:
            a = page.add_highlight_annot(quads)
            a.set_info(title=author, content=note)
            a.update()
            break
    doc.save(out)


def test_status_and_intake_from_a_coauthor(paper, fake_tex, capsys):
    assert send("--to", "WJ,DM", "-m", "first full draft") == 0
    s1 = registry(paper)[0]
    copy = paper / "reviews" / s1["dir"] / s1["pdf"]
    annotate(copy, paper / "wj.pdf", "recovery window widens", "Which window?")
    capsys.readouterr()
    assert review.main(["intake", str(paper / "wj.pdf"), "--from", "WJ", "--no-crops"]) == 0
    out = capsys.readouterr().out
    assert f"stamped build {s1['short']}" in out and f"sent {s1['id']} to WJ, DM" in out
    rnd = json.loads(next((paper / "reviews").glob("*/comments.json")).read_text())
    assert (rnd["round"]["prefix"], rnd["round"]["reviewer"]) == ("WJ1", "Willem Jespers")
    assert rnd["comments"][0]["anchor"]["file"] == "sections/_intro.qmd"
    git(paper, "add", "-A")
    git(paper, "commit", "-qm", "WJ1 intake")

    edit_and_commit(paper, "more top", "more of the top")
    assert send("--to", "WJ") == 0
    capsys.readouterr()
    assert sends.main(["status"]) == 0
    out = capsys.readouterr().out
    rows = {line.split()[0]: line for line in out.splitlines() if line.startswith("  ") and line.split()[0] in
            ("WJ", "DM", "PC", "XY", "LA")}
    assert "first full draft" in out and "diffs for WJ" in out
    assert re.search(r"WJ\s+Willem Jespers\s+WJ1: 1 of 1 open\s+not back", rows["WJ"]), rows["WJ"]
    assert re.search(r"DM\s+David L\. Mobley\s+not back\s+-", rows["DM"]), rows["DM"]
    assert "never sent" in rows["PC"] and "never sent" in rows["XY"]
    assert "LA" not in rows, "the lead author is not a recipient"

    st = json.loads((capsys.readouterr(), sends.main(["status", "--json"]), capsys.readouterr().out)[2])
    assert st["grid"]["WJ"][s1["id"]]["rounds"][0]["round"] == "WJ1"
    assert st["people"]["WJ"]["email"] == "wj@example.org"


def test_round_send_prefers_the_send_to_that_reviewer():
    a = {"id": "2026-01-01", "commit": "a" * 40, "date": "2026-01-01", "to": ["DM"]}
    b = {"id": "2026-01-02", "commit": "a" * 40, "date": "2026-01-02", "to": ["WJ"]}
    c = {"id": "2026-02-01", "commit": "a" * 40, "date": "2026-02-01", "to": ["WJ"]}
    rnd = {"sent": "aaaaaaa", "initials": "WJ", "received": "2026-01-20"}
    assert sends.round_send(rnd, [a, b, c])["id"] == "2026-01-02"
    assert sends.round_send({**rnd, "initials": "DM"}, [a, b, c])["id"] == "2026-01-01"
    assert sends.round_send({**rnd, "sent": "bbbbbbb"}, [a, b, c]) is None
    assert sends.round_send({"initials": "WJ"}, [a]) is None
    assert sends.round_send({**rnd, "send_id": c["id"]}, [a, b, c]) is c


def test_recipients_and_people(paper):
    assert sends.parse_recipients(["wj, DM", "XY wj"]) == ["WJ", "DM", "XY"]
    for bad in (["Willem"], ["W1"], [""]):
        with pytest.raises(SystemExit):
            sends.parse_recipients(bad)
    from scriptorium import config
    people = sends.coauthors(config.load(), paper, paper / "manuscript.qmd")
    assert people["WJ"] == {"name": "Willem Jespers", "email": "wj@example.org", "author": 2}
    assert people["XY"]["name"] == "Xavier Young" and people["LA"]["author"] == 1
    assert sends.paper_slug(paper) == "my-paper"


def test_send_window_preview_and_receipt(paper, fake_tex):
    from scriptorium import server
    assert send("--to", "WJ,DM") == 0
    first = registry(paper)[0]
    edit_and_commit(paper, "more top compounds", "many more top compounds")
    request = {"recipients": [{"initials": "DM", "diff": False}, {"initials": "WJ", "diff": True}],
               "formats": ["pdf"], "share": False, "note": "Revised figures"}
    plan = server.sends_preview(request)
    assert [r["since"] for r in plan["recipients"]] == [None, first["id"]]
    assert plan["recipients"][1]["tag"] == first["tag"]
    assert len(registry(paper)) == 1
    receipt = server.sends_run({**request, "allow_dirty": False, "token": plan["token"]})
    assert receipt["entry"]["to"] == ["DM", "WJ"]
    assert list(receipt["entry"]["diffs"]) == ["WJ"]
    assert Path(receipt["folder"], receipt["entry"]["pdf"]).is_file()
    assert git(paper, "rev-parse", "HEAD") == receipt["record_commit"]
    person = next(p for p in server.sends_status({})["people"] if p["initials"] == "WJ")
    assert person["last"]["note"] == "Revised figures" and person["rounds"] == []


def test_send_window_dirty_stamp_and_stale_preview(paper, fake_tex):
    from scriptorium import server
    request = {"recipients": [{"initials": "WJ", "diff": True}], "formats": ["pdf"], "share": False, "note": ""}
    source = paper / "sections/_intro.qmd"
    source.write_text(INTRO + "Edit one.")
    plan = server.sends_preview(request)
    assert plan["changes"] == ["sections/_intro.qmd"]
    with pytest.raises(SystemExit, match="uncommitted changes"):
        server.sends_run({**request, "allow_dirty": False, "token": plan["token"]})
    source.write_text(INTRO + "Edit two.")
    with pytest.raises(SystemExit, match="Preview this version again"):
        server.sends_run({**request, "allow_dirty": True, "token": plan["token"]})
    assert not (paper / "reviews/sends.json").exists()
    plan = server.sends_preview(request)
    receipt = server.sends_run({**request, "allow_dirty": True, "token": plan["token"]})
    assert receipt["entry"]["dirty"] and receipt["entry"]["tag"] is None


def test_send_window_add_coauthor_and_sign_in_gate(paper, monkeypatch):
    from scriptorium import server, gdocs
    person = {"initials": "AS", "name": 'Ada "Anne" Smith', "email": "ada@example.org"}
    assert server.sends_add_coauthor(person) == person
    with pytest.raises(SystemExit, match="already belongs"):
        server.sends_add_coauthor(person)
    assert any(p["name"] == person["name"] for p in server.sends_status({})["people"])
    monkeypatch.setattr(gdocs, "status", lambda: {"signed_in": False})
    with pytest.raises(SystemExit, match="Sign in"):
        server.sends_preview({"recipients": [{"initials": "AS", "diff": False}], "formats": ["pdf", "gdoc"]})


def test_who_has_what_uses_recorded_round_and_includes_ledger_only_coauthors(paper, fake_tex):
    from scriptorium import server
    assert send("--to", "WJ") == 0
    sent = registry(paper)[0]
    for ini, name, sid in [("WJ", "Willem Jespers", sent["id"]), ("AR", "Anne Ross", None)]:
        rd = paper / "reviews" / f"round-{ini}"
        rd.mkdir()
        (rd / "comments.json").write_text(json.dumps({"schema": 2, "round": {
            "prefix": ini + "1", "reviewer": name, "received": TODAY, "send_id": sid, "source": "pdf",
            "initials": ini, "round": 1}, "comments": []}))
    people = {p["initials"]: p for p in server.sends_status({})["people"]}
    assert people["WJ"]["rounds"][0]["round"] == "WJ1"
    assert people["WJ"]["last"]["tag"] == sent["tag"]
    assert people["AR"]["name"] == "Anne Ross"
    assert people["AR"]["last"] is None and people["AR"]["unmatched"][0]["round"] == "AR1"
