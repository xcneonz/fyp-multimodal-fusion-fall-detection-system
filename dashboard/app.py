"""Kinemera live dashboard."""
import base64
import logging
import os
import sys

for _flag, _var in (("--site", "KINEMERA_SITE"), ("--port", "DASHBOARD_PORT")):
    if _flag in sys.argv[1:-1]:
        os.environ[_var] = sys.argv[sys.argv.index(_flag) + 1]
if "--dev" in sys.argv:
    os.environ["KINEMERA_DEV"] = "1"
if "--site" in sys.argv:
    os.environ.setdefault("MOCK_IMU", "1")
    os.environ.setdefault("DASHBOARD_PORT", "5001")
from pathlib import Path
import threading
import time
import traceback
import webbrowser
from collections import deque
from logging.handlers import RotatingFileHandler

import numpy as np
from flask import Flask, Response, jsonify, redirect, render_template, request
from flask_socketio import SocketIO, disconnect, join_room

import config
from capture.phyphox_client import make_imu_client
from capture.thermal_capture import CHOICES as THERMAL_CHOICES, close as close_thermal, make_thermal
import json
import re
from urllib.parse import urlsplit

from dashboard import auth
from dashboard.auth import allow, can, current_user, page, temp_ok
from edge import alerts, clips as clipmod, db, guide, homes, kit, mailer, recorder as rec, residents, thermal_features, users, voice as voicemod
from edge.wellbeing import Wellbeing
from edge.activity import ActivityTracker
from edge.detector import Detector
from edge.wearer import Wearer
from edge import model_runtime
from preprocessing.windowing import to_model_grid

app = Flask(__name__)
auth.init_app(app)


@app.context_processor
def _asset_urls():
    """Static file URLs with ?v=<modified time>, so browsers never use a stale copy."""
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

config.DB_PATH.parent.mkdir(parents=True, exist_ok=True)
log = logging.getLogger("kinemera")
log.setLevel(logging.INFO)
_fh = RotatingFileHandler(config.DB_PATH.parent / "dashboard.log", maxBytes=500_000, backupCount=1, encoding="utf-8")
_fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
log.addHandler(_fh)
SEND_HZ = 25
SHAKE_MS2 = 1.5


class Settings:
    """Cached copy of the saved settings, so the detector doesn't hit SQLite 10x a second."""

    def __init__(self):
        self.value = dict(db.DEFAULT_SETTINGS)
        self.homes = {}

    def _own(self, home):
        if home not in self.homes:
            h = homes.get(home)
            if h is None:
                return None
            self.homes[home] = h["settings"]
        return self.homes[home]

    def at(self):
        """Where the sensors are: None for the hub's own place, or a home's id."""
        home = self.value.get("sensors_at")
        return home if home is not None and self._own(home) is not None else None

    def get(self):
        return self.of(self.at())

    def of(self, home):
        own = self._own(home) if home is not None else None
        if own is None:
            return self.value
        return {**self.value, **{k: db.DEFAULT_SETTINGS[k] for k in homes.OWN if k in db.DEFAULT_SETTINGS},
                **own, "care_mode": "home", "place_name": ""}

    def save(self, changes, home=None):
        if home is None:
            self.value = db.save_settings(changes)
        else:
            self.homes[home] = homes.save_settings(home, changes) or {}
        return self.of(home)


settings = Settings()


def place(u):
    """The place an account belongs to: None for the hub's own (the care centre), or its home's id."""
    return u.get("home_id") if u else None


def here(u):
    """The sensors are watching this account's place right now."""
    return place(u) == settings.at()


def public_settings(home=None):
    """The settings without the address and health information, or where the sensors are (only the Kinemera admin sees that)."""
    return {k: v for k, v in settings.of(home).items() if k not in db.PRIVATE_SETTINGS and k != "sensors_at"}


def room(kind, home):
    """Socket rooms are per place, so nobody gets another place's status, heat view or alerts."""
    return f"{kind}-{home or 0}"


HUB_ID = kit.label()["kit_id"]
detector = Detector(settings.get)
tracker = ActivityTracker()
wearer = Wearer(lambda: detector.moving_now() if detector.imu_fresh() else None)
recorder = rec.Recorder()
clips = clipmod.ClipKeeper()

RECORD_INFO = {
    "walking": ("Walking", "daily", "Walk across the sensor's view and back at a normal pace."),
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


switch_event = threading.Event()


detector.on_start = lambda event_id, started: clips.begin(event_id, started, _thermal_source())
detector.responders = lambda: len(users.on_duty())
detector.alert_everyone = lambda: settings.get().get("care_mode") == "home"


def _on_escalate(event_id, reason):
    users.audit(None, "System", "Every caregiver alerted", f"Event {event_id}: {reason}")
    log.info("event %s: every caregiver alerted (%s)", event_id, reason)


detector.on_escalate = _on_escalate
detector.on_note = lambda text: log.info(text)

voice = voicemod.VoiceCheck(on_change=db.add_voice, choice=lambda: settings.get().get("voice", voicemod.DEFAULT_VOICE))
voice_at = {"event": None, "state": "idle"}


def _told():
    """Who the room speaker says it told, once the fall is confirmed."""
    if settings.get().get("care_mode") == "home":
        return "the family"
    duty = [voicemod.spoken_name(p["name"]) for p in users.on_duty()]
    return voicemod.told_words(duty) if duty else "every caregiver"


def follow_voice():
    """Once a second: tells the room speaker where the alert is."""
    snap = detector.snapshot()
    state, eid = snap["state"], snap.get("event_id") or detector.event_id
    at = voice_at
    if state in ("verifying", "confirmed", "responding") and eid != at["event"]:
        if at["event"] is not None:
            voice.stop(at["event"])
        at["event"], at["state"] = eid, "idle"
        if state != "responding" and settings.get().get("voice_checkin", True):
            voice.start(eid, settings.get().get("person_name") or "", snap["is_test"])
    if at["event"] is not None:
        if state == "confirmed" and at["state"] != "confirmed":
            voice.confirmed(eid, _told())
        elif state == "responding" and at["state"] != "responding":
            voice.responding(eid, snap.get("responder") or "")
        elif state == "idle":
            e = db.get_event(at["event"])
            if e and e["status"] == db.RECOVERED:
                voice.recovered(at["event"])
            else:
                voice.stop(at["event"])
            at["event"] = None
    at["state"] = state


def _place_mode(home):
    return "home" if home is not None else settings.value.get("care_mode", "centre")


def tell(kind, people, home, path="#/monitor", event_id=None, **kw):
    """A phone alert to these accounts, worded for this place."""
    title, message = alerts.words(kind, settings.of(home), **kw)
    return alerts.send(kind, people, title, message, path, event_id)


alert_at = {"event": None, "test": False, "told": set(), "escalated": False, "since": 0.0, "last": 0.0, "done": True}


def follow_alerts():
    """Once a second: phone alerts for a confirmed fall, repeated each minute until someone responds."""
    snap, a, now = detector.snapshot(), alert_at, time.time()
    state, eid, home = snap["state"], snap.get("event_id"), settings.at()
    mode = _place_mode(home)

    def push(kind, **kw):
        people = alerts.who(kind, home, mode, **kw)
        tell(kind, people, home, event_id=a["event"], test=a["test"])
        a["told"] |= {u["id"] for u in people}
        a["last"] = now

    if state == "confirmed":
        if a["event"] != eid:
            a.update(event=eid, test=snap["is_test"], told=set(), escalated=bool(snap.get("escalated")), since=now, done=False)
            push(alerts.ESCALATED if a["escalated"] else alerts.FALL)
        elif snap.get("escalated") and not a["escalated"]:
            a["escalated"] = True
            push(alerts.ESCALATED)
        elif now - a["last"] >= alerts.REPEAT_SEC and now - a["since"] < alerts.REPEAT_FOR_SEC:
            push(alerts.ESCALATED if a["escalated"] else alerts.FALL)
        return
    if a["done"] or a["event"] is None:
        return
    a["done"] = True
    e = db.get_event(a["event"])
    if state == "responding" and eid == a["event"]:
        by, by_id, how = snap.get("responder") or "", snap.get("responder_id"), ""
    elif e and e["status"] == db.CANCELLED:
        by, by_id, how = e["responder"] or "", None, "false_alarm"
    else:
        return
    people = [u for u in alerts.who(alerts.RESPONDED, home, mode, told=a["told"])
              if u["id"] != by_id and (by_id is not None or u["name"] != by)]
    tell(alerts.RESPONDED, people, home, event_id=a["event"], test=a["test"], by=by, detail=how)


def voice_status():
    """The room speaker, for Devices, Settings and the alert screen."""
    return {"ready": voice.ready, "starting": voice.loading, "why": voice.why, "on": bool(settings.get().get("voice_checkin", True)),
            "parts": voice.parts, "check": voice.public(), "voices": voicemod.voices(),
            "voice": voicemod.pick_voice(settings.get().get("voice", voicemod.DEFAULT_VOICE))}


def notice_words(kind, since, home=None):
    """A wellbeing notice as a title and a sentence, for the alert and the activity log."""
    name = settings.of(home).get("person_name") or "They"
    mins = max(1, round((time.time() - since) / 60))
    span = f"{mins // 60} hour{'s' if mins // 60 > 1 else ''}" if mins >= 60 else f"{mins} minutes"
    at = time.strftime("%H:%M", time.localtime(since))
    if kind == "bed":
        return f"Out of bed for {span}", f"{name} got up at {at} and hasn't gone back to bed."
    return f"No movement for {span}", f"{name} has been still since {at}. It may be worth checking on them."


def _raise_notice(kind, since):
    nid = db.add_notice(kind, since)
    title, text = notice_words(kind, since, settings.at())
    users.audit(None, "System", title, text)
    log.info("wellbeing notice: %s. %s", title, text)
    socketio.emit("notice", {"id": nid, "kind": kind, "since": since, "title": title, "text": text},
                  to=room("place", settings.at()))
    return nid


def _end_notice(nid, how):
    db.end_notice(nid, how)
    socketio.emit("notice", {"id": nid, "ended": True}, to=room("place", settings.at()))


wellbeing = Wellbeing(lambda: settings.get(), _raise_notice, _end_notice)
notices_cache = {"value": [], "t": 0}


def check_wellbeing():
    t = health["thermal"]
    feats = t["features"] if _fresh(t["last"], time.time()) else None
    snap = tracker.snapshot()
    wellbeing.tick(time.time(), snap["label"], bool(snap["evidence"].get("phone_moving")),
                   bool(feats and feats.get("present")), detector.posture, detector.zone)
    if time.time() - notices_cache["t"] > 5 or wellbeing.open.keys() != {n["kind"] for n in notices_cache["value"]}:
        notices_cache["value"], notices_cache["t"] = db.open_notices(settings.at()), time.time()

health = {
    "thermal": {"times": deque(maxlen=40), "last": None, "error": None, "info": None,
                "features": None, "cam": None},
    "acc": {"counts": deque(), "last": None, "gravity": None, "problem": None, "moved": None},
    "gyr": {"counts": deque(), "last": None},
    "crashes": {},
}


def keep_alive(fn):
    """Runs a loop forever."""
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
            h["cam"], h["info"] = cam, cam.info()
            log.info("thermal source: %s%s", src, " (reconnected)" if h["error"] else "")
            h["error"] = None
        except Exception as e:
            if str(e) != h["error"]:
                log.warning("thermal sensor didn't open: %s", e)
            h["cam"], h["error"] = None, str(e)
            h["info"] = {"source": src, "label": THERMAL_CHOICES.get(src, src)}
            switch_event.wait(2)
            switch_event.clear()
            continue
        fails = n = 0
        while fails < 40 and wanted_source() == src:
            ts, frame = cam.read()
            if frame is None:
                fails += 1
                time.sleep(0.05)
                continue
            fails, n = 0, n + 1
            model = to_model_grid(frame)
            feats = thermal_features.extract(model, settings.get().get("rest_zones"), pick=wearer.pick)
            detector.set_posture(feats["posture"], feats["zone"])
            tracker.add_thermal(feats)
            recorder.add_thermal(ts, frame)
            clips.add_thermal(ts, frame)
            live.add_thermal(ts, model)
            h["times"].append(ts)
            h["last"], h["features"] = ts, feats
            h["info"] = cam.info()
            socketio.emit("thermal", to=room("live", settings.at()), data={"t": ts, "frame": np.round(frame, 1).ravel().tolist(),
                                      "rows": int(frame.shape[0]), "cols": int(frame.shape[1]),
                                      "min": round(float(frame.min()), 1),
                                      "max": round(float(frame.max()), 1), "features": feats,
                                      "trail": tracker.snapshot()["trail"],
                                      "room": room_shades(cam) if n % config.THERMAL_HZ == 1 else None})
        close_thermal(cam)
        h["cam"] = None
        if wanted_source() == src:
            h["error"] = "Thermal source stopped sending frames, reconnecting"
            log.warning("thermal sensor stopped sending frames after %d, reconnecting", n)


def room_shades(cam):
    """The room picture for the screen, once a second: it barely changes, and the frames stay small."""
    v = getattr(cam, "room_view", None)
    return None if v is None else base64.b64encode(np.clip(v, 0, 255).astype(np.uint8).tobytes()).decode()


def _downsample(n):
    return max(1, int(round(n / (SEND_HZ * 0.1))))


location = {"has": False, "fix": None, "at": None}
LOCATION_FRESH_SEC = 30


def location_loop(client):
    while True:
        time.sleep(1.0)
        if not detector.imu_fresh():
            continue
        try:
            got = client.location()
        except Exception:
            continue
        now = time.time()
        location["has"] = got["has"]
        note = getattr(client, "location_note", None)
        if note and note != location.get("note"):
            log.info("phone: %s", note)
        location["note"] = note
        if got["fix"]:
            lat, lon, acc, age = got["fix"]
            location.update(fix={"lat": round(lat, 6), "lon": round(lon, 6),
                                 "accuracy": None if acc is None else round(acc, 1)}, at=now - age)


def imu_loop():
    client = make_imu_client()
    threading.Thread(target=location_loop, args=(client,), daemon=True, name="location").start()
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
            if len(dyn) and float(np.max(np.abs(dyn))) > SHAKE_MS2:
                a["moved"] = now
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
            socketio.emit("imu", msg, to=room("live", settings.at()))
        time.sleep(0.1)


def _rate(counts, now):
    while counts and counts[0][0] < now - 2:
        counts.popleft()
    return sum(n for _, n in counts) / 2


def _fresh(last, now):
    return last is not None and now - last < config.STALE_AFTER_SEC


def status_payload(home=None):
    """The once-a-second status for one place."""
    if home != settings.at():
        return _unplugged_payload(home)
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
    snap = detector.snapshot()
    return {
        "now": now,
        "uptime": now - STARTED,
        "settings": public_settings(home),
        "hub": HUB_ID,
        "connected": True,
        "coverage": coverage,
        "alert": snap,
        "severity": live_severity(snap),
        "spot": room_spot(home),
        "activity": tracker.snapshot(),
        "recording": recorder.status(),
        "today": db.today_summary(home),
        "recent": _with_clip(db.list_events("all", limit=5, home=home)),
        "sensors": {
            "thermal": {"ok": thermal_ok, "last": t["last"], "error": t["error"], "source": wanted_source(),
                        "choices": THERMAL_CHOICES,
                        "fps": len(recent) / 2, "info": t["info"], "features": t["features"]},
            "acc": {"ok": acc_ok, "last": a["last"], "rate": _rate(a["counts"], now),
                    "gravity": a["gravity"], "url": config.PHONE_URL, "mock": config.USE_MOCK_IMU,
                    "problem": a["problem"]},
            "gyr": {"ok": _fresh(g["last"], now), "last": g["last"], "rate": _rate(g["counts"], now)},
        },
        "care": care_cache["value"] if home is None else users.care_summary(home),
        "fall_news": fall_news(home),
        "notices": notices_cache["value"],
        "detector": (f"AI model ({live.pred.name})" if ai_active() else "Rule-based (impact + stillness + posture)"),
        "ai": ai_snapshot(),
        "crashes": health["crashes"],
        "model_ready": live.ready,
        "voice": voice_status(),
    }


IDLE_ALERT = {"state": "idle", "is_test": False, "peak": None, "started": None, "after_fall": None, "activity": "away",
              "posture": None, "last_moved": None, "trigger": None, "confidence": None, "view": "out", "zone": None,
              "long_lie": False, "lying_for": 0.0, "lying_limit": 0}
OFF = {"ok": False, "last": None}


def _unplugged_payload(home):
    """A home whose kit isn't sending anything to this hub: its own events and family, nothing live."""
    now = time.time()
    return {"now": now, "uptime": now - STARTED, "settings": public_settings(home), "hub": HUB_ID, "connected": False,
            "coverage": "none", "alert": dict(IDLE_ALERT), "activity": {"label": "away", "for": 0, "trail": [], "evidence": {}},
            "recording": {"active": False}, "today": db.today_summary(home),
            "recent": _with_clip(db.list_events("all", limit=5, home=home)),
            "sensors": {"thermal": {**OFF, "error": None, "source": None, "choices": {}, "fps": 0, "info": None, "features": None},
                        "acc": {**OFF, "rate": 0, "gravity": None, "url": "", "mock": False, "problem": None},
                        "gyr": {**OFF, "rate": 0}},
            "care": users.care_summary(home), "fall_news": fall_news(home), "notices": db.open_notices(home),
            "detector": "", "ai": None,
            "crashes": {}, "model_ready": False, "voice": None}


live = model_runtime.LiveModel()
ai_state = {"armed": True}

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
    """Runs the model and starts a fall check after two confident predictions in a row."""
    if not live.ready and not live.loading:
        live.load()
        if live.error:
            log.warning("model: %s", live.error)
    while True:
        detector.rules_enabled = not ai_active()
        if detector.countdown_over():
            detector.tick()
        if live.step() and ai_active():
            thr = settings.get().get("ai_threshold", 0.6)
            recent = live.recent_fall(2)
            if min(recent, default=0) < thr * 0.5:
                ai_state["armed"] = True
            confident = ai_state["armed"] and len(recent) == 2 and min(recent) >= thr
            if confident and detector.state == "idle" and not recorder.active:
                ev = detector.evidence()
                if ai_may_start():
                    ai_state["blocked"] = None
                    if detector.start_from_model(round(max(recent), 3)):
                        ai_state["armed"] = False
                        log.info("AI model started a fall check (fall probability %.2f, jolt %s, posture %s)",
                                 max(recent), ev["peak"], ev["posture"])
                else:
                    ai_state["blocked"] = time.time()
        time.sleep(0.05)


def ai_may_start():
    """The AI model only starts a check when the thermal sensor sees them right now, low or on the floor."""
    if not detector.visible() or detector.resting():
        return False
    return detector.evidence()["low"] and detector.upright_share(1.0) < 0.9


care_cache = {"value": None, "t": 0}


def refresh_care(force=False):
    """Who's on duty, last check-in, open requests."""
    if force or time.time() - care_cache["t"] > 5:
        care_cache["value"], care_cache["t"] = users.care_summary(), time.time()


def fall_news(home=None):
    """A fall a caregiver confirmed as real in the last 12 hours: the care centre family's urgent alert."""
    if home is not None or settings.value.get("care_mode") == "home":
        return None
    e = db.last_real_fall(home)
    if not e:
        return None
    by = e["outcome_by"] or e["responder"] or ""
    phone = next((c["phone"] for c in users.contacts("caregiver") if c["name"] == by), "")
    return {"id": e["id"], "ts": e["ts"], "outcome_ts": e["outcome_ts"], "by": by, "phone": phone,
            "test": e["detector"] == "test"}


def family_payload(p):
    """Family accounts get the same status, minus the technical sensor details."""
    out = dict(p)
    sensors = p["sensors"]
    out["sensors"] = {k: {"ok": v["ok"], "last": v.get("last")} for k, v in sensors.items()}
    out["sensors"]["thermal"]["info"] = None
    out["sensors"]["thermal"]["source"] = sensors["thermal"]["source"]
    out["sensors"]["acc"]["mock"] = bool(sensors["acc"].get("mock"))
    out.pop("crashes", None)
    out.pop("severity", None)
    out["recent"] = [{k: v for k, v in e.items() if k != "severity"} for e in p.get("recent", [])]
    return out


def family_residents(u):
    """The residents a care centre family member is linked to; empty means not linked yet (they see the whole centre)."""
    if u and u["role"] == "family" and place(u) is None and _mode(u) == "centre":
        return residents.of_family(u["id"])
    return []


def _fall_news_for(rids):
    with db._lock, db._conn() as c:
        e = c.execute(f"SELECT * FROM events WHERE home_id IS NULL AND outcome = ? AND outcome_ts > ? AND resident_id IN "
                      f"({','.join('?' * len(rids))}) ORDER BY outcome_ts DESC LIMIT 1", (db.REAL_FALL, time.time() - 12 * 3600, *rids)).fetchone()
    if not e:
        return None
    by = e["outcome_by"] or e["responder"] or ""
    phone = next((c["phone"] for c in users.contacts("caregiver") if c["name"] == by), "")
    return {"id": e["id"], "ts": e["ts"], "outcome_ts": e["outcome_ts"], "by": by, "phone": phone, "test": e["detector"] == "test"}


def family_view(p, rids):
    out = family_payload(p)
    if rids:
        out["recent"] = [e for e in out.get("recent", []) if e.get("resident_id") in rids]
        out["fall_news"] = _fall_news_for(rids)
        out["care"] = users.care_summary(None, rids)
    return out


family_rooms = {}


def _family_room(rids):
    key = "fam-" + "-".join(str(r) for r in sorted(rids))
    family_rooms[key] = sorted(rids)
    return key


def _send_status(home, p):
    socketio.emit("status", p, to=room("full", home))
    socketio.emit("status", family_payload(p), to=room("summary", home))
    if home is None:
        for key, rids in list(family_rooms.items()):
            socketio.emit("status", family_view(p, rids), to=key)


def broadcast_status(others=False):
    """The live place every second; with others=True, the homes whose kit isn't here too (their events, people)."""
    at = settings.at()
    p = status_payload(at)
    _send_status(at, p)
    if others:
        for home in [None, *(h["id"] for h in homes.all_homes() if h["claimed"])]:
            if home != at:
                _send_status(home, status_payload(home))
    return p


GAPS = {"none": ("Monitoring stopped", "Nothing from either sensor"),
        "thermal_only": ("Motion sensor offline", "Falls out of the thermal sensor's view can't be felt"),
        "motion_only": ("Thermal sensor offline", "Posture can't be checked")}
gap = {"kind": None, "since": None, "logged": False}
gap_told = {}
DEVICE_ALERT_GAP_SEC = 1800


def watch_coverage(coverage):
    """Logs when monitoring has been down for a minute, and when it's back."""
    kind, now = (None if coverage == "full" else coverage), time.time()
    if kind != gap["kind"]:
        if gap["logged"]:
            users.audit(None, "System", "Monitoring back" if kind is None else "Monitoring changed",
                        f"{GAPS[gap['kind']][0]} for {max(1, round((now - gap['since']) / 60))} min")
        gap.update(kind=kind, since=now, logged=False)
    elif kind and not gap["logged"] and now - gap["since"] >= 60:
        users.audit(None, "System", *GAPS[kind])
        log.warning("%s: %s", *GAPS[kind])
        gap["logged"] = True
        if now - gap_told.get(kind, 0) >= DEVICE_ALERT_GAP_SEC:
            gap_told[kind] = now
            home = settings.at()
            tell(alerts.DEVICE, alerts.who(alerts.DEVICE, home, _place_mode(home)), home, path="#/devices",
                 detail=GAPS[kind][0])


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


RECORD_PAGE_SEC = 8
record_page = {"t": 0.0}


def status_loop():
    n = 0
    while True:
        detector.paused = recorder.active or time.time() - record_page["t"] < RECORD_PAGE_SEC
        tracker.tick()
        _note_activity(timeline_label())
        detector.tick()
        detector.check_escalation()
        try:
            follow_alerts()
        except Exception:
            log.exception("phone alerts")
        follow_voice()
        clips.tick()
        refresh_care()
        check_wellbeing()
        watch_coverage(broadcast_status(others=n % 3 == 0)["coverage"])
        n += 1
        if n % 30 == 0:
            detector.flush_activity()
        time.sleep(1)


auth.get_mode = lambda: settings.value.get("care_mode", "centre")


def _mode(u=None):
    """How this account uses Kinemera: at home (a home with its own kit, or a home hub), or in the care centre."""
    return "home" if place(u) is not None else settings.value.get("care_mode", "centre")


@app.get("/")
def landing():
    """Public front page."""
    u = current_user()
    return render_template("landing.html", me=u if u and not u["must_change"] else None, new=users.count() == 0)


@app.get("/app")
@page
def index():
    u = current_user()
    return render_template("index.html", me=u, mode=_mode(u), countdowns=config.COUNTDOWN_CHOICES, dev=config.DEV,
                           settable=sorted(settable(u)))


@app.get("/login")
def login_page():
    u = current_user()
    if u and not u["must_change"]:
        return redirect("/app")
    if users.count() == 0:
        return redirect("/start")
    return render_template("login.html", screen="change" if u else "login", me=u)


@app.get("/forgot")
def forgot_page():
    return render_template("login.html", screen="forgot", me=None)


@app.get("/reset/<token>")
def reset_page(token):
    row, problem = users.find_reset(token)
    return render_template("login.html", screen="reset", me=None, problem=problem, token=token if row else "",
                           who=row["name"].split()[0] if row else "")


@app.post("/api/forgot")
def api_forgot():
    """Forgot your password: a reset link to the account's email."""
    if _guess_blocked(_reset_asks):
        return jsonify({"error": "Too many tries. Wait 10 minutes and try again."}), 429
    _guess_failed(_reset_asks)
    who = str(_body().get("who", "")).strip()
    if not who:
        return jsonify({"errors": {"who": "Enter your username or email."}}), 400
    row = users.by_email(who) if "@" in who else users.by_username(who)
    if row is not None and row["active"] and row["email"]:
        link = f"{_join_base()}/reset/{users.make_reset(row['id'])}"
        text = (f"Hi {row['name'].split()[0]},\n\nSomeone asked to reset the password for your Kinemera account "
                f"({row['username']}). To choose a new one, open this link within {users.RESET_MINUTES} minutes:\n\n"
                f"{link}\n\nIf it wasn't you, ignore this email. Your password stays the same.\n\nKinemera")
        try:
            how = mailer.send(row["email"], "Reset your Kinemera password", text)
        except OSError as e:
            log.error("reset email to %s failed: %s", row["email"], e)
            return jsonify({"error": "The email couldn't be sent right now. Try again in a minute."}), 503
        if how == "outbox":
            print(f"[{time.strftime('%H:%M:%S')}] Password reset for {row['username']} ({row['email']}): {link}")
        log.info("password reset link for %s (%s)", row["username"], how)
        users.audit(row["id"], row["name"], "Asked for a password reset", row["email"])
    return jsonify({"ok": True})


@app.post("/api/reset")
def api_reset():
    b = _body()
    row, problem = users.find_reset(b.get("token"))
    if problem:
        return jsonify({"error": problem}), 400
    new = str(b.get("new", ""))
    problem = users.check_password_rules(new)
    if problem:
        return jsonify({"errors": {"new": problem}}), 400
    uid = users.use_reset(b.get("token"), new)
    if uid is None:
        return jsonify({"error": "This link has already been used. Ask for a new one if you need to."}), 400
    sign_out_live(uid)
    users.audit(uid, row["name"], "Reset their password", "with an email link")
    return jsonify({"ok": True})


@app.get("/start")
def start_page():
    """New hub only: sign up for home use (or, for installers, set up a care centre)."""
    code = request.args.get("code", "")
    if users.count() > 0:
        h = homes.by_code(code)
        if not h or h["claimed"]:
            return redirect("/signup")
        return render_template("login.html", screen="start", centre=False, me=None, code=kit.show(kit.clean(code)))
    return render_template("login.html", screen="start", centre=request.args.get("for") == "centre", me=None,
                           code=kit.show(kit.clean(code)) if code else "")


@app.get("/signup")
def signup_page():
    """Sign up on a hub that's already set up."""
    if users.count() == 0:
        return redirect("/start")
    s = settings.value
    return render_template("login.html", screen="signup", me=current_user(), mode=s.get("care_mode", "centre"),
                           place=s.get("place_name") or "")


@app.get("/api/hub")
def api_hub():
    """Public: which hub this is and whether it's set up, so other hubs nearby can send people to it."""
    claimed = users.count() > 0
    return jsonify({"kit_id": HUB_ID, "claimed": claimed, "mode": _mode() if claimed else None})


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
        held = users.by_username(str(b.get("username", "")))
        wait = held["locked_until"] - time.time() if held and held["locked_until"] else 0
        return jsonify({"error": problem, "wait": round(wait) if wait > 0 else None}), 401
    auth.sign_in(row, remember=bool(b.get("remember")))
    users.audit(row["id"], row["name"], "Signed in", _device(request.headers.get("User-Agent", "")))
    _follow(row)
    return jsonify({"ok": True, "must_change": bool(row["must_change"])})


def _device(ua):
    """'Chrome on Windows' instead of the full browser string."""
    browser = next((n for k, n in (("Edg/", "Edge"), ("OPR/", "Opera"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"),
                                   ("Safari/", "Safari")) if k in ua), "a browser")
    system = next((n for k, n in (("Android", "Android"), ("iPhone", "iPhone"), ("iPad", "iPad"), ("Windows", "Windows"),
                                  ("Mac OS", "Mac"), ("Linux", "Linux")) if k in ua), "")
    return f"{browser} on {system}" if system else browser


def _setup_code_problem(code):
    """None when it's this hub's setup code, else a sentence saying what to do."""
    c = kit.clean(code)
    if kit.looks_like_invite(c) and len(c) == users.CODE_LEN:
        return "That's an invite code. Invites are for joining a Kinemera that's already set up: go back and choose Join with an invite."
    if len(c) != kit.CODE_DIGITS or not c.isdigit():
        return "The setup code is 8 numbers, like 1234-5678. It's on the label under the hub, and on the card in the box."
    if not kit.matches(c):
        return "That isn't this hub's setup code. Check the label under the hub, or the card in the box."
    return None


def _home_code_problem(code):
    """(home, None) for a home kit's setup code nobody has used yet, else (None, a sentence saying what to do)."""
    h = homes.by_code(code)
    if h is None:
        c = kit.clean(code)
        if kit.looks_like_invite(c) and len(c) == users.CODE_LEN:
            return None, "That's an invite code. Go back and choose I have an invite."
        if len(c) != kit.CODE_DIGITS or not c.isdigit():
            return None, "The setup code is 8 numbers, like 1234-5678. It's on the label under the hub, and on the card in the box."
        return None, "That setup code isn't one of ours. Check the label under your hub, or the card in the box."
    if h["claimed"]:
        main = _home_owner(h["id"])
        return None, (f"This kit is already set up{' by ' + main if main else ''}. Ask them to invite you from the Users page.")
    return h, None


def _home_owner(home):
    main = next((u for u in users.list_users(home) if u["is_primary"] and u["active"]), None)
    return main["name"].split()[0] if main else ""


@app.post("/api/setup/check")
def api_setup_check():
    """Step one of signing up on a new hub: is this the setup code on its label?"""
    if _guess_blocked():
        return jsonify({"error": "Too many wrong codes. Wait 10 minutes and try again."}), 429
    if users.count() > 0:
        if kit.matches(_body().get("setup_code", "")):
            return jsonify({"error": "This Kinemera is already set up. Sign in instead."}), 400
        h, problem = _home_code_problem(_body().get("setup_code", ""))
        if problem:
            _guess_failed()
            return jsonify({"error": problem}), 403
        return jsonify({"ok": True, "kit_id": h["kit_id"]})
    problem = _setup_code_problem(_body().get("setup_code", ""))
    if problem:
        _guess_failed()
        return jsonify({"error": problem}), 403
    return jsonify({"ok": True, "kit_id": HUB_ID})


@app.post("/api/setup")
def api_setup():
    """New hub only, with the setup code from its label."""
    if _guess_blocked():
        return jsonify({"error": "Too many wrong codes. Wait 10 minutes and try again."}), 429
    if users.count() > 0:
        return _setup_home_kit(_body())
    b = _body()
    problem = _setup_code_problem(b.get("setup_code", ""))
    if problem:
        _guess_failed()
        return jsonify({"error": problem, "code": True}), 403
    errors = _check_account(b, need_password=True)
    mode = b.get("care_mode")
    if mode not in ("centre", "home"):
        errors["care_mode"] = "Choose home or care centre."
    person = str(b.get("person_name", "")).strip()[:40]
    room = str(b.get("room_name", "")).strip()[:40]
    place = str(b.get("place_name", "")).strip()[:60] if mode == "centre" else ""
    if not person:
        errors["person_name"] = "Enter their name, or what you call them."
    if not room:
        errors["room_name"] = "Enter the room."
    if errors:
        return jsonify({"errors": errors}), 400
    settings.save({"care_mode": mode, "person_name": person, "room_name": room, "place_name": place})
    home = mode == "home"
    uid = users.create(b["username"], b["name"], "family" if home else "admin", b["password"],
                       phone=str(b.get("phone", ""))[:24] if home else "",
                       relationship=str(b.get("relationship", ""))[:30] if home else "", is_primary=home,
                       email=b["email"])
    users.touch_login(uid)
    row = users.get(uid)
    auth.sign_in(row)
    users.audit(uid, row["name"], "Signed up for home use" if home else "Set up the care centre",
                f"{person}, {room}, hub {HUB_ID}")
    kit.announce(config.DASHBOARD_PORT, True, mode)
    return jsonify({"ok": True})


def _setup_home_kit(b):
    """A family signs up with a home kit's setup code: they become that home's main account."""
    if kit.matches(b.get("setup_code", "")):
        return jsonify({"error": "This Kinemera is already set up. Sign in instead."}), 400
    h, problem = _home_code_problem(b.get("setup_code", ""))
    if problem:
        _guess_failed()
        return jsonify({"error": problem, "code": True}), 403
    errors = _check_account(b, need_password=True)
    person, room_ = str(b.get("person_name", "")).strip()[:40], str(b.get("room_name", "")).strip()[:40]
    if not person:
        errors["person_name"] = "Enter their name, or what you call them."
    if not room_:
        errors["room_name"] = "Enter the room."
    if errors:
        return jsonify({"errors": errors}), 400
    if not homes.claim(h["id"], {"person_name": person, "room_name": room_}):
        return jsonify({"error": "This kit was just set up by someone else. Ask them to invite you."}), 409
    settings.homes.pop(h["id"], None)
    uid = users.create(b["username"], b["name"], "family", b["password"], phone=str(b.get("phone", ""))[:24],
                       relationship=str(b.get("relationship", ""))[:30], is_primary=True, home=h["id"], email=b["email"])
    users.touch_login(uid)
    row = users.get(uid)
    auth.sign_in(row)
    users.audit(uid, row["name"], "Signed up for home use", f"{person}, {room_}, kit {h['kit_id']}")
    _follow(row)
    socketio.emit("homes", {"signed_up": h["kit_id"]}, to=room("managers", None))
    return jsonify({"ok": True})


_code_fails = {}
_reset_asks = {}
CODE_TRIES, CODE_WINDOW = 10, 600


def _guess_blocked(tries=_code_fails):
    ip = request.remote_addr or "?"
    now = time.time()
    recent = [t for t in tries.get(ip, []) if now - t < CODE_WINDOW]
    tries[ip] = recent
    return len(recent) >= CODE_TRIES


def _guess_failed(tries=_code_fails):
    tries.setdefault(request.remote_addr or "?", []).append(time.time())


def _owner():
    """Who this hub belongs to: the main account's first name at home, the centre's name otherwise."""
    if _mode() == "home":
        main = next((u for u in users.list_users() if u["is_primary"] and u["active"]), None)
        return main["name"].split()[0] if main else ""
    return settings.value.get("place_name") or ""


@app.post("/api/kit/find")
def api_kit_find():
    """Sign up > "I have my own Kinemera kit"."""
    if _guess_blocked():
        return jsonify({"error": "Too many wrong codes. Wait 10 minutes and try again."}), 429
    code = kit.clean(_body().get("setup_code", ""))
    h = homes.by_code(code)
    if h:
        return jsonify({"here": h["claimed"], "kit_id": h["kit_id"], "claimed": h["claimed"], "mode": "home",
                        "owner": _home_owner(h["id"]), "url": None if h["claimed"] else f"/start?code={code}"})
    if len(code) != kit.CODE_DIGITS or not code.isdigit():
        return jsonify({"error": "The setup code is 8 numbers, like 1234-5678. It's on the label under your hub, "
                                 "and on the card in the box."}), 400
    if kit.matches(code):
        return jsonify({"here": True, "kit_id": HUB_ID, "claimed": users.count() > 0, "mode": _mode(), "owner": _owner()})
    found = kit.find(code)
    if not found:
        _guess_failed()
        return jsonify({"error": "No Kinemera hub with that setup code is switched on near you. Check the code, and "
                                 "that your hub is plugged in and on the same Wi-Fi as this phone."}), 404
    if not found["answering"]:
        return jsonify({"error": f"That's the setup code for hub {found['kit_id']}, but it isn't answering. Check it's "
                                 "plugged in and switched on, then try again."}), 404
    host = urlsplit(request.host_url).hostname or "127.0.0.1"
    base = f"{request.scheme}://{f'[{host}]' if ':' in host else host}:{found['port']}"
    return jsonify({"here": False, "kit_id": found["kit_id"], "claimed": found["claimed"], "mode": found["mode"],
                    "url": base + ("/join" if found["claimed"] else f"/start?code={code}")})


def _not_an_invite(code, problem):
    """Someone typed the hub's setup code where an invite goes: say what it is, instead of 'no such invite'."""
    c = kit.clean(code)
    if c.isdigit() and len(c) == kit.CODE_DIGITS:
        return ("That's a setup code, from the label under a Kinemera hub. It's for signing up with your own kit: "
                "go back to Sign up and choose I have my own Kinemera kit.")
    return problem


ROLE_NAMES = {"admin": "admin", "caregiver": "caregiver", "family": "family member"}


def _invite_for_page(inv):
    """What the join page shows about an invite."""
    s = settings.of(inv.get("home_id"))
    mode = s.get("care_mode", "centre")
    r = residents.get(inv.get("resident_id"))
    return {"code": inv["code_shown"], "role": inv["role"], "role_name": ROLE_NAMES[inv["role"]],
            "name": inv["name"], "relationship": inv["relationship"], "from": inv["created_name"],
            "person": r["name"] if r else s.get("person_name") or "", "room": r["where"] if r else s.get("room_name", ""),
            "place": s.get("place_name", ""), "mode": mode, "expires_ts": inv["expires_ts"]}


@app.get("/join")
@app.get("/join/<code>")
def join_page(code=""):
    if users.count() == 0:
        return redirect("/start")
    if code and _guess_blocked():
        inv, problem = None, "Too many wrong codes. Wait 10 minutes and try again."
    else:
        inv, problem = (users.find_invite(code) if code else (None, None))
        if problem:
            _guess_failed()
            problem = _not_an_invite(code, problem)
    u = current_user()
    return render_template("login.html", screen="join", code=users.show_code(users.clean_code(code)) if code else "",
                           invite=_invite_for_page(inv) if inv else None, problem=problem, me=u)


@app.post("/api/join/check")
def api_join_check():
    if _guess_blocked():
        return jsonify({"error": "Too many wrong codes. Wait 10 minutes and try again."}), 429
    code = _body().get("code", "")
    inv, problem = users.find_invite(code)
    if problem:
        _guess_failed()
        return jsonify({"error": _not_an_invite(code, problem)}), 400
    return jsonify(_invite_for_page(inv))


@app.post("/api/join")
def api_join():
    if _guess_blocked():
        return jsonify({"error": "Too many wrong codes. Wait 10 minutes and try again."}), 429
    b = _body()
    inv, problem = users.find_invite(b.get("code", ""))
    if problem:
        _guess_failed()
        return jsonify({"error": problem}), 400
    errors = _check_account(b, need_password=True)
    if errors:
        return jsonify({"errors": errors}), 400
    uid, problem = users.join(b["code"], b["username"], b["name"], b["password"], str(b.get("phone", ""))[:24],
                              str(b.get("relationship", "")), b["email"])
    if problem:
        return jsonify({"error": problem}), 400
    row = users.get(uid)
    auth.sign_in(row)
    users.audit(uid, row["name"], "Joined with an invite", f"{ROLE_NAMES[row['role']]}, invited by {inv['created_name']}")
    refresh_care(force=True)
    socketio.emit("people", {"joined": row["name"]}, to=room("managers", row["home_id"]))
    if row["home_id"] is not None:
        socketio.emit("homes", {"joined": row["name"]}, to=room("managers", None))
    _follow(row)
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
        if not un:
            errors["username"] = "Choose a username."
        elif not 3 <= len(un) <= 24 or not set(un) <= USERNAME_OK:
            errors["username"] = "3 to 24 characters: letters, numbers, dots, dashes."
        elif users.by_username(un):
            errors["username"] = "That username is taken."
    if need_password:
        problem = users.check_password_rules(str(b.get("password", "")))
        if problem:
            errors["password"] = problem
    if "phone" in b and len(str(b.get("phone", ""))) > 24:
        errors["phone"] = "That doesn't look like a phone number."
    if "email" in b or need_password:
        b["email"] = str(b.get("email", "")).strip()
        problem = users.email_problem(b["email"], b.get("_id"), required=need_password)
        if problem:
            errors["email"] = problem
    return errors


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
    check = {"name": b["name"], "phone": b.get("phone", ""), "email": b.get("email", u["email"]), "_id": u["id"]}
    errors = _check_account(check)
    if errors:
        return jsonify({"errors": errors}), 400
    users.update(u["id"], name=str(b["name"]).strip(), phone=str(b.get("phone", u["phone"])).strip(),
                 relationship=str(b.get("relationship", u["relationship"])).strip()[:30], email=check["email"])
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
    sign_out_live(u["id"])
    users.audit(u["id"], u["name"], "Changed their password")
    return jsonify({"ok": True})


@app.post("/api/me/duty")
@allow("duty")
def api_me_duty():
    u = current_user()
    on = bool(_body().get("on_duty"))
    users.update(u["id"], on_duty=on)
    users.audit(u["id"], u["name"], "On duty" if on else "Off duty")
    refresh_care(force=True)
    broadcast_status()
    return jsonify(users.public(users.get(u["id"])))


def _roles_here(u=None):
    """Roles that exist in this account's place: at home everyone is family."""
    return ("family",) if _mode(u) == "home" else users.ROLES


def _hub_admin(u):
    """The care centre's admin: also looks after the homes with their own kit."""
    return bool(u) and u["role"] == "admin" and place(u) is None and settings.value.get("care_mode") != "home"


def _manages(u, row):
    """May this account change that one?"""
    return row is not None and (row["home_id"] == place(u) or (_hub_admin(u) and row["home_id"] is not None))


@app.get("/api/users")
@allow("manage_users")
def api_users():
    return jsonify(users.list_users(place(current_user())))


@app.post("/api/users")
@allow("manage_users")
def api_users_add():
    b = _body()
    me = current_user()
    errors = _check_account(b)
    if b.get("role") not in _roles_here(me):
        errors["role"] = "Choose a role."
    if errors:
        return jsonify({"errors": errors}), 400
    pw = users.temp_password()
    uid = users.create(b["username"], b["name"], b["role"], pw, str(b.get("phone", "")),
                       str(b.get("relationship", ""))[:30], must_change=True, home=place(me), email=b.get("email", ""))
    me_id, me_name = _who()
    users.audit(me_id, me_name, "Added an account", f"{b['name']} ({ROLE_NAMES[b['role']]})")
    refresh_care(force=True)
    return jsonify({"user": users.public(users.get(uid)), "temp_password": pw})


@app.patch("/api/users/<int:uid>")
@allow("manage_users")
def api_users_edit(uid):
    row = users.get(uid)
    me = current_user()
    if not _manages(me, row):
        return jsonify({"error": "No such account."}), 404
    b = {k: v for k, v in _body().items() if k in ("name", "role", "phone", "relationship", "active", "email")}
    check = {"name": b.get("name", row["name"]), "phone": b.get("phone", row["phone"]), "_id": uid}
    if "email" in b:
        check["email"] = b["email"]
    errors = _check_account(check)
    if "email" in b:
        b["email"] = check["email"]
    if "role" in b and b["role"] not in (("family",) if row["home_id"] is not None else _roles_here(me)):
        errors["role"] = "Choose a role."
    manager = row["active"] and (row["role"] == "admin" or row["is_primary"])
    losing_manager = manager and (("role" in b and b["role"] != row["role"]) or ("active" in b and not b["active"]))
    if uid == me["id"] and "active" in b and not b["active"]:
        errors["active"] = "You can't turn off your own account."
    elif losing_manager and users.active_managers(row["home_id"]) <= 1 and row["home_id"] == place(me):
        errors["role"] = "Someone has to be able to manage accounts. Give that job to another account first."
    if errors:
        return jsonify({"errors": errors}), 400
    if b.get("role") and b["role"] != "caregiver":
        b["on_duty"] = False
    users.update(uid, **b)
    if ("active" in b and not b["active"]) or b.get("role", row["role"]) != row["role"]:
        sign_out_live(uid)
    what = ", ".join(_said(k, v) for k, v in b.items())
    users.audit(me["id"], me["name"], "Changed an account", f"{row['name']}: {what}")
    refresh_care(force=True)
    return jsonify(users.public(users.get(uid)))


@app.post("/api/users/<int:uid>/reset")
@allow("manage_users")
def api_users_reset(uid):
    row = users.get(uid)
    if not _manages(current_user(), row):
        return jsonify({"error": "No such account."}), 404
    pw = users.temp_password()
    users.set_password(uid, pw, must_change=True)
    sign_out_live(uid)
    me_id, me_name = _who()
    users.audit(me_id, me_name, "Reset a password", row["name"])
    return jsonify({"temp_password": pw})


def _join_base():
    """The address a phone on the same Wi-Fi can open (not 127.0.0.1, which means "this device")."""
    host = request.host.split(":")[0]
    if host in ("127.0.0.1", "localhost", "::1", "[::1]"):
        return f"http://{_lan_ip()}:{config.DASHBOARD_PORT}"
    return request.host_url.rstrip("/")


def _with_link(inv):
    inv = dict(inv)
    inv["link"] = f"{_join_base()}/join/{inv['code']}"
    r = residents.get(inv.get("resident_id"))
    inv["resident_name"] = r["name"] if r else ""
    return inv


def _needs_resident(u, role):
    return role == "family" and place(u) is None and _mode(u) == "centre"


@app.get("/api/invites")
@allow("invite")
def api_invites():
    u = current_user()
    mine = None if can(u, "manage_users") else u["id"]
    return jsonify([_with_link(i) for i in users.pending_invites(created_by=mine, home=place(u))])


@app.get("/api/invites/residents")
@allow("invite")
def api_invite_residents():
    u = current_user()
    if not _needs_resident(u, "family"):
        return jsonify([])
    mine = {r["id"] for r in residents.of_caregiver(u["id"])} if u["role"] == "caregiver" else set()
    rows = sorted(residents.all_residents(), key=lambda r: (r["id"] not in mine, r["name"].lower()))
    return jsonify([{"id": r["id"], "name": r["name"], "where": r["where"], "mine": r["id"] in mine} for r in rows])


AUTO_TICK = ("sensor", "zones", "emergency", "family", "caregivers", "test")
NOT_CONNECTED = ("Your Kinemera hub isn't connected to the sensors yet.",
                 "Plug the hub in at home and switch it on, with the motion sensor charged. This page updates by itself.")


def guide_check(u, step):
    """Whether a setup step is done, from the sensors and saved settings: {ok, say, fix, sim}."""
    home, now = place(u), time.time()
    s = settings.of(home)
    if step == "box":
        return {"ok": True, "say": "Got everything? Then let's start."}
    if step == "hub":
        return {"ok": True, "say": "Your hub is on."}
    if step == "card":
        return {"ok": True, "say": "Your hub knows it's yours."}
    if step in ("sensor", "aim", "motion") and not here(u):
        return {"ok": False, "say": NOT_CONNECTED[0], "fix": NOT_CONNECTED[1]}
    if step == "sensor":
        t = health["thermal"]
        if _fresh(t["last"], now):
            return {"ok": True, "say": "The thermal sensor is sending its thermal picture."}
        return {"ok": False, "say": "No thermal sensor is connected yet.",
                "fix": "Check its cable into the hub, and that the hub is switched on. Falls to the floor can't be seen until it's connected."}
    if step == "aim":
        t = health["thermal"]
        f = t["features"] or {}
        if not _fresh(t["last"], now):
            return {"ok": False, "say": "No thermal sensor is connected yet.", "fix": "Go back a step and connect the thermal sensor first."}
        if not f.get("present"):
            return {"ok": False, "say": "I can't see anyone yet. Walk to the middle of the room.",
                    "fix": "Make sure nothing blocks the sensor's view, and that it points into the room, not at a wall."}
        r0, _, h, _ = f.get("bbox") or (0, 0, 0, 0)
        top, bottom = r0 <= 0, r0 + h >= config.THERMAL_ROWS
        if top and bottom:
            return {"ok": False, "say": "You're too close for me to see all of you. Step back, or put the sensor higher.",
                    "fix": "The sensor should be high in a corner, so the whole room fits in its view."}
        if bottom:
            return {"ok": False, "say": "Your feet are cut off. Tilt the sensor down a little.",
                    "fix": "Tilt it down until your feet are inside the thermal view, with a little room to spare."}
        if top:
            return {"ok": False, "say": "Your head is cut off. Tilt the sensor up a little.",
                    "fix": "Tilt it up until your head is inside the thermal view, with a little room to spare."}
        if f.get("posture") != "upright":
            return {"ok": False, "say": "Stand up straight for a moment, in the middle of the room.",
                    "fix": "Stand still, facing the sensor, for a couple of seconds."}
        return {"ok": True, "say": "I can see all of you, from head to feet."}
    if step == "motion":
        a = health["acc"]
        if not _fresh(a["last"], now):
            return {"ok": False, "say": "The motion sensor isn't sending anything yet.",
                    "fix": "Check it's switched on, charged, and on the same Wi-Fi as the hub."}
        if config.USE_MOCK_IMU and not config.DEV:
            return {"ok": False, "say": "No motion sensor is connected yet.",
                    "fix": "Switch the motion sensor on and charge it. Until it's connected, a real fall can't be felt."}
        sim = config.USE_MOCK_IMU
        if not (a["moved"] and now - a["moved"] < 15):
            return {"ok": False, "say": "Test data is coming in, not a motion sensor." if sim else "Connected. Give it a gentle shake.",
                    "fix": "Hold it in your hand and shake it gently for a second or two.", "sim": sim}
        return {"ok": True, "say": "The test data moved." if sim else "I felt that.", "sim": sim}
    if step == "zones":
        n = len(s.get("rest_zones") or [])
        return {"ok": n > 0, "say": f"{n} marked." if n else "Nothing marked yet."}
    if step == "emergency":
        addr, born = bool(str(s.get("address") or "").strip()), bool(s.get("person_birth")) or _mode(u) != "home"
        return {"ok": addr and born, "say": "The address is saved." if addr and born
                else "Add the address, so help knows where to come." if not addr
                else "Add their date of birth, so the alert can judge how serious a fall is."}
    if step in ("family", "caregivers"):
        role = "family" if step == "family" else "caregiver"
        people = [x for x in users.list_users(home) if x["active"] and x["role"] == role and x["id"] != u["id"]]
        waiting = [i for i in users.pending_invites(home=home) if i["role"] == role]
        who_ = "family" if step == "family" else "caregivers"
        said = ([f"{len(people)} {'user has' if len(people) == 1 else 'users have'} joined"] if people else []) + \
               ([f"{len(waiting)} invite{'s are' if len(waiting) != 1 else ' is'} waiting to be used"] if waiting else [])
        return {"ok": bool(said), "say": (", and ".join(said) + ".").capitalize() if said else f"No {who_} invited yet."}
    if step == "escalation":
        return {"ok": True, "say": f"Every caregiver is alerted after {round(s.get('escalate_after_sec', 120) / 60, 1):g} min."}
    if step == "test":
        tests = db.list_events("tests", limit=20, home=home)
        if any(e.get("responder") for e in tests):
            return {"ok": True, "say": "Someone answered the test alert."}
        return {"ok": False, "say": "Waiting for someone to answer it." if tests else "No test alert sent yet."}
    return {"ok": False, "say": ""}


def _alert_open(u):
    """An alert is open for this account's place: Ember stays out of the way."""
    if u["role"] == "family" and fall_news(place(u)):
        return True
    return here(u) and detector.snapshot().get("state") in ("verifying", "confirmed", "responding")


@app.get("/api/guide/setup")
@allow("configure")
def api_guide_setup():
    """Where the setup is; steps done elsewhere since are ticked off."""
    u = current_user()
    home, mode = place(u), _mode(u)
    p = guide.progress(home, mode)
    for step in AUTO_TICK:
        if step in p["steps"] and step not in p["done"] and guide_check(u, step)["ok"]:
            p = guide.mark(home, mode, step, move=False)
    return jsonify(p)


@app.post("/api/guide/setup")
@allow("configure")
def api_guide_setup_save():
    """{"go": step} | {"done": step} | {"skip": step} | {"finish": true} | {"reopen": true}"""
    u, b = current_user(), _body()
    home, mode = place(u), _mode(u)
    if b.get("finish"):
        guide.welcomed(u["id"])
        return jsonify(guide.finish(home, mode))
    if b.get("reopen"):
        guide.finish(home, mode, done=False)
        return jsonify(guide.go(home, mode, b.get("go") or guide.progress(home, mode)["at"]))
    step = b.get("go") or b.get("done") or b.get("skip")
    if step not in guide.steps(mode):
        return jsonify({"error": "There's no such step."}), 400
    if b.get("done"):
        check = guide_check(u, step)
        if not check["ok"]:
            return jsonify({"error": check["say"], "check": check}), 409
        return jsonify(guide.mark(home, mode, step))
    if b.get("skip"):
        if step in guide.ALWAYS_DONE:
            return jsonify({"error": "This step is already done."}), 400
        return jsonify(guide.mark(home, mode, step, skipped=True))
    return jsonify(guide.go(home, mode, step))


@app.get("/api/guide/check/<step>")
@allow("configure")
def api_guide_check(step):
    u = current_user()
    if step not in guide.steps(_mode(u)):
        return jsonify({"error": "There's no such step."}), 404
    return jsonify(guide_check(u, step))


@app.get("/api/guide/tip")
@allow()
def api_guide_tip():
    """Ember's tip for this page and the first-sign-in welcome."""
    u = current_user()
    on = guide.tips_on(u)
    if _alert_open(u):
        return jsonify({"tip": None, "welcome": None, "tips_on": on, "paused": True})
    mode = _mode(u)
    first_admin = min((x["id"] for x in users.list_users(place(u)) if x["role"] == "admin"), default=None)
    set_up = u["role"] == "admin" and u["id"] == first_admin
    return jsonify({"tip": guide.tip_for(u, mode, request.args.get("page", "")),
                    "welcome": None if set_up else guide.welcome_for(u, mode), "tips_on": on, "paused": False})


@app.post("/api/guide/tip")
@allow()
def api_guide_tip_save():
    """{"seen": key} closes a tip for good; {"tips": true/false} turns them on or off; {"welcomed": true}."""
    u, b = current_user(), _body()
    if "tips" in b:
        guide.set_tips(u["id"], bool(b["tips"]))
    if isinstance(b.get("seen"), str):
        guide.seen(u["id"], b["seen"][:40])
    if b.get("welcomed"):
        guide.welcomed(u["id"])
    return jsonify({"tips_on": guide.tips_on(u)})


@app.get("/api/guide/tour")
@allow()
def api_guide_tour():
    u = current_user()
    t = guide.tour(u, _mode(u))
    return jsonify({**(t or {"steps": None}), "paused": _alert_open(u), "fresh": not guide.is_welcomed(u["id"])})


@app.post("/api/guide/tour")
@allow()
def api_guide_tour_save():
    """{"step": n, "state": "running" | "skipped" | "done"}"""
    u, b = current_user(), _body()
    t = guide.tour(u, _mode(u))
    state = b.get("state")
    if not t or state not in ("running", "skipped", "done") or not isinstance(b.get("step", 0), int):
        return jsonify({"error": "There's no such step."}), 400
    step = min(max(0, b.get("step", 0)), len(t["steps"]) - 1)
    guide.save_tour(u["id"], step, state)
    if state == "done":
        guide.welcomed(u["id"])
    return jsonify(guide.tour(u, _mode(u)))


@app.post("/api/invites")
@allow("invite")
def api_invites_add():
    u = current_user()
    b = _body()
    role = b.get("role", "family")
    if role not in u["invite_roles"]:
        return jsonify({"errors": {"role": "Your account can't invite that role."}}), 403
    name, rel = str(b.get("name", "")).strip(), str(b.get("relationship", "")).strip()
    errors = {}
    if not name:
        errors["name"] = "Enter who it's for, so you know which invite is whose."
    elif len(name) > 40:
        errors["name"] = "Keep it under 40 characters."
    if len(rel) > 30:
        errors["relationship"] = "Keep it under 30 characters."
    resident = None
    if _needs_resident(u, role) and residents.all_residents():
        try:
            resident = residents.get(int(b.get("resident_id")))
        except (TypeError, ValueError):
            resident = None
        if not resident:
            errors["resident_id"] = "Choose the resident they're family of."
    if errors:
        return jsonify({"errors": errors}), 400
    inv = users.create_invite(role, u, name, rel, resident["id"] if resident else None)
    users.audit(u["id"], u["name"], "Created an invite", f"{ROLE_NAMES[role]}{' for ' + name if name else ''}"
                f"{', family of ' + resident['name'] if resident else ''}, code {inv['code_shown']}")
    return jsonify(_with_link(inv))


@app.delete("/api/invites/<int:iid>")
@allow("invite")
def api_invites_revoke(iid):
    u = current_user()
    inv = users.get_invite(iid)
    if not inv or inv["home_id"] != place(u) or (not can(u, "manage_users") and inv["created_by"] != u["id"]):
        return jsonify({"error": "No such invite."}), 404
    users.revoke_invite(iid)
    users.audit(u["id"], u["name"], "Cancelled an invite", f"code {inv['code_shown']}")
    return jsonify({"ok": True})


@app.get("/api/audit")
@allow("audit")
def api_audit():
    return jsonify(users.audit_log(home=place(current_user())))


def _home_card(h):
    """A home as the admin's Users page shows it: its kit, who it's for, its accounts."""
    s = settings.of(h["id"]) if h["claimed"] else {}
    people = users.list_users(h["id"])
    return {"id": h["id"], "kit_id": h["kit_id"], "claimed": h["claimed"], "created_ts": h["created_ts"],
            "claimed_ts": h["claimed_ts"], "person_name": s.get("person_name", ""), "room_name": s.get("room_name", ""),
            "people": people, "invites": len(users.pending_invites(home=h["id"])),
            "sensors_here": settings.at() == h["id"],
            "setup_code": None if h["claimed"] else kit.show(h["setup_code"]),
            "link": None if h["claimed"] else f"{_join_base()}/start?code={h['setup_code']}"}


@app.get("/api/homes")
@allow("manage_users")
def api_homes():
    if not _hub_admin(current_user()):
        return jsonify({"error": "Your account can't do that."}), 403
    return jsonify([_home_card(h) for h in reversed(homes.all_homes())])


@app.post("/api/homes")
@allow("manage_users")
def api_homes_add():
    """A new home kit: the family gets its setup code (and a link that fills it in) to sign up with."""
    u = current_user()
    if not _hub_admin(u):
        return jsonify({"error": "Your account can't do that."}), 403
    h = homes.create(u["name"], kit_ids_taken=(HUB_ID,))
    users.audit(u["id"], u["name"], "Added a home kit", h["kit_id"])
    return jsonify(_home_card(h))


@app.delete("/api/homes/<int:hid>")
@allow("manage_users")
def api_homes_remove(hid):
    u = current_user()
    h = homes.get(hid)
    if not _hub_admin(u) or not h:
        return jsonify({"error": "No such kit."}), 404
    if h["claimed"]:
        return jsonify({"error": "A family has signed up with this kit. Turn their accounts off instead."}), 400
    if settings.at() == hid:
        settings.save({"sensors_at": None})
        _sensors_moved()
    homes.remove(hid)
    users.audit(u["id"], u["name"], "Removed a home kit", h["kit_id"])
    return jsonify({"ok": True})


def _follow(u):
    """This laptop stands in for every customer's own hub, so its sensors follow whoever signs in."""
    home = u["home_id"]
    if home == settings.at() or (home is not None and not (homes.get(home) or {}).get("claimed")):
        return
    if detector.snapshot()["state"] in ("verifying", "confirmed", "responding") or recorder.active:
        return
    settings.save({"sensors_at": home})
    _sensors_moved()
    log.info("sensors now watch %s", f"home {home}" if home is not None else "the care centre")


def _sensors_moved():
    """The sensors watch another place now: new events, notices and minutes are that place's."""
    for nid in list(wellbeing.open.values()):
        _end_notice(nid, "the sensors were moved")
    wellbeing.__init__(lambda: settings.get(), _raise_notice, _end_notice)
    db.here["home"] = settings.at()
    location.update(has=False, fix=None, at=None)
    notices_cache["t"] = 0
    broadcast_status(others=True)


@app.post("/api/sensors")
@allow("devices")
def api_sensors():
    """Which place the sensors on this hub watch: the care centre's room, or a home that signed up with its kit."""
    u = current_user()
    if not _hub_admin(u):
        return jsonify({"error": "Your account can't do that."}), 403
    target = _body().get("home")
    h = homes.get(target) if target is not None else None
    if target is not None and (not h or not h["claimed"]):
        return jsonify({"error": "Choose a home that has signed up."}), 400
    if detector.snapshot()["state"] in ("verifying", "confirmed", "responding"):
        return jsonify({"error": "Deal with the alert first."}), 409
    if recorder.active:
        return jsonify({"error": "Stop the recording first."}), 409
    if settings.at() != (h["id"] if h else None):
        settings.save({"sensors_at": h["id"] if h else None})
        _sensors_moved()
        where = f"{settings.of(h['id']).get('person_name') or 'a home'} ({h['kit_id']})" if h else settings.value.get("room_name", "")
        users.audit(u["id"], u["name"], "Moved the sensors", where)
    return jsonify({"sensors_at": settings.at()})


@app.get("/api/care")
@allow("care_read")
def api_care():
    u = current_user()
    rids = family_residents(u)
    notes, cg, fam = users.list_notes(limit=300), users.contacts("caregiver"), users.contacts("family")
    if rids:
        mine = [residents.get(r) for r in rids]
        family_ids = {i for r in mine if r for i in r["family"]} | {u["id"]}
        carer_ids = {i for r in mine if r for i in r["caregivers"]}
        notes = [n for n in notes if n.get("resident_id") in rids or n["user_id"] == u["id"]]
        fam = [p for p in fam if p["id"] in family_ids]
        cg = [p for p in cg if p["id"] in carer_ids] or cg
    return jsonify({"notes": notes, "summary": users.care_summary(None, rids or None), "notices": db.list_notices(100),
                    "contacts": {"caregiver": cg, "family": fam}})


@app.post("/api/care")
@allow()
def api_care_add():
    u = current_user()
    b = _body()
    kind, text = b.get("kind"), str(b.get("text", "")).strip()
    allowed = (("note", "checkin") if can(u, "care_write") else ()) + (("request",) if can(u, "request_checkin") else ())
    if kind not in allowed:
        return jsonify({"error": "Your account can't post that."}), 403
    if kind == "note" and not text:
        return jsonify({"errors": {"text": "Write the note first."}}), 400
    if kind == "checkin" and not text:
        text = "Checked in. All good."
    rids = family_residents(u)
    nid = users.add_note(u, kind, text, resident_id=rids[0] if rids else None)
    users.audit(u["id"], u["name"], {"note": "Wrote a care note", "checkin": "Checked in",
                                     "request": "Asked for a check-in"}[kind], text[:80])
    refresh_care(force=True)
    socketio.emit("care", {"id": nid, "kind": kind, "author": u["name"], "text": text}, to=room("place", None))
    if kind == "request":
        home = place(u)
        people = alerts.who(alerts.CHECKIN_ASKED, home, _place_mode(home))
        theirs = {i for r in rids for i in (residents.get(r) or {}).get("caregivers", [])}
        people = [p for p in people if p["id"] in theirs] or people
        tell(alerts.CHECKIN_ASKED, people, home, path="#/care", by=u["name"])
    return jsonify(users.get_note(nid))


@app.get("/api/care/inbox")
@allow("care_read")
def api_care_inbox():
    return jsonify(users.inbox(current_user()["id"]))


@app.post("/api/care/seen")
@allow("care_read")
def api_care_seen():
    u = current_user()
    users.mark_care_seen(u["id"])
    return jsonify(users.inbox(u["id"]))


@app.post("/api/care/<int:nid>/done")
@allow("care_write")
def api_care_done(nid):
    u = current_user()
    note = users.get_note(nid)
    if not note or note["kind"] != "request":
        return jsonify({"error": "No such request."}), 404
    if note["done_ts"]:
        return jsonify({"error": f"{note['done_by']} already answered this."}), 400
    text = str(_body().get("text", "")).strip()
    if not text:
        return jsonify({"errors": {"text": "Write your reply first."}}), 400
    users.finish_request(nid, u, text)
    users.audit(u["id"], u["name"], "Answered a check-in request", f"From {note['author']}: {text[:60]}")
    refresh_care(force=True)
    socketio.emit("care", {"id": nid, "kind": "request_done", "author": u["name"], "text": text, "for": note["user_id"]},
                  to=room("place", None))
    home = place(u)
    tell(alerts.CHECKIN_ANSWERED, alerts.who(alerts.CHECKIN_ANSWERED, home, _place_mode(home), asker=note["user_id"]), home,
         path="#/care", by=u["name"])
    return jsonify(users.get_note(nid))


@app.post("/api/events/<int:event_id>/note")
@allow("incident_notes")
def api_event_note(event_id):
    u = current_user()
    if not _event_here(event_id, u):
        return jsonify({"error": "No such event."}), 404
    text = str(_body().get("text", "")).strip()
    if not text:
        return jsonify({"errors": {"text": "Write what happened first."}}), 400
    nid = users.add_note(u, "event", text, event_id=event_id)
    users.audit(u["id"], u["name"], "Added a note to an event", f"Event {event_id}: {text[:60]}")
    return jsonify(users.get_note(nid))


@app.post("/api/notices/<int:nid>/done")
@allow("respond", "family_alerts", "care_write", "configure")
def api_notice_done(nid):
    """Someone has checked on them: the notice ends, and the activity log says who."""
    u = current_user()
    n = db.get_notice(nid)
    if not n or n["home_id"] != place(u):
        return jsonify({"error": "No such notice."}), 404
    if n["ended_ts"]:
        return jsonify({"error": f"Already ended ({n['ended_by']})."}), 400
    db.end_notice(nid, u["name"])
    if here(u):
        wellbeing.dismiss(n["kind"])
    notices_cache["t"] = 0
    users.audit(u["id"], u["name"], "Marked as checked", notice_words(n["kind"], n["since"], n["home_id"])[0])
    socketio.emit("notice", {"id": nid, "ended": True, "by": u["name"]}, to=room("place", n["home_id"]))
    return jsonify(db.get_notice(nid))


@app.get("/api/summary")
@allow("incidents")
def api_summary():
    return jsonify(db.week_summary(home=place(current_user())))


@app.get("/api/status")
@allow()
def api_status():
    u = current_user()
    p = status_payload(place(u))
    return jsonify(p if _full_status(u) else family_view(p, family_residents(u)))


def _event_here(event_id, u):
    """An event this account's place had (a home's replays are never shown to another place)."""
    e = db.get_event(event_id)
    return e is not None and e["home_id"] == place(u)


def _with_clip(rows):
    notes = users.notes_for_events([r["id"] for r in rows])
    sent = alerts.for_events([r["id"] for r in rows])
    people = {}
    for r in rows:
        r["has_clip"] = clipmod.exists(r["id"])
        r["notes"] = notes.get(r["id"], [])
        r["alerts"] = sent.get(r["id"], [])
        rid = r.get("resident_id")
        if rid is not None and rid not in people:
            people[rid] = residents.get(rid)
        who = people.get(rid)
        r["resident"] = {"name": who["name"], "where": who["where"]} if who else None
        if r["status"] in (db.CONFIRMED, db.ACKNOWLEDGED, db.CANCELLED, db.INTERRUPTED):
            r["severity"] = residents.event_severity(r, who, settings.of(r.get("home_id")))
    return rows


@app.get("/api/events")
@allow()
def api_events():
    u = current_user()
    rows = _with_clip(db.list_events(request.args.get("kind", "all"), home=place(u)))
    rids = family_residents(u)
    if rids:
        rows = [r for r in rows if r.get("resident_id") in rids]
    if not (can(u, "respond") or can(u, "manage_users")):
        for r in rows:
            r.pop("severity", None)
    return jsonify(rows)


def _saved_note(event_id):
    return clipmod.CLIP_DIR / f"event_{int(event_id)}.saved.json"


@app.get("/api/clips/<int:event_id>")
@allow()
def api_clip(event_id):
    if not clipmod.exists(event_id) or not _event_here(event_id, current_user()):
        return jsonify({"error": "No replay was saved for this event."}), 404
    out = clipmod.for_browser(event_id)
    note = _saved_note(event_id)
    out["saved"] = json.loads(note.read_text()) if note.exists() else None
    return jsonify(out)


@app.get("/api/clips/<int:event_id>/thumb")
@allow()
def api_clip_thumb(event_id):
    if not clipmod.exists(event_id) or not _event_here(event_id, current_user()):
        return jsonify({"error": "no clip"}), 404
    t = clipmod.thumbnail(event_id)
    return jsonify({"frame": t[0], "rows": t[1], "cols": t[2]} if t else {"frame": None})


@app.post("/api/clips/<int:event_id>/save")
@allow("research")
def api_clip_save(event_id):
    """Turn a real event into a labelled training trial (same format as the Record page)."""
    label = _body().get("label")
    if label not in config.ACTIVITY_LABELS:
        return jsonify({"error": "Choose what actually happened."}), 400
    if not clipmod.exists(event_id) or not _event_here(event_id, current_user()):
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
@allow("export", "export_care")
def api_events_csv():
    u = current_user()
    name = time.strftime("kinemera-events-%Y%m%d.csv")
    body = db.events_csv(place(u)) if can(u, "export") else care_csv(u)
    return Response(body, mimetype="text/csv", headers={"Content-Disposition": f"attachment; filename={name}"})


OUTCOME_WORDS = {db.REAL_FALL: "Real fall", db.FALSE_ALARM: "False alarm"}


def care_csv(u):
    """What a caregiver needs: their residents' alerts, what happened, how fast someone came, and the care notes."""
    import csv
    import io
    mine = {r["id"] for r in residents.of_caregiver(u["id"])}
    rows = [r for r in db.list_events("all", limit=100000, home=None)
            if r["detector"] != "test" and (not mine or r.get("resident_id") in mine)]
    notes = users.notes_for_events([r["id"] for r in rows])
    people = {}
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Date", "Time", "Resident", "Room", "What happened", "Severity", "Response (seconds)", "Responded by", "Care team notes"])
    for r in rows:
        rid = r.get("resident_id")
        if rid not in people:
            people[rid] = residents.get(rid)
        who = people[rid]
        what = OUTCOME_WORDS.get(r.get("outcome")) or {db.RECOVERED: "Got up by themselves", db.CANCELLED: "False alarm",
                                                       db.INTERRUPTED: "Monitoring stopped"}.get(r["status"], "Not recorded")
        sev = residents.event_severity(r, who, settings.value)["level"] if r["status"] != db.RECOVERED else ""
        t = time.localtime(r["ts"])
        w.writerow([time.strftime("%Y-%m-%d", t), time.strftime("%H:%M", t), who["name"] if who else settings.value.get("person_name", ""),
                    r["room"], what, sev, round(r["resolved_ts"] - r["ts"]) if r["resolved_ts"] and r["status"] != db.RECOVERED else "",
                    r.get("responder") or "", " | ".join(f"{n['author']}: {n['text']}" for n in notes.get(r["id"], []))])
    return buf.getvalue()


@app.get("/api/activity")
@allow()
def api_activity():
    detector.flush_activity()
    return jsonify(db.activity_today(place(current_user())))


@app.get("/api/settings")
@allow()
def api_get_settings():
    return jsonify(_settings_for(current_user()))


def _settings_for(u):
    """This account's place's settings: all of them for whoever sets it up; where the sensors are, only for the Kinemera admin."""
    s = settings.of(place(u)) if can(u, "configure") else public_settings(place(u))
    return s if _hub_admin(u) else {k: v for k, v in s.items() if k != "sensors_at"}


@app.get("/api/emergency")
@allow("respond", "configure", "care_read")
def api_emergency():
    """The emergency number, address and health information, for whoever responds."""
    s = settings.of(place(current_user()))
    out = {k: s.get(k, "") for k in ("person_name", "room_name", "place_name", "emergency_number",
                                     "address", "medical_info", "doctor", "person_age", "person_birth")}
    if out["person_birth"]:
        out["person_age"] = residents.age_from(out["person_birth"])
    return jsonify(out)


def _phone_base():
    """The hub's address a phone can open, for the link in each alert."""
    if request.host.split(":")[0] not in ("127.0.0.1", "localhost", "[::1]"):
        return request.host_url.rstrip("/")
    return "" if config.DASHBOARD_HOST in ("127.0.0.1", "localhost") else f"http://{_lan_ip()}:{config.DASHBOARD_PORT}"


def _phone_view(p):
    if not p:
        return {"on": False, "server": config.NTFY_SERVER}
    return {"on": True, "topic": p["topic"], "server": config.NTFY_SERVER, "sent_ts": p["sent_ts"], "ok_ts": p["ok_ts"],
            "error": bool(p["error"]), "opens": bool(p["base_url"])}


@app.get("/api/phone-alerts")
@allow()
def api_phone_alerts():
    return jsonify(_phone_view(alerts.phone(current_user()["id"])))


@app.post("/api/phone-alerts")
@allow()
def api_phone_alerts_set():
    u = current_user()
    on = bool(_body().get("on"))
    if on:
        p = alerts.turn_on(u["id"], _phone_base())
    else:
        alerts.turn_off(u["id"])
        p = None
    users.audit(u["id"], u["name"], "Turned on phone alerts" if on else "Turned off phone alerts")
    return jsonify(_phone_view(p))


@app.post("/api/phone-alerts/test")
@allow()
def api_phone_alerts_test():
    u = current_user()
    ok, _detail = alerts.test(u["id"], settings.of(place(u)))
    return jsonify({**_phone_view(alerts.phone(u["id"])), "sent": ok})


@app.get("/api/location")
@allow("location")
def api_location():
    """Where the motion sensor last was, for whoever may see it."""
    if not here(current_user()):
        return jsonify({"state": "elsewhere"})
    fix, at = location["fix"], location["at"]
    if not fix:
        return jsonify({"state": "waiting" if location["has"] else "off"})
    age = max(0.0, time.time() - at)
    return jsonify({"state": "on" if age < LOCATION_FRESH_SEC else "stale", "age": round(age, 1), **fix})


@app.get("/phyphox/kinemera.phyphox")
def phyphox_experiment():
    from flask import send_from_directory
    return send_from_directory(config.ROOT / "capture", "kinemera.phyphox", mimetype="application/octet-stream",
                               as_attachment=True, max_age=0)


def _centre_only(u):
    return place(u) is None and _mode(u) == "centre"


def watched_resident(home=None):
    """The resident in the room the sensors watch (care centre only)."""
    return residents.get(settings.of(None).get("resident_id")) if home is None and settings.value.get("care_mode") != "home" else None


def _watch(r):
    settings.save({"resident_id": r["id"] if r else None, **({"person_name": r["name"], "room_name": r["where"][:60]} if r else {})})
    db.here["resident"] = r["id"] if r else None


@app.get("/api/residents")
@allow("manage_users", "respond", "care_write")
def api_residents():
    u = current_user()
    if not _centre_only(u):
        return jsonify({"residents": [], "watching": None})
    rows = residents.all_residents()
    out = {"residents": rows, "watching": settings.of(None).get("resident_id"), "conditions": residents.CONDITIONS}
    if can(u, "manage_users"):
        out["caregivers"] = [{"id": c["id"], "name": c["name"]} for c in users.contacts("caregiver")]
        out["family_accounts"] = [{"id": c["id"], "name": c["name"], "relationship": c["relationship"]} for c in users.contacts("family")]
    return jsonify(out)


def _resident_body(rid=None):
    u, b = current_user(), _body()
    if not _centre_only(u):
        return jsonify({"error": "Residents are for a care centre."}), 400
    r, errors = residents.save(b, rid)
    if errors:
        return jsonify({"errors": errors}), 400
    if isinstance(b.get("caregivers"), list):
        ids = {c["id"] for c in users.contacts("caregiver")}
        residents.assign(r["id"], [i for i in b["caregivers"] if i in ids])
    if isinstance(b.get("family"), list):
        ids = {c["id"] for c in users.contacts("family")}
        residents.assign_family(r["id"], [i for i in b["family"] if i in ids])
    r = residents.get(r["id"])
    if rid is not None and settings.of(None).get("resident_id") == rid:
        _watch(r)
    users.audit(u["id"], u["name"], "Added a resident" if rid is None else "Changed a resident", f"{r['name']}, {r['where']}")
    return jsonify(r)


@app.post("/api/residents")
@allow("manage_users")
def api_residents_add():
    return _resident_body()


@app.patch("/api/residents/<int:rid>")
@allow("manage_users")
def api_residents_edit(rid):
    if not residents.get(rid):
        return jsonify({"error": "No such resident."}), 404
    return _resident_body(rid)


@app.delete("/api/residents/<int:rid>")
@allow("manage_users")
def api_residents_remove(rid):
    u, r = current_user(), residents.get(rid)
    if not r or not _centre_only(u):
        return jsonify({"error": "No such resident."}), 404
    if settings.of(None).get("resident_id") == rid:
        _watch(None)
    residents.remove(rid)
    users.audit(u["id"], u["name"], "Removed a resident", r["name"])
    return jsonify({"ok": True})


@app.post("/api/residents/<int:rid>/watch")
@allow("manage_users")
def api_residents_watch(rid):
    """The sensors are now in this resident's room."""
    u, r = current_user(), residents.get(rid)
    if not r or not _centre_only(u):
        return jsonify({"error": "No such resident."}), 404
    if detector.snapshot()["state"] in ("verifying", "confirmed", "responding"):
        return jsonify({"error": "Wait until the alert is over."}), 409
    _watch(r)
    users.audit(u["id"], u["name"], "Moved the sensors", f"{r['name']}, {r['where']}")
    broadcast_status()
    return jsonify({"watching": rid})


@app.get("/api/resident/now")
@allow("respond", "manage_users")
def api_resident_now():
    """The resident being watched, with what matters in a fall: for whoever responds, and the admin."""
    u = current_user()
    r = watched_resident(place(u))
    if not r:
        return jsonify({"resident": None})
    same_floor = [x for x in residents.all_residents() if x["block"] == r["block"] and x["floor"] == r["floor"]]
    plan = [{"room": x["room"], "here": x["id"] == r["id"]} for x in same_floor]
    return jsonify({"resident": {k: r[k] for k in ("id", "name", "age", "where", "health", "conditions", "notes", "block", "floor", "room", "bed")},
                    "conditions": residents.CONDITIONS, "plan": plan})


@app.get("/api/report")
@allow("care_write", "manage_users")
def api_report():
    u = current_user()
    days = 30 if request.args.get("days") == "30" else 7
    if not _centre_only(u):
        return jsonify({"days": days, "residents": []})
    return jsonify({"days": days, "residents": residents.report(u["id"], days, everyone=can(u, "manage_users"))})


def live_severity(snap):
    if snap["state"] not in ("verifying", "confirmed", "responding"):
        return None
    home = settings.at()
    r = watched_resident(home)
    v = voice.public() or {}
    answer = (v.get("answer") or {}).get("result") if v.get("event_id") == snap.get("event_id") or snap.get("event_id") is None else None
    n = snap.get("now") or {}
    still = (snap.get("after_fall") or "").startswith("Not moving") or (n.get("down") and not n.get("moving"))
    h = residents.history(time.time(), r["id"] if r else None, home)
    return residents.severity(residents.profile(r, settings.of(home)), answer, still, snap.get("peak"), h[7], h[30], h[90])


def room_spot(home):
    """Where in the room the thermal sensor sees them, and that point as fractions of the view."""
    t = health["thermal"]
    f = t["features"] if home == settings.at() and _fresh(t["last"], time.time()) else None
    words = residents.spot_words(f, settings.of(home).get("rest_zones"))
    if not words:
        return None
    cy, cx = f.get("centroid") or (12, 16)
    return {"words": words, "x": round(cx / 32, 3), "y": round(cy / 24, 3)}


ROOM_SETTINGS = ("room_name", "person_name", "verification_sec", "sensitivity",
                 "rest_zones", "still_alert_hours", "bed_alert_min", "voice_checkin", "voice")
SETTING_CAPS = {
    "configure": ROOM_SETTINGS + ("place_name", "escalate_after_sec", "emergency_number", "address", "medical_info", "doctor", "person_age", "person_birth"),
    "room_settings": ROOM_SETTINGS,
    "research": ("detector_mode", "ai_threshold"),
}


def settable(u):
    """The settings keys this account may change."""
    keys = {k for cap, ks in SETTING_CAPS.items() if can(u, cap) for k in ks}
    if place(u) is not None:
        keys &= set(homes.OWN)
    return keys
TEXT_LIMITS = {"address": 200, "medical_info": 600, "doctor": 120}
MAX_ZONES = 6


def _clean_zones(zones):
    """Beds and sofas from the Devices page -> a clean list, or None if something about them is wrong."""
    if not isinstance(zones, list) or len(zones) > MAX_ZONES:
        return None
    out = []
    for z in zones:
        try:
            name = str(z.get("name", "")).strip()[:24]
            r0, r1 = sorted((int(z["r0"]), int(z["r1"])))
            c0, c1 = sorted((int(z["c0"]), int(z["c1"])))
        except (AttributeError, KeyError, TypeError, ValueError):
            return None
        if not name or r0 < 0 or c0 < 0 or r1 >= config.THERMAL_ROWS or c1 >= config.THERMAL_COLS \
                or (r1 - r0 + 1) * (c1 - c0 + 1) < 6:
            return None
        out.append({"name": name, "r0": r0, "c0": c0, "r1": r1, "c1": c1})
    return out


CHANGE_WORDS = {
    "room_name": "Room name", "person_name": "Name of the person", "place_name": "Care centre name",
    "verification_sec": "Countdown before the alarm", "sensitivity": "Impact sensitivity", "rest_zones": "Beds and sofas",
    "still_alert_hours": "No movement during the day", "bed_alert_min": "Out of bed at night", "voice_checkin": "Voice check-in", "voice": "Voice",
    "escalate_after_sec": "Alert every caregiver after", "emergency_number": "Emergency number", "address": "Where to send help",
    "medical_info": "Health information", "doctor": "Doctor or clinic", "person_age": "Their age", "person_birth": "Date of birth", "detector_mode": "Who decides when to check",
    "ai_threshold": "Start a fall check at", "name": "Name", "role": "Role", "phone": "Phone", "relationship": "Relationship",
    "email": "Email", "active": "Can sign in", "on_duty": "On duty",
}


def _seconds(sec):
    sec = int(sec)
    return f"{sec} s" if sec < 60 else f"{sec // 60} min" + (f" {sec % 60} s" if sec % 60 else "")


def _said(key, value):
    """A settings or account change in words for the activity log: "Countdown before the alarm: 10 s"."""
    word = CHANGE_WORDS.get(key, key)
    if key in db.PRIVATE_SETTINGS:
        return f"{word}: updated"
    if isinstance(value, bool):
        shown = "on" if value else "off"
    elif key == "rest_zones":
        shown = ", ".join(z["name"] for z in value) or "none"
    elif key in ("verification_sec", "escalate_after_sec"):
        shown = _seconds(value)
    elif key == "still_alert_hours":
        shown = f"{value} hours" if value else "off"
    elif key == "bed_alert_min":
        shown = f"{value} min" if value else "off"
    elif key == "ai_threshold":
        shown = f"{round(value * 100)}%"
    elif key == "role":
        shown = ROLE_NAMES.get(value, value)
    elif key == "detector_mode":
        shown = {"ai": "AI model", "rules": "old rules"}.get(value, value)
    elif key == "voice":
        shown = voicemod.VOICES.get(value, (value,))[0]
    else:
        shown = value if value != "" else "none"
    return f"{word}: {shown}"


voice_samples = {"speaker": None, "wav": {}}


@app.get("/api/voice/sample/<key>")
@allow("configure", "room_settings")
def api_voice_sample(key):
    """How a voice sounds, played in the browser on the Settings page (the room speaker stays quiet)."""
    if key not in voicemod.voices():
        return jsonify({"error": "That voice isn't installed on this hub."}), 404
    if key not in voice_samples["wav"]:
        try:
            sp = voice.speaker or voice_samples["speaker"] or voicemod.Speaker(lambda: key)
            voice_samples["speaker"] = voice_samples["speaker"] or (sp if voice.speaker is None else None)
            voice_samples["wav"][key] = voicemod.wav_bytes(*sp.audio(voicemod.SAMPLE, key))
        except Exception as e:
            log.warning("voice sample %s: %s", key, e)
            return jsonify({"error": "That voice couldn't play right now."}), 503
    return Response(voice_samples["wav"][key], mimetype="audio/wav", headers={"Cache-Control": "private, max-age=3600"})


@app.post("/api/settings")
@allow("configure", "room_settings", "research")
def api_save_settings():
    u = current_user()
    home = place(u)
    mine = settable(u)
    data = {k: v for k, v in _body().items() if k in mine}
    errors = {}
    if "room_name" in data:
        data["room_name"] = str(data["room_name"]).strip()[:40]
        if not data["room_name"]:
            errors["room_name"] = "Enter a room name."
    if "person_name" in data:
        data["person_name"] = str(data["person_name"]).strip()[:40]
    if "place_name" in data:
        data["place_name"] = str(data["place_name"]).strip()[:60]
    for key, limit in TEXT_LIMITS.items():
        if key in data:
            data[key] = str(data[key] or "").strip()
            if len(data[key]) > limit:
                errors[key] = f"Keep it under {limit} characters."
    if "person_age" in data:
        raw = str(data["person_age"] or "").strip()
        if not raw:
            data["person_age"] = None
        elif raw.isdigit() and 0 < int(raw) < 125:
            data["person_age"] = int(raw)
        else:
            errors["person_age"] = "Enter an age in years."
    if "person_birth" in data:
        data["person_birth"], age, problem = residents.parse_birth(data["person_birth"])
        if problem:
            errors["person_birth"] = problem
        else:
            data["person_age"] = age
    if "emergency_number" in data:
        data["emergency_number"] = str(data["emergency_number"] or "").strip()
        if not re.fullmatch(r"\+?[\d\s()-]{0,20}", data["emergency_number"]):
            errors["emergency_number"] = "Numbers only, like 999 or 112."
    if "rest_zones" in data:
        data["rest_zones"] = _clean_zones(data["rest_zones"])
        if data["rest_zones"] is None:
            errors["rest_zones"] = f"Mark up to {MAX_ZONES} beds or sofas, each with a name."
    for key, lo, hi, msg in (("verification_sec", 3, 60, "Choose between 3 and 60 seconds."),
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
    for key, allowed in (("still_alert_hours", (0, 2, 3, 4)), ("bed_alert_min", (0, 10, 20, 30))):
        if key in data:
            try:
                data[key] = int(data[key])
                if data[key] not in allowed:
                    raise ValueError
            except (TypeError, ValueError):
                errors[key] = "Choose one of the options."
    if "sensitivity" in data and data["sensitivity"] not in config.IMPACT_THRESHOLDS:
        errors["sensitivity"] = "Unknown sensitivity."
    if "voice_checkin" in data and not isinstance(data["voice_checkin"], bool):
        errors["voice_checkin"] = "Choose on or off."
    if "voice" in data and data["voice"] not in voicemod.voices():
        errors["voice"] = "Choose one of the voices."
    if errors:
        return jsonify({"errors": errors}), 400
    before = settings.of(home)
    changed = {k: v for k, v in data.items() if before.get(k) != v}
    settings.save(data, home)
    if changed:
        users.audit(u["id"], u["name"], "Changed settings", ", ".join(_said(k, v) for k, v in changed.items()))
    return jsonify(_settings_for(u))


@app.get("/api/record")
@allow("research")
def api_record():
    labels = [{"id": k, "name": v[0], "kind": v[1], "how": v[2]} for k, v in RECORD_INFO.items()
              if k in config.ACTIVITY_LABELS]
    known = {l["id"] for l in labels}
    labels += [{"id": k, "name": k.replace("_", " ").capitalize(), "kind": "daily", "how": ""}
               for k in config.ACTIVITY_LABELS if k not in known]
    return jsonify({"labels": labels, "target": config.RECORD_TARGET,
                    "summary": rec.summary(), "status": recorder.status()})


@app.post("/api/record/start")
@allow("research")
def api_record_start():
    label = _body().get("label")
    info = health["thermal"]["info"] or {}
    try:
        return jsonify(recorder.start(label, info.get("source", wanted_source())))
    except (ValueError, RuntimeError) as e:
        return jsonify({"error": str(e)}), 400


@app.post("/api/record/stop")
@allow("research")
def api_record_stop():
    try:
        result = recorder.stop()
    except RuntimeError as e:
        return jsonify({"error": str(e)}), 400
    log.info("recorded %s", result.get("file"))
    return jsonify(result)


@app.post("/api/record/cancel")
@allow("research")
def api_record_cancel():
    recorder.cancel()
    return jsonify({"ok": True})


@app.post("/api/record/edit")
@allow("research")
def api_record_edit():
    b = _body()
    try:
        times = [None if b.get(k) is None else float(b[k]) for k in ("action_start", "action_end")]
        return jsonify(rec.edit(b.get("file", ""), b.get("label"), *times))
    except FileNotFoundError:
        return jsonify({"error": "no such trial"}), 404
    except (TypeError, ValueError) as e:
        return jsonify({"error": str(e)}), 400


@app.post("/api/record/discard")
@allow("research")
def api_record_discard():
    name = _body().get("file", "")
    try:
        rec.discard(name)
    except FileNotFoundError:
        return jsonify({"error": "no such trial"}), 404
    return jsonify({"ok": True})


@app.get("/api/models")
@allow("research")
def api_models():
    comp = config.MODEL_DIR / "comparison"
    files = sorted(p.name for p in comp.glob("*.png")) if comp.exists() else []
    return jsonify({"models": model_runtime.available(), "active": live.pred.name if live.pred else model_runtime.active_name(),
                    "loaded": live.ready, "error": live.error, "images": files,
                    "table": (comp / "comparison.md").read_text() if (comp / "comparison.md").exists() else ""})


@app.get("/api/models/image/<name>")
@allow("research")
def api_model_image(name):
    from flask import send_from_directory
    comp = config.MODEL_DIR / "comparison"
    if "/" in name or "\\" in name or not name.endswith(".png") or not (comp / name).exists():
        return jsonify({"error": "no such image"}), 404
    return send_from_directory(comp, name, max_age=0)


@app.post("/api/models/active")
@allow("research")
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
@allow("heat_sensor")
def api_thermal_source():
    u, src = current_user(), _body().get("source")
    if src not in THERMAL_CHOICES:
        return jsonify({"error": "Choose one of the thermal sensors."}), 400
    if not here(u):
        return jsonify({"error": "Your Kinemera hub isn't connected yet."}), 409
    if recorder.active:
        return jsonify({"error": "Stop the recording first."}), 400
    if detector.snapshot()["state"] in ("verifying", "confirmed", "responding"):
        return jsonify({"error": "Deal with the alert first, then change the thermal sensor."}), 409
    settings.save({"thermal_source": src})
    switch_event.set()
    me_id, me_name = _who()
    users.audit(me_id, me_name, "Changed the thermal sensor", THERMAL_CHOICES[src])
    return jsonify({"source": src})


live_socks = {}


def sign_out_live(user_id):
    """Removes an account's open screens from every live room and tells them to sign in again."""
    for sid in list(live_socks.pop(user_id, ())):
        for r in socketio.server.manager.get_rooms(sid, "/"):
            if r != sid:
                socketio.server.leave_room(sid, r, namespace="/")
        socketio.emit("signed_out", to=sid)


@socketio.on("disconnect")
def on_disconnect(*_):
    for sids in list(live_socks.values()):
        sids.discard(request.sid)


@socketio.on("connect")
def on_connect():
    u = current_user()
    if u is None or u["must_change"]:
        return False
    live_socks.setdefault(u["id"], set()).add(request.sid)
    home = place(u)
    if can(u, "monitor") or can(u, "devices") or can(u, "heat_view"):
        join_room(room("live", home))
    rids = family_residents(u)
    join_room(room("full", home) if _full_status(u) else _family_room(rids) if rids else room("summary", home))
    join_room(room("place", home))
    if can(u, "manage_users"):
        join_room(room("managers", home))
    join_room(f"user-{u['id']}")


def _full_status(u):
    """Sensor details are for people who watch the live view or look after the devices."""
    return can(u, "monitor") or can(u, "devices")


def _socket_user():
    """Re-check the account on every action, so a turned-off account can't keep acting."""
    from flask import g
    g.pop("user", None)
    u = current_user()
    if u is None:
        disconnect()
    return u


def on_call(u):
    """Off-duty caregivers in a care centre can answer only once every caregiver is alerted."""
    return not (u["role"] == "caregiver" and _mode(u) == "centre" and not u["on_duty"]
                and not detector.snapshot().get("escalated"))


@socketio.on("cancel_alert")
def on_cancel():
    u = _socket_user()
    if u is None or not here(u):
        return
    ends_test = can(u, "test_alert") and not can(u, "respond") and detector.snapshot().get("is_test")
    if not ((can(u, "false_alarm") and on_call(u)) or ends_test):
        return
    event_id = detector.cancel(by=u["name"])
    if event_id:
        users.audit(u["id"], u["name"], "Marked as a false alarm", f"Event {event_id}")
    broadcast_status()


@socketio.on("record_page")
def on_record_page():
    u = _socket_user()
    if can(u, "research") and here(u):
        record_page["t"] = time.time()


@socketio.on("acknowledge_alert")
def on_ack():
    u = _socket_user()
    if u is None or not here(u):
        return
    if not (can(u, "respond") and on_call(u)):
        return
    event_id = detector.acknowledge(by=u["name"], by_id=u["id"])
    if event_id:
        users.audit(u["id"], u["name"], "I'm on it", f"Event {event_id}")
    broadcast_status()


@socketio.on("record_outcome")
def on_outcome(data=None):
    """The responder, with the resident, records whether it was a real fall."""
    u = _socket_user()
    data = data if isinstance(data, dict) else {}
    outcome = data.get("outcome")
    if u is None or outcome not in (db.REAL_FALL, db.FALSE_ALARM):
        return
    snap = detector.snapshot()
    event_id = data.get("event_id") or snap.get("event_id")
    e = db.get_event(event_id) if isinstance(event_id, int) else None
    if not e or e["home_id"] != place(u) or e["status"] != db.ACKNOWLEDGED or e["outcome"]:
        return
    open_now = snap["state"] == "responding" and snap.get("event_id") == event_id
    mine = snap.get("responder_id") == u["id"] if open_now else e["responder"] == u["name"]
    if not (mine or (on_call(u) and (can(u, "respond") or (outcome == db.FALSE_ALARM and can(u, "false_alarm"))))):
        return
    if not db.set_outcome(event_id, outcome, u["name"]):
        return
    detector.finish(event_id)
    words = "a real fall" if outcome == db.REAL_FALL else "a false alarm"
    users.audit(u["id"], u["name"], "Recorded what happened", f"Event {event_id}: {words}")
    if outcome == db.REAL_FALL and fall_news(place(u)):
        users.audit(None, "System", "Family alerted", f"Event {event_id}: a real fall, recorded by {u['name']}")
        home = place(u)
        people = alerts.who(alerts.REAL_FALL, home, _place_mode(home))
        linked = set(residents.family_of(e["resident_id"])) if e["resident_id"] else set()
        everyone_linked = {i for r in residents.all_residents() for i in r["family"]}
        people = [p for p in people if p["id"] in linked] if linked else [p for p in people if p["id"] not in everyone_linked]
        tell(alerts.REAL_FALL, people, home, event_id=event_id, by=u["name"], test=e["detector"] == "test")
    socketio.emit("outcome", {"event_id": event_id, "outcome": outcome, "by": u["name"], "by_id": u["id"],
                              "test": e["detector"] == "test"}, to=room("place", place(u)))
    broadcast_status()


@socketio.on("simulate_fall")
def on_simulate():
    u = _socket_user()
    if not can(u, "test_alert") or not here(u):
        return
    users.audit(u["id"], u["name"], "Sent a test alert")
    detector.simulate()
    broadcast_status()


@socketio.on("voice_message")
def on_voice_message(data=None):
    """A quick message for the room speaker to say."""
    u = _socket_user()
    key = data.get("say") if isinstance(data, dict) else None
    if u is None or not here(u) or key not in voicemod.MESSAGES:
        return
    snap = detector.snapshot()
    allowed = ((snap["state"] == "confirmed" and can(u, "respond") and on_call(u))
               or (snap["state"] == "responding" and snap.get("responder_id") == u["id"]))
    if allowed and voice.message(snap["event_id"], key, u["name"]):
        users.audit(u["id"], u["name"], "Spoke through the room speaker", voicemod.MESSAGES[key][0])


@socketio.on("voice_simulate")
def on_voice_simulate(data=None):
    """--dev only: an answer to the voice check-in as if it had been heard."""
    u = _socket_user()
    result = data.get("result") if isinstance(data, dict) else None
    if not config.DEV or u is None or not here(u):
        return
    check = voice.public()
    if check:
        voice.inject(check["event_id"], result)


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
    db.here["home"] = settings.at()
    db.here["resident"] = settings.value.get("resident_id") if settings.value.get("care_mode") != "home" else None
    refresh_care(force=True)
    if os.environ.get("THERMAL_SOURCE") in THERMAL_CHOICES:
        settings.save({"thermal_source": os.environ["THERMAL_SOURCE"]})
    log.info("dashboard started, thermal=%s phone=%s", wanted_source(),
             "mock" if config.USE_MOCK_IMU else config.PHONE_URL)
    voice.begin()
    alerts.start()
    for fn in (thermal_loop, imu_loop, status_loop, model_loop):
        threading.Thread(target=keep_alive(fn), name=fn.__name__, daemon=True).start()
    host = "127.0.0.1" if config.DASHBOARD_HOST in ("127.0.0.1", "localhost") else _lan_ip()
    kit.announce(config.DASHBOARD_PORT, users.count() > 0, _mode() if users.count() else None)
    url = f"http://{host}:{config.DASHBOARD_PORT}"
    print(f"\n  Kinemera{' (' + config.SITE + ')' if config.SITE else ''}: {url}   hub {HUB_ID}")
    if users.count() == 0:
        code = kit.label()["setup_code"]
        url = f"http://127.0.0.1:{config.DASHBOARD_PORT}/start?code={code}"
        print(f"  New hub. Setup code: {kit.show(code)} (as on the label under the hub).")
        print(f"  Set it up here, with the code already filled in: {url}")
        print("  A care centre's admin can also be made here: python -m edge.users create-admin <username>")
    if "--open" in sys.argv:
        threading.Timer(1.5, webbrowser.open, (url,)).start()
    print("  Developer tools are on (training data, AI model page, thermal source switch)." if config.DEV
          else "  Developer tools are off. Start with --dev for training data and the AI model page.")
    if host != "127.0.0.1":
        print("  Phones on the same Wi-Fi can open that link and sign in.")
    print(f"  thermal source: {THERMAL_CHOICES[wanted_source()]}   phone: "
          f"{'test data' if config.USE_MOCK_IMU else config.PHONE_URL}\n")
    socketio.run(app, host=config.DASHBOARD_HOST, port=config.DASHBOARD_PORT,
                 allow_unsafe_werkzeug=True)


if __name__ == "__main__":
    main()
