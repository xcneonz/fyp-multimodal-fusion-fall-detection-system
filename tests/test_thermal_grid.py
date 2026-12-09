import os, sys, tempfile
from pathlib import Path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import numpy as np
from preprocessing.windowing import stack_frames, to_model_grid, trial_windows
from edge import clips, recorder, thermal_features

FAILS = []
def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: FAILS.append(msg)

def scene(rows, cols, body=None, room=23.5, warm=32.0):
    """A room at `room` C with a warm rectangle given as fractions of the view (top, left, bottom, right)."""
    f = np.full((rows, cols), room, np.float32)
    if body:
        t, l, b, r = body
        f[int(t * rows):int(np.ceil(b * rows)), int(l * cols):int(np.ceil(r * cols))] = warm
    return f

big = scene(62, 80, (0.2, 0.4, 0.9, 0.55))
ok(to_model_grid(big).shape == (24, 32), "an 80x62 frame becomes 24x32")
ok(to_model_grid(np.stack([big] * 5)).shape == (5, 24, 32), "a stack of 80x62 frames becomes (n, 24, 32)")
small = scene(24, 32, (0.2, 0.4, 0.9, 0.55))
ok(to_model_grid(small) is not None and np.array_equal(to_model_grid(small), small), "a 32x24 frame comes back unchanged")
checker = (np.indices((62, 80)).sum(axis=0) % 2).astype(np.float32)
red = to_model_grid(checker)
ok(np.all(np.abs(red - 0.5) < 0.12), f"it averages rather than skips (checkerboard -> {red.min():.2f}..{red.max():.2f}, about 0.5)")
rng = np.random.default_rng(1)
noisy = 23 + rng.normal(0, 2, (62, 80)).astype(np.float32)
ok(abs(float(to_model_grid(noisy).mean()) - float(noisy.mean())) < 0.02, "the frame's average temperature is kept")
hot = scene(62, 80); hot[30, 40] = 23.5 + 25
ok(to_model_grid(hot).max() < 23.5 + 25 and to_model_grid(hot).max() > 23.5 + 2, "one hot pixel is spread over its cell, not kept or dropped")

for name, body in (("standing", (0.15, 0.42, 0.9, 0.55)), ("lying", (0.75, 0.2, 0.92, 0.8))):
    a = thermal_features.extract(to_model_grid(scene(62, 80, body)))
    b = thermal_features.extract(scene(24, 32, body))
    ok(a["posture"] == b["posture"] and a["present"], f"{name}: the 80x62 sensor reduced to 32x24 reads '{a['posture']}', like the 32x24 sensor")

bed = [{"name": "Bed", "r0": 16, "c0": 4, "r1": 22, "c1": 20}]
on_bed = (0.72, 0.18, 0.9, 0.6)
off_bed = (0.72, 0.68, 0.9, 0.97)
ok(thermal_features.extract(to_model_grid(scene(62, 80, on_bed)), bed)["zone"] == "Bed"
   and thermal_features.extract(scene(24, 32, on_bed), bed)["zone"] == "Bed", "a bed marked once catches someone on it with either sensor")
ok(thermal_features.extract(to_model_grid(scene(62, 80, off_bed)), bed)["zone"] is None
   and thermal_features.extract(scene(24, 32, off_bed), bed)["zone"] is None, "...and not someone on the floor beside it")

tmp = Path(tempfile.mkdtemp())
clips.CLIP_DIR = tmp / "clips"
ts = 1000 + np.arange(40) / 8
def save_clip(eid, frames):
    clips._save(eid, 1002.0, "webcam", list(zip(ts, frames)), {"acc": [], "gyr": []})
save_clip(1, [scene(24, 32, (0.2, 0.4, 0.9, 0.55))] * 40)
save_clip(2, [scene(62, 80, (0.2, 0.4, 0.9, 0.55))] * 40)
old, new = clips.for_browser(1), clips.for_browser(2)
ok((old["rows"], old["cols"]) == (24, 32) and clips.frames_of(old).shape == (40, 24 * 32), "an old-size 24x32 clip loads, 768 values a frame")
ok((new["rows"], new["cols"]) == (62, 80) and clips.frames_of(new).shape == (40, 62 * 80), "an 80x62 clip loads at 80x62 (4960 values a frame)")
ok(np.abs(clips.frames_of(new)[0] - np.round(scene(62, 80, (0.2, 0.4, 0.9, 0.55)).ravel(), 1)).max() < 0.051,
   "the replay keeps every temperature to a tenth of a degree")
import json
ok(len(json.dumps(new)) < 40 * 62 * 80 * 3, "and is sent compactly (about 2.7 bytes a value instead of 5 to 18)")
save_clip(4, [])
ok(clips.for_browser(4)["n"] == 0 and clips.frames_of(clips.for_browser(4)).shape[0] == 0, "a clip with no frames (camera busy) loads as empty, not an error")
ok(clips.thumbnail(2)[1:] == (62, 80) and len(clips.thumbnail(2)[0]) == 4960, "its thumbnail is 80x62 too")
save_clip(3, [scene(24, 32)] * 20 + [scene(62, 80)] * 20)
ok(clips.load(3)["thermal_data"].shape == (40, 24, 32), "a clip where the sensor was switched part-way is kept at one size (24x32)")
ok(stack_frames([]).shape == (0, 24, 32), "an empty clip still has the usual shape")

recorder.RAW_DIR = tmp / "raw"
imu = {"acc": (list(ts), [[0, 0, 9.8]] * 40), "gyr": (list(ts), [[0, 0, 0]] * 40)}
r_old = recorder.save("walking", ts[0], ts[-1], list(ts), [scene(24, 32)] * 40, imu, "webcam")
r_new = recorder.save("walking", ts[0], ts[-1], list(ts), [scene(62, 80)] * 40, imu, "webcam80")
with np.load(recorder.RAW_DIR / r_old["file"]) as z:
    ok(z["thermal_data"].shape == (40, 24, 32), "a 32x24 recording is saved at 24x32, as before")
    xo, _ = trial_windows(z)
with np.load(recorder.RAW_DIR / r_new["file"]) as z:
    ok(z["thermal_data"].shape == (40, 62, 80) and str(z["thermal_source"]) == "webcam80", "an 80x62 recording is saved at 62x80, marked webcam80")
    xn, xi = trial_windows(z)
ok(xo.shape[1:] == (8, 24, 32) and xn.shape == xo.shape and xi.shape[1:] == (100, 6), "training cuts both into the same (8, 24, 32) windows")

import capture.thermal_capture as T
class _FakeCam:
    def __init__(self, *a): pass
    def isOpened(self): return True
    def set(self, *a): pass
    def read(self): return True, np.zeros((480, 640, 3), np.uint8)
    def release(self): pass
import cv2
real_cap, real_seg = cv2.VideoCapture, T._Segmenter
cv2.VideoCapture = _FakeCam
T._Segmenter = lambda: None
try:
    w32, w80 = T.WebcamThermal(), T.Waveshare80Thermal()
    bgr = np.full((480, 640, 3), 90, np.uint8)
    body = np.zeros((48, 64), np.float32); body[10:40, 28:36] = 1
    body80 = cv2.resize(body, (160, 124), interpolation=cv2.INTER_NEAREST)
    f32, f80 = w32._to_temperature(bgr, body), w80._to_temperature(bgr, body80)
    ok(f32.shape == (24, 32) and f80.shape == (62, 80), "the webcam simulation gives 24x32 and 62x80 frames")
    ok((w32.WORK_W, w32.WORK_H) == (64, 48) and (w80.WORK_W, w80.WORK_H) == (160, 124), "the body mask is built at twice each grid (64x48, as before; 160x124)")
    ok(w32.info()["source"] == "webcam" and w80.info()["source"] == "webcam80", "they say which they are")
    room32, room80 = f32[:, :8], f80[:, :20]
    ok(abs(room32.std() - room80.std()) < 0.1 and 22 < room80.mean() < 24.5, "same room temperature and noise on both grids")
    ok(f80.max() > 29 and abs(f80.max() - f32.max()) < 1.5, "the body is as warm on both")
    m = np.zeros((48, 64), np.float32); m[8:44, 28:38] = 1; m[8:44, 27] = m[8:44, 38] = 0.4
    m[2:4, 2:4] = 1
    m[20:30, 48:62] = 0.2
    w = w32._whole_people(m)
    ok(w[8:44, 28:38].min() == 1 and w[8:44, 27].min() == 0.4, "the person is kept whole, soft edge included")
    ok(w[2:4, 2:4].max() == 0 and w[20:30, 48:62].max() == 0, "a stray speck and a faint patch on their own are dropped")
    m2 = m.copy(); m2[5:40, 5:12] = 1
    ok(w32._whole_people(m2)[5:40, 5:12].min() == 1, "a second large warm shape is kept")
    ok(w32._whole_people(np.zeros_like(m)).max() == 0, "nobody there: nothing warm")
    nobody = np.zeros((48, 64), np.float32)
    lit = np.full((480, 640, 3), 60, np.uint8); lit[:, 320:] = 200
    w32.scene = None
    f = w32._to_temperature(lit, nobody)
    gap = float(f[:, 20:].mean() - f[:, :12].mean())
    ok(0.5 < gap < T.SCENE_COOL_C + T.SCENE_WARM_C + 0.2, f"the room shows faintly: the lit half reads {gap:.1f} C warmer than the dark half")
    ok(not thermal_features.extract(f)["present"] and f.max() - thermal_features.room_temp(f) < thermal_features.WARM_ABOVE - 1,
       "an empty room with furniture is never seen as a person")
    before = w32.scene.copy()
    behind = nobody.copy(); behind[:, 40:] = 1
    for _ in range(40):
        w32._to_temperature(np.full((480, 640, 3), 60, np.uint8), behind)
    ok(np.allclose(w32.scene[:, 40:], before[:, 40:]) and abs(float(w32.scene[:, :24].mean())) < abs(float(before[:, :24].mean())) / 2,
       "the room picture follows the camera only where nobody is, so a person leaves no ghost")
finally:
    cv2.VideoCapture, T._Segmenter = real_cap, real_seg
ok(T.CHOICES == {"webcam": "Thermal sensor, 32×24", "webcam80": "Thermal sensor, 80×62"}, "just the two heat sensors, named as sensors")

from edge.wearer import Wearer


def two_people(t, mover):
    """A bigger person standing still on the left, a smaller one; `mover` says which of them sways."""
    f = np.full((24, 32), 23.0, np.float32)
    sway = int(round(1.5 * np.sin(t * 2.5)))
    big_c, small_c = 6 + (sway if mover == "big" else 0), 22 + (sway if mover == "small" else 0)
    f[3:22, big_c:big_c + 5] = 31.0
    f[6:20, small_c:small_c + 3] = 31.0
    return f


def watched(mover, imu, frames=48):
    w, got = Wearer(lambda: imu), None
    for k in range(frames):
        got = thermal_features.extract(two_people(k / 8, mover), pick=w.pick)
    return got


one = np.full((24, 32), 23.0, np.float32); one[3:22, 10:15] = 31.0
ok(thermal_features.extract(one, pick=lambda people: people[-1])["people"] == 1
   and thermal_features.extract(one)["bbox"] == thermal_features.extract(one, pick=Wearer(lambda: True).pick)["bbox"],
   "one person in view: watched exactly as before")
ok(watched("big", None)["people"] == 2 and watched("big", None)["bbox"][1] < 12, "two people, no motion sensor data: the bigger one, as before")
ok(watched("small", True)["bbox"][1] > 16, "two people: the one moving when the motion sensor moves is the one watched")
ok(watched("big", True)["bbox"][1] < 12, "...and when it's the bigger one that moves with it, that one")
ok(watched("small", False)["bbox"][1] < 12, "the motion sensor is still while the other person moves: not mistaken for them")

from capture.phyphox_client import PhyphoxClient
def phone_says(buf, acc_t=100.0, inputs=None):
    c = PhyphoxClient("http://phone.invalid")
    c.last_t["acc"] = acc_t
    c._config = lambda: {"buffers": [{"name": k} for k in buf], "inputs": inputs or []}
    asked = []
    def get(q, timeout=2.0):
        asked.extend(q.split("&"))
        return {"buffer": {k: {"buffer": v} for k, v in buf.items() if k in q.split("&")}}
    c._get = get
    out = c.location()
    out["asked"], out["note"] = asked, c.location_note
    return out
got = phone_says({"accX": [1.0], "acc_time": [1.0]})
ok(not got["has"] and got["fix"] is None and got["asked"] == [] and "accX" in got["note"], "an experiment without GPS: no location, nothing asked, and its readings are named for the log")
ok(phone_says({"loc_time": [], "lat": [], "lon": [], "accuracy": []})["fix"] is None and phone_says({"loc_time": [], "lat": [], "lon": [], "accuracy": []})["has"], "GPS on, no fix yet")
ok(phone_says({"loc_time": [None], "lat": [None], "lon": [None], "accuracy": [None]})["fix"] is None, "empty readings are not a fix")
got = phone_says({"loc_time": [96.0], "lat": [51.5], "lon": [-0.12], "accuracy": [7.5]})
ok(got["has"] and got["fix"] == (51.5, -0.12, 7.5, 4.0), "the Kinemera experiment: a fix with its accuracy and age")
ok(phone_says({"loc_time": [5.0], "lat": [0.0], "lon": [0.0], "accuracy": [0.0]})["fix"] is None, "0, 0 is not a real fix")
got = phone_says({"acc_time": [1.0], "locLat": [51.5], "locLon": [-0.12], "locAccuracy": [12.0], "locTime": [99.0]})
ok(got["fix"] == (51.5, -0.12, 12.0, 1.0), "a self-made experiment with other names for the GPS readings still works")
got = phone_says({"acc_time": [1.0], "gLat": [51.5], "gLon": [-0.12], "gT": [97.0]},
                 inputs=[{"source": "location", "outputs": [{"lat": "gLat"}, {"lon": "gLon"}, {"t": "gT"}]}])
ok(got["fix"] == (51.5, -0.12, None, 3.0), "names the phone reports for its location input are used, and accuracy can be missing")

print(f"\n{len(FAILS)} failed" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
