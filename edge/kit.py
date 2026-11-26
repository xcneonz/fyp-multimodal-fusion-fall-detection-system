"""This hub's label: the kit ID and setup code printed under every Kinemera hub and on the card in the box.

    python -m edge.kit                  prints the label (kit ID, setup code)
    python -m edge.kit reset            returns this hub to new (moves its data to data/backups/; stop Kinemera first)
"""
import hmac
import json
import secrets
import shutil
import sys
import time
import urllib.request

from config import DATA_DIR, ROOT

CODE_DIGITS = 8
ID_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"


def _file(data_dir=None):
    return (data_dir or DATA_DIR) / "kit.json"


def label(data_dir=None):
    """{"kit_id", "setup_code", "made_ts", ...}."""
    path = _file(data_dir)
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        pass
    info = {"kit_id": "KM-" + "".join(secrets.choice(ID_CHARS) for _ in range(4)),
            "setup_code": "".join(secrets.choice("0123456789") for _ in range(CODE_DIGITS)),
            "made_ts": time.time()}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(info, indent=2))
    return info


def clean(code):
    """'1234 5678' or '1234-5678' -> '12345678'."""
    return "".join(ch for ch in str(code or "").upper() if ch.isalnum())[:16]


def show(code):
    return f"{code[:4]}-{code[4:]}"


def looks_like_invite(code):
    return any(ch.isalpha() for ch in clean(code))


def matches(code, data_dir=None):
    return hmac.compare_digest(clean(code), label(data_dir)["setup_code"])


def announce(port, claimed, mode, data_dir=None):
    """Note where this hub answers and whether it's been set up, for the hubs nearby (find())."""
    info = label(data_dir)
    info.update({"port": int(port), "claimed": bool(claimed), "mode": mode, "seen_ts": time.time()})
    _file(data_dir).write_text(json.dumps(info, indent=2))


def _installations():
    """Every Kinemera installation on this computer: data/ and data/sites/<name>/ (test runs left out)."""
    base = ROOT / "data"
    yield base
    sites = base / "sites"
    if sites.is_dir():
        for d in sorted(sites.iterdir()):
            if d.is_dir() and not d.name.startswith("_"):
                yield d


def find(code):
    """The hub nearby whose label has this setup code: {"kit_id", "port", "claimed", "mode", "answering"}, or None."""
    code = clean(code)
    for d in _installations():
        try:
            info = json.loads(_file(d).read_text())
        except (OSError, ValueError):
            continue
        if not hmac.compare_digest(code, str(info.get("setup_code", ""))):
            continue
        live = _answers(info.get("port"), info.get("kit_id"))
        found = {k: info.get(k) for k in ("kit_id", "port", "claimed", "mode")}
        found["answering"] = live is not None
        found.update(live or {})
        return found
    return None


def _answers(port, kit_id):
    """Ask the hub itself whether it's switched on (and still set up the way its label says)."""
    if not port:
        return None
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{int(port)}/api/hub", timeout=0.8) as r:
            hub = json.loads(r.read().decode())
        return {"claimed": bool(hub.get("claimed")), "mode": hub.get("mode")} if hub.get("kit_id") == kit_id else None
    except Exception:
        return None


def reset(data_dir):
    """Back to a new hub: accounts, events, settings and replays move to data/backups/reset-<time>/."""
    running = RuntimeError("Kinemera is still running on this hub. Stop it first, then run this again.")
    info = label(data_dir)
    if _answers(info.get("port"), info.get("kit_id")) is not None:
        raise running
    keep = data_dir / "backups" / time.strftime("reset-%Y%m%d-%H%M%S")
    moving = [p for p in (data_dir / "events.db", data_dir / "secret_key", data_dir / "clips") if p.exists()]
    if not moving:
        return keep, []
    keep.mkdir(parents=True, exist_ok=True)
    moved = []
    for p in moving:
        try:
            shutil.move(str(p), str(keep / p.name))
            moved.append(p.name)
        except OSError as e:
            for name in moved:
                shutil.move(str(keep / name), str(data_dir / name))
            raise running from e
    info.update({"claimed": False, "mode": None})
    _file(data_dir).write_text(json.dumps(info, indent=2))
    return keep, moved


def _main(argv):
    data_dir = DATA_DIR
    if "--site" in argv[:-1]:
        site = argv[argv.index("--site") + 1].strip().lower()
        data_dir = ROOT / "data" / "sites" / site
        argv = [a for a in argv if a not in ("--site", site)]
    info = label(data_dir)
    if argv == ["reset"]:
        try:
            keep, moved = reset(data_dir)
        except RuntimeError as e:
            print(e)
            return 1
        if not moved:
            print("This hub is already new. Nothing to reset.")
        else:
            print(f"Reset. This hub is new again: start Kinemera and sign up with setup code {show(info['setup_code'])}.\n"
                  f"Everything it kept before ({', '.join(moved)}) is in {keep}.")
        return 0
    if not argv:
        print(f"Kinemera hub {info['kit_id']}\nSetup code    {show(info['setup_code'])}")
        return 0
    print(__doc__)
    return 1


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
