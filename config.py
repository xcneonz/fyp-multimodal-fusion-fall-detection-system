"""
Central settings. Every script imports from here,
(phone IP, camera connected, sensor names)  
"""
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW_DIR = ROOT / "data" / "raw"


def _flag(env_name, default):
    """Lets you override a switch from the terminal without editing the file."""
    val = os.environ.get(env_name)
    return default if val is None else val == "1"


# ---- switches
# No camera yet -> True (fake thermal frames)

USE_MOCK_THERMAL = _flag("MOCK_THERMAL", True)
USE_MOCK_IMU = _flag("MOCK_IMU", False)

# ---- thermal camera (MLX90640)  
THERMAL_ROWS, THERMAL_COLS = 24, 32
THERMAL_HZ = 8          

# ---- phone IMU (Phyphox remote access)  
PHONE_URL = "http://192.168.1.42:8080"   


IMU_STREAMS = {
    "acc": {"time": "acc_time", "channels": ["accX", "accY", "accZ"]},
    "gyr": {"time": "gyr_time", "channels": ["gyrX", "gyrY", "gyrZ"]},
}

# ---- activities 

ACTIVITY_LABELS = [
    "fall_forward", "fall_backward", "fall_side", "fall_slow_collapse",
    "sit_quickly", "bend_pick_up", "kneel", "lie_down_deliberate", "walking",
]
NUM_CLASSES = len(ACTIVITY_LABELS)

PROCESSED_DIR = ROOT / "data" / "processed"
MODEL_DIR = ROOT / "model" / "artifacts"

# a window = one training example. Thermal frames are the "clock" since they're
# the slower stream; IMU gets resampled onto a fixed-length grid per window.

WINDOW_FRAMES = 8          # thermal frames per window (~1s at 8fps)
WINDOW_STRIDE = 4          # frames to slide forward each window (50% overlap)
IMU_SAMPLES_PER_WINDOW = 100

# post-fall verification window from the IR (Section 3.4)
VERIFICATION_SEC = 25