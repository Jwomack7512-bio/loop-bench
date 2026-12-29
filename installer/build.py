#!/usr/bin/env python3
"""Build the Loop Bench Windows installers into dist/.

    python installer/build.py

Makes
  dist/LoopBench-<version>-Setup.exe    one file: double-click to install
  dist/LoopBench-<version>-Windows.zip  the same thing as a zip with "Install Loop Bench.cmd"

The .exe is a self-extracting package made with IExpress, which ships with Windows.
Both carry the official embeddable Python (downloaded once from python.org into
installer/.cache), so the installed app needs nothing else on the PC.
Use --no-python for a small package that relies on the PC's own Python.

Neither file is code-signed, so Windows SmartScreen may ask "Run anyway" the first time.
"""

import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
import zlib

VERSION = "1.1"
# The official "embeddable" Python from python.org is bundled so Loop Bench's helper
# (playing, YouTube, saving into folders) runs on PCs without Python.
PYTHON_VERSION = "3.14.11"
PYTHON_URL = f"https://www.python.org/ftp/python/{PYTHON_VERSION}/python-{PYTHON_VERSION}-embed-amd64.zip"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INST = os.path.join(ROOT, "installer")
DIST = os.path.join(ROOT, "dist")

PAYLOAD = [  # (path in repo, path in package)
    ("app", "app"),
    ("loop_bench.py", "loop_bench.py"),
    ("vlc_player.py", "vlc_player.py"),
    ("vlc_bridge.py", "vlc_bridge.py"),
    ("Loop Bench.pyw", "Loop Bench.pyw"),
    ("README.md", "README.md"),
    ("installer/install.ps1", "install.ps1"),
    ("installer/uninstall.ps1", "uninstall.ps1"),
    ("installer/loop-bench.ico", "loop-bench.ico"),
    ("installer/Install Loop Bench.cmd", "Install Loop Bench.cmd"),
]


# ------------------------------------------------------------------- icon
def _png(size, pixels):
    raw = b"".join(b"\x00" + bytes(pixels[y * size * 4:(y + 1) * size * 4]) for y in range(size))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


def _render(size, inset=1.0, radius=5.0):
    """The app logo (see app/icon.svg) drawn in a 24x24 box, 4x4 supersampled.
    inset 0 and radius 0 fill the whole square, for phones that cut out their own shape."""
    blue = (43, 108, 184)
    # an open ring with an arrow at its end, and a play triangle in the middle
    ring, half = 6.6, 0.95
    seg = [((18.9, 5.6), (18.9, 9.6)), ((18.9, 9.6), (14.9, 9.6))]

    def in_rect(x, y):
        lo, hi, r = inset, 24 - inset, radius
        if not (lo <= x <= hi and lo <= y <= hi):
            return False
        cx, cy = min(max(x, lo + r), hi - r), min(max(y, lo + r), hi - r)
        return (x - cx) ** 2 + (y - cy) ** 2 <= r * r or r == 0

    def near(x, y, a, b):
        (ax, ay), (bx, by) = a, b
        t = max(0.0, min(1.0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)))
        return (x - ax - t * (bx - ax)) ** 2 + (y - ay - t * (by - ay)) ** 2 <= half * half

    def in_mark(x, y):
        dx, dy = x - 12, y - 12
        if abs((dx * dx + dy * dy) ** 0.5 - ring) <= half:
            angle = math.degrees(math.atan2(dy, dx))        # 0 = right, -90 = top
            if not -25 < angle < 0:
                return True
        if any(near(x, y, a, b) for a, b in seg):
            return True
        return 10.4 <= x <= 14.8 and abs(y - 12) <= 2.7 * (14.8 - x) / 4.4

    px, n = [], 4
    for j in range(size):
        for i in range(size):
            a = w = 0
            for sj in range(n):
                for si in range(n):
                    x, y = (i + (si + 0.5) / n) * 24 / size, (j + (sj + 0.5) / n) * 24 / size
                    if in_rect(x, y):
                        a += 1
                        w += in_mark(x, y)
            cov, wf = a / (n * n), (w / a if a else 0)
            px += [round(blue[k] * (1 - wf) + 255 * wf) for k in range(3)] + [round(cov * 255)]
    return px


def make_app_icons():
    """The PNG icons phones use on the home screen."""
    app = os.path.join(ROOT, "app")
    for name, size, inset, radius in (("icon-192.png", 192, 1.0, 5.0), ("icon-512.png", 512, 1.0, 5.0),
                                      ("icon-180.png", 180, 0.0, 0.0), ("icon-mask.png", 512, 0.0, 0.0)):
        with open(os.path.join(app, name), "wb") as fh:
            fh.write(_png(size, _render(size, inset, radius)))


def make_icon(path):
    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    images = [_png(s, _render(s)) for s in sizes]
    head = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries = b""
    for s, img in zip(sizes, images):
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(img), offset)
        offset += len(img)
    with open(path, "wb") as fh:
        fh.write(head + entries + b"".join(images))


# ------------------------------------------------------------------ python
def bundled_python():
    """Download (once) and unpack the embeddable Python; check its signature."""
    cache = os.path.join(INST, ".cache")
    os.makedirs(cache, exist_ok=True)
    archive = os.path.join(cache, os.path.basename(PYTHON_URL))
    if not os.path.isfile(archive):
        print("downloading", PYTHON_URL)
        req = urllib.request.Request(PYTHON_URL, headers={"User-Agent": "LoopBench-build"})
        with urllib.request.urlopen(req, timeout=120) as resp, open(archive + ".part", "wb") as out:
            shutil.copyfileobj(resp, out)
        os.replace(archive + ".part", archive)
    folder = os.path.join(cache, "python-" + PYTHON_VERSION)
    if not os.path.isfile(os.path.join(folder, "pythonw.exe")):
        shutil.rmtree(folder, ignore_errors=True)
        with zipfile.ZipFile(archive) as z:
            z.extractall(folder)
    # make sure these really are the Python Software Foundation's signed files
    ps = ("$s = Get-AuthenticodeSignature -FilePath '{}'; "
          "'{{0}}|{{1}}' -f $s.Status, $s.SignerCertificate.Subject").format(os.path.join(folder, "pythonw.exe"))
    out = subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], capture_output=True, text=True).stdout.strip()
    if not out.startswith("Valid|") or "Python Software Foundation" not in out:
        raise SystemExit("pythonw.exe in the embeddable package is not validly signed: " + out)
    print("bundling Python", PYTHON_VERSION, "(signature:", out.split("|")[1].split(",")[0] + ")")
    return folder


# ---------------------------------------------------------------- packages
def build_zip(path, python_dir=None):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        if python_dir:
            for base, _, files in os.walk(python_dir):
                for f in files:
                    p = os.path.join(base, f)
                    z.write(p, ("python/" + os.path.relpath(p, python_dir)).replace("\\", "/"))
        for src, dst in PAYLOAD:
            full = os.path.join(ROOT, src)
            if os.path.isdir(full):
                for base, _, files in os.walk(full):
                    for f in files:
                        p = os.path.join(base, f)
                        z.write(p, os.path.join(dst, os.path.relpath(p, full)).replace("\\", "/"))
            else:
                z.write(full, dst)


SED = r"""[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=1
HideExtractAnimation=1
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=%InstallPrompt%
DisplayLicense=%DisplayLicense%
FinishMessage=%FinishMessage%
TargetName=%TargetName%
FriendlyName=%FriendlyName%
AppLaunched=%AppLaunched%
PostInstallCmd=%PostInstallCmd%
AdminQuietInstCmd=%AdminQuietInstCmd%
UserQuietInstCmd=%UserQuietInstCmd%
SourceFiles=SourceFiles
[Strings]
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName={target}
FriendlyName=Loop Bench Setup
AppLaunched=cmd /c setup.cmd
PostInstallCmd=<None>
AdminQuietInstCmd=cmd /c setup.cmd
UserQuietInstCmd=cmd /c setup.cmd
FILE0="setup.cmd"
FILE1="install.ps1"
FILE2="payload.zip"
[SourceFiles]
SourceFiles0={stage}\
[SourceFiles0]
%FILE0%=
%FILE1%=
%FILE2%=
"""

SETUP_CMD = ('@echo off\r\n'
             'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0install.ps1"\r\n')


def build_exe(target, zip_path):
    iexpress = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "iexpress.exe")
    if not os.path.isfile(iexpress):
        print("IExpress not found; skipping the .exe")
        return False
    stage = tempfile.mkdtemp(prefix="loopbench-exe-")
    try:
        shutil.copy(zip_path, os.path.join(stage, "payload.zip"))
        shutil.copy(os.path.join(INST, "install.ps1"), os.path.join(stage, "install.ps1"))
        with open(os.path.join(stage, "setup.cmd"), "w", newline="") as fh:
            fh.write(SETUP_CMD)
        sed = os.path.join(stage, "setup.sed")
        with open(sed, "w", encoding="mbcs", newline="\r\n") as fh:
            fh.write(SED.format(target=target, stage=stage))
        if os.path.exists(target):
            os.remove(target)
        subprocess.run([iexpress, "/N", "/Q", sed], check=True)
        return os.path.isfile(target)
    finally:
        shutil.rmtree(stage, ignore_errors=True)


def main():
    os.makedirs(DIST, exist_ok=True)
    ico = os.path.join(INST, "loop-bench.ico")
    if not os.path.isfile(ico) or "--icon" in sys.argv:
        make_icon(ico)
        make_app_icons()
        print("made", ico)
    python_dir = None if "--no-python" in sys.argv else bundled_python()
    zip_path = os.path.join(DIST, f"LoopBench-{VERSION}-Windows.zip")
    build_zip(zip_path, python_dir)
    print("made", zip_path, os.path.getsize(zip_path) // 1024, "KB")
    exe = os.path.join(DIST, f"LoopBench-{VERSION}-Setup.exe")
    if build_exe(exe, zip_path):
        print("made", exe, os.path.getsize(exe) // 1024, "KB")


if __name__ == "__main__":
    main()
