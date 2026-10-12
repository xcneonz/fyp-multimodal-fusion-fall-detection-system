"""
Event clips: every possible fall gets a short recording of what the sensors saw,
from BEFORE seconds before it started to AFTER seconds after.

Why: the caregiver can replay what happened on the Events page, and a real event
(a fall, or a false alarm) can be saved straight into the training data with one click.

Clips are saved as data/clips/event_<id>.npz with the same keys as a recording
(thermal_ts, thermal_data, acc_ts, acc_data, gyr_ts, gyr_data), plus event_id and event_ts.
"""
import threading
import time
from collections import deque

import numpy as np

from config import IMU_STREAMS, ROOT

CLIP_DIR = ROOT / "data" / "clips"
BEFORE, AFTER = 10.0, 6.0
KEEP = BEFORE + AFTER + 5          # seconds of history held in memory


class ClipKeeper:
    def __init__(self):
        self.lock = threading.Lock()
        self.thermal = deque()                         # (ts, frame)
        self.imu = {n: deque() for n in IMU_STREAMS}   # (ts array, values array) per batch
        self.pending = []                              # (event_id, start time, thermal source)

    # ---------------------------------------------------------------- feeding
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

    # ---------------------------------------------------------------- events
    def begin(self, event_id, started, source):
        with self.lock:
            self.pending.append((event_id, started, source))

    def tick(self):
        """Save clips whose AFTER window has passed. Called once a second."""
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
            "thermal_data": np.array([f for _, f in frames], dtype=np.float32).reshape(-1, 24, 32)}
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
    """Clip as plain lists: heat frames plus movement (how far the phone's acceleration is from normal)."""
    z = load(event_id)
    out = {"event_ts": float(z["event_ts"]), "thermal_ts": np.round(z["thermal_ts"], 3).tolist(),
           "frames": np.round(z["thermal_data"], 1).reshape(len(z["thermal_ts"]), -1).tolist()}
    if len(z.get("acc_ts", [])):
        mag = np.linalg.norm(z["acc_data"], axis=1)
        dyn = np.abs(mag - np.median(mag))
        k = max(1, len(dyn) // 400)                    # at most ~400 points is plenty for a chart
        out["acc_ts"], out["acc_dyn"] = np.round(z["acc_ts"][::k], 3).tolist(), np.round(dyn[::k], 3).tolist()
    return out


def thumbnail(event_id):
    """One frame shortly after the event started: usually shows where the person ended up."""
    z = load(event_id)
    ts = z["thermal_ts"]
    if not len(ts):
        return None
    i = int(np.argmin(np.abs(ts - (float(z["event_ts"]) + 2.0))))
    return np.round(z["thermal_data"][i], 1).ravel().tolist()
