"""État d'initialisation Earth Engine partagé (Django, FastAPI, scripts)."""

from __future__ import annotations

import logging

import ee

from py_map.ee_oauth import initialize_project

logger = logging.getLogger(__name__)

_ee_ready: bool = False
_ee_init_error: str | None = None

_DOCKER_OAUTH_HINT = (
    " Docker : monter le répertoire qui contient le fichier « credentials » "
    "(chemin absolu de EE_OAUTH_CREDENTIALS_DIR dans `.env`, ex. "
    "EE_OAUTH_CREDENTIALS_DIR=/Users/moi/.config/earthengine), "
    "ou copier : `mkdir -p .docker-ee-credentials && cp ~/.config/earthengine/credentials "
    ".docker-ee-credentials/` — voir README."
)


def _enrich_init_error(msg: str) -> str:
    s = msg.strip()
    low = s.lower()
    if "authenticate" in low or "authorize" in low:
        return s + _DOCKER_OAUTH_HINT
    return s


def ee_try_init() -> None:
    global _ee_ready, _ee_init_error
    if _ee_ready:
        return
    try:
        initialize_project()
        _ee_ready = True
        _ee_init_error = None
    except ee.ee_exception.EEException as e:
        _ee_init_error = _enrich_init_error(str(e))
        logger.error("Initialisation Earth Engine (EE) : %s", _ee_init_error)
        _ee_ready = False
    except Exception as e:
        _ee_init_error = str(e).strip()
        logger.exception(
            "Initialisation Earth Engine échouée — corriger EE_PROJECT_ID / OAuth."
        )
        _ee_ready = False


def ee_is_ready() -> bool:
    return _ee_ready


def ee_init_error() -> str | None:
    return _ee_init_error


def ee_busy_detail() -> str:
    hint = _ee_init_error or ""
    sfx = f" Cause : {hint}" if hint else ""
    return (
        "Earth Engine non initialisé dans l'API OAuth."
        + sfx
        + " Vérifier EE_PROJECT_ID (ID du projet GCP), l'activation de l'API Earth Engine sur ce projet "
        + "et le credentials OAuth dans le conteneur."
    )


def require_ee_raises() -> None:
    """Lève ValueError si EE indisponible (message = detail HTTP)."""
    if not _ee_ready:
        raise ValueError(ee_busy_detail())
