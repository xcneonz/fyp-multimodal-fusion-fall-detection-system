"""The voice check-in: when a fall is suspected, the room speaker (the hub's own speaker and microphone) asks if they're
okay, listens for a short answer, and tells them help is coming. It never changes the detection or the alarm: what they
said is only added to the alert, for whoever goes to them.

Everything runs offline on the hub: pyttsx3 speaks with the Windows voices, vosk listens for a fixed list of words
(the small English model, unpacked into models/vosk/), sounddevice opens the microphone, only while it listens.
No audio is kept anywhere, only the answer ("Asked for help") and its time.

    python -m edge.voice --test     speaks one line, listens once, prints what it heard and how it was sorted
"""
import json
import logging
import queue
import re
import sys
import threading
import time
from pathlib import Path

import config

log = logging.getLogger("kinemera")

HELP_WORDS = ("help", "ambulance", "hurt", "pain")
OKAY_WORDS = ("okay", "ok", "fine", "yes")
WORDS = [*HELP_WORDS, *OKAY_WORDS, "no", "not", "i'm", "[unk]"]      # keyword mode: the only words it listens for
HELP, OKAY, NONE, UNCLEAR = "help", "okay", "none", "unclear"
LISTEN_SEC = 8              # how long it listens after each question
ASKS = 2                    # asks once, and once more if there's no answer it understood
REASSURE_SEC, REASSURE_TIMES = 30, 6
REASSURE = "Help is on the way. Try to stay still."
MESSAGES = {                # the responder's quick messages: (what the alert screen and the history say, what the room hears)
    "on_way": ("On my way", "{by} says: I'm on my way."),
    "stay_still": ("Stay still, help is coming", "{by} says: stay still, help is coming."),
}
TITLES = re.compile(r"^(nurse|dr\.?|doctor|mdm\.?|madam|mr\.?|mrs\.?|ms\.?|miss|sister|sr\.?|encik|puan|cik|tuan|uncle|auntie|aunty)$", re.I)


def sort_words(text):
    """What a short answer means: help, okay, unclear (speech, but none of the words) or none (nothing heard).
    Help wins over okay, and "not" before okay ("I'm not okay", "not fine") is help: when in doubt, it's help."""
    words = re.findall(r"\[unk\]|[a-z']+", (text or "").lower())
    if not words:
        return NONE
    if any(w in HELP_WORDS for w in words):
        return HELP
    okays = [i for i, w in enumerate(words) if w in OKAY_WORDS]
    if any("not" in words[max(0, i - 2):i] for i in okays):
        return HELP
    if okays:
        return OKAY
    if "no" in words:                      # "no" to "are you okay?"
        return HELP
    return UNCLEAR


def spoken_name(name):
    """How the room speaker says someone's name: the first name, keeping a title ("Nurse Lim", "Aisha")."""
    w = (name or "").split()
    if len(w) > 1 and TITLES.match(w[0]):
        return " ".join(w[:2])
    return w[0] if w else ""


def told_words(names):
    """"Lim", "Lim and Raj", "Lim, Raj and Aina"."""
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


def find_model(folder=None):
    """The vosk model: models/vosk itself, or the one folder unpacked inside it."""
    folder = Path(folder or config.VOSK_MODEL_DIR)
    if (folder / "conf").is_dir():
        return folder
    found = sorted(p for p in folder.glob("*") if p.is_dir() and (p / "conf").is_dir()) if folder.is_dir() else []
    return found[0] if found else None


def check():
    """Can the room speaker work on this hub? Looks for the speaker, the microphone and the speech model, without
    opening the microphone. {"ok", "why", "speaker", "mic", "model"}: each part is (True, its name) or (False, why)."""
    out = {}
    try:
        import pyttsx3  # noqa: F401
        import sounddevice as sd
        out["speaker"] = (True, sd.query_devices(kind="output")["name"])
    except ImportError:
        out["speaker"] = (False, "The speech voice isn't installed on the hub.")
    except Exception:
        out["speaker"] = (False, "No speaker found on the hub.")
    try:
        import sounddevice as sd
        out["mic"] = (True, sd.query_devices(kind="input")["name"])
    except ImportError:
        out["mic"] = (False, "The microphone software isn't installed on the hub.")
    except Exception:
        out["mic"] = (False, "No microphone found on the hub.")
    try:
        import vosk  # noqa: F401
        m = find_model()
        out["model"] = (True, m.name) if m else (False, "The speech model isn't downloaded yet.")
    except ImportError:
        out["model"] = (False, "Speech recognition isn't installed on the hub.")
    bad = [v[1] for v in out.values() if not v[0]]
    out["ok"], out["why"] = not bad, bad[0] if bad else ""
    return out


class Speaker:
    """The Windows voices, through pyttsx3."""

    def __init__(self):
        import pyttsx3
        self.tts = pyttsx3
        self.com = threading.local()

    def say(self, text):
        if not getattr(self.com, "ready", False):          # each thread that speaks needs Windows' COM set up
            try:
                import comtypes
                comtypes.CoInitialize()
            except Exception:
                pass
            self.com.ready = True
        getattr(self.tts, "_activeEngines", {}).clear()     # pyttsx3 only speaks once per engine on Windows: a fresh one per line
        engine = self.tts.init()
        engine.say(text)
        engine.runAndWait()
        engine.stop()


class Listener:
    """The microphone and vosk, in keyword mode. The microphone is opened only inside listen()."""

    def __init__(self, model_dir=None):
        import sounddevice
        import vosk
        vosk.SetLogLevel(-1)
        self.sd, self.vosk = sounddevice, vosk
        self.model = vosk.Model(str(find_model(model_dir)))

    def listen(self, seconds, stop):
        """Up to `seconds` (sooner once it hears help or okay, or when `stop` is set). Returns the words it heard."""
        rate = int(self.sd.query_devices(kind="input")["default_samplerate"])
        rec = self.vosk.KaldiRecognizer(self.model, rate, json.dumps(WORDS))
        chunks, heard = queue.Queue(), []
        with self.sd.RawInputStream(samplerate=rate, blocksize=rate // 4, dtype="int16", channels=1,
                                    callback=lambda data, n, t, s: chunks.put(bytes(data))):
            end = time.monotonic() + seconds
            while time.monotonic() < end and not stop.is_set():
                try:
                    data = chunks.get(timeout=0.25)
                except queue.Empty:
                    continue
                if rec.AcceptWaveform(data):
                    heard.append(json.loads(rec.Result()).get("text", ""))
                    if sort_words(" ".join(heard)) in (HELP, OKAY):
                        break
        heard.append(json.loads(rec.FinalResult()).get("text", ""))
        return " ".join(t for t in heard if t)


class VoiceCheck:
    """One check-in at a time, run by one background worker: it speaks, then listens (never both, so it doesn't hear
    itself). The dashboard tells it where the alert is (start, confirmed, responding, recovered, stop); it only reports
    back what it heard, through on_change(event_id, entry), and never touches the alert."""

    def __init__(self, speaker=None, listener=None, on_change=None, clock=time.monotonic):
        self.speaker, self.listener = speaker, listener
        self.on_change = on_change or (lambda event_id, entry: None)
        self.clock = clock
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.hush = threading.Event()          # stops a listen early (they got up, or a simulated answer)
        self.ev = None                         # the check-in in progress
        self.parts = None                      # check() at begin(): what's there and what's missing
        self.loading = False

    # ----- what the page shows
    @property
    def ready(self):
        return self.speaker is not None and self.listener is not None

    @property
    def why(self):
        if self.ready:
            return ""
        if self.loading:
            return "The room speaker is starting."
        return (self.parts or {}).get("why") or "The room speaker isn't set up on this hub."

    def public(self):
        """The check-in in progress, for the alert screen."""
        with self.lock:
            ev = self.ev
            if ev is None:
                return None
            return {"event_id": ev["id"], "asking": ev["listening"] or (ev["asks"] > 0 and ev["stage"] in ("verifying", "confirmed")),
                    "answer": ev["answer"]}

    # ----- what the dashboard tells it (any thread; nothing here waits)
    def start(self, event_id, name="", test=False):
        if not self.ready:
            return
        with self.lock:
            self.ev = {"id": event_id, "name": name, "test": test, "stage": "verifying", "says": [], "asks": ASKS, "asked": 0,
                       "listening": False, "answer": None, "injected": None, "reassures": 0, "reassure_at": 0.0}
        self.hush.set()                        # a listen for an older check-in ends now
        self.wake.set()

    def confirmed(self, event_id, told):
        with self.lock:
            ev = self._ev(event_id)
            if ev and ev["stage"] == "verifying":
                ev["stage"] = "confirmed"
                ev["says"].append(f"I've told {told}. Help is coming.")
                ev["reassures"], ev["reassure_at"] = REASSURE_TIMES, self.clock() + REASSURE_SEC
        self.wake.set()

    def responding(self, event_id, by):
        with self.lock:
            ev = self._ev(event_id)
            if ev and ev["stage"] in ("verifying", "confirmed"):
                ev["stage"], ev["asks"], ev["reassures"] = "responding", 0, 0
                ev["says"].append(f"{spoken_name(by) or 'Someone'} is on the way.")
        self.wake.set()

    def recovered(self, event_id):
        with self.lock:
            ev = self._ev(event_id)
            if ev:
                ev["stage"], ev["asks"], ev["reassures"] = "done", 0, 0
                ev["says"] = ["Glad you're up. Take it easy."]
        self.hush.set()
        self.wake.set()

    def stop(self, event_id=None):
        with self.lock:
            if self.ev and (event_id is None or self.ev["id"] == event_id):
                self.ev = None
        self.hush.set()
        self.wake.set()

    def message(self, event_id, key, by):
        """A responder's quick message, said in the room. False if there's no check-in for that alert."""
        if key not in MESSAGES:
            return False
        with self.lock:
            ev = self._ev(event_id)
            if not ev or ev["stage"] not in ("confirmed", "responding"):
                return False
            ev["says"].append(MESSAGES[key][1].format(by=spoken_name(by) or "Someone"))
        self.on_change(event_id, {"t": time.time(), "type": "message", "text": MESSAGES[key][0], "by": by})
        self.wake.set()
        return True

    def inject(self, event_id, result):
        """--dev: an answer as if it had been heard (Simulate: Help / Okay / No answer)."""
        if result not in (HELP, OKAY, NONE):
            return False
        with self.lock:
            ev = self._ev(event_id)
            if not ev:
                return False
            if ev["listening"]:
                ev["injected"] = result
                self.hush.set()
                entry = None
            else:
                entry = self._answer(ev, result)
        if entry:
            self.on_change(event_id, entry)
        self.wake.set()
        return True

    # ----- the worker
    def begin(self):
        """Starts the worker: finds the speaker, microphone and model in the background, then waits for alerts."""
        self.loading = True
        threading.Thread(target=self._run, name="voice", daemon=True).start()

    def _run(self):
        self.parts = check()
        if self.parts["ok"]:
            try:
                self.speaker, self.listener = Speaker(), Listener()
            except Exception as e:                  # never stops the hub: the alert works as before
                self.speaker = self.listener = None
                self.parts.update(ok=False, why="The room speaker couldn't start.")
                log.warning("voice check-in unavailable: %s", e)
        else:
            log.info("voice check-in unavailable: %s", self.parts["why"])
        self.loading = False
        while True:
            try:
                wait = self.step()
            except Exception:
                log.exception("voice check-in step failed")
                wait = 1
            if wait == 0:
                continue
            self.wake.wait(wait)
            self.wake.clear()

    def step(self):
        """Does the next thing the check-in needs: say a line, ask and listen, or reassure.
        Returns 0 to go again straight away, the seconds until something is due, or None when there's nothing to do."""
        with self.lock:
            ev = self.ev
            if ev is None:
                return None
            if ev["says"]:
                kind, line = "say", ev["says"].pop(0)
            elif ev["asks"] > 0 and ev["stage"] in ("verifying", "confirmed"):
                kind, line = "ask", self._question(ev)
                ev["asks"] -= 1
                ev["asked"] += 1
                ev["listening"], ev["injected"] = True, None
                self.hush.clear()
            elif ev["stage"] == "confirmed" and ev["reassures"] > 0:
                wait = ev["reassure_at"] - self.clock()
                if wait > 0:
                    return wait
                ev["reassures"] -= 1
                ev["reassure_at"] = self.clock() + REASSURE_SEC
                kind, line = "say", REASSURE
            else:
                if ev["stage"] == "done":
                    self.ev = None                  # said goodbye: the check-in is over
                return None
        self._say(line)
        if kind == "ask":
            self._listen(ev)
        return 0

    def _question(self, ev):
        if ev["asked"] == 0:
            ask = f"{ev['name']}, are you okay? Say okay, or say help." if ev["name"] else "Are you okay? Say okay, or say help."
            return ("This is a test. " if ev["test"] else "") + ask
        if ev["answer"] and ev["answer"]["result"] == UNCLEAR:
            return "Sorry, I didn't catch that. Say okay, or say help."
        return "I didn't hear you. Are you okay? Say okay, or say help."

    def _say(self, line):
        try:
            self.speaker.say(line)
        except Exception as e:
            log.warning("room speaker: %s", e)

    def _listen(self, ev):
        heard = ""
        try:
            heard = self.listener.listen(LISTEN_SEC, self.hush)
        except Exception as e:
            log.warning("room microphone: %s", e)
        with self.lock:
            ev["listening"] = False
            if self.ev is not ev:
                return                              # stopped while it listened
            result = ev["injected"] or sort_words(heard)
            if ev["stage"] == "done" and result == NONE:
                return                              # they got up while it listened: nothing to report
            entry = self._answer(ev, result)
        self.on_change(ev["id"], entry)

    def _answer(self, ev, result):
        """Keeps the answer on the check-in (called with the lock held) and returns it for the event's history."""
        entry = {"t": time.time(), "type": "answer", "result": result}
        ev["answer"] = entry
        if result in (HELP, OKAY):
            ev["asks"] = 0
            if ev["stage"] != "done":
                ev["says"].insert(0, "I heard you. Try to stay still." if result == HELP else "Thank you.")
        return entry

    def _ev(self, event_id):
        return self.ev if self.ev and self.ev["id"] == event_id else None


def _test():
    parts = check()
    for k in ("speaker", "mic", "model"):
        print(f"  {k:<8} {'ok  ' if parts[k][0] else 'MISSING'}  {parts[k][1]}")
    if not parts["ok"]:
        print(f"\nThe voice check-in isn't available: {parts['why']}")
        return 1
    speaker, listener = Speaker(), Listener()
    speaker.say("This is a test of the room speaker. Say okay, or say help.")
    print(f"\nListening for {LISTEN_SEC} seconds...")
    heard = listener.listen(LISTEN_SEC, threading.Event())
    print(f"Heard: {heard or '(nothing)'}\nSorted as: {sort_words(heard)}")
    return 0


if __name__ == "__main__":
    if "--test" in sys.argv[1:]:
        sys.exit(_test())
    print(__doc__)
