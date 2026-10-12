"""
Fall check state machine. A check is started by the trained model (when one is loaded) or,
as the fallback with no model, by the hand-written triggers below.

    idle --impact--> verifying --(time up)--> confirmed --(acknowledge)--> idle
                                                  |  no response in time, or no caregiver on duty:
                                                  +--> escalated (family alerted too, still "confirmed")
                         |                        +--(false alarm)--> idle
                         |--(person moving, not lying)--> recovered -> idle
                         +--(caregiver cancels)--> cancelled -> idle

Three ways in:
  - an impact on the phone
  - the thermal view going from upright to lying within a couple of seconds
    (works even when the phone isn't worn)
  - lying still on the floor for LYING_ALERT_SEC (slow collapses have no hard impact)

Impact = phone acceleration jumps far from its normal level (works whether
Phyphox includes gravity or not, because "normal" is learned from the last
few seconds). During verification it watches movement (phone) and posture
(thermal). If the phone goes silent after an impact, it confirms anyway:
missing data must never cancel a fall.
"""
import threading
import time
from collections import deque

import numpy as np

from config import IMPACT_THRESHOLDS, LYING_ALERT_SEC, STILLNESS_STD, STALE_AFTER_SEC

from edge import db

DROP_SEC = 3.5          # upright -> lying faster than this counts as a possible fall (after smoothing)
STABLE_SEC = 1.2        # a posture must hold for most of this long before it counts: one odd frame isn't a fall
STABLE_SHARE = 0.75
COOLDOWN_SEC = 15       # after a check ends, the rules wait this long before starting another one

MOVING_STD = 0.35        # m/s^2, above this the person counts as moving


class Detector:
    def __init__(self, get_settings):
        self.get_settings = get_settings
        self.lock = threading.Lock()
        self.mag = deque()            # (t, |a|) last ~5 s, for the baseline
        self.dyn = deque()            # (t, movement) last ~10 s
        self.last_acc_t = None
        self.last_moved_t = None
        self.posture = "none"         # smoothed posture (what everything else uses)
        self.raw_posture = deque()    # (t, posture) straight from each frame, last few seconds
        self.quiet_until = 0.0
        self.lying_since = None
        self.lying_armed = True       # re-arms once the person is no longer lying
        self.last_upright_t = None
        self.paused = False           # True while recording training data
        self.on_start = None          # called with (event_id, start time) when a check begins
        self.on_escalate = None       # called with (event_id, reason) when the family is brought in
        self.responders = lambda: 1   # how many caregivers are on duty (set by the dashboard)
        # When the trained model is running, it decides when a fall check starts and the
        # hand-written triggers below are switched off (they're the fallback with no model).
        self.rules_enabled = True
        self.model_fall = lambda: None    # the model's latest fall probability, or None
        self.model_threshold = lambda: 0.6
        self.minute = None
        self.minute_sum = 0.0
        self.minute_n = 0
        self._reset()

    # ------------------------------------------------------------ inputs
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
            self.last_acc_t = time.time()
            if self._recent_std(1.0) > MOVING_STD:
                self.last_moved_t = time.time()
            self._add_minute(t_end, dyn)

            enough_history = len(self.mag) > 50
            threshold = IMPACT_THRESHOLDS.get(self.get_settings()["sensitivity"], 12.0)
            if (self.rules_enabled and self.state == "idle" and not self.paused and not self.quiet()
                    and enough_history and dyn.max() > threshold):
                self._start(float(dyn.max()), "impact rule")
            return dyn

    def _stable(self, now, raw):
        """Majority vote over the last STABLE_SEC: the posture only changes once the new one
        holds for most of that time. Single-frame flips (arms out, too close) are ignored."""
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

    def quiet(self):
        return time.time() < self.quiet_until

    def set_posture(self, raw):
        with self.lock:
            now = time.time()
            posture = self._stable(now, raw)
            if posture == "upright":
                self.last_upright_t = now
            if posture == "lying":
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

    # ------------------------------------------------------------ helpers
    def _recent_std(self, seconds):
        if not self.dyn:
            return 0.0
        t_end = self.dyn[-1][0]
        vals = [d for t, d in self.dyn if t >= t_end - seconds]
        return float(np.std(vals)) if len(vals) > 5 else 0.0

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

    # ------------------------------------------------------------ state machine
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
        self.confidence = None

    def evidence(self, seconds=3.0):
        """What the sensors themselves say, independent of the model: did the phone feel a real jolt
        in the last few seconds, and is the thermal view showing someone low or on the floor?"""
        with self.lock:
            threshold = IMPACT_THRESHOLDS.get(self.get_settings()["sensitivity"], 12.0)
            t_end = self.dyn[-1][0] if self.dyn else None
            peak = max((d for t, d in self.dyn if t_end is not None and t >= t_end - seconds), default=0.0)
            jolt = self.imu_fresh() and peak >= threshold * 0.5
            low = self.posture in ("low", "lying")
            return {"jolt": bool(jolt), "low": low, "peak": round(float(peak), 1), "posture": self.posture,
                    "imu": self.imu_fresh()}

    def start_from_model(self, confidence):
        """The model is confident this is a fall: start the same check the rules would."""
        with self.lock:
            if self.state == "idle" and not self.paused and not self.quiet():
                self._start(None, "AI model", confidence)
                return True
        return False

    def _start(self, peak, detector, confidence=None):
        s = self.get_settings()
        self.state = "verifying"
        self.started = time.time()
        self.peak = peak
        self.is_test = detector == "test"
        self.trigger = detector
        self.confidence = confidence
        self.window = int(s["verification_sec"])
        self.event_id = db.log_event(s["room_name"], peak, detector, confidence)
        if self.on_start:
            self.on_start(self.event_id, self.started)

    def simulate(self):
        with self.lock:
            if self.state == "idle":
                self._start(18.0, "test")

    def _lying_for(self):
        return time.time() - self.lying_since if self.lying_since else 0.0

    def tick(self):
        with self.lock:
            if (self.rules_enabled and self.state == "idle" and not self.paused and not self.quiet() and self.lying_armed
                    and self._lying_for() >= LYING_ALERT_SEC
                    and self.activity() != "moving"):
                self.lying_armed = False
                self._start(None, "lying rule")
                return
            if self.state != "verifying" or time.time() - self.started < self.window:
                return
            moving = self.imu_fresh() and self._recent_std(4.0) > STILLNESS_STD
            lying = self.posture == "lying"
            mf = self.model_fall()
            if mf is not None:                     # the model sees more than posture alone
                lying = mf >= self.model_threshold() * 0.8
            # the camera has seen them standing for most of the last few seconds: they're up.
            # (before, a still phone or no phone at all confirmed a fall even while standing)
            on_feet = self.upright_share(4.0) >= 0.6
            if self.is_test:
                after = "Not moving (test)"
            elif on_feet:
                after = "Back on their feet"
                lying, moving = False, True
            elif not self.imu_fresh():
                after = "No motion data after the fall"
            elif moving and lying:
                after = "Moving, but still on the floor"
            elif moving:
                after = "Got up and moving"
            else:
                after = "Not moving"
            if self.is_test or not moving or lying:
                self.state, self.confirmed_at, self.after_fall = "confirmed", time.time(), after
                db.update_event(self.event_id, db.CONFIRMED, after, self.posture)
                if self.get_settings().get("escalate_if_no_duty", True) and not self.responders():
                    self._escalate("No caregiver was on duty")
            else:
                db.update_event(self.event_id, db.RECOVERED, after, self.posture)
                self._reset()

    def _escalate(self, reason):
        self.escalated_at, self.escalate_reason = time.time(), reason
        db.mark_escalated(self.event_id, reason)
        if self.on_escalate:
            self.on_escalate(self.event_id, reason)

    def check_escalation(self):
        """Bring the family in when nobody has responded in time. Called once a second."""
        with self.lock:
            if self.state != "confirmed" or self.escalated_at:
                return
            wait = int(self.get_settings().get("escalate_after_sec", 120))
            if time.time() - self.confirmed_at >= wait:
                self._escalate(f"No response in {wait // 60} min" if wait % 60 == 0 else f"No response in {wait} s")

    def cancel(self, by=None):
        """Caregiver says false alarm (while verifying, or after confirmation). Returns the event id."""
        with self.lock:
            if self.state in ("verifying", "confirmed"):
                event_id = self.event_id
                db.update_event(self.event_id, db.CANCELLED, self.after_fall or "Cancelled during the check",
                                self.posture, responder=by)
                self._reset()
                return event_id

    def acknowledge(self, by=None):
        """Someone is going to help. Returns the event id."""
        with self.lock:
            if self.state == "confirmed":
                event_id = self.event_id
                db.update_event(self.event_id, db.ACKNOWLEDGED, responder=by)
                self._reset()
                return event_id

    def snapshot(self):
        with self.lock:
            now = time.time()
            d = {"state": self.state, "is_test": self.is_test, "peak": self.peak,
                 "started": self.started, "after_fall": self.after_fall,
                 "activity": self.activity(), "posture": self.posture,
                 "last_moved": self.last_moved_t, "trigger": self.trigger, "confidence": self.confidence,
                 "lying_for": self._lying_for() if self.lying_armed else 0.0,
                 "lying_limit": LYING_ALERT_SEC}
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
            return d
