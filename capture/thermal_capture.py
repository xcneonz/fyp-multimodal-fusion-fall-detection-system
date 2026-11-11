"""The two heat sensors (32x24 and 80x62), simulated from the webcam; see docs/thermal-simulation.md."""
import os
import time
from pathlib import Path

import numpy as np

from config import THERMAL_ROWS, THERMAL_COLS, THERMAL_HZ, THERMAL_SOURCE, WEBCAM_INDEX

MODEL_PATH = Path(__file__).resolve().parent / "models" / "selfie_segmentation.tflite"

FIXED_NOISE_C = 0.08               # fixed-pattern noise, deg C
FRAME_NOISE_C = 0.12               # temporal noise, deg C
BLUR_SIGMA = 0.6                   # optical blur, sensor pixels
TURNED_SURE = 0.6                  # turned passes only count above this (they see furniture as someone lying)
MIN_PIECE = 0.01                   # warm pieces under 1% of the view, or a fifth of the biggest, are dropped
PIECE_CORE = 0.3
SHADE_SIGMA = 1.0                  # clothing shade blur, sensor pixels
SCENE_C = 0.6                      # deg C per 64 grey levels: lit surfaces, screens and lamps a little warmer than shade
SCENE_COOL_C = 1.2                 # furniture and shade read up to this much cooler than the room...
SCENE_WARM_C = 0.6                 # ...and lamps or screens at most this much warmer, far under a body (WARM_ABOVE 2.5)
SCENE_RATE = 0.05                  # per frame, how fast the room picture follows the camera where nobody is
SCENE_SIGMA = 1.5                  # heat spreads: room detail is softer than the camera's, work pixels
VIEW_RATE = 0.25                   # per frame, how fast the room shown on screen follows the camera where nobody is
VIEW_SIGMA = 1.0                   # 80x62 pixels: soft shapes, never colours, patterns or text


class _RateLimiter:
    def __init__(self, hz):
        self.period = 1.0 / hz
        self.next_t = time.time()

    def wait(self):
        now = time.time()
        if now < self.next_t:
            time.sleep(self.next_t - now)
        self.next_t = max(self.next_t + self.period, time.time())


class _Segmenter:
    """Person probability mask from the MediaPipe selfie model."""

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
        self.size = int(self.inp["shape"][1])

    def _run(self, x):
        self.it.set_tensor(self.inp["index"], x[None])
        self.it.invoke()
        return self.it.get_tensor(self.out["index"])[0, ..., 0]

    def mask(self, rgb, cv2):
        x = cv2.resize(rgb, (self.size, self.size)).astype(np.float32) / 255.0
        m = self._run(x)
        m_cw = np.rot90(self._run(np.ascontiguousarray(np.rot90(x, -1))), 1)
        m_ccw = np.rot90(self._run(np.ascontiguousarray(np.rot90(x, 1))), -1)
        turned = np.maximum(m_cw, m_ccw)
        return np.maximum(m, np.where(turned >= TURNED_SURE, turned, 0))


class WebcamThermal:
    """Body mask -> temperatures -> sensor grid -> optical blur -> noise."""
    ROWS, COLS = THERMAL_ROWS, THERMAL_COLS
    SOURCE, LABEL = "webcam", "Thermal sensor, 32×24"

    def __init__(self, index=WEBCAM_INDEX):
        self.WORK_W, self.WORK_H = 2 * self.COLS, 2 * self.ROWS
        import cv2
        self.cv2 = cv2
        backend = cv2.CAP_DSHOW if os.name == "nt" else cv2.CAP_ANY
        self.cap = cv2.VideoCapture(index, backend)
        if not self.cap.isOpened():
            raise RuntimeError(f"No camera found at index {index}. Set WEBCAM_INDEX in config.py.")
        self.cap.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
        self.cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
        self.rate = _RateLimiter(THERMAL_HZ)
        self.segmenter = _Segmenter()
        rng = np.random.default_rng(7)
        self.fixed_noise = rng.normal(0, FIXED_NOISE_C, (self.ROWS, self.COLS)).astype(np.float32)
        rows = np.linspace(0.6, -0.2, self.WORK_H, dtype=np.float32)[:, None]   # warmer near the ceiling
        self.room = 23.2 + rows + np.zeros((self.WORK_H, self.WORK_W), np.float32)
        self.scene = None
        self.view = None
        self.room_view = None
        self.prev_mask = None

    def _body_mask(self, bgr):
        cv2 = self.cv2
        m = self.segmenter.mask(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB), cv2)
        m = cv2.resize(m, (self.WORK_W, self.WORK_H), interpolation=cv2.INTER_AREA)
        m = self._whole_people(np.clip((m - 0.25) / 0.5, 0, 1).astype(np.float32))
        if self.prev_mask is not None:
            m = 0.6 * m + 0.4 * self.prev_mask
        self.prev_mask = m
        return m

    def _whole_people(self, m):
        """Drops stray pieces and faint haze away from the people kept."""
        cv2 = self.cv2
        n, lab, stats, _ = cv2.connectedComponentsWithStats((m > PIECE_CORE).astype(np.uint8), connectivity=8)
        if n <= 1:
            return np.zeros_like(m)
        areas = stats[1:, cv2.CC_STAT_AREA]
        keep = 1 + np.nonzero((areas >= MIN_PIECE * m.size) & (areas >= 0.2 * areas.max()))[0]
        near = cv2.dilate(np.isin(lab, keep).astype(np.uint8), np.ones((3, 3), np.uint8))
        return m * near

    def _room_temperature(self, small, body):
        """The room with its furniture faintly visible, learned only where nobody is."""
        cv2 = self.cv2
        g = cv2.GaussianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), SCENE_SIGMA)
        d = np.clip((g - np.median(g)) / 64 * SCENE_C, -SCENE_COOL_C, SCENE_WARM_C)
        if self.scene is None:
            self.scene = d
        else:
            self.scene += SCENE_RATE * (1 - body) * (d - self.scene)
        return self.room + self.scene

    def _room_view(self, bgr, body):
        """The room's shapes for the screen only (0-255, sensor grid); detection never sees this."""
        cv2 = self.cv2
        g = cv2.resize(cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY), (self.COLS, self.ROWS), interpolation=cv2.INTER_AREA)
        g = cv2.GaussianBlur(g.astype(np.float32), (0, 0), VIEW_SIGMA * self.COLS / 80)
        near = cv2.dilate(cv2.resize(body, (self.COLS, self.ROWS), interpolation=cv2.INTER_AREA), np.ones((3, 3), np.uint8))
        free = (near < 0.05).astype(np.float32)
        if self.view is None:
            self.view = g
        else:
            self.view += VIEW_RATE * free * (g - self.view)
        lo, hi = np.percentile(self.view, (2, 98))
        return np.clip((self.view - lo) / max(hi - lo, 1) * 255, 0, 255)

    def _to_temperature(self, bgr, body):
        cv2 = self.cv2
        small = cv2.resize(bgr, (self.WORK_W, self.WORK_H), interpolation=cv2.INTER_AREA)
        ycc = cv2.cvtColor(small, cv2.COLOR_BGR2YCrCb).astype(np.float32)
        y, cr, cb = ycc[..., 0], ycc[..., 1], ycc[..., 2]
        y = cv2.GaussianBlur(y, (0, 0), 2 * SHADE_SIGMA)
        skin = ((cr > 135) & (cr < 180) & (cb > 85) & (cb < 135)).astype(np.float32)
        skin = cv2.GaussianBlur(skin, (3, 3), 0)
        clothes = 30.2 + (128 - y) / 128 * 0.8          # skin ~34 C, clothing ~29-31 C
        body_t = clothes * (1 - skin) + 33.8 * skin
        temp = self._room_temperature(small, body) * (1 - body) + body_t * body
        grid = cv2.resize(temp, (self.COLS, self.ROWS), interpolation=cv2.INTER_AREA)
        grid = cv2.GaussianBlur(grid, (3, 3), BLUR_SIGMA)
        grid += self.fixed_noise + np.random.normal(0, FRAME_NOISE_C, grid.shape).astype(np.float32)
        return grid.astype(np.float32)

    def read(self):
        self.rate.wait()
        ok, bgr = self.cap.read()
        if not ok or bgr is None:
            return None, None
        body = self._body_mask(bgr)
        frame = self._to_temperature(bgr, body)
        self.room_view = self._room_view(bgr, body)
        del bgr
        return time.time(), frame

    def info(self):
        return {"source": self.SOURCE, "label": self.LABEL, "grid": [self.ROWS, self.COLS]}

    def close(self):
        try:
            self.cap.release()
        except Exception:
            pass

    def __del__(self):
        self.close()


class Waveshare80Thermal(WebcamThermal):
    ROWS, COLS = 62, 80
    SOURCE, LABEL = "webcam80", "Thermal sensor, 80×62"


SOURCES = {"webcam": WebcamThermal, "webcam80": Waveshare80Thermal}
CHOICES = {k: v.LABEL for k, v in SOURCES.items()}


def make_thermal(source=THERMAL_SOURCE):
    if source not in SOURCES:
        raise ValueError(f"THERMAL_SOURCE must be one of {list(SOURCES)}, got '{source}'")
    return SOURCES[source]()


def close(cam):
    fn = getattr(cam, "close", None)
    if fn:
        fn()
