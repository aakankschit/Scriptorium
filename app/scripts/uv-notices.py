"""Recover the crate inventory embedded by cargo-auditable in the shipped uv executable."""
import hashlib
import io
import json
import os
import re
import ssl
import struct
import sys
import tarfile
import time
import tomllib
import urllib.request
import zlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import NamedTemporaryFile

import certifi


def auditable_section(binary):
    if binary.startswith(b"MZ"):
        pe, = struct.unpack_from("<I", binary, 60)
        sections, = struct.unpack_from("<H", binary, pe + 6)
        optional, = struct.unpack_from("<H", binary, pe + 20)
        for i in range(sections):
            header = pe + 24 + optional + 40 * i
            if binary[header:header+8].rstrip(b"\0") == b".dep-v0":
                size, offset = struct.unpack_from("<II", binary, header + 16)
                return binary[offset:offset+size]
        return None  # The pinned MSVC binary omits cargo-auditable metadata.
    elif binary.startswith(b"\xcf\xfa\xed\xfe"):  # 64-bit little endian Mach-O
        commands, = struct.unpack_from("<I", binary, 16)
        offset = 32
        for _ in range(commands):
            command, length = struct.unpack_from("<II", binary, offset)
            if command == 0x19:  # LC_SEGMENT_64
                sections, = struct.unpack_from("<I", binary, offset + 64)
                for i in range(sections):
                    header = offset + 72 + 80 * i
                    if binary[header:header+16].rstrip(b"\0") == b".dep-v0":
                        size, start = struct.unpack_from("<QI", binary, header + 40)
                        return binary[start:start+size]
            offset += length
    raise ValueError("Bundled uv has no recognised cargo-auditable section")


exe, lock_file, cache, target = map(Path, sys.argv[1:])
lock = {(p["name"], p["version"]): p for p in tomllib.loads(lock_file.read_text(encoding="utf-8"))["package"]}
section = auditable_section(exe.read_bytes())
if section:
    deps = json.loads(zlib.decompress(section))["packages"]
    heading = "Rust dependencies embedded in " + exe.name
else:
    deps = [{"name": name, "version": version, "source": "crates.io" if "checksum" in record else "local"}
            for (name, version), record in lock.items()]
    heading = "uv MSVC build: upstream Cargo.lock licence inventory (including optional and development dependencies)"
context = ssl.create_default_context(cafile=certifi.where())
cache.mkdir(exist_ok=True, parents=True)


def notices(package):
    name, version = package["name"], package["version"]
    if package["source"] == "local":
        return name, version, "uv workspace (see uv notices)", []
    pin = lock[name, version]
    checksum = pin["checksum"]
    url = f"https://static.crates.io/crates/{name}/{name}-{version}.crate"
    path = cache / checksum
    if not path.is_file():
        for attempt in range(3):
            try:
                with urllib.request.urlopen(url, context=context, timeout=60) as response:
                    data = response.read()
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(2 ** attempt)
        if hashlib.sha256(data).hexdigest() != checksum:
            raise ValueError(url + " checksum mismatch")
        with NamedTemporaryFile(dir=cache, delete=False) as saved:
            saved.write(data)
        os.replace(saved.name, path)
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != checksum:
        raise ValueError(f"Bad cached crate {path}")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        info = tomllib.loads(archive.extractfile(f"{name}-{version}/Cargo.toml").read().decode())["package"]
        terms = info.get("license") or info.get("license-file", "")
        texts = []
        for member in archive:
            if member.isfile() and (re.match(r"^(licen[cs]e|notice|copyright|copying)([._-]|$)", Path(member.name).name, re.I)
                                    or member.name.partition("/")[2] == info.get("license-file")):
                raw = archive.extractfile(member).read()
                if b"\x00" not in raw:
                    texts.append((member.name, raw.decode("utf8", errors="replace")))
    return name, version, terms, texts


with target.open("a", encoding="utf-8", newline="\n") as out, ThreadPoolExecutor(8) as pool:
    print("\n" + heading, file=out)
    seen = {}
    for name, version, terms, texts in pool.map(notices, deps):
        print(f"\n{name} {version}  {terms}", file=out)
        for source, body in texts:
            if body in seen:
                print(f"{source}: same text as {seen[body]}", file=out)
            else:
                print(source, body, sep="\n", file=out)
                seen[body] = source
