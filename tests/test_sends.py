"""`scriptorium send`, `status` and `diff --for/--since`, with Quarto and latexdiff
replaced by stand-ins that write small real PDFs. What is tested is the bookkeeping:
the registry, tags, the record commit, which earlier version each recipient's diff
is built against, the dirty check, the status grid, and intake --from on a sent
copy. Needs git; tests/test_sends_e2e.py runs the real thing."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from datetime import date
from pathlib import Path

import pymupdf
import pytest

from scriptorium import review, sends, texdiff
from scriptorium.project import walk_includes

pytestmark = pytest.mark.skipif(not shutil.which("git"), reason="needs git")
TODAY = date.today().isoformat()

AUTHORS = """\
author:
  - name: Lead Author
  - name: Willem Jespers
    email: wj@example.org
  - name: David L. Mobley
  - name: Pat Coauthor
"""
INTRO = "# Introduction {#sec-intro}\n\nAdaptive selection recovers more top compounds than legacy selection.\n" \
        "The advantage grows as the recovery window widens.\n"


def git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture
def paper(tmp_path, monkeypatch) -> Path:
    for k, v in (("GIT_AUTHOR_NAME", "Lead Author"), ("GIT_AUTHOR_EMAIL", "lead@example.org"),
                 ("GIT_COMMITTER_NAME", "Lead Author"), ("GIT_COMMITTER_EMAIL", "lead@example.org")):
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("SCRIPTORIUM_REVIEWS_DIR", raising=False)
    repo = tmp_path / "my-paper"
    (repo / "sections" / "si").mkdir(parents=True)
    (repo / "_quarto.yml").write_text("project:\n  output-dir: _output\nmetadata-files:\n  - _authors.yml\n")
    (repo / "_authors.yml").write_text(AUTHORS)
    (repo / "scriptorium.toml").write_text('root = "manuscript.qmd"\nreviews_dir = "reviews"\n\n'
                                           '[coauthors.XY]\nname = "Xavier Young"\n')
    (repo / "manuscript.qmd").write_text("---\ntitle: T\n---\n\n{{< include sections/_intro.qmd >}}\n")
    (repo / "sections" / "_intro.qmd").write_text(INTRO)
    (repo / "SI.qmd").write_text("---\ntitle: SI\n---\n\n{{< include sections/si/_extra.qmd >}}\n")
    (repo / "sections" / "si" / "_extra.qmd").write_text("# Extra methods\n\nThe warmup scores a random sample.\n")
    (repo / ".gitignore").write_text("_output/\n.scriptorium/\n/*.tex\n")
    git(repo, "init", "-q", "-b", "main")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "draft 1")
    monkeypatch.chdir(repo)
    return repo


def prose(doc: Path) -> list[str]:
    lines = []
    for f in walk_includes(doc, resolve=True):
        text = re.sub(r"^---\n.*?\n---\n", "", f.read_text(), flags=re.S)
        lines += [ln for ln in text.splitlines() if ln.strip() and not ln.startswith("{{<")]
    return lines


@pytest.fixture
def fake_tex(monkeypatch) -> list[dict]:
    """Quarto and latexdiff stand-ins. A render writes <stem>.tex (the document's
    prose) and a one-page PDF of it; a diff records its old and new .tex."""
    builds: list[dict] = []

    def render(repo, root, extra=(), python=None):
        repo, root = Path(repo), Path(root)
        lines = prose(root)
        tex = repo / f"{root.stem}.tex"
        tex.write_text("\\begin{document}\n" + "\n".join(lines) + "\n\\end{document}\n")
        out = repo / "_output"
        out.mkdir(exist_ok=True)
        doc = pymupdf.open()
        page = doc.new_page()
        page.insert_textbox(pymupdf.Rect(72, 72, 540, 760), "\n".join(lines), fontsize=11, fontname="helv")
        doc.set_toc([[1, lines[0].lstrip("# ").split(" {")[0], 1]])
        doc.save(out / f"{root.stem}.pdf")
        return tex, "lualatex"

    def build(old, new, compile_dir, out_dir, engine="lualatex", stamp=None, lineno=True, name="diff"):
        builds.append({"old": Path(old).read_text(), "new": Path(new).read_text(), "old_path": Path(old),
                       "stamp": stamp, "name": name})
        doc = pymupdf.open()
        doc.new_page().insert_text((72, 72), f"diff {name}: {stamp}", fontsize=9)
        Path(out_dir).mkdir(parents=True, exist_ok=True)
        doc.save(Path(out_dir) / f"{name}.pdf")
        return {"added": 2, "deleted": 1, "tex_errors": []}

    monkeypatch.setattr(texdiff, "render", render)
    monkeypatch.setattr(texdiff, "build", build)
    monkeypatch.setattr(texdiff, "which", lambda tool, env: f"/usr/bin/{tool}")
    return builds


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
    si_for_dm = next(b for b in fake_tex if b["name"] == "diff-SI" and first["dir"] in str(b["old_path"]))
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
            assert Path(repo).name == "worktree" and "--no-execute" in extra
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
