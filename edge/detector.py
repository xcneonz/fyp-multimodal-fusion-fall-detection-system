"""
Rule-based fall detector used until the CNN+LSTM model is trained.

    idle --impact--> verifying --(time up)--> confirmed --(acknowledge)--> idle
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

DROP_SEC = 2.5          # upright -> lying faster than this counts as a possible fall
from edge import db

MOVING_STD = 0.35        # m/s^2, above this the person counts as moving


class Detector:
    def __init__(self, get_settings):
        self.get_settings = get_settings
        self.lock = threading.Lock()
        self.mag = deque()            # (t, |a|) last ~5 s, for the baseline
        self.dyn = deque()            # (t, movement) last ~10 s
        self.last_acc_t = None
        self.last_moved_t = None
        self.posture = "none"
        self.posture_t = None
        self.lying_since = None
        self.lying_armed = True       # re-arms once the person is no longer lying
        self.last_upright_t = None
        self.paused = False           # True while recording training data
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
            if self.state == "idle" and not self.paused and enough_history and dyn.max() > threshold:
                self._start(float(dyn.max()), "impact rule")
            return dyn

    def set_posture(self, posture):
        with self.lock:
            now = time.time()
            if posture == "upright":
                self.last_upright_t = now
            if posture == "lying":
                if self.lying_since is None:
                    self.lying_since = now
                    quick_drop = self.last_upright_t is not None and now - self.last_upright_t < DROP_SEC
                    if quick_drop and self.state == "idle" and not self.paused:
                        self.lying_armed = False      # this lying spell is already being handled
                        self._start(None, "posture drop")
            elif posture != "none":           # a dropped frame shouldn't reset the timer
                self.lying_since = None
                self.lying_armed = True
            self.posture = posture
            self.posture_t = now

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
        self.state = "idle"
        self.event_id = None
        self.started = None
        self.confirmed_at = None
        self.peak = None
        self.after_fall = None
        self.is_test = False
        self.trigger = None

    def _start(self, peak, detector):
        s = self.get_settings()
        self.state = "verifying"
        self.started = time.time()
        self.peak = peak
        self.is_test = detector == "test"
        self.trigger = detector
        self.window = int(s["verification_sec"])
        self.event_id = db.log_event(s["room_name"], peak, detector)

    def simulate(self):
        with self.lock:
            if self.state == "idle":
                self._start(18.0, "test")

    def _lying_for(self):
        return time.time() - self.lying_since if self.lying_since else 0.0

    def tick(self):
        with self.lock:
            if (self.state == "idle" and not self.paused and self.lying_armed and self._lying_for() >= LYING_ALERT_SEC
                    and self.activity() != "moving"):
                self.lying_armed = False
                self._start(None, "lying rule")
                return
            if self.state != "verifying" or time.time() - self.started < self.window:
                return
            moving = self.imu_fresh() and self._recent_std(4.0) > STILLNESS_STD
            lying = self.posture == "lying"
            if self.is_test:
                after = "Not moving (test)"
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
            else:
                db.update_event(self.event_id, db.RECOVERED, after, self.posture)
                self._reset()

    def cancel(self):
        """Caregiver says false alarm (while verifying, or after confirmation)."""
        with self.lock:
            if self.state in ("verifying", "confirmed"):
                db.update_event(self.event_id, db.CANCELLED, self.after_fall or "Cancelled during the check",
                                self.posture)
                self._reset()

    def acknowledge(self):
        with self.lock:
            if self.state == "confirmed":
                db.update_event(self.event_id, db.ACKNOWLEDGED)
                self._reset()

    def snapshot(self):
        with self.lock:
            now = time.time()
            d = {"state": self.state, "is_test": self.is_test, "peak": self.peak,
                 "started": self.started, "after_fall": self.after_fall,
                 "activity": self.activity(), "posture": self.posture,
                 "last_moved": self.last_moved_t, "trigger": self.trigger,
                 "lying_for": self._lying_for() if self.lying_armed else 0.0,
                 "lying_limit": LYING_ALERT_SEC}
            if self.state == "verifying":
                d["seconds_left"] = max(0.0, self.window - (now - self.started))
                d["window"] = self.window
                d["moving_now"] = self._recent_std(2.0) > MOVING_STD
            if self.state == "confirmed":
                d["confirmed_for"] = now - self.confirmed_at
            return d
