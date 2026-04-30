"""
Miroir server/densiteEeMirror.js — couche Δ + auxiliaires (OAuth Python).

Réglages par défaut EE_LON / EE_LAT / EE_BUFFER_M alignés sur
densite_foret_multicapteurs_gee.js (POINT_GPS_WGS84, roi = point.buffer(2000)).
"""

from __future__ import annotations

import contextvars
import os
import time
from typing import Any

import ee

from py_map import ee_tile_url as ee_tile_u
from py_map import timeline_weeks as tw

PALETTE_DELTA = ["#a50026", "#f46d43", "#fee08b", "#a6d96a", "#1a9850"]

DEFAULT_LON = 2.7907361870012926
DEFAULT_LAT = 49.20642222349894
DEFAULT_BUFFER_M = 2000

ANNEE_DEFAUT = 2026
ANNEES_DISPONIBLES = [2020, 2021, 2022, 2023, 2024, 2025, 2026]

NAME_S2 = ["NDVI", "EVI", "SAVI", "OSAVI", "MSAVI2", "GNDVI", "NDMI", "NDRE", "NDWI_McF", "CIgreen"]

DEFAULTS_S2 = {
    "NDVI": {"min": -0.15, "max": 0.42},
    "EVI": {"min": -0.12, "max": 0.35},
    "SAVI": {"min": -0.14, "max": 0.4},
    "OSAVI": {"min": -0.14, "max": 0.38},
    "MSAVI2": {"min": -0.18, "max": 0.48},
    "GNDVI": {"min": -0.14, "max": 0.38},
    "NDMI": {"min": -0.18, "max": 0.22},
    "NDRE": {"min": -0.15, "max": 0.25},
    "NDWI_McF": {"min": -0.2, "max": 0.15},
    "CIgreen": {"min": -0.35, "max": 0.9},
}


def _vis_delta(d: dict[str, float]) -> dict[str, Any]:
    return {"min": d["min"], "max": d["max"], "palette": PALETTE_DELTA}


SITE_CONTEXT_OVERRIDE: contextvars.ContextVar[Any | None] = contextvars.ContextVar(
    "densite_site_ctx",
    default=None,
)


def _site_from_environment() -> dict[str, Any]:
    lon = float(os.environ.get("EE_LON") or DEFAULT_LON)
    lat = float(os.environ.get("EE_LAT") or DEFAULT_LAT)
    buff = int(os.environ.get("EE_BUFFER_M") or DEFAULT_BUFFER_M)
    pt = ee.Geometry.Point([lon, lat])
    roi = pt.buffer(buff)
    return {"lon": lon, "lat": lat, "buffer_m": buff, "point": pt, "roi": roi}


def site_context() -> dict[str, Any]:
    o = SITE_CONTEXT_OVERRIDE.get()
    if o is not None:
        return o
    return _site_from_environment()


def make_site_override(
    lon: float | None,
    lat: float | None,
    buffer_m: int | None,
) -> dict[str, Any]:
    """Fusionne surcharge(s) avec les défauts env ; relance point + roi EE."""
    base = _site_from_environment()
    lo = float(lon) if lon is not None else float(base["lon"])
    la = float(lat) if lat is not None else float(base["lat"])
    buff = int(buffer_m) if buffer_m is not None else int(base["buffer_m"])
    if not (-180.0 <= lo <= 180.0):
        raise ValueError("Longitude invalide (-180 … 180).")
    if not (-90.0 <= la <= 90.0):
        raise ValueError("Latitude invalide (-90 … 90).")
    if not (100 <= buff <= 500_000):
        raise ValueError("Buffer hors plage (100 … 500000 m).")
    pt = ee.Geometry.Point([lo, la])
    roi = pt.buffer(buff)
    return {"lon": lo, "lat": la, "buffer_m": buff, "point": pt, "roi": roi}


def season_dates_for_year(year: int) -> dict[str, str]:
    y = str(year)
    return {
        "finHiverDeb": f"{y}-03-01",
        "finHiverFinExcl": f"{y}-03-24",
        "printempsDeb": f"{y}-04-01",
        "printempsFinExcl": f"{y}-04-29",
    }


def mask_s2_sr(img: ee.Image) -> ee.Image:
    qa = img.select("QA60")
    no_cloud = qa.bitwiseAnd(1 << 10).eq(0).And(qa.bitwiseAnd(1 << 11).eq(0))
    scl = img.select("SCL")
    ok = scl.eq(4).Or(scl.eq(5)).Or(scl.eq(6)).Or(scl.eq(7))
    return img.updateMask(no_cloud).updateMask(ok)


def s2_median_composite(geom: ee.Geometry, deb: str, fin: str) -> dict[str, Any]:
    col = (
        ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
        .filterBounds(geom)
        .filterDate(deb, fin)
        .filter(ee.Filter.lte("CLOUDY_PIXEL_PERCENTAGE", 85))
        .map(mask_s2_sr)
    )
    return {"med": col.median().clip(geom), "nb": col.size()}


def s2_agronomic_indices(med: ee.Image) -> ee.Image:
    r = 1e-4
    green = med.select("B3").multiply(r)
    red = med.select("B4").multiply(r)
    re_ = med.select("B5").multiply(r)
    nir = med.select("B8").multiply(r)
    swir = med.select("B11").multiply(r)
    blue = med.select("B2").multiply(r)
    ndvi = nir.subtract(red).divide(nir.add(red)).rename("NDVI")
    evi = (
        nir.subtract(red)
        .divide(nir.add(red.multiply(6)).subtract(blue.multiply(7.5)).add(1))
        .multiply(2.5)
        .rename("EVI")
    )
    L = 0.5
    savi = nir.subtract(red).divide(nir.add(red).add(L)).multiply(1 + L).rename("SAVI")
    osavi = nir.subtract(red).divide(nir.add(red).add(0.16)).rename("OSAVI")
    t = nir.multiply(2).add(1)
    msavi2 = (
        t.subtract(t.pow(2).subtract(nir.subtract(red).multiply(8)).max(0).sqrt())
        .divide(2)
        .rename("MSAVI2")
    )
    gndvi = nir.subtract(green).divide(nir.add(green)).rename("GNDVI")
    ndmi = nir.subtract(swir).divide(nir.add(swir)).rename("NDMI")
    ndre = nir.subtract(re_).divide(nir.add(re_)).rename("NDRE")
    ndwi_mcf = green.subtract(nir).divide(green.add(nir)).rename("NDWI_McF")
    ci_green = nir.divide(green).subtract(1).rename("CIgreen")
    return ee.Image.cat(
        [ndvi, evi, savi, osavi, msavi2, gndvi, ndmi, ndre, ndwi_mcf, ci_green]
    ).float()



def _dw_wood_prob_image(img: ee.Image) -> ee.Image:
    """P(trees) + P(shrub_and_scrub) + P(flooded_vegetation), prob. DW mutuellement exclusives (≤ 1)."""
    return (
        img.select("trees")
        .add(img.select("shrub_and_scrub"))
        .add(img.select("flooded_vegetation"))
        .rename("tree_prob")
    )


def dw_trees_mean_between(geom: ee.Geometry, deb: str, fin: str) -> ee.Image:
    """Moyenne DW ; si aucune scène dans la fenêtre, image 1 bande masquée (évite .mean() sans bande puis .gte erreur EE)."""
    col = (
        ee.ImageCollection("GOOGLE/DYNAMICWORLD/V1")
        .filterBounds(geom)
        .filterDate(deb, fin)
        .map(_dw_wood_prob_image)
    )
    mean_img = col.mean().clip(geom).rename("tree_prob")
    empty_img = (
        ee.Image.constant(0)
        .float()
        .rename("tree_prob")
        .mask(ee.Image.constant(0))
        .clip(geom)
    )
    return ee.Image(ee.Algorithms.If(col.size().gt(0), mean_img, empty_img))


def _s1_lin(im: ee.Image) -> ee.Image:
    vh = ee.Image(10).pow(im.select("VH").float().divide(10)).rename("vh")
    vv = ee.Image(10).pow(im.select("VV").float().divide(10)).rename("vv")
    return vh.addBands(vv).copyProperties(im, ["system:time_start"])


def s1_median_ratio_between(geom: ee.Geometry, deb: str, fin: str) -> ee.Image:
    col = (
        ee.ImageCollection("COPERNICUS/S1_GRD")
        .filterBounds(geom)
        .filterDate(deb, fin)
        .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VH"))
        .filter(ee.Filter.eq("instrumentMode", "IW"))
    )
    med = col.map(_s1_lin).median().clip(geom)
    return med.select("vh").divide(med.select("vv").max(1e-6)).rename("vh_vv")


def mask_l8_l9_sr(im: ee.Image) -> ee.Image:
    qa = im.select("QA_PIXEL")
    return im.updateMask(qa.bitwiseAnd(1 << 3).eq(0)).updateMask(qa.bitwiseAnd(1 << 4).eq(0))


def landsat_ndvi_median(geom: ee.Geometry, deb: str, fin: str) -> ee.Image:
    col = (
        ee.ImageCollection("LANDSAT/LC09/C02/T1_L2")
        .merge(ee.ImageCollection("LANDSAT/LC08/C02/T1_L2"))
        .filterBounds(geom)
        .filterDate(deb, fin)
        .map(mask_l8_l9_sr)
    )
    return col.median().clip(geom).normalizedDifference(["SR_B5", "SR_B4"]).rename("NDVI")


def ign_rge_alti(geom: ee.Geometry) -> dict[str, ee.Image]:
    img = ee.Image("IGN/RGE_ALTI/1M/2_0/FXX").clip(geom)
    mnt = img.select("MNT")
    return {
        "mnt": mnt,
        "src": img.select("SRC"),
        "dst": img.select("DST"),
        "slope": ee.Terrain.slope(mnt),
        "hillshade": ee.Terrain.hillshade(mnt, 315, 45),
    }


def compute_season_state_act_window(
    geom: ee.Geometry, year: int, act_deb: str, act_fin_excl: str
) -> dict[str, Any]:
    d = season_dates_for_year(year)
    s2_hi = s2_median_composite(geom, d["finHiverDeb"], d["finHiverFinExcl"])
    s2_act = s2_median_composite(geom, act_deb, act_fin_excl)
    idx_hi = s2_agronomic_indices(s2_hi["med"])
    idx_act = s2_agronomic_indices(s2_act["med"])
    mask_common = idx_hi.mask().And(idx_act.mask())
    delta_s2 = idx_act.subtract(idx_hi).updateMask(mask_common)

    dw_hi = dw_trees_mean_between(geom, d["finHiverDeb"], d["finHiverFinExcl"])
    dw_act = dw_trees_mean_between(geom, act_deb, act_fin_excl)
    d_dw = dw_act.subtract(dw_hi).rename("delta_trees").updateMask(dw_hi.mask().And(dw_act.mask()))

    s1_hi = s1_median_ratio_between(geom, d["finHiverDeb"], d["finHiverFinExcl"])
    s1_act = s1_median_ratio_between(geom, act_deb, act_fin_excl)
    d_s1 = s1_act.subtract(s1_hi).rename("delta_VH_VV").updateMask(s1_hi.mask().And(s1_act.mask()))

    ls_hi = landsat_ndvi_median(geom, d["finHiverDeb"], d["finHiverFinExcl"])
    ls_act = landsat_ndvi_median(geom, act_deb, act_fin_excl)
    d_ls = ls_act.subtract(ls_hi).rename("delta_NDVI_LS").updateMask(ls_hi.mask().And(ls_act.mask()))

    merged_dates = dict(d)
    merged_dates.update({"deltaActDeb": act_deb, "deltaActFinExcl": act_fin_excl})

    return {
        "year": year,
        "dates": merged_dates,
        "s2Hi": s2_hi,
        "s2Act": s2_act,
        "idxHi": idx_hi,
        "idxAct": idx_act,
        "deltaS2": delta_s2,
        "dwHi": dw_hi,
        "dwAct": dw_act,
        "dDw": d_dw,
        "s1Act": s1_act,
        "dS1": d_s1,
        "lsAct": ls_act,
        "dLs": d_ls,
    }


def compute_season_state(geom: ee.Geometry, year: int) -> dict[str, Any]:
    d = season_dates_for_year(year)
    return compute_season_state_act_window(
        geom, year, d["printempsDeb"], d["printempsFinExcl"]
    )


def create_legend_schemas() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for key in NAME_S2:
        df = DEFAULTS_S2[key]
        out.append(
            {
                "bandKey": key,
                "id": f"s2_{key}",
                "label": f"Δ S2 {key}",
                "vis": _vis_delta({"min": df["min"], "max": df["max"]}),
                "default_vis": df,
                "opacity": 0.92,
            }
        )
    out.extend(
        [
            {
                "id": "dw",
                "label": "Δ DW P(arbres, arbustif, vég. inondée) — pts de %",
                "vis": _vis_delta({"min": -15, "max": 28}),
                "default_vis": {"min": -15, "max": 28},
                "opacity": 0.92,
            },
            {
                "id": "s1",
                "label": "Δ S1 VH/VV",
                "vis": _vis_delta({"min": -0.12, "max": 0.15}),
                "default_vis": {"min": -0.12, "max": 0.15},
                "opacity": 0.92,
            },
            {
                "id": "ls",
                "label": "Δ Landsat NDVI",
                "vis": _vis_delta({"min": -0.12, "max": 0.28}),
                "default_vis": {"min": -0.12, "max": 0.28},
                "opacity": 0.92,
            },
        ]
    )
    return [{**e} for e in out]


def bind_legend_images(state: dict[str, Any], entries: list[dict[str, Any]]) -> None:
    for e in entries:
        if "bandKey" in e:
            e["image"] = state["deltaS2"].select(e["bandKey"])
        elif e["id"] == "dw":
            e["image"] = state["dDw"].multiply(100).rename("DW_delta_pp")
        elif e["id"] == "s1":
            e["image"] = state["dS1"]
        elif e["id"] == "ls":
            e["image"] = state["dLs"]


def delta_rgb_saturate_extents(
    single_band: ee.Image, vmin: float, vmax: float, prob_mask_optional: ee.Image | None
) -> ee.Image:
    v = ee.Image(single_band).float()
    if prob_mask_optional is not None:
        v = v.updateMask(prob_mask_optional)
    v_sat = v.clamp(ee.Number(vmin), ee.Number(vmax))
    # EE Python : visualize() prend des kwargs, pas un dict (sinon le dict devient « bands »).
    return v_sat.visualize(
        min=vmin, max=vmax, palette=PALETTE_DELTA, forceRgbOutput=True
    )


def _valid_act_window_in_year(act_deb: str, act_fin_excl: str, calendar_year: int) -> bool:
    ys = str(calendar_year)
    if (
        len(act_deb) >= 10
        and len(act_fin_excl) >= 10
        and act_deb[:4] == ys
        and act_fin_excl[:4] == ys
        and act_deb < act_fin_excl
    ):
        return True
    return False


def _format_inclusive_act_week_label(act_deb: str, act_fin_excl: str) -> str:
    from datetime import date, timedelta

    try:
        d0 = date.fromisoformat(act_deb[:10])
        end = date.fromisoformat(act_fin_excl[:10]) - timedelta(days=1)
        mo = (
            "janv.",
            "févr.",
            "mars",
            "avr.",
            "mai",
            "juin",
            "juil.",
            "août",
            "sept.",
            "oct.",
            "nov.",
            "déc.",
        )
        return (
            f"{d0.day} {mo[d0.month - 1]} {d0.year} → {end.day} {mo[end.month - 1]} {end.year}"
        )
    except Exception:
        return ""


def _s2_masked_scene_count(geom: ee.Geometry, deb: str, fin: str):
    col = (
        ee.ImageCollection("COPERNICUS/S2_SR_HARMONIZED")
        .filterBounds(geom)
        .filterDate(deb, fin)
        .filter(ee.Filter.lte("CLOUDY_PIXEL_PERCENTAGE", 85))
        .map(mask_s2_sr)
    )
    return col.size()


def _dw_scene_count_between(geom: ee.Geometry, deb: str, fin: str):
    return ee.ImageCollection("GOOGLE/DYNAMICWORLD/V1").filterBounds(geom).filterDate(deb, fin).size()


def resolve_delta_compute(
    roi: ee.Geometry,
    year: int,
    iso_week: int | str | None = None,
    *,
    act_deb: str | None = None,
    act_fin_excl: str | None = None,
    iso_week_start: int | None = None,
    iso_week_end: int | None = None,
) -> dict[str, Any]:
    y = int(year) if year else ANNEE_DEFAUT
    adb = act_deb.strip() if isinstance(act_deb, str) else ""
    afn = act_fin_excl.strip() if isinstance(act_fin_excl, str) else ""
    if adb and afn and _valid_act_window_in_year(adb, afn, y):
        wlab = _format_inclusive_act_week_label(adb, afn)
        st = compute_season_state_act_window(roi, y, adb, afn)
        return {
            "state": st,
            "isoWeek": None,
            "weekLabel": ("Δ fenêtre · " + wlab) if wlab else None,
            "actDeb": adb,
            "actFinExcl": afn,
            "isoWeekStart": iso_week_start,
            "isoWeekEnd": iso_week_end,
        }
    raw = "" if iso_week is None else str(iso_week).strip()
    iw: int | None = None
    if raw != "":
        try:
            iw = int(raw)
        except ValueError:
            iw = None
    if iw is not None and 1 <= iw <= 53:
        aw = tw.act_window_from_iso_week(y, iw)
        st = compute_season_state_act_window(roi, y, aw["actDeb"], aw["actFinExcl"])
        return {
            "state": st,
            "isoWeek": iw,
            "weekLabel": tw.format_week_label(y, iw),
            "actDeb": aw["actDeb"],
            "actFinExcl": aw["actFinExcl"],
            "isoWeekStart": iw,
            "isoWeekEnd": iw,
        }
    st = compute_season_state(roi, y)
    return {
        "state": st,
        "isoWeek": None,
        "weekLabel": None,
        "actDeb": None,
        "actFinExcl": None,
        "isoWeekStart": None,
        "isoWeekEnd": None,
    }


def compute_state_for_delta_params(
    roi: ee.Geometry, year: int, iso_week: int | str | None
) -> tuple[dict[str, Any], int | None, str | None]:
    r = resolve_delta_compute(roi, year, iso_week)
    return r["state"], r["isoWeek"], r["weekLabel"]


def _rgb_thumb_url(rgb: ee.Image, roi: ee.Geometry) -> str:
    return rgb.getThumbURL({"dimensions": 200, "region": roi, "format": "png"})


def build_rgb_for_delta(
    ent: dict[str, Any],
    mn: float,
    mx: float,
    dw_prob_min_pct: float,
    state: dict[str, Any],
) -> ee.Image:
    mask_dw = None
    if ent["id"] == "dw" and state is not None:
        mask_dw = state["dwAct"].gte(float(dw_prob_min_pct) / 100.0)
    return delta_rgb_saturate_extents(ent["image"], mn, mx, mask_dw)


def get_map_tile_url_template(ee_obj: Any, vis_params: dict[str, Any] | None) -> str:
    mid = ee_obj.getMapId(vis_params if vis_params is not None else {})
    ee.data.getTileUrl(mid, 0, 0, 0)
    return mid["tile_fetcher"].url_format


def find_legend_entry(schemas: list[dict[str, Any]], layer_id: str) -> dict[str, Any]:
    for e in schemas:
        if e["id"] == layer_id:
            return e
    return schemas[0]


def get_config() -> dict[str, Any]:
    ctx = site_context()
    return {
        "defaultYear": ANNEE_DEFAUT,
        "years": ANNEES_DISPONIBLES,
        "defaultDeltaLayerId": "dw",
        "timelineIsoWeekMin": tw.iso_week_bound_min(),
        "timelineIsoWeekMax": tw.iso_week_bound_max(),
        "lon": ctx["lon"],
        "lat": ctx["lat"],
        "bufferM": ctx["buffer_m"],
        "paletteDelta": PALETTE_DELTA,
        "dwProbDefaultPct": 60,
        "timelineMode": "coverage"
        if (os.environ.get("MAP_TIMELINE_MODE") or "iso").strip().lower() == "coverage"
        else "iso",
        "timelineCoverageSourceDefault": "dw"
        if (os.environ.get("MAP_TIMELINE_COVERAGE_SOURCE") or "s2").strip().lower()
        == "dw"
        else "s2",
        "legend": [
            {
                "id": e["id"],
                "label": e["label"],
                "defaultMin": e["default_vis"]["min"],
                "defaultMax": e["default_vis"]["max"],
                "opacity": e["opacity"],
            }
            for e in create_legend_schemas()
        ],
        "ignitionAsset": (os.environ.get("USER_IGN_SURFACE_IMAGE_ID") or "").strip() or None,
    }


def meta_bounds(roi: ee.Geometry) -> dict[str, list[list[float]]]:
    info = roi.bounds().getInfo()
    coords = info["coordinates"][0]
    xs = [c[0] for c in coords]
    ys = [c[1] for c in coords]
    return {"bounds": [[min(ys), min(xs)], [max(ys), max(xs)]]}


def tile_stack_auxiliary(
    state: dict[str, Any], roi: ee.Geometry, point: ee.Geometry, user_asset_id: str
) -> list[dict[str, Any]]:
    ign = ign_rge_alti(roi)
    rgb_vis = {"bands": ["B4", "B3", "B2"], "min": 0, "max": 2600}
    wood = ["f7f7f7", "d9f0d1", "7fbc41", "2d731d", "#0d3d0d"]
    specs: list[dict[str, Any]] = [
        {
            "id": "rgb-s2-spring",
            "name": "RGB S2 — printemps",
            "ee": state["s2Act"]["med"],
            "vis": rgb_vis,
            "opacity": 1.0,
            "visible": False,
        },
        {
            "id": "ndvi-hiver",
            "name": "NDVI S2 — fin hiver",
            "ee": state["idxHi"].select("NDVI"),
            "vis": {"min": 0.08, "max": 0.72, "palette": wood},
            "opacity": 0.75,
            "visible": False,
        },
        {
            "id": "ndvi-printemps",
            "name": "NDVI S2 — printemps",
            "ee": state["idxAct"].select("NDVI"),
            "vis": {"min": 0.1, "max": 0.85, "palette": wood},
            "opacity": 0.78,
            "visible": False,
        },
        {
            "id": "s1-abs",
            "name": "S1 VH/VV — printemps",
            "ee": state["s1Act"],
            "vis": {"min": 0.05, "max": 0.65, "palette": ["#2c1810", "#daa96a", "#2b6dff"]},
            "opacity": 0.65,
            "visible": False,
        },
        {
            "id": "ls-abs",
            "name": "NDVI Landsat — printemps",
            "ee": state["lsAct"],
            "vis": {"min": 0.1, "max": 0.82, "palette": wood},
            "opacity": 0.65,
            "visible": False,
        },
        {
            "id": "ign-mnt",
            "name": "IGN RGE ALTI MNT",
            "ee": ign["mnt"],
            "vis": {"min": 60, "max": 220, "palette": ["#2d5016", "#7d9f5c", "#c4c4a8", "#988f82"]},
            "opacity": 0.72,
            "visible": False,
        },
        {
            "id": "ign-hill",
            "name": "Omnibrage MNT IGN",
            "ee": ign["hillshade"],
            "vis": {"min": 0, "max": 255},
            "opacity": 1.0,
            "visible": False,
        },
        {
            "id": "ign-slope",
            "name": "Pente",
            "ee": ign["slope"],
            "vis": {"min": 0, "max": 28, "palette": ["#f7f7f7", "#d9a441", "#8b2500"]},
            "opacity": 0.65,
            "visible": False,
        },
        {
            "id": "ign-src",
            "name": "SRC",
            "ee": ign["src"],
            "vis": {},
            "opacity": 0.55,
            "visible": False,
        },
        {
            "id": "gps",
            "name": "Point GPS",
            "ee": ee.Feature(point, {"name": "Point GPS"}),
            "vis": {"color": "FF0022", "pointSize": 12},
            "opacity": 1.0,
            "visible": True,
        },
    ]
    if user_asset_id:
        specs.append(
            {
                "id": "chm",
                "name": "CHM / MNS import",
                "ee": ee.Image(user_asset_id).clip(roi),
                "vis": {"min": 0, "max": 40, "palette": ["#fff7ea", "#2d8628", "#0d3d0d"]},
                "opacity": 0.88,
                "visible": False,
            }
        )

    out: list[dict[str, Any]] = []
    for i, s in enumerate(specs):
        url = get_map_tile_url_template(s["ee"], s["vis"])
        out.append(
            {
                "id": s["id"],
                "name": s["name"],
                "tileUrl": url,
                "opacity": s["opacity"],
                "visible": s["visible"],
                "zIndex": i,
            }
        )
    return out


def get_auxiliary_stack(year: Any) -> dict[str, Any]:
    ctx = site_context()
    roi = ctx["roi"]
    point = ctx["point"]
    y = int(year) if year not in (None, "") else ANNEE_DEFAUT
    st = compute_season_state(roi, y)
    ua = (os.environ.get("USER_IGN_SURFACE_IMAGE_ID") or "").strip()
    layers = tile_stack_auxiliary(st, roi, point, ua)
    bd = meta_bounds(roi)["bounds"]
    return {
        "year": y,
        "dates": st["dates"],
        "center": [ctx["lat"], ctx["lon"]],
        "zoom": 13,
        "bounds": bd,
        "layers": layers,
    }


def get_delta_tile_stack(
    *,
    year: int,
    layer_id: str,
    vmin: float,
    vmax: float,
    dw_prob_min_pct: float,
    iso_week: int | str | None = None,
    act_deb: str | None = None,
    act_fin_excl: str | None = None,
    iso_week_start: str | int | None = None,
    iso_week_end: str | int | None = None,
) -> dict[str, Any]:
    ctx = site_context()
    roi = ctx["roi"]
    y = int(year) if year else ANNEE_DEFAUT

    def _parse_maybe_int(o: Any) -> int | None:
        if o is None or o == "":
            return None
        try:
            v = int(str(o).strip())
        except ValueError:
            return None
        return v if 1 <= v <= 53 else None

    iw_s = _parse_maybe_int(iso_week_start)
    iw_e = _parse_maybe_int(iso_week_end)

    adb = act_deb.strip() if isinstance(act_deb, str) and act_deb.strip() else None
    afn = act_fin_excl.strip() if isinstance(act_fin_excl, str) and act_fin_excl.strip() else None

    r = resolve_delta_compute(
        roi,
        y,
        None if adb and afn else iso_week,
        act_deb=adb,
        act_fin_excl=afn,
        iso_week_start=iw_s,
        iso_week_end=iw_e,
    )
    st = r["state"]
    schemas = create_legend_schemas()
    bind_legend_images(st, schemas)
    ent = find_legend_entry(schemas, layer_id or "s2_NDVI")
    rgb = build_rgb_for_delta(ent, float(vmin), float(vmax), float(dw_prob_min_pct), st)
    tpl = get_map_tile_url_template(rgb, {})
    iw = r.get("isoWeek")
    wlab = r.get("weekLabel")
    return {
        "year": y,
        "layerId": ent["id"],
        "label": ent["label"],
        "tileUrl": tpl,
        "opacity": ent["opacity"],
        "bounds": meta_bounds(roi)["bounds"],
        "center": [ctx["lat"], ctx["lon"]],
        "zoom": 13,
        "isoWeek": iw,
        "weekLabel": wlab,
        "actDeb": r.get("actDeb"),
        "actFinExcl": r.get("actFinExcl"),
        "isoWeekStart": r.get("isoWeekStart"),
        "isoWeekEnd": r.get("isoWeekEnd"),
    }


def get_delta_thumb_url(
    *,
    year: int,
    layer_id: str,
    vmin: float,
    vmax: float,
    dw_prob_min_pct: float,
    iso_week: int | str | None,
    act_deb: str | None = None,
    act_fin_excl: str | None = None,
    iso_week_start: str | int | None = None,
    iso_week_end: str | int | None = None,
) -> dict[str, Any]:
    ctx = site_context()
    roi = ctx["roi"]
    y = int(year) if year else ANNEE_DEFAUT

    def _parse_maybe_int(o: Any) -> int | None:
        if o is None or o == "":
            return None
        try:
            v = int(str(o).strip())
        except ValueError:
            return None
        return v if 1 <= v <= 53 else None

    iw_s = _parse_maybe_int(iso_week_start)
    iw_e = _parse_maybe_int(iso_week_end)
    adb = act_deb.strip() if isinstance(act_deb, str) and act_deb.strip() else None
    afn = act_fin_excl.strip() if isinstance(act_fin_excl, str) and act_fin_excl.strip() else None

    r = resolve_delta_compute(
        roi,
        y,
        None if adb and afn else iso_week,
        act_deb=adb,
        act_fin_excl=afn,
        iso_week_start=iw_s,
        iso_week_end=iw_e,
    )
    st = r["state"]
    schemas = create_legend_schemas()
    bind_legend_images(st, schemas)
    ent = find_legend_entry(schemas, layer_id or "s2_NDVI")
    rgb = build_rgb_for_delta(ent, float(vmin), float(vmax), float(dw_prob_min_pct), st)
    thumb = ee_tile_u.ee_tile_oauth_fetch_url(_rgb_thumb_url(rgb, roi))
    return {
        "year": y,
        "layerId": ent["id"],
        "label": ent["label"],
        "thumbUrl": thumb,
        "isoWeek": r.get("isoWeek"),
        "weekLabel": r.get("weekLabel"),
        "actDeb": r.get("actDeb"),
        "actFinExcl": r.get("actFinExcl"),
        "isoWeekStart": r.get("isoWeekStart"),
        "isoWeekEnd": r.get("isoWeekEnd"),
    }


_COVERAGE_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}


def _coverage_ttl_sec() -> float:
    try:
        return max(
            60.0, float(os.environ.get("MAP_TIMELINE_COVERAGE_CACHE_SEC") or "21600")
        )
    except ValueError:
        return 21600.0


def _timeline_segment_merged(year: int, iso_s: int, iso_e: int) -> dict[str, Any]:
    aw_s = tw.act_window_from_iso_week(year, iso_s)
    aw_e = tw.act_window_from_iso_week(year, iso_e)
    n = iso_e - iso_s + 1
    if iso_s == iso_e:
        label = tw.format_week_label(year, iso_s)
    else:
        ext = _format_inclusive_act_week_label(aw_s["actDeb"], aw_e["actFinExcl"])
        label = f"S{iso_s}–S{iso_e} · {n} sem."
        if ext:
            label = f"{label} · {ext}"
    return {
        "isoWeekStart": iso_s,
        "isoWeekEnd": iso_e,
        "actDeb": aw_s["actDeb"],
        "actFinExcl": aw_e["actFinExcl"],
        "weekCount": n,
        "label": label,
    }


def _timeline_segments_from_counted(year: int, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Un segment par semaine ISO avec données (grille semaine-par-semaine, sans fusion consécutive)."""
    valid: list[int] = []
    for row in rows:
        try:
            iw = int(row.get("isoWeek", 0))
            ic = int(row.get("imageCount", 0))
        except (TypeError, ValueError):
            continue
        if 1 <= iw <= 53 and ic > 0:
            valid.append(iw)
    valid.sort()
    return [_timeline_segment_merged(year, w, w) for w in valid]


def _fetch_week_coverage_rows(
    roi: ee.Geometry,
    year: int,
    iso_lo: int,
    iso_hi: int,
    coverage_src: str,
) -> list[dict[str, Any]]:
    feats: list[ee.Feature] = []
    src = coverage_src.strip().lower()
    cs = src if src == "dw" else "s2"
    for w in range(iso_lo, iso_hi + 1):
        aw = tw.act_window_from_iso_week(year, w)
        cnt = (
            _dw_scene_count_between(roi, aw["actDeb"], aw["actFinExcl"])
            if cs == "dw"
            else _s2_masked_scene_count(roi, aw["actDeb"], aw["actFinExcl"])
        )
        feats.append(
            ee.Feature(
                None,
                {
                    "isoWeek": w,
                    "actDeb": aw["actDeb"],
                    "actFinExcl": aw["actFinExcl"],
                    "imageCount": cnt,
                },
            )
        )
    fc = ee.FeatureCollection(feats)
    info = fc.getInfo()
    rows_out: list[dict[str, Any]] = []
    if not isinstance(info, dict):
        raise RuntimeError("Réponse EE vide (timeline/coverage).")
    for ft in info.get("features", []):
        pr = (ft.get("properties") or {}) if isinstance(ft, dict) else {}
        rows_out.append(
            {
                "isoWeek": int(pr.get("isoWeek", 0) or 0),
                "actDeb": str(pr.get("actDeb") or ""),
                "actFinExcl": str(pr.get("actFinExcl") or ""),
                "imageCount": int(pr.get("imageCount", 0) or 0),
            }
        )
    return rows_out


def get_timeline_coverage(
    year: int | str | None,
    coverage_source: str = "s2",
    *,
    include_weeks_detail: bool = False,
) -> dict[str, Any]:
    ctx = site_context()
    roi = ctx["roi"]
    lon = float(ctx["lon"])
    lat = float(ctx["lat"])
    buf = int(ctx["buffer_m"])
    y = int(year) if year not in (None, "") else ANNEE_DEFAUT
    cs_raw = coverage_source.strip().lower() if coverage_source else "s2"
    src = "dw" if cs_raw == "dw" else "s2"
    lo = tw.iso_week_bound_min()
    hi = tw.iso_week_bound_max()
    if lo > hi:
        lo, hi = hi, lo
    key = "|".join(str(x) for x in [lon, lat, buf, y, lo, hi, src])
    now = time.time()
    hit = _COVERAGE_CACHE.get(key)
    if hit and hit[0] > now:
        cached = hit[1]
        out_cached: dict[str, Any] = {
            "year": y,
            "coverageSource": src,
            "segments": _timeline_segments_from_counted(y, cached),
        }
        if include_weeks_detail:
            out_cached["weeksDetail"] = cached
        return out_cached
    rows = _fetch_week_coverage_rows(roi, y, lo, hi, src)
    _COVERAGE_CACHE[key] = (now + _coverage_ttl_sec(), rows)
    out_cov: dict[str, Any] = {
        "year": y,
        "coverageSource": src,
        "segments": _timeline_segments_from_counted(y, rows),
    }
    if include_weeks_detail:
        out_cov["weeksDetail"] = rows
    return out_cov


def get_timeline_weeks_meta(year: int | str | None) -> dict[str, Any]:
    y = int(year) if year not in (None, "") else ANNEE_DEFAUT
    d = season_dates_for_year(y)
    return {
        "year": y,
        "season": {
            "printempsDeb": d["printempsDeb"],
            "printempsFinExcl": d["printempsFinExcl"],
            "finHiverDeb": d["finHiverDeb"],
            "finHiverFinExcl": d["finHiverFinExcl"],
        },
        "weeks": tw.list_timeline_weeks(y),
    }
