import numpy as np
import tensorflow as tf
from sklearn.metrics import confusion_matrix, classification_report

from config import PROCESSED_DIR, MODEL_DIR, ACTIVITY_LABELS


def main():
    d = np.load(PROCESSED_DIR / "test.npz")
    if len(d["y"]) == 0:
        print("no test data yet")
        return
    Xt, Xi, y = d["X_thermal"][..., np.newaxis], d["X_imu"], d["y"]

    model = tf.keras.models.load_model(MODEL_DIR / "best_model.keras")
    y_pred = model.predict([Xt, Xi]).argmax(axis=1)

    cm = confusion_matrix(y, y_pred, labels=range(len(ACTIVITY_LABELS)))
    print("confusion matrix (rows=actual, cols=predicted):")
    print("           " + " ".join(f"{l[:6]:>7}" for l in ACTIVITY_LABELS))
    for i, row in enumerate(cm):
        print(f"{ACTIVITY_LABELS[i][:10]:>10} " + " ".join(f"{v:>7}" for v in row))

    print()
    print(classification_report(y, y_pred, labels=range(len(ACTIVITY_LABELS)),
                                 target_names=ACTIVITY_LABELS, zero_division=0))

    # fall vs non-fall, for the sensitivity/specificity/false-alarm numbers
    is_fall = np.array([l.startswith("fall") for l in ACTIVITY_LABELS])
    y_fall, pred_fall = is_fall[y], is_fall[y_pred]
    tp = np.sum(y_fall & pred_fall)
    fn = np.sum(y_fall & ~pred_fall)
    tn = np.sum(~y_fall & ~pred_fall)
    fp = np.sum(~y_fall & pred_fall)
    sensitivity = tp / (tp + fn) if (tp + fn) else float("nan")
    specificity = tn / (tn + fp) if (tn + fp) else float("nan")
    false_alarm_rate = fp / (fp + tn) if (fp + tn) else float("nan")
    print(f"fall-vs-non-fall  sensitivity={sensitivity:.2f}  specificity={specificity:.2f}"
          f"  false_alarm_rate={false_alarm_rate:.2f}")


if __name__ == "__main__":
    main()