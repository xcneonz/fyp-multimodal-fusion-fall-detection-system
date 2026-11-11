import os, sys, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from edge.wellbeing import Wellbeing

FAILS = []
def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond: FAILS.append(msg)


def at(h, m=0, day=12):
    """A local time on a fixed date, so day and night are certain."""
    return time.mktime((2026, 10, day, h, m, 0, 0, 0, -1))


class Room:
    def __init__(self, still=3, bed=20):
        self.settings = {"still_alert_hours": still, "bed_alert_min": bed}
        self.raised, self.ended, self.n = [], [], 0
        self.w = Wellbeing(lambda: self.settings, self.raise_, self.end_)

    def raise_(self, kind, since):
        self.n += 1
        self.raised.append((kind, since)); return self.n

    def end_(self, nid, how):
        self.ended.append(how)

    def play(self, t0, minutes, label="sitting", moving=False, present=True, posture="low", zone=None, step=60):
        t = t0
        while t < t0 + minutes * 60:
            self.w.tick(t, label, moving, present, posture, zone)
            t += step
        return t

    def kinds(self):
        return [k for k, _ in self.raised]


r = Room()
t = r.play(at(10), 170)
ok(r.kinds() == [], "still in the chair for 2 h 50 min: nothing yet")
r.play(t, 15)
ok(r.kinds() == ["still"], "still in the chair for 3 h: one no-movement notice")
r.play(t + 15 * 60, 60)
ok(r.kinds() == ["still"], "still for longer: no second notice")
r.play(t + 75 * 60, 2, label="walking")
ok(r.ended == ["they moved"], "they get up and walk: the notice ends by itself")

r = Room()
r.play(at(10), 240, label="away", present=False, posture="none")
ok(r.kinds() == [], "nobody in view for 4 h (out, or another room): no notice")

r = Room()
r.play(at(10), 240, moving=True)
ok(r.kinds() == [], "the worn sensor feels them moving the whole time: no notice")

r = Room()
r.play(at(13), 240, label="lying", posture="lying", zone="Bed")
ok(r.kinds() == [], "a long nap on the marked bed: no notice")

r = Room(still=0)
r.play(at(10), 300)
ok(r.kinds() == [], "no-movement check turned off: no notice")

r = Room()
r.play(at(20, 30), 240)
ok(r.kinds() == [], "still from 20:30 into the night: the daytime check doesn't run at night")

r = Room()
t = r.play(at(9), 185)
r.w.dismiss("still", t)
r.play(t, 120)
ok(r.kinds() == ["still"], "marked as checked: not raised again for another 3 hours")

r = Room()
t = r.play(at(1), 60, label="lying", posture="lying", zone="Bed")
t = r.play(t, 15, label="standing", posture="upright")
ok(r.kinds() == [], "out of bed at 2:00 for 15 min: nothing yet")
t = r.play(t, 10, label="standing", posture="upright")
ok(r.kinds() == ["bed"], "still out of bed after 20 min: one out-of-bed notice")
r.play(t, 5, label="lying", posture="lying", zone="Bed")
ok(r.ended == ["back in bed"], "back in bed: the notice ends by itself")

r = Room()
t = r.play(at(2), 30, label="lying", posture="lying", zone="Bed")
r.play(t, 30, label="sitting", posture="low", zone="Bed")
ok(r.kinds() == [], "sitting up in bed for half an hour: still in bed, no notice")

r = Room()
t = r.play(at(6, 0), 55, label="lying", posture="lying", zone="Bed")
r.play(t, 60, label="walking", posture="upright")
ok(r.kinds() == [], "up at 6:55 for the day: morning, no notice")

r = Room()
t = r.play(at(1), 30, label="lying", posture="lying", zone="Sofa")
r.play(t, 45, label="standing", posture="upright")
ok(r.kinds() == [], "a sofa isn't a bed: no out-of-bed notice")

r = Room(bed=0)
t = r.play(at(1), 30, label="lying", posture="lying", zone="Bed")
r.play(t, 60, label="standing", posture="upright")
ok(r.kinds() == [], "out-of-bed check turned off: no notice")

r = Room(bed=10)
t = r.play(at(3), 20, label="lying", posture="lying", zone="Bed")
t = r.play(t, 15, label="away", present=False, posture="none")
ok(r.kinds() == ["bed"], "got up and left the room for 15 min (10 min setting): notice")

print("\nall passed" if not FAILS else f"\n{len(FAILS)} failed")
sys.exit(1 if FAILS else 0)
