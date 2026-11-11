import os, sys, tempfile
from pathlib import Path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import numpy as np
from config import ACTIVITY_LABELS
from edge import recorder
from preprocessing.build_dataset import LABEL_TO_IDX, window_labels
from preprocessing.windowing import trial_windows

FAILS = []
def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: FAILS.append(msg)

T0, GO, STOP = 1000.0, 1002.0, 1010.0
rng = np.random.default_rng(0)

def frame(col):
    """A 32x24 room with a standing person whose left edge is at `col`."""
    f = np.full((24, 32), 23.5, np.float32) + rng.normal(0, 0.1, (24, 32)).astype(np.float32)
    f[4:22, int(col):int(col) + 4] = 32.0
    return f

def trial(move_from, move_to, phone=True, heat=True):
    """Calm, then moving between move_from and move_to, then calm again."""
    acc_ts = np.arange(T0, STOP, 0.02)
    acc = np.tile([0.0, 0.0, 9.8], (len(acc_ts), 1)) + rng.normal(0, 0.05, (len(acc_ts), 3))
    busy = (acc_ts >= move_from) & (acc_ts < move_to)
    acc[busy, 2] += 4 * np.sin(acc_ts[busy] * 2 * np.pi * 2)
    th_ts = np.arange(T0, STOP, 0.125)
    cols = np.where((th_ts >= move_from) & (th_ts < move_to), 6 + (th_ts - move_from) * 5, 6)
    cols[th_ts >= move_to] = 6 + (move_to - move_from) * 5
    if not heat:
        cols[:] = 6
    imu = {"acc": (list(acc_ts), acc.tolist()) if phone else ([], []), "gyr": ([], [])}
    return list(th_ts), [frame(min(c, 26)) for c in cols], imu

tmp = Path(tempfile.mkdtemp())
recorder.RAW_DIR = tmp / "raw"

def saved(label, move_from, move_to, go_at=GO, **kw):
    ts, frames, imu = trial(move_from, move_to, **kw)
    s = recorder.save(label, T0, STOP, ts, frames, imu, "webcam", go_at=go_at)
    with np.load(recorder.RAW_DIR / s["file"]) as z:
        return s, {k: z[k] for k in z.files}

s, z = saved("fall_forward", 1003.0, 1005.0)
ok({"action_start", "action_end", "end_upright"} <= set(z), "a new trial saves action_start, action_end and end_upright")
ok(float(z["action_start"]) == GO and s["action_start"] == 2.0, "action_start is the Go cue, 2 s after Record")
ok(abs(float(z["action_end"]) - 1005.0) <= 0.2 and s["settled"], f"calm, movement, calm: the end is where it settles ({float(z['action_end']) - T0:.1f} s, expected 5.0)")
ok(not bool(z["end_upright"]), "a fall ends down")
ok(len(s["trace"]) == round((STOP - T0) * recorder.TRACE_HZ) and abs(s["trace"][0] - 9.8) < 0.3, "the check chart gets the accelerometer strength, 25 points a second")

ok(set(recorder.END_UPRIGHT) == set(ACTIVITY_LABELS), "every activity says whether it ends upright")
up = {"bend_pick_up", "kneel", "walking", "running", "stumble_recover", "jump", "standing"}
ok(all(recorder.END_UPRIGHT[l] == (l in up) for l in ACTIVITY_LABELS), "upright: bend, kneel, walk, run, stumble, jump, stand; down: falls, lie down, sit on floor, sit quickly")
s, z = saved("walking", 1003.0, 1005.0)
ok(bool(z["end_upright"]), "walking ends upright")
s, z = saved("standing", 1003.0, 1003.0, go_at=T0)
ok(float(z["action_start"]) == T0 and float(z["action_end"]) == STOP, "standing: the whole trial is the action")

_, z = saved("running", 1002.5, STOP)
ok(abs(float(z["action_end"]) - (STOP - 2)) < 1e-6, "still moving at Stop: the end is Stop - 2 s")
_, z = saved("jump", 1002.0, 1002.2)
ok(float(z["action_end"]) >= GO + 0.5, f"a very short movement still ends at least 0.5 s after Go ({float(z['action_end']) - GO:.1f} s)")
_, z = saved("kneel", 1001.0, 1001.0)
ok(abs(float(z["action_end"]) - (STOP - 2)) < 1e-6, "no movement at all: the end is Stop - 2 s")
_, z = saved("sit_on_floor", 1003.0, 1005.0, phone=False)
ok(abs(float(z["action_end"]) - 1005.0) <= 0.3, "no phone data: the heat sensor alone finds the end")
_, z = saved("bend_pick_up", 1003.0, 1005.0, heat=False)
ok(abs(float(z["action_end"]) - 1005.0) <= 0.2, "the person stays put in the heat view: the phone alone finds the end")

ts, frames, imu = trial(1003.0, 1005.0)
old = recorder.save("fall_side", T0, STOP, ts, frames, imu, "webcam")
with np.load(recorder.RAW_DIR / old["file"]) as z:
    ok("action_start" not in z.files and "trace" not in old, "a trial saved without a Go cue (e.g. from a replay) has no timing, as before")
    xt, xi = trial_windows(z)
    lab = window_labels(z, "fall_side", len(xt))
ok(len(xt) > 0 and np.all(lab == LABEL_TO_IDX["fall_side"]), "an old trial without the keys still labels every window as its activity")
timed = recorder.save("fall_side", T0, STOP, ts, frames, imu, "webcam", go_at=GO)
with np.load(recorder.RAW_DIR / timed["file"]) as z:
    lab = window_labels(z, "fall_side", len(trial_windows(z)[0]))
ok((lab == -1).any() or (lab == LABEL_TO_IDX["standing"]).any(), "a timed fall no longer labels the standing still before it as a fall")

try:
    recorder.edit(old["file"], label="walking"); ok(False, "old trials can't be edited")
except ValueError:
    ok(True, "old trials can't be edited")
s, _ = saved("sit_quickly", 1003.0, 1005.0)
e = recorder.edit(s["file"], label="sit_on_floor", action_start=GO + 0.3, action_end=1005.4)
with np.load(recorder.RAW_DIR / e["file"]) as z:
    ok(str(z["label"]) == "sit_on_floor" and e["file"].startswith("sit_on_floor_") and not (recorder.RAW_DIR / s["file"]).exists(),
       "relabelling renames the trial, without leaving the old one")
    ok(abs(float(z["action_start"]) - (GO + 0.3)) < 1e-6 and abs(float(z["action_end"]) - 1005.4) < 1e-6, "nudged times are saved")
w, _ = saved("kneel", 1003.0, 1005.0)
with np.load(recorder.RAW_DIR / recorder.edit(w["file"], label="fall_forward")["file"]) as z:
    ok(not bool(z["end_upright"]), "end_upright follows the new label")
for a0, a1 in ((GO, GO + 0.2), (GO, STOP + 5), (T0 - 5, GO)):
    try:
        recorder.edit(e["file"], action_start=a0, action_end=a1); ok(False, f"times {a0 - T0:.1f}-{a1 - T0:.1f} s refused")
    except ValueError:
        ok(True, f"times {a0 - T0:.1f}-{a1 - T0:.1f} s refused")
ok(not list(recorder.RAW_DIR.glob("*.saving")), "no half-written files left behind")

print(f"\n{len(FAILS)} failed" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
