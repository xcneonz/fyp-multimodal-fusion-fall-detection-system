import numpy as np

from config import WINDOW_FRAMES, WINDOW_STRIDE, IMU_SAMPLES_PER_WINDOW, IMU_STREAMS


def _resample_stream(ts, vals, target_grid):
    """ts: (n,) timestamps, vals: (n, channels). Returns (len(target_grid), channels),
    or all-NaN if there weren't enough samples in this window for this stream."""
    channels = vals.shape[1] if vals.ndim == 2 else 0
    if len(ts) < 2:
        return np.full((len(target_grid), channels), np.nan)
    return np.stack([np.interp(target_grid, ts, vals[:, c]) for c in range(channels)], axis=1)


def make_windows(thermal, imu_seq, thermal_ts):
    """Returns (X_thermal, X_imu) arrays of shape
       (n_windows, WINDOW_FRAMES, 24, 32) and (n_windows, IMU_SAMPLES_PER_WINDOW, 6)
    Trials shorter than one window are skipped (too little data to be useful)."""
    n = len(thermal)
    n_channels = sum(len(s["channels"]) for s in IMU_STREAMS.values())
    if n < WINDOW_FRAMES:
        return np.empty((0, WINDOW_FRAMES, 24, 32)), np.empty((0, IMU_SAMPLES_PER_WINDOW, n_channels))

    X_thermal, X_imu = [], []
    for start in range(0, n - WINDOW_FRAMES + 1, WINDOW_STRIDE):
        end = start + WINDOW_FRAMES
        X_thermal.append(thermal[start:end])

        t_lo, t_hi = thermal_ts[start], thermal_ts[end - 1]
        target_grid = np.linspace(t_lo, t_hi, IMU_SAMPLES_PER_WINDOW)

        stream_blocks = []
        for name in IMU_STREAMS:
            ts_parts, val_parts = [], []
            for i in range(start, end):
                ts_i, vals_i = imu_seq[i][name]
                ts_parts.append(ts_i)
                val_parts.append(vals_i)
            ts_all = np.concatenate(ts_parts) if ts_parts else np.array([])
            vals_all = np.concatenate(val_parts) if val_parts else np.empty((0, len(IMU_STREAMS[name]["channels"])))
            stream_blocks.append(_resample_stream(ts_all, vals_all, target_grid))

        X_imu.append(np.concatenate(stream_blocks, axis=1))

    return np.array(X_thermal), np.array(X_imu)