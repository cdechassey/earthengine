"""Cache thread-safe pour le proxy `/api/map/tiles/ee-fetch` (tuiles EE).

Mémoire (LRU) par défaut ; si ``EE_TILE_CACHE_DIR`` est défini, lecture/écriture
fichiers (persistance entre redémarrages, pertinent sous Docker avec volume).
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from collections import OrderedDict
from pathlib import Path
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


def _cache_dir() -> Path | None:
    raw = os.environ.get("EE_TILE_CACHE_DIR", "").strip()
    if not raw:
        return None
    p = Path(raw)
    p.mkdir(parents=True, exist_ok=True)
    return p


def _url_key_hash(url_key: str) -> str:
    return hashlib.sha256(url_key.encode("utf-8")).hexdigest()


def ee_tile_cache_enabled() -> bool:
    if (
        os.environ.get("EE_TILE_CACHE_DISABLED", "").strip().lower()
        in ("1", "true", "yes", "on")
    ):
        return False
    return _ttl_sec() > 0 and _max_entries() > 0


def ee_tile_http_max_age_sec() -> int:
    """Valeur `max-age` des en-têtes `Cache-Control` (alignée sur le TTL mémoire)."""
    return _ttl_sec()


def _disk_paths(h: str) -> tuple[Path, Path]:
    d = _cache_dir()
    assert d is not None
    return d / f"{h}.body", d / f"{h}.json"


def _disk_read(h: str, now: float) -> tuple[bytes, str] | None:
    ddir = _cache_dir()
    if ddir is None:
        return None
    body_p, meta_p = _disk_paths(h)
    if not body_p.is_file() or not meta_p.is_file():
        return None
    try:
        meta = json.loads(meta_p.read_text(encoding="utf-8"))
        exp = float(meta.get("expires_at", 0))
        if exp <= now:
            body_p.unlink(missing_ok=True)
            meta_p.unlink(missing_ok=True)
            return None
        ct = str(meta.get("content_type") or "image/png")
        return (body_p.read_bytes(), ct)
    except (OSError, ValueError, json.JSONDecodeError):
        return None


def _disk_write(h: str, body: bytes, content_type: str, expires_at: float) -> None:
    ddir = _cache_dir()
    if ddir is None:
        return
    body_p, meta_p = _disk_paths(h)
    tmp_b = body_p.with_suffix(".body.tmp")
    tmp_m = meta_p.with_suffix(".json.tmp")
    try:
        tmp_b.write_bytes(body)
        tmp_m.write_text(
            json.dumps(
                {
                    "content_type": content_type or "image/png",
                    "expires_at": expires_at,
                }
            ),
            encoding="utf-8",
        )
        tmp_b.replace(body_p)
        tmp_m.replace(meta_p)
    except OSError:
        tmp_b.unlink(missing_ok=True)
        tmp_m.unlink(missing_ok=True)


def _disk_prune_if_needed() -> None:
    ddir = _cache_dir()
    if ddir is None or _max_entries() <= 0:
        return
    bodies = sorted(ddir.glob("*.body"), key=lambda p: p.stat().st_mtime, reverse=True)
    if len(bodies) <= _max_entries():
        return
    for p in bodies[_max_entries() :]:
        try:
            h = p.stem
            p.unlink(missing_ok=True)
            (ddir / f"{h}.json").unlink(missing_ok=True)
        except OSError:
            pass


def ee_tile_cache_get(url_key: str) -> tuple[bytes, str] | None:
    if not ee_tile_cache_enabled():
        return None
    now_m = time.monotonic()
    now_wall = time.time()
    h = _url_key_hash(url_key)
    with _lock:
        _purge_expired_unlocked(now_m)
        ent = _ordered.get(url_key)
        if ent is not None:
            if ent.expires_at <= now_m:
                del _ordered[url_key]
            else:
                _ordered.move_to_end(url_key)
                return (ent.body, ent.content_type)
    d = _cache_dir()
    if d is not None:
        disk = _disk_read(h, now_wall)
        if disk is not None:
            return disk
    return None


def ee_tile_cache_put(url_key: str, body: bytes, content_type: str) -> None:
    if not ee_tile_cache_enabled():
        return
    ttl = float(_ttl_sec())
    mx = _max_entries()
    now_m = time.monotonic()
    now_wall = time.time()
    exp_m = now_m + ttl
    exp_wall = now_wall + ttl
    ent = _TileEntry(
        body=body, content_type=content_type or "image/png", expires_at=exp_m
    )
    h = _url_key_hash(url_key)
    with _lock:
        _purge_expired_unlocked(now_m)
        if url_key in _ordered:
            del _ordered[url_key]
        _ordered[url_key] = ent
        _ordered.move_to_end(url_key)
        while len(_ordered) > mx:
            _ordered.popitem(last=False)
    if _cache_dir() is not None:
        _disk_write(h, body, content_type, exp_wall)
        _disk_prune_if_needed()


def _purge_expired_unlocked(now: float) -> None:
    stale = [k for k, v in _ordered.items() if v.expires_at <= now]
    for k in stale:
        del _ordered[k]
