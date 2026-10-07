"""
FallGuard live dashboard.

Run from the project root:
    python -m dashboard.app
then open http://127.0.0.1:5000

Three background threads feed the browser over Socket.IO (WebSockets):
    thermal  frame + posture features, ~8 per second
    imu      new phone samples, ~10 batches per second (also feeds the detector)
    status   once a second: sensor health, alert state, today's numbers

The detector is the rule-based one in edge/detector.py. When the trained
model is ready it plugs in at the same place (imu_loop / thermal_loop).
"""
import logging
import threading
import time
import traceback
from collections import deque
from logging.handlers import RotatingFileHandler

import numpy as np
from flask import Flask, Response, jsonify, render_template, request
from flask_socketio import SocketIO

import config
from capture.phyphox_client import make_imu_client
from capture.thermal_capture import make_thermal
from edge import db, recorder as rec, thermal_features
from edge.activity import ActivityTracker
from edge.detector import Detector

app = Flask(__name__)
socketio = SocketIO(app, async_mode="threading")

STARTED = time.time()

# problems are written to data/dashboard.log so they can be checked afterwards
config.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
log = logging.getLogger("fallguard")
log.setLevel(logging.INFO)
_fh = RotatingFileHandler(config.DB_PATH.parent / "dashboard.log", maxBytes=500_000, backupCount=1, encoding="utf-8")
_fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
log.addHandler(_fh)
SEND_HZ = 25                  # phone samples per second sent to the browser


class Settings:
    """Cached copy of the saved settings, so the detector doesn't hit SQLite 10x a second."""

    def __init__(self):
        self.value = dict(config.DEFAULT_SETTINGS)      # replaced by saved values in main()

    def get(self):
        return self.value

    def save(self, changes):
        self.value = db.save_settings(changes)
        return self.value


settings = Settings()
detector = Detector(settings.get)
tracker = ActivityTracker()
recorder = rec.Recorder()

# shown on the Record page; order = how they appear
RECORD_INFO = {
    "walking": ("Walking", "daily", "Walk across the camera's view and back at a normal pace."),
    "sit_quickly": ("Sit down quickly", "daily", "Drop into a chair fast. A classic false alarm the model must learn to ignore."),
    "bend_pick_up": ("Bend and pick up", "daily", "Bend down to pick something off the floor, then stand back up."),
    "kneel": ("Kneel", "daily", "Kneel on one or both knees for a moment, then stand."),
    "lie_down_deliberate": ("Lie down on purpose", "daily", "Lie down slowly and deliberately, like getting into bed."),
    "fall_forward": ("Fall forward", "fall", "From standing, fall forward onto the mattress with hands out. Stay down 3 s."),
    "fall_backward": ("Fall backward", "fall", "Fall backwards onto the mattress. Use a spotter for this one."),
    "fall_side": ("Fall to the side", "fall", "Fall sideways onto the mattress, landing on your hip and shoulder."),
    "fall_slow_collapse": ("Slow collapse", "fall", "Sink slowly to the floor as if fainting. No hard impact."),
}

health = {
    "thermal": {"times": deque(maxlen=40), "last": None, "error": None, "info": None,
                "features": None, "cam": None},
    "acc": {"counts": deque(), "last": None, "gravity": None, "problem": None},
    "gyr": {"counts": deque(), "last": None},
    "crashes": {},
}


# ------------------------------------------------------------------ threads
def keep_alive(fn):
    """Runs a loop forever. If it crashes, log why and start it again a second later,
    instead of the thread dying silently and the dashboard freezing."""
    def runner():
        while True:
            try:
                fn()
            except Exception:
                tb = traceback.format_exc()
                log.error("%s crashed, restarting:\n%s", fn.__name__, tb)
                print(f"[{time.strftime('%H:%M:%S')}] {fn.__name__} crashed, restarting. Details in data/dashboard.log")
                health["crashes"][fn.__name__] = health["crashes"].get(fn.__name__, 0) + 1
                time.sleep(1)
    return runner


def thermal_loop():
    h = health["thermal"]
    while True:
        try:
            cam = make_thermal()
            h["cam"], h["info"], h["error"] = cam, cam.info(), None
        except Exception as e:                       # webcam busy, sensor unplugged...
            h["error"] = str(e)
            time.sleep(10)
            continue
        fails = 0
        while fails < 40:
            ts, frame = cam.read()
            if frame is None:
                fails += 1
                time.sleep(0.05)
                continue
            fails = 0
            feats = thermal_features.extract(frame)
            detector.set_posture(feats["posture"])
            tracker.add_thermal(feats)
            recorder.add_thermal(ts, frame)
            h["times"].append(ts)
            h["last"], h["features"] = ts, feats
            h["info"] = cam.info()
            socketio.emit("thermal", {"t": ts, "frame": np.round(frame, 1).ravel().tolist(),
                                      "min": round(float(frame.min()), 1),
                                      "max": round(float(frame.max()), 1), "features": feats,
                                      "trail": tracker.snapshot()["trail"]})
        h["error"] = "Thermal source stopped sending frames, reconnecting"
        h["cam"] = None


def _downsample(n):
    return max(1, int(round(n / (SEND_HZ * 0.1))))


def imu_loop():
    client = make_imu_client()
    while True:
        batch = client.poll()
        now = time.time()
        problem = getattr(client, "problem", None)
        if problem and problem != health["acc"]["problem"]:
            log.warning("phone: %s", problem)
        health["acc"]["problem"] = problem
        msg = {}
        if "acc" in batch:
            ts, vals = batch["acc"]
            dyn = detector.add_acc(ts, vals)
            tracker.add_acc(ts, np.linalg.norm(vals, axis=1))
            recorder.add_imu("acc", ts, vals)
            a = health["acc"]
            a["last"] = now
            a["counts"].append((now, len(ts)))
            mag = float(np.median(np.linalg.norm(vals, axis=1)))
            a["gravity"] = True if mag > 7 else False if mag < 2 else a["gravity"]
            k = _downsample(len(ts))
            msg["acc"] = {"t": ts[::k].tolist(), "xyz": np.round(vals[::k], 3).tolist(),
                          "dyn": np.round(dyn[::k], 3).tolist()}
        if "gyr" in batch:
            ts, vals = batch["gyr"]
            recorder.add_imu("gyr", ts, vals)
            g = health["gyr"]
            g["last"] = now
            g["counts"].append((now, len(ts)))
            k = _downsample(len(ts))
            msg["gyr"] = {"t": ts[::k].tolist(), "xyz": np.round(vals[::k], 3).tolist(),
                          "mag": np.round(np.linalg.norm(vals[::k], axis=1), 3).tolist()}
        if msg:
            socketio.emit("imu", msg)
        time.sleep(0.1)


def _rate(counts, now):
    while counts and counts[0][0] < now - 2:
        counts.popleft()
    return sum(n for _, n in counts) / 2


def _fresh(last, now):
    return last is not None and now - last < config.STALE_AFTER_SEC


def status_payload():
    now = time.time()
    t, a, g = health["thermal"], health["acc"], health["gyr"]
    thermal_ok, acc_ok = _fresh(t["last"], now), _fresh(a["last"], now)
    if thermal_ok and acc_ok:
        coverage = "full"
    elif acc_ok:
        coverage = "motion_only"
    elif thermal_ok:
        coverage = "thermal_only"
    else:
        coverage = "none"
    recent = [x for x in t["times"] if x > now - 2]
    return {
        "now": now,
        "uptime": now - STARTED,
        "settings": settings.get(),
        "coverage": coverage,
        "alert": detector.snapshot(),
        "activity": tracker.snapshot(),
        "recording": recorder.status(),
        "today": db.today_summary(),
        "recent": db.list_events("all", limit=5),
        "sensors": {
            "thermal": {"ok": thermal_ok, "last": t["last"], "error": t["error"], "source": config.THERMAL_SOURCE,
                        "fps": len(recent) / 2, "info": t["info"], "features": t["features"]},
            "acc": {"ok": acc_ok, "last": a["last"], "rate": _rate(a["counts"], now),
                    "gravity": a["gravity"], "url": config.PHONE_URL, "mock": config.USE_MOCK_IMU,
                    "problem": a["problem"]},
            "gyr": {"ok": _fresh(g["last"], now), "last": g["last"], "rate": _rate(g["counts"], now)},
        },
        "detector": "Rule-based (impact + stillness + posture)",
        "crashes": health["crashes"],
        "model_ready": (config.MODEL_DIR / "model.tflite").exists(),
    }


minute_states = {"minute": None, "counts": {}}


def _note_activity(label):
    """Remember which activity was seen most in each minute, for the day timeline."""
    m = int(time.time() // 60)
    ms = minute_states
    if ms["minute"] is not None and m != ms["minute"] and ms["counts"]:
        top = max(ms["counts"], key=ms["counts"].get)
        db.set_minute_state(ms["minute"], top)
        ms["counts"] = {}
    ms["minute"] = m
    ms["counts"][label] = ms["counts"].get(label, 0) + 1


def status_loop():
    n = 0
    while True:
        detector.paused = recorder.active
        tracker.tick()
        _note_activity(tracker.snapshot()["label"])
        detector.tick()
        socketio.emit("status", status_payload())
        n += 1
        if n % 30 == 0:
            detector.flush_activity()
        time.sleep(1)


# ------------------------------------------------------------------ routes
@app.route("/")
def index():
    return render_template("index.html")


@app.get("/api/status")
def api_status():
    return jsonify(status_payload())


@app.get("/api/events")
def api_events():
    return jsonify(db.list_events(request.args.get("kind", "all")))


@app.get("/api/events.csv")
def api_events_csv():
    name = time.strftime("fallguard-events-%Y%m%d.csv")
    return Response(db.events_csv(), mimetype="text/csv",
                    headers={"Content-Disposition": f"attachment; filename={name}"})


@app.get("/api/activity")
def api_activity():
    detector.flush_activity()
    return jsonify(db.activity_today())


@app.get("/api/settings")
def api_get_settings():
    return jsonify(settings.get())


@app.post("/api/settings")
def api_save_settings():
    data = request.get_json(force=True) or {}
    errors = {}
    if "room_name" in data:
        data["room_name"] = str(data["room_name"]).strip()[:40]
        if not data["room_name"]:
            errors["room_name"] = "Enter a room name."
    if "person_name" in data:
        data["person_name"] = str(data["person_name"]).strip()[:40]
    if "verification_sec" in data:
        try:
            data["verification_sec"] = int(data["verification_sec"])
            if not 10 <= data["verification_sec"] <= 60:
                raise ValueError
        except (TypeError, ValueError):
            errors["verification_sec"] = "Choose between 10 and 60 seconds."
    if "sensitivity" in data and data["sensitivity"] not in config.IMPACT_THRESHOLDS:
        errors["sensitivity"] = "Unknown sensitivity."
    if "sound" in data:
        data["sound"] = bool(data["sound"])
    if errors:
        return jsonify({"errors": errors}), 400
    return jsonify(settings.save(data))


@app.get("/api/record")
def api_record():
    labels = [{"id": k, "name": v[0], "kind": v[1], "how": v[2]} for k, v in RECORD_INFO.items()
              if k in config.ACTIVITY_LABELS]
    known = {l["id"] for l in labels}
    labels += [{"id": k, "name": k.replace("_", " ").capitalize(), "kind": "daily", "how": ""}
               for k in config.ACTIVITY_LABELS if k not in known]
    return jsonify({"labels": labels, "target": config.RECORD_TARGET,
                    "summary": rec.summary(), "status": recorder.status()})


@app.post("/api/record/start")
def api_record_start():
    label = (request.get_json(force=True) or {}).get("label")
    info = health["thermal"]["info"] or {}
    try:
        return jsonify(recorder.start(label, info.get("source", config.THERMAL_SOURCE)))
    except (ValueError, RuntimeError) as e:
        return jsonify({"error": str(e)}), 400


@app.post("/api/record/stop")
def api_record_stop():
    try:
        result = recorder.stop()
    except RuntimeError as e:
        return jsonify({"error": str(e)}), 400
    log.info("recorded %s", result.get("file"))
    return jsonify(result)


@app.post("/api/record/cancel")
def api_record_cancel():
    recorder.cancel()
    return jsonify({"ok": True})


@app.post("/api/record/discard")
def api_record_discard():
    name = (request.get_json(force=True) or {}).get("file", "")
    try:
        rec.discard(name)
    except FileNotFoundError:
        return jsonify({"error": "no such trial"}), 404
    return jsonify({"ok": True})


@app.post("/api/recalibrate")
def api_recalibrate():
    cam = health["thermal"]["cam"]
    if cam is not None:
        cam.recalibrate()
    return jsonify({"ok": cam is not None})


@socketio.on("cancel_alert")
def on_cancel():
    detector.cancel()
    socketio.emit("status", status_payload())


@socketio.on("acknowledge_alert")
def on_ack():
    detector.acknowledge()
    socketio.emit("status", status_payload())


@socketio.on("simulate_fall")
def on_simulate():
    detector.simulate()
    socketio.emit("status", status_payload())


def main():
    db.init_db()
    settings.value = db.get_settings()
    log.info("dashboard started, thermal=%s phone=%s", config.THERMAL_SOURCE,
             "mock" if config.USE_MOCK_IMU else config.PHONE_URL)
    for fn in (thermal_loop, imu_loop, status_loop):
        threading.Thread(target=keep_alive(fn), name=fn.__name__, daemon=True).start()
    print(f"\n  FallGuard dashboard: http://{config.DASHBOARD_HOST}:{config.DASHBOARD_PORT}")
    print(f"  thermal source: {config.THERMAL_SOURCE}   phone: "
          f"{'simulated' if config.USE_MOCK_IMU else config.PHONE_URL}\n")
    socketio.run(app, host=config.DASHBOARD_HOST, port=config.DASHBOARD_PORT,
                 allow_unsafe_werkzeug=True)


if __name__ == "__main__":
    main()
