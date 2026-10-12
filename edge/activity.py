"""
Live activity recognition with simple rules. Used for the day timeline and as the readout
when no trained model is loaded (the AI model's guess is shown instead when it is).

Combines two views of the same moment:
  thermal  posture (upright / low / lying), and how fast the warm body moves
           across the frame (cells per second)
  phone    whether the person is moving, and whether the movement has the
           steady 1.5-2.5 Hz rhythm of walking

Output labels (a simpler set than the 14 the model knows):
  standing, walking, sitting, bending, lying, away
A new label must hold for ~1 s before it is shown, so the readout doesn't flicker.
"""
import threading
import time
from collections import Counter, deque

import numpy as np

WALK_SPEED = 1.3        # thermal cells per second that counts as walking across the room
HOLD_SEC = 1.0


class ActivityTracker:
    def __init__(self):
        self.lock = threading.Lock()
        self.track = deque()            # (t, row, col, area) of the body centroid, last 3 s
        self.acc = deque()              # (t, |a|) last 4 s, for step rhythm
        self.raw = deque()              # (t, label) unsmoothed decisions, last ~1.5 s
        self.label, self.since = "away", time.time()
        self.evidence = {}
        self.posture = "none"

    # ---------------------------------------------------------------- inputs
    def add_thermal(self, feats):
        now = time.time()
        with self.lock:
            self.posture = feats["posture"]
            if feats.get("present") and feats.get("centroid"):
                r, c = feats["centroid"]
                self.track.append((now, r, c, feats.get("area", 0)))
            while self.track and self.track[0][0] < now - 3:
                self.track.popleft()
            self._decide(now)

    def add_acc(self, ts, mags):
        with self.lock:
            self.acc.extend(zip(ts, mags))
            while self.acc and self.acc[0][0] < ts[-1] - 4:
                self.acc.popleft()

    # ---------------------------------------------------------------- features
    def thermal_speed(self):
        """Body centroid speed in cells/s over the last ~1.5 s (0 if not enough data)."""
        pts = [p for p in self.track if p[0] >= time.time() - 1.5]
        if len(pts) < 4:
            return 0.0
        t = np.array([p[0] for p in pts])
        c = np.array([p[2] for p in pts])
        r = np.array([p[1] for p in pts])
        if t[-1] - t[0] < 0.5:
            return 0.0
        # slope of a straight-line fit is robust to the frame-to-frame jitter of the blob
        vc = np.polyfit(t - t[0], c, 1)[0]
        vr = np.polyfit(t - t[0], r, 1)[0]
        return float(np.hypot(vc, vr))

    def phone_motion(self):
        """(moving, walking_rhythm, step_hz) from the last 4 s of acceleration."""
        if len(self.acc) < 150 or time.time() - self.acc[-1][0] > 3:
            return None, False, None
        t = np.array([a[0] for a in self.acc])
        m = np.array([a[1] for a in self.acc])
        m = m - m.mean()
        std = float(m.std())
        moving = std > 0.35
        if not moving:
            return False, False, None
        # resample to 50 Hz and look for a repeating step pattern (autocorrelation peak)
        grid = np.arange(t[0], t[-1], 0.02)
        x = np.interp(grid, t, m)
        x = (x - x.mean()) / (x.std() + 1e-9)
        ac = np.correlate(x, x, "full")[len(x) - 1:] / len(x)
        lo, hi = int(50 / 3.0), int(50 / 1.2)          # step period 0.33 to 0.83 s
        if hi >= len(ac):
            return moving, False, None
        lag = lo + int(np.argmax(ac[lo:hi]))
        rhythm = ac[lag] > 0.35
        return moving, bool(rhythm), round(50 / lag, 2)

    # ---------------------------------------------------------------- decision
    def _decide(self, now):
        moving, rhythm, hz = self.phone_motion()
        speed = self.thermal_speed()
        p = self.posture
        if p == "lying":
            raw = "lying"
        elif p == "low":
            raw = "bending" if (moving or speed > WALK_SPEED) else "sitting"
        elif p == "upright":
            raw = "walking" if (speed > WALK_SPEED or rhythm) else "standing"
        elif p == "unclear":   # in view but too close / cut off: keep what it was, they're clearly there
            raw = "walking" if rhythm else (self.label if self.label not in ("away", "lying") else "standing")
        else:   # not in the thermal view
            raw = "walking" if rhythm else "away"
        self.raw.append((now, raw))
        while self.raw and self.raw[0][0] < now - 1.5:
            self.raw.popleft()
        recent = [l for t, l in self.raw if t >= now - HOLD_SEC]
        top, n = Counter(recent).most_common(1)[0]
        if top != self.label and n >= 0.7 * len(recent):
            self.label, self.since = top, now
        self.evidence = {
            "posture": p, "thermal_speed": round(speed, 2),
            "phone_moving": moving, "walking_rhythm": rhythm, "step_hz": hz,
        }

    def tick(self):
        """Called once a second so the label still updates if the thermal source stops."""
        with self.lock:
            self._decide(time.time())

    def snapshot(self):
        with self.lock:
            now = time.time()
            trail = [[round(r, 1), round(c, 1)] for t, r, c, _ in self.track if t >= now - 3]
            return {"label": self.label, "for": now - self.since, "evidence": self.evidence,
                    "trail": trail}
