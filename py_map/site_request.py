"""Contexte site EE (eeLon/eeLat/eeBufferM) depuis paramètres de requête."""

from __future__ import annotations

from contextlib import contextmanager
from typing import Iterator

from py_map import densite_mirror as dm


@contextmanager
def site_context_from_params(
    ee_lon: float | None,
    ee_lat: float | None,
    ee_buffer_m: int | None,
) -> Iterator[None]:
    if ee_lon is None and ee_lat is None and ee_buffer_m is None:
        yield
        return
    ctx = dm.make_site_override(ee_lon, ee_lat, ee_buffer_m)
    tok = dm.SITE_CONTEXT_OVERRIDE.set(ctx)
    try:
        yield
    finally:
        dm.SITE_CONTEXT_OVERRIDE.reset(tok)
