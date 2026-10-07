import time
import numpy as np
import requests

from config import PHONE_URL, IMU_STREAMS, USE_MOCK_IMU


class PhyphoxClient:
    """Reads the phone over Wi-Fi. All streams are fetched in ONE request per
    poll: Phyphox's web server on the phone is slow, and several requests per
    poll make it fall behind and time out, especially during fast movement."""

    def __init__(self, url=PHONE_URL, streams=IMU_STREAMS):
        self.url = url.rstrip("/")
        self.streams = streams
        self.last_t = {name: None for name in streams}   # phone time of last sample we got
        self.empty_polls = {name: 0 for name in streams}
        self.errors = 0
        self.fails_in_a_row = 0
        self.problem = None          # plain-English reason when data isn't coming in
        self._buffer_names = None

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
        """Returns {stream: (laptop_timestamps, values)} for new samples. Never raises."""
        out = {}
        try:
            # first poll: start from the phone's newest sample instead of downloading the whole history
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
        except Exception as e:                       # bad/half reply, odd JSON...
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
                    continue              # the names exist, this reply was just incomplete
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
                # Phyphox experiment restarted? Its clock went back to 0, so "newer than t0"
                # never matches again. Check now and then and start over if so.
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

        # the accelerometer drives detection; a missing gyro only shows on the Devices page
        self.problem = problems[0] if problems and "acc" not in out else None
        return out

    def _failed(self, reason):
        self.errors += 1
        self.fails_in_a_row += 1
        # one dropped reply is normal on Wi-Fi; only report it if it keeps happening
        if self.fails_in_a_row >= 3:
            self.problem = reason
        return {}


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
        got = client.poll()
        for name, (ts, vals) in got.items():
            print(f"{name}: {len(ts)} new samples, last = {np.round(vals[-1], 2)}")
        if getattr(client, "problem", None):
            print("PROBLEM:", client.problem)
        time.sleep(0.5)