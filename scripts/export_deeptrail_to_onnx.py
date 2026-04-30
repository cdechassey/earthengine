#!/usr/bin/env python3
"""
Export du U-Net DeepTrail (Keras .h5) vers **ONNX** pour ``onnxruntime``
(Docker **linux/arm64** sur Apple Silicon, sans TensorFlow dans le conteneur).

**Où l’exécuter** : machine où TensorFlow s’installe proprement (Linux x86_64, Colab,
éventuellement macOS natif). Pas besoin que ce soit la même machine que la prod.

::

    python3.11 -m venv .venv-export-onnx && source .venv-export-onnx/bin/activate
    pip install tensorflow==2.15.1 tf2onnx scipy scikit-image mercantile requests pillow
    pip install -U ml_dtypes onnx
    PYTHONPATH=. python scripts/export_deeptrail_to_onnx.py --out models/deeptrail_unet.onnx

(TF 2.15 = Keras 2 compatible avec le .h5 du dépôt ; ``onnx`` récent exige souvent un ``ml_dtypes`` plus récent que celui pinné par TF — ``pip install -U ml_dtypes onnx`` corrige l’erreur ``float4_e2m1fn``.)

Entrée : ``--h5`` ou ``DEEPTRAIL_MODEL_PATH``, sinon même source que le serveur
(HTTP → GitHub ``appliedgrg/trails-tracks-mapper``, ou HF si ``DEEPTRAIL_WEIGHTS_SOURCE=huggingface``).
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile


def _resolve_h5_path(explicit: str) -> str:
    p = (explicit or os.environ.get("DEEPTRAIL_MODEL_PATH") or "").strip()
    if p and os.path.isfile(p):
        return p
    from py_map.deeptrail_lidar_hd import _ensure_deeptrail_weights_h5

    return _ensure_deeptrail_weights_h5()


def main() -> int:
    ap = argparse.ArgumentParser(description="DeepTrail .h5 → ONNX (tf2onnx)")
    ap.add_argument("--h5", default="", help="Chemin .h5 (sinon env / Hugging Face)")
    ap.add_argument("--out", required=True, help="Fichier .onnx de sortie")
    ap.add_argument("--opset", type=int, default=17)
    args = ap.parse_args()

    os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if repo_root not in sys.path:
        sys.path.insert(0, repo_root)

    h5 = _resolve_h5_path(args.h5)

    import tensorflow as tf
    from tensorflow.keras.models import load_model

    from py_map.deeptrail_lidar_hd import _keras_custom_objects

    m = load_model(h5, custom_objects=_keras_custom_objects(), compile=False)
    tmp = tempfile.mkdtemp(prefix="deeptrail_sm_")
    try:
        tf.saved_model.save(m, tmp)
        subprocess.check_call(
            [
                sys.executable,
                "-m",
                "tf2onnx.convert",
                "--saved-model",
                tmp,
                "--output",
                args.out,
                "--opset",
                str(args.opset),
            ]
        )
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"OK : {args.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
