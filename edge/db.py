"""
Local SQLite storage (data/events.db). No server, nothing leaves the laptop.

events    one row per possible fall and what happened after it
activity  one row per minute with how much the person moved (for the day timeline)
settings  what the caregiver changed on the Settings page
"""
import csv
import io
import json
import sqlite3
import threading
import time

from config import DB_PATH, DEFAULT_SETTINGS as _BASE_SETTINGS, THERMAL_SOURCE

# escalation: who gets told about a confirmed fall, and when (Settings page, admin only)
DEFAULT_SETTINGS = {
    **_BASE_SETTINGS,
    "escalate_after_sec": 120,     # no response from the caregivers this long -> family is alerted too
    "escalate_if_no_duty": True,   # no caregiver on duty -> family is alerted straight away
    "thermal_source": THERMAL_SOURCE,   # webcam / mlx90640 / synthetic, switched on the Devices page
    "detector_mode": "ai",              # "ai" = the trained model starts fall checks, "rules" = the old rules
    "ai_threshold": 0.6,                # how sure the model must be (fall probability) before a check starts
}

_lock = threading.Lock()

# outcome values stored in events.status
VERIFYING, CONFIRMED, ACKNOWLEDGED, RECOVERED, CANCELLED, INTERRUPTED = (
    "verifying", "confirmed", "acknowledged", "recovered", "cancelled", "interrupted")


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
        # columns added after the first version (older databases get them here):
        # outcome details, then who responded to each alert and when the family was brought in
        cols = {r[1] for r in c.execute("PRAGMA table_info(events)")}
        for col, kind in (("after_fall", "TEXT"), ("posture", "TEXT"), ("resolved_ts", "REAL"),
                          ("responder", "TEXT"), ("escalated_ts", "REAL"), ("escalate_reason", "TEXT")):
            if col not in cols:
                c.execute(f"ALTER TABLE events ADD COLUMN {col} {kind}")
        # an alert still open from last time means monitoring stopped mid-alert;
        # say so instead of leaving it looking like it is still waiting
        c.execute("UPDATE events SET status = ?, resolved_ts = COALESCE(resolved_ts, ts) "
                  "WHERE status IN (?, ?)", (INTERRUPTED, VERIFYING, CONFIRMED))


# ---------------------------------------------------------------- settings
def get_settings():
    with _lock, _conn() as c:
        saved = {r["key"]: json.loads(r["value"]) for r in c.execute("SELECT * FROM settings")}
    return {**DEFAULT_SETTINGS, **saved}


def save_settings(changes):
    clean = {k: v for k, v in changes.items() if k in DEFAULT_SETTINGS}
    with _lock, _conn() as c:
        for k, v in clean.items():
            c.execute("INSERT OR REPLACE INTO settings VALUES (?, ?)", (k, json.dumps(v)))
    return get_settings()


# ---------------------------------------------------------------- events
def log_event(room, peak_accel, detector, confidence=None):
    with _lock, _conn() as c:
        # event_type is filled too: databases from the first dashboard version require it
        cur = c.execute(
            "INSERT INTO events (ts, room, event_type, status, peak_accel, confidence, detector) "
            "VALUES (?, ?, 'possible_fall', ?, ?, ?, ?)",
            (time.time(), room, VERIFYING, peak_accel, confidence, detector))
        return cur.lastrowid


def update_event(event_id, status, after_fall=None, posture=None, responder=None):
    with _lock, _conn() as c:
        c.execute("UPDATE events SET status = ?, after_fall = COALESCE(?, after_fall), "
                  "posture = COALESCE(?, posture), responder = COALESCE(?, responder), resolved_ts = ? WHERE id = ?",
                  (status, after_fall, posture, responder, time.time(), event_id))


def mark_escalated(event_id, reason):
    with _lock, _conn() as c:
        c.execute("UPDATE events SET escalated_ts = ?, escalate_reason = ? WHERE id = ?", (time.time(), reason, event_id))


FILTERS = {
    "all": "1=1",
    "falls": f"detector != 'test' AND status IN ('{CONFIRMED}', '{ACKNOWLEDGED}')",
    "false_alarms": f"detector != 'test' AND status IN ('{RECOVERED}', '{CANCELLED}')",
    "tests": "detector = 'test'",
}


def list_events(kind="all", limit=200):
    where = FILTERS.get(kind, FILTERS["all"])
    with _lock, _conn() as c:
        rows = c.execute(f"SELECT * FROM events WHERE {where} ORDER BY ts DESC LIMIT ?", (limit,))
        return [dict(r) for r in rows]


def _start_of_today():
    lt = time.localtime()
    return time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))


def today_summary():
    start = _start_of_today()
    with _lock, _conn() as c:
        falls = c.execute(f"SELECT COUNT(*) FROM events WHERE ts >= ? AND {FILTERS['falls']}",
                          (start,)).fetchone()[0]
        alarms = c.execute(f"SELECT COUNT(*) FROM events WHERE ts >= ? AND {FILTERS['false_alarms']}",
                           (start,)).fetchone()[0]
        last = c.execute(f"SELECT ts FROM events WHERE {FILTERS['falls']} ORDER BY ts DESC LIMIT 1"
                         ).fetchone()
    return {"falls": falls, "false_alarms": alarms, "last_fall": last[0] if last else None}


def events_csv():
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["date", "time", "room", "outcome", "after_fall", "posture", "peak_accel_ms2",
                "response_seconds", "responded_by", "family_alerted", "detector"])
    for r in list_events("all", limit=100000):
        t = time.localtime(r["ts"])
        resp = round(r["resolved_ts"] - r["ts"], 1) if r["resolved_ts"] else ""
        w.writerow([time.strftime("%Y-%m-%d", t), time.strftime("%H:%M:%S", t), r["room"],
                    r["status"], r["after_fall"] or "", r["posture"] or "",
                    round(r["peak_accel"], 2) if r["peak_accel"] else "", resp, r.get("responder") or "",
                    "yes" if r.get("escalated_ts") else "", r["detector"]])
    return buf.getvalue()


# ---------------------------------------------------------------- activity
def add_activity(minute, level, samples):
    """Merge a partial minute into the stored average."""
    with _lock, _conn() as c:
        row = c.execute("SELECT level, samples FROM activity WHERE minute = ?", (minute,)).fetchone()
        if row:
            n = row["samples"] + samples
            level = (row["level"] * row["samples"] + level * samples) / n
            samples = n
        c.execute("INSERT OR REPLACE INTO activity VALUES (?, ?, ?)", (minute, level, samples))


def set_minute_state(minute, state):
    """The activity seen most during that minute (standing, walking, ...)."""
    with _lock, _conn() as c:
        c.execute("INSERT OR REPLACE INTO activity_state VALUES (?, ?)", (minute, state))


def activity_today():
    start = int(_start_of_today() // 60)
    with _lock, _conn() as c:
        rows = c.execute("SELECT minute, level FROM activity WHERE minute >= ? ORDER BY minute",
                         (start,)).fetchall()
        states = c.execute("SELECT minute, state FROM activity_state WHERE minute >= ? ORDER BY minute",
                           (start,)).fetchall()
    return {"start": start * 60,
            "minutes": [[r["minute"] - start, round(r["level"], 3)] for r in rows],
            "states": [[r["minute"] - start, r["state"]] for r in states]}
