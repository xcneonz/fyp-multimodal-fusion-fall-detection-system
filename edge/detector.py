"""Fall check state machine."""
import threading
import time
from collections import deque

import numpy as np

from config import IMPACT_THRESHOLDS, LYING_ALERT_SEC, STILLNESS_STD, STALE_AFTER_SEC

from edge import db

DROP_SEC = 3.5          # upright -> lying faster than this counts as a possible fall (after smoothing)
STABLE_SEC = 1.2        # a posture must hold for most of this long before it counts: one odd frame isn't a fall
STABLE_SHARE = 0.75
NO_DUTY_REASON = "Nobody was on duty"
COOLDOWN_SEC = 15       # after a check ends, the rules wait this long before starting another one
RESPONDING_MAX_SEC = 600   # someone is with them: no new checks for up to this long, or until they record what happened

MOVING_STD = 0.35        # m/s^2, above this the person counts as moving
SEEN_SEC = 1.0           # the thermal sensor saw someone this recently: they're in its view
SETTLE_SEC = 1.5         # after an impact, how long to watch before deciding what it was
AFTER_FALL_SEC = 1.0     # movement in the first second after a fall is the fall itself, not getting up
TURNED_DEG = 50          # the worn sensor turned this far from how it was before: the body went down
TILTED_DEG = 25          # ...this far, after a very hard impact and then stillness: slumped down
UPRIGHT_DEG = 35         # back within this of how it faced before the fall: upright again


def _angle(a, b):
    return float(np.degrees(np.arccos(np.clip(np.dot(a, b), -1.0, 1.0))))


class Detector:
    def __init__(self, get_settings):
        self.get_settings = get_settings
        self.lock = threading.Lock()
        self.mag = deque()            # (t, |a|) last ~5 s, for the baseline
        self.dyn = deque()            # (t, movement) last ~10 s
        self.tilt = deque()           # (t, unit vector of the phone's average reading) last ~12 s: which way it faces
        self.gravity = None           # True when the phone's readings include gravity, so "down" can be found
        self.last_acc_t = None
        self.last_moved_t = None
        self.posture = "none"         # smoothed posture (what everything else uses)
        self.raw_posture = deque()    # (t, posture) straight from each frame, last few seconds
        self.seen_t = None            # last time the thermal sensor saw someone
        self.zone = None              # the marked bed or sofa they're on, if any
        self.pending = None           # an impact being looked at, model in charge: phone times of the hardest
        self.quiet_until = 0.0
        self.lying_since = None
        self.lying_armed = True       # re-arms once the person is no longer lying
        self.last_upright_t = None
        self.paused = False           # True while recording training data
        self.on_start = None          # called with (event_id, start time) when a check begins
        self.on_escalate = None       # called with (event_id, reason) when every caregiver is alerted
        self.responders = lambda: 1   # how many caregivers are on duty (set by the dashboard)
        self.alert_everyone = lambda: False   # at home there's no care team: everyone is alerted at once
        self.rules_enabled = True
        self.model_fall = lambda: None    # the model's latest fall probability, or None
        self.model_threshold = lambda: 0.6
        self.minute = None
        self.minute_sum = 0.0
        self.minute_n = 0
        self._reset()

    def add_acc(self, ts, vals):
        mags = np.linalg.norm(vals, axis=1)
        with self.lock:
            prev = np.array([m for _, m in self.mag]) if self.mag else mags
            baseline = float(np.median(prev))           # ~9.8 with gravity, ~0 without
            dyn = np.abs(mags - baseline)
            self.mag.extend(zip(ts, mags))
            self.dyn.extend(zip(ts, dyn))
            t_end = ts[-1]
            while self.mag and self.mag[0][0] < t_end - 5:
                self.mag.popleft()
            while self.dyn and self.dyn[0][0] < t_end - 10:
                self.dyn.popleft()
            self.gravity = baseline > 7
            mean = np.mean(vals, axis=0)
            if np.linalg.norm(mean) > 1e-6:
                self.tilt.append((float(t_end), mean / np.linalg.norm(mean)))
            while self.tilt and self.tilt[0][0] < t_end - 12:
                self.tilt.popleft()
            self.last_acc_t = time.time()
            if self._recent_std(1.0) > MOVING_STD:
                self.last_moved_t = time.time()
            self._add_minute(t_end, dyn)

            enough_history = len(self.mag) > 50
            peak, peak_t = float(dyn.max()), float(ts[int(np.argmax(dyn))])
            if (self.state == "idle" and not self.paused and not self.quiet()
                    and enough_history and peak > self._threshold()):
                if self.rules_enabled:
                    self._start(peak, "impact rule", fall_t=peak_t)
                elif self.pending is None:
                    self.pending = {"t": peak_t, "first": peak_t, "peak": peak}
                elif peak > self.pending["peak"] and peak_t - self.pending["first"] < 0.5:   # the same fall, a harder hit
                    self.pending.update(t=peak_t, peak=peak)
            self._check_pending()
            return dyn

    def _stable(self, now, raw):
        """Majority vote over the last STABLE_SEC: the posture only changes once the new one holds for most of that time."""
        self.raw_posture.append((now, raw))
        while self.raw_posture and self.raw_posture[0][0] < now - 5:
            self.raw_posture.popleft()
        recent = [p for t, p in self.raw_posture if t >= now - STABLE_SEC]
        if len(recent) < 4:
            return self.posture
        top = max(set(recent), key=recent.count)
        return top if recent.count(top) >= STABLE_SHARE * len(recent) else self.posture

    def upright_share(self, seconds=4.0):
        now = time.time()
        recent = [p for t, p in self.raw_posture if t >= now - seconds]
        return recent.count("upright") / len(recent) if recent else 0.0

    def _upright_between(self, t0, t1):
        recent = [p for t, p in self.raw_posture if t0 <= t <= t1]
        return recent.count("upright") / len(recent) if len(recent) >= 4 else 0.0

    def quiet(self):
        return time.time() < self.quiet_until

    def visible(self, within=SEEN_SEC):
        """The thermal sensor has seen someone in the last `within` seconds."""
        return self.seen_t is not None and time.time() - self.seen_t < within

    def resting(self):
        """Lying on a bed or sofa marked on the Devices page."""
        return self.posture == "lying" and bool(self.zone)

    def set_posture(self, raw, zone=None):
        """raw: this frame's posture. zone: the marked bed or sofa the person is on in this frame, if any."""
        with self.lock:
            now = time.time()
            if raw != "none":
                self.seen_t, self.zone = now, zone
            posture = self._stable(now, raw)
            if posture == "upright":
                self.last_upright_t = now
            if posture == "lying" and self.zone:          # resting on a bed or sofa: the floor clock doesn't run
                self.lying_since, self.lying_armed = None, True
            elif posture == "lying":
                if self.lying_since is None:
                    self.lying_since = now
                    quick_drop = self.last_upright_t is not None and now - self.last_upright_t < DROP_SEC
                    if quick_drop and self.rules_enabled and self.state == "idle" and not self.paused and not self.quiet():
                        self.lying_armed = False      # this lying spell is already being handled
                        self._start(None, "posture drop")
            elif posture != "none":           # a dropped frame shouldn't reset the timer
                self.lying_since = None
                self.lying_armed = True
            self.posture = posture

    def _threshold(self):
        return IMPACT_THRESHOLDS.get(self.get_settings()["sensitivity"], 12.0)

    def _recent_std(self, seconds):
        if not self.dyn:
            return 0.0
        t_end = self.dyn[-1][0]
        return self._std_between(t_end - seconds, t_end)

    def _std_between(self, t0, t1):
        vals = [d for t, d in self.dyn if t0 <= t <= t1]
        return float(np.std(vals)) if len(vals) > 5 else 0.0

    def _facing(self, t0, t1):
        """Which way the worn sensor pointed on average between t0 and t1 (a unit vector)."""
        if not self.gravity:
            return None
        vs = [v for t, v in self.tilt if t0 <= t <= t1]
        if len(vs) < 3:
            return None
        m = np.mean(vs, axis=0)
        n = float(np.linalg.norm(m))
        return m / n if n > 1e-6 else None

    def _add_minute(self, t, dyn):
        minute = int(t // 60)
        if self.minute is not None and minute != self.minute and self.minute_n:
            db.add_activity(self.minute, self.minute_sum / self.minute_n, self.minute_n)
            self.minute_sum, self.minute_n = 0.0, 0
        self.minute = minute
        self.minute_sum += float(dyn.sum())
        self.minute_n += len(dyn)

    def flush_activity(self):
        with self.lock:
            if self.minute is not None and self.minute_n:
                db.add_activity(self.minute, self.minute_sum / self.minute_n, self.minute_n)
                self.minute_sum, self.minute_n = 0.0, 0

    def imu_fresh(self):
        return self.last_acc_t is not None and time.time() - self.last_acc_t < STALE_AFTER_SEC

    def activity(self):
        """still / moving / unknown, from the last 2 s of phone data."""
        if not self.imu_fresh():
            return "unknown"
        return "moving" if self._recent_std(2.0) > MOVING_STD else "still"

    def _long_lie_on(self):
        """The lying-still check runs with the rules, and with the model once beds and sofas are marked."""
        return self.rules_enabled or bool(self.get_settings().get("rest_zones"))

    def _check_pending(self):
        """Once an impact has settled, decide whether it was a fall the model can't judge: one the thermal sensor didn't see, or one that ended with them lying on the floor in view."""
        p = self.pending
        if p is None:
            return
        if self.state != "idle" or self.paused or self.quiet():
            self.pending = None           # the model already started a check, or alerts are paused
            return
        last = self.dyn[-1][0] if self.dyn else p["t"]
        silent = time.time() - self.last_acc_t > 2.0             # the phone stopped sending after the impact
        if last < p["t"] + SETTLE_SEC and not silent:
            return
        self.pending = None
        if self.visible():
            on_feet = self.upright_share(1.0) >= 0.6
            if not on_feet and not self.zone and (self.posture == "lying" or self._fell(p)):
                self._start(p["peak"], "impact + posture", fall_t=p["t"])
            return
        if (silent and last < p["t"] + SETTLE_SEC) or self._fell(p):
            self._start(p["peak"], "motion sensor", fall_t=p["t"])

    def _fell(self, p):
        """Out of the thermal sensor's view the worn sensor is the only witness."""
        t = p["t"]
        before, after = self._facing(t - 2.5, t - 0.4), self._facing(t + 0.6, t + SETTLE_SEC)
        still = self._std_between(t + 0.6, t + SETTLE_SEC) < STILLNESS_STD
        if before is None or after is None:            # no gravity in the readings: can't tell which way is down
            return still
        turned = _angle(before, after)
        return turned >= TURNED_DEG or (turned >= TILTED_DEG and still and p["peak"] >= 1.5 * self._threshold())

    def _reset(self):
        if getattr(self, "state", "idle") != "idle":
            self.quiet_until = time.time() + COOLDOWN_SEC
        self.state = "idle"
        self.event_id = None
        self.started = None
        self.confirmed_at = None
        self.peak = None
        self.after_fall = None
        self.is_test = False
        self.trigger = None
        self.escalated_at = None
        self.escalate_reason = None
        self.responder = None
        self.responder_id = None
        self.responded_at = None
        self.confidence = None
        self.fall_t = None            # phone time of the fall itself, so it's never counted as getting up
        self.before = None            # which way the worn sensor faced before the fall, to see when they're up
        self.out_of_view = False      # the thermal sensor couldn't see them when the check started
        self.now = None               # what the sensors say right now, during the check and after the alarm

    def evidence(self, seconds=3.0):
        """What the sensors themselves say, independent of the model: did the phone feel a real jolt in the last few seconds, and is the thermal view showing someone low or on the floor?"""
        with self.lock:
            threshold = self._threshold()
            t_end = self.dyn[-1][0] if self.dyn else None
            peak = max((d for t, d in self.dyn if t_end is not None and t >= t_end - seconds), default=0.0)
            jolt = self.imu_fresh() and peak >= threshold * 0.5
            low = self.posture in ("low", "lying")
            return {"jolt": bool(jolt), "low": low, "peak": round(float(peak), 1), "posture": self.posture,
                    "imu": self.imu_fresh(), "visible": self.visible()}

    def start_from_model(self, confidence):
        """The model is confident this is a fall: start the same check the rules would."""
        with self.lock:
            if self.state == "idle" and not self.paused and not self.quiet():
                self._start(None, "AI model", confidence)
                return True
        return False

    def _start(self, peak, detector, confidence=None, fall_t=None):
        s = self.get_settings()
        now = time.time()
        self.state = "verifying"
        self.started = now
        self.peak = peak
        self.is_test = detector == "test"
        self.trigger = detector
        self.confidence = confidence
        self.window = int(s["verification_sec"])
        if fall_t is None:        # the model or the heat view: the fall is the hardest jolt of the last few seconds
            imu_now = self.dyn[-1][0] if self.dyn else now
            jolt, jolt_t = max(((d, t) for t, d in self.dyn if t >= imu_now - 3.0), default=(0.0, None))
            fall_t = jolt_t if jolt_t is not None and jolt >= 0.5 * self._threshold() else imu_now - 1.0
        self.fall_t = fall_t
        self.before = None if detector in ("lying rule", "test") else self._facing(fall_t - 2.5, fall_t - 0.4)
        self.out_of_view = not self.visible()
        self.now = None
        self.event_id = db.log_event(s["room_name"], peak, detector, confidence)
        if self.on_start:
            self.on_start(self.event_id, self.started)

    def simulate(self):
        with self.lock:
            if self.state == "idle":
                self._start(18.0, "test")

    def _lying_for(self):
        return time.time() - self.lying_since if self.lying_since else 0.0

    def countdown_over(self):
        """A fall check's countdown has run out."""
        return self.state == "verifying" and time.time() - self.started >= self.window

    def _read_now(self):
        """What the sensors say right now about someone who may have fallen."""
        now = time.time()
        visible = self.visible()
        on_feet = visible and self._upright_between(max(self.started, now - 4.0), now) >= 0.6
        imu = self.imu_fresh()
        imu_last = self.dyn[-1][0] if self.dyn else None
        moving = imu and self._std_between(max(self.fall_t + AFTER_FALL_SEC, imu_last - 2.5), imu_last) > STILLNESS_STD
        facing = self._facing(imu_last - 1.5, imu_last) if imu else None
        upright_again = None if facing is None or self.before is None else _angle(self.before, facing) < UPRIGHT_DEG
        lying = False
        if visible:
            lying = self.posture == "lying" and not self.zone
            mf = self.model_fall()
            if mf is not None:                     # the model sees more than posture alone
                lying = mf >= self.model_threshold() * 0.8
        down = lying or upright_again is False     # the camera sees them on the floor, or the body is still turned over
        up = on_feet or (not visible and moving and upright_again is True)
        where = "" if visible else ", out of view"
        if up:
            word = "Back on their feet" if on_feet else "Up and moving, out of view"
        elif not imu:
            word = ("On the floor" if down else "No motion data") + where
        elif down:
            word = ("On the floor, moving" if moving else "On the floor, not moving") + where
        else:
            word = ("Moving" if moving else "Not moving") + where
        if self.is_test:                           # nobody fell: say what the sensors see, without "back"
            word = word.replace("Back on their feet", "On their feet") + " (test)"
        return {"up": bool(up), "down": bool(down), "moving": bool(moving), "visible": visible, "imu": imu, "word": word}

    def tick(self):
        with self.lock:
            self._check_pending()                  # the phone may have gone quiet after an impact
            if (self._long_lie_on() and self.state == "idle" and not self.paused and not self.quiet() and self.lying_armed
                    and self._lying_for() >= LYING_ALERT_SEC
                    and self.activity() != "moving"):
                self.lying_armed = False
                self._start(None, "lying rule")
                return
            if self.state in ("verifying", "confirmed", "responding"):
                self.now = self._read_now()        # keeps going after the alarm, for whoever responds
            if self.state == "responding" and time.time() - self.responded_at >= RESPONDING_MAX_SEC:
                self._reset()                      # watching again; the responder can still record what happened
                return
            if self.state != "verifying" or time.time() - self.started < self.window:
                return
            n = self.now
            if self.is_test:
                after, fell = "Not moving (test)", True
            elif n["up"]:
                after, fell = ("Back on their feet" if n["visible"] else "Got up and moving"), False
            elif not n["imu"]:
                after, fell = "No motion data after the fall", True
            elif n["moving"] and not n["down"]:   # moving and nothing says they're still down
                after, fell = "Got up and moving", False
            else:
                after, fell = ("Moving, but still on the floor" if n["moving"] else "Not moving"), True
            if not n["visible"] and not self.is_test:
                after += ", out of the thermal sensor's view"
            if fell:
                self.state, self.confirmed_at, self.after_fall = "confirmed", time.time(), after
                db.update_event(self.event_id, db.CONFIRMED, after, self.posture)
                if not self.alert_everyone() and not self.responders():
                    self._escalate(NO_DUTY_REASON)
            else:
                db.update_event(self.event_id, db.RECOVERED, after, self.posture)
                self._reset()

    def _escalate(self, reason):
        self.escalated_at, self.escalate_reason = time.time(), reason
        db.mark_escalated(self.event_id, reason)
        if self.on_escalate:
            self.on_escalate(self.event_id, reason)

    def check_escalation(self):
        """Alert every caregiver when nobody on duty has responded in time. At home everyone is alerted from the start."""
        with self.lock:
            if self.state != "confirmed" or self.escalated_at or self.alert_everyone():
                return
            wait = int(self.get_settings().get("escalate_after_sec", 120))
            if time.time() - self.confirmed_at >= wait:
                self._escalate(f"Nobody responded in {wait // 60} min" if wait % 60 == 0 else f"Nobody responded in {wait} s")

    def cancel(self, by=None):
        """Caregiver says false alarm (while verifying, or after confirmation)."""
        with self.lock:
            if self.state in ("verifying", "confirmed"):
                event_id = self.event_id
                db.update_event(self.event_id, db.CANCELLED, self.after_fall or "Cancelled during the check",
                                self.posture, responder=by)
                db.set_outcome(event_id, db.FALSE_ALARM, by)
                self._reset()
                return event_id

    def acknowledge(self, by=None, by_id=None):
        """Someone is going to help: the alarm stops, and it stays open until they record what they found."""
        with self.lock:
            if self.state == "confirmed":
                db.update_event(self.event_id, db.ACKNOWLEDGED, responder=by)
                self.state, self.responder, self.responder_id, self.responded_at = "responding", by, by_id, time.time()
                return self.event_id

    def finish(self, event_id):
        """The responder recorded what they found: the alert is closed."""
        with self.lock:
            if self.state == "responding" and self.event_id == event_id:
                self._reset()

    def snapshot(self):
        with self.lock:
            now = time.time()
            long_lie = self._long_lie_on()
            d = {"state": self.state, "is_test": self.is_test, "peak": self.peak,
                 "started": self.started, "after_fall": self.after_fall,
                 "activity": self.activity(), "posture": self.posture,
                 "last_moved": self.last_moved_t, "trigger": self.trigger, "confidence": self.confidence,
                 "view": "in" if self.visible() else "out", "zone": self.zone if self.posture == "lying" else None,
                 "long_lie": long_lie,
                 "lying_for": self._lying_for() if self.lying_armed and long_lie else 0.0,
                 "lying_limit": LYING_ALERT_SEC}
            if self.state in ("verifying", "confirmed", "responding"):
                d["out_of_view"] = self.out_of_view
                d["now"] = self.now
            if self.state == "verifying":
                d["seconds_left"] = max(0.0, self.window - (now - self.started))
                d["window"] = self.window
                d["moving_now"] = self._recent_std(2.0) > MOVING_STD
            if self.state == "confirmed":
                d["confirmed_for"] = now - self.confirmed_at
                d["event_id"] = self.event_id
                d["escalated"] = self.escalated_at is not None
                d["escalate_reason"] = self.escalate_reason
                d["escalated_for"] = now - self.escalated_at if self.escalated_at else None
                wait = int(self.get_settings().get("escalate_after_sec", 120))
                d["escalate_in"] = None if self.escalated_at else max(0.0, wait - (now - self.confirmed_at))
                d["escalate_after"] = wait
            if self.state == "responding":
                d["event_id"] = self.event_id
                d["after_fall"] = self.after_fall
                d["responder"] = self.responder
                d["responder_id"] = self.responder_id
                d["responding_for"] = now - self.responded_at
                d["escalated"] = self.escalated_at is not None
            return d
