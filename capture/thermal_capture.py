"""
Thermal sources. All three have the same interface, so the rest of the
project never knows which one it is talking to:

    read()  -> (timestamp, frame)   frame = float32 (24, 32) in deg C, or (None, None)
    info()  -> dict for the dashboard (source name, mode, notes)

    SyntheticThermal : fake warm blob, no hardware
    WebcamThermal    : webcam -> body mask -> simulated 32x24 heat map
    MLX90640Thermal  : the real sensor via the MCP2221A USB-I2C adapter

Pick one with THERMAL_SOURCE in config.py.

Privacy: WebcamThermal keeps each webcam image only long enough to find the
body, then throws it away. Only the 32x24 temperature grid leaves this file,
the same thing the real sensor would give.
"""
import os
import threading
import time
from pathlib import Path

import numpy as np

from config import THERMAL_ROWS, THERMAL_COLS, THERMAL_HZ, THERMAL_SOURCE, WEBCAM_INDEX

MODEL_PATH = Path(__file__).resolve().parent / "models" / "selfie_segmentation.tflite"


class _RateLimiter:
    """Keeps a source at THERMAL_HZ, like the real sensor's refresh rate."""

    def __init__(self, hz):
        self.period = 1.0 / hz
        self.next_t = time.time()

    def wait(self):
        now = time.time()
        if now < self.next_t:
            time.sleep(self.next_t - now)
        self.next_t = max(self.next_t + self.period, time.time())


# ---------------------------------------------------------------- synthetic
class SyntheticThermal:
    def __init__(self):
        self.t = 0.0
        self.rate = _RateLimiter(THERMAL_HZ)

    def read(self):
        self.rate.wait()
        self.t += 1.0 / THERMAL_HZ
        frame = np.random.normal(23.5, 0.15, (THERMAL_ROWS, THERMAL_COLS)).astype(np.float32)
        cx = THERMAL_COLS / 2 + 8 * np.sin(self.t / 3)
        yy, xx = np.mgrid[0:THERMAL_ROWS, 0:THERMAL_COLS]
        frame += 9 * np.exp(-(((xx - cx) / 3) ** 2 + ((yy - THERMAL_ROWS / 2) / 6) ** 2) / 2)
        return time.time(), frame

    def info(self):
        return {"source": "synthetic", "label": "Synthetic test pattern", "simulated": True,
                "mode": "random warm blob"}

    def recalibrate(self):
        pass


# ---------------------------------------------------------------- webcam
class _Segmenter:
    """Person probability mask from the MediaPipe selfie model (bundled, 250 KB).
    Runs with ai-edge-litert if installed, otherwise TensorFlow's TFLite."""

    def __init__(self):
        try:
            from ai_edge_litert.interpreter import Interpreter
        except ImportError:
            import warnings
            warnings.filterwarnings("ignore", message=".*tf.lite.Interpreter is deprecated.*")
            import tensorflow as tf
            Interpreter = tf.lite.Interpreter
        self.it = Interpreter(model_path=str(MODEL_PATH))
        self.it.allocate_tensors()
        self.inp = self.it.get_input_details()[0]
        self.out = self.it.get_output_details()[0]
        self.size = int(self.inp["shape"][1])        # 256

    def _run(self, x):
        self.it.set_tensor(self.inp["index"], x[None])
        self.it.invoke()
        return self.it.get_tensor(self.out["index"])[0, ..., 0]

    def mask(self, rgb, cv2):
        # The model was trained on upright people and misses someone lying on
        # the floor, which is exactly the case we care about. So it also looks
        # at the image turned 90 degrees both ways and keeps the strongest answer.
        x = cv2.resize(rgb, (self.size, self.size)).astype(np.float32) / 255.0
        m = self._run(x)
        m_cw = np.rot90(self._run(np.ascontiguousarray(np.rot90(x, -1))), 1)
        m_ccw = np.rot90(self._run(np.ascontiguousarray(np.rot90(x, 1))), -1)
        return np.maximum(m, np.maximum(m_cw, m_ccw))


class _BackgroundMasker:
    """Fallback when no TFLite runtime is available: compares each frame with a
    learned empty-room background. Step out of view while it calibrates."""

    def __init__(self):
        self.bg = None
        self.calib = []
        self.calibrating = True

    def reset(self):
        self.bg, self.calib, self.calibrating = None, [], True

    def mask(self, small_lab):
        f = small_lab.astype(np.float32)
        if self.calibrating:
            self.calib.append(f)
            if len(self.calib) >= 16:
                self.bg = np.median(np.stack(self.calib), axis=0)
                self.calibrating = False
            return np.zeros(f.shape[:2], np.float32)
        diff = np.abs(f - self.bg).sum(axis=2)
        m = np.clip((diff - 18) / 20, 0, 1)
        # learn slowly where nobody is, so lighting drift is absorbed but a
        # person lying still does not fade into the background
        still_bg = (m < 0.1)[..., None]
        self.bg = np.where(still_bg, self.bg * 0.98 + f * 0.02, self.bg)
        return m


class WebcamThermal:
    WORK_W, WORK_H = 64, 48        # body mask is built at 2x the sensor resolution

    def __init__(self, index=WEBCAM_INDEX):
        import cv2
        self.cv2 = cv2
        backend = cv2.CAP_DSHOW if os.name == "nt" else cv2.CAP_ANY
        self.cap = cv2.VideoCapture(index, backend)
        if not self.cap.isOpened():
            raise RuntimeError(f"No webcam found at index {index}. Set WEBCAM_INDEX in config.py, "
                               "or use THERMAL_SOURCE='synthetic'.")
        self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
        self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
        self.rate = _RateLimiter(THERMAL_HZ)
        self.lock = threading.Lock()

        try:
            self.segmenter = _Segmenter()
            self.mode = "body segmentation"
        except Exception as e:                          # no TFLite runtime installed
            self.segmenter = None
            self.bg_masker = _BackgroundMasker()
            self.mode = "background difference"
            self.mode_note = f"segmentation unavailable ({type(e).__name__})"

        # things that stay fixed for the session, like a real sensor's quirks
        rng = np.random.default_rng(7)
        self.fixed_noise = rng.normal(0, 0.08, (THERMAL_ROWS, THERMAL_COLS)).astype(np.float32)
        rows = np.linspace(0.6, -0.2, self.WORK_H, dtype=np.float32)[:, None]   # warmer near ceiling
        self.room = 23.2 + rows + np.zeros((self.WORK_H, self.WORK_W), np.float32)
        self.prev_mask = None

    def _body_mask(self, bgr):
        cv2 = self.cv2
        if self.segmenter is not None:
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            m = self.segmenter.mask(rgb, cv2)
            m = cv2.resize(m, (self.WORK_W, self.WORK_H), interpolation=cv2.INTER_AREA)
        else:
            small = cv2.resize(bgr, (self.WORK_W, self.WORK_H), interpolation=cv2.INTER_AREA)
            small = cv2.GaussianBlur(small, (3, 3), 0)
            with self.lock:
                m = self.bg_masker.mask(cv2.cvtColor(small, cv2.COLOR_BGR2LAB))
        m = np.clip((m - 0.25) / 0.5, 0, 1).astype(np.float32)
        # a little temporal smoothing, a thermopile can't flicker like a camera mask
        if self.prev_mask is not None:
            m = 0.6 * m + 0.4 * self.prev_mask
        self.prev_mask = m
        return m

    def _to_temperature(self, bgr, body):
        cv2 = self.cv2
        small = cv2.resize(bgr, (self.WORK_W, self.WORK_H), interpolation=cv2.INTER_AREA)
        ycc = cv2.cvtColor(small, cv2.COLOR_BGR2YCrCb).astype(np.float32)
        y, cr, cb = ycc[..., 0], ycc[..., 1], ycc[..., 2]
        skin = ((cr > 135) & (cr < 180) & (cb > 85) & (cb < 135)).astype(np.float32)
        skin = cv2.GaussianBlur(skin, (3, 3), 0)
        # bare skin ~34 C, clothing ~29-31 C (darker fabric reads a bit warmer)
        clothes = 30.2 + (128 - y) / 128 * 0.8
        body_t = clothes * (1 - skin) + 33.8 * skin
        temp = self.room * (1 - body) + body_t * body
        # the sensor sees each pixel as an average over its footprint, then optics blur it
        grid = cv2.resize(temp, (THERMAL_COLS, THERMAL_ROWS), interpolation=cv2.INTER_AREA)
        grid = cv2.GaussianBlur(grid, (3, 3), 0.6)
        grid += self.fixed_noise + np.random.normal(0, 0.12, grid.shape).astype(np.float32)
        return grid.astype(np.float32)

    def read(self):
        self.rate.wait()
        ok, bgr = self.cap.read()
        if not ok or bgr is None:
            return None, None
        frame = self._to_temperature(bgr, self._body_mask(bgr))
        del bgr                          # the webcam image is not kept anywhere
        return time.time(), frame

    def recalibrate(self):
        if self.segmenter is None:
            with self.lock:
                self.bg_masker.reset()

    def calibrating(self):
        return self.segmenter is None and self.bg_masker.calibrating

    def info(self):
        d = {"source": "webcam", "label": "Webcam (simulated thermal)", "simulated": True,
             "mode": self.mode, "can_recalibrate": self.segmenter is None,
             "calibrating": self.calibrating()}
        if self.segmenter is None:
            d["note"] = self.mode_note
        return d

    def __del__(self):
        try:
            self.cap.release()
        except Exception:
            pass


# ---------------------------------------------------------------- real sensor
class MLX90640Thermal:
    def __init__(self):
        os.environ.setdefault("BLINKA_MCP2221", "1")   # route Blinka through the MCP2221A
        import board
        import busio
        import adafruit_mlx90640

        # if you get I2C errors, try 100000 here
        i2c = busio.I2C(board.SCL, board.SDA, frequency=400000)
        self.sensor = adafruit_mlx90640.MLX90640(i2c)
        self.sensor.refresh_rate = adafruit_mlx90640.RefreshRate.REFRESH_8_HZ

    def read(self):
        frame = np.zeros(THERMAL_ROWS * THERMAL_COLS, dtype=np.float32)
        try:
            self.sensor.getFrame(frame)
        except ValueError:
            return None, None                 # occasional bad read, skip it
        return time.time(), frame.reshape(THERMAL_ROWS, THERMAL_COLS)

    def info(self):
        return {"source": "mlx90640", "label": "MLX90640 thermal camera", "simulated": False,
                "mode": "32x24 thermopile array"}

    def recalibrate(self):
        pass


SOURCES = {"synthetic": SyntheticThermal, "webcam": WebcamThermal, "mlx90640": MLX90640Thermal}


def make_thermal(source=THERMAL_SOURCE):
    if source not in SOURCES:
        raise ValueError(f"THERMAL_SOURCE must be one of {list(SOURCES)}, got '{source}'")
    return SOURCES[source]()


if __name__ == "__main__":
    cam = make_thermal()
    print(cam.info(), "- ctrl+C to stop")
    last = time.time()
    while True:
        ts, f = cam.read()
        if f is not None:
            print(f"fps={1 / max(ts - last, 1e-3):.1f}  min={f.min():.1f}  max={f.max():.1f}  "
                  f"mean={f.mean():.1f}")
            last = ts
