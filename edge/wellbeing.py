"""Wellbeing checks: the gentle alerts that aren't falls (Settings > Wellbeing checks)."""
import time

DAY = (7, 22)
BED_LEFT_SEC = 60


def hour_of(ts):
    t = time.localtime(ts)
    return t.tm_hour + t.tm_min / 60


def is_day(ts):
    return DAY[0] <= hour_of(ts) < DAY[1]


def is_bed(zone):
    return bool(zone) and "bed" in str(zone).lower()


class Wellbeing:
    def __init__(self, get_settings, raise_notice, end_notice):
        self.get = get_settings
        self.raise_notice = raise_notice
        self.end_notice = end_notice
        self.last_move = None
        self.last_bed = None
        self.open = {}

    def tick(self, now, label, moving, present, posture, zone):
        """Called once a second with the latest activity, movement and posture."""
        s = self.get()
        in_bed = is_bed(zone) and posture in ("lying", "low")
        if self.last_move is None or label in ("walking", "bending") or moving or not present or in_bed or not is_day(now):
            self.last_move = now
            self._end("still", "they moved")
        hours = s.get("still_alert_hours") or 0
        if hours and "still" not in self.open and now - self.last_move >= hours * 3600:
            self.open["still"] = self.raise_notice("still", self.last_move)
        if in_bed:
            self.last_bed = now
            self._end("bed", "back in bed")
        mins = s.get("bed_alert_min") or 0
        if (mins and self.last_bed and "bed" not in self.open and not is_day(self.last_bed) and not is_day(now)
                and now - self.last_bed >= max(mins * 60, BED_LEFT_SEC)):
            self.open["bed"] = self.raise_notice("bed", self.last_bed)

    def dismiss(self, kind, now=None):
        """Someone checked: forget this notice without raising it again straight away."""
        now = time.time() if now is None else now
        self.open.pop(kind, None)
        if kind == "still":
            self.last_move = now
        elif kind == "bed":
            self.last_bed = None

    def _end(self, kind, how):
        nid = self.open.pop(kind, None)
        if nid is not None:
            self.end_notice(nid, how)
