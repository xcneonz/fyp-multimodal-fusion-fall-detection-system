import math
import os
import time
import numpy as np
import requests

from config import PHONE_URL, IMU_STREAMS, LOCATION_STREAM, USE_MOCK_IMU

LOCATION_NAMES = {
    "t": (LOCATION_STREAM["time"], "locTime", "location_time", "gps_time", "t"),
    "lat": (LOCATION_STREAM["channels"][0], "locLat", "latitude", "gpsLat"),
    "lon": (LOCATION_STREAM["channels"][1], "locLon", "longitude", "gpsLon"),
    "accuracy": (LOCATION_STREAM["channels"][2], "locAccuracy", "gpsAccuracy"),
}


class PhyphoxClient:
    """Reads the phone over Wi-Fi."""

    def __init__(self, url=PHONE_URL, streams=IMU_STREAMS):
        self.url = url.rstrip("/")
        self.streams = streams
        self.last_t = {name: None for name in streams}
        self.empty_polls = {name: 0 for name in streams}
        self.fails_in_a_row = 0
        self.problem = None
        self._buffer_names = None
        self._loc_names = None
        self._loc_checked = -1e9
        self.location_note = None

    def _get(self, query, timeout=2.0):
        r = requests.get(f"{self.url}/get?{query}", timeout=timeout)
        r.raise_for_status()
        return r.json()

    def available_buffers(self):
        """Buffer names the current Phyphox experiment actually has (asked once)."""
        if self._buffer_names is None:
            try:
                cfg = requests.get(f"{self.url}/config", timeout=2.0).json()
                self._buffer_names = [b["name"] for b in cfg.get("buffers", []) if "name" in b]
            except Exception:
                return []
        return self._buffer_names

    @staticmethod
    def _values(buf, key):
        entry = buf.get(key) if isinstance(buf, dict) else None
        vals = entry.get("buffer") if isinstance(entry, dict) else None
        return vals if isinstance(vals, list) else None

    def poll(self):
        """Returns {stream: (laptop_timestamps, values)} for new samples."""
        out = {}
        try:
            fresh = [n for n, t in self.last_t.items() if t is None]
            if fresh:
                q = "&".join(self.streams[n]["time"] for n in fresh)
                buf = self._get(q).get("buffer") or {}
                for n in fresh:
                    v = self._values(buf, self.streams[n]["time"])
                    self.last_t[n] = v[-1] if v and v[-1] is not None else -1.0

            parts = []
            for name, s in self.streams.items():
                t0, tbuf = self.last_t[name], s["time"]
                parts.append(f"{tbuf}={t0}")
                parts += [f"{c}={t0}|{tbuf}" for c in s["channels"]]
            data = self._get("&".join(parts))
            arrived = time.time()
            self.fails_in_a_row = 0
        except requests.Timeout:
            return self._failed(f"No answer from {self.url}. The phone and laptop must be on the same Wi-Fi "
                                "(campus or public Wi-Fi usually blocks this, use the phone's hotspot). Keep the "
                                "phone screen on with Phyphox in front, and close any browser tab showing Phyphox.")
        except requests.ConnectionError:
            return self._failed(f"Can't connect to {self.url}. Check the address Phyphox shows and that "
                                "remote access is still on.")
        except Exception as e:
            return self._failed(f"Unexpected reply from the phone ({type(e).__name__}). Retrying.")

        buf = data.get("buffer") or {}
        status = data.get("status") or {}
        problems = []
        if status.get("measuring") is False:
            problems.append("Phyphox is open but not measuring. Press the play button in the app.")

        for name, s in self.streams.items():
            tbuf, chans, t0 = s["time"], s["channels"], self.last_t[name]
            times = self._values(buf, tbuf)
            cols = [self._values(buf, c) for c in chans]
            if times is None or any(c is None for c in cols):
                have = self.available_buffers()
                missing = [b for b in [tbuf] + chans if b not in have] if have else [tbuf] + chans
                if not missing:
                    continue
                problems.append(f"This Phyphox experiment has no {', '.join(missing)}. "
                                + (f"It has: {', '.join(have[:12])}. Use an experiment with Accelerometer "
                                   "and Gyroscope, or update IMU_STREAMS in config.py." if have else ""))
                continue
            try:
                n = min([len(times)] + [len(c) for c in cols])
                times_a = np.array(times[:n], dtype=float)
                vals = np.array([c[:n] for c in cols], dtype=float).T.reshape(-1, len(chans))
                keep = ~np.isnan(times_a) & ~np.isnan(vals).any(axis=1) & (times_a > t0)
                times_a, vals = times_a[keep], vals[keep]
            except (TypeError, ValueError):
                continue
            if len(times_a) == 0:
                self.empty_polls[name] += 1
                if self.empty_polls[name] % 10 == 0:
                    try:
                        latest = self._values(self._get(tbuf, timeout=1.0).get("buffer") or {}, tbuf)
                        if latest and latest[-1] is not None and latest[-1] < t0:
                            self.last_t[name] = None
                    except Exception:
                        pass
                continue
            self.empty_polls[name] = 0
            self.last_t[name] = float(times_a[-1])
            out[name] = (arrived - (times_a[-1] - times_a), vals)

        self.problem = problems[0] if problems and "acc" not in out else None
        return out

    def _failed(self, reason):
        self.fails_in_a_row += 1
        if self.fails_in_a_row >= 3:
            self.problem = reason
        return {}

    def _config(self):
        return requests.get(f"{self.url}/config", timeout=2.0).json()

    def _location_buffers(self):
        """Which buffers of the open experiment hold the GPS readings, rechecked every 30 s."""
        now = time.time()
        if now < self._loc_checked + 30:
            return self._loc_names
        self._loc_checked = now
        try:
            cfg = self._config()
        except Exception:
            return self._loc_names
        have = [b.get("name") for b in cfg.get("buffers", []) if isinstance(b, dict) and b.get("name")]
        wired = {}
        for inp in cfg.get("inputs") or []:
            if isinstance(inp, dict) and inp.get("source") == "location":
                outs = inp.get("outputs") or []
                for o in outs if isinstance(outs, list) else [outs]:
                    if isinstance(o, dict):
                        wired.update(o)
        pick = {k: next((n for n in (wired.get(k), *names) if n and n in have), None) for k, names in LOCATION_NAMES.items()}
        self._loc_names = pick if pick["lat"] and pick["lon"] else None
        self.location_note = (f"location from {pick['lat']}, {pick['lon']}" if self._loc_names
                              else f"this experiment has no GPS readings (it has: {', '.join(have[:24])})")
        return self._loc_names

    def location(self):
        """{"has": the experiment records GPS, "fix": (lat, lon, accuracy m or None, age s) or None}."""
        names = self._location_buffers()
        if not names:
            return {"has": False, "fix": None}
        keys = [k for k in LOCATION_NAMES if names.get(k)]
        try:
            buf = self._get("&".join(names[k] for k in keys), timeout=1.0).get("buffer") or {}
        except Exception:
            return {"has": True, "fix": None}
        got = {}
        for k in keys:
            v = self._values(buf, names[k])
            try:
                got[k] = float(v[-1])
            except (IndexError, TypeError, ValueError):
                got[k] = math.nan
        lat, lon, acc, t = got["lat"], got["lon"], got.get("accuracy", math.nan), got.get("t", math.nan)
        if math.isnan(lat) or math.isnan(lon) or (lat == 0 and lon == 0):
            return {"has": True, "fix": None}
        acc_t = self.last_t.get("acc")
        age = max(0.0, acc_t - t) if acc_t and acc_t > 0 and not math.isnan(t) else 0.0
        return {"has": True, "fix": (lat, lon, None if math.isnan(acc) else acc, age)}


class MockPhyphox:
    """Fake phone (~100 Hz)."""
    RATE = 100

    def __init__(self, streams=IMU_STREAMS):
        self.streams = streams
        self.t0 = time.time()
        self.last = {name: self.t0 for name in streams}

    def _walking(self, ts):
        return ((ts - self.t0) % 40) < 12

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

    def location(self):
        spot = os.environ.get("MOCK_LOCATION")
        if not spot:
            return {"has": False, "fix": None}
        lat, lon = (float(x) for x in spot.split(","))
        j = np.random.normal(0, 0.00002, 2)
        return {"has": True, "fix": (lat + j[0], lon + j[1], 8.0, 0.0)}


def make_imu_client():
    return MockPhyphox() if USE_MOCK_IMU else PhyphoxClient()


if __name__ == "__main__":
    client = make_imu_client()
    print("mock" if USE_MOCK_IMU else f"phone at {PHONE_URL}", "- ctrl+C to stop")
    while True:
        got = client.poll()
        for name, (ts, vals) in got.items():
            print(f"{name}: {len(ts)} new samples, last = {np.round(vals[-1], 2)}")
        if getattr(client, "problem", None):
            print("PROBLEM:", client.problem)
        time.sleep(0.5)