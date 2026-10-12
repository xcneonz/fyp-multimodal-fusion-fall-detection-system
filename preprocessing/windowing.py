"""
Cuts sensor data into the 1-second windows the models read: WINDOW_FRAMES thermal frames plus
the phone's IMU over the same time, resampled to IMU_SAMPLES_PER_WINDOW points.

Used by training (preprocessing/build_dataset.py) AND by the live dashboard
(edge/model_runtime.py), so a window is cut exactly the same way in both places.
"""
import numpy as np

from config import IMU_SAMPLES_PER_WINDOW, IMU_STREAMS, WINDOW_FRAMES, WINDOW_STRIDE

N_CHANNELS = sum(len(s["channels"]) for s in IMU_STREAMS.values())


def sort_stream(ts, vals):
    """One IMU stream in time order."""
    ts, vals = np.asarray(ts), np.asarray(vals)
    order = np.argsort(ts)
    return ts[order], vals[order]


def _resample_stream(ts, vals, target_grid):
    """ts: (n,) timestamps, vals: (n, channels). Returns (len(target_grid), channels),
    or all-NaN if there weren't enough samples in this window for this stream."""
    channels = vals.shape[1] if vals.ndim == 2 else 0
    if len(ts) < 2:
        return np.full((len(target_grid), channels), np.nan)
    return np.stack([np.interp(target_grid, ts, vals[:, c]) for c in range(channels)], axis=1)


def window_end(thermal_ts, end):
    """Where a window's IMU stops: the time of the frame after the window, or one frame
    interval after the last frame when the window ends the recording."""
    if end < len(thermal_ts):
        return thermal_ts[end]
    t_last = thermal_ts[-1]
    return t_last + (t_last - thermal_ts[-2] if len(thermal_ts) > 1 else 0.2)


def imu_window(streams, t0, t_end, t_last):
    """IMU samples with t0 <= t < t_end from each stream ({name: (sorted ts, vals)}),
    interpolated onto IMU_SAMPLES_PER_WINDOW points from t0 to t_last. Returns (samples, 6)."""
    grid = np.linspace(t0, t_last, IMU_SAMPLES_PER_WINDOW)
    blocks = []
    for name in IMU_STREAMS:
        ts, vals = streams[name]
        i0, i1 = np.searchsorted(ts, [t0, t_end], side="left")
        blocks.append(_resample_stream(ts[i0:i1], vals[i0:i1], grid))
    return np.concatenate(blocks, axis=1)


def trial_windows(npz):
    """All windows of one recorded trial (every WINDOW_STRIDE frames). Returns
    (X_thermal (n, WINDOW_FRAMES, 24, 32), X_imu (n, IMU_SAMPLES_PER_WINDOW, 6)).
    Trials shorter than one window give no windows."""
    thermal, thermal_ts = npz["thermal_data"], npz["thermal_ts"]
    n = len(thermal)
    if n < WINDOW_FRAMES:
        return np.empty((0, WINDOW_FRAMES, 24, 32)), np.empty((0, IMU_SAMPLES_PER_WINDOW, N_CHANNELS))
    streams = {name: sort_stream(npz[f"{name}_ts"], npz[f"{name}_data"]) for name in IMU_STREAMS}
    X_thermal, X_imu = [], []
    for start in range(0, n - WINDOW_FRAMES + 1, WINDOW_STRIDE):
        end = start + WINDOW_FRAMES
        X_thermal.append(thermal[start:end])
        X_imu.append(imu_window(streams, thermal_ts[start], window_end(thermal_ts, end), thermal_ts[end - 1]))
    return np.array(X_thermal), np.array(X_imu)
