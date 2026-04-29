"""Earth Engine Python : OAuth utilisateur ou compte service (credentials ADC)."""

from __future__ import annotations

import os
import sys

import ee

from py_map.ee_cloud_key_env import initialize_without_cloud_key_polluting_discovery
from py_map.load_env import load_env

load_env()


def init_earth_engine(*, authenticate_first: bool = False, auth_mode: str | None = None, project: str | None = None) -> None:
    """Initialise la session EE.

    - OAuth : lancer une fois ``authenticate_first=True``, ou
      ``python scripts/ee_authenticate_oauth.py``.
    - Compte de service : utiliser ``GOOGLE_APPLICATION_CREDENTIALS`` puis
      ``ee.Initialize()`` sans ``authenticate_first``.
    """
    if authenticate_first:
        mode = auth_mode or os.environ.get("EE_AUTH_MODE", "localhost")
        ee.Authenticate(auth_mode=mode)
    kwargs = {}
    pid = project or os.environ.get("EE_PROJECT_ID")
    if pid:
        kwargs["project"] = pid

    def _init() -> None:
        ee.Initialize(**kwargs)

    initialize_without_cloud_key_polluting_discovery(_init)


def smoke_test() -> dict:
    return ee.Image(1).getInfo()


def main() -> int:
    import argparse

    p = argparse.ArgumentParser(description="Test Earth Engine (OAuth ou SA).")
    p.add_argument("project", nargs="?", help="Projet GCP EE (sinon EE_PROJECT_ID)")
    p.add_argument("--auth", action="store_true", help="Appeler ee.Authenticate() puis Initialize")
    args = p.parse_args()
    try:
        init_earth_engine(authenticate_first=args.auth, project=args.project)
        info = smoke_test()
    except ee.EEException as e:
        print("Earth Engine:", e, file=sys.stderr)
        return 1
    print("OK — Earth Engine répond:", info.get("id", info))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
