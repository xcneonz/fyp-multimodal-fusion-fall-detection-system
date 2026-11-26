"""The guided setup's progress, and Ember's tips and welcome."""
import json
import time

from edge.db import _conn, _lock

HOME_STEPS = ("box", "hub", "card", "sensor", "aim", "motion", "zones", "emergency", "family", "test")
CENTRE_STEPS = ("box", "hub", "card", "sensor", "aim", "motion", "zones", "emergency", "caregivers", "escalation", "test")
ALWAYS_DONE = ("box", "hub", "card")
FIRST_WEEK = 7 * 86400


def init():
    with _lock, _conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS setup_progress (
            place       TEXT PRIMARY KEY,          -- 'hub' for the hub's own place, 'home-<id>' for a home kit
            at          TEXT NOT NULL DEFAULT '',  -- the step they're on
            done        TEXT NOT NULL DEFAULT '[]',
            skipped     TEXT NOT NULL DEFAULT '[]',
            started_ts  REAL NOT NULL,
            finished_ts REAL
        )""")
        c.execute("""CREATE TABLE IF NOT EXISTS guide_people (
            user_id     INTEGER PRIMARY KEY,
            tips        TEXT,                      -- NULL: the default for their role, else 'on' / 'off'
            seen        TEXT NOT NULL DEFAULT '[]',
            welcomed_ts REAL
        )""")


def steps(mode):
    return HOME_STEPS if mode == "home" else CENTRE_STEPS


def _key(home):
    return "hub" if home is None else f"home-{home}"


def progress(home, mode):
    """{"steps", "at", "done", "skipped", "finished"} for one place."""
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM setup_progress WHERE place = ?", (_key(home),)).fetchone()
    order = steps(mode)
    done = [s for s in (json.loads(r["done"]) if r else []) if s in order]
    done = [s for s in order if s in done or s in ALWAYS_DONE]
    skipped = [s for s in (json.loads(r["skipped"]) if r else []) if s in order and s not in done]
    if r and r["at"] in order:
        at = r["at"]
    elif not r:
        at = order[0]
    else:
        at = next((s for s in order if s not in done and s not in skipped), order[-1])
    return {"steps": list(order), "at": at, "done": done, "skipped": skipped,
            "finished": bool(r and r["finished_ts"]), "started": bool(r)}


def _save(home, mode, p, finished=None):
    with _lock, _conn() as c:
        old = c.execute("SELECT finished_ts FROM setup_progress WHERE place = ?", (_key(home),)).fetchone()
        fin = (old["finished_ts"] if old else None) if finished is None else (time.time() if finished else None)
        c.execute("INSERT OR REPLACE INTO setup_progress (place, at, done, skipped, started_ts, finished_ts) "
                  "VALUES (?, ?, ?, ?, COALESCE((SELECT started_ts FROM setup_progress WHERE place = ?), ?), ?)",
                  (_key(home), p["at"], json.dumps(p["done"]), json.dumps(p["skipped"]), _key(home), time.time(), fin))
    return progress(home, mode)


def go(home, mode, step):
    """They moved to another step (Back, Next, or picking it from Home or Help)."""
    p = progress(home, mode)
    if step not in p["steps"]:
        return None
    p["at"] = step
    return _save(home, mode, p)


def mark(home, mode, step, skipped=False, move=True):
    """Marks a step done or skipped; move=False leaves them on the step they're on."""
    p = progress(home, mode)
    if step not in p["steps"]:
        return None
    if skipped:
        if step not in p["done"] and step not in p["skipped"]:
            p["skipped"].append(step)
    else:
        if step not in p["done"]:
            p["done"].append(step)
        p["skipped"] = [s for s in p["skipped"] if s != step]
    if move:
        order = p["steps"]
        later = order[order.index(step) + 1:]
        p["at"] = next((s for s in later if s not in p["done"]), step)
    return _save(home, mode, p)


def finish(home, mode, done=True):
    return _save(home, mode, progress(home, mode), finished=done)


def _person(user_id):
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM guide_people WHERE user_id = ?", (user_id,)).fetchone()
    return {"tips": r["tips"] if r else None, "seen": json.loads(r["seen"]) if r else [],
            "welcomed": bool(r and r["welcomed_ts"])}


def _put(user_id, **kv):
    p = _person(user_id)
    p.update(kv)
    with _lock, _conn() as c:
        c.execute("INSERT OR REPLACE INTO guide_people (user_id, tips, seen, welcomed_ts) VALUES (?, ?, ?, "
                  "CASE WHEN ? THEN COALESCE((SELECT welcomed_ts FROM guide_people WHERE user_id = ?), ?) ELSE NULL END)",
                  (user_id, p["tips"], json.dumps(p["seen"]), int(p["welcomed"]), user_id, time.time()))
    return p


def tips_on(user, now=None):
    """Families: on unless they turned them off."""
    pref = _person(user["id"])["tips"]
    if pref in ("on", "off"):
        return pref == "on"
    if user["role"] in ("caregiver", "admin"):
        return (now or time.time()) - (user.get("created_ts") or 0) < FIRST_WEEK
    return True


def set_tips(user_id, on):
    """Turning tips back on (from Help) brings back the ones they'd closed."""
    return _put(user_id, tips="on" if on else "off", **({"seen": []} if on else {}))


def seen(user_id, key):
    p = _person(user_id)
    if key not in p["seen"]:
        p["seen"].append(key)
    return _put(user_id, seen=p["seen"])


def welcomed(user_id):
    return _put(user_id, welcomed=True)


def is_welcomed(user_id):
    return _person(user_id)["welcomed"]


def _kind(user, mode):
    if user["role"] != "family":
        return user["role"]
    return ("home_main" if user.get("is_primary") else "home") if mode == "home" else "family"


TIPS = {
    "monitor": {
        "at": "#hero",
        "admin": "This is the room right now. When something needs the care team, it shows here first, in colour.",
        "caregiver": "This is the room right now. A possible fall shows here first, with a countdown. If they don't get up, I alert whoever is on duty.",
        "family": "This tells you how they're doing. If the care team confirms a fall, you'll be told straight away.",
        "home_main": "This is the room right now. If they fall and don't get up, everyone in the family is alerted at once.",
        "home": "This is the room right now. If they fall and don't get up, you and the rest of the family are alerted at once.",
    },
    "events": {
        "at": "#event-filter",
        "admin": "Every possible fall is kept here, with what happened next and how fast someone came. Tests are kept apart.",
        "caregiver": "Every possible fall is kept here, with a short thermal replay. Add a note to say what you found.",
        "family": "Every possible fall is kept here, with what happened next and who checked on them.",
        "home_main": "Every possible fall is kept here, with a short thermal replay. Tests are kept apart, under Tests.",
        "home": "Every possible fall is kept here, with a short thermal replay and who responded.",
    },
    "care": {
        "at": "#feed-filter",
        "caregiver": "Write a check-in after you look in. The family sees it here, so they know how the day went.",
        "family": "The care team's check-ins and notes land here. You can ask them to look in at any time.",
    },
    "devices": {
        "at": "#dev-thermal",
        "admin": "Start here when something looks wrong. Each sensor says if it's working, and what to do if it isn't.",
        "caregiver": "Start here when something looks wrong. Each sensor says if it's working, and what to do if it isn't.",
        "home_main": "Start here when something looks wrong. Each sensor says if it's working, and what to do if it isn't.",
    },
    "users": {
        "at": "[data-invite]",
        "admin": "Invite users here. Each person gets a link and makes their own account, with the right role.",
        "home_main": "Invite the family here. Each person gets a link and makes their own account on their phone.",
    },
    "settings": {
        "at": "#set-alerts",
        "admin": "The countdown is how long they get to stand back up before the alarm. Shorter means help comes sooner.",
        "caregiver": "The countdown is how long they get to stand back up before the alarm. Shorter means help comes sooner.",
        "home_main": "The countdown is how long they get to stand back up before the alarm. Shorter means help comes sooner.",
        "family": "Choose how this phone tells you about a fall. Turn on the sound so you never miss one.",
        "home": "Turn on the sound on this phone, so a fall alert can't be missed even when it's in your pocket.",
    },
}
TIPS["settings"]["at_by_kind"] = {"family": "#set-device", "home": "#set-device"}

WELCOME = {
    "caregiver": [
        ("Go on duty", "Switch it on in your account menu when your shift starts. Falls come to you first while you're on duty."),
        ("When a fall happens", "Your phone rings. Tap “I'm on it” so the others know, go and check, then say if it was a real fall."),
        ("Keep the family close", "Write a short check-in after you look in. The family reads them in the care log."),
    ],
    "admin": [
        ("You run the centre", "Accounts, devices and settings are yours. Caregivers respond to falls, so you're never woken for one."),
        ("Bring your team in", "Invite caregivers and families from Users. Each person makes their own account."),
        ("Check the sensors", "Devices shows whether each sensor is working, and what to do when one isn't."),
    ],
    "family": [
        ("How they're doing", "Home shows how they are right now, without any picture: the sensor only sees warmth."),
        ("If they fall", "The care team checks on them first. If it's a real fall, you're told straight away."),
        ("Stay in touch", "Read the care log, or ask the caregiver on duty to look in on them."),
    ],
    "home": [
        ("How they're doing", "Home shows how they are right now, without any picture: the sensor only sees warmth."),
        ("If they fall", "Everyone in the family is alerted at once. Tap “I'm on it” so the others know you're going."),
        ("Afterwards", "Say if it was a real fall or a false alarm. It helps me get better at telling the two apart."),
    ],
}


def tip_for(user, mode, page):
    """The tip to show on this page, or None (tips off, already closed, or nothing for this page and role)."""
    t = TIPS.get(page)
    kind = _kind(user, mode)
    if not t or kind not in t or not tips_on(user):
        return None
    key = f"{page}"
    if key in _person(user["id"])["seen"]:
        return None
    return {"key": key, "text": t[kind], "at": t.get("at_by_kind", {}).get(kind, t["at"])}


def welcome_for(user, mode):
    """The first-sign-in welcome cards, or None once they've seen it."""
    kind = _kind(user, mode)
    if kind == "home_main" or is_welcomed(user["id"]):
        return None
    cards = WELCOME.get(kind)
    return [{"title": a, "text": b} for a, b in cards] if cards else None
