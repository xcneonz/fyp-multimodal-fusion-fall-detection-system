"""Phone alerts: who is told about what, sent through the ntfy app so they arrive with the phone locked."""
import queue
import re
import secrets
import threading
import time

import requests

from config import NTFY_SERVER
from edge import users
from edge.db import _conn, _lock

FALL, ESCALATED, RESPONDED, REAL_FALL, CHECKIN_ASKED, CHECKIN_ANSWERED, DEVICE, SELF_TEST = (
    "fall", "escalated", "responded", "real_fall", "checkin_asked", "checkin_answered", "device", "self_test")
PRIORITY = {FALL: 5, ESCALATED: 5, SELF_TEST: 5, REAL_FALL: 4, RESPONDED: 3, CHECKIN_ASKED: 3, CHECKIN_ANSWERED: 3, DEVICE: 3}
TAGS = {FALL: ["rotating_light"], ESCALATED: ["rotating_light"], SELF_TEST: ["white_check_mark"], REAL_FALL: ["warning"],
        RESPONDED: ["runner"], CHECKIN_ASKED: ["wave"], CHECKIN_ANSWERED: ["speech_balloon"], DEVICE: ["electric_plug"]}
REPEAT_SEC = 60
REPEAT_FOR_SEC = 600
TOPIC_PREFIX = "kinemera-"
TOPIC_CHARS = "abcdefghijkmnpqrstuvwxyz23456789"


def init():
    with _lock, _conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS phone_alerts (
            user_id    INTEGER PRIMARY KEY,
            topic      TEXT NOT NULL,
            base_url   TEXT NOT NULL DEFAULT '',
            created_ts REAL NOT NULL,
            sent_ts    REAL,
            ok_ts      REAL,
            error      TEXT
        )""")
        c.execute("""CREATE TABLE IF NOT EXISTS pushes (
            id       INTEGER PRIMARY KEY AUTOINCREMENT,
            ts       REAL NOT NULL,
            event_id INTEGER,
            user_id  INTEGER NOT NULL,
            kind     TEXT NOT NULL,
            ok       INTEGER NOT NULL,
            detail   TEXT NOT NULL DEFAULT '',
            batch    TEXT NOT NULL DEFAULT ''
        )""")


def phone(user_id):
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM phone_alerts WHERE user_id = ?", (user_id,)).fetchone()
    return dict(r) if r else None


def turn_on(user_id, base_url):
    """Gives the account its own private ntfy topic (kept if it already has one)."""
    have = phone(user_id)
    with _lock, _conn() as c:
        if have:
            c.execute("UPDATE phone_alerts SET base_url = ? WHERE user_id = ?", (base_url, user_id))
        else:
            code = "".join(secrets.choice(TOPIC_CHARS) for _ in range(20))
            c.execute("INSERT INTO phone_alerts (user_id, topic, base_url, created_ts) VALUES (?, ?, ?, ?)",
                      (user_id, TOPIC_PREFIX + code, base_url, time.time()))
    return phone(user_id)


def turn_off(user_id):
    with _lock, _conn() as c:
        c.execute("DELETE FROM phone_alerts WHERE user_id = ?", (user_id,))


def _people(place):
    return [u for u in users.list_users(place) if u["active"]]


def _can(u, cap, mode):
    return cap in users.caps(u, mode)


def who(kind, place, mode, asker=None, told=()):
    """The accounts to tell, following the same rules as the alarm in the page."""
    people = _people(place)
    if kind == FALL:
        if mode == "home":
            return [u for u in people if _can(u, "respond", mode)]
        return [u for u in people if u["role"] == "caregiver" and u["on_duty"]]
    if kind == ESCALATED:
        return [u for u in people if u["role"] == "caregiver"] if mode != "home" else []
    if kind == RESPONDED:
        return [u for u in people if u["id"] in set(told)]
    if kind == REAL_FALL:
        return [u for u in people if _can(u, "family_alerts", mode)] if mode != "home" else []
    if kind == CHECKIN_ASKED:
        team = [u for u in people if u["role"] == "caregiver"]
        return [u for u in team if u["on_duty"]] or team
    if kind == CHECKIN_ANSWERED:
        return [u for u in people if u["id"] == asker]
    if kind == DEVICE:
        return [u for u in people if u["role"] == "admin" or u["is_primary"]]
    return []


TITLES = re.compile(r"^(nurse|dr\.?|doctor|mdm\.?|madam|mr\.?|mrs\.?|ms\.?|miss|mx\.?|sister|sr\.?|prof\.?|encik|puan|cik|tuan|uncle|auntie|aunty)$", re.I)


def first_name(name):
    w = (name or "").split()
    while len(w) > 1 and TITLES.match(w[0]):
        w.pop(0)
    return w[0] if w else "Someone"


def where(settings):
    """'Living Room, Sunrise Care Home': the room, and the place when it has a name."""
    return ", ".join(x for x in (settings.get("room_name") or "", settings.get("place_name") or "") if x.strip())


def words(kind, settings, test=False, by="", detail=""):
    """The title and line of a phone alert: what happened, who and where, nothing more."""
    person = (settings.get("person_name") or "").strip()
    spot = where(settings)
    them = f"{person}, {spot}" if person and spot else person or spot
    first = first_name(by)
    test_mark = "Test: " if test else ""
    if kind == FALL:
        return f"{test_mark}Fall detected" + (f": {person}" if person else ""), f"{spot}. Open Kinemera to respond."
    if kind == ESCALATED:
        return f"{test_mark}Fall, no one has responded" + (f": {person}" if person else ""), f"{spot}. Every caregiver has been alerted."
    if kind == RESPONDED:
        return (f"{test_mark}{first} marked it as a false alarm" if detail == "false_alarm" else f"{test_mark}{first} is on the way"), them
    if kind == REAL_FALL:
        return f"{test_mark}{person or 'They'} had a fall", f"{first} checked on them and is with them now."
    if kind == CHECKIN_ASKED:
        return "Check-in requested", f"{first} asked the care team to check on {person or 'them'}."
    if kind == CHECKIN_ANSWERED:
        return "The care team replied", f"{first} answered your check-in request."
    if kind == DEVICE:
        return detail or "A sensor is offline", f"{spot or 'The Kinemera hub'}. Falls may not be detected until it's back."
    return "Kinemera test", "Phone alerts are working on this phone."


def post(topic, title, message, priority, tags, click):
    """One message to the ntfy server: (ok, detail)."""
    body = {"topic": topic, "title": title, "message": message, "priority": priority, "tags": tags}
    if click:
        body["click"] = click
    try:
        r = requests.post(NTFY_SERVER, json=body, timeout=8)
    except requests.RequestException as e:
        return False, f"couldn't reach the alert service ({type(e).__name__})"
    if r.status_code >= 400:
        return False, f"the alert service said {r.status_code}"
    return True, (r.json().get("id", "") if r.headers.get("content-type", "").startswith("application/json") else "")


_q = queue.Queue()


def send(kind, people, title, message, path="", event_id=None):
    """Queues the alert for everyone listed who has phone alerts on; returns how many phones it goes to."""
    n, batch = 0, secrets.token_hex(6)
    for u in people:
        p = phone(u["id"])
        if not p:
            continue
        click = (p["base_url"].rstrip("/") + "/app" + path) if p["base_url"] else ""
        _q.put((u["id"], p["topic"], kind, title, message, click, event_id, batch))
        n += 1
    return n


def _deliver(item):
    user_id, topic, kind, title, message, click, event_id, batch = item
    ok, detail = post(topic, title, message, PRIORITY.get(kind, 3), TAGS.get(kind, []), click)
    now = time.time()
    with _lock, _conn() as c:
        c.execute("INSERT INTO pushes (ts, event_id, user_id, kind, ok, detail, batch) VALUES (?, ?, ?, ?, ?, ?, ?)",
                  (now, event_id, user_id, kind, int(ok), detail[:200], batch))
        c.execute("UPDATE phone_alerts SET sent_ts = ?, ok_ts = CASE WHEN ? THEN ? ELSE ok_ts END, error = ? WHERE user_id = ?",
                  (now, int(ok), now, None if ok else detail, user_id))
    return ok


def _worker():
    while True:
        item = _q.get()
        try:
            _deliver(item)
        except Exception:
            pass


def start():
    threading.Thread(target=_worker, daemon=True, name="phone-alerts").start()


def drain():
    """Sends everything queued now, in this thread (tests)."""
    while not _q.empty():
        _deliver(_q.get())


def for_events(ids):
    """{event id: [{"t", "kind", "phones", "ok"}]}: the phone alerts sent for each event, one line per send."""
    ids = [int(i) for i in ids]
    if not ids:
        return {}
    with _lock, _conn() as c:
        rows = c.execute(f"SELECT event_id, ts, kind, ok, batch FROM pushes WHERE event_id IN ({','.join('?' * len(ids))}) "
                         "ORDER BY event_id, ts", ids).fetchall()
    out, seen = {}, {}
    for r in rows:
        key = (r["event_id"], r["batch"] or r["ts"])
        if key in seen:
            seen[key]["phones"] += 1
            seen[key]["ok"] += r["ok"]
        else:
            seen[key] = {"t": r["ts"], "kind": r["kind"], "phones": 1, "ok": r["ok"]}
            out.setdefault(r["event_id"], []).append(seen[key])
    return out


def test(user_id, settings):
    """Sends this account a test right now: (ok, detail)."""
    p = phone(user_id)
    if not p:
        return False, "Phone alerts are off."
    title, message = words(SELF_TEST, settings)
    click = (p["base_url"].rstrip("/") + "/app#/settings") if p["base_url"] else ""
    ok = _deliver((user_id, p["topic"], SELF_TEST, title, message, click, None, secrets.token_hex(6)))
    return ok, (phone(user_id) or {}).get("error") or ""
