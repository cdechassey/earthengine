"""FastAPI : mêmes routes que server/densiteMapApi.js mais avec OAuth Python."""

from __future__ import annotations

import logging
import math
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Query

from py_map import densite_mirror as dm
from py_map.leaflet_session import build_map_session as build_leaflet_session
from py_map.load_env import load_env
from py_map.ee_oauth import initialize_project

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


@app.get("/api/session")
def api_leaflet_session() -> dict:
    """Legacy Leaflet (`public/app.js`) — même charge utile que `server/eePipeline.buildMapSession`."""
    require_ee()
    try:
        return build_leaflet_session()
    except Exception as exc:
        logger.exception("/api/session")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/map/config")
def map_config() -> dict:
    require_ee()
    return dm.get_config()


@app.get("/api/map/tiles/aux")
def map_tiles_aux(year: str | None = Query(None)) -> dict:
    require_ee()
    try:
        return dm.get_auxiliary_stack(year)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@app.get("/api/map/timeline/weeks")
def map_timeline_weeks(year: str | None = Query(None)) -> dict:
    require_ee()
    try:
        yf = float(year) if year is not None else 0
        y = int(yf) if yf else dm.ANNEE_DEFAUT
    except ValueError:
        y = dm.ANNEE_DEFAUT
    return dm.get_timeline_weeks_meta(y)


@app.get("/api/map/tiles/delta/thumb")
def map_tiles_delta_thumb(
    year: float | None = Query(None),
    isoWeek: str | None = Query(None),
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
        return dm.get_delta_thumb_url(
            year=y_int,
            layer_id=layerId,
            vmin=vmin_n,
            vmax=vmax_n,
            dw_prob_min_pct=dw,
            iso_week=isoWeek,
        )
    except Exception as exc:
        logger.exception("/api/map/tiles/delta/thumb")
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.get("/api/map/tiles/delta")
def map_tiles_delta(
    year: float | None = Query(None),
    iso_week: str | None = Query(None, alias="isoWeek"),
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
        return dm.get_delta_tile_stack(
            year=y_int,
            layer_id=layerId,
            vmin=vmin_n,
            vmax=vmax_n,
            dw_prob_min_pct=dw,
            iso_week=iso_week.strip() if iso_week else None,
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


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
