import os, sys, time
os.environ["THERMAL_SOURCE"] = "webcam"; os.environ["MOCK_IMU"] = "1"
if not os.environ.get("KINEMERA_SITE"):
    sys.exit("Run this through tests/run_tests.py, so it uses a throwaway installation.")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dashboard import app as A
from edge import db, residents as R, users
db.init_db(); users.init()
db.save_settings({"care_mode": "centre", "emergency_number": "999", "address": "Sunrise Care Home, Jalan 5"})
A.settings.value = db.get_settings(); A.refresh_care(True)
H = {"X-Requested-With": "kinemera"}
FAILS = []
def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: FAILS.append(msg)

ok(R.label({"block": "B", "floor": "2", "room": "12", "bed": ""}) == "Block B, Level 2, Room 12", "a room reads Block B, Level 2, Room 12")
ok(R.label({"block": "Block B", "floor": "Level 2", "room": "Room 12", "bed": "1"}) == "Block B, Level 2, Room 12, Bed 1", "...even when the words were typed in")
ok(R.health_line({"age": 82, "conditions": ["diabetes", "blood_thinners"]}) == "82, diabetic, blood thinners", "a short health line for the alarm screen")
bed = [{"name": "Bed", "r0": 4, "c0": 2, "r1": 12, "c1": 10}]
ok(R.spot_words({"present": True, "bbox": [6, 4, 4, 4], "zone": "Bed"}, bed) == "on the bed", "on the bed")
ok(R.spot_words({"present": True, "bbox": [14, 11, 6, 3], "zone": None}, bed) == "beside the bed", "beside the bed")
ok(R.spot_words({"present": True, "bbox": [14, 26, 6, 3], "zone": None}, bed) == "by the right wall", "otherwise, which part of the room")
ok(R.spot_words({"present": False}, bed) is None, "nothing when nobody is in view")

low = R.severity({"age": 70, "conditions": []}, voice="okay", still=False, peak=13)
high = R.severity({"age": 88, "conditions": ["blood_thinners"]}, voice="none", still=True, peak=27, falls_7=1)
mid = R.severity({"age": 75, "conditions": ["high_fall_risk"]}, voice=None, still=True, peak=12)
ok(low["level"] == "Low" and "Said they're okay" in low["reasons"], "said they're okay and got up: Low")
ok(high["level"] == "High" and {"No answer to the voice check", "Not moving", "Hard impact", "Takes blood thinners", "Aged 88"} <= set(high["reasons"])
   and any("last 7 days" in x for x in high["reasons"]), "no answer, not moving, hard impact, a fall this week, blood thinners: High, with every reason")
ok(mid["level"] == "Medium", "not moving with a high fall risk: Medium")
home = R.profile(None, {"person_age": 87, "medical_info": "Takes warfarin. Broke her hip in 2023. Diabetic."})
ok(home["age"] == 87 and {"blood_thinners", "past_injury", "diabetes"} <= set(home["conditions"]),
   "at home, age and health come from the emergency details, read from plain text (warfarin, a broken hip, diabetic)")
quiet = R.severity(home, voice="okay", still=False, peak=10)
ok(quiet["level"] == "Medium" and {g["group"] for g in quiet["factors"]} == {"person", "fall"},
   "even when they say they're okay, their health and age keep it from being Low, and each reason says where it comes from")
ok(R.severity(home, still=True)["level"] == "High" and R.severity({"age": 70}, voice="none", still=True, peak=30)["level"] == "Medium",
   "who they are sets the level: the same signs of a bad fall are High for her, Medium for a healthy 70-year-old")
ok(sum(f["weight"] for f in quiet["factors"] if f["group"] == "person" and not f["text"].startswith("Aged")) <= R.HEALTH_CAP,
   "health can't outweigh everything else on its own")
ok(any("3 months" in x for x in R.severity({}, falls_90=3)["reasons"]), "older falls in the last 3 months count too")
two = [{"who": "A", "ts": 100, "severity": low}, {"who": "B", "ts": 105, "severity": high}, {"who": "C", "ts": 101, "severity": mid}]
ok([a["who"] for a in R.by_severity(two)] == ["B", "C", "A"], "if several fell at once: the most serious first")
tie = [{"who": "late", "ts": 200, "severity": mid}, {"who": "early", "ts": 100, "severity": mid}]
ok([a["who"] for a in R.by_severity(tie)] == ["early", "late"], "...and with the same severity, whoever fell first")

adm = users.create("adm", "Ada Admin", "admin", "pass-word-1")
g1 = users.create("gina", "Gina One", "caregiver", "pass-word-1"); users.update(g1, on_duty=True)
g2 = users.create("gary", "Gary Two", "caregiver", "pass-word-1")
fam = users.create("sarah", "Sarah Tan", "family", "pass-word-1")
def login(u):
    c = A.app.test_client(); c.post("/api/login", json={"username": u, "password": "pass-word-1"}, headers=H); return c
a, g, gg, f = login("adm"), login("gina"), login("gary"), login("sarah")

r = a.post("/api/residents", json={"name": "", "room": ""}, headers=H)
ok(r.status_code == 400 and {"name", "room"} <= set(r.get_json()["errors"]), "a resident needs a name and a room")
r = a.post("/api/residents", json={"name": "Mdm Tan", "age": 84, "block": "B", "floor": "2", "room": "12", "bed": "1",
                                   "conditions": ["blood_thinners", "osteoporosis", "made_up"], "notes": "Hard of hearing", "caregivers": [g1, adm]}, headers=H)
tan = r.get_json()
ok(r.status_code == 200 and tan["where"] == "Block B, Level 2, Room 12, Bed 1" and tan["conditions"] == ["blood_thinners", "osteoporosis"]
   and tan["caregivers"] == [g1], "the admin adds a resident, and assigns caregivers (only caregivers)")
lee = a.post("/api/residents", json={"name": "Mr Lee", "age": 79, "block": "B", "floor": "2", "room": "14", "caregivers": [g2]}, headers=H).get_json()
ok(g.post("/api/residents", json={"name": "X", "room": "1"}, headers=H).status_code == 403 and f.get("/api/residents").status_code == 403,
   "caregivers can't add residents; family can't see the list")
ok(a.post(f"/api/residents/{tan['id']}/watch", headers=H).status_code == 200 and A.settings.value["person_name"] == "Mdm Tan"
   and A.settings.value["room_name"] == "Block B, Level 2, Room 12, Bed 1", "the admin says the sensors are in her room: alerts now name her and her room")
now = g.get("/api/resident/now").get_json()
ok(now["resident"]["health"] == "84, blood thinners, fragile bones" and now["resident"]["notes"] == "Hard of hearing"
   and sorted(p["room"] for p in now["plan"]) == ["12", "14"] and [p["here"] for p in now["plan"] if p["room"] == "12"] == [True],
   "the responder gets her details for the alarm screen, and the floor plan with her room marked")
ok("Mr Lee" not in str(now["plan"]), "the floor plan shows room numbers, not other residents' names")
ok(f.get("/api/resident/now").status_code == 403, "family can't see her health details")

eid = db.log_event(A.settings.value["room_name"], 26.0, "impact rule")
ok(db.get_event(eid)["resident_id"] == tan["id"], "a new event records which resident it was")
db.update_event(eid, db.ACKNOWLEDGED, "Not moving", "lying", responder="Gina One")
db.set_outcome(eid, db.REAL_FALL, "Gina One")
e2 = db.log_event(A.settings.value["room_name"], 9.0, "AI model")
db.update_event(e2, db.CANCELLED, "Cancelled during the check", responder="Gina One")
nid = users.add_note(users.public(users.get(g1)), "checkin", "All good")
ok(users.get_note(nid)["resident_id"] == tan["id"], "a check-in records which resident it was about")
rows = g.get("/api/events").get_json()
first = next(x for x in rows if x["id"] == eid)
ok(first["resident"]["name"] == "Mdm Tan" and first["severity"]["level"] in ("High", "Medium") and "Takes blood thinners" in first["severity"]["reasons"],
   "events name the resident, with the severity and why")
ok(all("severity" not in x for x in f.get("/api/events").get_json()), "the family's event list leaves the severity (health reasons) out")
e3 = db.log_event(A.settings.value["room_name"], 20.0, "AI model")
ok(any("last 7 days" in x for x in R.event_severity(db.get_event(e3))["reasons"]), "the next alert counts her real fall this week")

rep = g.get("/api/report?days=7").get_json()
ok(rep["days"] == 7 and [x["resident"]["name"] for x in rep["residents"]] == ["Mdm Tan"], "a caregiver's report covers only their own residents")
t = rep["residents"][0]
ok(t["falls"] == 1 and t["false_alarms"] == 1 and t["checkins"] == 1 and t["my_checkins"] == 1 and t["response_avg"] is not None,
   "real falls, false alarms, response times and check-ins")
ok(t["summary"].startswith("Mdm Tan had 1 fall this week.") and "checked in 1 time" in t["summary"], "and a summary to tell the family")
ok(len(a.get("/api/report?days=30").get_json()["residents"]) == 2, "the admin's report covers every resident")
ok(f.get("/api/report").status_code == 403, "family has no report")
ok(a.delete(f"/api/residents/{tan['id']}", headers=H).status_code == 200 and A.settings.value["resident_id"] is None and db.here["resident"] is None,
   "removing the watched resident stops naming her on new alerts")

print(f"\n{len(FAILS)} failed" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
