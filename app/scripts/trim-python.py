"""Prepare the private interpreter for read-only, relocated module invocation."""
import compileall
import shutil
import sys
import sysconfig
from pathlib import Path
from py_compile import PycInvalidationMode

root = Path(sys.prefix)
stdlib = Path(sysconfig.get_path("stdlib"))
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
# Electron owns the UI. The backend never uses Tk, including Pillow's optional
# ImageTk adapter. Windows ships Tcl packages under tcl/, macOS under lib/.
lib = root / "lib"
for directory in [site / "pip", *site.glob("pip-*.dist-info"), site / "numpy/tests",
                  root / "share/man", stdlib / "tkinter", stdlib / "idlelib",
                  stdlib / "turtledemo", root / "tcl",
                  *lib.glob("tcl[0-9]*"), *lib.glob("tk[0-9]*"),
                  *lib.glob("itcl[0-9]*"), *lib.glob("thread[0-9]*")]:
    if directory.is_dir():
        shutil.rmtree(directory)
for file in [stdlib / "turtle.py", *(stdlib / "lib-dynload").glob("_tkinter.*"),
             *(root / "DLLs").glob("_tkinter*.pyd"), *(root / "DLLs").glob("tcl*.dll"),
             *(root / "DLLs").glob("tk*.dll"), *lib.glob("libtcl*.dylib"), *lib.glob("libtk*.dylib")]:
    file.unlink(missing_ok=True)

# Both standalone layouts put site-packages inside the standard library.
# Other prefix directories can contain data files with a .py suffix.
assert site.is_relative_to(stdlib)
# Stable co_filename and checked hashes survive relocation and installer timestamps.
if not compileall.compile_dir(stdlib, quiet=1, force=True, stripdir=str(root),
                              invalidation_mode=PycInvalidationMode.CHECKED_HASH):
    sys.exit("Bytecode compilation failed")
