"""
Records labelled training trials from inside the dashboard, using the sensor
streams that are already running (so there's no second program fighting over
the webcam or the phone).

Saves exactly the same .npz format as capture/sync_recorder.py, so
preprocessing/build_dataset.py reads both:
    label, trial, thermal_source, thermal_ts, thermal_data (N,24,32),
    acc_ts, acc_data (M,3), gyr_ts, gyr_data (K,3)
"""
import re
import shutil
import threading
import time

import numpy as np

from config import ACTIVITY_LABELS, IMU_STREAMS, RAW_DIR

MAX_SECONDS = 60          # safety stop if someone forgets to press stop
NAME_RE = re.compile(r"^(?P<label>.+)_(?P<trial>\d{3})_(?P<ts>\d+)\.npz$")


class Recorder:
    def __init__(self):
        self.lock = threading.Lock()
        self.active = False
        self.label = None
        self.started = None
        self.thermal_source = "unknown"
        self._reset()

    def _reset(self):
        self.thermal_ts, self.thermal = [], []
        self.imu = {n: {"ts": [], "vals": []} for n in IMU_STREAMS}

    # ---------------------------------------------------------------- feeding
    def add_thermal(self, ts, frame):
        if self.active:
            with self.lock:
                self.thermal_ts.append(ts)
                self.thermal.append(np.asarray(frame, dtype=np.float32))

    def add_imu(self, name, ts, vals):
        if self.active and name in self.imu:
            with self.lock:
                self.imu[name]["ts"].extend(np.asarray(ts).tolist())
                self.imu[name]["vals"].extend(np.asarray(vals).tolist())

    # ---------------------------------------------------------------- control
    def start(self, label, thermal_source):
        if label not in ACTIVITY_LABELS:
            raise ValueError(f"unknown activity '{label}'")
        with self.lock:
            if self.active:
                raise RuntimeError("already recording")
            self._reset()
            self.label, self.thermal_source = label, thermal_source
            self.started = time.time()
            self.active = True
        return {"label": label, "trial": next_trial(label), "started": self.started}

    def stop(self):
        with self.lock:
            if not self.active:
                raise RuntimeError("not recording")
            self.active = False
            t_start, t_stop = self.started, time.time()
            thermal_ts, thermal = list(self.thermal_ts), list(self.thermal)
            imu = {n: (list(d["ts"]), list(d["vals"])) for n, d in self.imu.items()}
            label = self.label
        return save(label, t_start, t_stop, thermal_ts, thermal, imu, self.thermal_source)

    def cancel(self):
        with self.lock:
            self.active = False
            self._reset()

    def status(self):
        with self.lock:
            if not self.active:
                return {"active": False}
            elapsed = time.time() - self.started
            if elapsed > MAX_SECONDS:
                threading.Thread(target=self._auto_stop, daemon=True).start()
            return {"active": True, "label": self.label, "elapsed": elapsed,
                    "thermal_frames": len(self.thermal_ts),
                    "samples": {n: len(d["ts"]) for n, d in self.imu.items()}}

    def _auto_stop(self):
        try:
            self.stop()
        except RuntimeError:
            pass


# -------------------------------------------------------------------- files
def _trials():
    out = []
    if RAW_DIR.exists():
        for p in RAW_DIR.glob("*.npz"):
            m = NAME_RE.match(p.name)
            if m:
                out.append((m["label"], int(m["trial"]), int(m["ts"]), p))
    return out


def next_trial(label):
    nums = [t for l, t, _, _ in _trials() if l == label]
    return max(nums, default=0) + 1


def save(label, t_start, t_stop, thermal_ts, thermal, imu, thermal_source):
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    trial = next_trial(label)
    data = {"label": np.array(label), "trial": np.array(trial),
            "thermal_source": np.array(thermal_source)}
    ts = np.array(thermal_ts, dtype=float)
    keep = (ts >= t_start) & (ts <= t_stop)
    frames = np.array(thermal, dtype=np.float32).reshape(-1, 24, 32)
    data["thermal_ts"], data["thermal_data"] = ts[keep], frames[keep] if len(frames) else frames
    summary = {"label": label, "trial": trial, "seconds": round(t_stop - t_start, 1),
               "thermal_frames": int(keep.sum()), "thermal_source": thermal_source, "samples": {}}
    for name, (its, vals) in imu.items():
        its = np.array(its, dtype=float)
        vals = np.array(vals, dtype=float).reshape(-1, len(IMU_STREAMS[name]["channels"]))
        k = (its >= t_start) & (its <= t_stop)
        data[f"{name}_ts"], data[f"{name}_data"] = its[k], vals[k]
        summary["samples"][name] = int(k.sum())
    path = RAW_DIR / f"{label}_{trial:03d}_{int(t_start)}.npz"
    np.savez_compressed(path, **data)
    summary["file"] = path.name

    dur = max(t_stop - t_start, 1e-6)
    checks = []
    fps = summary["thermal_frames"] / dur
    checks.append(["Thermal", f"{fps:.1f} fps", "ok" if fps >= 4 else "bad"])
    for name, label_ in (("acc", "Accelerometer"), ("gyr", "Gyroscope")):
        if name in summary["samples"]:
            rate = summary["samples"][name] / dur
            checks.append([label_, f"{rate:.0f} samples/s", "ok" if rate >= 40 else ("warn" if name == "gyr" else "bad")])
    if dur < 2:
        checks.append(["Length", f"{dur:.1f} s", "bad"])
    summary["checks"] = checks
    summary["usable"] = all(c[2] != "bad" for c in checks)
    return summary


def summary():
    """Trials per activity, real vs simulated thermal, newest first list."""
    counts = {l: {"real": 0, "simulated": 0} for l in ACTIVITY_LABELS}
    recent = []
    for label, trial, ts, p in sorted(_trials(), key=lambda x: -x[2]):
        try:
            with np.load(p) as d:
                src = str(d["thermal_source"]) if "thermal_source" in d.files else "unknown"
                frames = len(d["thermal_ts"])
                acc = len(d["acc_ts"]) if "acc_ts" in d.files else 0
        except Exception:
            continue
        kind = "real" if src == "mlx90640" else "simulated"
        if label in counts:
            counts[label][kind] += 1
        if len(recent) < 12:
            recent.append({"file": p.name, "label": label, "trial": trial, "ts": ts,
                           "source": src, "frames": frames, "acc": acc})
    return {"counts": counts, "recent": recent}


def discard(filename):
    """Move a trial into data/raw/_discarded instead of deleting it outright."""
    m = NAME_RE.match(filename)
    p = RAW_DIR / filename
    if not m or not p.exists() or p.parent != RAW_DIR:
        raise FileNotFoundError(filename)
    dest = RAW_DIR / "_discarded"
    dest.mkdir(exist_ok=True)
    shutil.move(str(p), str(dest / filename))
