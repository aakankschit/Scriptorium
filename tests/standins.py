"""Stand-ins for the Python environments a paper can use, for tests that must not
touch the real ones or the network: a venv with made-up packages, a matplotlib that
draws without being matplotlib, and a conda that lists what it is told to.

Also a command, for the desktop app's end-to-end tests:

    python tests/standins.py venv DIR [--uv] [--with matplotlib,ipykernel]
    python tests/standins.py conda ROOT NAME[=pkg,pkg] ...     (prints the conda program's path)
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import stat
import sys
import venv
from pathlib import Path

ENV_PYTHON = "Scripts/python.exe" if os.name == "nt" else "bin/python"

# A matplotlib small enough to read: figures are numbered, anything may be called on
# them or their axes, and savefig writes a real PNG (a white page with a blue rising line).
MATPLOTLIB_INIT = '''\
__version__ = "0.0-standin"
rcParams = {}
def use(backend, **kwargs):
    pass
'''
MATPLOTLIB_PYPLOT = '''\
import struct, zlib

_figures = {}
rcParams = {}


class _Anything:
    """Axes, lines, legends: whatever is asked of them is accepted."""
    def __getattr__(self, name):
        return lambda *args, **kwargs: _Anything()
    def __iter__(self):
        return iter(())


def _png(path, width=360, height=220):
    rows = []
    for y in range(height):
        row = bytearray(b"\\xff" * (width * 3))
        for x in range(30, width - 20):
            line = height - 30 - (x - 30) * (height - 60) // (width - 50)
            if abs(y - line) < 2 or y == height - 30:
                row[x * 3:x * 3 + 3] = b"\\x2f\\x6f\\xde"
        if 30 <= y <= height - 30:
            row[30 * 3:30 * 3 + 3] = b"\\x2f\\x6f\\xde"
        rows.append(b"\\x00" + bytes(row))
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xffffffff)
    with open(path, "wb") as fh:
        fh.write(b"\\x89PNG\\r\\n\\x1a\\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
                 + chunk(b"IDAT", zlib.compress(b"".join(rows))) + chunk(b"IEND", b""))


class Figure(_Anything):
    def __init__(self, number):
        self.number = number
    def savefig(self, path, **kwargs):
        _png(str(path))


def figure(num=None, **kwargs):
    num = num or max(_figures, default=0) + 1
    return _figures.setdefault(num, Figure(num))


def subplots(*args, **kwargs):
    return figure(), _Anything()


def get_fignums():
    return sorted(_figures)


def close(which=None):
    _figures.clear()


def __getattr__(name):
    return lambda *args, **kwargs: _Anything()
'''


def site_packages(env: Path) -> Path:
    if os.name == "nt":
        return env / "Lib" / "site-packages"
    return next((env / "lib").glob("python3*/site-packages"))


def add_package(env: Path, name: str) -> None:
    """Make `name` importable in the environment: the stand-in matplotlib, or an empty package."""
    module = name.replace("-", "_")
    module = {"pyyaml": "yaml"}.get(name, module)
    folder = site_packages(env) / module
    folder.mkdir(parents=True, exist_ok=True)
    if module == "matplotlib":
        (folder / "__init__.py").write_text(MATPLOTLIB_INIT)
        (folder / "pyplot.py").write_text(MATPLOTLIB_PYPLOT)
    else:
        (folder / "__init__.py").write_text("")


def make_venv(env: Path, uv: bool = False, packages: tuple[str, ...] | list[str] = ()) -> Path:
    """A real venv of this interpreter, without pip (nothing is downloaded). With `uv`
    it carries the line uv writes into pyvenv.cfg. Returns its interpreter."""
    venv.EnvBuilder(with_pip=False, symlinks=os.name != "nt").create(env)
    if uv:
        with open(env / "pyvenv.cfg", "a") as fh:
            fh.write("uv = 0.9.12\n")
    for name in packages:
        add_package(env, name)
    return env / ENV_PYTHON


def make_system_python(exe: Path, packages: Path | None = None) -> None:
    """Run a base Python from the test's PATH, isolated from its real packages."""
    if os.name != "nt":
        base = make_venv(exe.parent / "base")
        exe.write_text(f'#!/bin/sh\nexec {shlex.quote(str(base))} "$@"\n', encoding="utf-8", newline="\n")
        exe.chmod(0o755)
        return
    base = Path(sys.base_prefix)
    original = Path(sys._base_executable)
    shutil.copy2(original, exe)
    for folder in {base, original.parent}:
        for dll in (*folder.glob("python*.dll"), *folder.glob("vcruntime*.dll")):
            shutil.copy2(dll, exe.parent / dll.name)
    version = f"python{sys.version_info.major}{sys.version_info.minor}"
    paths = [base / f"{version}.zip", base / "Lib", base / "DLLs"]
    if packages:
        paths.append(packages)
    (exe.parent / f"{version}._pth").write_text(
        "\n".join(map(str, paths)) + "\nimport site\n", encoding="utf-8")


CONDA = '''\
#!/bin/sh
# A stand-in for conda: it answers `conda env list --json` from the file beside it,
# and writes down anything else it is asked, so a test can see it was not run to install.
here="$(cd "$(dirname "$0")" && pwd)"
if [ "$1" = "env" ] && [ "$2" = "list" ]; then
  if [ -f "$here/fail" ]; then echo "conda: broken" >&2; exit 1; fi
  cat "$here/envs.json"
else
  echo "$@" >> "$here/asked.txt"
fi
'''
WINDOWS_CONDA = r"""@echo off
if "%~1"=="env" if "%~2"=="list" (
  if exist "%~dp0fail" (
    echo conda: broken 1>&2
    exit /b 1
  )
  type "%~dp0envs.json"
  exit /b 0
)
echo %*>>"%~dp0asked.txt"
"""


def make_conda(root: Path, envs: dict[str, tuple[str, ...] | list[str]], version: str = "3.11.9") -> Path:
    """A folder laid out like a conda install: `condabin/conda` (the stand-in), its own
    base, and one environment under envs/ for each name, with the packages named. Each
    environment is a venv underneath, so that it runs and has its own packages, with the
    conda-meta/ records that make it conda's. Returns the conda program."""
    (root / "conda-meta").mkdir(parents=True, exist_ok=True)
    (root / "condabin").mkdir(exist_ok=True)
    prefixes = [root]
    for name, packages in envs.items():
        prefix = root / "envs" / name
        make_venv(prefix, packages=packages)
        (prefix / "conda-meta").mkdir(exist_ok=True)
        (prefix / "conda-meta" / f"python-{version}-h0000000_0_cpython.json").write_text("{}")
        (prefix / "conda-meta" / "history").write_text("")
        prefixes.append(prefix)
    (root / "condabin" / "envs.json").write_text(json.dumps({"envs": [str(p) for p in prefixes]}))
    conda = root / "condabin" / ("conda.bat" if os.name == "nt" else "conda")
    conda.write_text(WINDOWS_CONDA if os.name == "nt" else CONDA, encoding="ascii")
    if os.name != "nt":
        conda.chmod(conda.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return conda


def main(argv: list[str]) -> int:
    kind, target, rest = argv[0], Path(argv[1]), argv[2:]
    if kind == "venv":
        packages = next((a.split(",") for i, a in enumerate(rest) if i and rest[i - 1] == "--with"), [])
        print(make_venv(target, uv="--uv" in rest, packages=[p for p in packages if p]))
    elif kind == "conda":
        envs = {}
        for spec in rest:
            name, _, packages = spec.partition("=")
            envs[name] = [p for p in packages.split(",") if p]
        print(make_conda(target, envs))
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
