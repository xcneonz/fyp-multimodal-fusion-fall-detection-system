"""
Accounts, the care log and the activity log, stored in the same SQLite file as the events.

users   one row per person who can sign in (admin, caregiver, family)
notes   the care log: check-ins, notes, family check-in requests, notes on an incident
audit   who did what and when (sign-ins, responses to alerts, setting changes, account changes)

Passwords are never stored, only a salted hash (werkzeug, scrypt).

Forgot the admin password? From the project folder:
    python -m edge.users reset <username>
prints a new temporary password for that account.
"""
import secrets
import sys
import time

from werkzeug.security import check_password_hash, generate_password_hash

from edge.db import _conn, _lock

ROLES = ("admin", "caregiver", "family")
STAFF = ("admin", "caregiver")          # can see the live view and respond to every alert
MAX_FAILS, LOCK_SEC = 5, 300             # 5 wrong passwords locks the account for 5 minutes
MIN_PASSWORD = 8



def init():
    with _lock, _conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS users (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
            name          TEXT NOT NULL,
            role          TEXT NOT NULL,          -- admin / caregiver / family
            password_hash TEXT NOT NULL,
            phone         TEXT NOT NULL DEFAULT '',
            relationship  TEXT NOT NULL DEFAULT '', -- family: Daughter, Son... caregiver: Nurse, Helper...
            active        INTEGER NOT NULL DEFAULT 1,
            on_duty       INTEGER NOT NULL DEFAULT 0,
            must_change   INTEGER NOT NULL DEFAULT 0, -- has a temporary password
            failed        INTEGER NOT NULL DEFAULT 0,
            locked_until  REAL,
            created_ts    REAL NOT NULL,
            last_login_ts REAL
        )""")
        c.execute("""CREATE TABLE IF NOT EXISTS notes (
            id        INTEGER PRIMARY KEY AUTOINCREMENT,
            ts        REAL NOT NULL,
            user_id   INTEGER,
            author    TEXT NOT NULL,
            role      TEXT NOT NULL,
            kind      TEXT NOT NULL,              -- note / checkin / request / event
            text      TEXT NOT NULL DEFAULT '',
            event_id  INTEGER,                    -- set for notes on an incident
            done_ts   REAL,                       -- requests: when a caregiver answered
            done_by   TEXT,
            done_text TEXT
        )""")
        c.execute("""CREATE TABLE IF NOT EXISTS audit (
            id      INTEGER PRIMARY KEY AUTOINCREMENT,
            ts      REAL NOT NULL,
            user_id INTEGER,
            who     TEXT NOT NULL,
            action  TEXT NOT NULL,
            detail  TEXT NOT NULL DEFAULT ''
        )""")


# ---------------------------------------------------------------- users
PUBLIC = ("id", "username", "name", "role", "phone", "relationship", "active", "on_duty",
          "must_change", "created_ts", "last_login_ts")


def public(row):
    if row is None:
        return None
    d = {k: row[k] for k in PUBLIC}
    for k in ("active", "on_duty", "must_change"):
        d[k] = bool(d[k])
    return d


def count():
    with _lock, _conn() as c:
        return c.execute("SELECT COUNT(*) FROM users").fetchone()[0]


def get(user_id):
    with _lock, _conn() as c:
        return c.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()


def by_username(username):
    with _lock, _conn() as c:
        return c.execute("SELECT * FROM users WHERE username = ?", (username.strip(),)).fetchone()


def list_users():
    with _lock, _conn() as c:
        rows = c.execute("SELECT * FROM users ORDER BY active DESC, "
                         "CASE role WHEN 'admin' THEN 0 WHEN 'caregiver' THEN 1 ELSE 2 END, name").fetchall()
    return [public(r) for r in rows]


def check_password_rules(pw):
    if len(pw or "") < MIN_PASSWORD:
        return f"Use at least {MIN_PASSWORD} characters."
    if pw.isdigit() or pw.isalpha():
        return "Mix letters with numbers or symbols."
    return None


def create(username, name, role, password, phone="", relationship="", must_change=False):
    with _lock, _conn() as c:
        cur = c.execute(
            "INSERT INTO users (username, name, role, password_hash, phone, relationship, must_change, created_ts) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (username.strip(), name.strip(), role, generate_password_hash(password), phone.strip(),
             relationship.strip(), int(must_change), time.time()))
        return cur.lastrowid


EDITABLE = ("name", "role", "phone", "relationship", "active", "on_duty")


def update(user_id, **changes):
    clean = {k: v for k, v in changes.items() if k in EDITABLE}
    for k in ("active", "on_duty"):
        if k in clean:
            clean[k] = int(bool(clean[k]))
    if not clean:
        return
    sets = ", ".join(f"{k} = ?" for k in clean)
    with _lock, _conn() as c:
        c.execute(f"UPDATE users SET {sets} WHERE id = ?", (*clean.values(), user_id))


def set_password(user_id, password, must_change=False):
    with _lock, _conn() as c:
        c.execute("UPDATE users SET password_hash = ?, must_change = ?, failed = 0, locked_until = NULL WHERE id = ?",
                  (generate_password_hash(password), int(must_change), user_id))


def temp_password():
    """Easy to read out loud or type on a phone: e.g. 'river-4821-moss'."""
    words = ["river", "maple", "cloud", "ember", "stone", "lotus", "coral", "pine", "harbor", "orbit",
             "mango", "cedar", "delta", "willow", "comet", "sage", "amber", "fern", "tide", "moss"]
    return f"{secrets.choice(words)}-{secrets.randbelow(9000) + 1000}-{secrets.choice(words)}"


def verify(username, password):
    """Returns (user row, None) or (None, reason). Locks the account after repeated failures."""
    row = by_username(username or "")
    now = time.time()
    if row is None:
        check_password_hash(generate_password_hash("x"), password or "")   # same time either way
        return None, "Wrong username or password."
    if row["locked_until"] and row["locked_until"] > now:
        mins = max(1, round((row["locked_until"] - now) / 60))
        return None, f"Too many wrong attempts. Try again in {mins} min."
    if not check_password_hash(row["password_hash"], password or ""):
        failed = row["failed"] + 1
        locked = now + LOCK_SEC if failed >= MAX_FAILS else None
        with _lock, _conn() as c:
            c.execute("UPDATE users SET failed = ?, locked_until = ? WHERE id = ?",
                      (0 if locked else failed, locked, row["id"]))
        if locked:
            audit(row["id"], row["name"], "Account locked", "Too many wrong passwords")
            return None, f"Too many wrong attempts. Try again in {LOCK_SEC // 60} min."
        return None, "Wrong username or password."
    if not row["active"]:
        return None, "This account has been turned off. Ask the admin."
    with _lock, _conn() as c:
        c.execute("UPDATE users SET failed = 0, locked_until = NULL, last_login_ts = ? WHERE id = ?", (now, row["id"]))
    return get(row["id"]), None


def active_admins():
    with _lock, _conn() as c:
        return c.execute("SELECT COUNT(*) FROM users WHERE role = 'admin' AND active = 1").fetchone()[0]


def on_duty():
    """Caregivers currently on duty: the first people a confirmed fall goes to."""
    with _lock, _conn() as c:
        rows = c.execute("SELECT id, name, phone, relationship FROM users "
                         "WHERE role = 'caregiver' AND active = 1 AND on_duty = 1 ORDER BY name").fetchall()
    return [dict(r) for r in rows]


def contacts(role):
    with _lock, _conn() as c:
        rows = c.execute("SELECT id, name, phone, relationship, on_duty FROM users "
                         "WHERE role = ? AND active = 1 ORDER BY name", (role,)).fetchall()
    return [dict(r) for r in rows]


# ---------------------------------------------------------------- audit
def audit(user_id, who, action, detail=""):
    with _lock, _conn() as c:
        c.execute("INSERT INTO audit (ts, user_id, who, action, detail) VALUES (?, ?, ?, ?, ?)",
                  (time.time(), user_id, who, action, str(detail)[:300]))


def audit_log(limit=300):
    with _lock, _conn() as c:
        rows = c.execute("SELECT * FROM audit ORDER BY ts DESC LIMIT ?", (limit,)).fetchall()
    return [dict(r) for r in rows]


# ---------------------------------------------------------------- care log
def add_note(user, kind, text, event_id=None):
    with _lock, _conn() as c:
        cur = c.execute("INSERT INTO notes (ts, user_id, author, role, kind, text, event_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (time.time(), user["id"], user["name"], user["role"], kind, text.strip()[:600], event_id))
        return cur.lastrowid


def get_note(note_id):
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
    return dict(r) if r else None


def finish_request(note_id, user, text=""):
    with _lock, _conn() as c:
        c.execute("UPDATE notes SET done_ts = ?, done_by = ?, done_text = ? WHERE id = ? AND kind = 'request' AND done_ts IS NULL",
                  (time.time(), user["name"], text.strip()[:600], note_id))


def list_notes(limit=200, since=None):
    with _lock, _conn() as c:
        if since:
            rows = c.execute("SELECT * FROM notes WHERE ts >= ? ORDER BY ts DESC LIMIT ?", (since, limit)).fetchall()
        else:
            rows = c.execute("SELECT * FROM notes ORDER BY ts DESC LIMIT ?", (limit,)).fetchall()
    return [dict(r) for r in rows]


def notes_for_events(ids):
    if not ids:
        return {}
    with _lock, _conn() as c:
        q = ",".join("?" * len(ids))
        rows = c.execute(f"SELECT * FROM notes WHERE kind = 'event' AND event_id IN ({q}) ORDER BY ts", list(ids)).fetchall()
    out = {}
    for r in rows:
        out.setdefault(r["event_id"], []).append(dict(r))
    return out


def care_summary():
    """What the family home screen and the status bar need: who's on duty, last check-in, open requests."""
    with _lock, _conn() as c:
        last = c.execute("SELECT ts, author, text FROM notes WHERE kind = 'checkin' ORDER BY ts DESC LIMIT 1").fetchone()
        last_note = c.execute("SELECT ts, author, text, kind FROM notes WHERE kind IN ('note', 'checkin') "
                              "ORDER BY ts DESC LIMIT 1").fetchone()
        reqs = c.execute("SELECT id, ts, author, text FROM notes WHERE kind = 'request' AND done_ts IS NULL "
                         "ORDER BY ts").fetchall()
    return {"on_duty": on_duty(), "caregivers": contacts("caregiver"), "family": contacts("family"),
            "last_checkin": dict(last) if last else None,
            "last_note": dict(last_note) if last_note else None,
            "open_requests": [dict(r) for r in reqs]}


# ---------------------------------------------------------------- command line
def _main(argv):
    from edge import db
    db.init_db()
    init()
    if len(argv) == 2 and argv[0] == "reset":
        row = by_username(argv[1])
        if not row:
            print(f"No account called {argv[1]!r}.")
            return 1
        pw = temp_password()
        set_password(row["id"], pw, must_change=True)
        with _lock, _conn() as c:
            c.execute("UPDATE users SET active = 1 WHERE id = ?", (row["id"],))
        audit(None, "Command line", "Password reset", row["username"])
        print(f"Temporary password for {row['username']}: {pw}\nThey'll be asked to pick a new one after signing in.")
        return 0
    if len(argv) == 1 and argv[0] == "list":
        for u in list_users():
            print(f"{u['username']:<16} {u['role']:<10} {'active' if u['active'] else 'off':<7} {u['name']}")
        return 0
    print(__doc__)
    print("usage: python -m edge.users list | reset <username>")
    return 1


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
