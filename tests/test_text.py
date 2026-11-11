"""Checks on the pages' own code and wording that need no browser: requests only the right accounts make, and words
that must never reach the people using Kinemera. python tests/test_text.py"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC, TEMPLATES = ROOT / "dashboard" / "static", ROOT / "dashboard" / "templates"
APP_JS = (STATIC / "app.js").read_text(encoding="utf-8")
FAILS = []


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        FAILS.append(msg)


calls = [ln for ln in APP_JS.splitlines() if re.search(r"\bfillTeach\(", ln) and "function fillTeach" not in ln]
ok(calls and all('can("research")' in ln or "inc-save" in ln or "fillTeach(E.rows" in ln for ln in calls),
   "Events only asks for the training labels when the developer tools are on (no 403 for everyone else)")

PAGES = {p.name: p.read_text(encoding="utf-8") for p in [*(STATIC / n for n in ("app.js", "guide.js", "gate.js")),
                                                         *(TEMPLATES / n for n in ("index.html", "login.html"))]}
APP_PY = (ROOT / "dashboard" / "app.py").read_text(encoding="utf-8")


def strings(src):
    """The quoted text in a file (what people can read), not its code."""
    return re.findall(r'"([^"\n]*)"|`([^`]*)`|>([^<>{}\n]+)<', src)


def said(src):
    return " ".join(x for t in strings(src) for x in t if x)


for name, src in PAGES.items():
    words = re.sub(r"simulate_fall|voice_simulate|Simulate: ", "", said(src))   # event names, and the voice check-in's --dev-only test buttons
    ok(not re.search(r"[Ss]imulat", words), f"{name}: never says simulated (test readings are called test data)")
    ok(not re.search(r"\b(she|her|he|him|his)\b", words, re.I), f"{name}: no he or she for the person being looked after")
ok(not re.search(r"\b(she|her)\b", " ".join(x for t in strings(APP_PY) for x in t if x)), "app.py: no he or she in what the hub writes")
ok(re.search(r"\btest: \(al\) => `Test alert sent at", APP_JS), "a test alert's countdown says it's a test, not an impact")
ok("Camera saw" not in APP_JS and "dashboard was closed" not in APP_JS and '"Sent from the dashboard"' not in APP_JS,
   "event history says thermal sensor and Kinemera, never camera or dashboard")
ok("Marked a false alarm" not in APP_JS + APP_PY and "Responded to a fall" not in APP_PY and "Checked a wellbeing notice" not in APP_PY,
   "an action keeps the button's name in the toasts, the timeline and the activity log")
ok(re.search(r"if \(sim\) detail = .*can\(\"devices\"\)", APP_JS), "test motion data: only accounts that can open Devices are sent there")
ok(re.search(r'phone-help"\)\.textContent = HOME \?', APP_JS), "at home, the phone help never mentions a care team")

sys.exit(1 if FAILS else 0)
