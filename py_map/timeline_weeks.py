"""Semaines ISO (UTC) pour la frise Δ — même logique que server/timelineWeeks.js."""

from __future__ import annotations

from datetime import date, timedelta
import os

DEFAULT_ISO_WEEK_MIN = 1
DEFAULT_ISO_WEEK_MAX = 56


def iso_week_bound_min() -> int:
    raw = os.environ.get("MAP_TIMELINE_ISO_WEEK_MIN") or str(DEFAULT_ISO_WEEK_MIN)
    try:
        v = int(raw)
        return max(1, min(53, v))
    except ValueError:
        return DEFAULT_ISO_WEEK_MIN


def iso_week_bound_max() -> int:
    raw = os.environ.get("MAP_TIMELINE_ISO_WEEK_MAX") or str(DEFAULT_ISO_WEEK_MAX)
    try:
        v = int(raw)
        return max(1, min(53, v))
    except ValueError:
        return DEFAULT_ISO_WEEK_MAX


def iso_week_monday(year: int, iso_week: int) -> date:
    """Premier jour (lundi) de la semaine ISO ``iso_week`` dans l’année ``year``."""
    jan_4 = date(year, 1, 4)
    week_1_mon = jan_4 - timedelta(days=jan_4.isoweekday() - 1)
    return week_1_mon + timedelta(weeks=iso_week - 1)


def act_window_from_iso_week(year: int, iso_week: int) -> dict[str, str]:
    mon = iso_week_monday(year, iso_week)
    fin = mon + timedelta(days=7)
    return {"actDeb": mon.isoformat(), "actFinExcl": fin.isoformat()}


def format_week_label(year: int, iso_week: int) -> str:
    aw = act_window_from_iso_week(year, iso_week)
    d0 = date.fromisoformat(aw["actDeb"])
    d1 = date.fromisoformat(aw["actFinExcl"]) - timedelta(days=1)
    mo = ("janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc.")
    return f"S{iso_week} · {d0.day} {mo[d0.month - 1]} – {d1.day} {mo[d1.month - 1]}"


def list_timeline_weeks(year: int) -> list[dict[str, str | int]]:
    lo = iso_week_bound_min()
    hi = iso_week_bound_max()
    if lo > hi:
        lo, hi = hi, lo
    out: list[dict[str, str | int]] = []
    for w in range(lo, hi + 1):
        aw = act_window_from_iso_week(year, w)
        out.append(
            {
                "isoWeek": w,
                "actDeb": aw["actDeb"],
                "actFinExcl": aw["actFinExcl"],
                "label": format_week_label(year, w),
            }
        )
    return out
