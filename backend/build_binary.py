"""SEMAHAN Backend standalone PyInstaller derleme betiği."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    backend_dir = Path(__file__).resolve().parent
    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--onefile",
        "--noconfirm",
        "--clean",
        "--name",
        "semahan-backend",
        "--collect-all",
        "pymavlink",
        "--collect-all",
        "serial",
        "--hidden-import",
        "uvicorn.logging",
        "--hidden-import",
        "uvicorn.loops.auto",
        "--hidden-import",
        "uvicorn.protocols.http.auto",
        "--hidden-import",
        "uvicorn.protocols.websockets.auto",
        "--hidden-import",
        "uvicorn.lifespan.on",
        "--hidden-import",
        "competition",
        "--hidden-import",
        "params",
        "--hidden-import",
        "commands",
        "--hidden-import",
        "mission",
        "--hidden-import",
        "telemetry",
        "semahan_backend_entry.py",
    ]
    print("[build_binary] Running:", " ".join(cmd))
    subprocess.run(cmd, cwd=backend_dir, check=True)
    binary = backend_dir / "dist" / ("semahan-backend.exe" if sys.platform == "win32" else "semahan-backend")
    print(f"[build_binary] Done: {binary}")


if __name__ == "__main__":
    main()
