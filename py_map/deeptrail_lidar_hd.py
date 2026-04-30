"""
DeepTrail (U-Net DTM / nDTM) adapté aux **tuiles LiDAR HD IGN** (WMTS).

Les couches publiques « MNT » WMTS sont des **estompages** (pas des altitudes brutes).
On applique le même **relief local** que DeepTrail (surface − moyenne locale ~6 m) sur
l’intensité de l’ombrage ; c’est un proxy pour se rapprocher du pipeline `nDTM.py` du dépôt
d’origine. Le modèle pré-entraîné reste calibré sur des DTM Canada (domain shift).

Poids : par défaut **téléchargement HTTP** depuis le dépôt officiel GitHub
``appliedgrg/trails-tracks-mapper`` (fichier ``Trails_Tracks_DTM50cm_256px.h5``), ou
``DEEPTRAIL_MODEL_PATH`` / ``DEEPTRAIL_WEIGHTS_URL``. L’ancien miroir Hugging Face
``IrroIrro/Trail_UNet`` est souvent **inaccessible** (401/404) : utiliser
``DEEPTRAIL_WEIGHTS_SOURCE=huggingface`` uniquement si tu as un dépôt HF valide.

**Apple Silicon + Docker** : éviter l'image ``linux/amd64`` (TensorFlow → SIGILL sous QEMU) ;
préférer **Docker linux/arm64 natif** + ``pip install onnxruntime`` + fichier **``.onnx``**
(export du même U-Net depuis une machine avec TensorFlow, voir ``scripts/export_deeptrail_to_onnx.py``).

**Licence modèle / code d’origine** : voir le dépôt DeepTrail (CC BY-NC 4.0). Vérifier les
conditions d’usage pour un déploiement commercial.
"""

from __future__ import annotations

import os

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")

import logging
import math
import multiprocessing
import tempfile
import threading
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from typing import Any, NamedTuple
from urllib.parse import urlparse

import numpy as np
import requests
from scipy.ndimage import uniform_filter
from skimage.morphology import remove_small_objects, skeletonize

from py_map.lidar_path_detect import (
    _gray_luma,
    _skel_to_lonlat_lines,
    build_lidar_hd_mosaic,
)

logger = logging.getLogger(__name__)

_DEFAULT_DEEPTRAIL_WEIGHTS_URL = (
    "https://raw.githubusercontent.com/appliedgrg/trails-tracks-mapper/main/models/"
    "Trails_Tracks_DTM50cm_256px.h5"
)


class DeepTrailDependencyError(RuntimeError):
    """TensorFlow ou dépendances optionnelles absentes (voir ``requirements-deeptrail.txt``)."""


class DeepTrailChildProcessError(RuntimeError):
    """Sous-processus d'inférence tué (SIGILL, OOM, segfault) — souvent TF sous qemu amd64 sur ARM."""


def _deeptrail_weights_cache_dir() -> str:
    for key in ("DEEPTRAIL_WEIGHTS_CACHE_DIR", "DEEPTRAIL_HF_CACHE_DIR"):
        v = (os.environ.get(key) or "").strip()
        if v:
            return v
    return os.path.join(tempfile.gettempdir(), "earthengine-deeptrail-weights")


def _ensure_deeptrail_weights_h5() -> str:
    """Chemin local du .h5 : fichier explicite, Hugging Face (optionnel), ou URL HTTP par défaut (GitHub)."""
    path = (os.environ.get("DEEPTRAIL_MODEL_PATH") or "").strip()
    if path and os.path.isfile(path):
        return path

    src = (os.environ.get("DEEPTRAIL_WEIGHTS_SOURCE") or "").strip().lower()
    if src in ("hf", "huggingface", "hub"):
        src = "huggingface"
    use_hf = src == "huggingface" or (os.environ.get("DEEPTRAIL_USE_HUGGINGFACE") or "").strip().lower() in (
        "1",
        "true",
        "yes",
    )

    if use_hf:
        try:
            from huggingface_hub import hf_hub_download
        except ImportError as exc:
            raise DeepTrailDependencyError(
                "huggingface_hub requis pour DEEPTRAIL_WEIGHTS_SOURCE=huggingface "
                "(pip install huggingface_hub)."
            ) from exc
        repo = (os.environ.get("DEEPTRAIL_HF_REPO") or "").strip()
        if not repo:
            raise DeepTrailDependencyError(
                "DEEPTRAIL_HF_REPO doit être défini quand DEEPTRAIL_WEIGHTS_SOURCE=huggingface."
            )
        fn = os.environ.get(
            "DEEPTRAIL_HF_FILE",
            "Trail_UNet_DTM50cm_256px/Trail_UNet_DTM50cm_256px.h5",
        ).strip()
        cache = (os.environ.get("DEEPTRAIL_HF_CACHE_DIR") or "").strip() or None
        logger.info("DeepTrail : Hugging Face %s / %s", repo, fn)
        return hf_hub_download(repo_id=repo, filename=fn, cache_dir=cache)

    url = (os.environ.get("DEEPTRAIL_WEIGHTS_URL") or "").strip() or _DEFAULT_DEEPTRAIL_WEIGHTS_URL
    cache_dir = _deeptrail_weights_cache_dir()
    os.makedirs(cache_dir, exist_ok=True)
    name = os.path.basename(urlparse(url).path) or "Trails_Tracks_DTM50cm_256px.h5"
    dest = os.path.join(cache_dir, name)
    min_bytes = 500_000
    if os.path.isfile(dest) and os.path.getsize(dest) >= min_bytes:
        return dest
    logger.info("DeepTrail : téléchargement %s → %s", url, dest)
    r = requests.get(url, timeout=180, stream=True)
    r.raise_for_status()
    with open(dest, "wb") as f:
        for chunk in r.iter_content(chunk_size=1 << 20):
            if chunk:
                f.write(chunk)
    if not os.path.isfile(dest) or os.path.getsize(dest) < min_bytes:
        try:
            os.remove(dest)
        except OSError:
            pass
        raise RuntimeError(f"Téléchargement DeepTrail invalide (trop petit ou absent) : {url}")
    return dest


_model_lock = threading.Lock()
_model = None
_model_patch_size: int = 256

_ort_lock = threading.Lock()
_ort_bundle: tuple[Any, str, str, int] | None = None

_infer_pool: ProcessPoolExecutor | None = None
_infer_pool_lock = threading.Lock()


def _deeptrail_use_subprocess() -> bool:
    """Par défaut : inférence hors processus Gunicorn (évite --reload qui suit les .py sous tensorflow/)."""
    v = (os.environ.get("DEEPTRAIL_IN_SUBPROCESS") or "1").strip().lower()
    return v not in ("0", "false", "no", "off")


def _deeptrail_use_onnx() -> bool:
    """
    Runtime ONNX (sans TensorFlow). Auto si ``DEEPTRAIL_ONNX_PATH`` pointe vers un fichier existant.
    Forcer : DEEPTRAIL_RUNTIME=onnx | keras
    """
    r = (os.environ.get("DEEPTRAIL_RUNTIME") or "auto").strip().lower()
    path = (os.environ.get("DEEPTRAIL_ONNX_PATH") or "").strip()
    if r in ("onnx", "ort"):
        return True
    if r in ("keras", "tf", "tensorflow"):
        return False
    return bool(path and os.path.isfile(path))


def _infer_pool_get() -> ProcessPoolExecutor:
    global _infer_pool
    with _infer_pool_lock:
        if _infer_pool is None:
            ctx = multiprocessing.get_context("spawn")
            _infer_pool = ProcessPoolExecutor(max_workers=1, mp_context=ctx)
    return _infer_pool


def _infer_pool_shutdown() -> None:
    global _infer_pool
    with _infer_pool_lock:
        p = _infer_pool
        _infer_pool = None
    if p is not None:
        try:
            p.shutdown(wait=False, cancel_futures=True)
        except Exception:
            logger.warning("DeepTrail: arrêt du pool", exc_info=True)


def _child_deeptrail_sliding_predict(
    payload: tuple[np.ndarray, int | None],
) -> tuple[bytes, tuple[int, int], str, int]:
    """
    Point d’entrée **picklable** (mode spawn uniquement) : TensorFlow n’est chargé que ici,
    pas dans le worker Gunicorn — compatible avec ``GUNICORN_RELOAD=1``.
    """
    ndtm, patch_overlap = payload
    prob, patch_size = _sliding_predict(ndtm, overlap=patch_overlap)
    return (
        np.ascontiguousarray(prob).tobytes(),
        (int(prob.shape[0]), int(prob.shape[1])),
        prob.dtype.str,
        int(patch_size),
    )


def _run_sliding_predict_isolated(
    ndtm: np.ndarray,
    *,
    patch_overlap: int | None,
    timeout_sec: float | None = None,
) -> tuple[np.ndarray, int]:
    t = timeout_sec
    if t is None:
        raw_t = (os.environ.get("DEEPTRAIL_SUBPROCESS_TIMEOUT_SEC") or "").strip()
        t = float(raw_t) if raw_t else 900.0
    t = max(120.0, float(t))
    _child_crash_hint = (
        "Le sous-processus DeepTrail (TensorFlow) s'est arrêté brutalement "
        "(BrokenProcessPool). Cause fréquente : image linux/amd64 sous Docker sur Mac ARM "
        "(SIGILL / QEMU), manque de mémoire, ou crash natif TF. "
        "Pistes : moteur « classic », DeepTrail via ONNX sur Docker arm64 (INSTALL_DEEPTRAIL_ONNX), "
        "hôte linux/amd64 natif, ou augmenter la mémoire Docker. "
        "Voir aussi DEEPTRAIL_IN_SUBPROCESS dans env.template."
    )
    for attempt in range(2):
        pool = _infer_pool_get()
        fut = pool.submit(_child_deeptrail_sliding_predict, (ndtm, patch_overlap))
        try:
            raw, shape, dt_str, patch_size = fut.result(timeout=t)
        except BrokenProcessPool as exc:
            _infer_pool_shutdown()
            if attempt == 0:
                logger.warning(
                    "DeepTrail: pool de processus cassé (enfant tué), recréation et nouvel essai"
                )
                continue
            raise DeepTrailChildProcessError(_child_crash_hint) from exc
        prob = np.frombuffer(raw, dtype=np.dtype(dt_str)).reshape(shape).copy()
        return prob, patch_size
    raise AssertionError("DeepTrail: fin de boucle inattendue")


def _meters_per_pixel_web_mercator(latitude_deg: float, zoom: int) -> float:
    """Résolution ~au centre latitude pour la pyramide Web Mercator (m / px)."""
    z = int(zoom)
    return 156543.03 * max(math.cos(math.radians(latitude_deg)), 0.01) / (2**z)


def _hillshade_proxy_to_ndtm(
    gray: np.ndarray,
    *,
    zoom: int,
    lat_mid: float,
    radius_m: float,
) -> np.ndarray:
    """Même idée que ``src/nDTM.py`` (DeepTrail) : DTM − filtre moyen local."""
    res = _meters_per_pixel_web_mercator(lat_mid, zoom)
    radius_px = int(max(1, round(float(radius_m) / max(res, 1e-6))))
    w = 2 * radius_px + 1
    g = np.asarray(gray, dtype=np.float32)
    if np.nanmax(g) <= np.nanmin(g):
        return g
    local_mean = uniform_filter(g, size=w, mode="reflect")
    return g - local_mean


def _pad_to_shape(array: np.ndarray, target_shape: tuple[int, int]) -> np.ndarray:
    dh = target_shape[0] - array.shape[0]
    dw = target_shape[1] - array.shape[1]
    return np.pad(array, ((0, max(0, dh)), (0, max(0, dw)), (0, 0)), mode="constant")


class _RasterWindow(NamedTuple):
    col_off: int
    row_off: int
    width: int
    height: int

    def flatten(self):
        return self.col_off, self.row_off, self.width, self.height


def _adjust_window(window: _RasterWindow, max_width: int, max_height: int) -> _RasterWindow:
    col_off, row_off, width, height = map(int, window.flatten())
    width = min(width, max_width - col_off)
    height = min(height, max_height - row_off)
    return _RasterWindow(col_off, row_off, width, height)


def _predict_patch(model: Any, patch: np.ndarray) -> np.ndarray:
    """Aligné sur ``src/predict_utils.py`` (DeepTrail)."""
    p = patch.astype(np.float32, copy=False)
    if p.max() != p.min():
        p = (p - np.min(p)) / (np.max(p) - np.min(p) + 1e-9)
    p = p.reshape(1, *p.shape)
    pred = model.predict(p, verbose=0).squeeze()
    return (pred * 100).astype(np.uint8)


def _onnx_spatial_patch_size(sess: Any) -> int:
    sh = sess.get_inputs()[0].shape
    nums: list[int] = [int(x) for x in sh if isinstance(x, int) and x > 1]
    for i in range(len(nums) - 1):
        if nums[i] == nums[i + 1] and nums[i] >= 32:
            return nums[i]
    return 256


def _load_deeptrail_onnx() -> tuple[Any, str, str, int]:
    global _ort_bundle
    with _model_lock:
        if _ort_bundle is not None:
            return _ort_bundle
        try:
            import onnxruntime as ort
        except ImportError as exc:
            raise DeepTrailDependencyError(
                "onnxruntime absent : pip install -r requirements-deeptrail-onnx.txt "
                "(ou INSTALL_DEEPTRAIL_ONNX=1 au build Docker)."
            ) from exc
        path = (os.environ.get("DEEPTRAIL_ONNX_PATH") or "").strip()
        if not path or not os.path.isfile(path):
            raise DeepTrailDependencyError(
                "DEEPTRAIL_RUNTIME=onnx (ou auto) : définir DEEPTRAIL_ONNX_PATH vers un .onnx "
                "(export : scripts/export_deeptrail_to_onnx.py sur une machine avec TensorFlow)."
            )
        prov = (os.environ.get("DEEPTRAIL_ONNX_PROVIDERS") or "").strip()
        providers: list[str] | None
        if prov:
            providers = [x.strip() for x in prov.split(",") if x.strip()]
        else:
            providers = None
        logger.info("DeepTrail ONNX : %s providers=%s", path, providers or "default")
        sess = (
            ort.InferenceSession(path, providers=providers)
            if providers
            else ort.InferenceSession(path)
        )
        inp = sess.get_inputs()[0]
        out = sess.get_outputs()[0]
        ps = _onnx_spatial_patch_size(sess)
        _ort_bundle = (sess, inp.name, out.name, ps)
        return _ort_bundle


def _predict_patch_onnx(
    sess: Any, in_name: str, out_name: str, patch: np.ndarray
) -> np.ndarray:
    p = patch.astype(np.float32, copy=False)
    if p.max() != p.min():
        p = (p - np.min(p)) / (np.max(p) - np.min(p) + 1e-9)
    p = p.reshape(1, *p.shape).astype(np.float32)
    with _ort_lock:
        pred = sess.run([out_name], {in_name: p})[0].squeeze()
    return (pred * 100).astype(np.uint8)


def _keras_custom_objects() -> dict[str, Any]:
    import tensorflow as tf
    from tensorflow.keras import backend as K

    def iou(y_true, y_pred, smooth: float = 1.0):
        y_true_f = K.flatten(y_true)
        y_pred_f = K.flatten(y_pred)
        intersection = K.sum(y_true_f * y_pred_f)
        return (intersection + smooth) / (
            K.sum(y_true_f) + K.sum(y_pred_f) - intersection + smooth
        )

    def threshold_binarize(x, threshold: float = 0.5):
        ge = tf.greater_equal(x, tf.constant(threshold))
        return tf.where(ge, x=tf.ones_like(x), y=tf.zeros_like(x))

    def iou_thresholded(y_true, y_pred, threshold: float = 0.5, smooth: float = 1.0):
        y_pred = threshold_binarize(y_pred, threshold)
        y_true_f = K.flatten(y_true)
        y_pred_f = K.flatten(y_pred)
        intersection = K.sum(y_true_f * y_pred_f)
        return (intersection + smooth) / (
            K.sum(y_true_f) + K.sum(y_pred_f) - intersection + smooth
        )

    def jaccard_coef(y_true, y_pred):
        intersection = K.sum(y_true * y_pred)
        union = K.sum(y_true + y_pred)
        return K.mean((intersection + 1.0) / (union - intersection + 1.0))

    def dice_coef(y_true, y_pred, smooth: float = 1.0):
        y_true_f = K.flatten(y_true)
        y_pred_f = K.flatten(y_pred)
        intersection = K.sum(y_true_f * y_pred_f)
        return (2.0 * intersection + smooth) / (
            K.sum(y_true_f) + K.sum(y_pred_f) + smooth
        )

    return {
        "iou": iou,
        "iou_thresholded": iou_thresholded,
        "jaccard_coef": jaccard_coef,
        "dice_coef": dice_coef,
    }


def _load_deeptrail_model():
    global _model, _model_patch_size
    with _model_lock:
        if _model is not None:
            return _model, _model_patch_size
        try:
            from tensorflow.keras.models import load_model
        except ImportError as exc:
            raise DeepTrailDependencyError(
                "TensorFlow absent : pip install -r requirements-deeptrail.txt en local ; "
                "sous Docker arm64 (Apple Silicon), préférer ONNX : "
                "INSTALL_DEEPTRAIL_ONNX=1 + DEEPTRAIL_ONNX_PATH (voir scripts/export_deeptrail_to_onnx.py) ; "
                "sinon image linux/amd64 + INSTALL_DEEPTRAIL=1 (risque SIGILL sous QEMU), "
                "ou moteur « classic »."
            ) from exc

        path = (os.environ.get("DEEPTRAIL_MODEL_PATH") or "").strip()
        if path and os.path.isfile(path):
            mp = path
        else:
            mp = _ensure_deeptrail_weights_h5()

        m = load_model(mp, custom_objects=_keras_custom_objects(), compile=False)
        ish = m.input_shape
        patch = int(ish[1]) if ish and ish[1] is not None else 256
        _model = m
        _model_patch_size = patch
        return _model, _model_patch_size


def _sliding_predict_core(
    chan1: np.ndarray,
    *,
    overlap: int | None,
    patch_size: int,
    predict_patch: Callable[[np.ndarray], np.ndarray],
) -> np.ndarray:
    h, w = chan1.shape
    ov = int(overlap if overlap is not None else max(patch_size // 4, 16))
    stride = patch_size - ov
    if stride <= 0:
        raise ValueError("overlap trop grand par rapport à la taille de patch du modèle.")

    chan = np.expand_dims(chan1.astype(np.float32), axis=-1)
    prediction = np.zeros((h, w), dtype=np.uint8)

    if h <= patch_size:
        row_starts = [0]
    else:
        row_starts = list(range(0, h - patch_size + 1, stride))
        if row_starts[-1] + patch_size < h:
            row_starts.append(h - patch_size)

    col_starts = list(range(0, w - patch_size + 1, stride))
    if col_starts[-1] + patch_size < w:
        col_starts.append(w - patch_size)

    for row in row_starts:
        for col in col_starts:
            window = _adjust_window(
                _RasterWindow(col, row, patch_size, patch_size), w, h
            )
            patch = chan[
                int(window.row_off) : int(window.row_off + window.height),
                int(window.col_off) : int(window.col_off + window.width),
                :,
            ]
            patch = np.asarray(patch, dtype=np.float32)
            if patch.shape[0] != patch_size or patch.shape[1] != patch_size:
                patch = _pad_to_shape(patch, (patch_size, patch_size))

            pred = predict_patch(patch)
            col_off, row_off, width_win, height_win = map(int, window.flatten())
            pred = pred[:height_win, :width_win]
            pred = np.where(pred > 10, pred, 0)

            prediction[row_off : row_off + height_win, col_off : col_off + width_win] = np.maximum(
                prediction[row_off : row_off + height_win, col_off : col_off + width_win],
                pred,
            )
    return prediction


def _sliding_predict(
    chan1: np.ndarray,
    *,
    overlap: int | None = None,
) -> tuple[np.ndarray, int]:
    if _deeptrail_use_onnx():
        sess, in_n, out_n, patch_size = _load_deeptrail_onnx()

        def predict_patch(patch: np.ndarray) -> np.ndarray:
            return _predict_patch_onnx(sess, in_n, out_n, patch)

        pred = _sliding_predict_core(
            chan1, overlap=overlap, patch_size=patch_size, predict_patch=predict_patch
        )
        return pred, patch_size

    model, patch_size = _load_deeptrail_model()

    def predict_patch(patch: np.ndarray) -> np.ndarray:
        return _predict_patch(model, patch)

    pred = _sliding_predict_core(
        chan1, overlap=overlap, patch_size=patch_size, predict_patch=predict_patch
    )
    return pred, patch_size


def detect_paths_deeptrail_geojson(
    *,
    west: float,
    south: float,
    east: float,
    north: float,
    zoom: int,
    layer_key: str = "mnt",
    api_key: str | None = None,
    simplify_m: float = 1.2,
    http_timeout: float = 25.0,
    max_tiles: int | None = None,
    ndtm_radius_m: float = 6.0,
    prob_threshold: int = 50,
    min_cc_pixels: int = 50,
    patch_overlap: int | None = None,
) -> dict[str, Any]:
    """
    Détection centrée-ligne via DeepTrail sur mosaïque LiDAR HD IGN (ombrage WMTS).
    """
    z = int(zoom)
    mosaic_a, union_w, union_s, union_e, union_n, meta = build_lidar_hd_mosaic(
        west=west,
        south=south,
        east=east,
        north=north,
        zoom=z,
        layer_key=layer_key,
        api_key=api_key,
        http_timeout=http_timeout,
        max_tiles=max_tiles,
    )
    tw, th = int(meta["mosaic_px"][0]), int(meta["mosaic_px"][1])
    errors = list(meta.get("warnings") or [])

    gray = _gray_luma(mosaic_a)
    lat_mid = 0.5 * (north + south)
    ndtm = _hillshade_proxy_to_ndtm(
        gray, zoom=z, lat_mid=lat_mid, radius_m=ndtm_radius_m
    )

    try:
        if _deeptrail_use_subprocess():
            prob, patch_size = _run_sliding_predict_isolated(
                ndtm, patch_overlap=patch_overlap
            )
        else:
            prob, patch_size = _sliding_predict(ndtm, overlap=patch_overlap)
    except (DeepTrailChildProcessError, DeepTrailDependencyError):
        raise
    except Exception as exc:
        logger.exception("DeepTrail inférence")
        raise RuntimeError(str(exc)) from exc

    binary = prob >= int(np.clip(prob_threshold, 0, 100))
    if min_cc_pixels > 0:
        binary = remove_small_objects(binary, min_size=int(min_cc_pixels), connectivity=2)
    skel = skeletonize(binary)

    m_per_deg_lat = 111_320.0
    m_per_deg_lon = 111_320.0 * max(math.cos(math.radians(lat_mid)), 0.2)
    tol_deg = float(simplify_m) / max(m_per_deg_lon, m_per_deg_lat)

    coords_list = _skel_to_lonlat_lines(
        skel, union_w, union_n, union_e, union_s, tol_deg
    )
    features: list[dict[str, Any]] = []
    for i, cc in enumerate(coords_list):
        if len(cc) < 2:
            continue
        features.append(
            {
                "type": "Feature",
                "id": i,
                "properties": {
                    "source": "deeptrail_unet_ign_wmts_proxy",
                    "zoom": z,
                },
                "geometry": {"type": "LineString", "coordinates": cc},
            }
        )

    return {
        "type": "FeatureCollection",
        "features": features,
        "properties": {
            "engine": "deeptrail",
            "tiles": meta["tiles"],
            "zoom": z,
            "layer": layer_key,
            "mosaic_px": [tw, th],
            "params": {
                "deeptrail_runtime": ("onnx" if _deeptrail_use_onnx() else "keras"),
                "ndtm_radius_m": ndtm_radius_m,
                "prob_threshold": int(prob_threshold),
                "min_cc_pixels": int(min_cc_pixels),
                "model_patch_px": patch_size,
            },
            "warnings": errors[:5] if errors else [],
            "note": (
                "Entrée = estompage WMTS (proxy DTM) + nDTM local ; "
                "modèle entraîné sur DTM Canada (transfert de domaine)."
            ),
        },
    }
