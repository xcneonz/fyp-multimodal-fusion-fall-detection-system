"""A care centre's rooms and residents, who looks after whom, how serious an alert is, and the caregiver report."""
import datetime
import json
import re
import statistics
import time

from edge.db import _conn, _lock

CONDITIONS = {
    "blood_thinners": "Takes blood thinners",
    "osteoporosis": "Fragile bones (osteoporosis)",
    "high_fall_risk": "High fall risk",
    "mobility_aid": "Uses a walking aid",
    "diabetes": "Diabetic",
    "dementia": "Dementia",
    "heart": "Heart condition",
    "past_injury": "Hurt in a past fall (fracture or head injury)",
    "stroke": "Had a stroke",
}
SHORT = {"blood_thinners": "blood thinners", "osteoporosis": "fragile bones", "high_fall_risk": "high fall risk",
         "mobility_aid": "walking aid", "diabetes": "diabetic", "dementia": "dementia", "heart": "heart condition",
         "past_injury": "past fall injury", "stroke": "past stroke"}
KEYWORDS = {
    "blood_thinners": r"warfarin|blood[- ]?thinner|apixaban|rivaroxaban|clopidogrel|anticoagul",
    "osteoporosis": r"osteopor|fragile bone|brittle bone",
    "high_fall_risk": r"fall risk|falls often|unsteady|poor balance",
    "mobility_aid": r"walking aid|walker|zimmer|walking stick|\bcane\b|wheelchair",
    "diabetes": r"diabet",
    "dementia": r"dementia|alzheimer|confus",
    "heart": r"heart|cardiac|pacemaker|high blood pressure|hypertension",
    "past_injury": r"fractur|broke|broken|hip replacement|head injury",
    "stroke": r"stroke",
}
HEALTH_POINTS = {"blood_thinners": 2, "osteoporosis": 2, "past_injury": 2, "dementia": 1, "high_fall_risk": 1,
                 "stroke": 1, "heart": 1, "mobility_aid": 1, "diabetes": 1}
HEALTH_WHY = {"blood_thinners": "Takes blood thinners", "osteoporosis": "Fragile bones", "past_injury": "Hurt in a past fall",
              "dementia": "May not be able to ask for help", "high_fall_risk": "High fall risk", "stroke": "Had a stroke",
              "heart": "Heart condition", "mobility_aid": "Uses a walking aid", "diabetes": "Diabetic"}
HEALTH_CAP = 4
FIELDS = ("name", "age", "birth_date", "block", "floor", "room", "bed", "conditions", "notes")
LEVELS = ("Low", "Medium", "High")


def init():
    with _lock, _conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS residents (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            name       TEXT NOT NULL,
            age        INTEGER,
            block      TEXT NOT NULL DEFAULT '',
            floor      TEXT NOT NULL DEFAULT '',
            room       TEXT NOT NULL DEFAULT '',
            bed        TEXT NOT NULL DEFAULT '',
            conditions TEXT NOT NULL DEFAULT '[]',
            notes      TEXT NOT NULL DEFAULT '',
            active     INTEGER NOT NULL DEFAULT 1,
            created_ts REAL NOT NULL
        )""")
        c.execute("CREATE TABLE IF NOT EXISTS resident_caregivers (resident_id INTEGER NOT NULL, user_id INTEGER NOT NULL, "
                  "PRIMARY KEY (resident_id, user_id))")
        c.execute("CREATE TABLE IF NOT EXISTS resident_family (resident_id INTEGER NOT NULL, user_id INTEGER NOT NULL, "
                  "PRIMARY KEY (resident_id, user_id))")
        if "birth_date" not in {r[1] for r in c.execute("PRAGMA table_info(residents)")}:
            c.execute("ALTER TABLE residents ADD COLUMN birth_date TEXT NOT NULL DEFAULT ''")


def age_from(birth, today=None):
    try:
        b = datetime.date.fromisoformat(str(birth))
    except (TypeError, ValueError):
        return None
    t = today or datetime.date.today()
    return t.year - b.year - ((t.month, t.day) < (b.month, b.day))


def parse_birth(raw):
    """(iso date, age, None) or (None, None, what's wrong)."""
    raw = str(raw or "").strip()
    if not raw:
        return None, None, "Enter their date of birth."
    try:
        b = datetime.date.fromisoformat(raw)
    except ValueError:
        return None, None, "Enter a real date, like 14 3 1942."
    if b > datetime.date.today():
        return None, None, "The date of birth must be in the past."
    age = age_from(b.isoformat())
    if age >= 125:
        return None, None, "Check the year."
    return b.isoformat(), age, None


def _row(r, carers=None, family=None):
    d = dict(r)
    if d.get("birth_date"):
        d["age"] = age_from(d["birth_date"])
    d["conditions"] = [k for k in json.loads(d["conditions"] or "[]") if k in CONDITIONS]
    d["where"] = label(d)
    d["health"] = health_line(d)
    if carers is not None:
        d["caregivers"] = carers.get(d["id"], [])
    if family is not None:
        d["family"] = family.get(d["id"], [])
    return d


def _links(table):
    with _lock, _conn() as c:
        rows = c.execute(f"SELECT resident_id, user_id FROM {table}").fetchall()
    out = {}
    for r in rows:
        out.setdefault(r["resident_id"], []).append(r["user_id"])
    return out


def _carers():
    return _links("resident_caregivers")


def all_residents():
    with _lock, _conn() as c:
        rows = c.execute("SELECT * FROM residents WHERE active = 1 ORDER BY block, floor, room, bed, name").fetchall()
    carers, family = _carers(), _links("resident_family")
    return [_row(r, carers, family) for r in rows]


def get(resident_id):
    if resident_id is None:
        return None
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM residents WHERE id = ? AND active = 1", (resident_id,)).fetchone()
    return _row(r, _carers(), _links("resident_family")) if r else None


def assign_family(resident_id, user_ids):
    with _lock, _conn() as c:
        c.execute("DELETE FROM resident_family WHERE resident_id = ?", (resident_id,))
        c.executemany("INSERT INTO resident_family (resident_id, user_id) VALUES (?, ?)", [(resident_id, int(u)) for u in set(user_ids)])


def of_family(user_id):
    """The residents a family member belongs to (empty: not linked, so they see the centre as before)."""
    return [r["id"] for r in all_residents() if user_id in r["family"]]


def family_of(resident_id):
    r = get(resident_id)
    return r["family"] if r else []


def clean(data):
    """(fields, errors) from a form."""
    out, errors = {}, {}
    name = str(data.get("name", "")).strip()
    if not name:
        errors["name"] = "Enter the resident's name."
    out["name"] = name[:60]
    out["birth_date"], out["age"], problem = parse_birth(data.get("birth_date"))
    if problem:
        errors["birth_date"] = problem
    for k, n in (("block", 20), ("floor", 20), ("room", 20), ("bed", 20)):
        out[k] = str(data.get(k, "")).strip()[:n]
    if not out["room"]:
        errors["room"] = "Enter the room."
    out["conditions"] = json.dumps([k for k in data.get("conditions") or [] if k in CONDITIONS])
    out["notes"] = str(data.get("notes", "")).strip()[:300]
    return out, errors


def save(data, resident_id=None):
    fields, errors = clean(data)
    if errors:
        return None, errors
    with _lock, _conn() as c:
        if resident_id is None:
            resident_id = c.execute(f"INSERT INTO residents ({', '.join(fields)}, created_ts) VALUES "
                                    f"({', '.join('?' * len(fields))}, ?)", (*fields.values(), time.time())).lastrowid
        else:
            c.execute(f"UPDATE residents SET {', '.join(f'{k} = ?' for k in fields)} WHERE id = ?", (*fields.values(), resident_id))
    return get(resident_id), None


def remove(resident_id):
    with _lock, _conn() as c:
        c.execute("UPDATE residents SET active = 0 WHERE id = ?", (resident_id,))
        c.execute("DELETE FROM resident_caregivers WHERE resident_id = ?", (resident_id,))
        c.execute("DELETE FROM resident_family WHERE resident_id = ?", (resident_id,))


def assign(resident_id, user_ids):
    with _lock, _conn() as c:
        c.execute("DELETE FROM resident_caregivers WHERE resident_id = ?", (resident_id,))
        c.executemany("INSERT INTO resident_caregivers (resident_id, user_id) VALUES (?, ?)", [(resident_id, int(u)) for u in set(user_ids)])


def of_caregiver(user_id):
    return [r for r in all_residents() if user_id in r["caregivers"]]


def _part(word, value):
    v = re.sub(rf"^\s*{word}\s*", "", value or "", flags=re.I).strip()
    return f"{word.capitalize()} {v}" if v else ""


def label(r):
    """'Block B, Level 2, Room 12, Bed 1'."""
    return ", ".join(p for p in (_part("block", r.get("block")), _part("level", r.get("floor")),
                                 _part("room", r.get("room")), _part("bed", r.get("bed"))) if p)


def health_line(r):
    """'82, diabetic, blood thinners, high fall risk': short enough for the alarm screen."""
    bits = [str(r["age"])] if r.get("age") else []
    bits += [SHORT[k] for k in r.get("conditions", [])]
    return ", ".join(bits)


def spot_words(features, zones):
    """Where in the room the thermal sensor sees them: 'on the bed', 'beside the bed', 'by the left wall'."""
    if not features or not features.get("present") or not features.get("bbox"):
        return None
    r0, c0, h, w = features["bbox"]
    r1, c1 = r0 + h - 1, c0 + w - 1
    if features.get("zone"):
        return f"on the {features['zone'].lower()}"
    best = None
    for z in zones or ():
        gap = max(z["r0"] - r1, r0 - z["r1"], 0) + max(z["c0"] - c1, c0 - z["c1"], 0)
        if gap <= 4 and (best is None or gap < best[0]):
            best = (gap, z["name"])
    if best:
        return f"beside the {best[1].lower()}"
    cx = (c0 + c1) / 2 / 32
    return "by the left wall" if cx < 0.3 else "by the right wall" if cx > 0.7 else "in the middle of the room"


def conditions_in(text):
    return [k for k, rx in KEYWORDS.items() if re.search(rx, text or "", re.I)]


def profile(resident=None, settings=None):
    """Age and health conditions: the resident's in a care centre, from the emergency details at home."""
    if resident:
        return {"age": resident.get("age"), "conditions": sorted(set(resident.get("conditions", [])) | set(conditions_in(resident.get("notes"))))}
    s = settings or {}
    age = age_from(s["person_birth"]) if s.get("person_birth") else s.get("person_age")
    return {"age": int(age) if str(age or "").isdigit() else None, "conditions": conditions_in(s.get("medical_info"))}


def falls_before(resident_id, ts, days, home=None, by_place=False):
    """Real falls before ts: the resident's, or (by_place) everything at that place when nobody is named."""
    if resident_id is None and not by_place:
        return 0
    where, arg = ("resident_id = ?", resident_id) if resident_id is not None else ("home_id IS ?", home)
    with _lock, _conn() as c:
        return c.execute(f"SELECT COUNT(*) FROM events WHERE {where} AND outcome = 'fall' AND detector != 'test' "
                         "AND ts < ? AND ts >= ?", (arg, ts, ts - days * 86400)).fetchone()[0]


def history(ts, resident_id=None, home=None):
    by_place = resident_id is None
    return {d: falls_before(resident_id, ts, d, home, by_place) for d in (7, 30, 90)}


def severity(resident=None, voice=None, still=None, peak=None, falls_7=0, falls_30=0, falls_90=0):
    """Who they are sets the level (age, health, past falls); this fall moves it one step up or down.
    {"level", "score", "reasons", "factors": [{"text", "group", "weight"}]}; the score only orders alerts."""
    factors = []

    def add(group, n, why):
        factors.append({"text": why, "group": group, "weight": n})

    p = resident or {}
    age = p.get("age")
    if age and age >= 85:
        add("person", 2, f"Aged {age}")
    elif age and age >= 75:
        add("person", 1, f"Aged {age}")
    health = 0
    for k in sorted(set(p.get("conditions", [])), key=lambda k: -HEALTH_POINTS.get(k, 0)):
        n = min(HEALTH_POINTS.get(k, 0), HEALTH_CAP - health)
        add("person", n, HEALTH_WHY.get(k, CONDITIONS.get(k, k)))
        health += n
    times = lambda n: f"{n} time{'s' if n > 1 else ''}"
    if falls_7:
        add("history", 3 if falls_7 > 1 else 2, f"Fell {times(falls_7)} in the last 7 days")
    elif falls_30:
        add("history", 2 if falls_30 > 2 else 1, f"Fell {times(falls_30)} in the last 30 days")
    elif falls_90 >= 2:
        add("history", 1, f"Fell {times(falls_90)} in the last 3 months")
    base = sum(f["weight"] for f in factors)
    now = 0
    if voice == "help":
        add("fall", 2, "Asked for help")
    elif voice == "none":
        add("fall", 1, "No answer to the voice check")
    elif voice == "unclear":
        add("fall", 1, "Couldn't make out their answer")
    elif voice == "okay":
        add("fall", -1, "Said they're okay")
    if still:
        add("fall", 1, "Not moving")
    if peak is not None and peak >= 25:
        add("fall", 1, "Hard impact")
    now = sum(f["weight"] for f in factors if f["group"] == "fall")
    step = 2 if base >= 5 else 1 if base >= 2 else 0
    step += 1 if now >= 2 else -1 if now < 0 else 0
    level = LEVELS[max(0, min(2, step))]
    return {"level": level, "score": base * 2 + now, "reasons": [f["text"] for f in factors], "factors": factors}


def by_severity(alerts):
    """Who first if several fell at once: highest level, then highest score, then whoever fell first."""
    return sorted(alerts, key=lambda a: (-LEVELS.index(a["severity"]["level"]), -a["severity"]["score"], a.get("ts") or 0))


def event_severity(e, resident=None, settings=None):
    """Severity of a past event, from what was recorded with it."""
    voice = next((v["result"] for v in reversed(e.get("voice") or []) if v.get("type") != "message" and v.get("result") in
                  ("help", "okay", "none", "unclear")), None)
    still = (e.get("after_fall") or "").startswith("Not moving")
    rid = e.get("resident_id")
    h = history(e["ts"], rid, e.get("home_id"))
    return severity(profile(resident or get(rid), settings), voice, still, e.get("peak_accel"), h[7], h[30], h[90])


def report(user_id, days, everyone=False):
    """Per resident, over the last `days`: real falls, false alarms, response times, check-ins, and a summary."""
    since = time.time() - days * 86400
    people = all_residents() if everyone else of_caregiver(user_id)
    out = []
    for r in people:
        with _lock, _conn() as c:
            evs = [dict(x) for x in c.execute("SELECT * FROM events WHERE resident_id = ? AND ts >= ? AND detector != 'test'",
                                              (r["id"], since)).fetchall()]
            checkins = c.execute("SELECT COUNT(*) FROM notes WHERE kind = 'checkin' AND resident_id = ? AND ts >= ?",
                                 (r["id"], since)).fetchone()[0]
            mine = c.execute("SELECT COUNT(*) FROM notes WHERE kind = 'checkin' AND resident_id = ? AND ts >= ? AND user_id = ?",
                             (r["id"], since, user_id)).fetchone()[0]
        falls = sum(e["outcome"] == "fall" for e in evs)
        false_alarms = sum(e["outcome"] == "false_alarm" or e["status"] == "cancelled" for e in evs)
        got_up = sum(e["status"] == "recovered" for e in evs)
        times = [e["resolved_ts"] - e["ts"] for e in evs if e["status"] in ("acknowledged", "cancelled") and e["resolved_ts"]]
        out.append({"resident": {k: r[k] for k in ("id", "name", "where")}, "falls": falls, "false_alarms": false_alarms,
                    "got_up": got_up, "checkins": checkins, "my_checkins": mine,
                    "response_avg": round(statistics.mean(times)) if times else None,
                    "response_best": round(min(times)) if times else None,
                    "summary": summary(r["name"], days, falls, false_alarms, got_up, checkins, times)})
    return out


def _dur(sec):
    sec = round(sec)
    return f"{sec} seconds" if sec < 90 else f"{round(sec / 60)} minutes"


def summary(name, days, falls, false_alarms, got_up, checkins, times):
    """A few plain sentences a caregiver can read out to the family."""
    span = "this week" if days == 7 else f"in the last {days} days"
    s = [f"{name} had no falls {span}." if not falls else f"{name} had {falls} fall{'s' if falls > 1 else ''} {span}."]
    if false_alarms or got_up:
        bits = ([f"{false_alarms} false alarm{'s' if false_alarms > 1 else ''}"] if false_alarms else []) + \
               ([f"{got_up} time{'s' if got_up > 1 else ''} they got back up on their own"] if got_up else [])
        s.append(f"There {'was' if (false_alarms + got_up) == 1 else 'were'} also {' and '.join(bits)}.")
    if times:
        s.append(f"When an alert went off, someone responded in about {_dur(statistics.mean(times))} on average.")
    s.append(f"The care team checked in {checkins} time{'s' if checkins != 1 else ''}." if checkins else "There were no written check-ins.")
    return " ".join(s)
