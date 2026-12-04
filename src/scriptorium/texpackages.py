"""Install missing TeX files into the app's writable TeX Live installation."""

from __future__ import annotations

import errno
import os
import re
import shutil
import subprocess
import sys
import time
from collections.abc import Callable
from contextvars import ContextVar
from pathlib import Path

# The server binds this per request. CLI users receive the same messages on stderr.
progress = ContextVar("tex_progress", default=None)
SETUP = "Scriptorium › Setup… can use the bundled LaTeX."


def owned() -> bool:
    return bool(os.environ.get("SCRIPTORIUM_TEX_BIN")) and os.environ.get("SCRIPTORIUM_TEX_OWNED") == "1"


def selected_tool(tool: str, env: dict) -> str | None:
    path = Path(env["SCRIPTORIUM_TEX_BIN"]) / tool
    if os.name == "nt":
        # Also works on Python 3.11, whose which() skips PATHEXT for absolute paths.
        for extension in env.get("PATHEXT", ".COM;.EXE;.BAT;.CMD").split(";"):
            if found := shutil.which(str(path) + extension):
                return found
        return None
    return shutil.which(str(path))


def _say(message: str) -> None:
    print(message, file=sys.stderr, flush=True)
    if notify := progress.get():
        notify(message)


def _package(listing: str, filename: str) -> str | None:
    package = None
    for line in listing.splitlines():
        if header := re.fullmatch(r"([a-zA-Z0-9][a-zA-Z0-9_.+-]*):", line):
            package = header[1]
        elif package and line.strip().endswith("/" + filename):
            return package
    return None


def install_file(filename: str, env: dict, present: Callable[[], bool] | None = None) -> None:
    if not owned() or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.+-]*", filename):
        raise SystemExit(f"Missing LaTeX file {filename}. {SETUP}")
    folder = Path(env["SCRIPTORIUM_TEX_BIN"])
    tlmgr = selected_tool("tlmgr", env)
    kpse = selected_tool("kpsewhich", env)
    if not tlmgr or not kpse:
        raise SystemExit(f"The bundled LaTeX at {folder} needs tlmgr and kpsewhich. Open Scriptorium › Setup….")

    def run(*cmd: str):
        return subprocess.run(cmd, env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, errors="replace", timeout=180)

    def installed() -> bool:
        if present is not None:
            return present()
        result = run(kpse, filename)
        return result.returncode == 0 and bool(result.stdout.strip())

    def manage(*args: str) -> subprocess.CompletedProcess:
        result = run(tlmgr, *args)
        if result.returncode:
            detail = (result.stderr or result.stdout).strip()[-1000:]
            raise SystemExit(f"Could not install the LaTeX file {filename}. Check your network connection "
                             f"and retry. tlmgr {args[0]} failed: {detail}")
        return result

    try:
        # An OS-backed lock shared by all paper windows and CLI processes. Closing
        # the file (including after a crash) releases it. Keep its inode in place.
        with (folder / ".scriptorium-install.lock").open("a+b") as lock:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                # LK_LOCK gives up after ten seconds, less than a package download.
                while True:
                    try:
                        msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                        break
                    except OSError as exc:
                        if exc.errno != errno.EACCES:
                            raise
                        time.sleep(0.2)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX)
            if installed():
                return
            _say(f"Finding the LaTeX package for {filename}…")
            search = manage("search", "--global", "--file", "/" + filename)
            pkg = _package(search.stdout, filename)
            if not pkg:
                raise SystemExit(f"TeX Live could not find a package providing {filename}. "
                                 f"Check your network connection and repository. {search.stderr.strip()[-1000:]}")
            _say(f"Installing LaTeX package {pkg}…")
            install = manage("install", pkg)
            # tlmgr can exit zero even when every package download failed.
            if not installed():
                detail = (install.stderr or install.stdout).strip()[-1000:]
                raise SystemExit(f"Could not install {pkg}. The bundled LaTeX still needs {filename}. "
                                 f"Check your network connection and retry. {detail}")
    except subprocess.TimeoutExpired:
        raise SystemExit(f"Timed out installing {filename}. Check your network connection and retry.") from None
    except OSError as exc:
        raise SystemExit(f"Could not install {filename} into the bundled LaTeX: {exc}") from None
