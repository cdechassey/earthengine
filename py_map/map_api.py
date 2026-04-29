"""FastAPI : mêmes routes que server/densiteMapApi.js mais avec OAuth Python."""

from __future__ import annotations

import logging
import math
import os
from contextlib import asynccontextmanager
from typing import Annotated, AsyncIterator
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.responses import Response

from google.auth.transport.requests import AuthorizedSession
import ee

from py_map import densite_mirror as dm
from py_map.leaflet_session import build_map_session as build_leaflet_session
from py_map.load_env import load_env
from py_map.ee_oauth import initialize_project
from py_map import ee_tile_cache as tile_cache

load_env()

logger = logging.getLogger(__name__)

@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.ee_ready = False
    app.state.ee_init_error = None
    try:
        initialize_project()
        app.state.ee_ready = True
    except Exception as e:
        app.state.ee_init_error = str(e).strip()
        logger.exception(
            "Initialisation Earth Engine échouée — corriger EE_PROJECT_ID / OAuth puis relancer map:oauth."
        )
        app.state.ee_ready = False
    yield


app = FastAPI(title="Earth Engine map (OAuth)", lifespan=lifespan)


def _ee_busy_detail() -> str:
    hint = getattr(app.state, "ee_init_error", None) or ""
    sfx = f" Cause : {hint}" if hint else ""
    return (
        "Earth Engine non initialisé dans l’API OAuth."
        + sfx
        + " Vérifier EE_PROJECT_ID (ID du projet GCP), l’activation de l’API Earth Engine sur ce projet "
        + "et que « npm run map:oauth » tourne sur le port 3050 (OAuth : npm run ee:oauth si besoin)."
    )


def require_ee() -> None:
    if not getattr(app.state, "ee_ready", False):
        raise HTTPException(status_code=503, detail=_ee_busy_detail())


async def bind_ee_site(
    ee_lon: float | None = Query(None, alias="eeLon"),
    ee_lat: float | None = Query(None, alias="eeLat"),
    ee_buffer_m: int | None = Query(None, alias="eeBufferM"),
) -> AsyncIterator[None]:
    """Surcharge EE_LON/EE_LAT/EE_BUFFER_M pour cette requête (aligné carte / calques Δ).

    Async generator sans @asynccontextmanager : FastAPI enveloppe déjà avec
    asynccontextmanager() — sinon double enveloppe → TypeError au resolve.

    Async pour que set/reset du ContextVar restent sur le thread asyncio — avec une
    dépendance sync-generator, FastAPI exécute __exit__ dans un worker thread et
    ContextVar.reset(token) lève « created in a different Context ».
    """
    if ee_lon is None and ee_lat is None and ee_buffer_m is None:
        yield
        return
    try:
        ctx = dm.make_site_override(ee_lon, ee_lat, ee_buffer_m)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    tok = dm.SITE_CONTEXT_OVERRIDE.set(ctx)
    try:
        yield
    finally:
        dm.SITE_CONTEXT_OVERRIDE.reset(tok)


SiteDep = Annotated[None, Depends(bind_ee_site)]


@app.get("/api/session")
def api_leaflet_session(_site: SiteDep) -> dict:
    """Legacy Leaflet (`public/app.js`) — même charge utile que `server/eePipeline.buildMapSession`."""
    require_ee()
    try:
        return build_leaflet_session()
    except Exception as exc:
        logger.exception("/api/session")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/map/config")
def map_config(_site: SiteDep) -> dict:
    require_ee()
    return dm.get_config()


@app.get("/api/map/tiles/aux")
def map_tiles_aux(_site: SiteDep, year: str | None = Query(None)) -> dict:
    require_ee()
    try:
        return dm.get_auxiliary_stack(year)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.get("/api/map/timeline/coverage")
def map_timeline_coverage(
    _site: SiteDep,
    year: str | None = Query(None),
    coverageSource: str = Query("s2"),
    debug: bool = Query(False),
) -> dict:
    require_ee()
    try:
        yf = float(year) if year is not None else 0
        y = int(yf) if yf else dm.ANNEE_DEFAUT
    except ValueError:
        y = dm.ANNEE_DEFAUT
    try:
        return dm.get_timeline_coverage(
            y, coverage_source=coverageSource or "s2", include_weeks_detail=debug
        )
    except Exception as exc:
        logger.exception("/api/map/timeline/coverage")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/map/timeline/weeks")
def map_timeline_weeks(_site: SiteDep, year: str | None = Query(None)) -> dict:
    require_ee()
    try:
        yf = float(year) if year is not None else 0
        y = int(yf) if yf else dm.ANNEE_DEFAUT
    except ValueError:
        y = dm.ANNEE_DEFAUT
    return dm.get_timeline_weeks_meta(y)


@app.get("/api/map/tiles/delta/thumb")
def map_tiles_delta_thumb(
    _site: SiteDep,
    year: float | None = Query(None),
    isoWeek: str | None = Query(None),
    actDeb: str | None = Query(None),
    actFinExcl: str | None = Query(None),
    isoWeekStart: str | None = Query(None),
    isoWeekEnd: str | None = Query(None),
    layerId: str = Query("s2_NDVI"),
    vmin: float | None = Query(None),
    vmax: float | None = Query(None),
    dwMin: float | None = Query(None),
) -> dict:
    defaults = dm.create_legend_schemas()
    vmin_n = float(vmin) if vmin is not None else math.nan
    vmax_n = float(vmax) if vmax is not None else math.nan
    for e in defaults:
        if e["id"] == layerId:
            if not math.isfinite(vmin_n):
                vmin_n = float(e["default_vis"]["min"])
            if not math.isfinite(vmax_n):
                vmax_n = float(e["default_vis"]["max"])
            break
    y_int = int(year) if year is not None and math.isfinite(float(year)) else dm.ANNEE_DEFAUT
    dw = float(dwMin) if dwMin is not None else 60.0
    require_ee()
    try:
        adb = actDeb.strip() if actDeb and str(actDeb).strip() else None
        afn = actFinExcl.strip() if actFinExcl and str(actFinExcl).strip() else None
        return dm.get_delta_thumb_url(
            year=y_int,
            layer_id=layerId,
            vmin=vmin_n,
            vmax=vmax_n,
            dw_prob_min_pct=dw,
            iso_week=None if adb and afn else isoWeek,
            act_deb=adb if adb and afn else None,
            act_fin_excl=afn if adb and afn else None,
            iso_week_start=isoWeekStart,
            iso_week_end=isoWeekEnd,
        )
    except Exception as exc:
        logger.exception("/api/map/tiles/delta/thumb")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/map/tiles/delta")
def map_tiles_delta(
    _site: SiteDep,
    year: float | None = Query(None),
    iso_week: str | None = Query(None, alias="isoWeek"),
    actDeb: str | None = Query(None),
    actFinExcl: str | None = Query(None),
    isoWeekStart: str | None = Query(None),
    isoWeekEnd: str | None = Query(None),
    layerId: str = Query("s2_NDVI"),
    vmin: float | None = Query(None),
    vmax: float | None = Query(None),
    dwMin: float | None = Query(None),
) -> dict:
    defaults = dm.create_legend_schemas()
    vmin_n = float(vmin) if vmin is not None else math.nan
    vmax_n = float(vmax) if vmax is not None else math.nan
    for e in defaults:
        if e["id"] == layerId:
            if not math.isfinite(vmin_n):
                vmin_n = float(e["default_vis"]["min"])
            if not math.isfinite(vmax_n):
                vmax_n = float(e["default_vis"]["max"])
            break
    y_int = int(year) if year is not None and math.isfinite(float(year)) else dm.ANNEE_DEFAUT
    dw = float(dwMin) if dwMin is not None else 60.0
    require_ee()
    try:
        adb = actDeb.strip() if actDeb and str(actDeb).strip() else None
        afn = actFinExcl.strip() if actFinExcl and str(actFinExcl).strip() else None
        return dm.get_delta_tile_stack(
            year=y_int,
            layer_id=layerId,
            vmin=vmin_n,
            vmax=vmax_n,
            dw_prob_min_pct=dw,
            iso_week=(
                None if adb and afn else (iso_week.strip() if iso_week else None)
            ),
            act_deb=adb if adb and afn else None,
            act_fin_excl=afn if adb and afn else None,
            iso_week_start=isoWeekStart,
            iso_week_end=isoWeekEnd,
        )
    except Exception as exc:
        logger.exception("/api/map/tiles/delta")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/map/tiles/ee-fetch")
def map_tile_ee_proxy(
    u: str = Query(
        ...,
        min_length=24,
        description="URL HTTPS d'une tuile PNG/JPEG Earth Engine.",
    ),
) -> Response:
    """Le JSON /tiles/delta renvoie un modèle d’URL ; Mapbox GL charge les PNG en cross‑origin.
    Sans clé Cloud API (?key=) le navigateur n’envoie pas OAuth — ce proxy utilise les jetons EE du serveur.
    """
    require_ee()
    u = u.strip()
    parsed = urlparse(u)
    if parsed.scheme != "https":
        raise HTTPException(status_code=400, detail="Schéma refusé (HTTPS uniquement).")
    host = (parsed.hostname or "").lower()
    if host != "earthengine.googleapis.com":
        raise HTTPException(status_code=400, detail="Hôte refusé (EE uniquement).")
    try:
        creds = ee.data.get_persistent_credentials()
    except Exception as exc:
        logger.exception("/api/map/tiles/ee-fetch credentials")
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    mx_age = tile_cache.ee_tile_http_max_age_sec()
    hdr_hit: dict[str, str] = {"X-Ee-Tile-Cache": "HIT"}
    if mx_age > 0:
        hdr_hit["Cache-Control"] = f"public, max-age={mx_age}"

    hit = tile_cache.ee_tile_cache_get(u)
    if hit is not None:
        body_b, ctype_h = hit
        return Response(content=body_b, media_type=ctype_h, headers=hdr_hit)

    session = AuthorizedSession(creds)
    try:
        resp = session.get(u, timeout=120)
    except Exception as exc:
        logger.exception("/api/map/tiles/ee-fetch http")
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if resp.status_code != 200:
        raise HTTPException(
            status_code=resp.status_code if 400 <= resp.status_code < 600 else 502,
            detail=(resp.text or "")[:512],
        )
    ctype = resp.headers.get("content-type") or "image/png"
    tile_cache.ee_tile_cache_put(u, resp.content, ctype)
    hdr_miss: dict[str, str] = {"X-Ee-Tile-Cache": "MISS"}
    if mx_age > 0:
        hdr_miss["Cache-Control"] = f"public, max-age={mx_age}"
    return Response(content=resp.content, media_type=ctype, headers=hdr_miss)


@app.get("/api/health/oauth")
def health_oauth() -> dict:
    return {"ok": True, "backend": "python-oauth", "ee_project": os.environ.get("EE_PROJECT_ID")}


@app.get("/health")
def root_health() -> dict:
    return {
        "ok": True,
        "ee_ready": getattr(app.state, "ee_ready", False),
        "ee_project": os.environ.get("EE_PROJECT_ID"),
        "ee_init_error": getattr(app.state, "ee_init_error", None),
    }
