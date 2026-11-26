"""Scores trained models on REAL recordings that were never trained on (data/raw, or a folder given).

    python -m model.evaluate_real                     # every model in model/artifacts, on data/raw
    python -m model.evaluate_real --data <folder> --out model/artifacts/comparison/real_test.md
"""
import glob
import gzip
import json
import pickle
import sys
from pathlib import Path

import numpy as np

from config import ACTIVITY_LABELS, MODEL_DIR, RAW_DIR
from model.compare import fall_metrics
from model.models import remove_background, window_features
from preprocessing.build_dataset import LABEL_TO_IDX, window_labels
from preprocessing.normalize import apply_stats
from preprocessing.windowing import trial_windows


def real_windows(folder):
    Xt, Xi, y, src = [], [], [], []
    for p in sorted(glob.glob(str(Path(folder) / "*.npz"))):
        z = np.load(p)
        label = str(z["label"])
        if label not in LABEL_TO_IDX:
            continue
        T, I = trial_windows(z)
        if not len(T):
            continue
        lab = window_labels(z, label, len(T))
        k = lab >= 0
        Xt.append(T[k]); Xi.append(I[k]); y += lab[k].tolist(); src += [Path(p).name] * int(k.sum())
    return np.concatenate(Xt), np.concatenate(Xi), np.array(y), src


def load_predictor(name):
    d = MODEL_DIR / name
    stats = json.loads((d / "norm_stats.json").read_text())
    if (d / "model.pkl.gz").exists():
        rf = pickle.loads(gzip.decompress((d / "model.pkl.gz").read_bytes()))

        def predict(T, I):
            proba = np.zeros((len(T), len(ACTIVITY_LABELS)))
            proba[:, rf.classes_] = rf.predict_proba(window_features(T, I))
            return proba
    else:
        import tensorflow as tf
        model = tf.keras.models.load_model(d / "model.keras", compile=False)
        predict = lambda T, I: model.predict([T[..., None], I], verbose=0, batch_size=256)
    return stats, predict


def main():
    args = sys.argv[1:]
    opt = lambda k, dflt: args[args.index(k) + 1] if k in args[:-1] else dflt
    folder = opt("--data", str(RAW_DIR))
    out = Path(opt("--out", str(MODEL_DIR / "comparison" / "real_test.md")))
    names = [n for n in opt("--models", "").split(",") if n] or \
            sorted(p.parent.name for p in MODEL_DIR.glob("*/meta.json"))
    Xt0, Xi0, y, src = real_windows(folder)
    print(f"{len(y)} windows from {len(set(src))} real recordings in {folder}")
    rows, per = [], {}
    for name in names:
        stats, predict = load_predictor(name)
        Xt, Xi = apply_stats(Xt0, Xi0, stats)
        Xt = remove_background(Xt)
        proba = predict(Xt, Xi)
        pred = proba.argmax(1)
        m = fall_metrics(y, proba)
        acc = float((pred == y).mean())
        rows.append((name, acc, m))
        per[name] = {ACTIVITY_LABELS[c]: float((pred[y == c] == c).mean()) for c in np.unique(y)}
        print(f"{name:<14} accuracy {acc:.3f}  fall sensitivity {m['fall_sensitivity']:.3f}  "
              f"specificity {m['fall_specificity']:.3f}  fall F1 {m['fall_f1']:.3f}")
    md = [f"Real recordings: {len(set(src))} trials, {len(y)} windows ({folder}).", "",
          "| Model | Accuracy (14 activities) | Fall sensitivity | Specificity | Fall precision | Fall F1 |",
          "|---|---|---|---|---|---|"]
    for name, acc, m in rows:
        md.append(f"| {name} | {acc:.3f} | {m['fall_sensitivity']:.3f} | {m['fall_specificity']:.3f} | "
                  f"{m['fall_precision']:.3f} | {m['fall_f1']:.3f} |")
    md += ["", "Per activity (share of windows classified correctly):", "",
           "| Activity | " + " | ".join(names) + " |", "|---|" + "---|" * len(names)]
    for c in sorted(set(ACTIVITY_LABELS[i] for i in np.unique(y)), key=ACTIVITY_LABELS.index):
        md.append(f"| {c} | " + " | ".join(f"{per[n].get(c, float('nan')):.2f}" for n in names) + " |")
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(md) + "\n")
    print(f"written {out}")


if __name__ == "__main__":
    main()
