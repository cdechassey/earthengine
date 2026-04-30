"""URL WMTS Géoplateforme (LiDAR HD, etc.) — partagé serveur / logique métier."""

from __future__ import annotations

from typing import Final
from urllib.parse import quote

GEOPF_WMTS_BASE: Final[str] = "https://data.geopf.fr/wmts"

LIDAR_HD_LAYER_IDS: Final[dict[str, str]] = {
    "mnh": "IGNF_LIDAR-HD_MNH_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW",
    "mnt": "IGNF_LIDAR-HD_MNT_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW",
    "mns": "IGNF_LIDAR-HD_MNS_ELEVATION.ELEVATIONGRIDCOVERAGE.SHADOW",
}


def lidar_hd_wmts_layer_id(layer_key: str) -> str:
    k = (layer_key or "mnt").strip().lower()
    return LIDAR_HD_LAYER_IDS.get(k, LIDAR_HD_LAYER_IDS["mnt"])


def lidar_hd_tile_url(
    x: int,
    y: int,
    z: int,
    *,
    layer_key: str = "mnt",
    api_key: str | None = None,
) -> str:
    """Tuile PNG LiDAR HD (pyramide PM, même modèle que le front Mapbox)."""
    layer_id = lidar_hd_wmts_layer_id(layer_key)
    q = (
        f"layer={quote(layer_id, safe='')}"
        "&style=normal&tilematrixset=PM_0_18"
        f"&tilematrix={z}&tilecol={x}&tilerow={y}"
        "&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/png"
    )
    if api_key and api_key.strip():
        q += f"&api_key={quote(api_key.strip(), safe='')}"
    return f"{GEOPF_WMTS_BASE}?{q}"
