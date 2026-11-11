"""Checks that everything the dashboard needs actually works on THIS laptop, before you test."""
import sys
import time
import traceback

import numpy as np

results = []


def check(name, fn):
    try:
        msg = fn()
        results.append((name, True))
        print(f"PASS  {name}" + (f"  ({msg})" if msg else ""))
    except Exception as e:
        results.append((name, False))
        print(f"FAIL  {name}: {type(e).__name__}: {e}")
        print("      " + traceback.format_exc().strip().splitlines()[-2].strip())


def versions():
    out = [f"python {sys.version.split()[0]}"]
    for mod in ("numpy", "tensorflow", "keras", "sklearn", "cv2", "flask"):
        try:
            m = __import__(mod)
            out.append(f"{mod} {getattr(m, '__version__', '?')}")
        except Exception:
            out.append(f"{mod} MISSING")
    return ", ".join(out)


def model_check(name):
    def run():
        from config import ACTIVITY_LABELS
        from edge.model_runtime import _Predictor
        p = _Predictor(name)
        rng = np.random.default_rng(0)
        Xt = 24 + rng.normal(0, 0.3, (8, 24, 32)).astype(np.float32)
        Xt[:, 4:21, 14:18] += 8
        Xi = np.tile([0, 0, 9.8, 0, 0, 0], (100, 1)) + rng.normal(0, 0.05, (100, 6))
        t0 = time.perf_counter()
        pr = p.predict(Xt, Xi)
        ms = (time.perf_counter() - t0) * 1000
        fall = sum(pr[i] for i, l in enumerate(ACTIVITY_LABELS) if l.startswith("fall"))
        pr_off = p.predict(Xt, np.full((100, 6), np.nan))
        fall_off = sum(pr_off[i] for i, l in enumerate(ACTIVITY_LABELS) if l.startswith("fall"))
        note = f"loaded as {p.kind}, standing still -> fall {fall:.0%}, with phone off {fall_off:.0%}, {ms:.0f} ms"
        if max(fall, fall_off) >= 0.5:
            raise RuntimeError(note + "  <- calls standing a fall")
        return note
    return run


def active():
    from edge.model_runtime import LiveModel
    lm = LiveModel()
    if not lm.load():
        raise RuntimeError(lm.error)
    return f"the dashboard will use: {lm.pred.name}"


def posture_check():
    from edge import thermal_features
    room = np.full((24, 32), 24.0)
    stand = room.copy(); stand[4:21, 14:18] = 32
    lie = room.copy(); lie[18:22, 6:26] = 32
    close = room.copy(); close[0:24, 2:30] = 32          # face right up to the camera
    got = [thermal_features.extract(f)["posture"] for f in (stand, lie, close)]
    if got != ["upright", "lying", "unclear"]:
        raise RuntimeError(f"expected upright, lying, unclear; got {got}")
    return "standing, lying and too-close all read correctly"


def grid_check():
    """The 80x62 sensor's frames reach the model as 32x24, and the model still reads a standing person as standing."""
    from edge.model_runtime import _Predictor, active_name
    from preprocessing.windowing import to_model_grid
    from config import ACTIVITY_LABELS
    rng = np.random.default_rng(0)
    big = 24 + rng.normal(0, 0.3, (8, 62, 80)).astype(np.float32)
    big[:, 10:54, 35:46] += 8                          # the same standing person as the model check, on the finer grid
    Xt = to_model_grid(big)
    if Xt.shape != (8, 24, 32):
        raise RuntimeError(f"reduced to {Xt.shape}, expected (8, 24, 32)")
    pr = _Predictor(active_name()).predict(Xt, np.tile([0, 0, 9.8, 0, 0, 0], (100, 1)) + rng.normal(0, 0.05, (100, 6)))
    fall = sum(pr[i] for i, l in enumerate(ACTIVITY_LABELS) if l.startswith("fall"))
    if fall >= 0.5:
        raise RuntimeError(f"standing on the 80x62 grid reads as a fall ({fall:.0%})")
    return f"80x62 -> 32x24, standing still -> fall {fall:.0%}"


def detector_check():
    from edge import db
    import edge.detector as D
    db.log_event = lambda *a, **k: 1
    db.update_event = lambda *a, **k: None
    db.add_activity = lambda *a, **k: None
    clock = [1000.0]
    real_time = D.time.time
    D.time.time = lambda: clock[0]
    try:
        settings = lambda: {"sensitivity": "medium", "verification_sec": 10, "room_name": "x"}
        rng = np.random.default_rng(0)
        flicker = rng.choice(["upright", "lying", "low", "unclear"], 8 * 180, p=[.80, .08, .07, .05])
        det = D.Detector(settings); n = [0]
        det.on_start = lambda *a: n.__setitem__(0, n[0] + 1)
        for raw in flicker:
            clock[0] += 0.125; det.set_posture(str(raw)); det.tick()
        if n[0]:
            raise RuntimeError(f"{n[0]} false alarms in 3 min of flickery standing")
        det = D.Detector(settings); n = [0]
        det.on_start = lambda *a: n.__setitem__(0, n[0] + 1)
        for raw in ["upright"] * 80 + ["lying"] * 200:
            clock[0] += 0.125; det.set_posture(raw); det.tick()
        if n[0] != 1:
            raise RuntimeError(f"a real fall started {n[0]} checks, expected 1")
        return "0 false alarms from flickery standing, real fall still caught"
    finally:
        D.time.time = real_time


def webcam():
    import cv2
    cap = cv2.VideoCapture(0)
    ok, frame = cap.read()
    cap.release()
    if not ok:
        raise RuntimeError("couldn't read the webcam (close the dashboard or any app using it, then retry)")
    return f"{frame.shape[1]}x{frame.shape[0]}"


def phone():
    import requests
    from config import PHONE_URL
    r = requests.get(PHONE_URL + "/get?accX", timeout=3)
    d = r.json()
    if not d.get("status", {}).get("measuring"):
        return f"reachable at {PHONE_URL}, but NOT measuring: press play in Phyphox"
    return f"reachable at {PHONE_URL} and measuring"


if __name__ == "__main__":
    print("Kinemera self-check\n")
    check("libraries", versions)
    check("model the dashboard picks", active)
    from edge.model_runtime import active_name
    used = active_name()
    for name in ("cnn_lstm", "cnn3d", "random_forest"):
        if name == used:
            check(f"model {name} (the one the dashboard uses)", model_check(name))
        else:                                    # only in the report's comparison: a problem here is a note, not a failure
            try:
                print(f"note  model {name} (comparison only): {model_check(name)()}")
            except Exception as e:
                print(f"note  model {name} (comparison only, not used live): {e}")
    check("thermal posture", posture_check)
    check("80x62 heat sensor reaches the model as 32x24", grid_check)
    check("fall detector (no false alarms)", detector_check)
    check("webcam", webcam)
    check("phone (optional, only if Phyphox is open)", phone)
    bad = [n for n, ok in results if not ok]
    print("\n" + ("ALL GOOD, start the dashboard." if not bad else
                  f"{len(bad)} failed: {', '.join(bad)}. Send this whole output."))
