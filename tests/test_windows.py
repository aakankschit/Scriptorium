"""Exercise the Windows branches even when the test runner is on POSIX."""

import errno
import os
import stat
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from scriptorium import _fs, agents, checks, config, doctor, gdocs, pyenv, texdiff, versions
from scriptorium._fs import rel_posix, unlink_or_rmtree


def windows_platform(monkeypatch, module):
    monkeypatch.setattr(module, "sys", SimpleNamespace(
        platform="win32", prefix=sys.prefix, base_prefix=sys.base_prefix,
    ))


def deny_symlinks(monkeypatch):
    def denied(*args, **kwargs):
        raise PermissionError(errno.EPERM, "cannot create this link")

    monkeypatch.setattr(type(Path()), "symlink_to", denied)
    return denied


@pytest.mark.parametrize("method", ["hardlink", "copy"])
def test_windows_file_fallback_and_cleanup(tmp_path, monkeypatch, method):
    denied = deny_symlinks(monkeypatch)
    monkeypatch.setattr(_fs, "os", SimpleNamespace(name="nt", link=os.link if method == "hardlink" else denied))
    src, dst = tmp_path / "source", tmp_path / "destination"
    src.write_bytes(b"keep me")
    assert _fs.link_entry(src, dst) == method
    assert dst.read_bytes() == src.read_bytes()
    assert dst.samefile(src) == (method == "hardlink")
    _fs.unlink_or_rmtree(dst)
    _fs.unlink_or_rmtree(dst)
    assert not dst.exists() and src.read_bytes() == b"keep me"


def test_windows_directory_copy_fallback_and_cleanup(tmp_path, monkeypatch):
    denied = deny_symlinks(monkeypatch)
    create = Mock(side_effect=denied)
    monkeypatch.setitem(sys.modules, "_winapi", SimpleNamespace(CreateJunction=create))
    monkeypatch.setattr(_fs, "os", SimpleNamespace(name="nt"))
    src, dst = tmp_path / "source folder", tmp_path / "destination folder"
    src.mkdir()
    (src / "keep.txt").write_bytes(b"keep me")
    assert _fs.link_entry(src, dst) == "copy"
    create.assert_called_once_with(str(src), str(dst))
    assert (dst / "keep.txt").read_bytes() == b"keep me"
    _fs.unlink_or_rmtree(dst)
    assert not dst.exists() and (src / "keep.txt").read_bytes() == b"keep me"


def test_windows_junction_fallback_and_cleanup(tmp_path, monkeypatch):
    src, dst = tmp_path / "source folder", tmp_path / "destination folder"
    src.mkdir()
    (src / "keep.txt").write_bytes(b"keep me")
    if os.name == "nt":
        from _winapi import CreateJunction

        create = Mock(wraps=CreateJunction)
    else:
        create = Mock()

    deny_symlinks(monkeypatch)
    monkeypatch.setitem(sys.modules, "_winapi", SimpleNamespace(CreateJunction=create))
    monkeypatch.setattr(_fs, "os", SimpleNamespace(name="nt"))
    assert _fs.link_dir(src, dst) == "junction"
    create.assert_called_once_with(str(src), str(dst))
    if os.name == "nt":
        assert _fs.is_link_or_junction(dst) and (dst / "keep.txt").read_bytes() == b"keep me"
        _fs.unlink_or_rmtree(dst)
    else:
        # A junction must be removed with rmdir even when it reports as a directory.
        junction = Mock(spec=["is_junction", "is_symlink", "is_dir", "rmdir", "unlink"])
        junction.is_junction.return_value = True
        junction.is_symlink.return_value = False
        assert _fs.is_link_or_junction(junction)
        _fs.unlink_or_rmtree(junction)
        junction.rmdir.assert_called_once_with()
        junction.unlink.assert_not_called()
        junction.is_dir.assert_not_called()
    assert not dst.exists() and (src / "keep.txt").read_bytes() == b"keep me"


@pytest.mark.parametrize("taskkill_works", [True, False])
def test_windows_stop_kills_the_process_tree(monkeypatch, taskkill_works):
    monkeypatch.setattr(versions, "os", SimpleNamespace(name="nt"))
    proc = Mock(pid=1234)
    proc.poll.return_value = 1 if taskkill_works else None
    run = Mock(side_effect=None if taskkill_works else FileNotFoundError())
    monkeypatch.setattr(versions.subprocess, "run", run)
    versions._stop(proc)
    run.assert_called_once_with(["taskkill", "/PID", "1234", "/T", "/F"], capture_output=True)
    proc.communicate.assert_called_once_with(timeout=5)
    assert proc.terminate.call_count == int(not taskkill_works)


def test_windows_call_creates_a_process_group(tmp_path, monkeypatch):
    monkeypatch.setattr(versions, "os", SimpleNamespace(name="nt", environ={}))
    monkeypatch.setattr(versions.subprocess, "CREATE_NEW_PROCESS_GROUP", 512, raising=False)
    popen = Mock()
    popen.return_value.communicate.return_value = (b"out", b"")
    monkeypatch.setattr(versions.subprocess, "Popen", popen)
    assert versions._call(tmp_path, "--version", timeout=1).stdout == b"out"
    assert popen.call_args.kwargs["creationflags"] == 512
    assert "start_new_session" not in popen.call_args.kwargs


def test_windows_tex_paths_expand_environment_and_glob(tmp_path, monkeypatch):
    monkeypatch.delenv("SCRIPTORIUM_NO_SYSTEM_TOOLS", raising=False)
    monkeypatch.delenv("SCRIPTORIUM_TEX_BIN", raising=False)
    windows_platform(monkeypatch, texdiff)
    roaming, local = tmp_path / "Roaming App Data", tmp_path / "Local App Data"
    monkeypatch.setenv("APPDATA", str(roaming))
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    tinytex = roaming / "TinyTeX/bin/windows"
    miktex = local / "Programs/MiKTeX/miktex/bin/x64"
    texlive = tmp_path / "texlive/2026/bin/windows"
    for folder in (tinytex, miktex, texlive):
        folder.mkdir(parents=True)
    monkeypatch.setattr(texdiff, "TEX_GLOBS", [
        str(tmp_path / "missing" / "*" / "bin"),
        str(tmp_path / "texlive" / "*" / "bin" / "windows"),
    ])
    path = texdiff.tex_env()["PATH"].split(os.pathsep)
    assert path.index(str(texlive)) < path.index(str(tinytex)) < path.index(str(miktex))


@pytest.mark.parametrize("variable,install,program,tool", [
    ("LOCALAPPDATA", "miniforge3", "condabin/conda.bat", "conda"),
    ("ProgramData", "anaconda3", "Scripts/conda.exe", "conda"),
    ("USERPROFILE", "miniconda3", "Library/bin/micromamba.exe", "micromamba"),
    ("LOCALAPPDATA", "mambaforge", "condabin/mamba.bat", "mamba"),
])
def test_windows_conda_install_discovery(tmp_path, monkeypatch, variable, install, program, tool):
    windows_platform(monkeypatch, pyenv)
    monkeypatch.setattr(pyenv, "CONDA_ROOTS", ())
    monkeypatch.setattr(pyenv.shutil, "which", lambda *args, **kwargs: None)
    for name in ("LOCALAPPDATA", "ProgramData", "USERPROFILE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(variable, str(tmp_path))
    root = tmp_path / install
    (root / "conda-meta").mkdir(parents=True)
    exe = root / program
    exe.parent.mkdir(parents=True)
    exe.touch(mode=0o755)
    found = pyenv.find_conda({})
    assert found == {"path": str(exe), "name": tool}
    assert pyenv._conda_root(found) == root


@pytest.mark.parametrize("platform,available,configured", [
    ("win32", "Scripts/python.exe", "bin/python"),
    ("darwin", "bin/python", "Scripts/python.exe"),
])
def test_cross_platform_interpreter(tmp_path, monkeypatch, platform, available, configured):
    windows_platform(monkeypatch, pyenv)
    pyenv.sys.platform = platform
    prefix = tmp_path / ".venv"
    exe = prefix / available
    assert pyenv.interpreter(prefix) == exe
    assert pyenv.resolve(tmp_path, f".venv/{configured}")["python"] == str(prefix / configured)
    exe.parent.mkdir(parents=True)
    exe.touch(mode=0o755)
    assert pyenv.resolve(tmp_path, f".venv/{configured}")["python"] == str(prefix / configured)
    (prefix / "pyvenv.cfg").touch()
    assert pyenv.resolve(tmp_path, f".venv/{configured}")["python"] == str(exe)
    assert pyenv.resolve(tmp_path, "uv")["python"] == str(exe)
    exact = prefix / configured
    exact.parent.mkdir()
    exact.touch(mode=0o755)
    assert pyenv.resolve(tmp_path, f".venv/{configured}")["python"] == str(exact)
    assert pyenv.interpreter(prefix) == exe


def test_windows_doctor_hints(monkeypatch):
    windows_platform(monkeypatch, doctor)
    monkeypatch.setattr(doctor.shutil, "which", lambda *args, **kwargs: None)
    report = doctor.run_system_checks(doctor.Report(quiet=True))
    text = "\n".join(item["text"] for item in report.items)
    for hint in ("winget install Posit.Quarto", "quarto install tinytex --update-path", "MiKTeX",
                 r"%APPDATA%\TinyTeX\bin\windows\tlmgr.bat install latexdiff", "winget install astral-sh.uv",
                 "winget install Git.Git", "winget install GitHub.GitLFS", "git lfs install",
                 "winget install oschwartz10612.Poppler"):
        assert hint in text


def test_windows_configuration_locations(tmp_path, monkeypatch):
    windows_platform(monkeypatch, config)
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path / "home"))
    monkeypatch.delenv("SCRIPTORIUM_CONFIG_DIR", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    assert config.config_dir() == gdocs.config_dir() == tmp_path / "roaming" / "scriptorium"
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert config.config_dir() == gdocs.config_dir() == tmp_path / "xdg" / "scriptorium"
    monkeypatch.setenv("SCRIPTORIUM_CONFIG_DIR", str(tmp_path / "explicit"))
    assert config.config_dir() == gdocs.config_dir() == tmp_path / "explicit"
    for key in ("APPDATA", "XDG_CONFIG_HOME", "SCRIPTORIUM_CONFIG_DIR"):
        monkeypatch.delenv(key)
    assert config.config_dir() == gdocs.config_dir() == tmp_path / "home" / ".config" / "scriptorium"


@pytest.mark.parametrize(("path", "expected"), [
    (r"sections\_intro.qmd", "sections/_intro.qmd"),
    ("", ""),
    (r".\sections\unused/../si\_extra.qmd", "sections/si/_extra.qmd"),
    (Path("sections") / "si" / "_extra.qmd", "sections/si/_extra.qmd"),
])
def test_rel_posix(path, expected):
    assert rel_posix(path) == expected


def test_unlink_or_rmtree_removes_readonly_files(tmp_path):
    tree = tmp_path / "remote.git"
    obj = tree / "objects" / "ab" / "cdef"
    obj.parent.mkdir(parents=True)
    obj.write_bytes(b"git object")
    obj.chmod(stat.S_IREAD)

    unlink_or_rmtree(tree)

    assert not tree.exists()


@pytest.mark.parametrize(("command", "extension"), [("python3", ".exe"), ("uv", ".cmd")])
def test_which_keeps_the_case_of_the_directory_entry(tmp_path, monkeypatch, command, extension):
    target = tmp_path / "underlying-program"
    target.touch()
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    program = bin_dir / (command + extension)
    if os.name == "nt":
        program.touch()  # Creating Windows symlinks may require Developer Mode.
    else:
        program.symlink_to(target)
    monkeypatch.setattr(pyenv, "os", SimpleNamespace(name="nt", path=os.path, listdir=os.listdir, curdir=os.curdir))

    def which(cmd, *, path):
        assert (cmd, path) == (command, str(bin_dir))
        return str(bin_dir / (command + extension.upper()))

    monkeypatch.setattr(pyenv.shutil, "which", which)
    assert pyenv._which(command, path=str(bin_dir)) == str(program)


def test_windows_agents_and_checks_appdata_and_crlf(tmp_path, monkeypatch):
    windows_platform(monkeypatch, config)
    monkeypatch.delenv("SCRIPTORIUM_CONFIG_DIR", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("APPDATA", str(tmp_path / "Roaming"))
    assert config.personal_agents_dir() == tmp_path / "Roaming" / "scriptorium" / "agents"
    assert config.personal_rules_dir() == tmp_path / "Roaming" / "scriptorium" / "rules"

    # Personal custom agent and ruleset written with Windows CRLF line endings
    config.personal_rules_dir().mkdir(parents=True)
    (config.personal_rules_dir() / "win-rule.md").write_bytes(
        b"---\r\nname: Windows Rule\r\nbanned_phrases:\r\n  - delve\r\n---\r\n\r\nKeep it concise.\r\n"
    )
    config.personal_agents_dir().mkdir(parents=True)
    (config.personal_agents_dir() / "win-agent.md").write_bytes(
        b"---\r\nname: Windows Agent\r\naccess: read-only\r\nrules:\r\n  - win-rule\r\nchecks:\r\n  - ai_tells\r\n  - one_sentence_per_line\r\n---\r\n\r\nAudit only.\r\n"
    )

    paper = tmp_path / "paper"
    (paper / "sections").mkdir(parents=True)
    (paper / "scriptorium.toml").write_text('root = "manuscript.qmd"\n', encoding="utf-8")
    (paper / "manuscript.qmd").write_bytes(b"---\r\ntitle: Win\r\n---\r\n\r\n{{< include sections/_intro.qmd >}}\r\n")
    (paper / "sections" / "_intro.qmd").write_bytes(
        b"First sentence. Second sentence.\r\nWe delve into catalysis.\r\n"
    )

    compiled = agents.compile_agent("win-agent", paper)
    assert compiled["access"] == "read-only"
    assert "Keep it concise." in compiled["instructions"]

    report = checks.run_checks(agent="win-agent", start=paper)
    assert report["ok"] is False
    assert report["counts"] == {"ai_tells": 1, "one_sentence_per_line": 1}
    assert all(f["file"] == "sections/_intro.qmd" for f in report["findings"])
