import time
import numpy as np
import requests

from config import PHONE_URL, IMU_STREAMS, USE_MOCK_IMU


class PhyphoxClient:
    def __init__(self, url=PHONE_URL, streams=IMU_STREAMS):
        self.url = url
        self.streams = streams
        self.last_t = {name: -1.0 for name in streams}   # phone time of last sample we got
        self.errors = 0

    def poll(self):
        out = {}
        for name, s in self.streams.items():
            tbuf, chans = s["time"], s["channels"]
            t0 = self.last_t[name]
            query = f"{tbuf}={t0}" + "".join(f"&{c}={t0}|{tbuf}" for c in chans)
            try:
                r = requests.get(f"{self.url}/get?{query}", timeout=1.0)
                r.raise_for_status()
                buf = r.json()["buffer"]
                times = buf[tbuf]["buffer"]
                cols = [buf[c]["buffer"] for c in chans]
            except (requests.RequestException, KeyError, ValueError):
                self.errors += 1
                continue
            arrived = time.time()

            n = min([len(times)] + [len(c) for c in cols])
            if n == 0:
                continue
            times = np.array(times[:n], dtype=float)
            vals = np.array([c[:n] for c in cols], dtype=float).T
            keep = ~np.isnan(times) & ~np.isnan(vals).any(axis=1) & (times > t0)
            times, vals = times[keep], vals[keep]
            if len(times) == 0:
                continue

            self.last_t[name] = times[-1]
            out[name] = (arrived - (times[-1] - times), vals)
        return out


class MockPhyphox:
    """Fake phone (~100 Hz). Alternates sitting still and short walks so the
    dashboard has something to show. Each stream keeps its own clock."""
    RATE = 100

    def __init__(self, streams=IMU_STREAMS):
        self.streams = streams
        self.t0 = time.time()
        self.last = {name: self.t0 for name in streams}
        self.errors = 0

    def _walking(self, ts):
        return ((ts - self.t0) % 40) < 12      # walk 12 s out of every 40 s

    def poll(self):
        out = {}
        for name, s in self.streams.items():
            now = time.time()
            n = int((now - self.last[name]) * self.RATE)
            if n <= 0:
                continue
            ts = self.last[name] + np.arange(1, n + 1) / self.RATE
            self.last[name] += n / self.RATE
            vals = np.random.normal(0, 0.05, (n, len(s["channels"])))
            walk = self._walking(ts)[:, None]
            step = np.sin(2 * np.pi * 1.8 * ts)[:, None]
            if name == "acc":
                vals[:, 2] += 9.81
                vals += walk * step * np.array([0.6, 0.3, 1.8]) + walk * np.random.normal(0, 0.25, vals.shape)
            else:
                vals += walk * step * np.array([0.4, 0.8, 0.3])
            out[name] = (ts, vals)
        return out


def make_imu_client():
    return MockPhyphox() if USE_MOCK_IMU else PhyphoxClient()


if __name__ == "__main__":
    client = make_imu_client()
    print("mock" if USE_MOCK_IMU else f"phone at {PHONE_URL}", "- ctrl+C to stop")
    while True:
        for name, (ts, vals) in client.poll().items():
            print(f"{name}: {len(ts)} new samples, last = {np.round(vals[-1], 2)}")
        time.sleep(0.5)