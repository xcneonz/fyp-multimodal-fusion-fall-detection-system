"""Local SQLite storage (data/events.db)."""
import csv
import io
import json
import sqlite3
import threading
import time

from config import DB_PATH, DEFAULT_SETTINGS as _BASE_SETTINGS, THERMAL_SOURCE

DEFAULT_SETTINGS = {
    **_BASE_SETTINGS,
    "escalate_after_sec": 120,     # no response from the caregivers on duty this long -> every caregiver is alerted
    "thermal_source": THERMAL_SOURCE,
    "detector_mode": "ai",              # "ai" = the trained model starts fall checks, "rules" = the old rules
    "ai_threshold": 0.6,                # how sure the model must be (fall probability) before a check starts
    "care_mode": "centre",
    "place_name": "",                   # the care centre's name (empty at home)
    "rest_zones": [],                   # [{"name": "Bed", "r0", "c0", "r1", "c1"}] in sensor cells
    "emergency_number": "999",
    "address": "",                      # where help should go: address, floor, how to get in
    "medical_info": "",                 # conditions, medicines, allergies
    "doctor": "",                       # their doctor or clinic, with a phone number
    "still_alert_hours": 3,             # in view but no movement for this long, during the day
    "bed_alert_min": 0,                 # out of a marked bed this long, at night
    "voice_checkin": True,              # the room speaker asks if they're okay during an alert (edge/voice.py)
    "sensors_at": None,
}
PRIVATE_SETTINGS = ("address", "medical_info", "doctor")
RETIRED_SETTINGS = ("escalate_if_no_duty",)

_lock = threading.Lock()
here = {"home": None}                  # where the sensors are right now (set by the dashboard)

VERIFYING, CONFIRMED, ACKNOWLEDGED, RECOVERED, CANCELLED, INTERRUPTED = (
    "verifying", "confirmed", "acknowledged", "recovered", "cancelled", "interrupted")
REAL_FALL, FALSE_ALARM = "fall", "false_alarm"      # what the responder found (events.outcome)


def _conn():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DB_PATH, timeout=5)
    c.row_factory = sqlite3.Row
    return c


def init_db():
    with _lock, _conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS events (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            ts          REAL NOT NULL,     -- when the possible fall was detected
            room        TEXT NOT NULL,
            event_type  TEXT NOT NULL DEFAULT 'possible_fall',
            status      TEXT NOT NULL,     -- verifying/confirmed/acknowledged/recovered/cancelled
            after_fall  TEXT,              -- what the person did during verification
            peak_accel  REAL,              -- m/s^2 away from normal at impact
            posture     TEXT,              -- thermal posture when verification ended
            confidence  REAL,              -- model confidence, NULL until a model exists
            detector    TEXT NOT NULL,     -- 'impact rule' or 'test'
            resolved_ts REAL               -- when it was confirmed / cancelled / acknowledged
        )""")
        c.execute("""CREATE TABLE IF NOT EXISTS activity (
            minute  INTEGER PRIMARY KEY,   -- unix time // 60
            level   REAL NOT NULL,         -- mean movement (m/s^2) in that minute
            samples INTEGER NOT NULL
        )""")
        c.execute("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        c.execute("CREATE TABLE IF NOT EXISTS activity_state (minute INTEGER PRIMARY KEY, state TEXT NOT NULL)")
        c.execute("""CREATE TABLE IF NOT EXISTS notices (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            ts        REAL NOT NULL,           -- when it was raised
            kind      TEXT NOT NULL,           -- still / bed (edge/wellbeing.py)
            since     REAL NOT NULL,           -- when they last moved / got out of bed
            ended_ts  REAL,                    -- when it ended
            ended_by  TEXT                     -- who checked, or what ended it ("they moved", "back in bed")
        )""")
        cols = {r[1] for r in c.execute("PRAGMA table_info(events)")}
        for col, kind in (("after_fall", "TEXT"), ("posture", "TEXT"), ("resolved_ts", "REAL"),
                          ("responder", "TEXT"), ("escalated_ts", "REAL"), ("escalate_reason", "TEXT"),
                          ("outcome", "TEXT"), ("outcome_ts", "REAL"), ("outcome_by", "TEXT"),
                          ("voice", "TEXT")):           # the voice check-in's answers and quick messages, a JSON list
            if col not in cols:
                c.execute(f"ALTER TABLE events ADD COLUMN {col} {kind}")
        for table in ("events", "notices", "activity", "activity_state"):      # the place it happened in
            if "home_id" not in {r[1] for r in c.execute(f"PRAGMA table_info({table})")}:
                c.execute(f"ALTER TABLE {table} ADD COLUMN home_id INTEGER")
        c.execute("UPDATE events SET status = ?, resolved_ts = COALESCE(resolved_ts, ts) "
                  "WHERE status IN (?, ?)", (INTERRUPTED, VERIFYING, CONFIRMED))


def get_settings():
    with _lock, _conn() as c:
        saved = {r["key"]: json.loads(r["value"]) for r in c.execute("SELECT * FROM settings")
                 if r["key"] not in RETIRED_SETTINGS}
    return {**DEFAULT_SETTINGS, **saved}


def save_settings(changes):
    clean = {k: v for k, v in changes.items() if k in DEFAULT_SETTINGS}
    with _lock, _conn() as c:
        for k, v in clean.items():
            c.execute("INSERT OR REPLACE INTO settings VALUES (?, ?)", (k, json.dumps(v)))
    return get_settings()


def log_event(room, peak_accel, detector, confidence=None):
    with _lock, _conn() as c:
        cur = c.execute(
            "INSERT INTO events (ts, room, event_type, status, peak_accel, confidence, detector, home_id) "
            "VALUES (?, ?, 'possible_fall', ?, ?, ?, ?, ?)",
            (time.time(), room, VERIFYING, peak_accel, confidence, detector, here["home"]))
        return cur.lastrowid


def update_event(event_id, status, after_fall=None, posture=None, responder=None):
    with _lock, _conn() as c:
        c.execute("UPDATE events SET status = ?, after_fall = COALESCE(?, after_fall), "
                  "posture = COALESCE(?, posture), responder = COALESCE(?, responder), resolved_ts = ? WHERE id = ?",
                  (status, after_fall, posture, responder, time.time(), event_id))


def set_outcome(event_id, outcome, by):
    """What the responder found. resolved_ts stays the response time. False if it was already recorded."""
    with _lock, _conn() as c:
        return c.execute("UPDATE events SET outcome = ?, outcome_ts = ?, outcome_by = ? WHERE id = ? AND outcome IS NULL",
                         (outcome, time.time(), by, event_id)).rowcount > 0


def add_voice(event_id, entry):
    """An answer to the voice check-in, or a responder's quick message, added to the event's list."""
    with _lock, _conn() as c:
        r = c.execute("SELECT voice FROM events WHERE id = ?", (event_id,)).fetchone()
        if r is not None:
            c.execute("UPDATE events SET voice = ? WHERE id = ?", (json.dumps(json.loads(r["voice"] or "[]") + [entry]), event_id))


def _event(r):
    """An event row as a dict, its voice check-in as a list (empty for events from before it)."""
    d = dict(r)
    d["voice"] = json.loads(d.get("voice") or "[]")
    return d


def mark_escalated(event_id, reason):
    with _lock, _conn() as c:
        c.execute("UPDATE events SET escalated_ts = ?, escalate_reason = ? WHERE id = ?", (time.time(), reason, event_id))


FILTERS = {
    "all": "1=1",
    "falls": f"(detector != 'test' AND status IN ('{CONFIRMED}', '{ACKNOWLEDGED}') AND outcome IS NOT '{FALSE_ALARM}')",
    "false_alarms": f"(detector != 'test' AND (status IN ('{RECOVERED}', '{CANCELLED}') OR outcome IS '{FALSE_ALARM}'))",
    "tests": "detector = 'test'",
}


def last_real_fall(home=None, within=12 * 3600):
    """The latest fall a responder confirmed as real in the last `within` seconds, for the family's alert."""
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM events WHERE home_id IS ? AND outcome = ? AND outcome_ts >= ? "
                      "ORDER BY outcome_ts DESC LIMIT 1", (home, REAL_FALL, time.time() - within)).fetchone()
    return _event(r) if r else None


def list_events(kind="all", limit=200, home=None):
    where = FILTERS.get(kind, FILTERS["all"])
    with _lock, _conn() as c:
        rows = c.execute(f"SELECT * FROM events WHERE {where} AND home_id IS ? ORDER BY ts DESC LIMIT ?", (home, limit))
        return [_event(r) for r in rows]


def get_event(event_id):
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
    return _event(r) if r else None


def _start_of_today():
    lt = time.localtime()
    return time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))


def today_summary(home=None):
    start = _start_of_today()
    with _lock, _conn() as c:
        falls = c.execute(f"SELECT COUNT(*) FROM events WHERE ts >= ? AND home_id IS ? AND {FILTERS['falls']}",
                          (start, home)).fetchone()[0]
        alarms = c.execute(f"SELECT COUNT(*) FROM events WHERE ts >= ? AND home_id IS ? AND {FILTERS['false_alarms']}",
                           (start, home)).fetchone()[0]
        last = c.execute(f"SELECT ts FROM events WHERE home_id IS ? AND {FILTERS['falls']} ORDER BY ts DESC LIMIT 1",
                         (home,)).fetchone()
    return {"falls": falls, "false_alarms": alarms, "last_fall": last[0] if last else None}


def events_csv(home=None):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["date", "time", "room", "status", "after_fall", "posture", "peak_accel_ms2",
                "response_seconds", "responded_by", "escalated", "checked_as", "detector"])
    for r in list_events("all", limit=100000, home=home):
        t = time.localtime(r["ts"])
        resp = round(r["resolved_ts"] - r["ts"], 1) if r["resolved_ts"] else ""
        w.writerow([time.strftime("%Y-%m-%d", t), time.strftime("%H:%M:%S", t), r["room"],
                    r["status"], r["after_fall"] or "", r["posture"] or "",
                    round(r["peak_accel"], 2) if r["peak_accel"] else "", resp, r.get("responder") or "",
                    r.get("escalate_reason") or ("yes" if r.get("escalated_ts") else ""),
                    {REAL_FALL: "real fall", FALSE_ALARM: "false alarm"}.get(r.get("outcome"), ""), r["detector"]])
    return buf.getvalue()


def week_summary(days=7, home=None):
    """The last week at a glance (Events page): falls, false alarms, how long help took, wellbeing notices."""
    start = time.time() - days * 86400
    with _lock, _conn() as c:
        falls = c.execute(f"SELECT COUNT(*) FROM events WHERE ts >= ? AND home_id IS ? AND {FILTERS['falls']}",
                          (start, home)).fetchone()[0]
        alarms = c.execute(f"SELECT COUNT(*) FROM events WHERE ts >= ? AND home_id IS ? AND {FILTERS['false_alarms']}",
                           (start, home)).fetchone()[0]
        waits = [r[0] for r in c.execute(
            f"SELECT resolved_ts - ts FROM events WHERE ts >= ? AND home_id IS ? AND status = '{ACKNOWLEDGED}' "
            "AND detector != 'test' AND resolved_ts IS NOT NULL ORDER BY 1", (start, home))]
        notices = dict(c.execute("SELECT kind, COUNT(*) FROM notices WHERE ts >= ? AND home_id IS ? GROUP BY kind",
                                 (start, home)).fetchall())
    median = waits[len(waits) // 2] if waits else None
    return {"days": days, "falls": falls, "false_alarms": alarms, "responses": len(waits),
            "median_response_sec": round(median, 1) if median is not None else None,
            "notices": {"still": notices.get("still", 0), "bed": notices.get("bed", 0)}}


def add_notice(kind, since):
    with _lock, _conn() as c:
        return c.execute("INSERT INTO notices (ts, kind, since, home_id) VALUES (?, ?, ?, ?)",
                         (time.time(), kind, since, here["home"])).lastrowid


def end_notice(notice_id, by):
    with _lock, _conn() as c:
        c.execute("UPDATE notices SET ended_ts = ?, ended_by = ? WHERE id = ? AND ended_ts IS NULL",
                  (time.time(), by, notice_id))


def get_notice(notice_id):
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM notices WHERE id = ?", (notice_id,)).fetchone()
    return dict(r) if r else None


def open_notices(home=None):
    with _lock, _conn() as c:
        return [dict(r) for r in c.execute("SELECT * FROM notices WHERE ended_ts IS NULL AND home_id IS ? ORDER BY ts",
                                           (home,))]


def list_notices(limit=100, home=None):
    with _lock, _conn() as c:
        return [dict(r) for r in c.execute("SELECT * FROM notices WHERE home_id IS ? ORDER BY ts DESC LIMIT ?",
                                           (home, limit))]


def add_activity(minute, level, samples):
    """Merge a partial minute into the stored average."""
    with _lock, _conn() as c:
        row = c.execute("SELECT level, samples FROM activity WHERE minute = ?", (minute,)).fetchone()
        if row:
            n = row["samples"] + samples
            level = (row["level"] * row["samples"] + level * samples) / n
            samples = n
        c.execute("INSERT OR REPLACE INTO activity (minute, level, samples, home_id) VALUES (?, ?, ?, ?)",
                  (minute, level, samples, here["home"]))


def set_minute_state(minute, state):
    """The activity seen most during that minute (standing, walking, ...)."""
    with _lock, _conn() as c:
        c.execute("INSERT OR REPLACE INTO activity_state (minute, state, home_id) VALUES (?, ?, ?)",
                  (minute, state, here["home"]))


def activity_today(home=None):
    """The sensors watch one place at a time, so each minute belongs to one place (home_id)."""
    start = int(_start_of_today() // 60)
    with _lock, _conn() as c:
        rows = c.execute("SELECT minute, level FROM activity WHERE minute >= ? AND home_id IS ? ORDER BY minute",
                         (start, home)).fetchall()
        states = c.execute("SELECT minute, state FROM activity_state WHERE minute >= ? AND home_id IS ? ORDER BY minute",
                           (start, home)).fetchall()
    return {"start": start * 60,
            "minutes": [[r["minute"] - start, round(r["level"], 3)] for r in rows],
            "states": [[r["minute"] - start, r["state"]] for r in states]}
