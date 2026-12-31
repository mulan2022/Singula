"""Check the host-only execution logic and the signed APK, without booting a guest."""
import gzip
import hashlib
import json
import os
import posixpath
import subprocess
import tempfile
import zipfile
from collections import Counter
from pathlib import Path
from xml.etree import ElementTree as ET
from build import APK
from prepare import HERE, CACHE, MAGIC, LOCK, NATIVE, FILE_BYTES, ENTRIES


def test_pack(archive):
    """Stream the actual APK asset and check every record in extraction order."""
    dirs = {""}
    regular = set()
    seen = set()
    links = False
    total = 0
    tags = Counter()
    with archive.open("assets/rootfs.bin.gz") as raw, gzip.GzipFile(fileobj=raw) as file:
        def data(n):
            part = file.read(n)
            assert len(part) == n
            return part

        def field():
            n = int.from_bytes(data(2), "big")
            assert 0 < n <= 4096
            return data(n).decode("utf-8")

        assert data(8) == MAGIC
        while (tag := data(1)) != b"E":
            assert tag in (b"D", b"X", b"F", b"S", b"H")
            tags[tag] += 1
            name = field()
            assert name not in seen
            assert not set(name.split("/")) & {"", ".", ".."}
            seen.add(name)
            if tag == b"S":
                links = True
                assert posixpath.dirname(name) in dirs and name not in dirs
                assert field()
                continue
            assert not links
            d = name if tag == b"D" else posixpath.dirname(name)
            while d:
                assert d not in regular
                dirs.add(d)
                d = posixpath.dirname(d)
            if tag == b"H":
                assert field() in regular
                regular.add(name)
            if tag in (b"F", b"X"):
                n = int.from_bytes(data(4), "big")
                total += n
                while n:
                    block = min(n, 65536)
                    data(block)
                    n -= block
                regular.add(name)
        assert not file.read(1)
    assert total == FILE_BYTES and len(seen) == ENTRIES
    assert {"usr/bin/python3.12", "usr/bin/node", "bin/busybox",
            "usr/lib/python3.12/site-packages/openpyxl/__init__.py",
            "usr/lib/python3.12/site-packages/pypdf/__init__.py"} <= regular
    print("PASS signed archive image", tags, total)


def verify_apk():
    root = ET.parse(HERE / "AndroidManifest.xml")
    a = "{http://schemas.android.com/apk/res/android}"
    assert {node.get(a + "name") for node in root.findall("uses-permission")} == {
        "android.permission.INTERNET", "android.permission.ACCESS_NETWORK_STATE"}
    assert root.find("permission").get(a + "protectionLevel") == "signature"
    assert root.find("application/service").get(a + "permission") == "local.deepseek.sandbox.RUN"
    activities = {item.get(a + "name"): item for item in root.findall("application/activity")}
    assert set(activities) == {".SelfTestActivity", ".WorkspaceHome", ".WakeActivity"}
    assert activities[".WakeActivity"].get(a + "permission") == "local.deepseek.sandbox.RUN"
    assert activities[".SelfTestActivity"].get(a + "permission") == "android.permission.DUMP"
    launcher = activities[".WorkspaceHome"]
    assert launcher.get(a + "exported") == "true"
    assert launcher.find("intent-filter/action").get(a + "name") == "android.intent.action.MAIN"
    assert launcher.find("intent-filter/category").get(a + "name") == "android.intent.category.LAUNCHER"
    assert root.find("application/provider").get(a + "permission") == "android.permission.DUMP"
    with zipfile.ZipFile(APK) as archive:
        assert archive.testzip() is None
        for name in NATIVE:
            so = archive.read("lib/arm64-v8a/" + name)
            assert hashlib.sha256(so).hexdigest() == LOCK["artifacts"][name]["sha256"]
        assert json.loads(archive.read("assets/notices/runtime.lock.json")) == LOCK
        test_pack(archive)
    print("PASS network manifest, signature permission and pinned native payloads")


def main():
    if not __debug__:
        raise RuntimeError("run without -O")
    jdk = Path(os.environ.get("JAVA_HOME") or next((HERE.parent.parent / "deepseek-local-android-toolchain/jdk21-full").glob("jdk-*"), "jdk")) / "bin"
    with tempfile.TemporaryDirectory(dir=CACHE) as work:
        opts = ["-Djava.io.tmpdir=" + work, "-Duser.home=" + work, "-XX:-UsePerfData"]
        subprocess.run([jdk / "javac", *("-J" + arg for arg in opts), "-encoding", "UTF-8", "-d", work,
                        "src/Commands.java", "src/RuntimeImage.java", "tests/HostTests.java"], cwd=HERE, check=True)
        subprocess.run([jdk / "java", *opts, "-cp", work, "local.deepseek.sandbox.HostTests"], cwd=HERE, check=True)
    verify_apk()


if __name__ == "__main__":
    main()
