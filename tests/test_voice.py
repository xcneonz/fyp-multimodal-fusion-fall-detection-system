"""The voice check-in (edge/voice.py): how an answer is sorted, what the room speaker says at each stage (with a fake speaker."""
import os
import sys
import tempfile
import threading
import time

os.environ["THERMAL_SOURCE"] = "webcam"
os.environ["MOCK_IMU"] = "1"
if not os.environ.get("KINEMERA_SITE"):
    sys.exit("Run this through tests/run_tests.py, so it uses a throwaway installation.")
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from edge import voice as V

FAILS = []


def ok(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        FAILS.append(msg)


class Speaker:
    def __init__(self):
        self.lines = []

    def say(self, text):
        self.lines.append(text)


class Listener:
    def __init__(self, answers=()):
        self.answers = list(answers)

    def listen(self, seconds, stop):
        return self.answers.pop(0) if self.answers else ""


class Clock:
    t = 1000.0

    def __call__(self):
        return self.t


def run(vc):
    """Everything that's due now, like the worker would do it."""
    for _ in range(50):
        wait = vc.step()
        if wait != 0:
            return wait


def check_in(answers=(), **kw):
    sp, clock, notes = Speaker(), Clock(), []
    vc = V.VoiceCheck(sp, Listener(answers), on_change=lambda eid, entry: notes.append((eid, entry)), clock=clock)
    return vc, sp, clock, notes


for text, want in (("help", V.HELP), ("i'm not okay", V.HELP), ("not fine", V.HELP), ("ambulance", V.HELP), ("i'm hurt", V.HELP),
                   ("pain", V.HELP), ("no", V.HELP), ("okay", V.OKAY), ("yes", V.OKAY), ("i'm fine", V.OKAY), ("[unk] okay", V.OKAY),
                   ("[unk]", V.UNCLEAR), ("[unk] [unk]", V.UNCLEAR), ("", V.NONE), (None, V.NONE), ("okay help", V.HELP)):
    ok(V.sort_words(text) == want, f"sorting: {text!r} is {want}")
ok(V.spoken_name("Nurse Lim") == "Nurse Lim" and V.spoken_name("Aisha Rahman") == "Aisha" and V.spoken_name("") == "",
   "names are said the way people are called: first name, keeping a title")
ok(V.told_words(["Lim"]) == "Lim" and V.told_words(["Lim", "Raj", "Aina"]) == "Lim, Raj and Aina", "who was told reads naturally")

vc, sp, clock, notes = check_in(["", "help"])
vc.start(1, "Mdm Tan")
ok(vc.public()["asking"] and vc.public()["answer"] is None, "a check-in starts by asking (the alert screen says Asking now)")
run(vc)
ok(sp.lines == ["Mdm Tan, are you alright? Just say okay, or say help.", "I didn't hear you. Are you alright? Just say okay, or say help.",
                "I heard you. Help is coming. Try to keep still."], "asks, asks once more when there's no answer, and answers help calmly")
ok([e["result"] for _, e in notes] == ["none", "help"] and all(eid == 1 for eid, _ in notes), "each answer is kept on the event, in order")
ok(not vc.public()["asking"] and vc.public()["answer"]["result"] == "help", "the alert screen shows the answer once it stops asking")
sp.lines.clear()
vc.confirmed(1, "Lim")
wait = run(vc)
ok(sp.lines == ["I've told Lim. Help is coming."] and 29 < wait <= 30, "fall confirmed: says who was told, then waits 30 s")
for _ in range(10):
    clock.t += 30
    run(vc)
ok(sp.lines.count(V.REASSURE) == 6 and len(sp.lines) == 7, "reassures every 30 s, 6 times at most")

vc, sp, clock, notes = check_in(["okay"])
vc.start(2, "Grandma")
run(vc)
vc.confirmed(2, "the family")
run(vc)
clock.t += 30
run(vc)
vc.responding(2, "Aisha Rahman")
run(vc)
clock.t += 300
run(vc)
ok(sp.lines == ["Grandma, are you alright? Just say okay, or say help.", "Thank you. Someone will still come and check on you.", "I've told the family. Help is coming.", V.REASSURE,
                "Aisha is on the way."], "someone responds: says who's on the way, and the reassurance stops")
ok(vc.message(2, "on_way", "Aisha Rahman") and run(vc) is None and sp.lines[-1] == "Aisha says: I'm on my way."
   and notes[-1][1]["type"] == "message" and notes[-1][1]["text"] == "On my way" and notes[-1][1]["by"] == "Aisha Rahman",
   "a quick message is said in the room and kept on the event")
ok(not vc.message(2, "sing", "Aisha") and not vc.message(99, "on_way", "Aisha"), "only the two quick messages, only for this alert")

vc, sp, clock, notes = check_in(["[unk]", "okay"])
vc.start(3, "", test=True)
run(vc)
ok(sp.lines == ["This is a test. Are you alright? Just say okay, or say help.", "Sorry, I didn't quite catch that. Just say okay, or say help.", "Thank you. Someone will still come and check on you."],
   "a test alert says so first; speech it can't make out is asked about again")
ok(not vc.message(3, "on_way", "Lim"), "no quick messages before the fall is confirmed")
vc.recovered(3)
run(vc)
ok(sp.lines[-1] == "Glad you're up. Take it easy." and vc.public() is None, "they got up: it says so and the check-in ends")

vc, sp, clock, notes = check_in(["", ""])
vc.start(4, "Mdm Tan")
vc.step()
vc.confirmed(4, "Lim")
run(vc)
ok(sp.lines[1] == "I've told Lim. Help is coming." and sp.lines[2].startswith("I didn't hear you"),
   "confirmed between the two questions: says help is coming before asking again")
ok([e["result"] for _, e in notes] == ["none", "none"] and vc.public()["answer"]["result"] == "none", "no answer twice: it stops asking")
vc.stop(4)
ok(vc.public() is None and vc.step() is None, "the alert ends: the check-in stops, nothing more is said")

vc, sp, clock, notes = check_in()
vc.start(5, "Mdm Tan")
ok(vc.inject(5, "help") and notes[-1][1]["result"] == "help" and not vc.public()["asking"], "--dev: a simulated answer counts like a heard one")
ok(not vc.inject(5, "maybe") and not vc.inject(6, "okay"), "...only help, okay or no answer, only for this alert")


class Waits:
    def listen(self, seconds, stop):
        stop.wait(5)
        return ""


vc, sp, clock, notes = check_in()
vc.listener = Waits()
vc.start(6, "Mdm Tan")
th = threading.Thread(target=vc.step)
th.start()
for _ in range(100):
    if vc.ev and vc.ev["listening"]:
        break
    time.sleep(.01)
t0 = time.monotonic()
vc.inject(6, "okay")
th.join(3)
ok(not th.is_alive() and time.monotonic() - t0 < 2 and notes[-1][1]["result"] == "okay", "a simulated answer while it listens ends the listen at once")

class Chimes(Speaker):
    def chime(self):
        self.lines.append("(chime)")


vc, sp, clock, notes = check_in(["", "okay"])
vc.speaker = sp = Chimes()
vc.start(8, "Mdm Tan")
run(vc)
ok(sp.lines[:2] == ["(chime)", "Mdm Tan, are you alright? Just say okay, or say help."] and sp.lines.count("(chime)") == 1,
   "a soft chime comes before the first question only, so the voice doesn't come out of nowhere")
pcm, rate = V.chime()
ok(rate == 22050 and 0.6 < len(pcm) / rate < 1.2 and abs(int(pcm.max())) < 0.3 * 32767, "the chime is short and quiet")
have = V.voices()
ok(V.pick_voice("nobody") in have and V.pick_voice("windows") == ("windows" if "windows" in have else V.pick_voice(None)),
   "an unknown voice falls back to one that's installed")
if any(f for k, (_, _, f) in V.VOICES.items() if k in have and f):
    k = next(k for k, (_, _, f) in V.VOICES.items() if k in have and f)
    pcm, rate = V.Speaker(lambda: k).audio("Are you alright?")
    wav = V.wav_bytes(pcm, rate)
    ok(wav[:4] == b"RIFF" and 0.5 < len(pcm) / rate < 4, f"the {V.VOICES[k][0]} voice speaks offline on the hub, slowly enough to follow")

nothing = V.VoiceCheck()
nothing.start(7, "Mdm Tan")
ok(not nothing.ready and nothing.public() is None, "with no speaker or microphone, there's no check-in at all")
empty = tempfile.mkdtemp()
ok(V.find_model(empty) is None, "no model in models/vosk: it isn't found")
real_dir, V.config.VOSK_MODEL_DIR = V.config.VOSK_MODEL_DIR, empty
parts = V.check()
V.config.VOSK_MODEL_DIR = real_dir
ok(not parts["ok"] and parts["why"] and not parts["model"][0], "check() says why, without opening the microphone")
src = open(V.__file__, encoding="utf-8").read()
ok("detector" not in src.split('"""', 2)[2] and "import db" not in src, "edge/voice.py never touches the detector or the events: it only reports")

from dashboard import app as A
from edge import db, kit, users
db.init_db(); users.init(); A.settings.value = db.get_settings(); A.refresh_care(True)
app = A.app; app.testing = True
H = {"X-Requested-With": "kinemera"}
a = app.test_client()
a.post("/api/setup", json={"care_mode": "centre", "setup_code": kit.label()["setup_code"], "name": "Nurse Admin", "email": "a@example.com",
                           "username": "admin", "password": "kinemera-2026", "person_name": "Mdm Tan", "room_name": "Room 12"}, headers=H)


def join(role, name, user):
    inv = a.post("/api/invites", json={"role": role, "name": name}, headers=H).get_json()
    c = app.test_client()
    c.post("/api/join", json={"code": inv["code"], "name": name, "email": f"{user}@example.com", "username": user, "password": "kinemera-2026"}, headers=H)
    return c


lim, fam = join("caregiver", "Nurse Lim", "lim"), join("family", "Omar", "omar")
lim.post("/api/me/duty", json={"on_duty": True}, headers=H)
sl, sf, sa = (A.socketio.test_client(app, flask_test_client=c) for c in (lim, fam, a))
st = A.status_payload()["voice"]
ok(st["ready"] is False and st["on"] is True and st["check"] is None, "the status says whether the room speaker is ready, and that the switch is on")
sp = Speaker()
A.voice.speaker, A.voice.listener = sp, Listener(["okay"])
ok(A.status_payload()["voice"]["ready"], "with a speaker and a listener, it's ready")

A.detector.simulate()
eid = A.detector.event_id
A.follow_voice()
run(A.voice)
ok(sp.lines[:2] == ["This is a test. Mdm Tan, are you alright? Just say okay, or say help.", "Thank you. Someone will still come and check on you."], "a test alert starts the check-in, saying it's a test")
A.detector.started -= 100; A.detector.tick()
ok(A.detector.snapshot()["state"] == "confirmed" and db.get_event(eid)["status"] == db.CONFIRMED,
   "they said okay, but the sensors decide: the alarm goes off anyway")
A.follow_voice(); run(A.voice)
ok(sp.lines[-1] == "I've told Nurse Lim. Help is coming.", "confirmed: it names the caregivers on duty")
ok(db.get_event(eid)["voice"][0]["result"] == "okay" and A.status_payload()["voice"]["check"]["answer"]["result"] == "okay",
   "the answer is on the event, and on the alert screen live")
sf.emit("voice_message", {"say": "on_way"}); sa.emit("voice_message", {"say": "on_way"}); run(A.voice)
ok(sp.lines[-1] == "I've told Nurse Lim. Help is coming.", "the centre family and the admin can't speak through the room speaker")
sl.emit("voice_message", {"say": "stay_still"}); run(A.voice)
ok(sp.lines[-1] == "Nurse Lim says: stay still, help is coming." and db.get_event(eid)["voice"][-1]["text"] == "Stay still, help is coming",
   "the caregiver the alarm rings for can, and it's in the event's history")
ok(users.audit_log(1)[0]["action"] == "Spoke through the room speaker", "...and in the activity log")
sl.emit("voice_simulate", {"result": "help"})
ok(A.status_payload()["voice"]["check"]["answer"]["result"] == "okay", "the simulate buttons do nothing without --dev")
A.config.DEV = True
sl.emit("voice_simulate", {"result": "help"})
A.config.DEV = False
ok(A.status_payload()["voice"]["check"]["answer"]["result"] == "help" and A.detector.snapshot()["state"] == "confirmed",
   "--dev: Simulate Help shows on the alert screen, and the alert stays exactly as it was")
sl.emit("acknowledge_alert"); A.follow_voice(); run(A.voice)
ok(sp.lines[-1] == "Nurse Lim is on the way.", "I'm on it: it says who's on the way")
n = len(sp.lines)
A.voice.clock = lambda: time.monotonic() + 600
run(A.voice)
ok(len(sp.lines) == n, "...and goes quiet: no more reassurance")
A.voice.clock = time.monotonic
sl.emit("record_outcome", {"outcome": "false_alarm"}); A.follow_voice()
ok(A.voice.public() is None and A.status_payload()["voice"]["check"] is None, "the alert closes: the check-in ends")

A.voice.listener = Listener(["help"])
with A.detector.lock:
    A.detector._start(14.0, "impact rule")
eid2 = A.detector.event_id
A.follow_voice(); run(A.voice)
with A.detector.lock:
    db.update_event(eid2, db.RECOVERED, "Back on their feet")
    A.detector._reset()
A.follow_voice(); run(A.voice)
ok(sp.lines[-1] == "Glad you're up. Take it easy." and db.get_event(eid2)["status"] == db.RECOVERED and db.get_event(eid2)["voice"][0]["result"] == "help",
   "the sensors saw them get up: it says so, and the answer stays on the event even though no alarm went off")

r = a.post("/api/settings", json={"voice_checkin": "yes"}, headers=H)
ok(r.status_code == 400, "the switch is on or off, nothing else")
r = a.post("/api/settings", json={"voice_checkin": False}, headers=H)
ok(r.status_code == 200 and users.audit_log(1)[0]["detail"] == "Voice check-in: off" and not A.status_payload()["voice"]["on"],
   "turned off in Settings, in plain words in the activity log")
A.detector.simulate(); A.follow_voice()
ok(A.voice.public() is None and A.detector.snapshot()["state"] == "verifying", "switched off: an alert runs exactly as before, with no check-in")
A.detector.cancel(by="test"); A.follow_voice()
ok(a.post("/api/settings", json={"voice_checkin": True}, headers=H).status_code == 200, "and back on")
ok(a.post("/api/settings", json={"voice": "nobody"}, headers=H).status_code == 400, "only an installed voice can be chosen")
pick = next(k for k in V.voices() if k != A.settings.get().get("voice"))
r = a.post("/api/settings", json={"voice": pick}, headers=H)
ok(r.status_code == 200 and A.settings.get()["voice"] == pick and A.status_payload()["voice"]["voice"] == pick
   and users.audit_log(1)[0]["detail"] == f"Voice: {V.VOICES[pick][0]}", "choosing a voice in Settings, in plain words in the activity log")
ok(fam.get(f"/api/voice/sample/{pick}").status_code == 403 and a.get("/api/voice/sample/nobody").status_code == 404,
   "voice samples are for whoever sets up the room, and only for installed voices")

A.detector.rules_enabled = False


def seen_as(posture):
    for _ in range(10):
        A.detector.set_posture(posture)
    return A.ai_may_start()


out_of_view = seen_as("none")
time.sleep(1.3)
standing = seen_as("upright")
time.sleep(1.3)
lying = seen_as("lying")
ok(not out_of_view and not standing and lying,
   f"the AI model only starts a check when the thermal sensor sees them on the floor, never out of view ({out_of_view}, {standing}, {lying})")

print(f"\n{len(FAILS)} failed" if FAILS else "\nAll voice checks passed.")
sys.exit(1 if FAILS else 0)
