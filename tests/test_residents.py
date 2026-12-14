import datetime, os, sys, time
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
born = lambda age: datetime.date(datetime.date.today().year - age, 1, 1).isoformat()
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
ok(R.profile(None, {"person_age": 60, "person_birth": born(87)})["age"] == 87, "...the age comes from their date of birth, so it's never out of date")
ok(R.age_from("1942-06-15", datetime.date(2026, 6, 14)) == 83 and R.age_from("1942-06-15", datetime.date(2026, 6, 15)) == 84, "age turns over on the birthday")
ok(R.parse_birth("1942-02-30")[2] and R.parse_birth("2999-01-01")[2] and R.parse_birth("")[2] and R.parse_birth(born(84))[1] == 84,
   "a date of birth must be real, in the past, and given")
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
ok(r.status_code == 400 and {"name", "room", "birth_date"} <= set(r.get_json()["errors"]), "a resident needs a name, a room and a date of birth")
r = a.post("/api/residents", json={"name": "Mdm Tan", "birth_date": born(84), "block": "B", "floor": "2", "room": "12", "bed": "1",
                                   "conditions": ["blood_thinners", "osteoporosis", "made_up"], "notes": "Hard of hearing", "caregivers": [g1, adm]}, headers=H)
tan = r.get_json()
ok(r.status_code == 200 and tan["where"] == "Block B, Level 2, Room 12, Bed 1" and tan["conditions"] == ["blood_thinners", "osteoporosis"]
   and tan["caregivers"] == [g1] and tan["age"] == 84 and tan["birth_date"] == born(84),
   "the admin adds a resident with their date of birth, and assigns caregivers (only caregivers)")
lee = a.post("/api/residents", json={"name": "Mr Lee", "birth_date": born(79), "block": "B", "floor": "2", "room": "14", "caregivers": [g2]}, headers=H).get_json()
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
kar = users.create("karen", "Karen Lee", "family", "pass-word-1")
db.here["resident"] = lee["id"]; lee_event = db.log_event("Block B, Level 2, Room 14", 20.0, "AI model"); db.here["resident"] = tan["id"]
r = a.patch(f"/api/residents/{tan['id']}", json={"name": "Mdm Tan", "birth_date": born(84), "block": "B", "floor": "2", "room": "12", "bed": "1",
                                                   "conditions": ["blood_thinners"], "caregivers": [g1], "family": [fam, g2]}, headers=H)
ok(r.status_code == 200 and r.get_json()["family"] == [fam], "the admin links family to their resident (only family accounts)")
f = login("sarah")
evs = f.get("/api/events").get_json()
ok(evs and all(e["resident_id"] == tan["id"] for e in evs) and lee_event not in [e["id"] for e in evs], "a linked family member sees only their resident's events")
st = f.get("/api/status").get_json()
ok(all(e["resident_id"] == tan["id"] for e in st["recent"]), "...and only theirs on Home")
care = f.get("/api/care").get_json()
ok([p["id"] for p in care["contacts"]["family"]] == [fam] and [p["id"] for p in care["contacts"]["caregiver"]] == [g1],
   "the care log shows only their resident's family and caregivers, not every family in the centre")
k = login("karen")
ok(lee_event in [e["id"] for e in k.get("/api/events").get_json()], "a family member not linked yet still sees the centre, as before")
users.update(fam, email="sarah@example.com")
c2 = A.app.test_client()
ok(c2.post("/api/login", json={"username": "sarah@example.com", "password": "pass-word-1"}, headers=H).status_code == 200, "anyone can sign in with their email instead of their username")
ok(c2.post("/api/login", json={"username": "sarah@example.com", "password": "wrong-pass-1"}, headers=H).status_code == 401, "...with the right password only")

r = g.post("/api/invites", json={"role": "family", "name": "Wei"}, headers=H)
ok(r.status_code == 400 and "resident_id" in r.get_json()["errors"], "a family invite in the centre says which resident it's for")
opts = g.get("/api/invites/residents").get_json()
ok([o["name"] for o in opts][:1] == ["Mdm Tan"] and opts[0]["mine"], "the caregiver picks from the residents, their own first")
inv = g.post("/api/invites", json={"role": "family", "name": "Wei", "resident_id": lee["id"]}, headers=H).get_json()
ok(inv.get("resident_name") == "Mr Lee", "the invite remembers the resident")
page = A.app.test_client().post("/api/join/check", json={"code": inv["code"]}, headers=H).get_json()
ok(page["person"] == "Mr Lee" and "Room 14" in page["room"], "the join page says who they'll be looking after")
j = A.app.test_client()
r = j.post("/api/join", json={"code": inv["code"], "username": "wei", "name": "Wei Lee", "password": "pass-word-1", "email": "wei@example.com"}, headers=H)
wei = users.by_username("wei")["id"]
ok(r.status_code == 200 and R.of_family(wei) == [lee["id"]], "joining with it links them to that resident, nobody ticks anything")
ok(lee_event in [e["id"] for e in j.get("/api/events").get_json()] and all(e["resident_id"] == lee["id"] for e in j.get("/api/events").get_json()),
   "...so they see only Mr Lee from the start")
ok(a.post("/api/invites", json={"role": "caregiver", "name": "Nur"}, headers=H).status_code == 200, "a caregiver invite needs no resident")
ok(a.delete(f"/api/residents/{tan['id']}", headers=H).status_code == 200 and A.settings.value["resident_id"] is None and db.here["resident"] is None,
   "removing the watched resident stops naming her on new alerts")

print(f"\n{len(FAILS)} failed" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
