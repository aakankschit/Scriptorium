"""Filesystem and paper path helpers shared across platforms."""

from __future__ import annotations

import os
import posixpath
import shutil
import stat
import sys
from pathlib import Path


def rel_posix(path: str | Path) -> str:
    """Normalize a paper-relative path to forward slashes."""
    text = str(path)
    return posixpath.normpath(text.replace("\\", "/")) if text else ""


def _is_junction(path: Path) -> bool:
    if hasattr(path, "is_junction"):
        return path.is_junction()
    if os.name == "nt":
        # Path.is_junction was added in Python 3.12.
        try:
            return getattr(path.lstat(), "st_reparse_tag", None) == stat.IO_REPARSE_TAG_MOUNT_POINT
        except (FileNotFoundError, NotADirectoryError):
            pass
    return False


def is_link_or_junction(path: Path) -> bool:
    return path.is_symlink() or _is_junction(path)


def _remove_readonly(func, path, exc):
    if (not isinstance(exc, PermissionError) or func not in (os.unlink, os.rmdir)
            or is_link_or_junction(Path(path))):
        raise exc
    os.chmod(path, stat.S_IWRITE)
    func(path)


def unlink_or_rmtree(path: Path) -> None:
    """Remove an entry without following links or junctions. Missing entries are fine."""
    if _is_junction(path):
        path.rmdir()
    elif path.is_symlink():
        path.unlink()
    elif path.is_dir():
        if os.name != "nt":
            shutil.rmtree(path)
        elif sys.version_info >= (3, 12):
            shutil.rmtree(path, onexc=_remove_readonly)
        else:
            shutil.rmtree(path, onerror=lambda func, entry, info: _remove_readonly(func, entry, info[1]))
    else:
        path.unlink(missing_ok=True)


def link_file(src: Path, dst: Path) -> str:
    if os.name != "nt":
        dst.symlink_to(src)
        return "symlink"
    try:
        dst.symlink_to(src)
        return "symlink"
    except OSError:
        try:
            os.link(src.resolve(), dst)
            return "hardlink"
        except OSError:
            shutil.copy2(src, dst)
            return "copy"


def link_dir(src: Path, dst: Path) -> str:
    if os.name != "nt":
        dst.symlink_to(src, target_is_directory=True)
        return "symlink"
    try:
        dst.symlink_to(src, target_is_directory=True)
        return "symlink"
    except OSError:
        pass
    try:
        from _winapi import CreateJunction

        CreateJunction(str(src), str(dst))
        return "junction"
    except (ImportError, OSError):
        shutil.copytree(src, dst, symlinks=False)
        return "copy"


def link_entry(src: Path, dst: Path) -> str:
    return link_dir(src, dst) if src.is_dir() else link_file(src, dst)
