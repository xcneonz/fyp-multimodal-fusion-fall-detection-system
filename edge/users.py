"""Accounts, the care log and the activity log, stored in the same SQLite file as the events.

    python -m edge.users reset <username>          prints a new temporary password for that account
"""
import hashlib
import re
import secrets
import sys
import time

from werkzeug.security import check_password_hash, generate_password_hash

from edge import db as _db, guide, homes
from edge.db import _conn, _lock

ROLES = ("admin", "caregiver", "family")


CAPS = {
    "admin": {"monitor", "incidents", "manage_users", "invite", "configure", "devices", "test_alert",
              "export", "audit", "heat_sensor"},
    "caregiver": {"monitor", "incidents", "respond", "false_alarm", "duty", "care_read", "care_write",
                  "incident_notes", "invite", "heat_sensor", "room_settings", "test_alert", "devices", "location", "export_care"},
    "family_centre": {"incidents", "family_alerts", "care_read", "request_checkin"},
    "family_home": {"monitor", "incidents", "respond", "false_alarm", "heat_view", "location"},
    "family_home_primary": {"monitor", "incidents", "respond", "false_alarm", "manage_users", "invite", "configure", "location",
                            "devices", "test_alert", "export", "heat_sensor", "heat_view"},
}
DEV_CAPS = {"admin": {"research", "false_alarm"}}
INVITE_ROLES = {"admin": ("family", "caregiver", "admin"), "caregiver": ("family",), "family": ("family",)}


def caps(user, mode, dev=False):
    """The account's capabilities in this care mode; dev=True adds the developer tools."""
    if not user:
        return set()
    role = user["role"]
    if role == "family":
        key = "family_centre" if mode != "home" else ("family_home_primary" if user.get("is_primary") else "family_home")
    else:
        key = role
    return set(CAPS.get(key, ())) | (DEV_CAPS.get(role, set()) if dev else set())


def invite_roles(user, mode):
    """Which roles this account may invite (empty if it can't invite)."""
    if "invite" not in caps(user, mode):
        return ()
    return INVITE_ROLES.get(user["role"], ())
MAX_FAILS, LOCK_SEC = 5, 300
MIN_PASSWORD = 8
INVITE_DAYS = 7
CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
CODE_LEN = 8
RESET_MINUTES = 30
EMAIL_RE = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")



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
            is_primary    INTEGER NOT NULL DEFAULT 0, -- home use: the family member who set it up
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
        if "is_primary" not in {r[1] for r in c.execute("PRAGMA table_info(users)")}:
            c.execute("ALTER TABLE users ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0")
        c.execute("""CREATE TABLE IF NOT EXISTS invites (
            id           INTEGER PRIMARY KEY AUTOINCREMENT,
            code         TEXT NOT NULL UNIQUE,       -- 8 characters, shown as ABCD-EFGH
            role         TEXT NOT NULL,              -- the role the new account gets
            name         TEXT NOT NULL DEFAULT '',   -- who it's for (filled in on the join form)
            relationship TEXT NOT NULL DEFAULT '',
            created_by   INTEGER,
            created_name TEXT NOT NULL DEFAULT '',
            created_ts   REAL NOT NULL,
            expires_ts   REAL NOT NULL,
            used_by      INTEGER,                    -- the account made with it
            used_ts      REAL,
            revoked      INTEGER NOT NULL DEFAULT 0
        )""")
        c.execute("""CREATE TABLE IF NOT EXISTS audit (
            id      INTEGER PRIMARY KEY AUTOINCREMENT,
            ts      REAL NOT NULL,
            user_id INTEGER,
            who     TEXT NOT NULL,
            action  TEXT NOT NULL,
            detail  TEXT NOT NULL DEFAULT ''
        )""")
        for table in ("users", "invites", "audit"):
            if "home_id" not in {r[1] for r in c.execute(f"PRAGMA table_info({table})")}:
                c.execute(f"ALTER TABLE {table} ADD COLUMN home_id INTEGER")
        if "email" not in {r[1] for r in c.execute("PRAGMA table_info(users)")}:
            c.execute("ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT ''")
        c.execute("""CREATE TABLE IF NOT EXISTS resets (
            id         INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id    INTEGER NOT NULL,
            token_hash TEXT NOT NULL UNIQUE,          -- sha256 of the link's token, never the token itself
            created_ts REAL NOT NULL,
            expires_ts REAL NOT NULL,
            used_ts    REAL
        )""")
        c.execute("CREATE TABLE IF NOT EXISTS care_reads (user_id INTEGER PRIMARY KEY, seen_ts REAL NOT NULL)")
        for table in ("notes", "invites"):
            if "resident_id" not in {r[1] for r in c.execute(f"PRAGMA table_info({table})")}:
                c.execute(f"ALTER TABLE {table} ADD COLUMN resident_id INTEGER")
    homes.init()
    guide.init()
    from edge import alerts, residents
    alerts.init()
    residents.init()


PUBLIC = ("id", "username", "name", "role", "phone", "relationship", "active", "on_duty", "is_primary",
          "must_change", "created_ts", "last_login_ts", "home_id", "email")


def public(row):
    if row is None:
        return None
    d = {k: row[k] for k in PUBLIC}
    for k in ("active", "on_duty", "is_primary", "must_change"):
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


def by_email(email, active_only=True):
    email = (email or "").strip()
    if not email:
        return None
    with _lock, _conn() as c:
        return c.execute("SELECT * FROM users WHERE email = ? COLLATE NOCASE" + (" AND active = 1" if active_only else ""),
                         (email,)).fetchone()


def email_problem(email, user_id=None, required=False):
    """None when it's fine, else a sentence."""
    email = (email or "").strip()
    if not email:
        return "Enter your email address." if required else None
    if len(email) > 120 or not EMAIL_RE.fullmatch(email):
        return "Enter a valid email address, like name@example.com."
    other = by_email(email, active_only=False)
    if other is not None and other["id"] != user_id:
        return "Another account already uses that email."
    return None


def list_users(home=None):
    """The accounts of one place: the care centre's (home=None) or one home's."""
    with _lock, _conn() as c:
        rows = c.execute("SELECT * FROM users WHERE home_id IS ? ORDER BY active DESC, is_primary DESC, "
                         "CASE role WHEN 'admin' THEN 0 WHEN 'caregiver' THEN 1 ELSE 2 END, name", (home,)).fetchall()
    return [public(r) for r in rows]


def check_password_rules(pw):
    if len(pw or "") < MIN_PASSWORD:
        return f"Use at least {MIN_PASSWORD} characters."
    if not any(ch.isalpha() for ch in pw) or pw.isalpha():
        return "Include a letter and a number or symbol."
    return None


def create(username, name, role, password, phone="", relationship="", must_change=False, is_primary=False, home=None,
           email=""):
    with _lock, _conn() as c:
        cur = c.execute(
            "INSERT INTO users (username, name, role, password_hash, phone, relationship, must_change, is_primary, "
            "created_ts, home_id, email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (username.strip(), name.strip(), role, generate_password_hash(password), phone.strip(),
             relationship.strip(), int(must_change), int(is_primary), time.time(), home, email.strip()))
        return cur.lastrowid


EDITABLE = ("name", "role", "phone", "relationship", "active", "on_duty", "email")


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
    """Easy to read out loud or type on a phone: e.g."""
    words = ["river", "maple", "cloud", "ember", "stone", "lotus", "coral", "pine", "harbor", "orbit",
             "mango", "cedar", "delta", "willow", "comet", "sage", "amber", "fern", "tide", "moss"]
    return f"{secrets.choice(words)}-{secrets.randbelow(9000) + 1000}-{secrets.choice(words)}"


def verify(username, password):
    """Returns (user row, None) or (None, reason)."""
    row = by_username(username or "")
    if row is None and "@" in (username or ""):
        row = by_email(username, active_only=False)
    now = time.time()
    if row is None:
        check_password_hash(generate_password_hash("x"), password or "")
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
        return None, ("This account has been turned off. Ask the care centre's admin, or the family member who set "
                      "Kinemera up, to turn it back on.")
    with _lock, _conn() as c:
        c.execute("UPDATE users SET failed = 0, locked_until = NULL, last_login_ts = ? WHERE id = ?", (now, row["id"]))
    return get(row["id"]), None


def touch_login(user_id):
    with _lock, _conn() as c:
        c.execute("UPDATE users SET last_login_ts = ? WHERE id = ?", (time.time(), user_id))


def active_managers(home=None):
    """Accounts of one place that can manage users: admins, or the primary family member at home."""
    with _lock, _conn() as c:
        return c.execute("SELECT COUNT(*) FROM users WHERE active = 1 AND home_id IS ? AND (role = 'admin' OR is_primary = 1)",
                         (home,)).fetchone()[0]


def on_duty():
    """Caregivers currently on duty: the first people a confirmed fall goes to."""
    with _lock, _conn() as c:
        rows = c.execute("SELECT id, name, phone, relationship FROM users "
                         "WHERE role = 'caregiver' AND active = 1 AND on_duty = 1 AND home_id IS NULL ORDER BY name").fetchall()
    return [dict(r) for r in rows]


def contacts(role, home=None):
    with _lock, _conn() as c:
        rows = c.execute("SELECT id, name, phone, relationship, on_duty FROM users "
                         "WHERE role = ? AND active = 1 AND home_id IS ? ORDER BY is_primary DESC, name", (role, home)).fetchall()
    return [dict(r) for r in rows]


def clean_code(code):
    """'k7qm-3xpa ' -> 'K7QM3XPA'."""
    return "".join(ch for ch in str(code or "").upper() if ch.isalnum())[:CODE_LEN * 2]


def show_code(code):
    return f"{code[:4]}-{code[4:]}"


def _invite_public(row):
    d = dict(row)
    d["code_shown"] = show_code(d["code"])
    return d


def create_invite(role, by, name="", relationship="", resident_id=None):
    """by = the signed-in account dict."""
    now = time.time()
    with _lock, _conn() as c:
        for _ in range(20):
            code = "".join(secrets.choice(CODE_CHARS) for _ in range(CODE_LEN))
            if not c.execute("SELECT 1 FROM invites WHERE code = ?", (code,)).fetchone():
                break
        cur = c.execute("INSERT INTO invites (code, role, name, relationship, created_by, created_name, created_ts, "
                        "expires_ts, home_id, resident_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (code, role, name.strip()[:40], relationship.strip()[:30], by["id"], by["name"], now,
                         now + INVITE_DAYS * 86400, by.get("home_id"), resident_id))
        row = c.execute("SELECT * FROM invites WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _invite_public(row)


def find_invite(code):
    """(invite dict, None) when the code can be used, else (None, a sentence saying why)."""
    code = clean_code(code)
    if len(code) != CODE_LEN:
        return None, "Invite codes have 8 letters and numbers, like ABCD-EFGH."
    with _lock, _conn() as c:
        row = c.execute("SELECT * FROM invites WHERE code = ?", (code,)).fetchone()
    if row is None:
        return None, "That code doesn't match an invite. Check it, or ask for a new one."
    if row["revoked"]:
        return None, "This invite was cancelled. Ask for a new one."
    if row["used_ts"]:
        return None, "This invite has already been used. Each invite works once, so ask for a new one."
    if row["expires_ts"] < time.time():
        return None, "This invite has expired. Ask for a new one."
    return _invite_public(row), None


def pending_invites(created_by=None, home=None):
    """One place's invites not used, cancelled or expired yet."""
    q = "SELECT * FROM invites WHERE used_ts IS NULL AND revoked = 0 AND expires_ts > ? AND home_id IS ?"
    args = [time.time(), home]
    if created_by is not None:
        q += " AND created_by = ?"
        args.append(created_by)
    with _lock, _conn() as c:
        rows = c.execute(q + " ORDER BY created_ts DESC", args).fetchall()
    return [_invite_public(r) for r in rows]


def get_invite(invite_id):
    with _lock, _conn() as c:
        row = c.execute("SELECT * FROM invites WHERE id = ?", (invite_id,)).fetchone()
    return _invite_public(row) if row else None


def revoke_invite(invite_id):
    with _lock, _conn() as c:
        c.execute("UPDATE invites SET revoked = 1 WHERE id = ? AND used_ts IS NULL", (invite_id,))


def join(code, username, name, password, phone="", relationship="", email=""):
    """Make an account from an invite."""
    code, now = clean_code(code), time.time()
    with _lock, _conn() as c:
        inv = c.execute("SELECT * FROM invites WHERE code = ?", (code,)).fetchone()
        claimed = c.execute("UPDATE invites SET used_ts = ? WHERE code = ? AND used_ts IS NULL AND revoked = 0 "
                            "AND expires_ts > ?", (now, code, now)).rowcount
        if not inv or not claimed:
            return None, "This invite can't be used any more. Ask for a new one."
        cur = c.execute(
            "INSERT INTO users (username, name, role, password_hash, phone, relationship, created_ts, last_login_ts, home_id, "
            "email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (username.strip(), name.strip(), inv["role"], generate_password_hash(password), phone.strip(),
             (relationship or inv["relationship"]).strip()[:30], now, now, inv["home_id"], email.strip()))
        c.execute("UPDATE invites SET used_by = ? WHERE id = ?", (cur.lastrowid, inv["id"]))
        if inv["resident_id"] is not None and inv["role"] == "family":
            c.execute("INSERT OR IGNORE INTO resident_family (resident_id, user_id) VALUES (?, ?)", (inv["resident_id"], cur.lastrowid))
        return cur.lastrowid, None


def _hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def make_reset(user_id):
    """A new reset link's token for this account (any older ones stop working)."""
    token, now = secrets.token_urlsafe(32), time.time()
    with _lock, _conn() as c:
        c.execute("UPDATE resets SET used_ts = ? WHERE user_id = ? AND used_ts IS NULL", (now, user_id))
        c.execute("INSERT INTO resets (user_id, token_hash, created_ts, expires_ts) VALUES (?, ?, ?, ?)",
                  (user_id, _hash(token), now, now + RESET_MINUTES * 60))
    return token


def find_reset(token):
    """(account row, None) while the link can be used, else (None, a sentence saying why)."""
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM resets WHERE token_hash = ?", (_hash(str(token or "")),)).fetchone()
    if r is None:
        return None, "This link doesn't work. Ask for a new one."
    if r["used_ts"]:
        return None, "This link has already been used. Ask for a new one if you need to."
    if r["expires_ts"] < time.time():
        return None, f"This link has expired (they last {RESET_MINUTES} minutes). Ask for a new one."
    row = get(r["user_id"])
    if row is None or not row["active"]:
        return None, "This account has been turned off."
    return row, None


def use_reset(token, password):
    """Sets the new password and uses the link up, in one go (two tabs can't both use it)."""
    with _lock, _conn() as c:
        done = c.execute("UPDATE resets SET used_ts = ? WHERE token_hash = ? AND used_ts IS NULL AND expires_ts > ?",
                         (time.time(), _hash(str(token or "")), time.time())).rowcount
        r = c.execute("SELECT user_id FROM resets WHERE token_hash = ?", (_hash(str(token or "")),)).fetchone()
    if not done or r is None:
        return None
    set_password(r["user_id"], password)
    return r["user_id"]


def audit(user_id, who, action, detail=""):
    """Written to the log of the place it's about: the account's, or for the system, where the sensors are."""
    with _lock, _conn() as c:
        row = c.execute("SELECT home_id FROM users WHERE id = ?", (user_id,)).fetchone() if user_id else None
        c.execute("INSERT INTO audit (ts, user_id, who, action, detail, home_id) VALUES (?, ?, ?, ?, ?, ?)",
                  (time.time(), user_id, who, action, str(detail)[:300], row["home_id"] if row else _db.here["home"]))


def audit_log(limit=300, home=None):
    with _lock, _conn() as c:
        rows = c.execute("SELECT * FROM audit WHERE home_id IS ? ORDER BY ts DESC LIMIT ?", (home, limit)).fetchall()
    return [dict(r) for r in rows]


def add_note(user, kind, text, event_id=None, resident_id=None):
    if resident_id is None and user.get("home_id") is None:
        resident_id = _db.here.get("resident")
    with _lock, _conn() as c:
        cur = c.execute("INSERT INTO notes (ts, user_id, author, role, kind, text, event_id, resident_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                        (time.time(), user["id"], user["name"], user["role"], kind, text.strip()[:600], event_id, resident_id))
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


def care_seen(user_id):
    with _lock, _conn() as c:
        r = c.execute("SELECT seen_ts FROM care_reads WHERE user_id = ?", (user_id,)).fetchone()
    return r["seen_ts"] if r else 0.0


def mark_care_seen(user_id, ts=None):
    with _lock, _conn() as c:
        c.execute("INSERT INTO care_reads (user_id, seen_ts) VALUES (?, ?) "
                  "ON CONFLICT(user_id) DO UPDATE SET seen_ts = MAX(seen_ts, excluded.seen_ts)", (user_id, ts or time.time()))


def inbox(user_id):
    """What's new in the care log for one account since it last looked, and its own latest request."""
    seen = care_seen(user_id)
    with _lock, _conn() as c:
        new = c.execute("SELECT COUNT(*) FROM notes WHERE kind IN ('checkin', 'note', 'request') AND ts > ? "
                        "AND (user_id IS NULL OR user_id != ?)", (seen, user_id)).fetchone()[0]
        replies = c.execute("SELECT id, ts, text, done_ts, done_by, done_text FROM notes WHERE kind = 'request' AND user_id = ? "
                            "AND done_ts IS NOT NULL AND done_ts > ? ORDER BY done_ts DESC", (user_id, seen)).fetchall()
        waiting = c.execute("SELECT id, ts, text FROM notes WHERE kind = 'request' AND user_id = ? AND done_ts IS NULL "
                            "ORDER BY ts DESC LIMIT 1", (user_id,)).fetchone()
    return {"seen_ts": seen, "unread": new + len(replies), "reply": dict(replies[0]) if replies else None,
            "waiting": dict(waiting) if waiting else None}


def care_summary(home=None, resident_ids=None):
    """What the family home screen and the status bar need: who's on duty, last check-in, open requests."""
    if home is not None:
        return {"on_duty": [], "caregivers": [], "family": contacts("family", home), "admins": [],
                "last_checkin": None, "last_note": None, "open_requests": []}
    only, args = "", ()
    if resident_ids:
        only, args = f" AND resident_id IN ({','.join('?' * len(resident_ids))})", tuple(resident_ids)
    with _lock, _conn() as c:
        last = c.execute(f"SELECT ts, author, text FROM notes WHERE kind = 'checkin'{only} ORDER BY ts DESC LIMIT 1", args).fetchone()
        last_note = c.execute(f"SELECT ts, author, text, kind FROM notes WHERE kind IN ('note', 'checkin'){only} "
                              "ORDER BY ts DESC LIMIT 1", args).fetchone()
        reqs = c.execute(f"SELECT id, ts, author, text FROM notes WHERE kind = 'request' AND done_ts IS NULL{only} "
                         "ORDER BY ts", args).fetchall()
    return {"on_duty": on_duty(), "caregivers": contacts("caregiver"), "family": contacts("family"),
            "admins": contacts("admin"),
            "last_checkin": dict(last) if last else None,
            "last_note": dict(last_note) if last_note else None,
            "open_requests": [dict(r) for r in reqs]}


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
    if len(argv) == 2 and argv[0] == "create-admin":
        if by_username(argv[1]):
            print(f"{argv[1]!r} already exists.")
            return 1
        if count() and db.get_settings().get("care_mode") == "home":
            print("This installation is set up for home use, which has no admin. Add users from the Users page.")
            return 1
        pw = temp_password()
        create(argv[1], argv[1], "admin", pw, must_change=True)
        db.save_settings({"care_mode": "centre"})
        audit(None, "Command line", "Created an admin account", argv[1])
        print(f"Admin {argv[1]!r} created. Temporary password: {pw}\nThey'll be asked to pick a new one after signing in.")
        return 0
    if len(argv) == 1 and argv[0] == "list":
        for u in list_users():
            print(f"{u['username']:<16} {u['role']:<10} {'active' if u['active'] else 'off':<7} {u['name']}")
        return 0
    print(__doc__)
    print("usage: python -m edge.users list | reset <username> | create-admin <username>")
    return 1


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
