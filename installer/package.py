"""Wrap the existing versioned Windows ZIP without compressing its contents twice.
Run python installer/package.py after building the ZIP on Windows.
"""
from pathlib import Path
import os
import subprocess
import tempfile
import zipfile

from build import DIST, INST, SETUP_CMD, VERSION


def main():
    compiler = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    archive = Path(DIST) / f"LoopBench-{VERSION}-Windows.zip"
    setup = Path(DIST) / f"LoopBench-{VERSION}-Setup.exe"
    with tempfile.TemporaryDirectory(prefix="loopbench-package-") as stage:
        target = Path(stage) / setup.name
        with zipfile.ZipFile(archive) as source:
            source.extract("install.ps1", stage)
        (Path(stage) / "setup.cmd").write_bytes(SETUP_CMD.encode("ascii"))
        subprocess.run([str(compiler), "/nologo", "/target:winexe", "/platform:x64",
                        "/optimize+", "/out:" + str(target), "/win32icon:" + str(Path(INST) / "loop-bench.ico"),
                        "/resource:" + str(archive) + ",payload.zip", "/resource:install.ps1,install.ps1",
                        "/resource:setup.cmd,setup.cmd", str(Path(INST) / "Setup.cs")], cwd=stage, check=True)
        # Publish only a finished file. Do not clobber any previous build.
        if setup.exists():
            raise FileExistsError(setup)
        target.rename(setup)
    print("made", setup, setup.stat().st_size)


if __name__ == "__main__":
    main()