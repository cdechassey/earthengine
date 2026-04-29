"""Parité avec server/eePipeline.js — session Leaflet (public/)."""

from __future__ import annotations

import os
from typing import Any

import ee

from py_map.densite_mirror import (
    dw_trees_mean_between,
    get_map_tile_url_template,
    ign_rge_alti,
    landsat_ndvi_median,
    s1_median_ratio_between,
    s2_agronomic_indices,
    s2_median_composite,
    site_context,
)

T0 = "2025-01-01"
T1 = "2027-01-01"
WOOD_PAL = ["f7f7f7", "d9f0d1", "7fbc41", "2d731d", "#0d3d0d"]


def _bounds_sw_ne(roi: ee.Geometry) -> list[list[float]]:
    info = roi.bounds().getInfo()
    coords = info["coordinates"][0]
    xs = [c[0] for c in coords]
    ys = [c[1] for c in coords]
    west = min(xs)
    east = max(xs)
    south = min(ys)
    north = max(ys)
    return [[south, west], [north, east]]


def build_map_session() -> dict[str, Any]:
    ctx = site_context()
    lon = float(ctx["lon"])
    lat = float(ctx["lat"])
    buffer_m = int(ctx["buffer_m"])
    roi = ctx["roi"]
    point = ctx["point"]

    s2_pack = s2_median_composite(roi, T0, T1)
    med = s2_pack["med"]
    idx_img = s2_agronomic_indices(med)
    ndvi = idx_img.select("NDVI")
    evi = idx_img.select("EVI")

    dw_trees = dw_trees_mean_between(roi, T0, T1)
    s1_ratio = s1_median_ratio_between(roi, T0, T1)
    ls_ndvi = landsat_ndvi_median(roi, T0, T1)
    ign = ign_rge_alti(roi)

    user_asset = (os.environ.get("USER_IGN_SURFACE_IMAGE_ID") or "").strip() or None

    stack: list[dict[str, Any]] = [
        {
            "id": "s2-ndvi",
            "name": "1 — NDVI médian S2 (2025–2026)",
            "eeObject": ndvi,
            "vis": {"min": 0.1, "max": 0.88, "palette": WOOD_PAL},
            "opacity": 0.92,
            "visible": True,
        },
        {
            "id": "s2-evi",
            "name": "2 — EVI médian S2 (2025–2026)",
            "eeObject": evi,
            "vis": {"min": 0, "max": 0.85, "palette": ["#5c4033", "#a3d95c", "#1a5c1a"]},
            "opacity": 0.88,
            "visible": False,
        },
        {
            "id": "s2-rgb",
            "name": "RGB S2 médian",
            "eeObject": med,
            "vis": {"bands": ["B4", "B3", "B2"], "min": 0, "max": 2800},
            "opacity": 1,
            "visible": False,
        },
        {
            "id": "dw-trees",
            "name": "3 — Dynamic World P(arbres, arbustif, vég. inondée), moy. 2025–2026 (10 m)",
            "eeObject": dw_trees,
            "vis": {"min": 0.05, "max": 0.85, "palette": ["#fdf7e7", "#5b8f22", "#1d3d10"]},
            "opacity": 0.88,
            "visible": True,
        },
        {
            "id": "s1-ratio",
            "name": "4 — S1 VH/VV médian (proxy structure radar, 2025–2026)",
            "eeObject": s1_ratio,
            "vis": {"min": 0.05, "max": 0.6, "palette": ["#2c1810", "#c2a068", "#4a90d9"]},
            "opacity": 0.82,
            "visible": False,
        },
        {
            "id": "ls-ndvi",
            "name": "5 — NDVI médian Landsat 8/9 (2025–2026)",
            "eeObject": ls_ndvi,
            "vis": {"min": 0.1, "max": 0.85, "palette": WOOD_PAL},
            "opacity": 0.85,
            "visible": False,
        },
        {
            "id": "ign-mnt",
            "name": "6 — IGN RGE ALTI MNT 1 m",
            "eeObject": ign["mnt"],
            "vis": {"min": 60, "max": 220, "palette": ["#2d5016", "#5a8a3a", "#c4c4a8", "#a89f91"]},
            "opacity": 0.9,
            "visible": True,
        },
        {
            "id": "ign-hill",
            "name": "Omnibrage MNT IGN",
            "eeObject": ign["hillshade"],
            "vis": {"min": 0, "max": 255},
            "opacity": 1,
            "visible": True,
        },
        {
            "id": "ign-slope",
            "name": "7 — Pente terrain (deriv. MNT IGN)",
            "eeObject": ign["slope"],
            "vis": {"min": 0, "max": 28, "palette": ["#f7f7f7", "#d9a441", "#8b2500"]},
            "opacity": 0.75,
            "visible": False,
        },
        {
            "id": "ign-src",
            "name": "8 — IGN RGE ALTI SRC",
            "eeObject": ign["src"],
            "vis": {},
            "opacity": 0.65,
            "visible": False,
        },
    ]

    if user_asset:
        stack.append(
            {
                "id": "user-chm",
                "name": "9 — CHM / MNS perso (asset)",
                "eeObject": ee.Image(user_asset).clip(roi),
                "vis": {"min": 0, "max": 40, "palette": ["#fff7ea", "#2d8628", "#0d3d0d"]},
                "opacity": 0.9,
                "visible": False,
            }
        )

    stack.append(
        {
            "id": "gps-point",
            "name": "0 — Point GPS",
            "eeObject": ee.Feature(point, {"name": "Point GPS (WGS84)"}),
            "vis": {"color": "FF0022", "pointSize": 12},
            "opacity": 1,
            "visible": True,
        }
    )

    layers: list[dict[str, Any]] = []
    for z, row in enumerate(stack):
        url = get_map_tile_url_template(row["eeObject"], row["vis"])
        layers.append(
            {
                "id": row["id"],
                "name": row["name"],
                "tileUrl": url,
                "opacity": row["opacity"],
                "visible": row["visible"],
                "zIndex": z,
            }
        )

    return {
        "meta": {
            "period": [T0, T1],
            "bufferMeters": buffer_m,
            "lon": lon,
            "lat": lat,
            "userAsset": user_asset,
        },
        "center": [lat, lon],
        "zoom": 13,
        "bounds": _bounds_sw_ne(roi),
        "layers": layers,
    }
