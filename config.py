"""Central settings."""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW_DIR = ROOT / "data" / "raw"
PROCESSED_DIR = ROOT / "data" / "processed"
MODEL_DIR = ROOT / "model" / "artifacts"


def _env(name, default):
    return os.environ.get(name, default)


SITE = _env("KINEMERA_SITE", "").strip().lower()
DEV = _env("KINEMERA_DEV", "0") == "1"
DATA_DIR = ROOT / "data" / "sites" / SITE if SITE else ROOT / "data"
DB_PATH = DATA_DIR / "events.db"


THERMAL_SOURCE = _env("THERMAL_SOURCE", "webcam")      # "webcam" (32x24) or "webcam80" (80x62)
WEBCAM_INDEX = int(_env("WEBCAM_INDEX", "0"))   # try 1 if you have more than one camera

THERMAL_ROWS, THERMAL_COLS = 24, 32
THERMAL_HZ = 8

VOSK_MODEL_DIR = ROOT / "models" / "vosk"    # the voice check-in's speech model (see the README), unpacked here

USE_MOCK_IMU = _env("MOCK_IMU", "0") == "1"
PHONE_URL = "http://192.168.100.38:8080"

IMU_STREAMS = {
    "acc": {"time": "acc_time", "channels": ["accX", "accY", "accZ"]},
    "gyr": {"time": "gyr_time", "channels": ["gyrX", "gyrY", "gyrZ"]},
}

ACTIVITY_LABELS = [
    "fall_forward", "fall_backward", "fall_side", "fall_slow_collapse",
    "sit_quickly", "bend_pick_up", "kneel", "lie_down_deliberate", "walking",
    "running", "stumble_recover", "jump", "sit_on_floor",
    "standing",
]
NUM_CLASSES = len(ACTIVITY_LABELS)
EXTERNAL_DIR = ROOT / "data" / "external"     # converted datasets from elsewhere (preprocessing/import_external.py)

RECORD_TARGET = 15

WINDOW_FRAMES = 8          # ~1 s at 8 fps
WINDOW_STRIDE = 4          # 50% overlap
IMU_SAMPLES_PER_WINDOW = 100

DASHBOARD_HOST = _env("DASHBOARD_HOST", "127.0.0.1")
DASHBOARD_PORT = int(_env("DASHBOARD_PORT", "5000"))

SMTP_HOST = _env("SMTP_HOST", "")
SMTP_PORT = int(_env("SMTP_PORT", "587"))
SMTP_USER = _env("SMTP_USER", "")
SMTP_PASSWORD = _env("SMTP_PASSWORD", "")
MAIL_FROM = _env("MAIL_FROM", SMTP_USER or "kinemera@localhost")

DEFAULT_SETTINGS = {
    "room_name": "Living Room",
    "person_name": "",
    "verification_sec": 3,
    "sensitivity": "standard",     # low / standard / high
}
COUNTDOWN_CHOICES = (3, 10, 30, 60)    # what the Settings page offers (any whole number of seconds 3-60 is accepted)
IMPACT_THRESHOLDS = {"low": 18.0, "standard": 12.0, "high": 8.0}
STILLNESS_STD = 0.6     # accel std below this (m/s^2) = not moving
STALE_AFTER_SEC = 5     # a sensor silent this long counts as offline
LYING_ALERT_SEC = 30    # lying still this long (no impact needed) starts the fall check

