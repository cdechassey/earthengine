"""Earth Engine : OAuth utilisateur (pas de fichier compte de service IAM)."""

from __future__ import annotations

import os

import ee

from py_map.ee_cloud_key_env import initialize_without_cloud_key_polluting_discovery
from py_map.load_env import load_env

load_env()


def normalize_project_id(pid: str | None) -> str | None:
    """Un ID projet GCP est un seul segment ; les chemins ``.../.../id`` sont ramenés au dernier segment."""
    if pid is None:
        return None
    s = str(pid).strip().strip('"').strip("'")
    if not s:
        return None
    if "/" in s:
        return s.split("/")[-1]
    return s


def authenticate_interactive(auth_mode: str | None = None) -> None:
    """Lance le flux OAuth (navigateur en mode « localhost » par défaut).

    Les jetons sont enregistrés dans ``~/.config/earthengine/credentials``.
    À n'exécuter qu'une fois par machine (puis ``ee.Initialize()`` suffit).
    """
    mode = auth_mode or os.environ.get("EE_AUTH_MODE", "localhost")
    ee.Authenticate(auth_mode=mode)


def initialize_project(project: str | None = None) -> None:
    """Initialise la session EE après authentification préalable."""
    raw = project or os.environ.get("EE_PROJECT_ID")
    pid = normalize_project_id(raw)
    if not pid:
        raise RuntimeError(
            "Définir EE_PROJECT_ID dans l'environnement ou le fichier .env (racine ou mapbox-vite/.env)."
        )

    def _init() -> None:
        ee.Initialize(project=pid)

    initialize_without_cloud_key_polluting_discovery(_init)
