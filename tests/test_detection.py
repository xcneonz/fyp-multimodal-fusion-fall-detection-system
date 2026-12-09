import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import numpy as np
import edge.detector as D
from edge import db

FAILS = []
def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: FAILS.append(msg)

UP, SIDE = np.array([0, 0, 9.81]), np.array([9.81, 0, 0])
outcomes = {}
db.log_event = lambda *a, **k: len(outcomes) + 1
db.update_event = lambda eid, status, after=None, *a, **k: outcomes.__setitem__(eid, (status, after))
escalations, found = [], {}
db.mark_escalated = lambda eid, reason: escalations.append(reason)
db.set_outcome = lambda eid, outcome, by: found.__setitem__(eid, outcome) or True
db.add_activity = lambda *a, **k: None
clock = [1_000_000.0]
D.time.time = lambda: clock[0]
rng = np.random.default_rng(int(os.environ.get("SEED", "1")))


class Room:
    """One scenario: a detector with the AI model in charge (rules off) unless rules=True."""
    def __init__(self, countdown=3, rules=False, zones=None, model_fall=None):
        outcomes.clear()
        self.settings = {"sensitivity": "standard", "verification_sec": countdown, "room_name": "Living room",
                         "rest_zones": zones or []}
        self.det = D.Detector(lambda: self.settings)
        self.det.rules_enabled = rules
        self.det.model_fall = lambda: model_fall
        self.starts = []
        self.det.on_start = lambda eid, t: self.starts.append(self.det.trigger)
        self.t_imu = clock[0]
        self.n = 0

    def play(self, seconds, posture="upright", acc=lambda t: UP, zone=None, imu=True, wobble=0.05, thermal=True):
        """posture/acc can be functions of the time since this part started."""
        t0, step = clock[0], 0.025
        for k in range(int(round(seconds / step))):
            clock[0] += step
            t = clock[0] - t0
            if k % 5 == 0 and thermal:
                p = posture(t) if callable(posture) else posture
                self.det.set_posture(p, zone(t) if callable(zone) else zone)
            if k % 4 == 3 and imu:
                ts = self.t_imu + np.arange(1, 11) / 100
                self.t_imu = ts[-1]
                vals = np.array([acc(x - t0) for x in ts]) + rng.normal(0, wobble, (10, 3))
                self.det.add_acc(ts, vals)
            elif not imu:
                self.t_imu = clock[0]
            self.n += 1
            if self.n % 40 == 0:
                self.det.tick()
        return self

    def warm_up(self, posture="upright"):
        return self.play(6, posture)


def fall(lying=SIDE, at=0.5):
    """Standing, then about 0.4 s of falling (little acceleration), a hard hit, then lying still."""
    def acc(t):
        if t < at: return UP
        if t < at + 0.4: return UP * 0.25
        if t < at + 0.43: return lying * 3.6
        return lying
    return acc


def walk(t):
    return UP + np.array([0.6, 0.3, 2.2]) * np.sin(2 * np.pi * 1.9 * t)


def run_steps(t):
    """Running: a hard landing every 0.35 s, the body stays upright."""
    return UP * (2.4 if (t % 0.35) < 0.03 else 0.9) + np.array([0.5, 0.2, 0]) * np.sin(2 * np.pi * 2.8 * t)


def state(r): return r.det.snapshot()["state"]


STAY = 1 + D.AFTER_FALL_SEC + D.OUT_OF_VIEW_SEC + 0.5

r = Room().warm_up()
r.play(3, posture=lambda t: "upright" if t < 0.4 else "none", acc=fall())
ok(not r.starts, f"fell out of view: no check for the first seconds, while they may still get up ({r.starts})")
r.play(STAY - 3, posture="none", acc=lambda t: SIDE)
ok(r.starts == ["motion sensor"], f"...stayed down out of view: the motion sensor starts the check ({r.starts})")
r.play(4.5, posture="none", acc=lambda t: SIDE)
st, after = outcomes.get(1, (None, None))
ok(st == db.CONFIRMED and "out of the thermal sensor's view" in after, f"...and the alarm goes off after the 3 s countdown ({after})")
ok(r.det.snapshot()["now"]["word"] == "On the floor, not moving, out of view", f"...and keeps saying they're still down ({r.det.snapshot()['now']['word']})")

r = Room().warm_up("none")
r.play(STAY, posture="none", acc=fall())
ok(r.starts == ["motion sensor"], "a fall in another room, never seen by the thermal sensor, is caught too")

r = Room(rules=True).warm_up("none")
r.play(3, posture="none", acc=fall())
ok(not r.starts, f"old rules, out of view: a hard impact alone no longer starts a check ({r.starts})")
r.play(STAY - 3, posture="none", acc=lambda t: SIDE)
ok(r.starts == ["motion sensor"], f"...only once they've stayed down ({r.starts})")

r = Room().warm_up("none")
shake = lambda t: UP * (3.4 if (t % 1.7) < 0.03 else 1) + np.array([3.0, 2.0, 1.0]) * np.sin(2 * np.pi * 2.3 * t)
r.play(30, posture="none", acc=shake)
ok(not r.starts, f"30 s of sudden, jerky movement out of view, body upright: no check ({r.starts})")

r = Room().warm_up("none")
r.play(3, posture="none", acc=lambda t: UP * (3.6 if 1 <= t < 1.03 else 1) if t < 1.5 else SIDE * 0.15 + UP * 0.99)
r.play(10, posture="none", acc=lambda t: UP)
ok(not r.starts, f"a jolt out of view, then sitting down still and upright: no check ({r.starts})")

r = Room().warm_up()
r.play(1, posture="none")
r.play(12, posture="none", acc=run_steps)
ok(not r.starts, f"running out of view (hard landings, body upright): no check ({r.starts})")

r = Room().warm_up("none")
r.play(4, posture="none", acc=lambda t: UP * (3.6 if 1 <= t < 1.03 else 1))
ok(not r.starts, f"a hard jump landing out of view, then standing still: no check ({r.starts})")

r = Room(countdown=10).warm_up("none")
r.play(3.2, posture="none", acc=fall())
r.play(11, posture="none", acc=walk)
ok(not r.starts, f"fell out of view, got up and walked off within seconds: no check at all ({r.starts})")

r = Room(countdown=10).warm_up("none")
r.play(STAY, posture="none", acc=fall())
r.play(11, posture="none", acc=walk)
ok(outcomes.get(1, (None,))[0] == db.RECOVERED, f"stayed down out of view, then got up and walked off before the countdown ended: no alarm ({outcomes.get(1)})")

r = Room().warm_up("none")
r.play(1.5, posture="none", acc=fall())
r.play(STAY - 1.5 + 4.5, posture="none", acc=lambda t: SIDE + np.array([2.6, 1.2, 0.8]) * np.sin(2 * np.pi * 1.3 * t))
st, after = outcomes.get(1, (None, None))
ok(st == db.CONFIRMED and (after or "").startswith("Moving, but still on the floor"), f"out of view, moving but still turned over (trying to get up): alarm ({after})")

r = Room().warm_up("none")
r.play(1.0, posture="none", acc=fall())
r.play(12, posture="none", imu=False)
ok(not r.starts, f"the motion sensor goes silent right after a jolt: no readings is not a fall ({r.starts})")

r = Room()
r.play(6, posture="none", acc=lambda t: np.zeros(3))
r.play(STAY, posture="none", acc=lambda t: np.array([25.0, 0, 0]) if 0.5 <= t < 0.53 else np.zeros(3))
ok(r.starts == ["motion sensor"], f"no gravity in the readings: a hard hit and then stillness out of view still counts ({r.starts})")
r = Room()
r.play(6, posture="none", acc=lambda t: np.zeros(3))
r.play(STAY, posture="none", acc=lambda t: np.array([25.0, 0, 0]) if 0.5 <= t < 0.53 else np.array([3.0, 2.0, 1.0]) * np.sin(2 * np.pi * 1.5 * t))
ok(not r.starts, f"no gravity in the readings: a hard hit and then moving about out of view is not a fall ({r.starts})")

r = Room().warm_up()
r.play(4, posture=lambda t: "upright" if t < 0.7 else "lying", acc=fall())
ok(r.starts == ["impact + posture"], f"in view, the model missed it: a hard impact then lying on the floor starts the check ({r.starts})")

r = Room().warm_up()
r.play(4, posture="upright", acc=lambda t: UP * (3.6 if 1 <= t < 1.03 else 1))
ok(not r.starts, "a hard jump landing in view, on their feet: no check")

r = Room().warm_up()
r.play(0.5, posture="upright")
r.det.start_from_model(0.92)
r.play(4.5, posture="lying", acc=lambda t: SIDE)
ok(outcomes.get(1, (None,))[0] == db.CONFIRMED and r.det.snapshot()["now"]["down"], "the AI starts a check, they stay down: alarm after 3 s")

r = Room().warm_up()
r.play(1, posture="upright")
r.det.start_from_model(0.92)
r.play(4.5, posture="upright", acc=walk)
ok(outcomes.get(1, (None,))[0] == db.RECOVERED, f"the AI starts a check but the camera sees them on their feet: no alarm ({outcomes.get(1)})")

r = Room(countdown=3).warm_up()
r.play(1.2, posture=lambda t: "upright" if t < 0.7 else "low", acc=fall())
if not r.starts:
    r.det.start_from_model(0.9)
r.play(4.5, posture="low", acc=lambda t: SIDE)
ok(outcomes.get(1, (None,))[0] == db.CONFIRMED, f"3 s countdown right after a hard fall: the jolt isn't mistaken for movement ({outcomes.get(1)})")

BED = [{"name": "Bed", "r0": 10, "c0": 2, "r1": 23, "c1": 14}]
r = Room(zones=BED).warm_up()
r.play(70, posture="lying", zone="Bed", acc=lambda t: SIDE)
ok(not r.starts and r.det.resting(), f"lying still on the marked bed for a minute: resting, no check ({r.starts})")
r = Room(zones=BED).warm_up()
r.play(2, posture="lying", zone="Bed", acc=lambda t: SIDE)
r.play(34, posture="lying", acc=lambda t: SIDE)
ok(r.starts == [], f"lying still on the floor with the AI in charge: left to the AI, even with a bed marked ({r.starts})")
r = Room().warm_up()
r.play(40, posture="lying", acc=lambda t: SIDE)
ok(not r.starts and r.det.snapshot()["lying_for"] == 0, "no beds marked, AI in charge: lying still is left to the AI, and no countdown is shown that wouldn't fire")
r = Room(rules=True).warm_up("lying")
r.play(60, imu=False, thermal=False)
ok(not r.starts and r.det.snapshot()["posture"] == "none", f"both sensors stop while someone was lying down: no alert from the stale posture ({r.starts})")
ok(not r.det.start_from_model(0.99) and not r.starts, "...and the AI can't start a check with no sensor sending")
r.play(3, posture="upright")
ok(r.det.thermal_fresh() and r.det.snapshot()["posture"] == "upright", "frames come back: watching as normal")

r = Room(rules=True, countdown=10)
flicker = rng.choice(["upright", "lying", "low", "unclear"], 8 * 180, p=[.80, .08, .07, .05])
r.play(180, posture=lambda t: str(flicker[min(len(flicker) - 1, int(t * 8))]))
ok(not r.starts, f"rules: 3 min of flickery standing, no false alarms ({r.starts})")
r = Room(rules=True).warm_up()
r.play(6, posture=lambda t: "upright" if t < 0.6 else "lying", acc=fall())
ok(r.starts and r.starts[0] == "impact rule", f"rules: a hard impact starts a check straight away ({r.starts})")


def alarm(on_duty=1, home=False):
    """A test alert that has gone off, with this many caregivers on duty (or at home)."""
    r = Room(rules=True).warm_up()
    r.det.responders, r.det.alert_everyone = (lambda: on_duty), (lambda: home)
    escalations.clear(); found.clear()
    r.det.simulate(); clock[0] += 4; r.det.tick()
    return r.det


d = alarm(on_duty=1)
ok(d.state == "confirmed" and not d.snapshot()["escalated"], "a caregiver is on duty: the alarm goes to the caregivers on duty only")
clock[0] += 119; d.check_escalation(); ok(not d.snapshot()["escalated"], "...and stays with them for the escalation time")
clock[0] += 2; d.check_escalation()
ok(d.snapshot()["escalated"] and escalations == ["Nobody responded in 2 min"], f"no response in 2 min: every caregiver is alerted ({escalations})")
d = alarm(on_duty=0)
ok(d.snapshot()["escalated"] and escalations == [D.NO_DUTY_REASON], f"nobody on duty: every caregiver is alerted straight away ({escalations})")
d = alarm(home=True)
clock[0] += 1000; d.check_escalation()
ok(d.state == "confirmed" and not d.snapshot()["escalated"] and not escalations, "at home everyone is alerted from the start: nothing to escalate")
d = alarm()
eid = d.acknowledge(by="Aina", by_id=7)
s = d.snapshot()
ok(d.state == "responding" and s["responder"] == "Aina" and s["responder_id"] == 7 and outcomes[eid][0] == db.ACKNOWLEDGED,
   "'I'm on it': the alarm stops, everyone sees who is responding, and the response is recorded")
ok(not d.start_from_model(0.99) and d.state == "responding", "while someone is with them, no new fall check starts")
d.finish(eid + 1); ok(d.state == "responding", "recording what happened for another event doesn't close this one")
d.finish(eid); ok(d.state == "idle", "recording what happened closes the alert")
d = alarm(); d.acknowledge(by="Aina")
clock[0] += D.RESPONDING_MAX_SEC - 5; d.tick(); ok(d.state == "responding", "the alert stays open while they're with them...")
clock[0] += 10; d.tick(); ok(d.state == "idle", f"...but watching starts again after {D.RESPONDING_MAX_SEC // 60} min even if nothing was recorded")
d = alarm(); eid = d.event_id; d.cancel(by="Aina")
ok(d.state == "idle" and outcomes[eid][0] == db.CANCELLED and found.get(eid) == db.FALSE_ALARM, "'It's a false alarm' before responding still works, and is recorded as a false alarm")

print(f"\n{len(FAILS)} failed" if FAILS else "\nall passed")
sys.exit(1 if FAILS else 0)
