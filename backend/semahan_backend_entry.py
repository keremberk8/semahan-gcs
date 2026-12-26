"""SEMAHAN Yer Kontrol İstasyonu — Standalone PyInstaller giriş noktası."""

from __future__ import annotations

import multiprocessing
import os

os.environ.setdefault("MAVLINK20", "1")

import uvicorn

import app as backend_app


def main() -> None:
    multiprocessing.freeze_support()
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    uvicorn.run(backend_app.app, host=host, port=port)


if __name__ == "__main__":
    main()
