#!/usr/bin/env python3
"""Première authentification OAuth Earth Engine (navigateur). À lancer une fois."""
from __future__ import annotations

import sys
from pathlib import Path

_REPO = Path(__file__).resolve().parent.parent
if str(_REPO) not in sys.path:
    sys.path.insert(0, str(_REPO))

from py_map.ee_oauth import authenticate_interactive, initialize_project
from py_map.load_env import load_env


def main() -> int:
    load_env()
    authenticate_interactive()
    initialize_project()
    print("Authentification EE enregistrée (~/.config/earthengine/credentials). Test :")
    import ee

    print(ee.Image(1).getInfo())
    return 0


if __name__ == "__main__":
    sys.exit(main())
