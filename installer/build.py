#!/usr/bin/env python3
"""Build the Loop Bench Windows installers into dist/.

    python installer/build.py

Makes
  dist/LoopBench-<version>-Setup.exe    one file: double-click to install
  dist/LoopBench-<version>-Windows.zip  the same thing as a zip with "Install Loop Bench.cmd"

The .exe is a self-extracting package made with IExpress, which ships with Windows.
Both bundle Python, LibVLC, FFmpeg, FFprobe, yt-dlp and Deno. Publish the
matching VLC, FFmpeg and yt-dlp source archives from dist/ with both downloads.
Use --no-python for a package that relies on the PC's own Python.

Neither file is code-signed, so Windows SmartScreen may ask "Run anyway" the first time.
"""

import base64
import hashlib
import math
import os
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
import zlib

VERSION = "1.5"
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
    shell = shutil.which("pwsh.exe") or "powershell.exe"
    out = subprocess.run([shell, "-NoProfile", "-Command", ps], capture_output=True, text=True, check=True).stdout.strip()
    if not out.startswith("Valid|") or "Python Software Foundation" not in out:
        raise SystemExit("pythonw.exe in the embeddable package is not validly signed: " + out)
    print("bundling Python", PYTHON_VERSION, "(signature:", out.split("|")[1].split(",")[0] + ")")
    return folder


# -------------------------------------------------------------------- LibVLC
VLC_VERSION = "3.0.24"
VLC_PACKAGE = f"videolan.libvlc.windows.{VLC_VERSION}.nupkg"
VLC_URL = f"https://api.nuget.org/v3-flatcontainer/videolan.libvlc.windows/{VLC_VERSION}/{VLC_PACKAGE}"
VLC_SOURCE = f"vlc-{VLC_VERSION}.tar.xz"
VLC_SOURCE_URL = f"https://download.videolan.org/pub/videolan/vlc/{VLC_VERSION}/{VLC_SOURCE}"
# NuGet catalog packageHash (SHA-512) and VideoLAN's source release SHA-256.
VLC_HASH = "Gt4Kk5nSNVVZ7z7dFnHDfwpLQMQIqWTJ6fshFnP/0A3erUdBkj7L5PLmWrVxkEVSh0WFk5CXiwEu8Me/c3Db7g=="
VLC_SOURCE_HASH = "e7cab503d1d7d5849b89d2cf0e1ee60d0ef6d012407791b644b9cfc0cc225fdf"


def verified_download(url, digest, cache_name=None):
    """Pin each input. Verify cached files and fresh downloads before use."""
    cache = os.path.join(INST, ".cache")
    os.makedirs(cache, exist_ok=True)
    dest = os.path.join(cache, cache_name or url.rsplit("/", 1)[-1])
    path = dest if os.path.isfile(dest) else dest + ".part"
    if path != dest:
        print("downloading", url)
        with urllib.request.urlopen(url, timeout=120) as remote, open(path, "wb") as out:
            shutil.copyfileobj(remote, out, 1 << 20)
    h = hashlib.sha512() if len(digest) == 64 else hashlib.sha256()
    with open(path, "rb") as src:
        for block in iter(lambda: src.read(1 << 20), b""):
            h.update(block)
    if h.digest() != digest:
        raise SystemExit(f"Checksum mismatch for {path}. Check the upstream package before rebuilding.")
    if path != dest:
        os.replace(path, dest)
    return dest


def bundle_vlc(dest):
    package = verified_download(VLC_URL, base64.b64decode(VLC_HASH))
    source = verified_download(VLC_SOURCE_URL, bytes.fromhex(VLC_SOURCE_HASH))
    # Copy only the x64 shared libraries and runtime resources. No other
    # architectures, SDK, desktop player, file associations or system install.
    prefix = "build/x64/"
    with zipfile.ZipFile(package) as archive:
        for name in archive.namelist():
            if not name.startswith(prefix) or name.endswith("/"):
                continue
            rel = name[len(prefix):]
            if rel not in ("libvlc.dll", "libvlccore.dll") and not rel.startswith(("plugins/", "hrtfs/", "lua/")):
                continue
            dest.writestr("libvlc/" + rel, archive.read(name))
        dest.writestr("libvlc/VideoLAN.LibVLC.Windows.nuspec", archive.read("VideoLAN.LibVLC.Windows.nuspec"))
    required = ["libvlc.dll", "libvlccore.dll", "plugins/codec/libavcodec_plugin.dll",
                "plugins/demux/libmkv_plugin.dll", "plugins/demux/libavi_plugin.dll"]
    for name in required:
        dest.getinfo("libvlc/" + name)
    with tarfile.open(source, "r:xz") as archive:
        for name in ("COPYING.LIB", "COPYING", "AUTHORS"):
            dest.writestr("libvlc/" + name + ".txt", archive.extractfile(f"vlc-{VLC_VERSION}/{name}").read())
    notice = f"""Loop Bench uses VideoLAN LibVLC {VLC_VERSION} for Windows x64.
Copyright VideoLAN and the VLC authors. See AUTHORS.txt for credits.
VideoLAN.LibVLC.Windows is distributed under LGPL-2.1-or-later.
See COPYING.LIB.txt and COPYING.txt for the license texts.
The runtime files are unmodified and loaded dynamically. With Loop Bench closed,
you can replace this folder with an interface-compatible LibVLC 3 x64 runtime.

Upstream package
{VLC_URL}
Source code and build files
https://github.com/Jwomack7512-bio/loop-bench/releases/download/v{VERSION}/{VLC_SOURCE}
{VLC_SOURCE_URL}
VideoLAN packaging project
https://code.videolan.org/videolan/libvlc-nuget
"""
    dest.writestr("libvlc/NOTICE.txt", notice.encode("utf-8"))
    shutil.copyfile(source, os.path.join(DIST, VLC_SOURCE))
    print("bundled LibVLC", VLC_VERSION, "x64 and prepared", VLC_SOURCE)


# ------------------------------------------------------ standalone media tools
# These are the upstream release artifacts, never executables from a developer's PATH.
# Pin versions and checksums together. Update the release notices when changing tools.
FF_VERSION = "9.1"
YT_VERSION = "2026.12.12"
DENO_VERSION = "2.9.10"


def bundle_media_tools(dest):
    def get(url, checksum, cache_name=None):
        return verified_download(url, bytes.fromhex(checksum), cache_name)

    ff_name = f"ffmpeg-{FF_VERSION}-essentials_build"
    ff_url = f"https://github.com/GyanD/codexffmpeg/releases/download/{FF_VERSION}/{ff_name}.zip"
    ff_zip = get(ff_url, "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd")
    ff_src = f"ffmpeg-{FF_VERSION}.tar.xz"
    ff_source = get(f"https://ffmpeg.org/releases/{ff_src}",
                    "1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433")
    yt_url = f"https://github.com/yt-dlp/yt-dlp/releases/download/{YT_VERSION}"
    yt_exe = get(yt_url + "/yt-dlp.exe", "4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6",
                 f"yt-dlp-{YT_VERSION}.exe")
    yt_src = f"yt-dlp-{YT_VERSION}.tar.gz"
    yt_source = get(yt_url + "/yt-dlp.tar.gz",
                    "8376e3b29d340851a8e17fe1d061dc78c9e9ff137f0e3bc21581105039acec25", yt_src)
    deno_url = f"https://github.com/denoland/deno/releases/download/v{DENO_VERSION}/deno-x86_64-pc-windows-msvc.zip"
    deno_zip = get(deno_url, "a450f28de01bcad49005eb4a1963883e871c19a0a1f642292882e5d079f3482d",
                   f"deno-{DENO_VERSION}-win64.zip")
    deno_license = get(f"https://raw.githubusercontent.com/denoland/deno/v{DENO_VERSION}/LICENSE.md",
                       "f62497fffecc0852960c8d3e6934b9db86d16396e9b604072e923892cae3a588",
                       f"deno-{DENO_VERSION}-LICENSE.md")

    def copy_member(archive, name, target):
        with archive.open(name) as src, dest.open("tools/" + target, "w") as out:
            shutil.copyfileobj(src, out, 1 << 20)

    with zipfile.ZipFile(ff_zip) as z:
        for exe in ("ffmpeg.exe", "ffprobe.exe"):
            copy_member(z, ff_name + "/bin/" + exe, exe)
        copy_member(z, ff_name + "/LICENSE", "licenses/GPL-3.0.txt")
        copy_member(z, ff_name + "/README.txt", "licenses/FFmpeg-build.txt")
    with zipfile.ZipFile(deno_zip) as z:
        copy_member(z, "deno.exe", "deno.exe")
    dest.write(deno_license, "tools/licenses/deno-LICENSE.md")
    dest.write(yt_exe, "tools/yt-dlp.exe")
    with tarfile.open(yt_source, "r:gz") as z:
        for name in ("LICENSE", "AUTHORS"):
            dest.writestr(f"tools/licenses/yt-dlp-{name}.txt", z.extractfile("yt-dlp/" + name).read())
    for src, name in ((ff_source, ff_src), (yt_source, yt_src)):
        shutil.copyfile(src, os.path.join(DIST, name))
    release = f"https://github.com/Jwomack7512-bio/loop-bench/releases/download/v{VERSION}"
    notice = f"""Loop Bench {VERSION} includes the following unmodified command-line programs.
All are launched as separate processes. See the licenses directory for credits and terms.

FFmpeg and FFprobe {FF_VERSION}, Copyright the FFmpeg developers. GPL version 3.
Windows essentials build by Gyan Doshi. See licenses/FFmpeg-build.txt for the
upstream commit and configuration, and licenses/GPL-3.0.txt for the license.
{ff_url}
{release}/{ff_src}

yt-dlp {YT_VERSION}, including yt-dlp-ejs. The Windows standalone executable
is GPL version 3 or later. See licenses/GPL-3.0.txt. The underlying yt-dlp
project uses the Unlicense. See licenses/yt-dlp-LICENSE.txt and yt-dlp-AUTHORS.txt.
{yt_url}
{release}/{yt_src}
https://github.com/yt-dlp/yt-dlp#licensing

Deno {DENO_VERSION}, Copyright the Deno authors. MIT license.
See licenses/deno-LICENSE.md. Source and third-party notices are available at
https://github.com/denoland/deno/tree/v{DENO_VERSION}
{deno_url}
"""
    dest.writestr("tools/NOTICE.txt", notice.encode("utf-8"))
    print("bundled FFmpeg and FFprobe", FF_VERSION, "yt-dlp", YT_VERSION, "Deno", DENO_VERSION)


# ---------------------------------------------------------------- packages
def build_zip(path, python_dir=None):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        bundle_vlc(z)
        bundle_media_tools(z)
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
