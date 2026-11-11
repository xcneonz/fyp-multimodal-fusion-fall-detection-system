"""The guided setup (progress that's saved, resumed and skipped, and each step's check) and Ember's tips, which never
show while an alert is open. Runs in a throwaway installation through tests/run_tests.py: python tests/test_guide.py home|centre"""
import os
import sys
import time

os.environ["THERMAL_SOURCE"] = "webcam"
os.environ["MOCK_IMU"] = "1"
if not os.environ.get("KINEMERA_SITE"):
    sys.exit("Run this through tests/run_tests.py, so it uses a throwaway installation.")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from dashboard import app as A
from edge import db, guide, kit, users
from edge.db import _conn, _lock

db.init_db(); users.init(); A.settings.value = db.get_settings(); A.refresh_care(True)
app = A.app; app.testing = True
H = {"X-Requested-With": "kinemera"}
MODE = sys.argv[1] if len(sys.argv) > 1 else "home"
FAILS = []


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        FAILS.append(msg)


def client():
    return app.test_client()


def get(c, url):
    r = c.get(url)
    return r.status_code, r.get_json()


def post(c, url, body):
    r = c.post(url, json=body, headers=H)
    return r.status_code, r.get_json()


def check(c, step):
    return get(c, f"/api/guide/check/{step}")[1]


def sensors(thermal=None, acc=None, moved=None, features=None):
    """Pretend the sensors said something just now (or nothing)."""
    A.health["thermal"]["last"] = thermal
    A.health["thermal"]["features"] = features
    A.health["acc"]["last"] = acc
    A.health["acc"]["moved"] = moved


STANDING = {"present": True, "posture": "upright", "bbox": [4, 12, 16, 4], "zone": None}

# --- sign up: the main account at home, or the care centre's admin
main = client()
r = main.post("/api/setup", json={"care_mode": MODE, "setup_code": kit.label()["setup_code"], "name": "Aisha Rahman", "email": "aisha@example.com",
                                  "username": "aisha", "password": "kinemera-2026", "person_name": "Grandma", "room_name": "Bedroom",
                                  "place_name": "Sunrise" if MODE == "centre" else ""}, headers=H)
ok(r.status_code == 200, f"{MODE}: signed up")

# --- the steps, and where a new setup starts
code, p = get(main, "/api/guide/setup")
want = list(guide.HOME_STEPS if MODE == "home" else guide.CENTRE_STEPS)
ok(code == 200 and p["steps"] == want, f"{MODE}: the setup has the right steps ({len(want)})")
ok(p["done"] == ["box", "hub", "card"] and p["at"] == "box" and not p["finished"],
   "a new setup starts at step 1, what's in the box, with the box, the hub and the card already done")
code, p = post(main, "/api/guide/setup", {"go": "sensor"})
ok(code == 200 and p["at"] == "sensor", "moving on is saved")
ok("family" in want if MODE == "home" else ("caregivers" in want and "escalation" in want and "family" not in want),
   "home invites the family; a care centre invites caregivers and chooses when everyone is alerted")
ok(all(check(main, k)["ok"] for k in ("box", "hub", "card")), "steps 1 to 3 are done the moment they're shown")
ok(post(main, "/api/guide/setup", {"skip": "box"})[0] == 400, "what's in the box can't be skipped: there's nothing to do")

# --- the thermal sensor and what it sees
sensors()
c = check(main, "sensor")
ok(not c["ok"] and "No thermal sensor" in c["say"] and c["fix"], "no frames: the step says no thermal sensor is connected yet, and how to fix it")
code, body = post(main, "/api/guide/setup", {"done": "sensor"})
ok(code == 409 and get(main, "/api/guide/setup")[1]["at"] == "sensor", "a step can't be ticked off while its check fails")
sensors(thermal=time.time(), features={"present": False, "posture": "none", "bbox": None, "zone": None})
ok(check(main, "sensor")["ok"], "frames arriving: the thermal sensor step passes")
ok(not check(main, "aim")["ok"] and "can't see anyone" in check(main, "aim")["say"], "nobody in view: walk to the middle of the room")
sensors(thermal=time.time(), features={**STANDING, "bbox": [0, 12, 14, 4]})
ok("head is cut off" in check(main, "aim")["say"] and "up" in check(main, "aim")["say"], "body touching the top edge: tilt the sensor up")
sensors(thermal=time.time(), features={**STANDING, "bbox": [10, 12, 14, 4]})
ok("feet are cut off" in check(main, "aim")["say"] and "down" in check(main, "aim")["say"], "body touching the bottom edge: tilt the sensor down")
sensors(thermal=time.time(), features={**STANDING, "bbox": [0, 12, 24, 4]})
ok("too close" in check(main, "aim")["say"], "body touching both edges: step back, or put it higher")
sensors(thermal=time.time(), features={**STANDING, "posture": "low"})
ok(not check(main, "aim")["ok"] and "Stand up" in check(main, "aim")["say"], "whole body in view but not standing: stand up straight")
sensors(thermal=time.time(), features=STANDING)
ok(check(main, "aim")["ok"], "standing, whole body in view: the aim step passes")
code, p = post(main, "/api/guide/setup", {"done": "sensor"})
ok(code == 200 and "sensor" in p["done"] and p["at"] == "aim", "a passed step is saved, and the setup moves on to the next one")
code, p = post(main, "/api/guide/setup", {"done": "aim"})
ok(code == 200 and p["at"] == "motion", "the aim step is saved")

# --- the motion sensor: test data never counts, except in --dev, where it's marked as simulated
sensors(thermal=time.time(), acc=time.time(), moved=time.time(), features=STANDING)
A.config.DEV = False
c = check(main, "motion")
ok(not c["ok"] and "No motion sensor" in c["say"], "simulated motion readings never count as a connected motion sensor")
A.config.DEV = True
c = check(main, "motion")
ok(c["ok"] and c["sim"], "with --dev, the simulated motion sensor passes, marked as simulated")
A.config.DEV, A.config.USE_MOCK_IMU = False, False
sensors(thermal=time.time(), acc=time.time(), moved=None, features=STANDING)
c = check(main, "motion")
ok(not c["ok"] and "shake" in c["say"] and not c["sim"], "a real motion sensor: connected, waiting for a gentle shake")
sensors(thermal=time.time(), acc=time.time(), moved=time.time(), features=STANDING)
c = check(main, "motion")
ok(c["ok"] and not c["sim"], "a real motion sensor that felt the shake passes")
sensors(thermal=time.time(), acc=None, features=STANDING)
ok("isn't sending" in check(main, "motion")["say"], "a motion sensor that's gone quiet says so")
A.config.USE_MOCK_IMU = True

# --- skipping, and picking it up again on another device
code, p = post(main, "/api/guide/setup", {"skip": "motion"})
ok(code == 200 and "motion" in p["skipped"] and p["at"] == "zones", "a skipped step is kept as skipped, and the setup moves on")
code, p = post(main, "/api/guide/setup", {"skip": "zones"})
ok("zones" in p["skipped"] and p["at"] == "emergency", "no bed in view: the zones step can be skipped")
ok(post(main, "/api/guide/setup", {"skip": "hub"})[0] == 400, "steps that are already done can't be skipped")
ok(post(main, "/api/guide/setup", {"go": "nope"})[0] == 400 and get(main, "/api/guide/check/nope")[0] == 404, "an unknown step is refused")
other = client()
other.post("/api/login", json={"username": "aisha", "password": "kinemera-2026"}, headers=H)
code, p2 = get(other, "/api/guide/setup")
ok(code == 200 and p2["at"] == "emergency" and p2["skipped"] == ["motion", "zones"] and "aim" in p2["done"],
   "signed in on another phone: the setup carries on where it was left, with the same steps done and skipped")
code, p = post(other, "/api/guide/setup", {"go": "motion"})
ok(p["at"] == "motion" and "motion" in p["skipped"], "going back to a skipped step from Home or Help works")
A.settings.save({"rest_zones": [{"name": "Bed", "r0": 12, "c0": 2, "r1": 23, "c1": 15}]})
ok(check(main, "zones")["ok"], "a marked bed passes the zones step")
code, p = post(main, "/api/guide/setup", {"done": "zones"})
ok("zones" in p["done"] and "zones" not in p["skipped"], "a skipped step done later is no longer skipped")

# --- the emergency details, the invites, the escalation time
ok(not check(main, "emergency")["ok"], "no address yet: the emergency step isn't done")
post(main, "/api/guide/setup", {"go": "motion"})
ok(post(main, "/api/settings", {"address": "12 Jalan Mawar, Taman Melati"})[0] == 200, "the address is saved")
p = get(main, "/api/guide/setup")[1]
ok(check(main, "emergency")["ok"] and "emergency" in p["done"] and p["at"] == "motion",
   "an address saved anywhere ticks the step off, without moving anyone to another step")
people = "family" if MODE == "home" else "caregivers"
ok(not check(main, people)["ok"], f"nobody invited yet: the {people} step isn't done")
code, inv = post(main, "/api/invites", {"role": "family" if MODE == "home" else "caregiver", "name": "Omar"})
ok(code == 200 and check(main, people)["ok"], f"an invite passes the {people} step")
if MODE == "centre":
    ok(check(main, "escalation")["ok"], "the escalation time always has a value, so the step can be confirmed")

# --- the test alert: sent, and someone answered it
ok(not check(main, "test")["ok"] and "No test alert" in check(main, "test")["say"], "no test alert yet")
eid = db.log_event("Bedroom", 18.0, "test")
ok(not check(main, "test")["ok"] and "Waiting" in check(main, "test")["say"], "a test alert nobody answered isn't enough")
db.update_event(eid, db.ACKNOWLEDGED, responder="Omar")
ok(check(main, "test")["ok"], "someone answered the test alert: the step passes")

# --- finishing, and opening it again
code, p = post(main, "/api/guide/setup", {"finish": True})
ok(code == 200 and p["finished"], "the setup can be finished with steps left (they stay on Home)")
ok(guide.is_welcomed(users.by_username("aisha")["id"]), "finishing the setup counts as the main account's welcome")
code, p = post(main, "/api/guide/setup", {"reopen": True, "go": "motion"})
ok(not p["finished"] and p["at"] == "motion", "the setup can be opened again from Home or Help")

# --- who can see the setup
helper = client()
if MODE == "home":
    j = helper.post("/api/join", json={"code": inv["code"], "name": "Omar", "email": "omar@example.com", "username": "omar", "password": "omar-pass-1"}, headers=H)
else:
    j = helper.post("/api/join", json={"code": inv["code"], "name": "Omar", "email": "omar@example.com", "username": "omar", "password": "omar-pass-1"}, headers=H)
ok(j.status_code == 200, "the invited person joins")
ok(get(helper, "/api/guide/setup")[0] == 403 and get(helper, "/api/guide/check/sensor")[0] == 403
   and post(helper, "/api/guide/setup", {"skip": "test"})[0] == 403, "only whoever can change settings sees or changes the setup")

# --- Ember's tips: on by default for families, the first week for caregivers and admins, never during an alert
def tip(c, page):
    return get(c, f"/api/guide/tip?page={page}")[1]

t = tip(main, "monitor")
ok(t["tips_on"] and t["tip"] and t["tip"]["at"] == "#hero" and t["tip"]["text"], "the first time Home is opened, Ember has one tip, pointing at the status")
helper_tip = tip(helper, "monitor")
ok(helper_tip["tip"] and helper_tip["tip"]["text"] != t["tip"]["text"], "the tip is written for whoever reads it")
w = helper_tip["welcome"]
ok(w and 1 <= len(w) <= 3, "a first sign-in gets a short welcome, three cards at most")
ok(tip(main, "monitor")["welcome"] is None, "whoever set it up isn't welcomed again: the setup was their welcome")

A.detector.simulate()                              # an alert opens
t = tip(main, "monitor")
ok(t["tip"] is None and t["welcome"] is None and t["paused"], "while an alert is open, Ember shows no tip")
t = tip(helper, "events")
ok(t["tip"] is None and t["welcome"] is None, "while an alert is open, no welcome either, for anyone at this place")
A.detector.cancel(by="test")
ok(tip(main, "monitor")["tip"] is not None, "the tip comes back once the alert is over")

post(main, "/api/guide/tip", {"seen": "monitor"})
ok(tip(main, "monitor")["tip"] is None and tip(main, "events")["tip"] is not None, "a closed tip never shows again; other pages keep theirs")
post(main, "/api/guide/tip", {"tips": False})
t = tip(main, "events")
ok(not t["tips_on"] and t["tip"] is None, "tips can be turned off")
post(main, "/api/guide/tip", {"tips": True})
ok(tip(main, "monitor")["tip"] is not None, "Show tips again turns them back on, closed ones included")

post(helper, "/api/guide/tip", {"welcomed": True})
ok(tip(helper, "monitor")["welcome"] is None, "the welcome shows once")

if MODE == "centre":
    cg = users.by_username("omar")
    ok(cg["role"] == "caregiver" and guide.tips_on(users.public(cg)), "a new caregiver gets tips in their first week")
    with _lock, _conn() as conn:
        conn.execute("UPDATE users SET created_ts = ? WHERE id = ?", (time.time() - 8 * 86400, cg["id"]))
    ok(not guide.tips_on(users.public(users.get(cg["id"]))), "after their first week, a caregiver's tips are off unless they turn them on")
    guide.set_tips(cg["id"], True)
    ok(guide.tips_on(users.public(users.get(cg["id"]))), "a caregiver can turn them back on")
    ok(guide.WELCOME["caregiver"] != guide.WELCOME["family"], "a caregiver's welcome is different from a family member's")

for kind, cards in guide.WELCOME.items():
    ok(len(cards) <= 3 and all("!" not in a + b for a, b in cards), f"welcome for {kind}: three cards at most, no exclamation marks")
ok(all("!" not in txt for t in guide.TIPS.values() for k, txt in t.items() if isinstance(txt, str) and not k.startswith("at")),
   "no exclamation marks in any tip")

print(f"\n{len(FAILS)} failure(s)" if FAILS else "\nAll guide checks passed.")
sys.exit(1 if FAILS else 0)
