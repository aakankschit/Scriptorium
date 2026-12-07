"""App-owned tools and package repairs, using a private TeX Live stand-in."""

import json
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from scriptorium import doctor, pyenv, scaffold, server, texdiff, texpackages

APP = Path(__file__).resolve().parents[1] / "app"


def program(folder, name, source):
    script = folder / (name + ".py")
    script.write_text(source, encoding="utf-8")
    wrapper = folder / (name + ".cmd" if os.name == "nt" else name)
    if os.name == "nt":
        wrapper.write_text(f'@"{sys.executable}" "{script}" %*\n')
    else:
        wrapper.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}" "$@"\n')
        wrapper.chmod(0o755)
    return wrapper


def test_tool_resolution(tmp_path, monkeypatch):
    tex = tmp_path / "tex"
    tex.mkdir()
    user = program(tmp_path, "lualatex", "")
    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.setattr(texdiff, "TEX_GLOBS", [str(tex)])
    monkeypatch.setattr(pyenv, "CONDA_ROOTS", [str(tmp_path)])
    (tmp_path / "bin").mkdir()
    conda = program(tmp_path / "bin", "conda", "")
    monkeypatch.setenv("SCRIPTORIUM_NO_SYSTEM_TOOLS", "1")
    monkeypatch.delenv("SCRIPTORIUM_TEX_BIN", raising=False)
    assert texdiff.tex_env()["PATH"] == str(tmp_path)
    assert Path(texdiff.which("lualatex", texdiff.tex_env())) == user
    monkeypatch.setenv("SCRIPTORIUM_TEX_BIN", str(tex))
    assert texdiff.which("lualatex", texdiff.tex_env()) is None
    selected = program(tex, "lualatex", "")
    assert Path(texdiff.which("lualatex", texdiff.tex_env())) == selected
    assert texdiff.quarto_env()["PATH"].split(os.pathsep)[0] == str(tex)
    assert "latex-auto-install:false" in texdiff.quarto_tex_args()
    env = {"PATH": str(tmp_path), "SCRIPTORIUM_NO_SYSTEM_TOOLS": "1"}
    assert pyenv.find_conda(env) is None
    assert pyenv.find_conda({**env, "SCRIPTORIUM_CONDA": str(conda)})["path"] == str(conda)


@pytest.fixture
def owned_tex(tmp_path, monkeypatch):
    monkeypatch.setenv("SCRIPTORIUM_TEX_BIN", str(tmp_path))
    monkeypatch.setenv("SCRIPTORIUM_TEX_OWNED", "1")
    monkeypatch.setenv("PATH", str(tmp_path))
    program(tmp_path, "kpsewhich", """
from pathlib import Path
import sys
file = Path(__file__).with_name(sys.argv[1])
if file.exists():
    print(file)
""")
    program(tmp_path, "tlmgr", """
from pathlib import Path
import sys, time
folder = Path(__file__).parent
with (folder/'commands').open('a') as log:
    print(' '.join(sys.argv[1:]), file=log)
if (folder/'offline').exists():
    sys.exit('repository unreachable')
if sys.argv[1] == 'search':
    print('unrelated:\\n path/file.sty.old\\nactual-package:\\n path/file.sty')
elif sys.argv[1:] == ['install','actual-package']:
    time.sleep(0.1)
    if not (folder/'partial').exists():
        (folder/'file.sty').touch()
else:
    sys.exit('unexpected arguments')
""")
    return tmp_path


def test_install_locked_and_rechecked(owned_tex):
    env = texdiff.tex_env()
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda _: texpackages.install_file("file.sty", env), range(2)))
    assert (owned_tex / "commands").read_text().splitlines() == [
        "search --global --file /file.sty", "install actual-package"]


def test_install_network_error_and_user_owned(owned_tex, monkeypatch):
    env = texdiff.tex_env()
    (owned_tex / "offline").touch()
    with pytest.raises(SystemExit, match="network connection.*repository unreachable"):
        texpackages.install_file("file.sty", env)
    monkeypatch.delenv("SCRIPTORIUM_TEX_OWNED")
    with pytest.raises(SystemExit, match="Setup…"):
        texpackages.install_file("file.sty", env)
    assert len((owned_tex / "commands").read_text().splitlines()) == 1


def test_install_checks_file_even_when_tlmgr_exits_zero(owned_tex):
    (owned_tex / "partial").touch()
    with pytest.raises(SystemExit, match="Could not install actual-package.*network connection"):
        texpackages.install_file("file.sty", texdiff.tex_env())


def test_server_reports_install_progress(owned_tex):
    import io
    stream = io.StringIO()
    rpc = server.Server(stream)
    rpc.run(123, lambda _: texpackages.install_file("file.sty", texdiff.tex_env()), {}, False)
    messages = [json.loads(line) for line in stream.getvalue().splitlines()]
    assert [m["params"]["message"] for m in messages if m.get("method") == "progress"] == [
        "Finding the LaTeX package for file.sty…", "Installing LaTeX package actual-package…"]
    assert messages[-1]["id"] == 123 and "result" in messages[-1]


def test_failed_diff_even_if_tex_left_a_pdf(owned_tex):
    program(owned_tex, "latexdiff", r'''print(r"\documentclass{article}\begin{document}x\end{document}")''')
    program(owned_tex, "lualatex", """
from pathlib import Path
import sys
Path('_mk_reviewdiff.pdf').touch()
sys.exit('unrecoverable error')
""")
    with pytest.raises(SystemExit, match="unrecoverable error"):
        texdiff.build(owned_tex / "old.tex", owned_tex / "new.tex", owned_tex, owned_tex)
    assert not (owned_tex / "diff.pdf").exists()


def test_bundled_template_ignores_enclosing_checkout(tmp_path, monkeypatch):
    monkeypatch.setattr(scaffold, "__file__", str(tmp_path / "app/vendor/python/site-packages/scriptorium/scaffold.py"))
    (tmp_path / ".git").mkdir()
    (tmp_path / "copier.yml").touch()
    monkeypatch.delenv("SCRIPTORIUM_TEMPLATE", raising=False)
    monkeypatch.setenv("SCRIPTORIUM_TOOLCHAIN", str(Path(sys.executable).resolve().parent.parent))
    assert scaffold.template_source(None) == (str(scaffold.TEMPLATE_BUNDLE), "v" + scaffold.__version__)


def test_doctor_bundled_and_user_tools(tmp_path, monkeypatch):
    tools = tmp_path / "tools"
    tools.mkdir()
    monkeypatch.setenv("SCRIPTORIUM_TOOLCHAIN", str(tools))
    monkeypatch.setenv("SCRIPTORIUM_TEX_BIN", str(tmp_path))
    monkeypatch.setenv("SCRIPTORIUM_TEX_OWNED", "1")
    monkeypatch.setattr(doctor.shutil, "which", lambda tool, **kw: {
        "git": str(tools / "git"), "uv": str(tmp_path / "uv")}.get(tool))
    monkeypatch.setattr(texdiff, "which", lambda tool, env: str(tmp_path / tool))
    rep = doctor.run_system_checks(doctor.Report(quiet=True))
    text = "\n".join(row["text"] for row in rep.items)
    assert "backend Python: your own" in text
    assert "git found: bundled" in text and "uv found: your own" in text
    assert "lualatex found for PDF rendering: bundled" in text and "git-lfs not found" in text
    assert "brew" not in text and "winget" not in text


@pytest.mark.parametrize("command", ["venv", "sync"])
def test_deferred_paper_setup_respects_python_version(tmp_path, monkeypatch, command):
    monkeypatch.setenv("SCRIPTORIUM_BUNDLED_PYTHON", "/Bundle Folder/python")
    if command == "sync":
        (tmp_path / "pyproject.toml").touch()
    uv = {"uv": "/Bundle Folder/uv"}
    version = tmp_path / ".python-version"
    version.write_text("3.13\n")
    assert pyenv._make_env(tmp_path, [], uv)["run"] == [
        [uv["uv"], command, "--python", "/Bundle Folder/python", "--no-python-downloads"]
    ]
    version.write_text("3.14\n")
    assert pyenv._make_env(tmp_path, [], uv)["run"] == [[uv["uv"], command]]


def test_gh_is_pinned_from_the_official_release_for_each_platform():
    pins = json.loads((APP / "toolchain.json").read_text(encoding="utf-8"))["platforms"]
    names = {"darwin-arm64": "macOS_arm64.zip", "win32-x64": "windows_amd64.zip"}
    assert set(pins) == set(names)
    for platform, pin in ((p, pins[p]["gh"]) for p in names):
        version = pin["version"].removeprefix("v")
        assert pin["url"] == f"https://github.com/cli/cli/releases/download/v{version}/gh_{version}_{names[platform]}"
        assert re.fullmatch(r"[0-9a-f]{64}", pin["sha256"])
    assert pins["darwin-arm64"]["gh"]["version"] == pins["win32-x64"]["gh"]["version"]


def test_gh_is_staged_checked_and_carried_in_the_notices():
    scripts = APP / "scripts"
    fetch = (scripts / "fetch-toolchain.mjs").read_text(encoding="utf-8")
    assert "'gh/bin/gh.exe'" in fetch and "'gh/bin/gh'" in fetch
    assert '"gh"' in (scripts / "toolchain-notices.py").read_text(encoding="utf-8")
    assert "gh/bin" in (scripts / "check-installed.py").read_text(encoding="utf-8")
