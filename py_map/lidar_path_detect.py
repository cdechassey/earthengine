"""
Tuiles WMTS LiDAR HD IGN : mosaïque + vectorisation de squelette (support **DeepTrail**).

La détection « classique » (σ / directionnel / Frangi) a été retirée ; tout passe par
``py_map/deeptrail_lidar_hd.py``.
"""

from __future__ import annotations

import io
import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Any

import mercantile
import numpy as np
import requests
from PIL import Image
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from py_map.ign_geopf_wmts import lidar_hd_tile_url

logger = logging.getLogger(__name__)

_DEFAULT_MAX_TILES = 64
_MAX_LINEAR_PX = 4608


def _env_int(name: str, default: int) -> int:
    raw = (os.environ.get(name) or "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


_tls = threading.local()


def _geopf_http_session() -> requests.Session:
    """Session par thread (pool + retries) — compatible ThreadPoolExecutor."""
    sess = getattr(_tls, "geopf", None)
    if sess is not None:
        return sess
    retry = Retry(
        total=6,
        connect=6,
        read=6,
        backoff_factor=0.8,
        status_forcelist=(429, 500, 502, 503, 504),
        allowed_methods=frozenset(["GET"]),
        respect_retry_after_header=True,
    )
    adapter = HTTPAdapter(max_retries=retry, pool_connections=2, pool_maxsize=4)
    sess = requests.Session()
    sess.mount("https://", adapter)
    sess.headers.update({"User-Agent": "earthengine-lidar-paths/2 (EarthEngine-carto)"})
    _tls.geopf = sess
    return sess


def _fetch_tile_png(url: str, timeout: float) -> np.ndarray:
    import time

    sess = _geopf_http_session()
    read_timeout = float(timeout)
    connect_timeout = min(12.0, read_timeout)
    last: BaseException | None = None
    for attempt in range(6):
        try:
            resp = sess.get(
                url,
                timeout=(connect_timeout, read_timeout),
            )
            resp.raise_for_status()
            im = Image.open(io.BytesIO(resp.content)).convert("RGBA")
            return np.asarray(im, dtype=np.float32)
        except (
            requests.exceptions.SSLError,
            requests.exceptions.ConnectionError,
            requests.exceptions.ChunkedEncodingError,
            requests.exceptions.ContentDecodingError,
        ) as exc:
            last = exc
            logger.info("retry tuile LiDAR %s/5 : %s", attempt + 1, exc)
            time.sleep(min(2.5, 0.35 * (2**attempt)))
    assert last is not None
    raise last


def _gray_luma(rgba: np.ndarray) -> np.ndarray:
    r, g, b = rgba[..., 0], rgba[..., 1], rgba[..., 2]
    return 0.299 * r + 0.587 * g + 0.114 * b


def _skel_to_lonlat_lines(
    skel: np.ndarray,
    west: float,
    north: float,
    east: float,
    south: float,
    simplify_tol: float,
) -> list[list[list[float]]]:
    from shapely.geometry import LineString

    h, w = skel.shape
    lon_sp = east - west
    lat_sp = north - south

    def pix_to_lonlat(row: int, col: int) -> tuple[float, float]:
        lon = west + ((col + 0.5) / max(w, 1)) * lon_sp
        lat = north - ((row + 0.5) / max(h, 1)) * lat_sp
        return lon, lat

    neigh8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]

    def neighbors(rr: int, cc: int):
        for dr, dc in neigh8:
            r2, c2 = rr + dr, cc + dc
            if 0 <= r2 < h and 0 <= c2 < w and skel[r2, c2]:
                yield r2, c2

    visited_edges: set[tuple[tuple[int, int], tuple[int, int]]] = set()
    lines_px: list[list[tuple[int, int]]] = []
    points = list(zip(*np.where(skel)))
    degree: dict[tuple[int, int], int] = {}
    for r, c in points:
        degree[(r, c)] = sum(1 for _ in neighbors(r, c))

    starts = [(r, c) for (r, c), d in degree.items() if d == 1 or d >= 3]
    if not starts and points:
        starts = [points[0]]

    for sr, sc in starts:
        for nr, nc in neighbors(sr, sc):
            a, b = (sr, sc), (nr, nc)
            ekey = tuple(sorted((a, b)))
            if ekey in visited_edges:
                continue
            visited_edges.add(ekey)
            line = [a, b]
            pr, pc = sr, sc
            r, c = nr, nc
            while True:
                nbs = list(neighbors(r, c))
                nxt = None
                for r2, c2 in nbs:
                    if (r2, c2) == (pr, pc):
                        continue
                    ek = tuple(sorted(((r, c), (r2, c2))))
                    if ek in visited_edges:
                        continue
                    nxt = (r2, c2)
                    break
                if nxt is None:
                    break
                visited_edges.add(tuple(sorted(((r, c), nxt))))
                line.append(nxt)
                pr, pc = r, c
                r, c = nxt
            if len(line) >= 2:
                lines_px.append(line)

    geo_lines: list[list[list[float]]] = []
    for line in lines_px:
        coords = [pix_to_lonlat(r, c) for r, c in line]
        if len(coords) < 2:
            continue
        ls = LineString(coords)
        if simplify_tol > 0:
            ls = ls.simplify(simplify_tol, preserve_topology=True)
        if ls.is_empty or ls.length < 2e-6:
            continue
        if ls.geom_type == "LineString":
            cc_out = [list(xy) for xy in ls.coords]
            if len(cc_out) >= 2:
                geo_lines.append(cc_out)
    return geo_lines


def build_lidar_hd_mosaic(
    *,
    west: float,
    south: float,
    east: float,
    north: float,
    zoom: int,
    layer_key: str = "mnt",
    api_key: str | None = None,
    http_timeout: float = 25.0,
    max_tiles: int | None = None,
) -> tuple[np.ndarray, float, float, float, float, dict[str, Any]]:
    """
    Télécharge et assemble les tuiles WMTS LiDAR HD (RGBA) sur l'emprise.
    Retourne ``mosaic`` (H,W,4) float32, enveloppe union WGS84 puis métadonnées.
    """
    if east <= west or north <= south:
        raise ValueError("Bounds invalides (east>west, north>south).")
    z = int(zoom)
    if z < 14 or z > 18:
        raise ValueError("zoom doit être entre 14 et 18.")

    mt = max_tiles if max_tiles is not None else _env_int("LIDAR_PATH_MAX_TILES", _DEFAULT_MAX_TILES)
    tiles = list(mercantile.tiles(west, south, east, north, zooms=z))
    if len(tiles) > mt:
        raise ValueError(f"Trop de tuiles ({len(tiles)} > {mt}). Zoomez ou réduisez la zone.")

    min_x = min(t.x for t in tiles)
    max_x = max(t.x for t in tiles)
    min_y = min(t.y for t in tiles)
    max_y = max(t.y for t in tiles)
    tw = (max_x - min_x + 1) * 256
    th = (max_y - min_y + 1) * 256
    if max(tw, th) > _MAX_LINEAR_PX:
        raise ValueError(
            f"Mosaïque trop grande ({tw}×{th}px max {_MAX_LINEAR_PX}). "
            "Réduire la zone ou le zoom."
        )

    union_w = union_s = union_e = union_n = None
    for t in tiles:
        b = mercantile.bounds(t)
        union_w = b.west if union_w is None else min(union_w, b.west)
        union_s = b.south if union_s is None else min(union_s, b.south)
        union_e = b.east if union_e is None else max(union_e, b.east)
        union_n = b.north if union_n is None else max(union_n, b.north)
    assert union_w is not None and union_s is not None and union_e is not None and union_n is not None

    mosaic_a = np.zeros((th, tw, 4), dtype=np.float32)

    def job(tile: mercantile.Tile) -> tuple[int, int, np.ndarray]:
        url = lidar_hd_tile_url(tile.x, tile.y, tile.z, layer_key=layer_key, api_key=api_key)
        arr = _fetch_tile_png(url, http_timeout)
        ox = (tile.x - min_x) * 256
        oy = (tile.y - min_y) * 256
        return ox, oy, arr

    errors: list[str] = []
    workers = _env_int("LIDAR_PATH_FETCH_WORKERS", 4)
    workers = max(1, min(workers, 12))
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(job, t): t for t in tiles}
        for fut in as_completed(futs):
            try:
                ox, oy, arr = fut.result()
                mosaic_a[oy : oy + 256, ox : ox + 256] = arr
            except Exception as exc:
                errors.append(str(exc))
                logger.warning("tuile LiDAR échouée : %s", exc)

    if errors and len(errors) == len(tiles):
        raise RuntimeError("Aucune tuile chargée : " + "; ".join(errors[:3]))

    meta: dict[str, Any] = {
        "tiles": len(tiles),
        "zoom": z,
        "layer": layer_key,
        "mosaic_px": [tw, th],
        "warnings": errors[:5] if errors else [],
    }
    return mosaic_a, union_w, union_s, union_e, union_n, meta

