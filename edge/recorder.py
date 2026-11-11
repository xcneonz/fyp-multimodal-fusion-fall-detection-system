"""Records labelled training trials from inside the dashboard, using the sensor streams that are already running (so there's no second program fighting over the webcam or the phone)."""
import os
import re
import shutil
import threading
import time

import numpy as np

from config import ACTIVITY_LABELS, IMU_STREAMS, RAW_DIR
from edge import thermal_features
from edge.detector import MOVING_STD
from preprocessing.windowing import stack_frames, to_model_grid

MAX_SECONDS = 60          # safety stop if someone forgets to press stop
NAME_RE = re.compile(r"^(?P<label>.+)_(?P<trial>\d{3})_(?P<ts>\d+)\.npz$")
STAND_SEC = 2.0           # "Stand still" before the "Go" cue
CALM_SEC = 1.0            # phone movement and body position stay calm this long: the action has settled
MIN_ACTION_SEC = 0.5      # the action ends no sooner than this after "Go"
FALLBACK_SEC = 2.0        # nothing settled before Stop: the action ends this long before it
CALM_CELLS = 1.0          # the body stays within one 32x24 cell
STEP_SEC = 0.1
TRACE_HZ = 25             # accelerometer points per second sent back for the check chart
END_UPRIGHT = {
    "bend_pick_up": True, "kneel": True, "walking": True, "running": True,
    "stumble_recover": True, "jump": True, "standing": True,
    "fall_forward": False, "fall_backward": False, "fall_side": False, "fall_slow_collapse": False,
    "lie_down_deliberate": False, "sit_on_floor": False, "sit_quickly": False,
}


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

    def start(self, label, thermal_source):
        if label not in ACTIVITY_LABELS:
            raise ValueError(f"unknown activity '{label}'")
        with self.lock:
            if self.active:
                raise RuntimeError("already recording")
            self._reset()
            self.label, self.thermal_source = label, thermal_source
            self.started = time.time()
            self.go_at = self.started + (0 if label == "standing" else STAND_SEC)
            self.active = True
        return {"label": label, "trial": next_trial(label), "started": self.started,
                "go_in": self.go_at - self.started}

    def stop(self):
        with self.lock:
            if not self.active:
                raise RuntimeError("not recording")
            self.active = False
            t_start, t_stop = self.started, time.time()
            thermal_ts, thermal = list(self.thermal_ts), list(self.thermal)
            imu = {n: (list(d["ts"]), list(d["vals"])) for n, d in self.imu.items()}
            label = self.label
        return save(label, t_start, t_stop, thermal_ts, thermal, imu, self.thermal_source, go_at=self.go_at)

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


def _moving(t0, t1, acc_ts, mag, frame_ts, centroids):
    """(phone moving, body moved) between t0 and t1, None for a sensor with nothing to go on."""
    k = (acc_ts >= t0) & (acc_ts <= t1)
    phone = float(np.std(mag[k])) > MOVING_STD if k.sum() > 5 else None
    pts = [c for t, c in zip(frame_ts, centroids) if t0 <= t <= t1 and c is not None]
    body = float(np.ptp(pts, axis=0).max()) > CALM_CELLS if len(pts) >= 3 else None
    return phone, body


def find_end(go_at, t_stop, acc_ts, mag, frame_ts, centroids):
    """(when the action settled, whether it did): the start of the first calm CALM_SEC after movement, else Stop - FALLBACK_SEC."""
    acc_ts, mag = np.asarray(acc_ts, float), np.asarray(mag, float)
    earliest = go_at + MIN_ACTION_SEC
    moved = False
    for t in np.arange(go_at, t_stop - CALM_SEC + 1e-9, STEP_SEC):
        phone, body = _moving(t, t + CALM_SEC, acc_ts, mag, frame_ts, centroids)
        if phone or body:
            moved = True
        elif moved and t >= earliest and (phone is not None or body is not None):
            return float(t), True
    return float(min(t_stop, max(earliest, t_stop - FALLBACK_SEC))), False


def _centroid(frame):
    f = thermal_features.extract(to_model_grid(frame))
    return f.get("centroid") if f["present"] else None


def save(label, t_start, t_stop, thermal_ts, thermal, imu, thermal_source, go_at=None):
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    trial = next_trial(label)
    data = {"label": np.array(label), "trial": np.array(trial),
            "thermal_source": np.array(thermal_source)}
    ts = np.array(thermal_ts, dtype=float)
    keep = (ts >= t_start) & (ts <= t_stop)
    frames = stack_frames(thermal)                 # the sensor's own size: (n, 24, 32), or (n, 62, 80)
    data["thermal_ts"], data["thermal_data"] = ts[keep], frames[keep] if len(frames) else frames
    summary = {"label": label, "trial": trial, "seconds": round(t_stop - t_start, 1),
               "thermal_frames": int(keep.sum()), "thermal_source": thermal_source, "samples": {}}
    for name, (its, vals) in imu.items():
        its = np.array(its, dtype=float)
        vals = np.array(vals, dtype=float).reshape(-1, len(IMU_STREAMS[name]["channels"]))
        k = (its >= t_start) & (its <= t_stop)
        data[f"{name}_ts"], data[f"{name}_data"] = its[k], vals[k]
        summary["samples"][name] = int(k.sum())
    checks = []
    if go_at is not None:
        acc_ts = data.get("acc_ts", np.empty(0))
        mag = np.linalg.norm(data["acc_data"], axis=1) if len(acc_ts) else np.empty(0)
        if label == "standing":
            a0, (a1, settled) = t_start, (t_stop, True)
        else:
            a0 = min(go_at, t_stop)
            a1, settled = find_end(a0, t_stop, acc_ts, mag, data["thermal_ts"],
                                   [_centroid(f) for f in data["thermal_data"]])
        data.update(action_start=np.array(a0), action_end=np.array(a1), end_upright=np.array(END_UPRIGHT[label]))
        grid = np.arange(t_start, t_stop, 1 / TRACE_HZ)
        summary.update(t0=t_start, action_start=round(a0 - t_start, 2), action_end=round(a1 - t_start, 2),
                       settled=settled, trace_hz=TRACE_HZ,
                       trace=np.round(np.interp(grid, acc_ts, mag), 2).tolist() if len(acc_ts) else [])
        if t_stop < go_at + MIN_ACTION_SEC:
            checks.append(["Movement", "stopped before Go", "bad"])
    path = RAW_DIR / f"{label}_{trial:03d}_{int(t_start)}.npz"
    np.savez_compressed(path, **data)
    summary["file"] = path.name

    dur = max(t_stop - t_start, 1e-6)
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
    """Trials per activity, and the newest ones."""
    counts = {l: 0 for l in ACTIVITY_LABELS}
    recent = []
    for label, trial, ts, p in sorted(_trials(), key=lambda x: -x[2]):
        try:
            with np.load(p) as d:
                src = str(d["thermal_source"]) if "thermal_source" in d.files else "unknown"
                frames = len(d["thermal_ts"])
                acc = len(d["acc_ts"]) if "acc_ts" in d.files else 0
        except Exception:
            continue
        if label in counts:
            counts[label] += 1
        if len(recent) < 12:
            recent.append({"file": p.name, "label": label, "trial": trial, "ts": ts,
                           "source": src, "frames": frames, "acc": acc})
    return {"counts": counts, "recent": recent}


def edit(filename, label=None, action_start=None, action_end=None):
    """Fix a timed trial's label or action times; trials saved before timing existed are left alone."""
    m = NAME_RE.match(filename or "")
    p = RAW_DIR / (filename or "")
    if not m or not p.exists() or p.parent != RAW_DIR:
        raise FileNotFoundError(filename)
    with np.load(p) as z:
        data = {k: z[k] for k in z.files}
    if "action_start" not in data:
        raise ValueError("This trial was saved without its timing, so it can't be changed here.")
    label = label or str(data["label"])
    if label not in END_UPRIGHT:
        raise ValueError(f"unknown activity '{label}'")
    a0 = float(data["action_start"] if action_start is None else action_start)
    a1 = float(data["action_end"] if action_end is None else action_end)
    stamps = [data[k] for k in data if k.endswith("_ts") and len(data[k])]
    lo, hi = min(s[0] for s in stamps) - 0.5, max(s[-1] for s in stamps) + 0.5
    if not (lo <= a0 and a1 <= hi and a1 - a0 >= MIN_ACTION_SEC):
        raise ValueError("The end must be at least half a second after the start, inside the recording.")
    data.update(label=np.array(label), action_start=np.array(a0), action_end=np.array(a1),
                end_upright=np.array(END_UPRIGHT[label]))
    trial = int(data["trial"])
    if label != m["label"]:
        trial = next_trial(label)
        data["trial"] = np.array(trial)
    dest = RAW_DIR / f"{label}_{trial:03d}_{m['ts']}.npz"
    tmp = RAW_DIR / f"{dest.name}.saving"
    with open(tmp, "wb") as f:
        np.savez_compressed(f, **data)
    os.replace(tmp, dest)
    if dest != p:
        p.unlink()
    return {"file": dest.name, "label": label, "trial": trial}


def discard(filename):
    """Move a trial into data/raw/_discarded instead of deleting it outright."""
    m = NAME_RE.match(filename)
    p = RAW_DIR / filename
    if not m or not p.exists() or p.parent != RAW_DIR:
        raise FileNotFoundError(filename)
    dest = RAW_DIR / "_discarded"
    dest.mkdir(exist_ok=True)
    shutil.move(str(p), str(dest / filename))
