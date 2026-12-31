"""Build a private ARM64 companion using the Singula SDK and existing signature."""
import argparse
import hashlib
import os
import subprocess
import tempfile
import zipfile
from pathlib import Path
from prepare import HERE, CACHE, NATIVE, LOCK, PACK, prepare, sha

ENV = HERE.parent.parent / "deepseek-local-android-toolchain"
APK = CACHE.parent / "Singula-Sandbox-0.1.3.apk"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--jdk", type=Path, default=Path(os.environ.get("JAVA_HOME") or next((HERE.parent.parent / "deepseek-local-android-toolchain/jdk21-full").glob("jdk-*"), "jdk")))
    p.add_argument("--jar", type=Path, default=ENV / "android-35/android.jar")
    p.add_argument("--tools", type=Path, default=ENV / "android-15")
    p.add_argument("--offline", action="store_true")
    args = p.parse_args()
    jdk = args.jdk.resolve() / "bin"
    sdk, jar = args.tools.resolve(), args.jar.resolve()
    CACHE.mkdir(exist_ok=True, parents=True)
    env = dict(os.environ, TMP=str(CACHE), TEMP=str(CACHE), JAVA_HOME=str(jdk.parent))
    key = HERE.parent / "build/debug.keystore"
    if not key.is_file():
        raise RuntimeError("Singula's existing signing identity is required")
    suffix = ".exe" if os.name == "nt" else ""

    def run(tool, *argv):
        java = tool in ("java", "javac")
        opts = ["-Djava.io.tmpdir=" + str(CACHE), "-Duser.home=" + str(CACHE),
                "-Dfile.encoding=UTF-8", "-XX:-UsePerfData"]
        if tool == "javac":
            opts = ["-J" + arg for arg in opts]
        exe = (jdk if java else sdk) / (tool + suffix)
        # Some Windows SDK tools cannot stat a non-ASCII absolute path, even if Java can.
        args = [os.path.relpath(x, HERE) if isinstance(x, Path) and x.drive == HERE.drive else x for x in argv]
        result = subprocess.run([exe, *(opts if java else []), *args], cwd=HERE, env=env)
        if result.returncode:
            raise RuntimeError(f"{tool} failed (exit {result.returncode})")

    with tempfile.TemporaryDirectory(dir=CACHE) as name:
        work = Path(name)
        classes = work / "classes"
        classes.mkdir()
        run("javac", "-encoding", "UTF-8", "-source", "8", "-target", "8", "-Xlint:-options",
            "-bootclasspath", os.pathsep.join(map(str, (jar, sdk / "core-lambda-stubs.jar"))),
            "-d", classes, *sorted((HERE / "src").glob("*.java")))
        run("aapt2", "link", "-I", jar, "--manifest", HERE / "AndroidManifest.xml", "-o", work / "base.apk")
        run("java", "-cp", sdk / "lib/d8.jar", "com.android.tools.r8.D8", "--release",
            "--min-api", "30", "--lib", jar, "--output", work, *sorted(classes.rglob("*.class")))
        prepare(args.offline)
        with zipfile.ZipFile(work / "base.apk", "a", compression=zipfile.ZIP_DEFLATED) as apk:
            apk.write(work / "classes.dex", "classes.dex")
            apk.write(PACK, "assets/rootfs.bin.gz", compress_type=zipfile.ZIP_STORED)
            for lib in NATIVE:
                apk.write(CACHE / lib, "lib/arm64-v8a/" + lib)
            for item in LOCK["artifacts"]:
                if item not in NATIVE and item != "rootfs.tar.xz":
                    apk.write(CACHE / item, "assets/notices/" + item)
            for item in ("NOTICE", "runtime.lock.json"):
                apk.write(HERE / item, "assets/notices/" + item)
        run("zipalign", "-f", "4", work / "base.apk", work / "aligned.apk")
        sign = ("-jar", sdk / "lib/apksigner.jar")
        target = work / "candidate.apk"
        run("java", *sign, "sign", "--ks", key, "--ks-pass", "pass:android", "--v4-signing-enabled", "false",
            "--out", target, work / "aligned.apk")
        run("java", *sign, "verify", "--verbose", target)
        run("zipalign", "-c", "4", target)
        run("aapt2", "dump", "badging", target)
        with zipfile.ZipFile(target) as apk:
            for lib in NATIVE:
                if hashlib.sha256(apk.read("lib/arm64-v8a/" + lib)).hexdigest() != LOCK["artifacts"][lib]["sha256"]:
                    raise RuntimeError("native library mismatch")
        os.replace(target, APK)
        print(APK.name, sha(APK))


if __name__ == "__main__":
    main()
