"""
Records ONE trial at a time with thermal + IMU running together.

Run from the project root (the folder that contains config.py):
    python -m capture.sync_recorder                       # interactive
    python -m capture.sync_recorder --label walking --trial 1 --seconds 5   # quick test

How it works:
    - two background threads keep reading the sensors all the time
    - "recording" only decides whether readings get kept
    - every reading is stamped with the LAPTOP clock, so the streams can be lined up later
    - one trial -> one .npz file in data/raw/
"""
import argparse
import threading
import time
import numpy as np

from config import RAW_DIR, IMU_STREAMS, ACTIVITY_LABELS
from capture.thermal_capture import make_thermal
from capture.phyphox_client import make_imu_client



class TrialBuffer:
    def __init__(self):
        self.lock = threading.Lock()
        self.recording = False
        self.reset()

    def reset(self):
        with self.lock:
            self.thermal_ts, self.thermal = [], []
            self.imu = {n: {"ts": [], "vals": []} for n in IMU_STREAMS}

    def add_thermal(self, ts, frame):
        with self.lock:
            if self.recording:
                self.thermal_ts.append(ts)
                self.thermal.append(frame)

    def add_imu(self, name, ts, vals):
        with self.lock:
            if self.recording:
                self.imu[name]["ts"].extend(ts)
                self.imu[name]["vals"].extend(vals)


def thermal_loop(cam, buf, stop):
    while not stop.is_set():
        ts, frame = cam.read()
        if frame is not None:
            buf.add_thermal(ts, frame)


def imu_loop(client, buf, stop):
    while not stop.is_set():
        try:
            for name, (ts, vals) in client.poll().items():
                buf.add_imu(name, ts, vals)
        except Exception as e:          # never let one bad reply stop the recording
            print(f"  (phone read failed: {e}, retrying)")
        time.sleep(0.05)


THERMAL_SOURCE_USED = "unknown"     # set in main(), saved with every trial


def save_trial(buf, label, trial, t_start, t_stop):
    """Keep only readings inside [t_start, t_stop], then write the .npz."""
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    # thermal_source marks webcam/synthetic trials so they never end up in the
    # real training set by accident (build_dataset skips them by default)
    data = {"label": np.array(label), "trial": np.array(trial),
            "thermal_source": np.array(THERMAL_SOURCE_USED)}

    ts = np.array(buf.thermal_ts)
    keep = (ts >= t_start) & (ts <= t_stop)
    data["thermal_ts"] = ts[keep]
    data["thermal_data"] = np.array(buf.thermal, dtype=np.float32).reshape(-1, 24, 32)[keep]

    for name in IMU_STREAMS:
        its = np.array(buf.imu[name]["ts"])
        vals = np.array(buf.imu[name]["vals"]).reshape(-1, len(IMU_STREAMS[name]["channels"]))
        k = (its >= t_start) & (its <= t_stop)
        data[f"{name}_ts"], data[f"{name}_data"] = its[k], vals[k]

    path = RAW_DIR / f"{label}_{trial:03d}_{int(t_start)}.npz"
    np.savez_compressed(path, **data)

    dur = t_stop - t_start
    print(f"saved {path.name}  ({dur:.1f}s)")
    print(f"  thermal: {len(data['thermal_ts'])} frames (~{len(data['thermal_ts']) / dur:.1f}/s)")
    for name in IMU_STREAMS:
        n = len(data[f"{name}_ts"])
        print(f"  {name}: {n} samples (~{n / dur:.0f}/s)")
        if n == 0:
            print(f"  WARNING: no {name} data. Is Phyphox running with remote access on?")
    return path


def record_trial(buf, label, trial, wait_start, wait_stop):
    buf.reset()
    wait_start()
    t_start = time.time()
    buf.recording = True
    wait_stop()
    t_stop = time.time()
    time.sleep(0.2)            # let the last readings arrive, then stop keeping new ones
    buf.recording = False
    return save_trial(buf, label, trial, t_start, t_stop)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--label")
    ap.add_argument("--trial", type=int, default=1)
    ap.add_argument("--seconds", type=float, help="record automatically for N seconds")
    args = ap.parse_args()

    # create the sensors HERE so any hardware error shows up right away
    global THERMAL_SOURCE_USED
    cam = make_thermal()
    imu = make_imu_client()
    THERMAL_SOURCE_USED = cam.info()["source"]
    if THERMAL_SOURCE_USED != "mlx90640":
        print(f"NOTE: thermal source is '{THERMAL_SOURCE_USED}' (simulated). Trials are marked as "
              "simulated and left out of training unless you build with ALLOW_SIMULATED=1.\n")

    buf, stop = TrialBuffer(), threading.Event()
    threading.Thread(target=thermal_loop, args=(cam, buf, stop), daemon=True).start()
    threading.Thread(target=imu_loop, args=(imu, buf, stop), daemon=True).start()

    try:
        if args.seconds:
            record_trial(buf, args.label or "test", args.trial,
                         wait_start=lambda: time.sleep(0.5),
                         wait_stop=lambda: time.sleep(args.seconds))
            return

        print("Activities:")
        for i, name in enumerate(ACTIVITY_LABELS):
            print(f"  {i}: {name}")
        while True:
            idx = input("\nActivity number (q to quit): ").strip()
            if idx.lower() == "q":
                break
            label = ACTIVITY_LABELS[int(idx)]
            trial = int(input(f"Trial number for {label}: "))
            record_trial(buf, label, trial,
                         wait_start=lambda: input("Enter = START "),
                         wait_stop=lambda: input("Recording... Enter = STOP "))
    finally:
        stop.set()


if __name__ == "__main__":
    main()
