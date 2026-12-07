"""Collect retained notices and package inventories from the exact staged payload."""
import importlib.metadata as metadata
import json
import re
import sys
import hashlib
import tarfile
import subprocess
from tempfile import NamedTemporaryFile
from pathlib import Path

stage, tex = map(Path, sys.argv[1:3])
platform = sys.argv[3]
app = Path(__file__).resolve().parents[1]
pins = json.loads((app / "toolchain.json").read_text(encoding="utf-8"))
notice_name = re.compile(r"^(?:unlicen[cs]e|licen[cs]e|copyright|copying|notice|thirdpartynotices)(?:$|[._-])", re.I)
with (stage / "THIRD-PARTY-NOTICES").open("w", encoding="utf-8", newline="\n") as out:
    def section(title, content):
        print("\n" + title + "\n" + "-" * len(title), content, sep="\n", file=out)

    print((app / "resources/THIRD-PARTY-NOTICES").read_text(encoding="utf-8"), file=out)
    section("Shipped builds", json.dumps(pins["platforms"][platform], indent=2))
    wheels = sorted(metadata.distributions(), key=lambda d: d.metadata["Name"].lower())
    python_terms = f"{len(wheels)} distributions. certifi and pathspec use MPL-2.0."
    if platform == "win32-x64":
        python_terms += " NumPy includes GCC runtime code under GPL-3.0-or-later WITH GCC-exception-3.1."
    section("Bundled Python distributions", python_terms)
    for wheel in wheels:
        terms = wheel.metadata.get("License-Expression") or wheel.metadata.get("License", "")
        if not terms:
            terms = " / ".join(c.split(" :: ")[-1] for c in wheel.metadata.get_all("Classifier", [])
                               if c.startswith("License ::") and c.split(" :: ")[-1] != "OSI Approved")
        section(f"{wheel.metadata['Name']} {wheel.version}", terms.strip() or "See package notices below.")
    seen = {}
    for root in [stage / tool for tool in ("quarto", "git", "python", "uv", "gh")] + [tex]:
        for path in sorted(root.rglob("*")):
            if path.is_symlink() or not path.is_file():
                continue
            if not (notice_name.match(path.name) or any(d.lower() == "licenses" for d in path.parts)):
                continue
            data = path.read_bytes()
            if b"\x00" in data:
                continue
            label = str(path.relative_to(root.parent))
            if data in seen:
                section(label, "Same text as " + seen[data])
            else:
                seen[data] = label
                section(label, data.decode("utf-8", errors="replace"))
    db = (tex / "tlpkg/texlive.tlpdb").read_text(encoding="utf-8")
    section("TeX Live package additions", " ".join(pins["texPackages"]))
    cache = Path(sys.argv[4])
    cache.mkdir(exist_ok=True, parents=True)
    for record in db.split("\n\n"):
        fields = [s for s in record.splitlines() if s.startswith(("name ", "revision ", "catalogue-license ", "catalogue-version "))]
        info = dict(s.split(" ", 1) for s in fields)
        name = info.get("name")
        digest = re.search(r"^doccontainerchecksum ([a-f0-9]{128})$", record, re.M)
        if name in pins["texPackages"] and digest:
            # The minimal TeX archive omits documentation. Recover the licence and
            # README files from the digest recorded in this installed revision's tlpdb.
            url = f"{pins['texRepository']}/archive/{name}.doc.tar.xz"
            path = cache / digest[1]
            if not path.is_file():
                data = subprocess.check_output(["curl", "--fail", "--silent", "--show-error",
                                                "--location", "--retry", "2", url])
                if hashlib.sha512(data).hexdigest() != digest[1]:
                    raise ValueError("TeX documentation checksum mismatch: " + name)
                with NamedTemporaryFile(dir=cache, delete=False) as saved:
                    saved.write(data)
                Path(saved.name).replace(path)
            if hashlib.sha512(path.read_bytes()).hexdigest() != digest[1]:
                raise ValueError(f"Bad cached TeX archive {path}")
            with tarfile.open(path, "r:xz") as docs:
                for entry in docs:
                    filename = Path(entry.name).name
                    if entry.isfile() and (notice_name.match(filename) or filename.lower().startswith("readme")):
                        data = docs.extractfile(entry).read()
                        if b"\x00" not in data:
                            section(name + " / " + entry.name, data.decode("utf-8", errors="replace"))
        if fields:
            print(" | ".join(fields), file=out)
    for name in ("sn-jnl.cls", "sn-basic.bst"):
        path, = (tex / "texmf-local").rglob(name)
        # Keep the publisher's complete header, including blank and TeX comment lines.
        lines = []
        for line in path.read_text(encoding="latin1").splitlines():
            if line.strip() and not line.lstrip().startswith("%"):
                break
            lines.append(line)
        section(name + " (" + pins["springer"]["url"] + ")", "\n".join(lines))
