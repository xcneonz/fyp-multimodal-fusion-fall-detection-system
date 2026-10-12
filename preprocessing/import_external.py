"""
Converts a dataset recorded or generated elsewhere into this project's trial format,
so preprocessing/build_dataset.py can train on it next to our own recordings.

    python -m preprocessing.import_external <folder> --name friend_v1
    python -m preprocessing.import_external <folder> --name friend_v1 --check   (only report, write nothing)

The folder holds one subfolder per trial. Two layouts are understood:
  A) our spec (docs/fall-dataset-spec.html): thermal.npz (thermal_ts, thermal_data) or
     thermal.csv (t, p0..p767), acc.csv (t,x,y,z), gyr.csv (t,x,y,z), optional metadata.json
  B) the first synthetic sample: thermal.npz (temperature_c, timestamps_s),
     imu.csv (timestamp_s, ax_m_s2, ay_m_s2, az_m_s2, ...), metadata.json

Output: data/external/<name>/<label>_<subject>_<n>.npz with the usual keys
(label, thermal_ts, thermal_data, acc_ts, acc_data, gyr_ts, gyr_data) plus
participant, dataset, is_synthetic and split (train/test when the dataset says so).
A missing gyroscope is stored as empty arrays; the model sees it as "no signal".
"""
import argparse
import csv
import json
import re
from pathlib import Path

import numpy as np

from config import ACTIVITY_LABELS, EXTERNAL_DIR, THERMAL_COLS, THERMAL_ROWS

# their label -> our label
LABEL_MAP = {
    "fall_left": "fall_side", "fall_right": "fall_side", "fall_lateral": "fall_side",
    "fall_slow": "fall_slow_collapse", "collapse": "fall_slow_collapse",
    "bending": "bend_pick_up", "bend": "bend_pick_up", "pick_up": "bend_pick_up",
    "sitting": "sit_quickly", "sit": "sit_quickly", "sit_down": "sit_quickly",
    "lying": "lie_down_deliberate", "lie_down": "lie_down_deliberate", "lying_down": "lie_down_deliberate",
    "walk": "walking", "run": "running", "jumping": "jump", "stumble": "stumble_recover",
    "kneeling": "kneel",
}
G = 9.80665


def our_label(raw):
    raw = str(raw).strip().lower().replace(" ", "_").replace("-", "_")
    raw = re.sub(r"(_rep)?_\d+$", "", raw)          # "fall_forward_003", "fall_forward_rep-01" -> "fall_forward"
    lab = LABEL_MAP.get(raw, raw)
    return lab if lab in ACTIVITY_LABELS else None


def _read_csv(path):
    with open(path, newline="") as f:
        rows = list(csv.reader(f))
    head = [h.strip().lower() for h in rows[0]]
    data = np.array([[float(v) if v not in ("", "nan") else np.nan for v in r] for r in rows[1:] if r], dtype=np.float64)
    return head, data


def _col(head, data, *names):
    for n in names:
        if n in head:
            return data[:, head.index(n)]
    return None


def load_thermal(d):
    if (d / "thermal.npz").exists():
        with np.load(d / "thermal.npz", allow_pickle=False) as z:
            if "thermal_data" in z.files:
                return np.asarray(z["thermal_ts"], float), np.asarray(z["thermal_data"], np.float32)
            if "temperature_c" in z.files:
                return np.asarray(z["timestamps_s"], float), np.asarray(z["temperature_c"], np.float32)
    if (d / "thermal.csv").exists():
        head, data = _read_csv(d / "thermal.csv")
        t = _col(head, data, "t", "timestamp_s", "timestamp", "time")
        pix = [i for i, h in enumerate(head) if h.startswith("p")]
        return t, data[:, pix].astype(np.float32).reshape(len(data), THERMAL_ROWS, THERMAL_COLS)
    raise FileNotFoundError("no thermal.npz or thermal.csv")


def load_imu(d, units="m/s2"):
    acc = gyr = None
    if (d / "acc.csv").exists():
        head, data = _read_csv(d / "acc.csv")
        acc = (_col(head, data, "t", "timestamp_s", "time"), data[:, [head.index(c) for c in ("x", "y", "z")]])
    elif (d / "imu.csv").exists():
        head, data = _read_csv(d / "imu.csv")
        t = _col(head, data, "timestamp_s", "t", "time")
        ax = _col(head, data, "ax_m_s2", "ax", "acc_x")
        ay = _col(head, data, "ay_m_s2", "ay", "acc_y")
        az = _col(head, data, "az_m_s2", "az", "acc_z")
        acc = (t, np.stack([ax, ay, az], 1))
        gx = _col(head, data, "gx_rad_s", "gx", "gyr_x")
        if gx is not None:
            gyr = (t, np.stack([gx, _col(head, data, "gy_rad_s", "gy", "gyr_y"),
                                _col(head, data, "gz_rad_s", "gz", "gyr_z")], 1))
    if (d / "gyr.csv").exists():
        head, data = _read_csv(d / "gyr.csv")
        gyr = (_col(head, data, "t", "timestamp_s", "time"), data[:, [head.index(c) for c in ("x", "y", "z")]])
    if acc is None:
        raise FileNotFoundError("no acc.csv or imu.csv")
    if units == "g":
        acc = (acc[0], acc[1] * G)
    if gyr is None:
        gyr = (np.zeros(0), np.zeros((0, 3)))
    return acc, gyr


def check_trial(thermal_ts, thermal, acc, gyr):
    """Problems worth knowing before training. Returns a list of plain sentences."""
    issues = []
    if thermal.shape[1:] != (THERMAL_ROWS, THERMAL_COLS):
        issues.append(f"thermal frames are {thermal.shape[1:]}, expected 24x32")
    if len(thermal_ts) > 1:
        fps = (len(thermal_ts) - 1) / (thermal_ts[-1] - thermal_ts[0])
        if not 6 <= fps <= 17:
            issues.append(f"thermal runs at {fps:.1f} fps, expected about 8")
    if np.nanmax(thermal) < 30 or np.nanmin(thermal) < 5 or np.nanmax(thermal) > 60:
        issues.append(f"thermal values {np.nanmin(thermal):.1f}-{np.nanmax(thermal):.1f} don't look like room/body °C")
    mag = np.linalg.norm(acc[1], axis=1)
    if len(mag) and not 7 <= np.nanmedian(mag) <= 12.5:
        issues.append(f"resting acceleration is {np.nanmedian(mag):.2f}, expected about 9.8 m/s² (wrong units, or gravity removed?)")
    if len(acc[0]) > 1:
        rate = (len(acc[0]) - 1) / (acc[0][-1] - acc[0][0])
        if rate < 40:
            issues.append(f"IMU runs at {rate:.0f} Hz, at least 50 is better")
    if len(thermal_ts) and len(acc[0]) and (acc[0][0] > thermal_ts[-1] or acc[0][-1] < thermal_ts[0]):
        issues.append("thermal and IMU timestamps don't overlap: not on the same clock")
    return issues


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder")
    ap.add_argument("--name", required=True, help="short name for this dataset, e.g. friend_v1")
    ap.add_argument("--units", choices=["m/s2", "g"], default="m/s2", help="accelerometer units in the files")
    ap.add_argument("--synthetic", action="store_true", help="mark as synthetic (also read from metadata.json)")
    ap.add_argument("--check", action="store_true", help="only report problems, write nothing")
    ap.add_argument("--resume", action="store_true", help="skip trials already converted (for big datasets)")
    args = ap.parse_args()

    src = Path(args.folder)
    manifest = {}
    for mf in src.rglob("manifest.csv"):
        with open(mf, newline="") as f:
            for r in csv.DictReader(f):
                key = r.get("folder") or r.get("event_id") or Path(r.get("relative_path", "").replace("\\", "/")).name
                manifest[key] = r
    trial_dirs = sorted({p.parent for p in src.rglob("*") if p.name in ("thermal.npz", "thermal.csv")})
    out_dir = EXTERNAL_DIR / args.name
    if not args.check:
        out_dir.mkdir(parents=True, exist_ok=True)

    counts, skipped, problems, n_by = {}, [], {}, {}
    synthetic_seen = False
    for d in trial_dirs:
        rel = d.relative_to(src).as_posix()
        out_file = out_dir / (re.sub(r"[^A-Za-z0-9_-]+", "_", rel).strip("_") + ".npz")
        if args.resume and out_file.exists():
            continue
        meta = json.loads((d / "metadata.json").read_text()) if (d / "metadata.json").exists() else {}
        man = manifest.get(d.name, {})
        man_label = man.get("label", "")
        raw_label = (meta.get("label") if isinstance(meta.get("label"), str) else None) or (meta.get("activity") or man.get("activity")
                     or (man_label if man_label and not str(man_label).isdigit() else None) or d.name)
        label = our_label(raw_label)
        if label is None:
            skipped.append(f"{d.name} (label '{raw_label}' has no match)")
            continue
        try:
            t_ts, thermal = load_thermal(d)
            acc, gyr = load_imu(d, args.units)
            # some datasets store the IMU on its own clock with a known offset: put it on the thermal clock
            off = float(meta.get("thermal_to_imu_clock_offset_s") or 0.0)
            if off:
                acc, gyr = (acc[0] - off, acc[1]), (gyr[0] - off, gyr[1])
        except Exception as e:
            skipped.append(f"{d.name} ({e})")
            continue
        issues = check_trial(t_ts, thermal, acc, gyr)
        if issues:
            problems[d.name] = issues
        subject = str(meta.get("subject") or meta.get("simulated_subject_id") or man.get("subject")
                      or man.get("participant") or man.get("simulated_subject_id") or "unknown")
        split = str(man.get("split") or meta.get("split") or "")
        synthetic = bool(args.synthetic or meta.get("is_synthetic"))
        synthetic_seen |= synthetic
        counts[label] = counts.get(label, 0) + 1
        if args.check:
            continue
        n_by[(label, subject)] = n_by.get((label, subject), 0) + 1
        tmp = out_file.with_suffix(".tmp.npz")             # write then rename, so a stopped run never leaves half a file
        np.savez_compressed(
            tmp,                                          # named after its source folder, so --resume can skip it
            label=np.array(label), trial=np.array(n_by[(label, subject)]),
            thermal_source=np.array(f"external:{args.name}"), dataset=np.array(args.name),
            participant=np.array(f"{args.name}:{subject}"), split=np.array(split),
            is_synthetic=np.array(synthetic), original=np.array(d.name), original_path=np.array(rel),
            # when the fall starts (seconds, same clock as the data): windows before it are not "fall"
            event_start=np.array(float(meta.get("fall_onset_s") or meta.get("event_start_s") or np.nan)),
            # when the activity itself happens, and whether the person is upright again afterwards
            action_start=np.array(float(meta.get("action_onset_s") if meta.get("action_onset_s") is not None else np.nan)),
            action_end=np.array(float(meta.get("action_end_s") if meta.get("action_end_s") is not None else np.nan)),
            end_upright=np.array(str(meta.get("end_posture", "")).lower() in ("upright", "standing")),
            thermal_ts=t_ts, thermal_data=thermal,
            acc_ts=np.asarray(acc[0], float), acc_data=np.asarray(acc[1], float),
            gyr_ts=np.asarray(gyr[0], float), gyr_data=np.asarray(gyr[1], float))
        tmp.replace(out_file)

    total = sum(counts.values())
    print(f"{'checked' if args.check else 'converted'} {total} trials from {src}"
          f"{'' if args.check else f' -> {out_dir}'}")
    for lab in ACTIVITY_LABELS:
        if lab in counts:
            print(f"  {lab:<22}{counts[lab]}")
    missing = [l for l in ACTIVITY_LABELS if l not in counts]
    if missing:
        print("  no trials for: " + ", ".join(missing))
    if synthetic_seen:
        print("note: marked as synthetic. Use it for training/pre-training only, not as test results.")
    if skipped:
        print(f"skipped {len(skipped)}:")
        for s in skipped[:15]:
            print("  " + s)
    if problems:
        print(f"{len(problems)} trials with warnings (first 10):")
        for k, v in list(problems.items())[:10]:
            print(f"  {k}: " + "; ".join(v))


if __name__ == "__main__":
    main()
