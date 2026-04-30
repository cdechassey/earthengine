"""Earth Engine : OAuth utilisateur (pas de fichier compte de service IAM)."""

from __future__ import annotations

import logging
import os
import time

import ee
from google.auth.exceptions import TransportError

from py_map.ee_cloud_key_env import initialize_without_cloud_key_polluting_discovery
from py_map.load_env import load_env

load_env()

logger = logging.getLogger(__name__)

_EE_INIT_ATTEMPTS = 6
_EE_INIT_BACKOFF_SEC = (0.8, 1.5, 3.0, 6.0, 12.0, 24.0)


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

    for attempt in range(_EE_INIT_ATTEMPTS):

        def _init() -> None:
            ee.Initialize(project=pid)

        try:
            initialize_without_cloud_key_polluting_discovery(_init)
            return
        except TransportError as e:
            err_l = str(e).lower()
            if attempt >= _EE_INIT_ATTEMPTS - 1:
                raise
            delay = _EE_INIT_BACKOFF_SEC[
                min(attempt, len(_EE_INIT_BACKOFF_SEC) - 1)
            ]
            logger.warning(
                "Earth Engine : échec TLS/réseau vers oauth2.googleapis.com (tentative %s/%s). "
                "Nouvel essai dans %.1fs. Cause typique : VPN, proxy, pare-feu ou ligne instable. %s",
                attempt + 1,
                _EE_INIT_ATTEMPTS,
                delay,
                err_l[:220],
            )
            time.sleep(delay)
