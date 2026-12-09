"""Short recordings of what the sensors saw around each possible fall."""
import base64
import threading
import time
from collections import deque

import numpy as np

from config import DATA_DIR, IMU_STREAMS
from preprocessing.windowing import stack_frames

CLIP_DIR = DATA_DIR / "clips"
BEFORE, AFTER = 10.0, 6.0
KEEP = BEFORE + AFTER + 5


class ClipKeeper:
    def __init__(self):
        self.lock = threading.Lock()
        self.thermal = deque()
        self.imu = {n: deque() for n in IMU_STREAMS}
        self.pending = []

    def add_thermal(self, ts, frame):
        with self.lock:
            self.thermal.append((ts, np.asarray(frame, dtype=np.float16)))
            while self.thermal and self.thermal[0][0] < ts - KEEP:
                self.thermal.popleft()

    def add_imu(self, name, ts, vals):
        if name not in self.imu:
            return
        with self.lock:
            q = self.imu[name]
            q.append((np.asarray(ts, dtype=float), np.asarray(vals, dtype=float)))
            while q and q[0][0][-1] < q[-1][0][-1] - KEEP:
                q.popleft()

    def begin(self, event_id, started, source):
        with self.lock:
            self.pending.append((event_id, started, source))

    def tick(self):
        """Save clips whose AFTER window has passed."""
        now = time.time()
        with self.lock:
            due = [p for p in self.pending if now >= p[1] + AFTER]
            if not due:
                return
            self.pending = [p for p in self.pending if now < p[1] + AFTER]
            thermal = list(self.thermal)
            imu = {n: list(q) for n, q in self.imu.items()}
        for event_id, started, source in due:
            _save(event_id, started, source, thermal, imu)


def _save(event_id, started, source, thermal, imu):
    t0, t1 = started - BEFORE, started + AFTER
    frames = [(ts, f) for ts, f in thermal if t0 <= ts <= t1]
    data = {"event_id": np.array(event_id), "event_ts": np.array(started), "thermal_source": np.array(source),
            "thermal_ts": np.array([ts for ts, _ in frames], dtype=float),
            "thermal_data": stack_frames([f for _, f in frames])}
    for name, batches in imu.items():
        width = len(IMU_STREAMS[name]["channels"])
        ts = np.concatenate([b[0] for b in batches]) if batches else np.zeros(0)
        vals = np.concatenate([b[1] for b in batches]).reshape(-1, width) if batches else np.zeros((0, width))
        keep = (ts >= t0) & (ts <= t1)
        data[f"{name}_ts"], data[f"{name}_data"] = ts[keep], vals[keep]
    CLIP_DIR.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(path(event_id), **data)


def path(event_id):
    return CLIP_DIR / f"event_{int(event_id)}.npz"


def exists(event_id):
    return path(event_id).exists()


def load(event_id):
    with np.load(path(event_id), allow_pickle=False) as z:
        return {k: z[k] for k in z.files}


def for_browser(event_id):
    """Clip for the page: heat frames as tenths of a degree (little-endian int16, base64), plus movement."""
    z = load(event_id)
    rows, cols = z["thermal_data"].shape[-2:]
    tenths = np.clip(np.round(np.asarray(z["thermal_data"], np.float64) * 10), -32768, 32767).astype("<i2")
    out = {"event_ts": float(z["event_ts"]), "thermal_ts": np.round(np.asarray(z["thermal_ts"], np.float64), 3).tolist(),
           "rows": int(rows), "cols": int(cols), "n": int(len(z["thermal_ts"])),
           "frames16": base64.b64encode(tenths.tobytes()).decode()}
    if len(z.get("acc_ts", [])):
        mag = np.linalg.norm(np.asarray(z["acc_data"], np.float64), axis=1)
        dyn = np.abs(mag - np.median(mag))
        k = max(1, len(dyn) // 400)
        out["acc_ts"] = np.round(np.asarray(z["acc_ts"], np.float64)[::k], 3).tolist()
        out["acc_dyn"] = np.round(dyn[::k], 3).tolist()
    return out


def frames_of(clip):
    """The frames of a for_browser() clip, back as an (n, rows*cols) array in degrees."""
    raw = np.frombuffer(base64.b64decode(clip["frames16"]), "<i2")
    return raw.reshape(clip["n"], clip["rows"] * clip["cols"]) / 10.0


def thumbnail(event_id):
    """One frame shortly after the event started: usually shows where the person ended up."""
    z = load(event_id)
    ts = z["thermal_ts"]
    if not len(ts):
        return None
    i = int(np.argmin(np.abs(ts - (float(z["event_ts"]) + 2.0))))
    rows, cols = z["thermal_data"].shape[-2:]
    return np.round(z["thermal_data"][i], 1).ravel().tolist(), int(rows), int(cols)
