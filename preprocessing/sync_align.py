import numpy as np

from config import IMU_STREAMS


def align_trial(npz):
    """npz: the loaded .npz file (a NpzFile or a dict with the same keys)."""
    thermal_ts = npz["thermal_ts"]
    thermal = npz["thermal_data"]

    streams = {}
    for name in IMU_STREAMS:
        ts = npz[f"{name}_ts"]
        vals = npz[f"{name}_data"]
        order = np.argsort(ts)
        streams[name] = (ts[order], vals[order])

    imu_seq = []
    for i in range(len(thermal_ts)):
        t0 = thermal_ts[i]
        t1 = thermal_ts[i + 1] if i + 1 < len(thermal_ts) else t0 + (t0 - thermal_ts[i - 1] if i > 0 else 0.2)
        tick = {}
        for name, (ts, vals) in streams.items():
            mask = (ts >= t0) & (ts < t1)
            tick[name] = (ts[mask], vals[mask])
        imu_seq.append(tick)

    return thermal, imu_seq