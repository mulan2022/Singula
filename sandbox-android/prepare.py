"""Fetch SHA-256-pinned Mika files, then turn the verified tar.xz into a streaming gzip asset."""
import concurrent.futures
import gzip
import hashlib
import json
import os
import shutil
import struct
import tarfile
import tempfile
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
CACHE = HERE.parent / "build/sandbox"
LOCK = json.loads((HERE / "runtime.lock.json").read_bytes())
URL = "https://raw.githubusercontent.com/wangzan101/Mika/" + LOCK["commit"] + "/"
NATIVE = ("libproot.so", "libproot_loader.so", "libmikarun.so")
PACK = CACHE / "rootfs.bin.gz"
MAGIC = b"ASTRA001"
FILE_BYTES = 245_156_147
ENTRIES = 9346


def sha(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def fetch(name, offline):
    spec = LOCK["artifacts"][name]
    dst = CACHE / name
    if not dst.is_file():
        if offline:
            raise RuntimeError(f"missing {name}; retry build without --offline")
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
            attempt = Path(tmp) / name
            # Pin all payloads, including native launchers, prior to opening or packaging.
            with urllib.request.urlopen(URL + spec["path"], timeout=120) as stream, attempt.open("wb") as out:
                shutil.copyfileobj(stream, out, 1 << 18)
            if attempt.stat().st_size != spec["bytes"] or sha(attempt) != spec["sha256"]:
                raise RuntimeError(f"download failed integrity check: {name}")
            os.replace(attempt, dst)
    if dst.stat().st_size != spec["bytes"] or sha(dst) != spec["sha256"]:
        raise RuntimeError(f"wrong cached payload: {name}; inspect {dst}")
    if name in NATIVE:
        elf = dst.read_bytes()[:20]
        if elf[:6] != b"\x7fELF\x02\x01" or int.from_bytes(elf[18:20], "little") != 183:
            raise RuntimeError(f"not aarch64 ELF: {name}")


def field(value):
    data = value.encode("utf-8")
    if not 0 < len(data) <= 4096 or b"\0" in data:
        raise ValueError("invalid packed field")
    return struct.pack(">H", len(data)) + data


def convert():
    paths = set()
    regular_bytes = 0
    links = []
    hardlinks = []
    with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
        output = Path(tmp) / "image"
        with tarfile.open(CACHE / "rootfs.tar.xz", "r|xz") as tar, output.open("wb") as file:
            with gzip.GzipFile(fileobj=file, filename="", mode="wb", mtime=0, compresslevel=3) as out:
                out.write(MAGIC)
                for item in tar:
                    name = item.name
                    if name.startswith("/") or set(name.split("/")) & {"", ".", ".."} or name in paths:
                        raise ValueError(f"unsafe image entry: {name}")
                    paths.add(name)
                    if item.isdir():
                        out.write(b"D" + field(name))
                    elif item.issym():
                        links.append((name, item.linkname))
                    elif item.islnk():
                        hardlinks.append((name, item.linkname))
                    elif item.isreg():
                        out.write((b"X" if item.mode & 0o111 else b"F") + field(name) + struct.pack(">I", item.size))
                        with tar.extractfile(item) as data:
                            shutil.copyfileobj(data, out, length=65536)
                        regular_bytes += item.size
                    else:
                        raise ValueError(f"unsupported type {item.type!r} on {name}")
                for name, target in hardlinks:
                    if target not in paths:
                        raise ValueError(f"missing link target: {name}")
                    out.write(b"H" + field(name) + field(target))
                for name, target in links:
                    out.write(b"S" + field(name) + field(target))
                out.write(b"E")
        if len(paths) != ENTRIES or regular_bytes != FILE_BYTES:
            raise ValueError((len(paths), regular_bytes))
        os.replace(output, PACK)


def prepare(offline=False):
    CACHE.mkdir(parents=True, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(lambda name: fetch(name, offline), LOCK["artifacts"]))
    convert()
    print("Verified runtime", LOCK["commit"], "packed", PACK.stat().st_size, "bytes", flush=True)


if __name__ == "__main__":
    prepare()
