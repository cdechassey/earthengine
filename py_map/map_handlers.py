"""Paramètres normalisés pour les endpoints Δ (évite la duplication FastAPI / Django)."""

from __future__ import annotations

import math
from typing import Any

from py_map import densite_mirror as dm


def delta_kw_from_query(
    *,
    year: float | None,
    layer_id: str,
    vmin: float | None,
    vmax: float | None,
    dw_min: float | None,
    iso_week: str | None,
    act_deb: str | None,
    act_fin_excl: str | None,
    iso_week_start: str | None,
    iso_week_end: str | None,
    iso_week_strip: bool = True,
) -> dict[str, Any]:
    defaults = dm.create_legend_schemas()
    vmin_n = float(vmin) if vmin is not None else math.nan
    vmax_n = float(vmax) if vmax is not None else math.nan
    for e in defaults:
        if e["id"] == layer_id:
            if not math.isfinite(vmin_n):
                vmin_n = float(e["default_vis"]["min"])
            if not math.isfinite(vmax_n):
                vmax_n = float(e["default_vis"]["max"])
            break
    y_int = (
        int(year) if year is not None and math.isfinite(float(year)) else dm.ANNEE_DEFAUT
    )
    dw = float(dw_min) if dw_min is not None else 60.0
    adb = act_deb.strip() if act_deb and str(act_deb).strip() else None
    afn = act_fin_excl.strip() if act_fin_excl and str(act_fin_excl).strip() else None
    iw = None
    if not (adb and afn):
        if iso_week_strip:
            iw = iso_week.strip() if iso_week else None
        else:
            iw = iso_week
    return {
        "year": y_int,
        "layer_id": layer_id,
        "vmin": vmin_n,
        "vmax": vmax_n,
        "dw_prob_min_pct": dw,
        "iso_week": iw,
        "act_deb": adb if adb and afn else None,
        "act_fin_excl": afn if adb and afn else None,
        "iso_week_start": iso_week_start,
        "iso_week_end": iso_week_end,
    }
