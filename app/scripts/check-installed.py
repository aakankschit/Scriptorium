"""Verify the installed resource tree with its own interpreter on the native host."""
import hashlib
import importlib.metadata as metadata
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
for path in root.rglob("*"):
    if path.is_symlink():
        assert path.resolve(strict=True).is_relative_to(root), path
site = Path(sysconfig.get_path("purelib"))
docs = site / "googleapiclient/discovery_cache/documents"
assert [p.name for p in docs.glob("*.json")] == ["drive.v3.json"] and get_static_doc("drive", "v3")
# Guard the actual release payload as well as the dependency lock.
installed = {d.metadata["Name"].lower().replace("_", "-") for d in metadata.distributions()}
assert {"pypdf", "pypdfium2"} <= installed
assert not any(name.startswith("pymupdf") for name in installed), installed
assert Path(scriptorium.__cached__).is_file()
assert (site / "scriptorium/data/template/figures/.gitkeep").is_file()
scripts = Path(sysconfig.get_path("scripts"))
assert not any(scripts.glob("scriptorium*"))
if os.name != "nt":
    assert not (root / "quarto/bin/tools/x86_64").exists()
print("Installed interpreter:", sys.executable)
print("Installed backend:", scriptorium.__file__)
print("Toolchain ID:", manifest["toolchainId"])
