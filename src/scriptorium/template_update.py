"""Preview a Copier merge against a disposable copy of the paper's current files."""

from __future__ import annotations

import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from . import history, scaffold, versions


@dataclass
class Plan:
    repo: Path
    tree: str
    buffer_blobs: dict[str, set[str]]
    revision: str
    files: list[str]
    token: str
    starting_version: str | None

    def matches(self, current: str) -> bool:
        if not self.buffer_blobs:
            return self.tree == current
        before = history._entries(self.repo, self.tree)
        after = history._entries(self.repo, current)
        for path, blobs in self.buffer_blobs.items():
            mode, _ = before.pop(path)
            saved_mode, saved_blob = after.pop(path, (None, None))
            if saved_mode != mode or saved_blob not in blobs:
                return False
        return before == after

    def check_paths(self, current: str) -> None:
        for path in self.files:
            if os.path.lexists(self.repo / path) and not history.git(self.repo, "--literal-pathspecs", "ls-tree", current, "--", path):
                raise SystemExit(f"Move the ignored file {path} before updating. The template would replace it.")


# Each server serves one paper. Its work lock serializes preview and apply.
_pending: Plan | None = None


def merge(repo: Path, revision: str | None, starting_version: str | None) -> None:
    cmd = [sys.executable, "-I", "-B", "-m", "scriptorium", "update", "--defaults", "--quiet"]
    if starting_version:
        cmd.extend(["--starting-version", starting_version])
    if revision:
        cmd.extend(["--vcs-ref", revision])
    run = subprocess.run(cmd, cwd=repo, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True, errors="replace")
    if run.returncode:
        raise SystemExit("The template could not be merged with this paper, so check the starting version and preview again.")


def changes(repo: Path) -> dict:
    rows = history.git(repo, "status", "--porcelain=v1", "-z", "--no-renames", "-uall").split("\0")
    files = [r[3:] for r in rows if r]
    conflicts = [r[3:] for r in rows if r[:2] in {"DD", "AU", "UD", "UA", "DU", "AA", "UU"}]
    return {"files": files, "conflicts": conflicts}


def preview(repo: Path, buffers: dict[str, str], starting_version: str | None = None, original: bool = False) -> dict:
    global _pending
    _pending = None
    answers = scaffold.read_answers(repo)
    if not original:
        bundle = scaffold.TEMPLATE_BUNDLE
        tags = scaffold.git_quiet(repo, "bundle", "list-heads", str(bundle))
        versions = sorted(re.findall(r"refs/tags/(v[0-9.]+)$", tags.stdout, re.M),
                          key=lambda v: tuple(map(int, v[1:].split("."))), reverse=True)
        if not versions:
            raise SystemExit("This copy of Scriptorium is missing its paper templates, so reinstall the app and try again.")
        if starting_version and starting_version not in versions:
            raise SystemExit("Choose an available starting version and preview again.")
        if not starting_version and (answers.get("_src_path") != scaffold.SHIPPED_SOURCE or answers.get("_commit") not in versions):
            old = str(answers.get("_commit", "")).split("-")[0]
            guess = next((v for v in versions if v.lstrip("v") == old.lstrip("v")), None)
            if not guess and re.fullmatch(r"[0-9a-f]{7,40}", old):
                matches = [tag for tag, sha in re.findall(r"refs/scriptorium/(v[0-9.]+)/([0-9a-f]+)$", tags.stdout, re.M)
                           if sha.startswith(old)]
                if len(matches) == 1:
                    guess = matches[0]
            try:
                original_source = scaffold.update_source(repo)
            except ValueError:
                original_source = None
            return {"versions": versions, "suggested": guess, "original": bool(original_source and original_source != str(bundle))}
    if not history.available(repo)["head"]:
        raise SystemExit("Save a first version of this paper in History, then try the template update again.")
    tree, skipped = history._snapshot(repo)
    if skipped:
        raise SystemExit("These files are too large for the backup version. Track or ignore them first: " + ", ".join(skipped))
    with tempfile.TemporaryDirectory(prefix="scriptorium-template-") as temp:
        copy = Path(temp) / repo.name
        history.git(repo, "clone", "--quiet", "--shared", "--no-checkout", str(repo), str(copy))
        history.git(copy, "read-tree", "--reset", "-u", tree)
        buffer_blobs = {}
        if buffers:
            entries = history._entries(repo, tree)
            for path, content in buffers.items():
                if entries.get(path, (None,))[0] not in ("100644", "100755") or not isinstance(content, str):
                    raise SystemExit(f"Save {path} before previewing the template update.")
                data = content.encode("utf-8")
                (copy / path).write_bytes(data)
                # The editor previews text before Save All writes it. Both native line
                # endings represent that text, even in papers with autocrlf disabled.
                # Apply the original paper's Git clean filters to each representation.
                lf = data.replace(b"\r\n", b"\n")
                buffer_blobs[path] = {
                    history.git(repo, "hash-object", "--path", path, "--stdin", input=value)
                    for value in {data, lf, lf.replace(b"\n", b"\r\n")}
                }
        history.git(copy, "-c", "user.name=Scriptorium", "-c", "user.email=preview@localhost",
                    "-c", "commit.gpgsign=false", "-c", f"core.hooksPath={os.devnull}", "commit", "--allow-empty", "-qam", "Template preview")
        merge(copy, None, starting_version)
        result = changes(copy)
        # The copy began with a Git tree. Any ignored file here was created by Copier.
        ignored = history.git(copy, "ls-files", "-z", "--others", "--ignored", "--exclude-standard")
        result["files"].extend(p for p in ignored.split("\0") if p)
        plan = Plan(repo, tree, buffer_blobs, str(scaffold.read_answers(copy)["_commit"]),
                    result["files"], uuid4().hex, starting_version)
        plan.check_paths(tree)
        _pending = plan
        return {**result, "token": plan.token}


def apply(repo: Path, token: str) -> dict:
    global _pending
    plan = _pending
    if not plan or plan.repo != repo or plan.token != token:
        raise SystemExit("Preview the template update again before applying it.")
    _pending = None
    history._require(repo)
    current, skipped = history._snapshot(repo)
    if skipped or not plan.matches(current):
        raise SystemExit("The paper changed since the preview. Preview the update again.")
    plan.check_paths(current)
    if history.git(repo, "rev-parse", "--verify", "HEAD^{tree}", check=False) != current:
        versions.save(repo, "Before updating the paper template")
    version = history.git(repo, "rev-parse", "--short", "HEAD")
    if history.git(repo, "rev-parse", "HEAD^{tree}") != current:
        raise SystemExit("The saved version differs from the preview. Preview the update again.")
    try:
        merge(repo, plan.revision, plan.starting_version)
    except SystemExit as e:
        raise SystemExit(f"Update stopped. Your version before the update is {version}. {e}") from None
    return {"files": plan.files, "conflicts": changes(repo)["conflicts"], "version": version}
