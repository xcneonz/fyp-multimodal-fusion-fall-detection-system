"""The models compared in the report."""
import numpy as np

from config import IMU_SAMPLES_PER_WINDOW, NUM_CLASSES, WINDOW_FRAMES

MODELS = ["random_forest", "cnn_lstm", "cnn3d", "cnn_gru", "transformer"]
DESCRIPTIONS = {
    "random_forest": "Random Forest on hand-crafted thermal + IMU features",
    "cnn_lstm": "CNN + LSTM fusion (per-frame CNN, LSTM over time, CNN+LSTM on IMU)",
    "cnn3d": "3D-CNN fusion (spatio-temporal convolution + 1D-CNN on IMU)",
    "cnn_gru": "CNN + GRU fusion (per-frame CNN, GRU over time, CNN+GRU on IMU)",
    "transformer": "Transformer fusion (per-frame CNN and IMU tokens, self-attention over both)",
}


def window_features(Xt, Xi):
    """Xt (n, 8, 24, 32) normalised thermal, Xi (n, 100, 6) normalised IMU -> (n, features)."""
    n = len(Xt)
    feats = []
    for k in range(n):
        frames = Xt[k]
        per = []
        for f in frames:
            thr = np.median(f) + 0.5 * (f.max() - np.median(f))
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


def remove_background(Xt):
    """Subtract each frame's median (the room) so the model sees how much warmer than the room each pixel is."""
    return Xt - np.median(Xt, axis=(-2, -1), keepdims=True)


def build_cnn_lstm(window_frames=WINDOW_FRAMES, thermal_hw=(24, 32), imu_samples=IMU_SAMPLES_PER_WINDOW,
                   imu_channels=6, num_classes=NUM_CLASSES, arch=1):
    """CNN per frame, LSTM over time, LSTM on the IMU, fused."""
    if arch >= 2:
        return _cnn_lstm_v2(window_frames, thermal_hw, imu_samples, imu_channels, num_classes)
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


def _conv_bn(layers, conv, x):
    """Convolution, then batch norm, then ReLU: steadier training and less sensitive to who is in the room."""
    return layers.Activation("relu")(layers.BatchNormalization()(conv(x)))


def _cnn_lstm_v2(window_frames, thermal_hw, imu_samples, imu_channels, num_classes):
    from tensorflow.keras import layers, models, regularizers
    thermal_in = layers.Input(shape=(window_frames, *thermal_hw, 1), name="thermal")
    td = layers.TimeDistributed
    x = td(layers.Conv2D(16, 3, padding="same", use_bias=False))(thermal_in)
    x = td(layers.MaxPooling2D(2))(layers.Activation("relu")(td(layers.BatchNormalization())(x)))
    x = td(layers.Conv2D(32, 3, padding="same", use_bias=False))(x)
    x = td(layers.MaxPooling2D(2))(layers.Activation("relu")(td(layers.BatchNormalization())(x)))
    x = td(layers.Conv2D(48, 3, padding="same", use_bias=False))(x)
    x = td(layers.GlobalAveragePooling2D())(layers.Activation("relu")(td(layers.BatchNormalization())(x)))
    thermal_feat = layers.LSTM(48, dropout=0.2)(layers.Dropout(0.2)(x))
    imu_in = layers.Input(shape=(imu_samples, imu_channels), name="imu")
    y = _conv_bn(layers, layers.Conv1D(32, 5, padding="same", use_bias=False), imu_in)
    y = layers.MaxPooling1D(2)(y)
    y = _conv_bn(layers, layers.Conv1D(48, 5, padding="same", use_bias=False), y)
    y = layers.MaxPooling1D(2)(y)
    y = layers.LSTM(48, dropout=0.2)(y)
    fused = layers.Concatenate()([thermal_feat, y])
    fused = layers.Dense(64, activation="relu", kernel_regularizer=regularizers.l2(1e-4))(fused)
    fused = layers.Dropout(0.4)(fused)
    out = layers.Dense(num_classes, activation="softmax")(fused)
    model = models.Model([thermal_in, imu_in], out, name="cnn_lstm_fusion_v2")
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    return model


def _cnn3d_v2(window_frames, thermal_hw, imu_samples, imu_channels, num_classes):
    from tensorflow.keras import layers, models, regularizers
    thermal_in = layers.Input(shape=(window_frames, *thermal_hw, 1), name="thermal")
    x = _conv_bn(layers, layers.Conv3D(16, (3, 3, 3), padding="same", use_bias=False), thermal_in)
    x = layers.MaxPooling3D((1, 2, 2))(x)
    x = _conv_bn(layers, layers.Conv3D(32, (3, 3, 3), padding="same", use_bias=False), x)
    x = layers.MaxPooling3D((2, 2, 2))(x)
    x = _conv_bn(layers, layers.Conv3D(48, (3, 3, 3), padding="same", use_bias=False), x)
    thermal_feat = layers.Dropout(0.2)(layers.GlobalAveragePooling3D()(x))
    imu_in = layers.Input(shape=(imu_samples, imu_channels), name="imu")
    y = _conv_bn(layers, layers.Conv1D(24, 7, padding="same", use_bias=False), imu_in)
    y = layers.MaxPooling1D(2)(y)
    y = _conv_bn(layers, layers.Conv1D(48, 5, padding="same", use_bias=False), y)
    imu_feat = layers.Concatenate()([layers.GlobalMaxPooling1D()(y), layers.GlobalAveragePooling1D()(y)])
    fused = layers.Concatenate()([thermal_feat, imu_feat])
    fused = layers.Dense(48, activation="relu", kernel_regularizer=regularizers.l2(1e-4))(fused)
    fused = layers.Dropout(0.4)(fused)
    out = layers.Dense(num_classes, activation="softmax")(fused)
    model = models.Model([thermal_in, imu_in], out, name="cnn3d_fusion_v2")
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    return model


def build_cnn3d(window_frames=WINDOW_FRAMES, thermal_hw=(24, 32), imu_samples=IMU_SAMPLES_PER_WINDOW,
                imu_channels=6, num_classes=NUM_CLASSES, arch=1):
    if arch >= 2:
        return _cnn3d_v2(window_frames, thermal_hw, imu_samples, imu_channels, num_classes)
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


def _frame_cnn(layers, thermal_in, width=48):
    """The per-frame thermal CNN shared by the recurrent and attention models: (8, 24, 32, 1) -> (8, width)."""
    td = layers.TimeDistributed
    x = td(layers.Conv2D(16, 3, padding="same", use_bias=False))(thermal_in)
    x = td(layers.MaxPooling2D(2))(layers.Activation("relu")(td(layers.BatchNormalization())(x)))
    x = td(layers.Conv2D(32, 3, padding="same", use_bias=False))(x)
    x = td(layers.MaxPooling2D(2))(layers.Activation("relu")(td(layers.BatchNormalization())(x)))
    x = td(layers.Conv2D(width, 3, padding="same", use_bias=False))(x)
    return td(layers.GlobalAveragePooling2D())(layers.Activation("relu")(td(layers.BatchNormalization())(x)))


def build_cnn_gru(window_frames=WINDOW_FRAMES, thermal_hw=(24, 32), imu_samples=IMU_SAMPLES_PER_WINDOW,
                  imu_channels=6, num_classes=NUM_CLASSES, arch=2):
    """Like the CNN + LSTM, with GRUs: fewer weights, often as good on short windows."""
    from tensorflow.keras import layers, models, regularizers
    thermal_in = layers.Input(shape=(window_frames, *thermal_hw, 1), name="thermal")
    thermal_feat = layers.GRU(48, dropout=0.2)(layers.Dropout(0.2)(_frame_cnn(layers, thermal_in)))
    imu_in = layers.Input(shape=(imu_samples, imu_channels), name="imu")
    y = _conv_bn(layers, layers.Conv1D(32, 5, padding="same", use_bias=False), imu_in)
    y = layers.MaxPooling1D(2)(y)
    y = _conv_bn(layers, layers.Conv1D(48, 5, padding="same", use_bias=False), y)
    y = layers.MaxPooling1D(2)(y)
    y = layers.GRU(48, dropout=0.2)(y)
    fused = layers.Concatenate()([thermal_feat, y])
    fused = layers.Dense(64, activation="relu", kernel_regularizer=regularizers.l2(1e-4))(fused)
    fused = layers.Dropout(0.4)(fused)
    out = layers.Dense(num_classes, activation="softmax")(fused)
    model = models.Model([thermal_in, imu_in], out, name="cnn_gru_fusion")
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    return model


def build_transformer(window_frames=WINDOW_FRAMES, thermal_hw=(24, 32), imu_samples=IMU_SAMPLES_PER_WINDOW,
                      imu_channels=6, num_classes=NUM_CLASSES, arch=2, d_model=64, heads=4, blocks=2):
    """Self-attention over 8 thermal tokens and 25 IMU tokens together."""
    from tensorflow.keras import layers, models, regularizers
    thermal_in = layers.Input(shape=(window_frames, *thermal_hw, 1), name="thermal")
    t_tok = layers.Dense(d_model)(_frame_cnn(layers, thermal_in))
    imu_in = layers.Input(shape=(imu_samples, imu_channels), name="imu")
    y = _conv_bn(layers, layers.Conv1D(32, 5, padding="same", use_bias=False), imu_in)
    y = _conv_bn(layers, layers.Conv1D(d_model, 5, strides=4, padding="same", use_bias=False), y)
    tokens = layers.Concatenate(axis=1)([t_tok, y])
    n_tok = window_frames + int(np.ceil(imu_samples / 4))
    pos = layers.Embedding(n_tok, d_model)(np.arange(n_tok)[None])
    kind = layers.Embedding(2, d_model)(np.array([[0] * window_frames + [1] * (n_tok - window_frames)]))
    x = tokens + pos + kind
    for _ in range(blocks):
        a = layers.MultiHeadAttention(heads, d_model // heads, dropout=0.1)(x, x)
        x = layers.LayerNormalization()(x + layers.Dropout(0.1)(a))
        f = layers.Dense(d_model * 2, activation="relu")(x)
        x = layers.LayerNormalization()(x + layers.Dropout(0.1)(layers.Dense(d_model)(f)))
    x = layers.GlobalAveragePooling1D()(x)
    x = layers.Dense(64, activation="relu", kernel_regularizer=regularizers.l2(1e-4))(x)
    x = layers.Dropout(0.4)(x)
    out = layers.Dense(num_classes, activation="softmax")(x)
    model = models.Model([thermal_in, imu_in], out, name="transformer_fusion")
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    return model


def build(name, arch=1):
    """arch comes from the model's meta.json: 1 for models trained before the regularised networks existed."""
    return {"cnn_lstm": build_cnn_lstm, "cnn3d": build_cnn3d, "cnn_gru": build_cnn_gru,
            "transformer": build_transformer}[name](arch=arch)


def augment(Xt, Xi, rng, stats):
    """Random variants of a batch each epoch: mirrored, tilted, scaled, shifted and noisy."""
    Xt = Xt.copy()
    flip = rng.random(len(Xt)) < 0.5
    Xt[flip] = Xt[flip, ..., ::-1]
    Xt += rng.normal(0, 0.04, Xt.shape).astype(np.float32)
    Xi = Xi.copy()
    mean, std = np.asarray(stats["imu_mean"], np.float32), np.asarray(stats["imu_std"], np.float32)
    for k in range(len(Xi)):
        if not Xi[k].any():
            continue
        raw = Xi[k] * std + mean
        R = _rotation(rng, np.radians(20))
        raw[:, :3] = raw[:, :3] @ R.T
        raw[:, 3:6] = raw[:, 3:6] @ R.T
        raw *= rng.uniform(0.9, 1.1)
        s = int(rng.integers(-5, 6))
        if s > 0:
            raw = np.concatenate([np.repeat(raw[:1], s, 0), raw[:-s]])
        elif s < 0:
            raw = np.concatenate([raw[-s:], np.repeat(raw[-1:], -s, 0)])
        Xi[k] = (raw - mean) / std + rng.normal(0, 0.03, raw.shape)
    return Xt, Xi.astype(np.float32)


def _rotation(rng, max_angle):
    axis = rng.normal(size=3)
    axis /= np.linalg.norm(axis)
    a = rng.uniform(-max_angle, max_angle)
    K = np.array([[0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    return np.eye(3) + np.sin(a) * K + (1 - np.cos(a)) * K @ K
