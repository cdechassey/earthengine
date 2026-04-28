"""Initialise Google Earth Engine (Python) — à lancer depuis Cursor après authentification.

Pour les scripts JavaScript style Code Editor, préférer :
  EE_PROJECT_ID=... GOOGLE_APPLICATION_CREDENTIALS=... npm run ee -- mon_script.js
voir scripts/ee-run.js
"""

from __future__ import annotations

import sys

import ee


def init_earth_engine(project: str | None = None) -> None:
    """Authentifie et initialise la session EE. `project` = ID projet GCP (ex. my-project-123)."""
    kwargs = {}
    if project:
        kwargs["project"] = project
    ee.Initialize(**kwargs)


def smoke_test() -> dict:
    """Requête minimale pour vérifier que EE répond."""
    return ee.Image(1).getInfo()


def main() -> int:
    project = sys.argv[1] if len(sys.argv) > 1 else None
    try:
        init_earth_engine(project=project)
        info = smoke_test()
    except ee.EEException as e:
        print("Earth Engine:", e, file=sys.stderr)
        return 1
    print("OK — Earth Engine répond:", info.get("id", info))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
