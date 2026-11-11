"""Families with their own kit, inside a care centre's Kinemera."""
import hmac
import json
import secrets
import time

from edge.db import _conn, _lock
from edge.kit import CODE_DIGITS, ID_CHARS, clean

OWN = ("person_name", "room_name", "verification_sec", "sensitivity", "rest_zones", "emergency_number", "address",
       "medical_info", "doctor", "still_alert_hours", "bed_alert_min", "voice_checkin")


def init():
    with _lock, _conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS homes (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            kit_id      TEXT NOT NULL UNIQUE,        -- KM-ABCD, as on the label
            setup_code  TEXT NOT NULL UNIQUE,        -- 8 digits; signs the home up once
            created_ts  REAL NOT NULL,
            created_by  TEXT NOT NULL DEFAULT '',
            claimed_ts  REAL,                        -- when the family signed up
            settings    TEXT NOT NULL DEFAULT '{}'   -- the home's own settings (OWN)
        )""")


def _public(row):
    if row is None:
        return None
    d = dict(row)
    d["settings"] = json.loads(d["settings"] or "{}")
    d["claimed"] = d["claimed_ts"] is not None
    return d


def create(by_name, kit_ids_taken=()):
    """A new home kit: a kit ID and setup code nobody else here has."""
    with _lock, _conn() as c:
        for _ in range(50):
            kit_id = "KM-" + "".join(secrets.choice(ID_CHARS) for _ in range(4))
            code = "".join(secrets.choice("0123456789") for _ in range(CODE_DIGITS))
            if kit_id in kit_ids_taken or c.execute("SELECT 1 FROM homes WHERE kit_id = ? OR setup_code = ?",
                                                    (kit_id, code)).fetchone():
                continue
            hid = c.execute("INSERT INTO homes (kit_id, setup_code, created_ts, created_by) VALUES (?, ?, ?, ?)",
                            (kit_id, code, time.time(), by_name)).lastrowid
            return _public(c.execute("SELECT * FROM homes WHERE id = ?", (hid,)).fetchone())
    raise RuntimeError("Couldn't make a new kit ID. Try again.")


def get(home_id):
    if home_id is None:
        return None
    with _lock, _conn() as c:
        return _public(c.execute("SELECT * FROM homes WHERE id = ?", (home_id,)).fetchone())


def by_code(code):
    """The home whose label has this setup code, or None."""
    code = clean(code)
    if len(code) != CODE_DIGITS or not code.isdigit():
        return None
    with _lock, _conn() as c:
        rows = c.execute("SELECT * FROM homes").fetchall()
    for r in rows:                                   # compared in constant time, like the hub's own code
        if hmac.compare_digest(code, r["setup_code"]):
            return _public(r)
    return None


def all_homes():
    with _lock, _conn() as c:
        return [_public(r) for r in c.execute("SELECT * FROM homes ORDER BY created_ts")]


def claim(home_id, settings):
    """The family signed up: the home is theirs, with the person and room they gave."""
    with _lock, _conn() as c:
        return c.execute("UPDATE homes SET claimed_ts = ?, settings = ? WHERE id = ? AND claimed_ts IS NULL",
                         (time.time(), json.dumps({k: v for k, v in settings.items() if k in OWN}), home_id)).rowcount == 1


def save_settings(home_id, changes):
    h = get(home_id)
    if h is None:
        return None
    s = {**h["settings"], **{k: v for k, v in changes.items() if k in OWN}}
    with _lock, _conn() as c:
        c.execute("UPDATE homes SET settings = ? WHERE id = ?", (json.dumps(s), home_id))
    return s


def remove(home_id):
    """Only a kit nobody has signed up with yet (a home with a family is turned off account by account)."""
    with _lock, _conn() as c:
        return c.execute("DELETE FROM homes WHERE id = ? AND claimed_ts IS NULL", (home_id,)).rowcount == 1
