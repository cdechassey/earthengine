"""Charge .env à la racine du dépôt et, en secours, ``mapbox-vite/.env``.

Par défaut, une variable déjà définie dans l'environnement du processus n'est pas
écrasée (comportement historique, pratique en local).

Si ``EARTHENGINE_DOTENV_OVERLAY=1`` : les entrées des fichiers .env prévalent — utile
sous Docker pour rejouer exactement le même schéma que sur l'hôte (ex.
``EE_APPLY_CLOUD_API_KEY`` + ``GOOGLE_CLOUD_API_KEY``), y compris quand Compose
injecte des valeurs vides ou incohérentes.
"""

from __future__ import annotations

from pathlib import Path


def load_env(repo_root: Path | None = None) -> None:
    import os

    root = repo_root or Path(__file__).resolve().parent.parent
    overlay = os.environ.get("EARTHENGINE_DOTENV_OVERLAY", "").strip().lower() in (
        "1",
        "true",
        "yes",
        "on",
    )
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
            if not k:
                continue
            if overlay or os.environ.get(k) in (None, ""):
                os.environ[k] = v
