"""
FallGuard live dashboard.

Run from the project root:
    python -m dashboard.app
then open http://127.0.0.1:5000 (the first visit asks you to create the admin account).

Who can do what (see dashboard/auth.py and edge/users.py):
    admin      accounts, all settings, recording training data, the activity log
    caregiver  live view, responds to alerts, on duty / off duty, care log, incident notes
    family     calm home screen, care log (asks for check-ins), incident history;
               alerted only when the caregivers don't respond in time (escalation)

Three background threads feed the browser over Socket.IO (WebSockets):
    thermal  frame + posture features, ~8 per second
    imu      new phone samples, ~10 batches per second (also feeds the detector)
    status   once a second: sensor health, alert state, today's numbers

The detector is the rule-based one in edge/detector.py. When the trained
model is ready it plugs in at the same place (imu_loop / thermal_loop).
"""
import logging
import os
from pathlib import Path
import threading
import time
import traceback
from collections import deque
from logging.handlers import RotatingFileHandler

import numpy as np
from flask import Flask, Response, jsonify, redirect, render_template, request
from flask_socketio import SocketIO, disconnect, join_room

import config
from capture.phyphox_client import make_imu_client
from capture.thermal_capture import CHOICES as THERMAL_CHOICES, close as close_thermal, make_thermal
import json

from dashboard import auth
from dashboard.auth import allow, current_user, is_staff, page, temp_ok
from edge import clips as clipmod, db, recorder as rec, thermal_features, users
from edge.activity import ActivityTracker
from edge.detector import Detector
from edge import model_runtime

app = Flask(__name__)
auth.init_app(app)


@app.context_processor
def _asset_urls():
    """Static files get ?v=<last changed time>, so the browser always loads the newest version
    after an update instead of an old copy from its cache."""
    from flask import url_for

    def asset(filename):
        try:
            v = int((Path(app.static_folder) / filename).stat().st_mtime)
        except OSError:
            v = 0
        return url_for("static", filename=filename, v=v)
    return {"asset": asset}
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
        self.value = dict(db.DEFAULT_SETTINGS)          # replaced by saved values in main()

    def get(self):
        return self.value

    def save(self, changes):
        self.value = db.save_settings(changes)
        return self.value


settings = Settings()
detector = Detector(settings.get)
tracker = ActivityTracker()
recorder = rec.Recorder()
clips = clipmod.ClipKeeper()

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
    "running": ("Running", "daily", "Jog across the view and back. Big jolts, but not a fall."),
    "stumble_recover": ("Stumble and recover", "daily", "Trip, catch yourself and stay on your feet."),
    "jump": ("Jump", "daily", "Jump on the spot and land. A hard landing the model must ignore."),
    "sit_on_floor": ("Sit on the floor", "daily", "Lower yourself to the floor on purpose and stay there."),
    "standing": ("Stand still", "daily", "Just stand in view without moving much. Teaches the model what calm looks like."),
}

def _thermal_source():
    return (health["thermal"]["info"] or {}).get("source", wanted_source())


def wanted_source():
    """The thermal source chosen on the Devices page (saved in settings)."""
    src = settings.get().get("thermal_source", config.THERMAL_SOURCE)
    return src if src in THERMAL_CHOICES else config.THERMAL_SOURCE


switch_event = threading.Event()        # set when someone picks another source, so it changes at once


# every possible fall gets a 16 s clip (10 s before, 6 s after) for replay and training
detector.on_start = lambda event_id, started: clips.begin(event_id, started, _thermal_source())
# escalation: the family is only brought in when the on-duty caregivers can't be reached in time
detector.responders = lambda: len(users.on_duty())


def _on_escalate(event_id, reason):
    users.audit(None, "System", "Family alerted", f"Event {event_id}: {reason}")
    log.info("event %s escalated to family: %s", event_id, reason)


detector.on_escalate = _on_escalate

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
        src = wanted_source()
        h["times"].clear()
        h["last"], h["features"] = None, None
        try:
            cam = make_thermal(src)
            h["cam"], h["info"], h["error"] = cam, cam.info(), None
            log.info("thermal source: %s", src)
        except Exception as e:                       # webcam busy, camera unplugged...
            h["cam"], h["error"] = None, str(e)
            h["info"] = {"source": src, "label": THERMAL_CHOICES.get(src, src), "simulated": src != "mlx90640"}
            switch_event.wait(10)                    # retry in 10 s, or straight away on a switch
            switch_event.clear()
            continue
        fails = 0
        while fails < 40 and wanted_source() == src:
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
            clips.add_thermal(ts, frame)
            live.add_thermal(ts, frame)
            h["times"].append(ts)
            h["last"], h["features"] = ts, feats
            h["info"] = cam.info()
            socketio.emit("thermal", to="staff", data={"t": ts, "frame": np.round(frame, 1).ravel().tolist(),
                                      "min": round(float(frame.min()), 1),
                                      "max": round(float(frame.max()), 1), "features": feats,
                                      "trail": tracker.snapshot()["trail"]})
        close_thermal(cam)
        h["cam"] = None
        if wanted_source() == src:
            h["error"] = "Thermal source stopped sending frames, reconnecting"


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
            clips.add_imu("acc", ts, vals)
            live.add_imu("acc", ts, vals)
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
            clips.add_imu("gyr", ts, vals)
            live.add_imu("gyr", ts, vals)
            g = health["gyr"]
            g["last"] = now
            g["counts"].append((now, len(ts)))
            k = _downsample(len(ts))
            msg["gyr"] = {"t": ts[::k].tolist(), "xyz": np.round(vals[::k], 3).tolist(),
                          "mag": np.round(np.linalg.norm(vals[::k], axis=1), 3).tolist()}
        if msg:
            socketio.emit("imu", msg, to="staff")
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
        "recent": _with_clip(db.list_events("all", limit=5)),
        "sensors": {
            "thermal": {"ok": thermal_ok, "last": t["last"], "error": t["error"], "source": wanted_source(),
                        "choices": THERMAL_CHOICES,
                        "fps": len(recent) / 2, "info": t["info"], "features": t["features"]},
            "acc": {"ok": acc_ok, "last": a["last"], "rate": _rate(a["counts"], now),
                    "gravity": a["gravity"], "url": config.PHONE_URL, "mock": config.USE_MOCK_IMU,
                    "problem": a["problem"]},
            "gyr": {"ok": _fresh(g["last"], now), "last": g["last"], "rate": _rate(g["counts"], now)},
        },
        "care": care_cache["value"],
        "detector": (f"AI model ({live.pred.name})" if ai_active() else "Rule-based (impact + stillness + posture)"),
        "ai": ai_snapshot(),
        "crashes": health["crashes"],
        "model_ready": (config.MODEL_DIR / "model.tflite").exists(),
    }


# ------------------------------------------------------------------ the trained model, live
live = model_runtime.LiveModel()
ai_state = {"armed": True}

# activity names the model knows -> the five bands on the Today timeline
TIMELINE_BAND = {"walking": "walking", "running": "walking", "standing": "standing", "stumble_recover": "standing",
                 "jump": "standing", "sit_quickly": "sitting", "sit_on_floor": "sitting", "kneel": "bending",
                 "bend_pick_up": "bending", "lie_down_deliberate": "lying", "fall_forward": "lying",
                 "fall_backward": "lying", "fall_side": "lying", "fall_slow_collapse": "lying"}


def ai_active():
    return settings.get().get("detector_mode", "ai") == "ai" and live.ready


def ai_snapshot():
    d = live.snapshot()
    d["mode"] = settings.get().get("detector_mode", "ai")
    d["threshold"] = settings.get().get("ai_threshold", 0.6)
    d["active"] = ai_active()
    d["evidence"] = detector.evidence()
    d["blocked_recently"] = bool(ai_state.get("blocked") and time.time() - ai_state["blocked"] < 5)
    return d


def timeline_label():
    snap = live.snapshot() if live.ready else {}
    if snap.get("fresh") and snap.get("top") and tracker.snapshot()["label"] != "away":
        return TIMELINE_BAND.get(snap["top"], tracker.snapshot()["label"])
    return tracker.snapshot()["label"]


def _model_fall():
    snap = live.snapshot()
    return snap.get("fall_p") if ai_active() and snap.get("fresh") else None


detector.model_fall = _model_fall
detector.model_threshold = lambda: settings.get().get("ai_threshold", 0.6)


def model_loop():
    """Loads the active model, then predicts every half second and starts a fall check when it's
    confident for two predictions in a row (about a second). After an alert it waits until the
    fall probability drops again before it can start another one, so one fall = one alert."""
    if not live.ready and not live.loading:
        live.load()
        if live.error:
            log.warning("model: %s", live.error)
    while True:
        detector.rules_enabled = not ai_active()
        if live.step() and ai_active():
            thr = settings.get().get("ai_threshold", 0.6)
            recent = live.recent_fall(2)
            if min(recent, default=0) < thr * 0.5:
                ai_state["armed"] = True
            confident = ai_state["armed"] and len(recent) == 2 and min(recent) >= thr
            if confident and detector.state == "idle" and not recorder.active and tracker.snapshot()["label"] != "away":
                # second opinion: the model alone can't raise an alarm. The phone must have felt a real jolt
                # recently, or the thermal view must show the person low or on the floor.
                ev = detector.evidence()
                ai_state["blocked"] = None
                standing = detector.upright_share(1.0) >= 0.9      # the camera clearly sees them on their feet
                if (ev["jolt"] or ev["low"]) and not standing:
                    if detector.start_from_model(round(max(recent), 3)):
                        ai_state["armed"] = False
                        log.info("AI model started a fall check (fall probability %.2f, jolt %s, posture %s)",
                                 max(recent), ev["peak"], ev["posture"])
                else:
                    ai_state["blocked"] = time.time()      # shown on the Model page: "AI unsure, sensors disagree"
        time.sleep(0.05)


care_cache = {"value": None, "t": 0}


def refresh_care(force=False):
    """Who's on duty, last check-in, open requests. Re-read every 5 s, or straight after a change."""
    if force or time.time() - care_cache["t"] > 5:
        care_cache["value"], care_cache["t"] = users.care_summary(), time.time()


def family_payload(p):
    """Family accounts get the same status, minus the technical sensor details."""
    out = dict(p)
    sensors = p["sensors"]
    out["sensors"] = {k: {"ok": v["ok"], "last": v.get("last")} for k, v in sensors.items()}
    out["sensors"]["thermal"]["info"] = None
    out["sensors"]["thermal"]["source"] = sensors["thermal"]["source"]
    out.pop("crashes", None)
    return out


def broadcast_status():
    p = status_payload()
    socketio.emit("status", p, to="staff")
    socketio.emit("status", family_payload(p), to="family")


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
        _note_activity(timeline_label())
        detector.tick()
        detector.check_escalation()
        clips.tick()
        refresh_care()
        broadcast_status()
        n += 1
        if n % 30 == 0:
            detector.flush_activity()
        time.sleep(1)


# ------------------------------------------------------------------ pages + sign-in
STAFF = users.STAFF
ADMIN = ("admin",)


@app.route("/")
@page
def index():
    return render_template("index.html", me=current_user())


@app.get("/login")
def login_page():
    u = current_user()
    if u and not u["must_change"]:
        return redirect("/")
    return render_template("login.html", setup=users.count() == 0,
                           change=bool(u and u["must_change"]), me=u)


def _body():
    return request.get_json(force=True, silent=True) or {}


def _who(u=None):
    u = u or current_user()
    return (u["id"], u["name"]) if u else (None, "Someone")


@app.post("/api/login")
def api_login():
    b = _body()
    row, problem = users.verify(str(b.get("username", "")), str(b.get("password", "")))
    if problem:
        return jsonify({"error": problem}), 401
    auth.sign_in(row, remember=bool(b.get("remember")))
    users.audit(row["id"], row["name"], "Signed in", _device(request.headers.get("User-Agent", "")))
    return jsonify({"ok": True, "must_change": bool(row["must_change"])})


def _device(ua):
    """'Chrome on Windows' instead of the full browser string."""
    browser = next((n for k, n in (("Edg/", "Edge"), ("OPR/", "Opera"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"),
                                   ("Safari/", "Safari")) if k in ua), "a browser")
    system = next((n for k, n in (("Android", "Android"), ("iPhone", "iPhone"), ("iPad", "iPad"), ("Windows", "Windows"),
                                  ("Mac OS", "Mac"), ("Linux", "Linux")) if k in ua), "")
    return f"{browser} on {system}" if system else browser


@app.post("/api/setup")
def api_setup():
    """First run only: create the admin account."""
    if users.count() > 0:
        return jsonify({"error": "The admin account already exists. Sign in instead."}), 400
    b = _body()
    errors = _check_account(b, need_password=True)
    if errors:
        return jsonify({"errors": errors}), 400
    uid = users.create(b["username"], b["name"], "admin", b["password"])
    row = users.get(uid)
    auth.sign_in(row, remember=True)
    users.audit(uid, row["name"], "Created the admin account")
    return jsonify({"ok": True})


@app.post("/api/logout")
def api_logout():
    u = current_user()
    if u:
        users.audit(u["id"], u["name"], "Signed out")
    auth.sign_out()
    return jsonify({"ok": True})


USERNAME_OK = set("abcdefghijklmnopqrstuvwxyz0123456789._-")


def _check_account(b, need_password=False):
    errors = {}
    name = str(b.get("name", "")).strip()
    if not name:
        errors["name"] = "Enter their name."
    elif len(name) > 40:
        errors["name"] = "Keep it under 40 characters."
    if "username" in b or need_password:
        un = str(b.get("username", "")).strip().lower()
        b["username"] = un
        if not 3 <= len(un) <= 24 or not set(un) <= USERNAME_OK:
            errors["username"] = "3 to 24 characters: letters, numbers, dots, dashes."
        elif users.by_username(un):
            errors["username"] = "That username is taken."
    if need_password:
        problem = users.check_password_rules(str(b.get("password", "")))
        if problem:
            errors["password"] = problem
    if "phone" in b and len(str(b.get("phone", ""))) > 24:
        errors["phone"] = "That doesn't look like a phone number."
    return errors


# ------------------------------------------------------------------ my account
@app.get("/api/me")
@allow()
@temp_ok
def api_me():
    return jsonify(current_user())


@app.post("/api/me")
@allow()
def api_me_save():
    b = _body()
    u = current_user()
    b.setdefault("name", u["name"])
    errors = _check_account({"name": b["name"], "phone": b.get("phone", "")})
    if errors:
        return jsonify({"errors": errors}), 400
    users.update(u["id"], name=str(b["name"]).strip(), phone=str(b.get("phone", u["phone"])).strip(),
                 relationship=str(b.get("relationship", u["relationship"])).strip()[:30])
    users.audit(u["id"], b["name"], "Updated their details")
    refresh_care(force=True)
    return jsonify(users.public(users.get(u["id"])))


@app.post("/api/me/password")
@allow()
@temp_ok
def api_me_password():
    b = _body()
    u = current_user()
    row = users.get(u["id"])
    if not u["must_change"]:
        from werkzeug.security import check_password_hash
        if not check_password_hash(row["password_hash"], str(b.get("current", ""))):
            return jsonify({"errors": {"current": "That's not your current password."}}), 400
    new = str(b.get("new", ""))
    problem = users.check_password_rules(new)
    if problem:
        return jsonify({"errors": {"new": problem}}), 400
    users.set_password(u["id"], new)
    auth.refresh_session(users.get(u["id"]))
    users.audit(u["id"], u["name"], "Changed their password")
    return jsonify({"ok": True})


@app.post("/api/me/duty")
@allow("caregiver")
def api_me_duty():
    u = current_user()
    on = bool(_body().get("on_duty"))
    users.update(u["id"], on_duty=on)
    users.audit(u["id"], u["name"], "On duty" if on else "Off duty")
    refresh_care(force=True)
    broadcast_status()
    return jsonify(users.public(users.get(u["id"])))


# ------------------------------------------------------------------ people (admin)
@app.get("/api/users")
@allow(*ADMIN)
def api_users():
    return jsonify(users.list_users())


@app.post("/api/users")
@allow(*ADMIN)
def api_users_add():
    b = _body()
    errors = _check_account(b)
    if b.get("role") not in users.ROLES:
        errors["role"] = "Choose a role."
    if errors:
        return jsonify({"errors": errors}), 400
    pw = users.temp_password()
    uid = users.create(b["username"], b["name"], b["role"], pw, str(b.get("phone", "")),
                       str(b.get("relationship", ""))[:30], must_change=True)
    me_id, me_name = _who()
    users.audit(me_id, me_name, "Added an account", f"{b['name']} ({b['role']})")
    refresh_care(force=True)
    return jsonify({"user": users.public(users.get(uid)), "temp_password": pw})


@app.patch("/api/users/<int:uid>")
@allow(*ADMIN)
def api_users_edit(uid):
    row = users.get(uid)
    if not row:
        return jsonify({"error": "No such account."}), 404
    b = {k: v for k, v in _body().items() if k in ("name", "role", "phone", "relationship", "active")}
    me = current_user()
    errors = _check_account({"name": b.get("name", row["name"]), "phone": b.get("phone", row["phone"])})
    if "role" in b and b["role"] not in users.ROLES:
        errors["role"] = "Choose a role."
    losing_admin = row["role"] == "admin" and row["active"] and (
        ("role" in b and b["role"] != "admin") or ("active" in b and not b["active"]))
    if losing_admin and users.active_admins() <= 1:
        errors["role"] = "Keep at least one admin, or nobody can manage accounts."
    if uid == me["id"] and "active" in b and not b["active"]:
        errors["active"] = "You can't turn off your own account."
    if errors:
        return jsonify({"errors": errors}), 400
    if b.get("role") and b["role"] != "caregiver":
        b["on_duty"] = False
    users.update(uid, **b)
    what = ", ".join(f"{k}: {'on' if v is True else 'off' if v is False else v}" for k, v in b.items())
    users.audit(me["id"], me["name"], "Changed an account", f"{row['name']}: {what}")
    refresh_care(force=True)
    return jsonify(users.public(users.get(uid)))


@app.post("/api/users/<int:uid>/reset")
@allow(*ADMIN)
def api_users_reset(uid):
    row = users.get(uid)
    if not row:
        return jsonify({"error": "No such account."}), 404
    pw = users.temp_password()
    users.set_password(uid, pw, must_change=True)
    me_id, me_name = _who()
    users.audit(me_id, me_name, "Reset a password", row["name"])
    return jsonify({"temp_password": pw})


@app.get("/api/audit")
@allow(*ADMIN)
def api_audit():
    return jsonify(users.audit_log())


# ------------------------------------------------------------------ care log
@app.get("/api/care")
@allow()
def api_care():
    return jsonify({"notes": users.list_notes(limit=300), "summary": users.care_summary(),
                    "contacts": {"caregiver": users.contacts("caregiver"), "family": users.contacts("family")}})


@app.post("/api/care")
@allow()
def api_care_add():
    u = current_user()
    b = _body()
    kind, text = b.get("kind"), str(b.get("text", "")).strip()
    allowed = ("note", "checkin") if is_staff(u) else ("request",)
    if kind not in allowed:
        return jsonify({"error": "Your account can't post that."}), 403
    if kind == "note" and not text:
        return jsonify({"errors": {"text": "Write the note first."}}), 400
    if kind == "checkin" and not text:
        text = "Checked in. All good."
    nid = users.add_note(u, kind, text)
    users.audit(u["id"], u["name"], {"note": "Wrote a care note", "checkin": "Checked in",
                                     "request": "Asked for a check-in"}[kind], text[:80])
    refresh_care(force=True)
    socketio.emit("care", {"id": nid, "kind": kind, "author": u["name"], "text": text})
    return jsonify(users.get_note(nid))


@app.post("/api/care/<int:nid>/done")
@allow(*STAFF)
def api_care_done(nid):
    u = current_user()
    note = users.get_note(nid)
    if not note or note["kind"] != "request":
        return jsonify({"error": "No such request."}), 404
    if note["done_ts"]:
        return jsonify({"error": f"{note['done_by']} already answered this."}), 400
    text = str(_body().get("text", "")).strip() or "Checked on her. All good."
    users.finish_request(nid, u, text)
    users.audit(u["id"], u["name"], "Answered a check-in request", f"From {note['author']}: {text[:60]}")
    refresh_care(force=True)
    socketio.emit("care", {"id": nid, "kind": "request_done", "author": u["name"], "text": text, "for": note["user_id"]})
    return jsonify(users.get_note(nid))


@app.post("/api/events/<int:event_id>/note")
@allow(*STAFF)
def api_event_note(event_id):
    u = current_user()
    text = str(_body().get("text", "")).strip()
    if not text:
        return jsonify({"errors": {"text": "Write what happened first."}}), 400
    nid = users.add_note(u, "event", text, event_id=event_id)
    users.audit(u["id"], u["name"], "Added a note to an event", f"Event {event_id}: {text[:60]}")
    return jsonify(users.get_note(nid))


# ------------------------------------------------------------------ monitoring data
@app.get("/api/status")
@allow()
def api_status():
    p = status_payload()
    return jsonify(p if is_staff(current_user()) else family_payload(p))


def _with_clip(rows):
    notes = users.notes_for_events([r["id"] for r in rows])
    for r in rows:
        r["has_clip"] = clipmod.exists(r["id"])
        r["notes"] = notes.get(r["id"], [])
    return rows


@app.get("/api/events")
@allow()
def api_events():
    return jsonify(_with_clip(db.list_events(request.args.get("kind", "all"))))


def _saved_note(event_id):
    return clipmod.CLIP_DIR / f"event_{int(event_id)}.saved.json"


@app.get("/api/clips/<int:event_id>")
@allow()
def api_clip(event_id):
    if not clipmod.exists(event_id):
        return jsonify({"error": "No clip for this event. Clips are kept from now on for every possible fall."}), 404
    out = clipmod.for_browser(event_id)
    note = _saved_note(event_id)
    out["saved"] = json.loads(note.read_text()) if note.exists() else None
    return jsonify(out)


@app.get("/api/clips/<int:event_id>/thumb")
@allow()
def api_clip_thumb(event_id):
    if not clipmod.exists(event_id):
        return jsonify({"error": "no clip"}), 404
    return jsonify({"frame": clipmod.thumbnail(event_id)})


@app.post("/api/clips/<int:event_id>/save")
@allow(*STAFF)
def api_clip_save(event_id):
    """Turn a real event into a labelled training trial (same format as the Record page)."""
    label = _body().get("label")
    if label not in config.ACTIVITY_LABELS:
        return jsonify({"error": "Choose what actually happened."}), 400
    if not clipmod.exists(event_id):
        return jsonify({"error": "No clip for this event."}), 404
    z = clipmod.load(event_id)
    ts = z["thermal_ts"]
    if len(ts) < 8:
        return jsonify({"error": "This clip is too short to train on."}), 400
    imu = {n: (z[f"{n}_ts"], z[f"{n}_data"]) for n in config.IMU_STREAMS if f"{n}_ts" in z}
    result = rec.save(label, float(ts[0]), float(ts[-1]), ts, z["thermal_data"], imu, str(z["thermal_source"]))
    _saved_note(event_id).write_text(json.dumps({"label": label, "file": result["file"], "ts": time.time()}))
    log.info("event %s saved as training trial %s", event_id, result["file"])
    me_id, me_name = _who()
    users.audit(me_id, me_name, "Saved an event to training data", f"Event {event_id} as {label}")
    return jsonify(result)


@app.get("/api/events.csv")
@allow(*STAFF)
def api_events_csv():
    name = time.strftime("fallguard-events-%Y%m%d.csv")
    return Response(db.events_csv(), mimetype="text/csv",
                    headers={"Content-Disposition": f"attachment; filename={name}"})


@app.get("/api/activity")
@allow()
def api_activity():
    detector.flush_activity()
    return jsonify(db.activity_today())


@app.get("/api/settings")
@allow()
def api_get_settings():
    return jsonify(settings.get())


# which role may change which setting
SETTING_ROLES = {
    "room_name": ADMIN, "person_name": ADMIN, "escalate_after_sec": ADMIN, "escalate_if_no_duty": ADMIN,
    "verification_sec": STAFF, "sensitivity": STAFF, "sound": STAFF,
    "detector_mode": ADMIN, "ai_threshold": STAFF,
}


@app.post("/api/settings")
@allow(*STAFF)
def api_save_settings():
    u = current_user()
    data = {k: v for k, v in _body().items() if u["role"] in SETTING_ROLES.get(k, ())}
    errors = {}
    if "room_name" in data:
        data["room_name"] = str(data["room_name"]).strip()[:40]
        if not data["room_name"]:
            errors["room_name"] = "Enter a room name."
    if "person_name" in data:
        data["person_name"] = str(data["person_name"]).strip()[:40]
    for key, lo, hi, msg in (("verification_sec", 10, 60, "Choose between 10 and 60 seconds."),
                             ("escalate_after_sec", 30, 900, "Choose between 30 seconds and 15 minutes.")):
        if key in data:
            try:
                data[key] = int(data[key])
                if not lo <= data[key] <= hi:
                    raise ValueError
            except (TypeError, ValueError):
                errors[key] = msg
    if "detector_mode" in data and data["detector_mode"] not in ("ai", "rules"):
        errors["detector_mode"] = "Choose AI model or rules."
    if "ai_threshold" in data:
        try:
            data["ai_threshold"] = round(float(data["ai_threshold"]), 2)
            if not 0.3 <= data["ai_threshold"] <= 0.95:
                raise ValueError
        except (TypeError, ValueError):
            errors["ai_threshold"] = "Choose between 30% and 95%."
    if "sensitivity" in data and data["sensitivity"] not in config.IMPACT_THRESHOLDS:
        errors["sensitivity"] = "Unknown sensitivity."
    for key in ("sound", "escalate_if_no_duty"):
        if key in data:
            data[key] = bool(data[key])
    if errors:
        return jsonify({"errors": errors}), 400
    before = settings.get()
    changed = {k: v for k, v in data.items() if before.get(k) != v}
    saved = settings.save(data)
    if changed:
        users.audit(u["id"], u["name"], "Changed settings", ", ".join(f"{k} = {v}" for k, v in changed.items()))
    return jsonify(saved)


@app.get("/api/record")
@allow(*STAFF)
def api_record():
    labels = [{"id": k, "name": v[0], "kind": v[1], "how": v[2]} for k, v in RECORD_INFO.items()
              if k in config.ACTIVITY_LABELS]
    known = {l["id"] for l in labels}
    labels += [{"id": k, "name": k.replace("_", " ").capitalize(), "kind": "daily", "how": ""}
               for k in config.ACTIVITY_LABELS if k not in known]
    return jsonify({"labels": labels, "target": config.RECORD_TARGET,
                    "summary": rec.summary(), "status": recorder.status()})


@app.post("/api/record/start")
@allow(*ADMIN)
def api_record_start():
    label = _body().get("label")
    info = health["thermal"]["info"] or {}
    try:
        return jsonify(recorder.start(label, info.get("source", wanted_source())))
    except (ValueError, RuntimeError) as e:
        return jsonify({"error": str(e)}), 400


@app.post("/api/record/stop")
@allow(*ADMIN)
def api_record_stop():
    try:
        result = recorder.stop()
    except RuntimeError as e:
        return jsonify({"error": str(e)}), 400
    log.info("recorded %s", result.get("file"))
    return jsonify(result)


@app.post("/api/record/cancel")
@allow(*ADMIN)
def api_record_cancel():
    recorder.cancel()
    return jsonify({"ok": True})


@app.post("/api/record/discard")
@allow(*ADMIN)
def api_record_discard():
    name = _body().get("file", "")
    try:
        rec.discard(name)
    except FileNotFoundError:
        return jsonify({"error": "no such trial"}), 404
    return jsonify({"ok": True})


@app.get("/api/models")
@allow(*STAFF)
def api_models():
    comp = config.MODEL_DIR / "comparison"
    files = sorted(p.name for p in comp.glob("*.png")) if comp.exists() else []
    return jsonify({"models": model_runtime.available(), "active": live.pred.name if live.pred else model_runtime.active_name(),
                    "loaded": live.ready, "error": live.error, "images": files,
                    "table": (comp / "comparison.md").read_text() if (comp / "comparison.md").exists() else ""})


@app.get("/api/models/image/<name>")
@allow(*STAFF)
def api_model_image(name):
    from flask import send_from_directory
    comp = config.MODEL_DIR / "comparison"
    if "/" in name or "\\" in name or not name.endswith(".png") or not (comp / name).exists():
        return jsonify({"error": "no such image"}), 404
    return send_from_directory(comp, name, max_age=0)


@app.post("/api/models/active")
@allow(*ADMIN)
def api_model_active():
    name = _body().get("name")
    if name not in [m["name"] for m in model_runtime.available()]:
        return jsonify({"error": "That model hasn't been trained yet."}), 400
    ok = live.load(name)
    if not ok:
        return jsonify({"error": live.error}), 400
    model_runtime.set_active(name)
    me_id, me_name = _who()
    users.audit(me_id, me_name, "Switched the AI model", name)
    return jsonify({"active": name})


@app.post("/api/thermal-source")
@allow(*ADMIN)
def api_thermal_source():
    """Switch between the webcam, the real thermal camera and the test pattern without restarting."""
    src = _body().get("source")
    if src not in THERMAL_CHOICES:
        return jsonify({"error": "Unknown thermal source."}), 400
    if recorder.active:
        return jsonify({"error": "Stop the recording first."}), 400
    settings.save({"thermal_source": src})
    switch_event.set()
    me_id, me_name = _who()
    users.audit(me_id, me_name, "Switched the thermal source", THERMAL_CHOICES[src])
    return jsonify({"source": src})


@app.post("/api/recalibrate")
@allow(*STAFF)
def api_recalibrate():
    cam = health["thermal"]["cam"]
    if cam is not None:
        cam.recalibrate()
    return jsonify({"ok": cam is not None})


# ------------------------------------------------------------------ live connection
@socketio.on("connect")
def on_connect():
    u = current_user()
    if u is None or u["must_change"]:
        return False                       # not signed in: refuse the live connection
    join_room("staff" if is_staff(u) else "family")
    join_room(f"user-{u['id']}")


def _socket_user():
    """Re-check the account on every action, so a turned-off account can't keep acting."""
    from flask import g
    g.pop("user", None)
    u = current_user()
    if u is None:
        disconnect()
    return u


@socketio.on("cancel_alert")
def on_cancel():
    u = _socket_user()
    if not is_staff(u):
        return
    event_id = detector.cancel(by=u["name"])
    if event_id:
        users.audit(u["id"], u["name"], "Marked a false alarm", f"Event {event_id}")
    broadcast_status()


@socketio.on("acknowledge_alert")
def on_ack():
    u = _socket_user()
    if u is None:
        return
    snap = detector.snapshot()
    # family can respond once they've been brought in; caregivers and admins any time
    if not is_staff(u) and not snap.get("escalated"):
        return
    event_id = detector.acknowledge(by=u["name"])
    if event_id:
        users.audit(u["id"], u["name"], "Responded to a fall", f"Event {event_id}")
    broadcast_status()


@socketio.on("simulate_fall")
def on_simulate():
    u = _socket_user()
    if not is_staff(u):
        return
    users.audit(u["id"], u["name"], "Sent a test alert")
    detector.simulate()
    broadcast_status()


def _lan_ip():
    """This laptop's address on the Wi-Fi, so the printed link works from a phone."""
    import socket
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sk:
            sk.connect(("10.255.255.255", 1))
            return sk.getsockname()[0]
    except OSError:
        return "127.0.0.1"


def main():
    db.init_db()
    users.init()
    settings.value = db.get_settings()
    refresh_care(force=True)
    if os.environ.get("THERMAL_SOURCE") in THERMAL_CHOICES:     # set on the command line: use it for this run
        settings.save({"thermal_source": os.environ["THERMAL_SOURCE"]})
    log.info("dashboard started, thermal=%s phone=%s", wanted_source(),
             "mock" if config.USE_MOCK_IMU else config.PHONE_URL)
    for fn in (thermal_loop, imu_loop, status_loop, model_loop):
        threading.Thread(target=keep_alive(fn), name=fn.__name__, daemon=True).start()
    host = "127.0.0.1" if config.DASHBOARD_HOST in ("127.0.0.1", "localhost") else _lan_ip()
    print(f"\n  FallGuard dashboard: http://{host}:{config.DASHBOARD_PORT}")
    if users.count() == 0:
        print("  First run: open the link above to create the admin account.")
    if host != "127.0.0.1":
        print("  Phones on the same Wi-Fi can open that link and sign in.")
    print(f"  thermal source: {THERMAL_CHOICES[wanted_source()]}   phone: "
          f"{'simulated' if config.USE_MOCK_IMU else config.PHONE_URL}\n")
    socketio.run(app, host=config.DASHBOARD_HOST, port=config.DASHBOARD_PORT,
                 allow_unsafe_werkzeug=True)


if __name__ == "__main__":
    main()
