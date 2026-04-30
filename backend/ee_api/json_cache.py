"""Clé de cache JSON stable à partir des query params."""

from __future__ import annotations

import hashlib
import json
from typing import Mapping

from django.http import HttpRequest


def cache_key_for_request(prefix: str, request: HttpRequest) -> str:
    q = request.GET
    items = sorted((k, str(q.getlist(k)[-1])) for k in sorted(q.keys()))
    raw = json.dumps(items, separators=(",", ":"), ensure_ascii=True)
    h = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    return f"{prefix}:{h}"
