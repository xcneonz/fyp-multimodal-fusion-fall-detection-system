import os, sys, time
os.environ["THERMAL_SOURCE"] = "webcam"; os.environ["MOCK_IMU"] = "1"
if not os.environ.get("KINEMERA_SITE"):
    sys.exit("Run this through tests/run_tests.py, so it uses a throwaway installation.")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dashboard import app as A
from edge import alerts, db, users
db.init_db(); users.init()
db.save_settings({"care_mode": "centre", "person_name": "Mdm Tan", "room_name": "Room 12", "place_name": "Block B",
                  "medical_info": "Takes warfarin", "address": "12 Jalan Mawar", "verification_sec": 3})
A.settings.value = db.get_settings(); A.refresh_care(True)
H = {"X-Requested-With": "kinemera"}
FAILS = []
def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: FAILS.append(msg)

SENT = []
alerts.post = lambda topic, title, message, priority, tags, click: (SENT.append(
    {"topic": topic, "title": title, "message": message, "priority": priority, "click": click}), (True, "id"))[1]

def mk(username, name, role, **kw):
    uid = users.create(username, name, role, "pass-word-1", **kw)
    return uid
admin = mk("adm", "Ada Admin", "admin")
g1 = mk("gina", "Gina One", "caregiver"); users.update(g1, on_duty=True)
g2 = mk("gary", "Gary Two", "caregiver")
fam = mk("sarah", "Sarah Tan", "family")
for uid in (admin, g1, g2, fam):
    alerts.turn_on(uid, "http://hub:5000")
topic = {uid: alerts.phone(uid)["topic"] for uid in (admin, g1, g2, fam)}
to = lambda: sorted(next(k for k, v in topic.items() if v == m["topic"]) for m in SENT)

def step():
    SENT.clear(); A.follow_alerts(); alerts.drain(); return list(SENT)

def confirm():
    A.detector.quiet_until = 0
    A.detector.simulate(); A.detector.started -= 100; A.detector.tick()
    return A.detector.snapshot()

ok(len(topic[g1]) > 25 and topic[g1] != topic[g2], "each account gets its own private alert code")
ok(alerts.turn_on(g1, "http://hub:5000")["topic"] == topic[g1], "turning it on again keeps the same code, so the phone stays subscribed")

snap = confirm()
eid = snap["event_id"]
got = step()
ok(snap["state"] == "confirmed" and to() == [g1], "a confirmed fall goes to the caregiver on duty only")
m = got[0] if got else {}
ok(m.get("priority") == 5 and m.get("title", "").startswith("Test: Fall detected: Mdm Tan") and "Room 12, Block B" in m.get("message", ""),
   "it says what happened, who and where, at the highest priority (and that it's a test)")
ok(all("warfarin" not in x["message"] + x["title"] and "Jalan" not in x["message"] for x in got), "no health details or address in the alert")
ok(m.get("click") == "http://hub:5000/app#/monitor", "tapping it opens the alert in Kinemera")
ok(step() == [], "nothing again in the same minute")
A.alert_at["last"] -= alerts.REPEAT_SEC + 1
step(); ok(to() == [g1], "sent again a minute later while nobody has responded")
A.detector.confirmed_at -= 1000; A.detector.check_escalation()
got = step()
ok(to() == [g1, g2] and got[0]["title"].startswith("Test: Fall, no one has responded"), "escalated: every caregiver, on duty or not")
A.detector.acknowledge(by="Gina One", by_id=g1)
got = step()
ok(to() == [g2] and got and got[0]["title"] == "Test: Gina is on the way" and got[0]["priority"] == 3,
   "someone responds: everyone else who was alerted is told, so their phones stop")
ok(step() == [], "...once")
ok(alerts.words(alerts.RESPONDED, {"person_name": "Mdm Tan", "room_name": "Room 12"}, by="Nurse Gina Lee")[0] == "Gina is on the way",
   "titles like Nurse are left out of the name")
lines = alerts.for_events([eid])[eid]
ok([l["kind"] for l in lines] == ["fall", "fall", "escalated", "responded"] and lines[2]["phones"] == 2,
   "every alert sent is logged on the event, with how many phones")
A.detector.finish(eid)

users.update(g1, on_duty=False)
confirm(); step()
ok(to() == [g1, g2] and SENT and "no one has responded" in SENT[0]["title"], "nobody on duty: every caregiver straight away")
A.detector.cancel(by="Gary Two")
got = step()
ok(to() == [g1] and got and got[0]["title"] == "Test: Gary marked it as a false alarm", "a false alarm stops the other phones too, not the one who marked it")

users.update(g1, on_duty=True)
SENT.clear()
ok([u["id"] for u in alerts.who(alerts.REAL_FALL, None, "centre")] == [fam], "a real fall: the resident's family")
ok([u["id"] for u in alerts.who(alerts.CHECKIN_ASKED, None, "centre")] == [g1], "a check-in request: caregivers on duty")
users.update(g1, on_duty=False)
ok(sorted(u["id"] for u in alerts.who(alerts.CHECKIN_ASKED, None, "centre")) == [g1, g2], "...or every caregiver when nobody is on duty")
users.update(g1, on_duty=True)
ok([u["id"] for u in alerts.who(alerts.CHECKIN_ANSWERED, None, "centre", asker=fam)] == [fam], "a reply: the family member who asked")
ok([u["id"] for u in alerts.who(alerts.DEVICE, None, "centre")] == [admin], "a sensor offline: the admin")
ok(alerts.who(alerts.FALL, None, "centre") and all(u["role"] == "caregiver" for u in alerts.who(alerts.FALL, None, "centre")),
   "admins and family are never sent the fall alarm in a care centre")

h1 = mk("mum", "Mum Lee", "family", is_primary=True, home=77)
h2 = mk("son", "Son Lee", "family", home=77)
ok(sorted(u["id"] for u in alerts.who(alerts.FALL, 77, "home")) == sorted([h1, h2]), "at home: every family member of that home")
ok(alerts.who(alerts.ESCALATED, 77, "home") == [] and alerts.who(alerts.REAL_FALL, 77, "home") == [], "at home: no escalation and no extra family alert")
ok([u["id"] for u in alerts.who(alerts.DEVICE, 77, "home")] == [h1], "at home: a sensor offline goes to the main account")
ok(all(u["home_id"] is None for u in alerts.who(alerts.FALL, None, "centre")), "a home's family is never told about the care centre")

c = A.app.test_client()
c.post("/api/login", json={"username": "sarah", "password": "pass-word-1"}, headers=H)
SENT.clear()
r = c.post("/api/care", json={"kind": "request", "text": "She needs her pills at 6"}, headers=H); alerts.drain()
ok(r.status_code == 200 and to() == [g1] and "pills" not in SENT[0]["message"] and SENT[0]["click"].endswith("#/care"),
   "asking for a check-in tells the caregiver on duty, without the message itself")
nid = r.get_json()["id"]
box = c.get("/api/care/inbox").get_json()
ok(box["waiting"] and box["waiting"]["id"] == nid and box["reply"] is None, "the family's Home shows they're waiting for the care team")
g = A.app.test_client(); g.post("/api/login", json={"username": "gina", "password": "pass-word-1"}, headers=H)
ok(g.get("/api/care/inbox").get_json()["unread"] >= 1, "the caregiver has an unread request")
SENT.clear()
g.post(f"/api/care/{nid}/done", json={"text": "Done, she's fine"}, headers=H); alerts.drain()
ok(to() == [fam] and SENT[0]["title"] == "The care team replied", "the reply tells the family member who asked")
box = c.get("/api/care/inbox").get_json()
ok(box["waiting"] is None and box["reply"] and box["reply"]["done_text"] == "Done, she's fine" and box["unread"] >= 1,
   "...and the reply shows on their Home, unread")
box = c.post("/api/care/seen", headers=H).get_json()
ok(box["reply"] is None and box["unread"] == 0, "once they've seen it, the card and the badge clear")
ok(g.post("/api/care/seen", headers=H).get_json()["unread"] == 0, "the caregiver's badge clears when they open the care log")
home = A.app.test_client(); home.post("/api/login", json={"username": "mum", "password": "pass-word-1"}, headers=H)
ok(home.get("/api/care/inbox").status_code == 403, "a home has no care log, so no inbox")

j = g.get("/api/phone-alerts").get_json()
ok(j["on"] and j["topic"] == topic[g1] and "server" in j, "Settings shows phone alerts are on, with the code to subscribe to")
SENT.clear()
j = g.post("/api/phone-alerts/test", headers=H).get_json()
ok(j["sent"] and to() == [g1] and SENT[0]["click"].endswith("#/settings") and j["ok_ts"], "the test button sends this account a test straight away")
alerts.post = lambda *a, **k: (False, "couldn't reach the alert service (ConnectionError)")
j = g.post("/api/phone-alerts/test", headers=H).get_json()
ok(not j["sent"] and j["error"], "a test that doesn't go out is shown as a problem")
g.post("/api/phone-alerts", json={"on": False}, headers=H)
ok(not g.get("/api/phone-alerts").get_json()["on"] and alerts.phone(g1) is None, "phone alerts can be turned off")
ok(alerts.send(alerts.FALL, [users.public(users.get(g1))], "t", "m") == 0, "...and then nothing is sent to that account")
j = g.post("/api/phone-alerts", json={"on": True}, headers=H).get_json()
ok(j["on"] and j["topic"] != topic[g1], "turning it back on gives a new code")
t = g.get("/api/guide/tour").get_json()
ok(len(t["steps"]) == 9 and t["state"] is None and t["steps"][0]["do"] == "duty" and t["steps"][-1]["view"] == "monitor",
   "a new caregiver's tour: starts with going on duty, ends on Home, not started yet")
ok(any(s.get("do") == "practice" for s in t["steps"]), "...with a practice alarm, never a real one")
t = g.post("/api/guide/tour", json={"step": 3, "state": "running"}, headers=H).get_json()
ok(t["step"] == 3 and t["state"] == "running" and g.get("/api/guide/tour").get_json()["step"] == 3, "progress is saved on the hub, so it carries on on another device")
t = g.post("/api/guide/tour", json={"step": 3, "state": "skipped"}, headers=H).get_json()
ok(t["state"] == "skipped" and t["step"] == 3, "skipping keeps the place, to offer it again next time")
ok(g.post("/api/guide/tour", json={"step": 99, "state": "done"}, headers=H).get_json()["step"] == 8, "steps past the end are kept at the last one")
ok(g.post("/api/guide/tour", json={"step": 1, "state": "bogus"}, headers=H).status_code == 400, "only running, skipped or done")
a2 = A.app.test_client(); a2.post("/api/login", json={"username": "adm", "password": "pass-word-1"}, headers=H)
ok(any(s["view"] == "residents" for s in a2.get("/api/guide/tour").get_json()["steps"]), "the admin's tour includes Residents")
mum = A.app.test_client(); mum.post("/api/login", json={"username": "mum", "password": "pass-word-1"}, headers=H)
st = mum.get("/api/guide/tour").get_json()["steps"]
ok(st and {"devices", "users", "settings"} <= {s["view"] for s in st} and not any(s["view"] == "residents" for s in st),
   "the main account at home has a tour too: their devices, inviting the family, emergency details")
ok(len(c.get("/api/guide/tour").get_json()["steps"]) == 6, "the care centre family has a shorter tour")
son = A.app.test_client(); son.post("/api/login", json={"username": "son", "password": "pass-word-1"}, headers=H)
st = son.get("/api/guide/tour").get_json()["steps"]
ok(st and any(s.get("do") == "practice" for s in st) and not any(s.get("do") == "duty" for s in st), "the family at home has their own tour, without duty")
anon = A.app.test_client()
ok(anon.get("/api/phone-alerts").status_code == 401, "signed out: nothing")

print(f"\n{len(FAILS)} failed" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
