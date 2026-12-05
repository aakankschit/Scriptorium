"""Versions sent to coauthors, and each coauthor's diff against what they last read.

    scriptorium send --to WJ,DM [-m "first full draft"] [--dry-run] [--no-diff]
    scriptorium send --to WJ,DM --formats pdf,docx,gdoc [--share]
    scriptorium status [--json]

`send` renders the manuscript and the SI (when there is one) from a clean commit
and joins them into one PDF, with the commit stamped in the corner of every page.
It keeps that PDF under reviews/sent/<id>_<commit>/ with each document's .tex,
records the send in reviews/sends.json, tags the commit `sent/<id>` with the
recipients, and commits the record. For each recipient who was sent an earlier
version it also builds `<paper>-<id>-diff-for-WJ.pdf`, every change since the
version *they* last read (added text blue, deleted text red in brackets).

`--formats` adds copies to comment on besides the PDF (which is always made: it
and its .tex are the record). `docx`: a Word file of each document, stamped
with the build in its document properties, for coauthors who comment and track
changes in Word. `gdoc`: a Google Doc of each document for each coauthor, their
own, in the paper's Drive folder, with their diff PDF beside it; `--share`
shares them with each coauthor as a commenter (who can comment and suggest
edits), and Google emails them the links. Either comes back through
`scriptorium intake` (the Word files, or `--gdoc --from WJ`).

The kept .tex files are the baselines of every later diff. They are kept rather
than rendered again later because a newer Quarto or template reflows text into
false changes.

`status` shows each coauthor against each send: not sent, sent and not back, or
the round their comments became and how many are still open.

Coauthors are known by the initials their comment IDs use (WJ for WJ3.08). Names
come from the authors in _authors.yml, and from `[coauthors.XX]` in
scriptorium.toml for anyone else.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path

from . import __version__
from . import config as kitconfig
from . import ledger as L
from . import texdiff
from ._fs import link_file
from .project import INCLUDE_RE, output_dir, walk_includes

REGISTRY = "sends.json"
TAG_PREFIX = "sent/"
INITIALS = re.compile(r"^[A-Z]{1,4}$")  # as comment IDs use them: WJ3.08
FORMATS = ("pdf", "docx", "gdoc")
DIFF_LEGEND = ("Changes since {base}, the version {who} read: added text blue, deleted text red in [brackets]. "
               "Line numbers restart on each page.")


# ---------------------------------------------------------------------------
# The paper: its repository, documents and people
# ---------------------------------------------------------------------------

def git(repo: Path, *args: str, check: bool = True) -> str:
    r = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True,
                       encoding="utf-8" if sys.platform == "win32" else None)
    if r.returncode != 0:
        if check:
            raise SystemExit(f"git {' '.join(args)} failed: {r.stderr.strip()}")
        return ""
    return r.stdout.strip()


def reviews_path(cfg: dict, repo: Path, explicit: Path | None = None) -> Path:
    """The reviews folder, absolute: --reviews-dir (from the current folder), the
    environment, or the config's reviews_dir (from the repository root)."""
    env = os.environ.get("SCRIPTORIUM_REVIEWS_DIR") or os.environ.get("MK_REVIEWS_DIR")
    if explicit or env:
        return Path(explicit or env).expanduser().resolve()
    return (repo / (cfg.get("reviews_dir") or "reviews")).resolve()


def root_document(cfg: dict, repo: Path, explicit: str | None = None) -> Path:
    """The root .qmd, absolute: --root, the config's `root`, manuscript.qmd, or the
    top-level document with includes."""
    if explicit:
        return Path(explicit).expanduser().resolve()
    if cfg.get("root"):
        return (repo / cfg["root"]).resolve()
    if (repo / "manuscript.qmd").exists():
        return (repo / "manuscript.qmd").resolve()
    for p in sorted(repo.glob("*.qmd")):
        if not p.name.startswith("_") and INCLUDE_RE.search(p.read_text(errors="ignore", encoding="utf-8")):
            return p.resolve()
    return (repo / "manuscript.qmd").resolve()


def documents(cfg: dict, repo: Path, root: Path) -> list[Path]:
    """What a send renders, in order: the root document, then the SI (the config's
    `si`, else SI.qmd if it exists; `si = ""` for none)."""
    docs = [root]
    si = cfg.get("si")
    if si is None:
        si = "SI.qmd"
    if si:
        p = (repo / si).resolve()
        if p.exists() and p != root:
            docs.append(p)
        elif cfg.get("si"):
            print(f"warning: si = {si!r} in {kitconfig.CONFIG_NAME}, but there is no such file", file=sys.stderr)
    return docs


def title_of(doc: Path, root: Path) -> str:
    if doc == root:
        return "Manuscript"
    return "Supporting Information" if doc.stem.lower() in ("si", "supporting-information", "supplement") else doc.stem


def paper_title(repo: Path, root: Path) -> str:
    """The paper's title: the root's front matter, else _quarto.yml's, else the folder name."""
    for meta in (front_matter(root), yaml_file(repo / "_quarto.yml")):
        t = meta.get("title") or (meta.get("book") or {}).get("title") if isinstance(meta, dict) else None
        if isinstance(t, str) and t.strip():
            return re.sub(r"\s+", " ", t).strip()
    return repo.name


def front_matter(path: Path) -> dict:
    import yaml
    text = path.read_text(errors="ignore", encoding="utf-8") if path.exists() else ""
    m = re.match(r"^---\s*\n(.*?)\n---\s*$", text, re.S | re.M)
    try:
        return (yaml.safe_load(m.group(1)) if m else None) or {}
    except yaml.YAMLError:
        return {}


def yaml_file(path: Path) -> dict:
    import yaml
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else None
    except yaml.YAMLError:
        data = None
    return data if isinstance(data, dict) else {}


def author_entries(repo: Path, root: Path) -> list[dict]:
    """The paper's authors, in order, as {name, email}: from the metadata files
    _quarto.yml lists (_authors.yml in a scaffolded paper) and the root's front matter."""
    files = yaml_file(repo / "_quarto.yml").get("metadata-files") or []
    files = [files] if isinstance(files, str) else files
    out: list[dict] = []
    for meta in [*(yaml_file(repo / f) for f in files), front_matter(root)]:
        authors = meta.get("author") or meta.get("authors") or []
        for a in authors if isinstance(authors, list) else [authors]:
            name = a if isinstance(a, str) else (a or {}).get("name")
            if isinstance(name, dict):
                name = name.get("literal") or " ".join(str(name[k]) for k in ("given", "family") if name.get(k))
            if name and not any(o["name"] == name for o in out):
                out.append({"name": str(name), **({"email": a["email"]} if isinstance(a, dict) and a.get("email") else {})})
    return out


def coauthors(cfg: dict, repo: Path, root: Path) -> dict[str, dict]:
    """Everyone a version can go to, by initials: the paper's authors, then the
    `[coauthors]` table, which adds people and overrides names or initials."""
    people: dict[str, dict] = {}
    for i, a in enumerate(author_entries(repo, root)):
        people.setdefault(L.initials_of(a["name"]), {**a, "author": i + 1})
    for k, v in (cfg.get("coauthors") or {}).items():
        v = v if isinstance(v, dict) else {"name": str(v)}
        people[k.upper()] = {**people.get(k.upper(), {}), **v}
    return people


def parse_recipients(values: list[str]) -> list[str]:
    out: list[str] = []
    for v in values:
        for part in re.split(r"[,\s]+", v.strip()):
            if not part:
                continue
            ini = part.upper()
            if not INITIALS.match(ini):
                raise SystemExit(f"--to takes initials, as comment IDs use them (WJ, DM), not {part!r}")
            if ini not in out:
                out.append(ini)
    if not out:
        raise SystemExit("--to: whom is this version for? Give initials, e.g. --to WJ,DM")
    return out


def named(ini: str, people: dict) -> str:
    name = (people.get(ini) or {}).get("name")
    return f"{ini} ({name})" if name else ini


def paper_slug(repo: Path) -> str:
    answers = repo / ".copier-answers.yml"
    if answers.exists():
        m = re.search(r"^slug:\s*['\"]?([a-z0-9][a-z0-9-]*)", answers.read_text(encoding="utf-8"), re.M)
        if m:
            return m.group(1)
    return re.sub(r"[^a-z0-9]+", "-", repo.name.lower()).strip("-") or "paper"


def not_reviews(repo: Path, reviews_dir: Path) -> list[str]:
    """The pathspec that leaves the reviews folder out, when it is inside the repository."""
    try:
        rel = reviews_dir.resolve().relative_to(repo.resolve()).as_posix()
    except ValueError:
        return []
    return [f":(exclude){rel}"]


def unsent_changes(repo: Path, reviews_dir: Path, docs: list[Path]) -> list[str]:
    """What a render would show that HEAD does not have: tracked files changed since
    the last commit (the ledger under reviews/ aside, as it is not the text) and
    included sources git does not track at all."""
    r = subprocess.run(["git", "status", "--porcelain", "-z", "--untracked-files=no", "--", ".",
                        *not_reviews(repo, reviews_dir)], cwd=repo, capture_output=True, text=True,
                       encoding="utf-8" if sys.platform == "win32" else None)
    if r.returncode != 0:
        raise SystemExit(f"git status failed: {r.stderr.strip()}")
    out, entries = [], iter(r.stdout.split("\0"))
    for e in entries:
        if len(e) > 3:
            out.append(e[3:])
            if e[0] in "RC":
                next(entries, None)  # a rename's old path
    tracked = set(git(repo, "ls-files", "-z").split("\0"))
    for d in docs:
        for f in walk_includes(d, resolve=True):
            r = f.relative_to(repo).as_posix()
            if r not in tracked and f"{r} (not committed)" not in out:
                out.append(f"{r} (not committed)")
    return out


def worktree_state(repo: Path, reviews_dir: Path) -> dict[str, str]:
    """Every changed or untracked (not ignored) file outside the reviews folder, with
    a hash of its content, so a file a render rewrites shows as changed."""
    r = subprocess.run(["git", "status", "--porcelain", "-z", "--untracked-files=all", "--", ".",
                        *not_reviews(repo, reviews_dir)], cwd=repo, capture_output=True, text=True,
                       encoding="utf-8" if sys.platform == "win32" else None)
    out = {}
    for e in r.stdout.split("\0"):
        f = repo / e[3:]
        if len(e) > 3:
            out[e[3:]] = hashlib.sha256(f.read_bytes()).hexdigest() if f.is_file() else ""
    return out


def text_changed(repo: Path, old: str, new: str, reviews_dir: Path) -> bool:
    """Whether anything but the ledger differs between two commits. Recording a send
    is itself a commit, so the same text is often a different commit."""
    r = subprocess.run(["git", "diff", "--quiet", old, new, "--", ".", *not_reviews(repo, reviews_dir)], cwd=repo,
                       capture_output=True)
    return r.returncode != 0


# ---------------------------------------------------------------------------
# The registry: reviews/sends.json
# ---------------------------------------------------------------------------

def load_registry(reviews_dir: Path) -> dict:
    p = reviews_dir / REGISTRY
    data = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"schema": 1, "sends": []}
    data.setdefault("sends", [])
    return data


def save_registry(reviews_dir: Path, data: dict) -> None:
    reviews_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=reviews_dir, prefix=".sends.", suffix=".json")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=1, ensure_ascii=False)
        fh.write("\n")
    os.replace(tmp, reviews_dir / REGISTRY)


def find_send(sends: list[dict], ref: str | None) -> dict | None:
    """A send by its id (2026-11-05), its tag (sent/2026-11-05) or its commit (the
    latest send of that commit)."""
    if not ref:
        return None
    ref = ref.removeprefix("refs/tags/").removeprefix(TAG_PREFIX)
    for s in reversed(sends):
        if s["id"] == ref:
            return s
    if re.fullmatch(r"[0-9a-f]{7,40}", ref):
        for s in reversed(sends):
            if s["commit"].startswith(ref):
                return s
    return None


def last_send_to(sends: list[dict], initials: str) -> dict | None:
    return next((s for s in reversed(sends) if initials in s.get("to", [])), None)


def next_id(sends: list[dict], repo: Path, day: str) -> str:
    """Today's date, or date-2, date-3 for a later send the same day."""
    taken = {s["id"] for s in sends}
    taken |= {t.removeprefix(TAG_PREFIX) for t in git(repo, "tag", "--list", f"{TAG_PREFIX}{day}*", check=False).split()}
    if day not in taken:
        return day
    n = 2
    while f"{day}-{n}" in taken:
        n += 1
    return f"{day}-{n}"


def round_send(rnd: dict, sends: list[dict]) -> dict | None:
    """The send a round of comments came back on: the one whose commit the
    reviewer's PDF was stamped with (sent to them, on or before the comments came)."""
    if recorded := find_send(sends, rnd.get("send_id")):
        return recorded
    commit = L.sent_commit(rnd)
    if not commit:
        return None
    cands = [s for s in sends if s["commit"].startswith(commit)]
    mine = [s for s in cands if rnd.get("initials") in s.get("to", [])] or cands
    received = rnd.get("received")
    before = [s for s in mine if not received or s["date"] <= received]
    return (before or mine or [None])[-1]


# ---------------------------------------------------------------------------
# Baselines: the .tex of each document as some earlier version had it
# ---------------------------------------------------------------------------

def cache_texs(cache: Path, commit: str, texs: dict[str, Path]) -> None:
    """Keep the .tex of a clean commit's render, so a later diff against that
    commit needs no second render."""
    d = cache / commit
    d.mkdir(parents=True, exist_ok=True)
    for stem, p in texs.items():
        shutil.copy2(p, d / f"{stem}.tex")


def render_at(commit: str, docs: list[Path], repo: Path, cache: Path, cfg: dict) -> dict[str, Path]:
    """Render each document (that existed then) as of `commit`, in a temporary
    worktree, text only: cells are not run, and figures come from the current tree."""
    present = [d for d in docs if subprocess.run(["git", "cat-file", "-e", f"{commit}:{d.relative_to(repo).as_posix()}"],
                                                 cwd=repo, capture_output=True).returncode == 0]
    if not present:
        return {}
    # In a temporary folder, not the work folder: Quarto drops a project's _quarto.yml
    # for a document whose path has a folder starting with a dot (.scriptorium), and the
    # old text would then be rendered with other settings than the new, which a diff
    # shows as changes nobody made.
    old = cache.parent / "worktree"
    if old.exists():   # left by an earlier version
        git(repo, "worktree", "remove", "--force", str(old), check=False)
    git(repo, "worktree", "prune", check=False)
    holder = Path(tempfile.mkdtemp(prefix="scriptorium-worktree-")).resolve()
    wt = holder / repo.name
    if subprocess.run(["git", "worktree", "add", "--detach", str(wt), commit], cwd=repo,
                      capture_output=True).returncode:
        shutil.rmtree(holder, ignore_errors=True)
        raise SystemExit(f"could not check out {commit[:10]} into a worktree")
    out: dict[str, Path] = {}
    try:
        fig_dir = (cfg.get("figures") or {}).get("dir") or "figures"
        for d in {"figures", fig_dir}:
            if not (repo / d).is_dir():
                continue
            for f in (repo / d).rglob("*"):
                dest = wt / d / f.relative_to(repo / d)
                if f.is_file() and not dest.exists():
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    link_file(f.resolve(), dest)
        for d in present:
            print(f"  no .tex was kept for {d.name} at {commit[:10]}; rendering it again (cells not run) ...", flush=True)
            tex, _ = texdiff.render(wt, wt / d.relative_to(repo), ["--no-execute", "-M", "echo:false"],
                                    python=cfg.get("python"))
            (cache / commit).mkdir(parents=True, exist_ok=True)
            out[d.stem] = cache / commit / f"{d.stem}.tex"
            shutil.copy2(tex, out[d.stem])
    finally:
        git(repo, "worktree", "remove", "--force", str(wt), check=False)
        shutil.rmtree(holder, ignore_errors=True)
    return out


def baseline(ref: str, repo: Path, reviews_dir: Path, docs: list[Path], cache: Path, cfg: dict) -> dict:
    """The .tex of each document as of `ref` (a send id or tag, a commit, or one
    .tex file): the copies kept when it was sent, else a render cached earlier,
    else that commit rendered again now. Returns {texs, label, commit, send, notes}."""
    stems = [d.stem for d in docs]
    if ref.endswith(".tex"):
        p = Path(ref).expanduser().resolve()
        if not p.exists():
            raise SystemExit(f"no file {ref}")
        notes = [f"{p} (given)"] + (["a .tex baseline covers one document, so the SI is left out"]
                                    if len(docs) > 1 else [])
        return {"texs": {stems[0]: p}, "label": p.stem, "commit": None, "send": None, "notes": notes}
    sends = load_registry(reviews_dir)["sends"]
    send = find_send(sends, ref)
    full = send["commit"] if send else git(repo, "rev-parse", "--verify", "-q", f"{ref}^{{commit}}", check=False)
    if not full:
        raise SystemExit(f"{ref} is not a send in {REGISTRY}, a tag or a commit in this repository")
    send = send or find_send(sends, full)
    texs: dict[str, Path] = {}
    notes: list[str] = []
    if send:
        folder = reviews_dir / send["dir"]
        for stem in stems:
            info = (send.get("documents") or {}).get(stem) or {}
            p = folder / info.get("tex", f"{stem}.tex")
            if p.exists():
                texs[stem] = p
                notes.append(f"{stem}.tex kept when it was sent ({send['id']})")
    if stems[0] not in texs:  # kept by manuscript-kit, or an early scriptorium: reviews/sent/<day>_<sha>.tex
        for t in sorted((reviews_dir / "sent").glob("*.tex"), reverse=True):
            tag = t.stem.rsplit("_", 1)[-1]
            if len(tag) >= 7 and full.startswith(tag):
                texs[stems[0]] = t
                notes.append(f"{t.relative_to(reviews_dir.parent)} (kept when it was sent)")
                break
    for stem in stems:
        if stem not in texs and (cache / full / f"{stem}.tex").exists():
            texs[stem] = cache / full / f"{stem}.tex"
            notes.append(f"{stem}.tex rendered earlier from {full[:10]}")
    missing = [d for d in docs if d.stem not in texs]
    if missing:
        again = render_at(full, missing, repo, cache, cfg)
        texs.update(again)
        notes += [f"{stem}.tex rendered again now from {full[:10]} (no .tex was kept, so any Quarto or "
                  "template change since then shows as changed text too)" for stem in again]
        notes += [f"{d.name} did not exist at {full[:10]}; it is left out of the diff"
                  for d in missing if d.stem not in again]
    label = f"{send['id']} ({full[:10]})" if send else full[:10]
    return {"texs": texs, "label": label, "commit": full, "send": send, "notes": notes}


# ---------------------------------------------------------------------------
# PDFs: join, stamp, diff
# ---------------------------------------------------------------------------

def stamp_pages(doc, text: str) -> None:
    """The build stamp, small, in the bottom-left corner of every page. Intake reads
    it back to know which commit the reader saw."""
    for page in doc:
        page.insert_text((18, page.rect.height - 10), text, fontsize=5, fontname="helv", color=(0.3, 0.3, 0.3))


def join_pdfs(parts: list[tuple[Path, str]], out: Path, stamp: str | None = None) -> list[list[int]]:
    """One PDF of `parts` in order, each a top-level bookmark over its own. Returns
    each part's [first, last] page (1-based)."""
    import pymupdf
    doc = pymupdf.open()
    toc, tops, ranges = [], [], []
    for path, title in parts:
        src = pymupdf.open(path)
        start = doc.page_count
        doc.insert_pdf(src)
        sub = [e for e in src.get_toc(simple=True) if e[2] > 0]
        if len(parts) > 1:
            tops.append([1, title, start + 1])
            toc += [[1, title, start + 1]] + [[lvl + 1, t, p + start] for lvl, t, p in sub]
        else:
            toc += sub
        ranges.append([start + 1, doc.page_count])
        src.close()
    for attempt in (toc, tops):
        try:
            doc.set_toc(attempt)
            break
        except (ValueError, RuntimeError):
            continue
    if stamp:
        stamp_pages(doc, stamp)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".tmp")
    doc.save(tmp, garbage=3, deflate=True)
    doc.close()
    os.replace(tmp, out)
    return ranges


def put_legend(page, text: str) -> None:
    """A line of explanation across the top margin of the first page."""
    import pymupdf
    words = [w for w in page.get_text("words") if 0.06 * page.rect.height < w[1] < 0.94 * page.rect.height]
    left = min((w[0] for w in words), default=0.12 * page.rect.width)
    page.insert_textbox(pymupdf.Rect(left, 14, page.rect.width - left, 40), text, fontsize=6.5,
                        fontname="helv", color=(0.3, 0.3, 0.3))


def build_diff(old: dict[str, Path], new: dict[str, tuple[Path, Path]], out: Path, work: Path, titles: dict[str, str],
               engine: str = "lualatex", stamp: str | None = None, lineno: bool = True) -> dict:
    """latexdiff each document from `old` to `new` and join the results, manuscript
    first, into one PDF at `out`. `new` maps a document to (its .tex, the folder
    Quarto compiled it in, where its figures resolve). Documents missing from
    `old` are left out."""
    work.mkdir(parents=True, exist_ok=True)
    parts, done = [], []
    counts: dict = {"added": 0, "deleted": 0, "tex_errors": [], "documents": {}}
    for stem, (tex, compile_dir) in new.items():
        if stem not in old:
            continue
        c = texdiff.build(old[stem], tex, compile_dir, work, engine=engine, stamp=stamp, lineno=lineno,
                          name=f"diff-{stem}")
        parts.append((work / f"diff-{stem}.pdf", titles.get(stem, stem)))
        done.append(stem)
        counts["added"] += c["added"]
        counts["deleted"] += c["deleted"]
        counts["tex_errors"] += c["tex_errors"]
    if not parts:
        raise SystemExit("nothing to diff: no document has a baseline")
    for stem, pages in zip(done, join_pdfs(parts, out)):
        counts["documents"][stem] = pages
    return counts


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


# ---------------------------------------------------------------------------
# send
# ---------------------------------------------------------------------------

def cmd_send(a) -> int:
    result = send_version(a)
    return result if isinstance(result, int) else 0


def send_version(a, *, omit_diff=(), report=print, preview_token=None, render_in=None) -> dict | int:
    """Plan or perform one send. Both the CLI and the window use the same plan."""
    cfg = kitconfig.load()
    repo = Path(cfg["repo"])
    reviews_dir = reviews_path(cfg, repo, a.reviews_dir)
    if not git(repo, "rev-parse", "--show-toplevel", check=False):
        report("send needs the paper in git: the commit is what each later diff and intake is matched against")
        return 1
    head = git(repo, "rev-parse", "--verify", "-q", "HEAD", check=False)
    if not head:
        report("nothing is committed yet: commit the text you are sending first")
        return 1
    root = root_document(cfg, repo, a.root)
    if not root.exists():
        report(f"no root document {root.relative_to(repo) if root.is_relative_to(repo) else root}; set `root` in "
              f"{kitconfig.CONFIG_NAME} or pass --root")
        return 1
    docs = documents(cfg, repo, root)
    people = coauthors(cfg, repo, root)
    to = parse_recipients(a.to)
    formats = {f.strip().lower() for f in ",".join(a.formats or ["pdf"]).split(",") if f.strip()} | {"pdf"}
    if formats - set(FORMATS):
        report(f"unknown format {', '.join(sorted(formats - set(FORMATS)))}: --formats takes {', '.join(FORMATS)}")
        return 1
    if a.share and "gdoc" not in formats:
        report("--share shares the Google Docs: add gdoc to --formats (--formats pdf,gdoc --share)")
        return 1
    emails = None
    if a.share:
        from . import gdocs
        emails = gdocs.emails_for(to, people)   # every address known before anything is rendered or uploaded

    changes = unsent_changes(repo, reviews_dir, docs)
    if changes and not a.allow_dirty:
        report("uncommitted changes would be in the copy but not in the commit it is stamped with:")
        for c in changes[:12]:
            report(f"  {c}")
        if len(changes) > 12:
            report(f"  ... and {len(changes) - 12} more")
        report("commit them first, so the copy can be matched to its text exactly when it comes back "
              "(or pass --allow-dirty)")
        return 1
    dirty = bool(changes)

    reg = load_registry(reviews_dir)
    sends = reg["sends"]
    day = date.today().isoformat()
    sid = next_id(sends, repo, day)
    short = head[:10]
    build = short + ("+dirty" if dirty else "")
    slug = paper_slug(repo)
    dest = reviews_dir / "sent" / f"{sid}_{short}"
    pdf_name = f"{slug}-{sid}.pdf"

    bases: dict[str, dict] = {}
    plan = []
    for ini in to:
        prev = last_send_to(sends, ini)
        if prev is None:
            plan.append(f"  {named(ini, people)}: the first version they get, so no diff")
        elif not dirty and not prev.get("dirty") and not text_changed(repo, prev["commit"], head, reviews_dir):
            plan.append(f"  {named(ini, people)}: already has this text (sent {prev['id']}), so no diff")
        elif a.no_diff or ini in omit_diff:
            plan.append(f"  {named(ini, people)}: last had {prev['id']}; no diff (--no-diff)")
        else:
            bases[ini] = prev
            plan.append(f"  {named(ini, people)}: diff since {prev['id']} ({prev['short']}), the version they last had")
    unknown = [ini for ini in to if ini not in people]

    report(f"send {sid}: {build} of {', '.join(d.name for d in docs)}")
    report("\n".join(plan))
    if unknown:
        report(f"  ({', '.join(unknown)} not in _authors.yml or [coauthors] in {kitconfig.CONFIG_NAME}: "
              "add them there to show their names)")
    if "docx" in formats or "gdoc" in formats:
        report("  as Word: " + ", ".join(f"{slug}-{sid}-{d.stem}.docx" for d in docs))
    if "gdoc" in formats:
        report("  as Google Docs: one set for each of " + ", ".join(to)
              + (", shared with them as commenters" if a.share else " (not shared: --share shares them)"))
    preview = {
        "id": sid, "commit": head, "changes": changes, "pdf": pdf_name,
        "documents": [d.stem for d in docs],
        "word": [f"{slug}-{sid}-{d.stem}.docx" for d in docs] if formats & {"docx", "gdoc"} else [],
        "recipients": [{"initials": ini, "since": bases[ini]["id"] if ini in bases else None,
                        "tag": bases[ini].get("tag") if ini in bases else None,
                        "email": (emails or {}).get(ini)} for ini in to],
    }
    if a.dry_run or preview_token is not None:
        state = {}
        for change in changes:
            file = repo / change.removesuffix(" (not committed)")
            state[change] = sha256(file) if file.is_file() else None
        signature = [preview, state, sorted(formats), a.note, a.share]
        preview["token"] = hashlib.sha256(json.dumps(signature, sort_keys=True).encode()).hexdigest()
        if preview_token is not None and preview_token != preview["token"]:
            raise SystemExit("The paper or recipients changed. Preview this version again.")
    if a.dry_run:
        report(f"dry run: would write {dest.relative_to(repo)}/{pdf_name}"
              + ("" if dirty else f", tag {TAG_PREFIX}{sid}") + ", and record it in "
              f"{(reviews_dir / REGISTRY).relative_to(repo)}")
        return preview
    drive = None
    if "gdoc" in formats:
        from . import gdocs
        drive = gdocs.Drive.signed_in()   # before rendering, so a missing sign-in costs nothing
    if bases and not texdiff.latexdiff(texdiff.tex_env()):
        report(f"{texdiff.MISSING_LATEXDIFF} Pass --no-diff to send without a diff for {', '.join(bases)}.")
        return 1
    if dest.exists():
        report(f"{dest.relative_to(repo)} already exists; move it aside to send again")
        return 1

    render_repo = render_in or repo
    before = {} if render_in else worktree_state(repo, reviews_dir)
    dest.mkdir(parents=True)
    work = repo / cfg["work_dir"] / "send"
    try:
        rendered: dict[str, tuple[Path, Path, str]] = {}
        for d in docs:
            report(f"rendering {d.relative_to(repo)} ...", flush=True)
            source = render_repo / d.relative_to(repo)
            tex, engine = texdiff.render(render_repo, source, python=cfg.get("python"))
            pdf = output_dir(render_repo) / f"{d.stem}.pdf"
            if not pdf.exists():
                pdf = source.with_suffix(".pdf")
            rendered[d.stem] = (tex, pdf, engine)
            # The .tex is the baseline every later diff marks changes against.
            shutil.copy2(tex, dest / f"{d.stem}.tex")
        titles = {d.stem: title_of(d, root) for d in docs}
        docx: dict[str, str] = {}
        if formats & {"docx", "gdoc"}:
            from . import wordfile
            for d in docs:
                report(f"rendering {d.relative_to(repo)} as Word ...", flush=True)
                made = texdiff.render_docx(render_repo, render_repo / d.relative_to(repo), python=cfg.get("python"))
                docx[d.stem] = f"{slug}-{sid}-{d.stem}.docx"
                shutil.copy2(made, dest / docx[d.stem])
                wordfile.stamp(dest / docx[d.stem], {"build": build, "send": sid, "document": d.stem,
                                                     "for": ",".join(to)})
        stamp = f"scriptorium build {build} {day} for {', '.join(to)}"
        ranges = join_pdfs([(rendered[d.stem][1], titles[d.stem]) for d in docs], dest / pdf_name, stamp=stamp)

        diffs: dict[str, dict] = {}
        by_base: dict[str, list[str]] = {}
        for ini, prev in bases.items():
            by_base.setdefault(prev["id"], []).append(ini)
        engine = rendered[docs[0].stem][2]
        for prev_id, inis in by_base.items():
            prev = find_send(sends, prev_id)
            b = baseline(prev_id, repo, reviews_dir, docs, repo / cfg["work_dir"] / "tex", cfg)
            for n in b["notes"]:
                report(f"  baseline: {n}")
            first = dest / f"{slug}-{sid}-diff-for-{inis[0]}.pdf"
            report(f"diff for {', '.join(inis)} since {prev_id} ...", flush=True)
            counts = build_diff(b["texs"], {stem: (r[0], r[0].parent) for stem, r in rendered.items()}, first,
                                work, titles, engine=engine, lineno=True,
                                stamp=f"scriptorium build {build} {day} diff from {prev['short']} for {', '.join(inis)}")
            import pymupdf
            doc = pymupdf.open(first)
            put_legend(doc[0], DIFF_LEGEND.format(base=f"{prev_id} ({prev['short']})", who="you last"))
            doc.save(str(first) + ".tmp", garbage=3, deflate=True)
            doc.close()
            os.replace(str(first) + ".tmp", first)
            for e in counts["tex_errors"][:3]:
                report(f"  TeX: {e}")
            for ini in inis:
                name = f"{slug}-{sid}-diff-for-{ini}.pdf"
                if ini != inis[0]:
                    shutil.copy2(first, dest / name)
                diffs[ini] = {"since": prev_id, "commit": prev["commit"], "pdf": name,
                              "added": counts["added"], "deleted": counts["deleted"]}
        gdoc_rec = None
        if drive is not None:
            report("uploading to Google Drive ...", flush=True)
            gdoc_rec = gdocs.send_docs(drive, reg, reviews_dir, paper_title(repo, root), sid, to, emails, dest,
                                       docx, titles, diffs, a.note)
    except BaseException:
        shutil.rmtree(dest, ignore_errors=True)
        raise

    entry = {
        "id": sid, "tag": None, "date": day, "commit": head, "short": short, "dirty": dirty,
        "to": to, "names": {ini: people[ini]["name"] for ini in to if (people.get(ini) or {}).get("name")},
        "note": a.note or "", "dir": dest.relative_to(reviews_dir).as_posix(), "pdf": pdf_name,
        "documents": {d.stem: {"source": d.relative_to(repo).as_posix(), "tex": f"{d.stem}.tex",
                               "pages": pages, **({"docx": docx[d.stem]} if d.stem in docx else {})}
                      for d, pages in zip(docs, ranges)},
        "formats": [f for f in FORMATS if f in formats],
        "diffs": diffs,
        "sha256": {p.name: sha256(p) for p in sorted(dest.iterdir()) if p.is_file()},
        "tool": f"scriptorium {__version__}",
    }
    if dirty:
        report("  not tagged: the copy has uncommitted edits, so no commit holds its text")
    else:
        tag = f"{TAG_PREFIX}{sid}"
        who = ", ".join(named(ini, people) for ini in to)
        msg = f"Sent to {who}\n\n" + (f"{a.note}\n\n" if a.note else "") + \
              f"Files: {dest.relative_to(repo).as_posix()}/ (scriptorium send)"
        r = subprocess.run(["git", "tag", "-a", tag, "-m", msg, head], cwd=repo, capture_output=True, text=True)
        if r.returncode == 0:
            entry["tag"] = tag
        else:
            report(f"  could not tag {short} {tag}: {r.stderr.strip()}")
    if gdoc_rec:
        entry["gdocs"] = gdoc_rec
    sends.append(entry)
    save_registry(reviews_dir, reg)

    committed = False
    if not a.no_commit:
        paths = [(reviews_dir / REGISTRY).relative_to(repo).as_posix(), dest.relative_to(repo).as_posix()]
        add = subprocess.run(["git", "add", "--", *paths], cwd=repo, capture_output=True, text=True)
        if add.returncode == 0:
            r = subprocess.run(["git", "commit", "-q", "-m", f"Send {sid} to {', '.join(to)}", "--", *paths],
                               cwd=repo, capture_output=True, text=True)
            committed = r.returncode == 0
            if not committed:
                report(f"  could not commit the record: {(r.stderr or r.stdout).strip()}")
        else:
            report(f"  could not add the record to git: {add.stderr.strip()}")

    rel = dest.relative_to(repo).as_posix()
    report(f"\nsent {sid}" + (f" (tag {entry['tag']})" if entry["tag"] else "") + f": {rel}/")
    report(f"  {pdf_name}  for {', '.join(to)}" + (f" ({len(docs)} documents, {ranges[-1][1]} pages)" if len(docs) > 1
                                                    else f" ({ranges[-1][1]} pages)"))
    for ini, d in diffs.items():
        report(f"  {d['pdf']}  for {ini}: {d['added']} additions, {d['deleted']} deletions since {d['since']}")
    for name in docx.values():
        report(f"  {name}  (Word; comments and tracked changes come back with `scriptorium intake`)")
    if gdoc_rec:
        report(f"  Google Docs for {', '.join(gdoc_rec)}" + ("" if a.share else "; not shared yet")
              + f": `scriptorium intake --gdoc --from {to[0]}` reads their comments back")
    if committed:
        report("  recorded and committed" + ("; `git push --follow-tags` shares the tag" if entry["tag"] else ""))
    else:
        report(f"  recorded in {REGISTRY}; commit {rel}/ and {REGISTRY} yourself")
    after = [] if render_in else sorted(p for p, h in worktree_state(repo, reviews_dir).items() if before.get(p) != h)
    if after:
        report("  rendering wrote files the commit does not have (" + ", ".join(after[:4])
              + (f", and {len(after) - 4} more" if len(after) > 4 else "")
              + "): figure exports, most likely. Commit them: they are what this copy shows")
    return {"entry": entry, "folder": str(dest), "record_commit": git(repo, "rev-parse", "HEAD") if committed else None,
            "render_changes": after}


# ---------------------------------------------------------------------------
# status
# ---------------------------------------------------------------------------

def gather(cfg: dict, repo: Path, reviews_dir: Path, root: Path) -> dict:
    sends = load_registry(reviews_dir)["sends"]
    people = coauthors(cfg, repo, root)
    grid: dict[str, dict[str, dict]] = {}
    order: list[str] = []

    def row(ini: str) -> dict[str, dict]:
        if ini not in grid:
            grid[ini] = {}
            order.append(ini)
        return grid[ini]

    for s in sends:
        for ini in s.get("to", []):
            row(ini)[s["id"]] = {"sent": True, "rounds": []}
    unmatched = []
    for rd in L.rounds(reviews_dir):
        data = L.load(rd)
        rnd = data["round"]
        live = [c for c in data["comments"] if c["status"] != "duplicate"]
        ini = rnd["initials"]
        row(ini)
        people.setdefault(ini, {"name": rnd.get("reviewer") or ini})
        summary = {"initials": ini, "round": rnd["prefix"], "dir": rd.name, "received": rnd.get("received"), "comments": len(live),
                   "open": sum(c["status"] not in L.CLOSED for c in live)}
        s = round_send(rnd, sends)
        if s is None:
            unmatched.append(summary)
            continue
        row(ini).setdefault(s["id"], {"sent": ini in s.get("to", []), "rounds": []})
        grid[ini][s["id"]]["rounds"].append(summary)
    for ini, p in people.items():  # coauthors nothing has gone to yet (the lead author aside)
        if p.get("author") != 1 and ini not in grid:
            row(ini)
    return {"sends": sends, "people": {ini: people.get(ini, {}) for ini in order},
            "grid": {ini: grid[ini] for ini in order}, "unmatched": unmatched}


def cell_text(c: dict | None) -> str:
    if not c:
        return "-"
    if not c["rounds"]:
        return "not back"
    return "; ".join(f"{r['round']}: {r['open']} of {r['comments']} open" if r["open"] else
                     f"{r['round']}: done ({r['comments']})" for r in c["rounds"])


def cmd_status(a) -> int:
    cfg = kitconfig.load()
    repo = Path(cfg["repo"])
    reviews_dir = reviews_path(cfg, repo, a.reviews_dir)
    st = gather(cfg, repo, reviews_dir, root_document(cfg, repo, a.root))
    if a.json:
        print(json.dumps(st, indent=1, ensure_ascii=False))
        return 0
    sends = st["sends"]
    rel = os.path.relpath(reviews_dir / REGISTRY)
    if not sends:
        print(f"nothing sent yet ({rel} has no sends). `scriptorium send --to WJ` sends the first version.")
    else:
        print(f"sent ({rel}):")
        for s in sends:
            extra = f"  diffs for {', '.join(s['diffs'])}" if s.get("diffs") else ""
            note = f"  {s['note']}" if s.get("note") else ""
            print(f"  {s['id']:<13} {s['short']}{'+dirty' if s.get('dirty') else '':<6}  to {', '.join(s['to'])}"
                  f"{extra}{note}")
    if st["grid"]:
        shown = sends[-6:]
        labels = {ini: f"{ini}  {(st['people'].get(ini) or {}).get('name', '')}".rstrip() for ini in st["grid"]}
        lw = max(len(v) for v in labels.values()) + 2
        cells = {ini: [cell_text(st["grid"][ini].get(s["id"])) for s in shown] for ini in st["grid"]}
        widths = [max([len(s["id"])] + [len(cells[ini][k]) for ini in cells]) + 2 for k, s in enumerate(shown)]
        print()
        print(" " * (lw + 2) + "".join(s["id"].ljust(w) for s, w in zip(shown, widths)).rstrip())
        for ini in st["grid"]:
            line = "".join(c.ljust(w) for c, w in zip(cells[ini], widths)) if shown else "never sent"
            if shown and not st["grid"][ini]:
                line = "never sent"
            print(f"  {labels[ini].ljust(lw)}{line}".rstrip())
        if len(sends) > len(shown):
            print(f"  (the last {len(shown)} of {len(sends)} sends; --json has them all)")
    if st["unmatched"]:
        print("\nrounds not matched to a send (no stamp, or sent before sends were recorded):")
        for r in st["unmatched"]:
            print(f"  {r['round']}  {r['dir']}  {r['open']} of {r['comments']} open")
    return 0


def main(argv: list[str] | None = None, prog: str | None = None) -> int:
    ap = argparse.ArgumentParser(prog=prog, description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--reviews-dir", type=Path, help="default: reviews_dir in scriptorium.toml")
    ap.add_argument("--root", help="the root .qmd (default: manuscript.qmd, or the one with includes)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("send", help="stamp, tag and record a version for coauthors, with a diff for each")
    p.add_argument("--to", action="append", required=True, metavar="WJ,DM",
                   help="recipients, by the initials their comment IDs use (repeatable)")
    p.add_argument("-m", "--note", help="what this version is, for the tag and `status`")
    p.add_argument("-n", "--dry-run", action="store_true", help="say what would be sent and diffed, then stop")
    p.add_argument("--no-diff", action="store_true", help="no per-recipient diffs")
    p.add_argument("--no-commit", action="store_true", help="record the send but leave committing it to you")
    p.add_argument("--allow-dirty", action="store_true", help="send uncommitted edits (stamped +dirty, not tagged)")
    p.add_argument("--formats", action="append", metavar="pdf,docx,gdoc",
                   help="copies to comment on besides the PDF: docx (Word), gdoc (a Google Doc for each coauthor)")
    p.add_argument("--share", action="store_true",
                   help="share each coauthor's Google Docs with them (as commenter); Google emails them")
    p.set_defaults(fn=cmd_send)
    p = sub.add_parser("status", help="who was sent which version, and whose comments are back")
    p.add_argument("--json", action="store_true")
    p.set_defaults(fn=cmd_status)
    a = ap.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    raise SystemExit(main())
