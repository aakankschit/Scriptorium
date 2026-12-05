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
                git(tmp, "init", "-q", "--bare", "-b", "template")
                objects = git(root, "rev-parse", "--path-format=absolute", "--git-path", "objects")
                env = dict(os.environ, GIT_ALTERNATE_OBJECT_DIRECTORIES=objects,
                           GIT_AUTHOR_NAME="Scriptorium", GIT_COMMITTER_NAME="Scriptorium",
                           GIT_AUTHOR_EMAIL="template@localhost", GIT_COMMITTER_EMAIL="template@localhost")
                # Use a private index and object store so building from a working
                # tree includes the files actually going into the wheel, without
                # staging anything in the developer's checkout.
                data_path = "src/scriptorium/data"
                index_env = dict(env, GIT_INDEX_FILE=str(tmp / "source.index"),
                                 GIT_OBJECT_DIRECTORY=str(tmp / "objects"))
                git(root, "read-tree", "HEAD", env=index_env)
                git(root, "add", "-A", "--", data_path, env=index_env)
                current_tree = git(root, "write-tree", "--prefix=" + data_path + "/", env=index_env)
                releases = [(tag, tag, git(root, "rev-parse", tag + ":" + data_path)) for tag in tags]
                if current not in tags:
                    releases.append((current, "HEAD", current_tree))
                elif git(root, "rev-parse", current + ":" + data_path) != current_tree:
                    raise RuntimeError("Give changed template data a new Scriptorium release version.")
                parent = []
                for tag, ref, tree in releases:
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
