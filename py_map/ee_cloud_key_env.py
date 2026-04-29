"""Gestion des clés API « Cloud » GCP pour Earth Engine.

Les clés restreintes (HTTP referrer, API seulement, etc.) provoquent souvent::

    API_KEY_SERVICE_BLOCKED … GetDiscoveryRest … earthengine.googleapis.com

car le client EE envoie la clé sur le document Discovery. En flux **OAuth**,
l’authentification utilisateur suffit pour ``ee.Initialize`` et les opérations
courantes : on **retire** temporairement les variables d’environnement de clé
pendant ``ee.Initialize``.

Appliquer ``setCloudApiKey`` après coup est **désactivé par défaut** ; activer
explicitement avec ``EE_APPLY_CLOUD_API_KEY=1`` uniquement si une clé adaptée
(dé-restrictions ou API Earth Engine autorisée pour les appels serveur) est requise.
"""

from __future__ import annotations

import logging
import os

import ee

logger = logging.getLogger(__name__)

_CLOUD_ENV_NAMES = ("GOOGLE_CLOUD_API_KEY", "GCLOUD_API_KEY", "EE_CLOUD_API_KEY")


def pop_cloud_api_key_env_vars() -> dict[str, str]:
    popped: dict[str, str] = {}
    for n in _CLOUD_ENV_NAMES:
        if n in os.environ:
            popped[n] = os.environ.pop(n)
    return popped


def restore_cloud_api_key_env_vars(popped: dict[str, str]) -> None:
    if popped:
        os.environ.update(popped)


def optionally_set_cloud_api_key_after_initialize() -> None:
    """Opt-in uniquement : ``EE_APPLY_CLOUD_API_KEY=1`` + une clé non bloquante pour EE."""
    v = os.environ.get("EE_APPLY_CLOUD_API_KEY", "").strip().lower()
    if v not in ("1", "true", "yes"):
        return
    k = (
        os.environ.get("GOOGLE_CLOUD_API_KEY")
        or os.environ.get("GCLOUD_API_KEY")
        or os.environ.get("EE_CLOUD_API_KEY")
    )
    if not k:
        logger.warning("EE_APPLY_CLOUD_API_KEY activé mais aucune clé dans l'environnement.")
        return
    try:
        ee.data.setCloudApiKey(str(k))
        logger.info("Earth Engine Cloud API key appliquée (EE_APPLY_CLOUD_API_KEY).")
    except Exception as e:
        err = str(e)
        if "API_KEY_SERVICE_BLOCKED" in err or "GetDiscoveryRest" in err:
            logger.info(
                "Clé API ignorée pour Earth Engine : restreinte ou EE API non cochée dans GCP. "
                "Retirer EE_APPLY_CLOUD_API_KEY dans .env (OAuth suffit sans clé navigateur sur le serveur) "
                "ou autoriser « Earth Engine API » pour cette clé. Détail court : %.200s",
                err.replace("\n", " "),
            )
        else:
            logger.warning("Impossible d'appliquer la clé Cloud EE : %s", e)


def initialize_without_cloud_key_polluting_discovery(
    init_fn,
) -> None:
    """Exécute ``init_fn()`` (sans args) alors que GOOGLE_CLOUD_API_KEY/etc. sont retirées du processus."""
    popped = pop_cloud_api_key_env_vars()
    try:
        if popped:
            logger.info(
                "Variables clé Cloud retirées le temps de ee.Initialize (évite 403 Discovery) : %s",
                tuple(popped),
            )
        init_fn()
    finally:
        restore_cloud_api_key_env_vars(popped)
    optionally_set_cloud_api_key_after_initialize()
