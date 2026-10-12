"""
Central settings. Every script imports from here, so if something changes
(phone IP, camera, sensor names) you fix it in ONE place.

Settings you can change from the dashboard (room name, verification time,
sensitivity, sound) are saved in the database instead, see edge/db.py.
"""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW_DIR = ROOT / "data" / "raw"
PROCESSED_DIR = ROOT / "data" / "processed"
MODEL_DIR = ROOT / "model" / "artifacts"
DB_PATH = ROOT / "data" / "events.db"


def _env(name, default):
    return os.environ.get(name, default)


# ---- thermal source -------------------------------------------------------
# "webcam"    : webcam turned into a simulated 32x24 heat map (until the camera arrives)
# "synthetic" : fake warm blob, no hardware at all
# "mlx90640"  : the real thermal camera through the MCP2221A adapter
THERMAL_SOURCE = _env("THERMAL_SOURCE", "webcam")
WEBCAM_INDEX = int(_env("WEBCAM_INDEX", "0"))   # try 1 if you have more than one camera

THERMAL_ROWS, THERMAL_COLS = 24, 32
THERMAL_HZ = 8

# ---- phone IMU (Phyphox remote access) -----------------------------------
USE_MOCK_IMU = _env("MOCK_IMU", "0") == "1"
PHONE_URL = "http://192.168.100.38:8080"

# buffer names must match your Phyphox experiment
IMU_STREAMS = {
    "acc": {"time": "acc_time", "channels": ["accX", "accY", "accZ"]},
    "gyr": {"time": "gyr_time", "channels": ["gyrX", "gyrY", "gyrZ"]},
}

# ---- activities / model ---------------------------------------------------
ACTIVITY_LABELS = [
    "fall_forward", "fall_backward", "fall_side", "fall_slow_collapse",
    "sit_quickly", "bend_pick_up", "kneel", "lie_down_deliberate", "walking",
    # harder everyday movements the model must NOT alert on (also in the synthetic dataset)
    "running", "stumble_recover", "jump", "sit_on_floor",
    # standing still: the seconds before/after an action, so the model learns what "nothing happening" looks like
    "standing",
]
NUM_CLASSES = len(ACTIVITY_LABELS)
EXTERNAL_DIR = ROOT / "data" / "external"     # converted datasets from elsewhere (preprocessing/import_external.py)

# trials to aim for per activity on the dashboard's Record page
RECORD_TARGET = 15

# one window = one training example (thermal frames are the clock)
WINDOW_FRAMES = 8          # ~1 s at 8 fps
WINDOW_STRIDE = 4          # 50% overlap
IMU_SAMPLES_PER_WINDOW = 100

# ---- live dashboard -------------------------------------------------------
# "127.0.0.1" = only this laptop can open the dashboard.
# Set DASHBOARD_HOST=0.0.0.0 to let phones on the same Wi-Fi sign in (family, caregivers).
DASHBOARD_HOST = _env("DASHBOARD_HOST", "127.0.0.1")
DASHBOARD_PORT = 5000

# defaults for the dashboard's Settings page (first run only)
DEFAULT_SETTINGS = {
    "room_name": "Living Room",
    "person_name": "",
    "verification_sec": 25,        # IR section 3.4
    "sensitivity": "standard",     # low / standard / high
    "sound": True,
}
# impact threshold (m/s^2 away from normal) per sensitivity level
IMPACT_THRESHOLDS = {"low": 18.0, "standard": 12.0, "high": 8.0}
STILLNESS_STD = 0.6     # accel std below this (m/s^2) = not moving
STALE_AFTER_SEC = 5     # a sensor silent this long counts as offline
LYING_ALERT_SEC = 30    # lying still this long (no impact needed) starts the fall check

# keep the old name working for any script that still imports it
USE_MOCK_THERMAL = THERMAL_SOURCE != "mlx90640"
