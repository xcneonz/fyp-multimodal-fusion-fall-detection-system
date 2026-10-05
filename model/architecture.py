import tensorflow as tf
from tensorflow.keras import layers, models

from config import WINDOW_FRAMES, IMU_SAMPLES_PER_WINDOW, NUM_CLASSES


def build_model(window_frames=WINDOW_FRAMES,
                 thermal_hw=(24, 32),
                 imu_samples=IMU_SAMPLES_PER_WINDOW,
                 imu_channels=6,
                 num_classes=NUM_CLASSES):

 #the model has two branches: one for thermal frames, one for IMU sequences. Each branch produces a feature vector, then the two vectors are concatenated and passed through a small MLP to produce the final classification.
 
    thermal_in = layers.Input(shape=(window_frames, *thermal_hw, 1), name="thermal")
    x = layers.TimeDistributed(layers.Conv2D(8, 3, padding="same", activation="relu"))(thermal_in)
    x = layers.TimeDistributed(layers.MaxPooling2D(2))(x)
    x = layers.TimeDistributed(layers.Conv2D(16, 3, padding="same", activation="relu"))(x)
    x = layers.TimeDistributed(layers.GlobalAveragePooling2D())(x)
    thermal_feat = layers.LSTM(16)(x)

    # ---- IMU branch: straight LSTM over the resampled acc+gyro sequence ----
    imu_in = layers.Input(shape=(imu_samples, imu_channels), name="imu")
    y = layers.LSTM(32, return_sequences=True)(imu_in)
    imu_feat = layers.LSTM(16)(y)

    # ---- fusion ----
    fused = layers.Concatenate()([thermal_feat, imu_feat])
    fused = layers.Dense(16, activation="relu")(fused)
    fused = layers.Dropout(0.3)(fused)
    out = layers.Dense(num_classes, activation="softmax")(fused)

    model = models.Model([thermal_in, imu_in], out, name="fall_fusion")
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy",
                  metrics=["accuracy"])
    return model


if __name__ == "__main__":
    m = build_model()
    m.summary()