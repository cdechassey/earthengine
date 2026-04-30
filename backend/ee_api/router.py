"""Vues API carto — même contrat que ``py_map/map_api.py`` (FastAPI)."""

from __future__ import annotations

import asyncio
import logging
import os
from functools import partial
from urllib.parse import urlparse

from django.conf import settings
from django.core.cache import cache
from django.http import HttpRequest, HttpResponse
from google.auth.transport.requests import AuthorizedSession
import ee
from ninja import Router, Schema
from ninja.errors import HttpError
from ninja.security import django_auth

from ee_api.json_cache import cache_key_for_request
from py_map import densite_mirror as dm
from py_map import ee_runtime as ee_rt
from py_map import ee_tile_cache as tile_cache
from py_map import ee_tile_url as ee_tile_u
from py_map import map_handlers as mh
from py_map import deeptrail_lidar_hd as deeptrail_paths
from py_map.deeptrail_lidar_hd import DeepTrailChildProcessError, DeepTrailDependencyError
from py_map import lidar_path_detect as lidar_paths
from py_map.leaflet_session import build_map_session as build_leaflet_session
from py_map.site_request import site_context_from_params

logger = logging.getLogger(__name__)

map_public_router = Router(tags=["map-public"])
map_router = Router(tags=["map"], auth=django_auth)


class LidarPathsDetectIn(Schema):
    west: float
    south: float
    east: float
    north: float
    zoom: int = 17
    engine: str = "classic"
    layer: str = "mnt"
    texture_window: int = 5
    context_window: int = 33
    path_score_percentile: float = 72.0
    directional_line_half_px: int | None = None
    directional_angles: int = 18
    min_major_axis_px: float = 32.0
    use_frangi: bool = True
    simplify_m: float = 1.2
    deeptrail_ndtm_radius_m: float = 6.0
    deeptrail_prob_threshold: int = 50
    deeptrail_min_cc_pixels: int = 50


def _require_ee() -> None:
    if not ee_rt.ee_is_ready():
        raise HttpError(503, ee_rt.ee_busy_detail())


def _site_float(name: str, request: HttpRequest) -> float | None:
    raw = request.GET.get(name)
    if raw in (None, ""):
        return None
    try:
        return float(raw)
    except ValueError:
        raise HttpError(400, f"Paramètre {name} invalide") from None


def _site_int(name: str, request: HttpRequest) -> int | None:
    raw = request.GET.get(name)
    if raw in (None, ""):
        return None
    try:
        return int(raw)
    except ValueError:
        raise HttpError(400, f"Paramètre {name} invalide") from None


def _with_site(request: HttpRequest, fn):
    elon = _site_float("eeLon", request)
    elat = _site_float("eeLat", request)
    ebuf = _site_int("eeBufferM", request)
    try:
        with site_context_from_params(elon, elat, ebuf):
            return fn()
    except ValueError as e:
        raise HttpError(400, str(e)) from e


def _cached_json(
    prefix: str, request: HttpRequest, ttl: int, compute
):
    if ttl <= 0:
        return compute()
    key = cache_key_for_request(prefix, request)
    hit = cache.get(key)
    if hit is not None:
        return hit
    data = compute()
    cache.set(key, data, ttl)
    return data


@map_router.get("/session")
def api_session(request: HttpRequest):
    def inner():
        _require_ee()
        try:
            return build_leaflet_session()
        except Exception as exc:
            logger.exception("/api/session")
            raise HttpError(500, str(exc)) from exc

    return _with_site(request, inner)


@map_router.get("/map/config")
def map_config(request: HttpRequest):
    def inner():
        _require_ee()
        return dm.get_config()

    return _with_site(
        request,
        lambda: _cached_json(
            "cfg",
            request,
            settings.MAP_JSON_CACHE_TTL_SEC,
            inner,
        ),
    )


@map_router.get("/map/tiles/aux")
def map_tiles_aux(request: HttpRequest, year: str | None = None):
    def inner():
        _require_ee()
        try:
            return dm.get_auxiliary_stack(year)
        except Exception as e:
            raise HttpError(500, str(e)) from e

    return _with_site(
        request,
        lambda: _cached_json(
            "aux",
            request,
            settings.MAP_JSON_CACHE_TTL_SEC,
            inner,
        ),
    )


@map_router.get("/map/timeline/coverage")
def map_timeline_coverage(
    request: HttpRequest,
    year: str | None = None,
    coverageSource: str = "s2",
    debug: bool = False,
):
    try:
        yf = float(year) if year is not None else 0
        y = int(yf) if yf else dm.ANNEE_DEFAUT
    except ValueError:
        y = dm.ANNEE_DEFAUT

    try:
        ttl = int(os.environ.get("MAP_TIMELINE_COVERAGE_CACHE_SEC", "21600"))
    except (TypeError, ValueError):
        ttl = 21600

    def inner():
        _require_ee()
        try:
            return dm.get_timeline_coverage(
                y, coverage_source=coverageSource or "s2", include_weeks_detail=debug
            )
        except Exception as exc:
            logger.exception("/api/map/timeline/coverage")
            raise HttpError(500, str(exc)) from exc

    return _with_site(
        request,
        lambda: _cached_json("cov", request, ttl, inner),
    )


@map_router.get("/map/timeline/weeks")
def map_timeline_weeks(request: HttpRequest, year: str | None = None):
    try:
        yf = float(year) if year is not None else 0
        y = int(yf) if yf else dm.ANNEE_DEFAUT
    except ValueError:
        y = dm.ANNEE_DEFAUT

    def inner():
        _require_ee()
        return dm.get_timeline_weeks_meta(y)

    return _with_site(
        request,
        lambda: _cached_json(
            "weeks",
            request,
            settings.MAP_JSON_CACHE_TTL_SEC,
            inner,
        ),
    )


@map_router.get("/map/tiles/delta/thumb")
def map_tiles_delta_thumb(
    request: HttpRequest,
    year: float | None = None,
    isoWeek: str | None = None,
    actDeb: str | None = None,
    actFinExcl: str | None = None,
    isoWeekStart: str | None = None,
    isoWeekEnd: str | None = None,
    layerId: str = "s2_NDVI",
    vmin: float | None = None,
    vmax: float | None = None,
    dwMin: float | None = None,
):
    def inner():
        _require_ee()
        try:
            kw = mh.delta_kw_from_query(
                year=year,
                layer_id=layerId,
                vmin=vmin,
                vmax=vmax,
                dw_min=dwMin,
                iso_week=isoWeek,
                act_deb=actDeb,
                act_fin_excl=actFinExcl,
                iso_week_start=isoWeekStart,
                iso_week_end=isoWeekEnd,
                iso_week_strip=False,
            )
            return dm.get_delta_thumb_url(**kw)
        except Exception as exc:
            logger.exception("/api/map/tiles/delta/thumb")
            raise HttpError(500, str(exc)) from exc

    return _with_site(
        request,
        lambda: _cached_json(
            "thumb",
            request,
            settings.MAP_THUMB_JSON_CACHE_TTL_SEC,
            inner,
        ),
    )


@map_router.get("/map/tiles/delta")
def map_tiles_delta(
    request: HttpRequest,
    year: float | None = None,
    isoWeek: str | None = None,
    actDeb: str | None = None,
    actFinExcl: str | None = None,
    isoWeekStart: str | None = None,
    isoWeekEnd: str | None = None,
    layerId: str = "s2_NDVI",
    vmin: float | None = None,
    vmax: float | None = None,
    dwMin: float | None = None,
):
    def inner():
        _require_ee()
        try:
            kw = mh.delta_kw_from_query(
                year=year,
                layer_id=layerId,
                vmin=vmin,
                vmax=vmax,
                dw_min=dwMin,
                iso_week=isoWeek,
                act_deb=actDeb,
                act_fin_excl=actFinExcl,
                iso_week_start=isoWeekStart,
                iso_week_end=isoWeekEnd,
                iso_week_strip=True,
            )
            return dm.get_delta_tile_stack(**kw)
        except Exception as exc:
            logger.exception("/api/map/tiles/delta")
            raise HttpError(500, str(exc)) from exc

    return _with_site(
        request,
        lambda: _cached_json(
            "delta",
            request,
            settings.MAP_JSON_CACHE_TTL_SEC,
            inner,
        ),
    )


@map_router.post("/map/lidar-paths/detect")
async def map_lidar_paths_detect(request: HttpRequest, body: LidarPathsDetectIn):
    """
    Détection async de chemins (LiDAR HD IGN) sur une emprise WebMercator.
    Le calcul lourd est délégué à un thread ; Earth Engine n'est pas requis.
    """
    api_key = (
        (os.environ.get("IGN_GEOPF_API_KEY") or os.environ.get("VITE_IGN_GEOPF_API_KEY") or "")
        .strip()
        or None
    )
    loop = asyncio.get_running_loop()
    eng = (body.engine or "classic").strip().lower()
    if eng == "deeptrail":
        fn = partial(
            deeptrail_paths.detect_paths_deeptrail_geojson,
            west=body.west,
            south=body.south,
            east=body.east,
            north=body.north,
            zoom=body.zoom,
            layer_key=body.layer,
            api_key=api_key,
            simplify_m=body.simplify_m,
            ndtm_radius_m=body.deeptrail_ndtm_radius_m,
            prob_threshold=body.deeptrail_prob_threshold,
            min_cc_pixels=body.deeptrail_min_cc_pixels,
        )
    elif eng in ("classic", "directional", ""):
        fn = partial(
            lidar_paths.detect_paths_geojson,
            west=body.west,
            south=body.south,
            east=body.east,
            north=body.north,
            zoom=body.zoom,
            layer_key=body.layer,
            api_key=api_key,
            texture_window=body.texture_window,
            context_window=body.context_window,
            path_score_percentile=body.path_score_percentile,
            directional_line_half_px=body.directional_line_half_px,
            directional_angles=body.directional_angles,
            min_major_axis_px=body.min_major_axis_px,
            use_frangi=body.use_frangi,
            simplify_m=body.simplify_m,
        )
    else:
        raise HttpError(400, f"Moteur inconnu : {body.engine!r} (classic | deeptrail).")
    try:
        return await loop.run_in_executor(None, fn)
    except ValueError as exc:
        raise HttpError(400, str(exc)) from exc
    except DeepTrailDependencyError as exc:
        raise HttpError(503, str(exc)) from exc
    except DeepTrailChildProcessError as exc:
        raise HttpError(503, str(exc)) from exc
    except RuntimeError as exc:
        raise HttpError(502, str(exc)) from exc
    except Exception as exc:
        logger.exception("/api/map/lidar-paths/detect")
        raise HttpError(500, str(exc)) from exc


@map_router.get("/map/tiles/ee-fetch")
def map_tile_ee_proxy(request: HttpRequest, u: str):
    _require_ee()
    u = (u or "").strip()
    if len(u) < 24:
        raise HttpError(400, "URL tuile invalide")
    parsed = urlparse(u)
    if parsed.scheme != "https":
        raise HttpError(400, "Schéma refusé (HTTPS uniquement).")
    host = (parsed.hostname or "").lower()
    if host != "earthengine.googleapis.com":
        raise HttpError(400, "Hôte refusé (EE uniquement).")
    u = ee_tile_u.ee_tile_oauth_fetch_url(u)
    try:
        creds = ee.data.get_persistent_credentials()
    except Exception as exc:
        logger.exception("/api/map/tiles/ee-fetch credentials")
        raise HttpError(503, str(exc)) from exc

    mx_age = tile_cache.ee_tile_http_max_age_sec()
    hdr_hit = {"X-Ee-Tile-Cache": "HIT"}
    if mx_age > 0:
        hdr_hit["Cache-Control"] = f"public, max-age={mx_age}"

    hit = tile_cache.ee_tile_cache_get(u)
    if hit is not None:
        body_b, ctype_h = hit
        return HttpResponse(body_b, content_type=ctype_h, headers=hdr_hit)

    session = AuthorizedSession(creds)
    try:
        resp = session.get(u, timeout=120)
    except Exception as exc:
        logger.exception("/api/map/tiles/ee-fetch http")
        raise HttpError(502, str(exc)) from exc
    if resp.status_code != 200:
        raise HttpError(
            resp.status_code if 400 <= resp.status_code < 600 else 502,
            (resp.text or "")[:512],
        )
    ctype = resp.headers.get("content-type") or "image/png"
    tile_cache.ee_tile_cache_put(u, resp.content, ctype)
    hdr_miss = {"X-Ee-Tile-Cache": "MISS"}
    if mx_age > 0:
        hdr_miss["Cache-Control"] = f"public, max-age={mx_age}"
    return HttpResponse(resp.content, content_type=ctype, headers=hdr_miss)


@map_public_router.get("/health/oauth")
def health_oauth(request: HttpRequest):
    return {"ok": True, "backend": "django", "ee_project": os.environ.get("EE_PROJECT_ID")}


@map_public_router.get("/health")
def root_health(request: HttpRequest):
    return {
        "ok": True,
        "ee_ready": ee_rt.ee_is_ready(),
        "ee_project": os.environ.get("EE_PROJECT_ID"),
        "ee_init_error": ee_rt.ee_init_error(),
    }
