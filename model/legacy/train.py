import numpy as np
import tensorflow as tf
from sklearn.utils.class_weight import compute_class_weight

from config import PROCESSED_DIR, MODEL_DIR, ACTIVITY_LABELS
from model.legacy.architecture import build_model


def load_split(name):
    d = np.load(PROCESSED_DIR / f"{name}.npz")
    Xt = d["X_thermal"][..., np.newaxis]  # add the channel dim Conv2D expects
    return Xt, d["X_imu"], d["y"]


def main(epochs=30):
    Xt_tr, Xi_tr, y_tr = load_split("train")
    Xt_va, Xi_va, y_va = load_split("val")
    if len(y_tr) == 0:
        print("no training data, run preprocessing.build_dataset first")
        return

    # class_weight only accepts classes that actually appear in y_tr, missing
    # classes (activities you haven't recorded yet) just default to weight 1
    present = np.unique(y_tr)
    class_weight = {i: 1.0 for i in range(len(ACTIVITY_LABELS))}
    if len(present) > 1:
        w = compute_class_weight("balanced", classes=present, y=y_tr)
        class_weight.update(dict(zip(present, w)))

    model = build_model()
    ckpt_path = MODEL_DIR / "best_model.keras"
    MODEL_DIR.mkdir(parents=True, exist_ok=True)

    callbacks = [
        tf.keras.callbacks.ModelCheckpoint(str(ckpt_path), save_best_only=True,
                                            monitor="val_loss" if len(y_va) else "loss"),
        tf.keras.callbacks.EarlyStopping(patience=8, restore_best_weights=True,
                                          monitor="val_loss" if len(y_va) else "loss"),
    ]

    val_data = ([Xt_va, Xi_va], y_va) if len(y_va) else None
    model.fit([Xt_tr, Xi_tr], y_tr, validation_data=val_data,
              epochs=epochs, batch_size=8, class_weight=class_weight,
              callbacks=callbacks, verbose=2)

    print(f"best model saved to {ckpt_path}")


if __name__ == "__main__":
    main()