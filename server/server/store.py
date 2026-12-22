"""Encrypted-at-rest storage of parsed timelines (short-lived; purged by runner.purge)."""
import io
import os

import numpy as np

from crosspaths.parser import Point

from .security import fernet

_SRC = ["record", "path", "visit", "activity", "track"]  # append only: stored files use the index


def _path(data_dir, upload_id):
    d = os.path.join(data_dir, "uploads")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, f"{upload_id}.bin")


def save_points(cfg, upload_id, points):
    buf = io.BytesIO()
    np.savez_compressed(
        buf,
        t=np.array([p.t for p in points], dtype=np.float64),
        lat=np.array([p.lat for p in points], dtype=np.float64),
        lon=np.array([p.lon for p in points], dtype=np.float64),
        acc=np.array([np.nan if p.acc is None else p.acc for p in points], dtype=np.float32),
        src=np.array([_SRC.index(p.src) if p.src in _SRC else 0 for p in points], dtype=np.uint8),
    )
    with open(_path(cfg["DATA_DIR"], upload_id), "wb") as f:
        f.write(fernet(cfg["DATA_KEY"]).encrypt(buf.getvalue()))


def _load(cfg, upload_id):
    with open(_path(cfg["DATA_DIR"], upload_id), "rb") as f:
        raw = fernet(cfg["DATA_KEY"]).decrypt(f.read())
    return np.load(io.BytesIO(raw))


def load_times(cfg, upload_id):
    """Only the timestamps: enough for the calendar, and much faster than building every Point."""
    return _load(cfg, upload_id)["t"]


def load_points(cfg, upload_id, t_from=None, t_to=None):
    """The stored points, or only those from t_from to t_to (both inclusive)."""
    z = _load(cfg, upload_id)
    t = z["t"]
    keep = (t >= (-np.inf if t_from is None else t_from)) & (t <= (np.inf if t_to is None else t_to))
    t, lat, lon, acc, src = t[keep], z["lat"][keep], z["lon"][keep], z["acc"][keep], z["src"][keep]
    return [Point(float(t[i]), float(lat[i]), float(lon[i]),
                  None if np.isnan(acc[i]) else float(acc[i]), _SRC[int(src[i])]) for i in range(len(t))]


def delete_points(cfg, upload_id):
    try:
        os.remove(_path(cfg["DATA_DIR"], upload_id))
    except FileNotFoundError:
        pass
