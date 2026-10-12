import json
import numpy as np


def fit_stats(X_thermal, X_imu):
    import warnings
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)    # a channel with no data at all (no gyroscope)
        imu_mean = np.nanmean(X_imu, axis=(0, 1))
        imu_std = np.nanstd(X_imu, axis=(0, 1)) + 1e-6
    return {
        "thermal_mean": float(np.nanmean(X_thermal)),
        "thermal_std": float(np.nanstd(X_thermal)) or 1.0,
        "imu_mean": np.nan_to_num(imu_mean, nan=0.0).tolist(),
        "imu_std": np.nan_to_num(imu_std, nan=1.0).tolist(),
    }


def apply_stats(X_thermal, X_imu, stats):
    Xt = (X_thermal - stats["thermal_mean"]) / stats["thermal_std"]
    Xi = (X_imu - np.array(stats["imu_mean"])) / np.array(stats["imu_std"])
    # NaN windows (no IMU data landed in them) become 0 after normalizing,
    # a neutral value the model can learn is "no signal" rather than a spike
    Xi = np.nan_to_num(Xi, nan=0.0)
    return Xt.astype("float32"), Xi.astype("float32")


def save_stats(stats, path):
    with open(path, "w") as f:
        json.dump(stats, f, indent=2)


def load_stats(path):
    with open(path) as f:
        return json.load(f)