"""Normalisation des URLs de tuiles Earth Engine pour le proxy serveur."""

from __future__ import annotations

from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse


def ee_tile_oauth_fetch_url(tile_url: str) -> str:
    """Retire le paramètre ``key`` (clé API Google Cloud).

    Les tuiles / vignettes EE renvoyées par l’API incluent souvent ``?key=...`` pour un accès
    navigateur direct. Avec ``AuthorizedSession`` (OAuth), l’upstream peut répondre 400 si
    ``key`` est encore présent.

    Retirer ``key`` des URL **dans les JSON API** évite aussi les 403 ``API_KEY_SERVICE_BLOCKED``
    (restriction de clé sur ``GetThumbnailPixels``) si le client ou un outil ouvre l’URL brute :
    seul le proxy serveur (OAuth) doit interroger EE.
    """
    parsed = urlparse((tile_url or "").strip())
    pairs = [
        (k, v)
        for k, v in parse_qsl(parsed.query, keep_blank_values=True)
        if k.lower() != "key"
    ]
    return urlunparse(parsed._replace(query=urlencode(pairs)))
