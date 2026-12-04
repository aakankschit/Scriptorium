"""Preview a Copier merge against a disposable copy of the paper's current files."""

from __future__ import annotations

import os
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
    revision: str
    files: list[str]
    token: str

    def check_paths(self, current: str) -> None:
        for path in self.files:
            if os.path.lexists(self.repo / path) and not history.git(self.repo, "--literal-pathspecs", "ls-tree", current, "--", path):
                raise SystemExit(f"Move the ignored file {path} before updating. The template would replace it.")


# Each server serves one paper. Its work lock serializes preview and apply.
_pending: Plan | None = None


def merge(repo: Path, revision: str | None) -> None:
    cmd = [sys.executable, "-I", "-B", "-m", "scriptorium", "update", "--defaults", "--quiet"]
    if revision:
        cmd.extend(["--vcs-ref", revision])
    run = subprocess.run(cmd, cwd=repo, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True, errors="replace")
    if run.returncode:
        details = run.stdout.strip()
        if "Traceback (most recent call last):" in details:
            reason = next((line for line in reversed(details.splitlines()) if line.strip()), "")
            details = f"Copier could not merge the template. Check the source and revision in {scaffold.ANSWERS}. {reason}"
        raise SystemExit(details or "Copier could not merge the template. Check the recorded template source.")


def changes(repo: Path) -> dict:
    rows = history.git(repo, "status", "--porcelain=v1", "-z", "--no-renames", "-uall").split("\0")
    files = [r[3:] for r in rows if r]
    conflicts = [r[3:] for r in rows if r[:2] in {"DD", "AU", "UD", "UA", "DU", "AA", "UU"}]
    return {"files": files, "conflicts": conflicts}


def preview(repo: Path, buffers: dict[str, str]) -> dict:
    global _pending
    _pending = None
    try:
        scaffold.update_source(repo)
    except ValueError as e:
        raise SystemExit(str(e)) from None
    history._require(repo)
    tree, skipped = history._snapshot(repo)
    if skipped:
        raise SystemExit("These files are too large for the backup version. Track or ignore them first: " + ", ".join(skipped))
    with tempfile.TemporaryDirectory(prefix="scriptorium-template-") as temp:
        copy = Path(temp) / repo.name
        history.git(repo, "clone", "--quiet", "--shared", "--no-checkout", str(repo), str(copy))
        history.git(copy, "read-tree", "--reset", "-u", tree)
        if buffers:
            entries = history._entries(repo, tree)
            for path, content in buffers.items():
                if entries.get(path, (None,))[0] not in ("100644", "100755") or not isinstance(content, str):
                    raise SystemExit(f"Save {path} before previewing the template update.")
                (copy / path).write_bytes(content.encode("utf-8"))
        history.git(copy, "-c", "user.name=Scriptorium", "-c", "user.email=preview@localhost",
                    "-c", "commit.gpgsign=false", "-c", f"core.hooksPath={os.devnull}", "commit", "--allow-empty", "-qam", "Template preview")
        approved = history.git(copy, "rev-parse", "HEAD^{tree}")
        merge(copy, None)
        result = changes(copy)
        # The copy began with a Git tree. Any ignored file here was created by Copier.
        ignored = history.git(copy, "ls-files", "-z", "--others", "--ignored", "--exclude-standard")
        result["files"].extend(p for p in ignored.split("\0") if p)
        plan = Plan(repo, approved, str(scaffold.read_answers(copy)["_commit"]), result["files"], uuid4().hex)
        plan.check_paths(tree)
        _pending = plan
        return {**result, "token": plan.token}


def apply(repo: Path, token: str) -> dict:
    global _pending
    plan = _pending
    if not plan or plan.repo != repo or plan.token != token:
        raise SystemExit("Preview the template update again before applying it.")
    _pending = None
    tree = plan.tree
    history._require(repo)
    current, skipped = history._snapshot(repo)
    if skipped or current != tree:
        raise SystemExit("The paper changed since the preview. Preview the update again.")
    plan.check_paths(current)
    if history.git(repo, "rev-parse", "--verify", "HEAD^{tree}", check=False) != tree:
        versions.save(repo, "Before updating the paper template")
    version = history.git(repo, "rev-parse", "--short", "HEAD")
    if history.git(repo, "rev-parse", "HEAD^{tree}") != tree:
        raise SystemExit("The saved version differs from the preview. Preview the update again.")
    try:
        merge(repo, plan.revision)
    except SystemExit as e:
        raise SystemExit(f"Update stopped. Your version before the update is {version}. {e}") from None
    return {"files": plan.files, "conflicts": changes(repo)["conflicts"], "version": version}
