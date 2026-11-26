"""The voice check-in: when a fall is suspected, the room speaker (the hub's own speaker and microphone) asks if they're okay.

    python -m edge.voice --test     speaks one line, listens once, prints what it heard and how it was sorted
    python -m edge.voice --mics     lists the microphones; set VOICE_MIC to use one other than the default
    python -m edge.voice --voices   lists the voices installed on this hub
"""
import importlib.util
import io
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
WORDS = [*HELP_WORDS, *OKAY_WORDS, "no", "not", "i'm", "[unk]"]
HELP, OKAY, NONE, UNCLEAR = "help", "okay", "none", "unclear"
LISTEN_SEC = 8
ASKS = 2
REASSURE_SEC, REASSURE_TIMES = 30, 6
REASSURE = "Help is on the way. Stay where you are, and try to keep still."
PIPER_DIR = config.ROOT / "models" / "piper"
VOICES = {
    "jenny": ("Jenny", "Soft and calm, British", "en_GB-jenny_dioco-medium"),
    "amy": ("Amy", "Warm, American", "en_US-amy-medium"),
    "lessac": ("Lessac", "Gentle and clear, American", "en_US-lessac-medium"),
    "alan": ("Alan", "Calm and low, British", "en_GB-alan-medium"),
    "ryan": ("Ryan", "Steady, American", "en_US-ryan-medium"),
    "windows": ("Windows voice", "Basic, built into Windows", None),
}
DEFAULT_VOICE = "jenny"
SLOW = 1.18
WINDOWS_RATE = 160
GAP_SEC = 0.35
SAMPLE = "Hello, this is Kinemera. Are you alright? Just say okay, or say help."
MESSAGES = {
    "on_way": ("On my way", "{by} says: I'm on my way."),
    "stay_still": ("Stay still, help is coming", "{by} says: stay still, help is coming."),
}
TITLES = re.compile(r"^(nurse|dr\.?|doctor|mdm\.?|madam|mr\.?|mrs\.?|ms\.?|miss|sister|sr\.?|encik|puan|cik|tuan|uncle|auntie|aunty)$", re.I)


def sort_words(text):
    """help / okay / unclear / none for a short answer; when in doubt, it's help."""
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
    if "no" in words:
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


def mic():
    """The microphone to listen with: VOICE_MIC (part of its name, or its number), else the default one."""
    import sounddevice as sd
    want = str(config.VOICE_MIC or "").strip()
    if not want:
        return None
    if want.isdigit():
        return int(want)
    api = sd.query_devices(kind="input")["hostapi"]
    found = [i for i, d in enumerate(sd.query_devices()) if d["max_input_channels"] > 0 and want.lower() in d["name"].lower()]
    if not found:
        raise LookupError(f'No microphone called "{want}" on the hub.')
    return min(found, key=lambda i: sd.query_devices(i)["hostapi"] != api)


def _full_name(name):
    """Windows' oldest audio driver cuts names at 31 characters; another driver lists the whole name."""
    if name.count("(") <= name.count(")"):
        return name
    import sounddevice as sd
    longer = [d["name"] for d in sd.query_devices() if d["name"].startswith(name) and d["name"].count("(") == d["name"].count(")")]
    return min(longer, key=len) if longer else name.rsplit("(", 1)[0].strip()


def voices():
    """The voices installed on this hub, in VOICES order: {key: {"name", "sound"}}."""
    piper = importlib.util.find_spec("piper") is not None
    windows = importlib.util.find_spec("pyttsx3") is not None
    return {k: {"name": name, "sound": sound} for k, (name, sound, file) in VOICES.items()
            if (windows if file is None else piper and (PIPER_DIR / f"{file}.onnx").is_file())}


def pick_voice(want):
    """The voice to speak with: the chosen one if it's installed, else the default, else whatever there is."""
    have = voices()
    for k in (want, DEFAULT_VOICE, *have):
        if k in have:
            return k
    return None


def check():
    """Whether the speaker, microphone and speech model are there, without opening the microphone."""
    out = {}
    try:
        if not voices():
            raise ImportError
        import sounddevice as sd
        out["speaker"] = (True, _full_name(sd.query_devices(kind="output")["name"]))
    except ImportError:
        out["speaker"] = (False, "The speech voice isn't installed on the hub.")
    except Exception:
        out["speaker"] = (False, "No speaker found on the hub.")
    try:
        import sounddevice as sd
        out["mic"] = (True, _full_name(sd.query_devices(mic(), kind="input")["name"]))
    except ImportError:
        out["mic"] = (False, "The microphone software isn't installed on the hub.")
    except LookupError as e:
        out["mic"] = (False, str(e))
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


def chime(rate=22050):
    """A soft two-note chime before the first question, so the voice doesn't come out of nowhere."""
    import numpy as np
    out = []
    for freq, sec in ((659.3, 0.32), (523.3, 0.5)):
        t = np.arange(int(rate * sec)) / rate
        env = np.minimum(1, t / 0.02) * np.exp(-t * 5.5)
        out.append(0.22 * env * (np.sin(2 * np.pi * freq * t) + 0.25 * np.sin(4 * np.pi * freq * t)))
    return (np.concatenate(out) * 32767).astype(np.int16), rate


class Speaker:
    """Speaks a line on the room speaker, with the voice chosen in Settings (`choice` returns its key)."""

    def __init__(self, choice=lambda: DEFAULT_VOICE):
        self.choice = choice
        self.piper = {}
        self.com = threading.local()
        self.lock = threading.Lock()
        key = pick_voice(choice())
        if key and VOICES[key][2]:
            self.audio("Ready.", key)

    def audio(self, text, key=None):
        """The line as 16-bit samples and their rate."""
        import numpy as np
        key = key or pick_voice(self.choice())
        if key is None:
            raise RuntimeError("No voice is installed on the hub.")
        file = VOICES[key][2]
        if file is None:
            return self._windows_audio(text)
        from piper import PiperVoice, SynthesisConfig
        with self.lock:
            if key not in self.piper:
                self.piper[key] = PiperVoice.load(str(PIPER_DIR / f"{file}.onnx"))
            v = self.piper[key]
            parts = [c for c in v.synthesize(text, syn_config=SynthesisConfig(length_scale=SLOW, volume=0.9))]
        rate = parts[0].sample_rate if parts else 22050
        gap = np.zeros(int(rate * GAP_SEC), np.int16)
        pcm = np.concatenate([x for c in parts for x in (c.audio_int16_array, gap)][:-1] or [gap])
        return pcm, rate

    def _windows_audio(self, text):
        import tempfile
        import wave
        import numpy as np
        path = Path(tempfile.mkstemp(suffix=".wav")[1])
        try:
            engine = self._windows_engine()
            engine.save_to_file(text, str(path))
            engine.runAndWait()
            engine.stop()
            with wave.open(str(path)) as w:
                return np.frombuffer(w.readframes(w.getnframes()), np.int16), w.getframerate()
        finally:
            path.unlink(missing_ok=True)

    def _windows_engine(self):
        if not getattr(self.com, "ready", False):
            try:
                import comtypes
                comtypes.CoInitialize()
            except Exception:
                pass
            self.com.ready = True
        import pyttsx3
        getattr(pyttsx3, "_activeEngines", {}).clear()
        engine = pyttsx3.init()
        engine.setProperty("rate", WINDOWS_RATE)
        soft = [v.id for v in engine.getProperty("voices") if "zira" in v.name.lower()]
        if soft:
            engine.setProperty("voice", soft[0])
        return engine

    def play(self, pcm, rate):
        import sounddevice as sd
        sd.play(pcm, rate)
        sd.wait()

    def chime(self):
        self.play(*chime())

    def say(self, text):
        self.play(*self.audio(text))


def wav_bytes(pcm, rate):
    """Samples as a WAV file, for the Settings page's "Play a sample"."""
    import wave
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


class Listener:
    """The microphone and vosk, in keyword mode."""

    def __init__(self, model_dir=None):
        import sounddevice
        import vosk
        vosk.SetLogLevel(-1)
        self.sd, self.vosk = sounddevice, vosk
        self.model = vosk.Model(str(find_model(model_dir)))
        self.device = mic()

    def listen(self, seconds, stop):
        """Up to `seconds` (sooner once it hears help or okay, or when `stop` is set)."""
        rate = int(self.sd.query_devices(self.device, kind="input")["default_samplerate"])
        rec = self.vosk.KaldiRecognizer(self.model, rate, json.dumps(WORDS))
        chunks, heard = queue.Queue(), []
        with self.sd.RawInputStream(device=self.device, samplerate=rate, blocksize=rate // 4, dtype="int16", channels=1,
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
    """One voice check-in at a time, on a background worker."""

    def __init__(self, speaker=None, listener=None, on_change=None, clock=time.monotonic, choice=lambda: DEFAULT_VOICE):
        self.speaker, self.listener = speaker, listener
        self.choice = choice
        self.on_change = on_change or (lambda event_id, entry: None)
        self.clock = clock
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.hush = threading.Event()
        self.ev = None
        self.parts = None
        self.loading = False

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

    def start(self, event_id, name="", test=False):
        if not self.ready:
            return
        with self.lock:
            self.ev = {"id": event_id, "name": name, "test": test, "stage": "verifying", "says": [], "asks": ASKS, "asked": 0,
                       "listening": False, "answer": None, "injected": None, "reassures": 0, "reassure_at": 0.0}
        self.hush.set()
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
        """A responder's quick message, said in the room."""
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

    def begin(self):
        """Starts the worker: finds the speaker, microphone and model in the background, then waits for alerts."""
        self.loading = True
        threading.Thread(target=self._run, name="voice", daemon=True).start()

    def _run(self):
        self.parts = check()
        if self.parts["ok"]:
            try:
                self.speaker, self.listener = Speaker(self.choice), Listener()
            except Exception as e:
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
        """Does the next thing; returns 0 to go again, seconds until something is due, or None."""
        with self.lock:
            ev = self.ev
            if ev is None:
                return None
            if ev["says"]:
                kind, line = "say", ev["says"].pop(0)
            elif ev["asks"] > 0 and ev["stage"] in ("verifying", "confirmed"):
                kind, line = ("first" if ev["asked"] == 0 else "ask"), self._question(ev)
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
                    self.ev = None
                return None
        if kind == "first":
            self._say(None)
        self._say(line)
        if kind in ("first", "ask"):
            self._listen(ev)
        return 0

    def _question(self, ev):
        if ev["asked"] == 0:
            ask = f"{ev['name']}, are you alright? Just say okay, or say help." if ev["name"] else "Are you alright? Just say okay, or say help."
            return ("This is a test. " if ev["test"] else "") + ask
        if ev["answer"] and ev["answer"]["result"] == UNCLEAR:
            return "Sorry, I didn't quite catch that. Just say okay, or say help."
        return "I didn't hear you. Are you alright? Just say okay, or say help."

    def _say(self, line):
        """A line on the room speaker; None for the chime that comes before the first question."""
        try:
            if line is None:
                getattr(self.speaker, "chime", lambda: None)()
            else:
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
                return
            result = ev["injected"] or sort_words(heard)
            if ev["stage"] == "done" and result == NONE:
                return
            entry = self._answer(ev, result)
        self.on_change(ev["id"], entry)

    def _answer(self, ev, result):
        """Keeps the answer on the check-in (called with the lock held) and returns it for the event's history."""
        entry = {"t": time.time(), "type": "answer", "result": result}
        ev["answer"] = entry
        if result in (HELP, OKAY):
            ev["asks"] = 0
            if ev["stage"] != "done":
                ev["says"].insert(0, "I heard you. Help is coming. Try to keep still." if result == HELP
                                  else "Thank you. Someone will still come and check on you.")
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
    speaker.chime()
    speaker.say("This is a test of the room speaker. Just say okay, or say help.")
    print(f"\nListening for {LISTEN_SEC} seconds...")
    heard = listener.listen(LISTEN_SEC, threading.Event())
    print(f"Heard: {heard or '(nothing)'}\nSorted as: {sort_words(heard)}")
    return 0


def _mics():
    import sounddevice as sd
    api = sd.query_devices(kind="input")["hostapi"]
    try:
        chosen = mic()
    except LookupError as e:
        chosen = None
        print(e)
    default = sd.query_devices(kind="input")["index"]
    for i, d in enumerate(sd.query_devices()):
        if d["max_input_channels"] > 0 and d["hostapi"] == api:
            mark = "  <- in use" if i == (default if chosen is None else chosen) else ""
            print(f"  {i:>3}  {d['name']}{mark}")
    print('\nTo use another one: set VOICE_MIC to part of its name (or its number), e.g.  set VOICE_MIC=UGREEN')
    return 0


def _voices():
    have = voices()
    for k, (name, sound, file) in VOICES.items():
        print(f"  {k:<8} {'ok     ' if k in have else 'MISSING'}  {name}: {sound}{'' if file is None else '  (' + file + ')'}")
    print(f"\nPiper voices go in {PIPER_DIR}:  python -m piper.download_voices --download-dir {PIPER_DIR} <voice>")
    return 0


if __name__ == "__main__":
    if "--test" in sys.argv[1:]:
        sys.exit(_test())
    if "--mics" in sys.argv[1:]:
        sys.exit(_mics())
    if "--voices" in sys.argv[1:]:
        sys.exit(_voices())
    print(__doc__)
