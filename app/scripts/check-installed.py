"""Verify the installed resource tree with its own interpreter on the native host."""
import hashlib
import importlib.metadata as metadata
import importlib.util
import json
import os
from pathlib import Path
import sys
import sysconfig

from googleapiclient.discovery_cache import get_static_doc
import scriptorium

root = Path(sys.argv[1]).resolve(strict=True)
manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
pins = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
encoded = json.dumps(pins, ensure_ascii=False, separators=(",", ":")).encode()
assert manifest["toolchainId"] == hashlib.sha256(encoded).hexdigest()
assert all(manifest[k] == v for k, v in pins.items())
assert Path(sys.executable).resolve().is_relative_to(root / "python")
assert Path(scriptorium.__file__).resolve().is_relative_to(root / "python")
assert (root / "THIRD-PARTY-NOTICES").stat().st_size > 0
assert (root / "TinyTeX.tar.gz").stat().st_size > 0
assert (root / "gh/bin" / ("gh.exe" if os.name == "nt" else "gh")).is_file()
assert (root / "gh/LICENSE").is_file()
for path in root.rglob("*"):
    if path.is_symlink():
        assert path.resolve(strict=True).is_relative_to(root), path
site = Path(sysconfig.get_path("purelib"))
# The upstream wheel installs a package directory. Our wheel ships a single
# module. Check the bytes against the checkout, including on a cached build.
source = Path(__file__).resolve().parents[2] / "packaging/jinja2-ansible-filters"
module = site / "jinja2_ansible_filters.py"
assert not (site / "jinja2_ansible_filters").exists(), "Upstream Copier filter package in bundled Python"
assert Path(importlib.util.find_spec("jinja2_ansible_filters").origin) == module
assert module.read_bytes() == (source / module.name).read_bytes()
filters, = metadata.distributions(name="jinja2-ansible-filters")
assert filters.version == "1.3.2+scriptorium" and filters.metadata["License-Expression"] == "MIT"
licence, = [f for f in filters.files if f.name == "LICENSE"]
assert licence.locate().read_bytes() == (source / "LICENSE").read_bytes()
docs = site / "googleapiclient/discovery_cache/documents"
assert [p.name for p in docs.glob("*.json")] == ["drive.v3.json"] and get_static_doc("drive", "v3")
# Guard the actual release payload as well as the dependency lock.
installed = {d.metadata["Name"].lower().replace("_", "-") for d in metadata.distributions()}
assert {"pypdf", "pypdfium2"} <= installed
assert not any(name.startswith("pymupdf") for name in installed), installed
assert Path(scriptorium.__cached__).is_file()
assert Path(json.__cached__).is_file()
assert not (root / "python/tcl").exists()
for module_name in ("_tkinter", "tkinter", "idlelib", "turtle", "turtledemo"):
    assert importlib.util.find_spec(module_name) is None, module_name
assert (site / "scriptorium/data/template/figures/.gitkeep").is_file()
assert (site / "scriptorium/builtin/rules/scientific-writing.md").is_file()
assert (site / "scriptorium/builtin/rules/scientific-coding.md").is_file()
assert (site / "scriptorium/builtin/agents/drafter.md").is_file()
assert (site / "scriptorium/builtin/agents/coder.md").is_file()
scripts = Path(sysconfig.get_path("scripts"))
assert not any(scripts.glob("scriptorium*"))
if os.name != "nt":
    assert not (root / "quarto/bin/tools/x86_64").exists()
print("Installed interpreter:", sys.executable)
print("Installed backend:", scriptorium.__file__)
print("Toolchain ID:", manifest["toolchainId"])
