"""Charge .env à la racine du dépôt et, en secours, ``mapbox-vite/.env``."""

from __future__ import annotations

from pathlib import Path


def load_env(repo_root: Path | None = None) -> None:
    import os

    root = repo_root or Path(__file__).resolve().parent.parent
    for env_path in (root / ".env", root / "mapbox-vite" / ".env"):
        if not env_path.is_file():
            continue
        for raw in env_path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, _, v = line.partition("=")
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k and os.environ.get(k) in (None, ""):
                os.environ[k] = v
