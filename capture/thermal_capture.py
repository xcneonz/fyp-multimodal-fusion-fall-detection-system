"""
Thermal camera. Two versions with the SAME interface 
    - MockThermal : fake frames (a warm blob drifting around)
    - RealThermal : the MLX90640 through the MCP2221A USB-I2C bridge
 
frame is a float32 array of shape (24, 32), temperatures in Celsius.
"""
import os
import time
import numpy as np

from config import THERMAL_ROWS, THERMAL_COLS, THERMAL_HZ, USE_MOCK_THERMAL


class MockThermal:
    def __init__(self):
        self.t = 0.0

    def read(self):
        time.sleep(1.0 / THERMAL_HZ)          # real sensor also blocks until the next frame
        self.t += 1.0 / THERMAL_HZ
        frame = np.random.normal(24.0, 0.3, (THERMAL_ROWS, THERMAL_COLS)).astype(np.float32)
        cx = THERMAL_COLS / 2 + 8 * np.sin(self.t / 3)
        cy = THERMAL_ROWS / 2
        yy, xx = np.mgrid[0:THERMAL_ROWS, 0:THERMAL_COLS]
        frame += 9 * np.exp(-(((xx - cx) / 3) ** 2 + ((yy - cy) / 6) ** 2) / 2)
        return time.time(), frame


class RealThermal:
    def __init__(self):
        # tells Adafruit's Blinka library to use the MCP2221A bridge
        os.environ.setdefault("BLINKA_MCP2221", "1")
        import board
        import busio
        import adafruit_mlx90640

        # If you get I2C errors, try 100000 here. The bridge is slower than a Raspberry Pi.
        i2c = busio.I2C(board.SCL, board.SDA, frequency=400000)
        self.sensor = adafruit_mlx90640.MLX90640(i2c)
        self.sensor.refresh_rate = adafruit_mlx90640.RefreshRate.REFRESH_8_HZ

    def read(self):
        frame = np.zeros(THERMAL_ROWS * THERMAL_COLS, dtype=np.float32)
        try:
            self.sensor.getFrame(frame)
        except ValueError:
            return None, None                 
        return time.time(), frame.reshape(THERMAL_ROWS, THERMAL_COLS)


def make_thermal():
    return MockThermal() if USE_MOCK_THERMAL else RealThermal()


if __name__ == "__main__":
    cam = make_thermal()
    print("mock" if USE_MOCK_THERMAL else "REAL camera", "- ctrl+C to stop")
    last = time.time()
    while True:
        ts, f = cam.read()
        if f is not None:
            print(f"fps={1 / (ts - last):.1f}  min={f.min():.1f}  max={f.max():.1f}  mean={f.mean():.1f}")
            last = ts