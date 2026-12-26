"""SEMAHAN Yer Kontrol İstasyonu — Standalone PyInstaller giriş noktası."""

from __future__ import annotations

import multiprocessing
import os
import sys

os.environ.setdefault("MAVLINK20", "1")

import uvicorn

import app as backend_app


def main() -> None:
    multiprocessing.freeze_support()
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run(backend_app.app, host=host, port=port)


if __name__ == "__main__":
    main()
