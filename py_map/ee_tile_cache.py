"""Cache mémoire thread-safe pour le proxy `/api/map/tiles/ee-fetch` (tuiles EE)."""

from __future__ import annotations

import os
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class _TileEntry:
    body: bytes
    content_type: str
    expires_at: float


_lock = threading.Lock()
_ordered: OrderedDict[str, _TileEntry] = OrderedDict()


def _ttl_sec() -> int:
    try:
        t = int(os.environ.get("EE_TILE_CACHE_TTL_SEC", "86400"))
    except (TypeError, ValueError):
        t = 86400
    return max(0, t)


def _max_entries() -> int:
    try:
        m = int(os.environ.get("EE_TILE_CACHE_MAX_ENTRIES", "2000"))
    except (TypeError, ValueError):
        m = 2000
    return max(0, m)


def ee_tile_cache_enabled() -> bool:
    if (
        os.environ.get("EE_TILE_CACHE_DISABLED", "").strip().lower()
        in ("1", "true", "yes", "on")
    ):
        return False
    return _ttl_sec() > 0 and _max_entries() > 0


def ee_tile_http_max_age_sec() -> int:
    """Valeur `max-age` des en‑têtes `Cache-Control` (alignée sur le TTL mémoire)."""
    return _ttl_sec()


def ee_tile_cache_get(url_key: str) -> tuple[bytes, str] | None:
    if not ee_tile_cache_enabled():
        return None
    now = time.monotonic()
    with _lock:
        _purge_expired_unlocked(now)
        ent = _ordered.get(url_key)
        if ent is None:
            return None
        if ent.expires_at <= now:
            del _ordered[url_key]
            return None
        _ordered.move_to_end(url_key)
        return (ent.body, ent.content_type)


def ee_tile_cache_put(url_key: str, body: bytes, content_type: str) -> None:
    if not ee_tile_cache_enabled():
        return
    ttl = float(_ttl_sec())
    mx = _max_entries()
    now = time.monotonic()
    exp = now + ttl
    ent = _TileEntry(
        body=body, content_type=content_type or "image/png", expires_at=exp
    )
    with _lock:
        _purge_expired_unlocked(now)
        if url_key in _ordered:
            del _ordered[url_key]
        _ordered[url_key] = ent
        _ordered.move_to_end(url_key)
        while len(_ordered) > mx:
            _ordered.popitem(last=False)


def _purge_expired_unlocked(now: float) -> None:
    stale = [k for k, v in _ordered.items() if v.expires_at <= now]
    for k in stale:
        del _ordered[k]
