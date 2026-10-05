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
import threading
import time
from collections import deque

import numpy as np
from flask import Flask, Response, jsonify, render_template, request
from flask_socketio import SocketIO

import config
from capture.phyphox_client import make_imu_client
from capture.thermal_capture import make_thermal
from edge import db, thermal_features
from edge.detector import Detector

app = Flask(__name__)
socketio = SocketIO(app, async_mode="threading")

STARTED = time.time()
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

health = {
    "thermal": {"times": deque(maxlen=40), "last": None, "error": None, "info": None,
                "features": None, "cam": None},
    "acc": {"counts": deque(), "last": None, "gravity": None},
    "gyr": {"counts": deque(), "last": None},
}


# ------------------------------------------------------------------ threads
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
            h["times"].append(ts)
            h["last"], h["features"] = ts, feats
            h["info"] = cam.info()
            socketio.emit("thermal", {"t": ts, "frame": np.round(frame, 1).ravel().tolist(),
                                      "min": round(float(frame.min()), 1),
                                      "max": round(float(frame.max()), 1), "features": feats})
        h["error"] = "Thermal source stopped sending frames, reconnecting"
        h["cam"] = None


def _downsample(n):
    return max(1, int(round(n / (SEND_HZ * 0.1))))


def imu_loop():
    client = make_imu_client()
    while True:
        batch = client.poll()
        now = time.time()
        msg = {}
        if "acc" in batch:
            ts, vals = batch["acc"]
            dyn = detector.add_acc(ts, vals)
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
        "today": db.today_summary(),
        "recent": db.list_events("all", limit=5),
        "sensors": {
            "thermal": {"ok": thermal_ok, "last": t["last"], "error": t["error"], "source": config.THERMAL_SOURCE,
                        "fps": len(recent) / 2, "info": t["info"], "features": t["features"]},
            "acc": {"ok": acc_ok, "last": a["last"], "rate": _rate(a["counts"], now),
                    "gravity": a["gravity"], "url": config.PHONE_URL, "mock": config.USE_MOCK_IMU},
            "gyr": {"ok": _fresh(g["last"], now), "last": g["last"], "rate": _rate(g["counts"], now)},
        },
        "detector": "Rule-based (impact + stillness + posture)",
        "model_ready": (config.MODEL_DIR / "model.tflite").exists(),
    }


def status_loop():
    n = 0
    while True:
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
    for fn in (thermal_loop, imu_loop, status_loop):
        threading.Thread(target=fn, daemon=True).start()
    print(f"\n  FallGuard dashboard: http://{config.DASHBOARD_HOST}:{config.DASHBOARD_PORT}")
    print(f"  thermal source: {config.THERMAL_SOURCE}   phone: "
          f"{'simulated' if config.USE_MOCK_IMU else config.PHONE_URL}\n")
    socketio.run(app, host=config.DASHBOARD_HOST, port=config.DASHBOARD_PORT,
                 allow_unsafe_werkzeug=True)


if __name__ == "__main__":
    main()
