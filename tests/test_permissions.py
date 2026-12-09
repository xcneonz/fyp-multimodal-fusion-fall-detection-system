import os, sys
os.environ["THERMAL_SOURCE"] = "webcam"; os.environ["MOCK_IMU"] = "1"
if not os.environ.get("KINEMERA_SITE"):
    sys.exit("Run this through tests/run_tests.py, so it uses a throwaway installation.")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dashboard import app as A
from edge import db, kit, users
db.init_db(); users.init(); A.settings.value = db.get_settings(); A.refresh_care(True)
app = A.app; app.testing = True
H = {"X-Requested-With": "kinemera"}
CODE = kit.label()["setup_code"]
FAILS = []
def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: FAILS.append(msg)
def client(): return app.test_client()
def sock(c): return A.socketio.test_client(app, flask_test_client=c)
def login(c, u, pw): return c.post("/api/login", json={"username": u, "password": pw}, headers=H)
def code(c, method, url, body=None):
    return getattr(c, method)(url, json=body or {}, headers=H).status_code
MODE = sys.argv[1] if len(sys.argv) > 1 else "centre"

anon = client()
r = anon.get("/"); ok(r.status_code == 200 and b'href="/start">Sign up' in r.data, "front page is public, offers home sign-up on a new install")
r = anon.get("/signup"); ok(r.status_code == 302 and r.location.endswith("/start"), "sign up on a new install goes to setup")
r = anon.get("/app"); ok(r.status_code == 302 and r.location.endswith("/login"), "/app needs sign-in")
r = anon.get("/login"); ok(r.status_code == 302 and r.location.endswith("/start"), "sign-in sends a new install to setup")
r = anon.get("/api/status"); ok(r.status_code == 401, "API needs sign-in")
wrong = "1" + CODE[1:] if CODE[0] != "1" else "2" + CODE[1:]
r = anon.post("/api/setup/check", json={"setup_code": wrong}, headers=H); ok(r.status_code == 403, "a wrong setup code is refused")
r = anon.post("/api/setup/check", json={"setup_code": "HXZG-JN6K"}, headers=H); ok(r.status_code == 403 and "invite" in r.get_json()["error"], "an invite code typed as the setup code says what it is")
r = anon.post("/api/setup/check", json={"setup_code": kit.show(CODE)}, headers=H); ok(r.status_code == 200 and r.get_json()["kit_id"] == A.HUB_ID, "the setup code on the label is accepted (with or without the dash)")
r = anon.get(f"/start?code={CODE}"); ok(r.status_code == 200 and kit.show(CODE).encode() in r.data and b"data-auto" in r.data, "the QR code on the card fills the setup code in")
r = anon.get("/api/hub"); ok(r.get_json() == {"kit_id": A.HUB_ID, "claimed": False, "mode": None}, "a new hub says it's new")
ACCOUNT = {"name": "X", "email": "nocode@example.com", "username": "nocode", "password": "kinemera-2026", "person_name": "a", "room_name": "b"}
r = anon.post("/api/setup", json={"care_mode": "home", **ACCOUNT}, headers=H); ok(r.status_code == 403 and users.count() == 0, "signing up without the setup code is refused, nothing is made")
r = anon.post("/api/setup", json={"care_mode": "home", "setup_code": wrong, **ACCOUNT}, headers=H); ok(r.status_code == 403 and users.count() == 0, "signing up with someone else's code is refused")

if MODE == "centre":
    a = client()
    r = a.post("/api/setup", json={"care_mode": "centre", "setup_code": CODE, "name": "Nurse Lim", "email": "admin@example.com", "username": "admin", "password": "admin-pass-1", "person_name": "Mdm Tan", "room_name": "Room 12"}); ok(r.status_code == 400, "setup without CSRF header refused")
    r = a.post("/api/setup", json={"care_mode": "centre", "setup_code": CODE, "name": "Nurse Lim", "email": "admin@example.com", "username": "admin", "password": "admin-pass-1", "person_name": "Mdm Tan", "room_name": "Room 12", "place_name": "Sunrise"}, headers=H)
    ok(r.status_code == 200, "centre setup creates the admin")
    me = a.get("/api/me").get_json(); ok(me["role"] == "admin" and not me["is_primary"], "first account is an admin")
    ok("respond" not in me["caps"] and "false_alarm" not in me["caps"], "admin can't respond to falls")
    ok("research" not in me["caps"], "developer tools are off unless Kinemera is started with --dev")
    dev = users.caps(me, "centre", dev=True)
    ok({"research", "false_alarm"} <= dev and "respond" not in dev, "with --dev, admin can record and end a false alarm (still can't respond to falls)")
    A.record_page["t"] = A.time.time(); A.detector.paused = A.recorder.active or A.time.time() - A.record_page["t"] < A.RECORD_PAGE_SEC
    ok(A.detector.paused and not A.detector.start_from_model(0.99), "fall alerts are paused while the Record page is open")
    A.record_page["t"] = 0.0; A.detector.paused = False
    r = client().post("/api/setup", json={"care_mode": "home", "setup_code": CODE, "name": "X", "email": "x2@example.com", "username": "x2", "password": "kinemera-2026", "person_name": "a", "room_name": "b"}, headers=H); ok(r.status_code == 400, "second setup refused, even with the label's code")
    r = anon.get("/"); ok(b"Sign in" in r.data and b'href="/signup"' in r.data, "front page offers sign in, and sign up still has a way in")
    r = anon.get("/signup"); ok(r.status_code == 200 and b"I have an invite" in r.data and b"I have my own Kinemera kit" in r.data and b"python" not in r.data, "sign up on a Kinemera that is set up: invite, or your own kit's hub")
    r = anon.post("/api/kit/find", json={"setup_code": CODE}, headers=H); j = r.get_json()
    ok(r.status_code == 200 and j["here"] and j["claimed"] and j["owner"] == "Sunrise", "own kit: this hub's code says it's already set up, and for whom")
    r = anon.post("/api/kit/find", json={"setup_code": wrong}, headers=H); ok(r.status_code == 404, "own kit: a code no hub nearby has is not found")
    r = anon.post("/api/join/check", json={"code": kit.show(CODE)}, headers=H); ok(r.status_code == 400 and "setup code" in r.get_json()["error"], "a setup code typed as an invite says what it is")
    ok(anon.get("/api/hub").get_json()["claimed"], "the hub now says it's set up")
    r = anon.get("/start"); ok(r.status_code == 302 and r.location.endswith("/signup"), "setup can't be reached again once set up")
    r = a.get("/"); ok(b"Continue as Nurse" in r.data, "signed-in visitor sees Continue on the front page")
    r = a.get("/login"); ok(r.status_code == 302 and r.location.endswith("/app"), "signed in: /login goes to /app")
    r = a.post("/api/users", json={"name": "Aina", "username": "aina", "role": "caregiver", "phone": "012"}, headers=H); cg = r.get_json(); ok(r.status_code == 200, "admin adds caregiver")
    inv = a.post("/api/invites", json={"role": "family", "name": "Sarah"}, headers=H).get_json(); ok("code" in inv, "admin invites family")
    f = client(); r = f.post("/api/join", json={"code": inv["code"], "name": "Sarah", "email": "sarah@example.com", "username": "sarah", "password": "sarah-pass-1"}, headers=H); ok(r.status_code == 200, "family joins with the invite")
    r = f.get("/api/me"); fam = r.get_json(); ok(set(fam["caps"]) == users.CAPS["family_centre"], "centre family gets family_centre caps")
    g = client(); login(g, "aina", cg["temp_password"]); g.post("/api/me/password", json={"new": "aina-pass-1"}, headers=H)
    ok(code(a, "get", "/api/users") == 200 and code(a, "get", "/api/audit") == 200, "admin: accounts + activity log")
    ok(code(a, "get", "/api/events.csv") == 200, "admin: export")
    ok(code(a, "post", "/api/thermal-source", {"source": "synthetic"}) == 400 and code(a, "post", "/api/thermal-source", {"source": "mlx90640"}) == 400
       and code(a, "get", "/api/record") == 403, "admin: only the two heat sensors, no recording")
    ok(code(a, "post", "/api/thermal-source", {"source": "webcam80"}) == 200 and A.wanted_source() == "webcam80"
       and code(a, "post", "/api/thermal-source", {"source": "webcam"}) == 200 and A.wanted_source() == "webcam", "admin: switches between the 32x24 and 80x62 heat sensors")
    ok(code(a, "post", "/api/thermal-source", {}) == 400, "admin: no heat sensor chosen is refused")
    ok(code(a, "get", "/api/care") == 403, "admin: no care log (not one of the admin's jobs)")
    ok(code(a, "post", "/api/care", {"kind": "checkin"}) == 403, "admin: can't post check-ins")
    ok(code(a, "post", "/api/me/duty", {"on_duty": True}) == 403, "admin: no duty switch")
    st = a.post("/api/settings", json={"room_name": "Room 14", "care_mode": "home", "sound": False}, headers=H).get_json()
    ok(st["room_name"] == "Room 14" and st["care_mode"] == "centre", "admin changes the room, but care mode is fixed")
    ok(users.audit_log(1)[0]["detail"] == "Room name: Room 14", "the activity log says what changed in the page's own words")
    a.post("/api/settings", json={"verification_sec": 10, "still_alert_hours": 0, "escalate_after_sec": 90, "address": "x"}, headers=H)
    d_ = users.audit_log(1)[0]["detail"]
    ok(all(w_ in d_ for w_ in ("Countdown before the alarm: 10 s", "No movement during the day: off", "Alert every caregiver after: 1 min 30 s",
                                "Where to send help: updated")) and "_" not in d_, "...for every setting, never its internal name or the private details")
    a.post("/api/settings", json={"escalate_after_sec": 120, "address": ""}, headers=H)
    ok(code(a, "post", "/api/settings", {"still_alert_hours": 6}) == 400 and code(a, "post", "/api/settings", {"bed_alert_min": 60}) == 400
       and code(a, "post", "/api/settings", {"still_alert_hours": 4, "bed_alert_min": 30}) == 200, "wellbeing checks accept exactly the choices Settings offers")
    ok(code(a, "post", "/api/settings", {"verification_sec": 3}) == 200 and code(a, "post", "/api/settings", {"verification_sec": 2}) == 400, "alarm countdown: 3 s accepted, shorter refused")
    ok(A.settings.get()["verification_sec"] == 3, "the 3 s countdown is saved")
    ok(code(a, "post", "/api/settings", {"rest_zones": [{"name": "Bed", "r0": 12, "c0": 2, "r1": 23, "c1": 15}]}) == 200
       and A.settings.get()["rest_zones"][0]["name"] == "Bed", "admin marks the bed on the heat view")
    ok(code(a, "post", "/api/settings", {"rest_zones": [{"name": "Bed", "r0": 12, "c0": 2, "r1": 40, "c1": 15}]}) == 400, "a bed outside the heat view is refused")
    ok(code(a, "post", "/api/settings", {"emergency_number": "999", "address": "Sunrise Care Home, Jalan 5, Room 12", "medical_info": "Diabetic. Warfarin.", "doctor": "Dr Lim 03-1234 5678"}) == 200, "admin fills in the emergency details")
    ok(code(a, "post", "/api/settings", {"emergency_number": "call 999"}) == 400, "the emergency number must be a number")
    ok(code(g, "post", "/api/me/duty", {"on_duty": True}) == 200, "caregiver: on duty")
    ok(code(g, "post", "/api/care", {"kind": "checkin", "text": "Lunch"}) == 200, "caregiver: check-in")
    ok(code(g, "post", "/api/care", {"kind": "request"}) == 403, "caregiver: can't ask for a check-in")
    ok(code(g, "get", "/api/users") == 403 and code(g, "get", "/api/audit") == 403, "caregiver: no accounts or activity log")
    ok(code(g, "post", "/api/settings", {"sensitivity": "low", "rest_zones": [{"name": "Sofa", "r0": 2, "c0": 2, "r1": 6, "c1": 8}]}) == 200
       and A.settings.get()["sensitivity"] == "low" and A.settings.get()["rest_zones"][0]["name"] == "Sofa", "caregiver: runs the room's settings and marks beds and sofas")
    ok(code(g, "post", "/api/settings", {"detector_mode": "rules"}) == 200 and A.settings.get()["detector_mode"] == "ai", "caregiver: no developer settings")
    esc = A.settings.get()["escalate_after_sec"]
    ok(code(g, "post", "/api/settings", {"escalate_after_sec": 30, "emergency_number": "112"}) == 200
       and A.settings.get()["escalate_after_sec"] == esc and A.settings.get()["emergency_number"] != "112", "caregiver: can't change who gets alerted or the emergency details")
    page = g.get("/app").get_data(as_text=True)
    shown = sorted(__import__("json").loads(page.split("window.SETTABLE = ", 1)[1].split(";", 1)[0]))
    ok(shown == sorted(["room_name", "person_name", "verification_sec", "sensitivity", "voice_checkin", "voice", "still_alert_hours",
                        "bed_alert_min", "rest_zones"]), "caregiver: the Settings page offers exactly what the server accepts")
    place = A.settings.get()["place_name"]
    ok(code(g, "post", "/api/settings", {"place_name": "Elsewhere"}) == 200 and A.settings.get()["place_name"] == place,
       "caregiver: the care centre's name stays with the admin")
    ok(code(g, "post", "/api/thermal-source", {"source": "webcam80"}) == 200 and A.wanted_source() == "webcam80"
       and code(g, "post", "/api/thermal-source", {"source": "webcam"}) == 200, "caregiver: switches the heat sensor too")
    ok(code(g, "post", "/api/thermal-source", {"source": "synthetic"}) == 400, "caregiver: only the two heat sensors")
    A.detector.simulate()
    ok(code(g, "post", "/api/thermal-source", {"source": "webcam80"}) == 409 and A.wanted_source() == "webcam", "no switching during an alert")
    A.detector.cancel(by="test")
    r = g.get("/api/events.csv"); head = r.data.decode().splitlines()[0]
    ok(r.status_code == 200 and head.startswith("Date,Time,Resident,Room,What happened,Severity") and "peak_accel" not in head and "detector" not in head,
       "caregiver: exports the care version, without the technical columns")
    ok(code(g, "post", "/api/record/start", {"label": "walking"}) == 403 and code(g, "post", "/api/record/edit", {"file": "x"}) == 403, "caregiver: no recording, no editing trials")
    ok(code(g, "post", "/api/invites", {"role": "caregiver"}) == 403 and code(g, "post", "/api/invites", {"role": "family", "name": "Ben"}) == 200, "caregiver: invites family only")
    import time as _t
    ok(code(g, "get", "/api/location") == 200 and code(f, "get", "/api/location") == 403 and code(a, "get", "/api/location") == 403, "only caregivers see where the wearer is")
    A.location.update(has=False, fix=None, at=None); ok(g.get("/api/location").get_json()["state"] == "off", "no GPS from the motion sensor: location is off")
    A.location.update(has=True); ok(g.get("/api/location").get_json()["state"] == "waiting", "GPS on but no fix yet: waiting")
    A.location.update(fix={"lat": 51.5, "lon": -0.12, "accuracy": 9.0}, at=_t.time() - 3)
    j = g.get("/api/location").get_json(); ok(j["state"] == "on" and j["lat"] == 51.5 and 2 < j["age"] < 10, "a fresh fix comes back with its age")
    A.location.update(at=_t.time() - 120); ok(g.get("/api/location").get_json()["state"] == "stale", "an old fix is the last known location")
    A.location.update(fix={"lat": 51.5, "lon": -0.12, "accuracy": None}, at=_t.time()); ok(g.get("/api/location").get_json()["accuracy"] is None, "a fix without an accuracy reading still comes back")
    A.location.update(has=False, fix=None, at=None)
    r = anon.get("/phyphox/kinemera.phyphox"); ok(r.status_code == 200 and b"<location>" in r.data and b"acc_time" in r.data, "the Phyphox experiment with location downloads without signing in")
    ok(code(f, "post", "/api/care", {"kind": "request", "text": "walk?"}) == 200, "family: asks for a check-in")
    ok(code(f, "post", "/api/care", {"kind": "note", "text": "x"}) == 403, "family: no care notes")
    ok(code(f, "get", "/api/care") == 200, "family: reads the care log")
    req_ = next(n_ for n_ in f.get("/api/care").get_json()["notes"] if n_["kind"] == "request")
    ok(code(g, "post", f"/api/care/{req_['id']}/done", {"text": "   "}) == 400, "an empty reply to a check-in request is refused")
    r = g.post(f"/api/care/{req_['id']}/done", json={"text": "Checked, she's resting"}, headers=H)
    ok(r.status_code == 200 and r.get_json()["done_text"] == "Checked, she's resting", "a written reply to a check-in request is sent as written")
    nid_ = db.add_notice("still", A.time.time() - 3 * 3600)
    ok(code(f, "post", f"/api/notices/{nid_}/done") == 200 and users.audit_log(1)[0]["action"] == "Marked as checked",
       "a wellbeing notice: the activity log uses the button's words, Marked as checked")
    A.health["acc"]["last"], A.config.DEV = A.time.time(), True
    said_ = A.guide_check(me, "motion")["say"]
    A.config.DEV = False
    ok("Connected" not in said_ and "test data" in said_.lower(), "the setup's motion check never calls test data connected")
    ok(code(f, "post", "/api/invites", {"role": "family"}) == 403, "centre family: can't invite")
    ok(code(f, "post", "/api/thermal-source", {"source": "webcam80"}) == 403, "centre family: can't switch the heat sensor")
    j = f.get("/api/status").get_json(); ok(j["sensors"]["thermal"].get("info") is None, "family: sensor details trimmed")
    for who_, c_ in (("admin", a), ("caregiver", g), ("family", f)):
        ok("medical_info" not in c_.get("/api/status").get_json()["settings"], f"{who_}: health details not in the live status")
        e_ = c_.get("/api/emergency"); ok(e_.status_code == 200 and e_.get_json()["medical_info"] == "Diabetic. Warfarin.", f"{who_}: sees the emergency details")
    ok("address" in a.get("/api/settings").get_json() and not any("address" in c_.get("/api/settings").get_json() for c_ in (g, f)),
       "settings: only the admin keeps the emergency details up to date")
    ok(code(f, "post", "/api/settings", {"medical_info": "x"}) == 403 and A.settings.get()["medical_info"] == "Diabetic. Warfarin.", "centre family: can't change settings")
    r = a.post("/api/users", json={"name": "Ben", "username": "ben", "role": "caregiver", "phone": "013-555"}, headers=H); cg2 = r.get_json()
    b = client(); login(b, "ben", cg2["temp_password"]); b.post("/api/me/password", json={"new": "ben-pass-1"}, headers=H)
    sa, sg, sf, sb = sock(a), sock(g), sock(f), sock(b)
    def alarm():
        A.detector.simulate(); A.detector.started -= 100; A.detector.tick()
        return A.detector.snapshot()
    def state(): return A.detector.snapshot()["state"]
    ok(not alarm()["escalated"], "Aina is on duty: the alarm goes to the caregivers on duty only")
    sb.emit("acknowledge_alert"); sb.emit("cancel_alert"); ok(state() == "confirmed", "Ben is off duty (not at the centre): he can't respond or call a false alarm yet")
    sa.emit("acknowledge_alert"); ok(state() == "confirmed", "admin's 'I'm on it' is ignored")
    sf.emit("acknowledge_alert"); sf.emit("cancel_alert"); ok(state() == "confirmed", "centre family can't respond or call a false alarm")
    A.detector.confirmed_at -= 130; A.detector.check_escalation(); s_ = A.detector.snapshot()
    ok(s_["escalated"] and s_["escalate_reason"] == "Nobody responded in 2 min", "no response in 2 min: every caregiver is alerted")
    ok(users.audit_log(5)[0]["action"] == "Every caregiver alerted", "the activity log says every caregiver was alerted")
    sf.emit("acknowledge_alert"); ok(state() == "confirmed", "...never the family")
    sb.emit("acknowledge_alert"); s_ = A.detector.snapshot()
    ok(s_["state"] == "responding" and s_["responder"] == "Ben", "once every caregiver is alerted, Ben can respond: the alarm stops and everyone sees he's responding")
    ok(users.audit_log(1)[0]["action"] == "I'm on it", "the activity log uses the button's words, I'm on it")
    eid = s_["event_id"]; ev = db.get_event(eid)
    ok(ev["status"] == db.ACKNOWLEDGED and ev["resolved_ts"] and not ev["outcome"], "the response time is recorded, the outcome isn't yet")
    sf.emit("record_outcome", {"outcome": "fall"}); sa.emit("record_outcome", {"outcome": "fall"})
    ok(state() == "responding" and not db.get_event(eid)["outcome"], "the family and the admin can't record what happened")
    sb.emit("record_outcome", {"outcome": "maybe"}); ok(state() == "responding", "only 'fall' or 'false_alarm' can be recorded")
    ok(f.get("/api/status").get_json()["fall_news"] is None, "while the caregivers handle it, the family gets no alert")
    sb.emit("record_outcome", {"outcome": "fall"}); ev = db.get_event(eid)
    ok(state() == "idle" and ev["outcome"] == "fall" and ev["outcome_by"] == "Ben" and ev["resolved_ts"] < ev["outcome_ts"],
       "Ben records a real fall: the alert closes, the response time is kept")
    news = f.get("/api/status").get_json()["fall_news"]
    ok(news and news["id"] == eid and news["by"] == "Ben" and news["phone"] == "013-555" and news["test"],
       "a real fall in a care centre: the family gets the urgent alert, with who is with them and their number")
    ok(any(e_["id"] == eid and e_["outcome"] == "fall" for e_ in f.get("/api/events").get_json()), "...and it's in their incident history")
    alarm(); sg.emit("acknowledge_alert"); eid2 = A.detector.snapshot()["event_id"]
    sg.emit("record_outcome", {"outcome": "false_alarm"})
    ok(state() == "idle" and db.get_event(eid2)["outcome"] == "false_alarm" and f.get("/api/status").get_json()["fall_news"]["id"] == eid,
       "Aina records a false alarm: no family alert, only the event in the history")
    ok(code(g, "post", "/api/me/duty", {"on_duty": False}) == 200 and alarm()["escalate_reason"] == "Nobody was on duty",
       "nobody on duty: every caregiver is alerted straight away (never the family)")
    sf.emit("acknowledge_alert"); ok(state() == "confirmed", "...the family still can't respond")
    sb.emit("acknowledge_alert"); ok(state() == "responding", "...and any caregiver can")
    sb.emit("record_outcome", {"outcome": "false_alarm"}); ok(state() == "idle", "Ben records it")
    code(g, "post", "/api/me/duty", {"on_duty": True})
    alarm(); sg.emit("acknowledge_alert"); eid3 = A.detector.event_id
    A.detector.responded_at -= 601; A.detector.tick()
    ok(state() == "idle" and not db.get_event(eid3)["outcome"], "Aina forgot to record it: watching starts again after 10 min")
    sb.emit("record_outcome", {"outcome": "fall", "event_id": eid3}); ok(not db.get_event(eid3)["outcome"], "an off-duty caregiver can't record it afterwards")
    sg.emit("record_outcome", {"outcome": "fall", "event_id": eid3}); ok(db.get_event(eid3)["outcome"] == "fall", "Aina still can, from her screen")
    A.detector.simulate(); A.detector.started -= 100; A.detector.tick()
    sa.emit("cancel_alert"); ok(A.detector.snapshot()["state"] != "confirmed", "admin can end a test alert")
    A.detector.simulate(); A.detector.started -= 100; A.detector.tick()
    sg.emit("cancel_alert"); ok(A.detector.snapshot()["state"] != "confirmed", "caregiver marks a false alarm")
    ok(users.audit_log(1)[0]["action"] == "Marked as a false alarm", "...and the activity log says Marked as a false alarm, like the toast")
    sg.emit("simulate_fall"); ok(A.detector.snapshot()["is_test"] and A.detector.snapshot()["state"] == "verifying", "caregiver sends a test alert")
    sg.emit("cancel_alert"); ok(A.detector.snapshot()["state"] == "idle", "...and ends it")
    sf.emit("simulate_fall"); ok(A.detector.snapshot()["state"] == "idle", "centre family can't send test alerts")
    ok(code(a, "patch", f"/api/users/{me['id']}", {"role": "family"}) == 400, "the only admin can't be demoted")
    ok(code(a, "post", "/api/invites", {"role": "family", "name": "  "}) == 400, "an invite with no name is refused")
    ok(code(a, "post", "/api/invites", {"role": "family", "name": "Sarah", "relationship": "x" * 31}) == 400, "an overlong relationship is refused")

    centre_event = db.list_events(limit=1)[0]["id"]
    ok(code(g, "get", "/api/homes") == 403 and code(f, "get", "/api/homes") == 403, "only the admin sees the home kits")
    r = a.post("/api/homes", headers=H); kitj = r.get_json()
    ok(r.status_code == 200 and kitj["kit_id"].startswith("KM-") and len(kit.clean(kitj["setup_code"])) == 8 and "/start?code=" in kitj["link"], "admin adds a home kit: kit ID, setup code, sign-up link")
    hcode = kit.clean(kitj["setup_code"])
    r = anon.get(f"/start?code={hcode}"); ok(r.status_code == 200 and b"data-auto" in r.data, "the kit's link opens sign-up with its code filled in")
    r = anon.post("/api/setup/check", json={"setup_code": hcode}, headers=H); ok(r.status_code == 200 and r.get_json()["kit_id"] == kitj["kit_id"], "the kit's setup code is accepted on the centre's Kinemera")
    r = anon.post("/api/kit/find", json={"setup_code": hcode}, headers=H); ok(r.get_json()["url"] == f"/start?code={hcode}", "Sign up > I have my own kit finds it here")
    h = client(); r = h.post("/api/setup", json={"setup_code": hcode, "care_mode": "home", "name": "Aisha Rahman", "email": "aisha@example.com", "username": "aisha", "password": "aisha-pass-1", "person_name": "Grandma", "room_name": "Living room", "relationship": "Granddaughter"}, headers=H)
    ok(r.status_code == 200, "the family signs up with the kit")
    hm = h.get("/api/me").get_json(); ok(hm["is_primary"] and hm["home_id"] == kitj["id"] and set(hm["caps"]) == users.CAPS["family_home_primary"] - {"manage_users"}, "they're the home's main account, with home permissions (accounts stay with the admin)")
    r = client().post("/api/setup", json={"setup_code": hcode, "care_mode": "home", "name": "Y", "email": "yy1@example.com", "username": "yy1", "password": "kinemera-2026", "person_name": "a", "room_name": "b"}, headers=H)
    ok(r.status_code == 403 and "Aisha" in r.get_json()["error"], "the kit can't be signed up twice, and says who to ask")
    ok(b'window.MODE = "home"' in h.get("/app").data and b'window.MODE = "centre"' in a.get("/app").data, "the app opens in home mode for them, centre mode for the centre")
    ok(b'data-layout="live"' in h.get("/app").data and "monitor" in hm["caps"], "the home family get the same live view as caregivers")
    ok(code(h, "get", "/api/users") == 403 and code(h, "post", "/api/users", {"username": "zed", "name": "Zed", "role": "family"}) == 403
       and code(h, "post", f"/api/users/{hm['id']}/reset") == 403, "a home kit's main account can't add accounts or reset passwords: only the admin manages accounts")
    ok("aisha" not in [u_["username"] for u_ in a.get("/api/users").get_json()], "the centre's list stays the centre's")
    ok(A.settings.at() == kitj["id"] and h.get("/api/status").get_json()["connected"] and a.get("/api/status").get_json()["connected"] is False,
       "signing up a kit points the sensors at it, as its own hub would")
    gs = g.get("/api/status").get_json()
    ok("sensors_at_kit" not in gs and "sensors_at" not in gs["settings"] and "sensors_at" not in g.get("/api/settings").get_json()
       and "sensors_at" not in h.get("/api/settings").get_json() and not any("Grandma" in e_["detail"] or e_["action"] == "Moved the sensors" for e_ in users.audit_log(50)),
       "the care centre is never told about the home: not in its status, its settings or its activity log")
    ok(next(x for x in a.get("/api/homes").get_json() if x["id"] == kitj["id"])["sensors_here"], "only the Kinemera admin sees where the sensors are")
    ok(code(a, "post", "/api/sensors", {"home": None}) == 200 and A.settings.at() is None, "the admin can point them back at the centre")
    hs = h.get("/api/status").get_json(); ok(hs["connected"] is False and hs["settings"]["person_name"] == "Grandma" and not hs["recent"], "not connected now: its own person, no centre events")
    ok(code(h, "get", f"/api/clips/{centre_event}") == 404 and code(h, "get", f"/api/clips/{centre_event}/thumb") == 404, "a home can't open the centre's replays")
    st = h.post("/api/settings", json={"sensitivity": "high", "address": "12 Jalan Mawar", "escalate_after_sec": 30, "place_name": "x"}, headers=H).get_json()
    ok(st["sensitivity"] == "high" and A.settings.value["sensitivity"] != "high" and A.settings.value["escalate_after_sec"] != 30 and A.settings.value["place_name"] == "Sunrise", "a home's settings are its own, and it can't change the centre's")
    ok(h.get("/api/emergency").get_json()["address"] == "12 Jalan Mawar" and a.get("/api/emergency").get_json()["address"].startswith("Sunrise"), "emergency details are per place")
    hinv = h.post("/api/invites", json={"role": "family", "name": "Omar", "relationship": "Son"}, headers=H).get_json()
    m = client(); ok(m.post("/api/join", json={"code": hinv["code"], "name": "Omar", "email": "omar@example.com", "username": "omar", "password": "omar-pass-1"}, headers=H).status_code == 200, "family joins the home with its invite")
    ok(code(m, "get", "/api/location") == 200 and code(h, "get", "/api/location") == 200, "the family at home sees where they are too")
    ok(m.get("/api/me").get_json()["home_id"] == kitj["id"], "they belong to that home")
    ok(A.settings.at() == kitj["id"], "someone of that home signs in: the sensors follow them home")
    r = client(); r.post("/api/login", json={"username": "admin", "password": "admin-pass-1"}, headers=H)
    ok(A.settings.at() is None, "someone of the centre signs in: they follow back to the centre")
    card = next(x for x in a.get("/api/homes").get_json() if x["id"] == kitj["id"])
    ok(card["claimed"] and card["person_name"] == "Grandma" and {p["username"] for p in card["people"]} == {"aisha", "omar"} and card["setup_code"] is None, "the admin sees the home and its accounts (the code is gone once used)")
    ok(code(h, "patch", f"/api/users/{cg['user']['id']}", {"active": False}) in (403, 404) and code(h, "post", f"/api/users/{cg['user']['id']}/reset") in (403, 404), "a home can't touch the centre's accounts")
    sh, sg2 = sock(h), sock(g)
    sh.emit("simulate_fall"); ok(A.detector.snapshot()["state"] == "idle", "no test alert while the kit isn't connected")
    ok(code(g, "post", "/api/sensors", {"home": kitj["id"]}) == 403, "only the admin moves the sensors")
    ok(code(a, "post", "/api/sensors", {"home": kitj["id"]}) == 200 and A.settings.at() == kitj["id"], "admin moves the sensors to the home")
    ok(h.get("/api/status").get_json()["connected"] and a.get("/api/status").get_json()["connected"] is False, "now the home is live, the centre isn't")
    ok(A.settings.get()["care_mode"] == "home" and A.settings.get()["sensitivity"] == "high", "the detector uses the home's settings")
    sh.emit("simulate_fall"); A.detector.started -= 100; A.detector.tick()
    ok(A.detector.snapshot()["state"] == "confirmed" and A.detector.alert_everyone() and not A.detector.snapshot()["escalated"],
       "the home's test alert goes to the whole family at once (nothing to escalate)")
    hev = db.list_events(limit=1, home=kitj["id"]); ok(hev and hev[0]["detector"] == "test", "the event is the home's")
    ok(all(e_["id"] != hev[0]["id"] for e_ in a.get("/api/events").get_json()), "the centre doesn't see the home's events")
    ok(code(a, "post", "/api/sensors", {"home": None}) == 409, "the sensors can't move during an alert")
    sg2.emit("cancel_alert"); ok(A.detector.snapshot()["state"] == "confirmed", "a centre caregiver can't answer a home's alert")
    sm2 = sock(m); sm2.emit("acknowledge_alert"); ok(A.detector.snapshot()["state"] == "responding", "the family answers it")
    ok(code(a, "post", "/api/sensors", {"home": None}) == 409, "...and the sensors stay while someone is responding")
    sm2.emit("record_outcome", {"outcome": "false_alarm"}); ok(A.detector.snapshot()["state"] == "idle" and db.get_event(hev[0]["id"])["outcome"] == "false_alarm", "they record it was a false alarm")
    ok(code(a, "post", "/api/sensors", {"home": None}) == 200 and A.settings.at() is None and A.settings.get()["care_mode"] == "centre", "the sensors go back to the centre")
    r = a.post("/api/homes", headers=H).get_json(); ok(code(a, "delete", f"/api/homes/{r['id']}") == 200 and code(a, "delete", f"/api/homes/{kitj['id']}") == 400, "an unused kit can be removed, a signed-up one can't")
    live = lambda uid: set(A.live_socks.get(uid, ()))
    gone = lambda sids: bool(sids) and not any(r_ != s_ for s_ in sids for r_ in A.socketio.server.manager.get_rooms(s_, "/"))
    hs_ = live(hm["id"])
    ok(code(a, "post", f"/api/users/{hm['id']}/reset") == 200 and code(h, "get", "/api/me") == 401, "the admin can reset a home account's password (which signs it out)")
    ok(gone(hs_), "...and a screen they left open leaves every live room, so nothing more reaches it")
    mid = m.get("/api/me").get_json()["id"]; ms_ = live(mid)
    sm2.get_received()
    ok(code(a, "patch", f"/api/users/{mid}", {"active": False}) == 200 and gone(ms_) and not sock(m).is_connected(),
       "turning an account off takes its open screens out of every live room at once, and it can't connect again")
    ok([p_["name"] for p_ in sm2.get_received()] == ["signed_out"], "...the open screen is told it was signed out, and gets nothing else")
    gs_ = live(g.get("/api/me").get_json()["id"])
    ok(code(g, "post", "/api/me/password", {"current": "aina-pass-1", "new": "aina-pass-2"}) == 200 and gone(gs_) and sock(g).is_connected(),
       "changing your own password signs your other screens out of the live view; this device reconnects with the new one")

    import sqlite3, tempfile
    from pathlib import Path
    old_db, t_ = Path(tempfile.mkdtemp()) / "events.db", A.time.time()
    with sqlite3.connect(old_db) as c_:
        c_.execute("CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL NOT NULL, room TEXT NOT NULL, event_type TEXT NOT NULL "
                   "DEFAULT 'possible_fall', status TEXT NOT NULL, after_fall TEXT, peak_accel REAL, posture TEXT, confidence REAL, detector TEXT NOT NULL, "
                   "resolved_ts REAL, responder TEXT, escalated_ts REAL, escalate_reason TEXT, home_id INTEGER)")
        c_.execute("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        c_.execute("INSERT INTO settings VALUES ('escalate_if_no_duty', 'true'), ('escalate_after_sec', '180')")
        c_.execute("INSERT INTO events (ts, room, status, detector, resolved_ts, responder, escalated_ts, escalate_reason) "
                   "VALUES (?, 'Room 12', 'acknowledged', 'AI model', ?, 'Aina', ?, 'No response in 2 min')", (t_ - 100, t_ - 40, t_ - 60))
        c_.execute("INSERT INTO events (ts, room, status, detector, resolved_ts, responder) VALUES (?, 'Room 12', 'cancelled', 'AI model', ?, 'Aina')", (t_ - 50, t_ - 45))
    real_db, db.DB_PATH = db.DB_PATH, old_db
    try:
        db.init_db(); st_ = db.get_settings(); evs = db.list_events()
        ok("escalate_if_no_duty" not in st_ and st_["escalate_after_sec"] == 180, "an old database opens: the old no-duty setting is ignored, the escalation time kept")
        ok(len(evs) == 2 and all(e_["outcome"] is None for e_ in evs) and [e_["id"] for e_ in db.list_events("falls")] == [evs[1]["id"]]
           and db.today_summary() == {"falls": 1, "false_alarms": 1, "last_fall": evs[1]["ts"]}, "old events load and count exactly as before")
        ok(all(e_["voice"] == [] for e_ in evs), "old events load with an empty voice check-in (the new column is added, empty)")
        db.add_voice(evs[0]["id"], {"t": t_, "type": "answer", "result": "okay"})
        ok(db.get_event(evs[0]["id"])["voice"][0]["result"] == "okay", "...and an old event can still take one")
        ok("checked_as" in db.events_csv().splitlines()[0] and "No response in 2 min" in db.events_csv(), "the export still has the old events, with a column for the outcome")
    finally:
        db.DB_PATH = real_db
else:
    o = client()
    r = o.post("/api/setup", json={"care_mode": "home", "setup_code": kit.show(CODE), "name": "Aisha", "email": "aisha@example.com", "username": "aisha", "password": "aisha-pass-1", "person_name": "Grandma", "room_name": "Living room", "phone": "012", "relationship": "Granddaughter"}, headers=H)
    ok(r.status_code == 200, "home sign-up with the setup code from the hub's label")
    r = anon.post("/api/kit/find", json={"setup_code": CODE}, headers=H); j = r.get_json()
    ok(j["here"] and j["claimed"] and j["mode"] == "home" and j["owner"] == "Aisha", "own kit, already set up: says who set it up, to ask them for an invite")
    me = o.get("/api/me").get_json(); ok(me["role"] == "family" and me["is_primary"], "sign-up makes the primary family member")
    ok(set(me["caps"]) == users.CAPS["family_home_primary"], "primary gets manage + respond caps")
    ok(A.settings.get()["care_mode"] == "home", "care mode is home")
    ok(code(o, "post", "/api/users", {"name": "Helper", "username": "helper", "role": "caregiver"}) == 400, "home: no caregiver accounts")
    ok(code(o, "post", "/api/invites", {"role": "admin"}) == 403, "home: can't invite an admin")
    inv = o.post("/api/invites", json={"role": "family", "name": "Omar"}, headers=H).get_json()
    m = client(); ok(m.post("/api/join", json={"code": inv["code"], "name": "Omar", "email": "omar@example.com", "username": "omar", "password": "omar-pass-1"}, headers=H).status_code == 200, "family joins")
    om = m.get("/api/me").get_json(); ok(set(om["caps"]) == users.CAPS["family_home"] and not om["is_primary"], "joined family: respond only")
    ok(code(m, "post", "/api/invites", {"role": "family"}) == 403, "non-primary family can't invite")
    ok(code(m, "post", "/api/settings", {"sensitivity": "high"}) == 403, "non-primary family can't change settings")
    ok(code(m, "get", "/api/care") == 403, "no care log at home")
    ok(code(o, "get", "/api/audit") == 403, "primary has no activity log (admin only)")
    st = o.post("/api/settings", json={"sensitivity": "high", "escalate_after_sec": 60}, headers=H); ok(st.status_code == 200 and st.get_json()["sensitivity"] == "high", "primary changes settings")
    ok(code(o, "post", "/api/thermal-source", {"source": "webcam"}) == 200, "primary manages devices")
    r = o.patch(f"/api/users/{me['id']}", json={"active": False}, headers=H)
    ok(r.status_code == 400 and set(r.get_json()["errors"]) == {"active"}, "primary can't turn off their own account, and is told only that")
    ok(code(o, "patch", f"/api/users/{om['id']}", {"role": "admin"}) == 400, "home: can't make anyone an admin")
    so, sm = sock(o), sock(m)
    sm.emit("simulate_fall"); ok(A.detector.snapshot()["state"] in ("idle",) or not A.detector.snapshot().get("is_test"), "non-primary can't send a test alert")
    A.detector.simulate(); A.detector.started -= 100; A.detector.tick()
    A.detector.confirmed_at -= 1000; A.detector.check_escalation()
    ok(A.detector.alert_everyone() and not A.detector.snapshot()["escalated"], "home: everyone alerted at once, nothing to escalate")
    sm.emit("acknowledge_alert"); s_ = A.detector.snapshot()
    ok(s_["state"] == "responding" and s_["responder"] == "Omar", "any family member can respond at home, and everyone sees who")
    eid = s_["event_id"]; so.emit("record_outcome", {"outcome": "fall"})
    ok(db.get_event(eid)["outcome"] == "fall" and A.detector.snapshot()["state"] == "idle", "home: the outcome step works (any family member can record it)")
    ok(o.get("/api/status").get_json()["fall_news"] is None and any(e_["id"] == eid and e_["outcome"] == "fall" for e_ in m.get("/api/events").get_json()),
       "home: no separate family alert, everyone sees the outcome in the events")
    A.detector.simulate(); A.detector.started -= 100; A.detector.tick()
    sm.emit("cancel_alert"); ok(A.detector.snapshot()["state"] != "confirmed", "family can call a false alarm at home")
    ok(code(m, "get", "/api/emergency") == 200 and code(o, "post", "/api/settings", {"address": "12 Jalan Mawar"}) == 200, "home: everyone who responds sees the emergency details, the main account fills them in")
    ok(code(m, "post", "/api/settings", {"address": "x"}) == 403, "home: other family members can't change them")

A._code_fails.clear()
import glob, re as _re
USER = "admin" if MODE == "centre" else "aisha"
r = anon.post("/api/forgot", json={"who": "nobody-here"}, headers=H); ok(r.status_code == 200, "forgot: an unknown account gets the same answer (no way to find out who has one)")
ok(anon.post("/api/forgot", json={"who": ""}, headers=H).status_code == 400, "forgot: asks for a username or email")
r = anon.post("/api/forgot", json={"who": f"{USER.upper()}@example.com"}, headers=H)
mails = sorted(glob.glob(str(A.config.DATA_DIR / "outbox" / "*.eml")))
ok(r.status_code == 200 and mails, "forgot: the reset email is made for the account's email (any capitals)")
token = _re.search(r"/reset/([\w-]+)", open(mails[-1], encoding="utf-8").read()).group(1) if mails else "x"
ok(b"Choose a new password" in anon.get(f"/reset/{token}").data and b"doesn" in anon.get("/reset/not-a-real-link").data, "the link opens the new-password page; a made-up one says it doesn't work")
ok(anon.post("/api/reset", json={"token": token, "new": "short"}, headers=H).status_code == 400, "reset: the password rules still apply")
ok(anon.post("/api/reset", json={"token": token, "new": "brand-new-pass-7"}, headers=H).status_code == 200, "reset: new password saved")
ok(anon.post("/api/reset", json={"token": token, "new": "another-pass-8"}, headers=H).status_code == 400, "reset: the link works once")
ok(login(client(), USER, "brand-new-pass-7").status_code == 200, "signs in with the new password")
ok(code(client(), "post", "/api/join", {"code": "ABCDEFGH", "name": "No Email", "username": "noemail", "password": "kinemera-2026"}) == 400, "joining needs a code and an email")
A._code_fails.clear()

A._reset_asks.clear()
for _ in range(10):
    anon.post("/api/forgot", json={"who": "nobody-here"}, headers=H)
ok(anon.post("/api/forgot", json={"who": "nobody-here"}, headers=H).status_code == 429, "forgot: 10 requests in 10 minutes is the most")
ok(anon.post("/api/join/check", json={"code": "ABCD-EFGH"}, headers=H).status_code == 400, "...and asking for reset links never blocks joining with an invite")
A._reset_asks.clear(); A._code_fails.clear()
for _ in range(10):
    anon.post("/api/kit/find", json={"setup_code": wrong}, headers=H)
r = anon.post("/api/kit/find", json={"setup_code": CODE}, headers=H); ok(r.status_code == 429, "after 10 wrong codes even the right one waits (no guessing)")
r = anon.post("/api/join/check", json={"code": "ABCD-EFGH"}, headers=H); ok(r.status_code == 429, "...and that covers invite codes too")
A._code_fails.clear()

print(f"\n{len(FAILS)} failed" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
