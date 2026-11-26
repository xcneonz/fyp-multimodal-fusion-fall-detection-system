"""Which person in the thermal view wears the motion sensor: the one that moves when it does."""
from collections import deque

import numpy as np

MOVED_CELLS = 0.35
MOVED_AREA = 0.12
SAME_PERSON_CELLS = 4.0
HISTORY = 40
MIN_HISTORY = 12
MARGIN = 0.15


class Wearer:
    def __init__(self, imu_moving):
        """imu_moving() -> True / False, or None when the motion sensor isn't sending."""
        self.imu_moving = imu_moving
        self.tracks = []
        self.chosen = None

    def pick(self, people):
        imu = self.imu_moving()
        now = []
        for blob in people:
            rs, cs = np.array([p[0] for p in blob]), np.array([p[1] for p in blob])
            c, area = np.array([rs.mean(), cs.mean()]), len(blob)
            prev = min(self.tracks, key=lambda t: np.linalg.norm(t["c"] - c), default=None)
            if prev is not None and np.linalg.norm(prev["c"] - c) < SAME_PERSON_CELLS and all(prev is not t for t, _ in now):
                moved = np.linalg.norm(prev["c"] - c) > MOVED_CELLS or abs(area - prev["area"]) > MOVED_AREA * prev["area"]
                track = prev
            else:
                track, moved = {"hist": deque(maxlen=HISTORY)}, None
            track.update(c=c, area=area)
            if imu is not None and moved is not None:
                track["hist"].append(moved == imu)
            now.append((track, blob))
        self.tracks = [t for t, _ in now]

        def score(t):
            return float(np.mean(t["hist"])) if len(t["hist"]) >= MIN_HISTORY else None

        biggest = max(now, key=lambda x: len(x[1]))
        best = max(now, key=lambda x: score(x[0]) if score(x[0]) is not None else -1)
        keep = next((x for x in now if x[0] is self.chosen), None)
        pick = keep or biggest
        if score(best[0]) is not None and (score(pick[0]) is None or score(best[0]) > score(pick[0]) + MARGIN):
            pick = best
        self.chosen = pick[0]
        return pick[1]
