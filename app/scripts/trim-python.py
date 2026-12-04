"""Prepare the private interpreter for read-only, relocated module invocation."""
import compileall
import shutil
import sys
import sysconfig
from pathlib import Path

root = Path(sys.prefix)
site = Path(sysconfig.get_path("purelib"))
docs = site / "googleapiclient/discovery_cache/documents"
assert (docs / "drive.v3.json").is_file()
for doc in docs.glob("*.json"):
    if doc.name != "drive.v3.json":
        doc.unlink()

# The backend and all its console scripts are invoked as Python modules.
scripts = Path(sysconfig.get_path("scripts"))
for script in scripts.iterdir():
    if (script.is_symlink() or script.is_file()) and script.name not in {"python", "python3", f"python3.{sys.version_info.minor}"}:
        script.unlink()
for directory in [site / "pip", *site.glob("pip-*.dist-info"), site / "numpy/tests",
                  root / "share/man", site / "onnxruntime/test"]:
    if directory.is_dir():
        shutil.rmtree(directory)
for directory in site.glob("networkx/**/tests"):
    shutil.rmtree(directory)
# Stable co_filename and checked hashes survive relocation and installer timestamps.
from py_compile import PycInvalidationMode
if not compileall.compile_dir(root, quiet=1, force=True, stripdir=str(root),
                              invalidation_mode=PycInvalidationMode.CHECKED_HASH):
    sys.exit("Bytecode compilation failed")
