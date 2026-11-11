"""Sign-in and permissions for the dashboard."""
import secrets
from datetime import timedelta
from functools import wraps

from flask import g, jsonify, redirect, request, session

import config
from edge import users

KEY_FILE = config.DB_PATH.parent / "secret_key"
SAFE = ("GET", "HEAD", "OPTIONS")
get_mode = lambda: "centre"            # set by the dashboard: "centre" or "home" (decides family permissions)


def init_app(app):
    KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
    if not KEY_FILE.exists():
        KEY_FILE.write_text(secrets.token_hex(32))
    app.secret_key = KEY_FILE.read_text().strip()
    app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax",
                      SESSION_COOKIE_NAME="kinemera_session" + (f"_{config.SITE}" if config.SITE else ""),   # two installations on one laptop keep separate sign-ins
                      PERMANENT_SESSION_LIFETIME=timedelta(days=30))

    @app.before_request
    def _csrf():
        if request.method not in SAFE and request.path.startswith("/api/"):
            if request.headers.get("X-Requested-With") != "kinemera":
                return jsonify({"error": "Refresh the page and try again."}), 400


def current_user():
    """The signed-in account as a dict, or None."""
    if "user" not in g:
        uid = session.get("uid")
        row = users.get(uid) if uid else None
        if row is not None and (not row["active"] or session.get("pw") != row["password_hash"][-12:]):
            row = None                     # account turned off, or password changed elsewhere
        g.user = users.public(row) if row else None
        if g.user:
            mode = "home" if g.user["home_id"] else get_mode()     # a family with their own kit is always at home
            g.user["caps"] = sorted(users.caps(g.user, mode, dev=config.DEV))
            g.user["invite_roles"] = list(users.invite_roles(g.user, mode))
    return g.user


def can(u, cap):
    return bool(u) and cap in (u.get("caps") or ())


def sign_in(row, remember=False):
    session.clear()
    session["uid"] = row["id"]
    session["pw"] = row["password_hash"][-12:]   # changing the password signs out other devices
    session.permanent = bool(remember)     # not remembered: signed out when the browser closes
    g.pop("user", None)


def refresh_session(row):
    """After the user changes their own password, keep this device signed in."""
    session["pw"] = row["password_hash"][-12:]
    g.pop("user", None)


def sign_out():
    session.clear()
    g.pop("user", None)


def allow(*need):
    """API guard. allow() = any signed-in account; allow("configure") = needs that capability; allow("respond", "care_write") = needs any one of them."""
    def deco(fn):
        @wraps(fn)
        def wrapper(*a, **kw):
            u = current_user()
            if u is None:
                return jsonify({"error": "Please sign in again.", "signin": True}), 401
            if u["must_change"] and not getattr(fn, "_allow_temp", False):
                return jsonify({"error": "Choose a new password first.", "signin": True}), 403
            if need and not any(can(u, c) for c in need):
                return jsonify({"error": "Your account can't do that."}), 403
            return fn(*a, **kw)
        return wrapper
    return deco


def temp_ok(fn):
    """Lets an account with a temporary password reach this route (to change it)."""
    fn._allow_temp = True
    return fn


def page(fn):
    """Page guard: send people who aren't signed in to the sign-in page."""
    @wraps(fn)
    def wrapper(*a, **kw):
        u = current_user()
        if u is None or u["must_change"]:
            return redirect("/login")
        return fn(*a, **kw)
    return wrapper

