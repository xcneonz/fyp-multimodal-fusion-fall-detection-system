"""
Runs the trained model live, on the same 1-second windows it was trained on.

Every half second: the last 8 thermal frames + the IMU samples from the same moment are
normalised with the training statistics and sent through the model. The result is a
probability for each of the 13 activities. Adding up the four fall activities gives the
fall probability, which the detector uses instead of the hand-written rules.

Models live in model/artifacts/<name>/ (written by model/compare.py), each with:
    model.keras / model.tflite / model.pkl.gz the trained model
    norm_stats.json                          normalisation used in training
    meta.json                                labels, metrics, when it was trained
model/artifacts/active.json says which one the dashboard uses (picked on the Model page).
"""
import json
import pickle
import threading
import time
from collections import deque

import numpy as np

from config import ACTIVITY_LABELS, IMU_STREAMS, MODEL_DIR, WINDOW_FRAMES, WINDOW_STRIDE
from preprocessing.normalize import apply_stats, load_stats
from preprocessing.windowing import imu_window, sort_stream, window_end

ACTIVE_FILE = MODEL_DIR / "active.json"
CANDIDATES = ["cnn3d", "cnn_lstm", "random_forest"]


def available():
    """Trained models found on disk, with their saved test metrics."""
    out = []
    for name in CANDIDATES:
        d = MODEL_DIR / name
        if not (d / "meta.json").exists():
            continue
        meta = json.loads((d / "meta.json").read_text())
        meta["name"] = name
        out.append(meta)
    return out


def active_name():
    best = MODEL_DIR / "comparison" / "best.json"
    # a model picked on the Model page wins, until the models are retrained (then the new best takes over)
    if ACTIVE_FILE.exists() and not (best.exists() and best.stat().st_mtime > ACTIVE_FILE.stat().st_mtime):
        try:
            name = json.loads(ACTIVE_FILE.read_text()).get("name")
            if (MODEL_DIR / str(name) / "meta.json").exists():
                return name
        except Exception:
            pass
    if best.exists():
        return json.loads(best.read_text()).get("best")
    names = [m["name"] for m in available()]
    return names[0] if names else None


def set_active(name):
    ACTIVE_FILE.parent.mkdir(parents=True, exist_ok=True)
    ACTIVE_FILE.write_text(json.dumps({"name": name, "ts": time.time()}))


class _Predictor:
    """One loaded model: predict(Xt (8,24,32), Xi (100,6)) -> probabilities (13,)."""

    def __init__(self, name):
        d = MODEL_DIR / name
        self.name = name
        self.meta = json.loads((d / "meta.json").read_text())
        self.stats = load_stats(d / "norm_stats.json")
        labels = self.meta.get("labels", ACTIVITY_LABELS)
        if list(labels) != list(ACTIVITY_LABELS):
            raise RuntimeError("This model was trained with a different activity list. Retrain it: python -m model.compare")
        self.kind = None
        if name == "random_forest":
            from model.models import window_features
            self.features = window_features
            if (d / "model.pkl.gz").exists():
                import gzip
                self.rf = pickle.loads(gzip.decompress((d / "model.pkl.gz").read_bytes()))
            else:
                self.rf = pickle.loads((d / "model.pkl").read_bytes())
            self.rf.n_jobs = 1
            self.kind = "sklearn"
        else:
            err = None
            if (d / "model.tflite").exists():          # small and fast, and doesn't care about the Keras version
                try:
                    try:
                        from ai_edge_litert.interpreter import Interpreter
                    except ImportError:
                        import tensorflow as tf
                        Interpreter = tf.lite.Interpreter
                    self.it = Interpreter(model_path=str(d / "model.tflite"))
                    self.it.allocate_tensors()
                    ins = {x["name"]: x for x in self.it.get_input_details()}
                    self.in_t = next(v for k, v in ins.items() if "thermal" in k)
                    self.in_i = next(v for k, v in ins.items() if "imu" in k)
                    self.out = self.it.get_output_details()[0]
                    self.kind = "tflite"
                except Exception as e:
                    err = e
            if self.kind is None and (d / "weights.npz").exists():
                try:                                     # rebuild from the code + plain weights: any Keras version
                    import tensorflow as tf
                    from model.models import build
                    km = build(name)
                    with np.load(d / "weights.npz") as w:
                        km.set_weights([w[f"arr_{i}"] for i in range(len(w.files))])
                    self.km = km
                    self.fn = tf.function(lambda a, b: km([a, b], training=False), reduce_retracing=True)
                    self.kind = "keras"
                except Exception as e:
                    err = e
            if self.kind is None:
                try:
                    import tensorflow as tf
                    self.km = tf.keras.models.load_model(d / "model.keras")
                    km = self.km                                    # compiled once: ~10x faster than eager calls
                    self.fn = tf.function(lambda a, b: km([a, b], training=False), reduce_retracing=True)
                    self.kind = "keras"
                except Exception as e:
                    raise RuntimeError(f"Couldn't load the {name} model ({type(err or e).__name__}: {str(err or e)[:160]}). "
                                       "Retrain it on this laptop: python -m model.compare") from e

    def predict(self, Xt, Xi):
        # exactly the steps training used: preprocessing/normalize.py, then model/models.py
        Xt, Xi = apply_stats(Xt, Xi, self.stats)
        if self.meta.get("thermal_background") == "per_frame_median":
            from model.models import remove_background
            Xt = remove_background(Xt)
        if self.kind == "sklearn":
            p = np.zeros(len(ACTIVITY_LABELS))
            p[self.rf.classes_] = self.rf.predict_proba(self.features(Xt[None], Xi[None]))[0]
            return p
        if self.kind == "tflite":
            self.it.set_tensor(self.in_t["index"], Xt[None, ..., None])
            self.it.set_tensor(self.in_i["index"], Xi[None])
            self.it.invoke()
            return self.it.get_tensor(self.out["index"])[0].astype(float)
        return self.fn(Xt[None, ..., None], Xi[None]).numpy()[0].astype(float)


class LiveModel:
    """Collects the live streams and keeps the latest prediction up to date (in its own thread)."""

    def __init__(self):
        self.lock = threading.Lock()
        self.frames = deque(maxlen=WINDOW_FRAMES * 3)               # (ts, frame)
        self.imu = {n: deque(maxlen=400) for n in IMU_STREAMS}      # (ts, xyz)
        self.pred = None            # the loaded _Predictor
        self.error = None
        self.loading = False
        self.probs = None           # latest probabilities (13,)
        self.smooth = None          # averaged over the last few predictions
        self.history = deque(maxlen=4)
        self.fall_history = deque(maxlen=120)                       # (ts, fall probability) for the live chart
        self.last_t = None
        self.ms = None
        self.frames_since = 0

    # ------------------------------------------------------------ feeding
    def add_thermal(self, ts, frame):
        with self.lock:
            self.frames.append((ts, np.asarray(frame, np.float32)))
            self.frames_since += 1

    def add_imu(self, name, ts, vals):
        if name not in self.imu:
            return
        with self.lock:
            q = self.imu[name]
            for t, v in zip(np.asarray(ts, float), np.asarray(vals, float)):
                q.append((t, v))

    # ------------------------------------------------------------ model
    def load(self, name=None):
        name = name or active_name()
        self.loading = True
        try:
            if not name:
                raise RuntimeError("No trained model yet. Run: python -m model.compare")
            try:
                pred = _Predictor(name)
            except Exception as first:                   # try the other trained models before giving up
                pred = None
                for other in [m["name"] for m in available() if m["name"] != name]:
                    try:
                        pred = _Predictor(other)
                        break
                    except Exception:
                        continue
                if pred is None:
                    raise first
            with self.lock:
                self.pred, self.error = pred, None
                self.probs = self.smooth = None
                self.history.clear()
        except Exception as e:
            with self.lock:
                self.pred, self.error = None, str(e)
        finally:
            self.loading = False
        return self.pred is not None

    @property
    def ready(self):
        return self.pred is not None

    def _window(self):
        """The newest 8 frames and the IMU over the same time (100 samples, 6 channels),
        cut by the same code that cut the training windows (preprocessing/windowing.py)."""
        with self.lock:
            if len(self.frames) < WINDOW_FRAMES:
                return None
            frames = list(self.frames)[-WINDOW_FRAMES:]
            imu = {n: list(q) for n, q in self.imu.items()}
        ts = np.array([f[0] for f in frames])
        Xt = np.stack([f[1] for f in frames])
        streams = {}
        for name in IMU_STREAMS:
            if imu[name]:
                streams[name] = sort_stream([r[0] for r in imu[name]], [r[1] for r in imu[name]])
            else:                                   # nothing from this sensor: all-NaN, like in training
                streams[name] = (np.zeros(0), np.zeros((0, len(IMU_STREAMS[name]["channels"]))))
        return Xt, imu_window(streams, ts[0], window_end(ts, len(ts)), ts[-1])

    def step(self):
        """Predict if 4 new frames have arrived since last time (a window every half second at 8 fps)."""
        if not self.pred or self.frames_since < WINDOW_STRIDE:
            return False
        w = self._window()
        if w is None:
            return False
        self.frames_since = 0
        t0 = time.perf_counter()
        try:
            p = self.pred.predict(*w)
        except Exception as e:
            self.error = f"Prediction failed: {e}"
            return False
        self.ms = (time.perf_counter() - t0) * 1000
        with self.lock:
            self.probs = p
            self.history.append(p)
            self.smooth = np.mean(self.history, axis=0)
            self.last_t = time.time()
            self.fall_history.append((self.last_t, float(self.fall_prob(p))))
        return True

    @staticmethod
    def fall_prob(p):
        return float(sum(p[i] for i, l in enumerate(ACTIVITY_LABELS) if l.startswith("fall")))

    def recent_fall(self, n=2):
        """Fall probability of the last n predictions (newest last)."""
        with self.lock:
            return [self.fall_prob(p) for p in list(self.history)[-n:]]

    def snapshot(self):
        with self.lock:
            p = self.smooth if self.smooth is not None else self.probs
            fresh = self.last_t is not None and time.time() - self.last_t < 3
            d = {"ready": self.pred is not None, "name": self.pred.name if self.pred else active_name(),
                 "kind": self.pred.kind if self.pred else None, "error": self.error, "loading": self.loading,
                 "fresh": fresh, "ms": round(self.ms, 1) if self.ms else None}
            if p is not None and fresh:
                order = np.argsort(p)[::-1]
                d["probs"] = {ACTIVITY_LABELS[i]: round(float(p[i]), 3) for i in range(len(p))}
                d["top"] = ACTIVITY_LABELS[int(order[0])]
                d["top_p"] = round(float(p[order[0]]), 3)
                d["fall_p"] = round(self.fall_prob(p), 3)
                d["fall_now"] = round(self.fall_prob(self.probs), 3)
            d["fall_history"] = [[round(t, 2), round(v, 3)] for t, v in list(self.fall_history)[-60:]]
            return d
