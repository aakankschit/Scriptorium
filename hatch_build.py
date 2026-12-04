"""Pack just the template data trees at Scriptorium releases, including their tags."""
import os
import re
import subprocess
import tempfile
from pathlib import Path

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class CustomBuildHook(BuildHookInterface):
    def initialize(self, version, build_data):
        root = Path(self.root)
        rel = "src/scriptorium/template.bundle"
        bundle = root / rel
        if (root / ".git").exists():
            with tempfile.TemporaryDirectory(dir=bundle.parent) as work:
                tmp = Path(work)
                def git(cwd, *args, env=None):
                    return subprocess.check_output(["git", *args], cwd=cwd, env=env, text=True).strip()

                tags = [t for t in git(root, "tag", "--merged", "HEAD", "--sort=v:refname").splitlines()
                        if re.fullmatch(r"v\d+\.\d+\.\d+", t)]
                if git(root, "rev-parse", "--is-shallow-repository") == "true":
                    raise RuntimeError("Fetch the full release history before building Scriptorium.")
                current = "v" + self.metadata.version
                if current in tags and git(root, "rev-parse", current + ":src/scriptorium/data") != git(root, "rev-parse", "HEAD:src/scriptorium/data"):
                    raise RuntimeError("Give changed template data a new Scriptorium release version.")
                refs = [(tag, tag) for tag in tags]
                if current not in tags:
                    refs.append((current, "HEAD"))
                git(tmp, "init", "-q", "--bare", "-b", "template")
                objects = git(root, "rev-parse", "--path-format=absolute", "--git-path", "objects")
                env = dict(os.environ, GIT_ALTERNATE_OBJECT_DIRECTORIES=objects,
                           GIT_AUTHOR_NAME="Scriptorium", GIT_COMMITTER_NAME="Scriptorium",
                           GIT_AUTHOR_EMAIL="template@localhost", GIT_COMMITTER_EMAIL="template@localhost")
                parent = []
                for tag, ref in refs:
                    tree = git(root, "rev-parse", ref + ":src/scriptorium/data")
                    date = git(root, "log", "-1", "--format=%aI", ref)
                    env.update(GIT_AUTHOR_DATE=date, GIT_COMMITTER_DATE=date)
                    commit = git(tmp, "commit-tree", tree, *parent, "-m", tag, env=env)
                    git(tmp, "update-ref", "refs/tags/" + tag, commit, env=env)
                    source = git(root, "rev-parse", ref + "^{commit}")
                    git(tmp, "update-ref", f"refs/scriptorium/{tag}/{source}", commit, env=env)
                    parent = ["-p", commit]
                git(tmp, "update-ref", "refs/heads/template", commit, env=env)
                git(tmp, "bundle", "create", "history", "--all", env=env)
                (tmp / "history").replace(bundle)
        if not bundle.exists():
            raise RuntimeError("Build from the Git checkout or the Scriptorium source distribution.")
        # Editable installs use the file next to scaffold.py. The source distribution
        # carries it so a wheel can be built later without access to the checkout.
        if version != "editable":
            dest = rel if self.target_name == "sdist" else "scriptorium/template.bundle"
            build_data["force_include"][str(bundle)] = dest
