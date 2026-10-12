"""
The three models compared in the report. All take the same input windows from
preprocessing/build_dataset.py: 8 thermal frames (8, 24, 32) + 100 IMU samples (100, 6).

1. random_forest  Classic machine learning on hand-made features (warm-region size and shape
                  over the window, movement statistics). The baseline: is deep learning worth it?
2. cnn_lstm       The project's main model (first version: model/legacy/architecture.py): a small CNN reads each
                  frame, an LSTM follows the frames over time, a second LSTM reads the IMU,
                  then the two are fused.
3. cnn3d          3D CNN: convolves over space AND time at once on the thermal frames,
                  with a 1D CNN on the IMU, then fused. No recurrent layers, so it's faster.
"""
import numpy as np

from config import IMU_SAMPLES_PER_WINDOW, NUM_CLASSES, WINDOW_FRAMES

MODELS = ["random_forest", "cnn_lstm", "cnn3d"]
DESCRIPTIONS = {
    "random_forest": "Random Forest on hand-crafted thermal + IMU features",
    "cnn_lstm": "CNN + LSTM fusion (per-frame CNN, LSTM over time, CNN+LSTM on IMU)",
    "cnn3d": "3D-CNN fusion (spatio-temporal convolution + 1D-CNN on IMU)",
}


# ---------------------------------------------------------------- hand-crafted features
def window_features(Xt, Xi):
    """Xt (n, 8, 24, 32) normalised thermal, Xi (n, 100, 6) normalised IMU -> (n, features)."""
    n = len(Xt)
    feats = []
    for k in range(n):
        frames = Xt[k]
        per = []
        for f in frames:
            thr = np.median(f) + 0.5 * (f.max() - np.median(f))       # warm = top half above the background
            warm = f > thr
            ys, xs = np.nonzero(warm)
            if len(ys):
                h, w = np.ptp(ys) + 1, np.ptp(xs) + 1
                per.append([warm.sum(), ys.mean(), xs.mean(), h, w, h / w, f.max() - np.median(f)])
            else:
                per.append([0, 0, 0, 0, 0, 0, 0])
        per = np.array(per, float)
        th = np.concatenate([per.mean(0), per.min(0), per.max(0), per[-1] - per[0]])
        imu = Xi[k]
        acc, gyr = imu[:, :3], imu[:, 3:6]
        am, gm = np.linalg.norm(acc, axis=1), np.linalg.norm(gyr, axis=1)
        jerk = np.abs(np.diff(am)) if len(am) > 1 else np.zeros(1)
        im = np.concatenate([acc.mean(0), acc.std(0), [am.mean(), am.std(), am.max(), am.min(), jerk.max()],
                             gyr.mean(0), gyr.std(0), [gm.mean(), gm.max()]])
        feats.append(np.concatenate([th, im]))
    return np.nan_to_num(np.array(feats, dtype=np.float32))


def build_random_forest(seed=0):
    from sklearn.ensemble import RandomForestClassifier
    return RandomForestClassifier(n_estimators=200, max_depth=18, min_samples_leaf=3, class_weight="balanced",
                                  n_jobs=-1, random_state=seed)


# ---------------------------------------------------------------- deep models
def remove_background(Xt):
    """Subtract each frame's median (the room) so the model sees how much warmer than the room
    each pixel is. Rooms in the data range from 18 to 31 C: without this, a warm room looks like a
    different scene. Works on normalised frames too, because the normalisation is linear."""
    return Xt - np.median(Xt, axis=(-2, -1), keepdims=True)


def build_cnn_lstm(window_frames=WINDOW_FRAMES, thermal_hw=(24, 32), imu_samples=IMU_SAMPLES_PER_WINDOW,
                   imu_channels=6, num_classes=NUM_CLASSES):
    """Same design as model/legacy/architecture.py (CNN per frame, LSTM over time, LSTM on the IMU, fused),
    with more filters and units: the original is tiny and underfits 13 activities."""
    from tensorflow.keras import layers, models
    thermal_in = layers.Input(shape=(window_frames, *thermal_hw, 1), name="thermal")
    x = layers.TimeDistributed(layers.Conv2D(16, 3, padding="same", activation="relu"))(thermal_in)
    x = layers.TimeDistributed(layers.MaxPooling2D(2))(x)
    x = layers.TimeDistributed(layers.Conv2D(32, 3, padding="same", activation="relu"))(x)
    x = layers.TimeDistributed(layers.MaxPooling2D(2))(x)
    x = layers.TimeDistributed(layers.Conv2D(32, 3, padding="same", activation="relu"))(x)
    x = layers.TimeDistributed(layers.GlobalAveragePooling2D())(x)
    thermal_feat = layers.LSTM(48)(x)
    imu_in = layers.Input(shape=(imu_samples, imu_channels), name="imu")
    y = layers.Conv1D(32, 5, padding="same", activation="relu")(imu_in)
    y = layers.MaxPooling1D(2)(y)
    y = layers.LSTM(48)(y)
    fused = layers.Concatenate()([thermal_feat, y])
    fused = layers.Dense(64, activation="relu")(fused)
    fused = layers.Dropout(0.3)(fused)
    out = layers.Dense(num_classes, activation="softmax")(fused)
    model = models.Model([thermal_in, imu_in], out, name="cnn_lstm_fusion")
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    return model


def build_cnn3d(window_frames=WINDOW_FRAMES, thermal_hw=(24, 32), imu_samples=IMU_SAMPLES_PER_WINDOW,
                imu_channels=6, num_classes=NUM_CLASSES):
    from tensorflow.keras import layers, models
    thermal_in = layers.Input(shape=(window_frames, *thermal_hw, 1), name="thermal")
    x = layers.Conv3D(16, (3, 3, 3), padding="same", activation="relu")(thermal_in)
    x = layers.MaxPooling3D((1, 2, 2))(x)
    x = layers.Conv3D(32, (3, 3, 3), padding="same", activation="relu")(x)
    x = layers.MaxPooling3D((2, 2, 2))(x)
    x = layers.Conv3D(48, (3, 3, 3), padding="same", activation="relu")(x)
    thermal_feat = layers.GlobalAveragePooling3D()(x)

    imu_in = layers.Input(shape=(imu_samples, imu_channels), name="imu")
    y = layers.Conv1D(16, 7, padding="same", activation="relu")(imu_in)
    y = layers.MaxPooling1D(2)(y)
    y = layers.Conv1D(32, 5, padding="same", activation="relu")(y)
    imu_feat = layers.GlobalMaxPooling1D()(y)

    fused = layers.Concatenate()([thermal_feat, imu_feat])
    fused = layers.Dense(32, activation="relu")(fused)
    fused = layers.Dropout(0.3)(fused)
    out = layers.Dense(num_classes, activation="softmax")(fused)
    model = models.Model([thermal_in, imu_in], out, name="cnn3d_fusion")
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    return model


def build(name):
    return {"cnn_lstm": build_cnn_lstm, "cnn3d": build_cnn3d}[name]()
