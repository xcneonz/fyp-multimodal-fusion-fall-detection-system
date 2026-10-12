"""
Trains and tests the three models on exactly the same data, and writes a comparison
for the report.

    python -m preprocessing.build_dataset            (add --external all to include converted datasets)
    python -m model.compare                          (all three)
    python -m model.compare cnn3d random_forest      (just some)

Writes to model/artifacts/comparison/:
    comparison.csv / comparison.md   the results table
    comparison.png                   the key numbers side by side
    confusion_<model>.png            what each model mixes up
and each trained model to model/artifacts/<model>/.

How falls are scored: the model outputs a probability per activity. Adding up the
probabilities of the four fall activities gives "how likely is this a fall"; above 0.5 = fall.
That's the same decision the dashboard will make.
"""
import json
import pickle
import sys
import time

import numpy as np

from config import ACTIVITY_LABELS, MODEL_DIR, PROCESSED_DIR
from model.models import DESCRIPTIONS, MODELS, build, build_random_forest, remove_background, window_features

OUT = MODEL_DIR / "comparison"
IS_FALL = np.array([l.startswith("fall") for l in ACTIVITY_LABELS])
SEED = 42


def load(name):
    d = np.load(PROCESSED_DIR / f"{name}.npz")
    Xt = remove_background(d["X_thermal"].astype("float32"))      # same step runs live (edge/model_runtime.py)
    return Xt, d["X_imu"].astype("float32"), d["y"].astype(int)


def phone_dropout(data, frac=0.3, seed=SEED):
    """Adds copies of some windows with the phone signal blanked out (zeros = "no signal" after
    normalisation, which is exactly what the dashboard feeds the model when the phone isn't sending).
    Without this the models never see a missing phone in training, and the Random Forest called
    100% of still windows a fall when the phone was off."""
    Xt, Xi, y = data
    if not len(y):
        return data
    idx = np.random.default_rng(seed).choice(len(y), int(len(y) * frac), replace=False)
    return (np.concatenate([Xt, Xt[idx]]), np.concatenate([Xi, np.zeros_like(Xi[idx])]), np.concatenate([y, y[idx]]))


def phone_off_metrics(y, predict, Xt, Xi):
    """The same test windows again, with the phone signal removed: does it still behave?"""
    m = fall_metrics(y, predict(Xt, np.zeros_like(Xi)))
    return {"phone_off_sensitivity": m["fall_sensitivity"], "phone_off_specificity": m["fall_specificity"],
            "phone_off_f1": m["fall_f1"]}


def fall_metrics(y, proba):
    """Fall vs not-a-fall numbers from per-activity probabilities."""
    p_fall = proba[:, IS_FALL].sum(axis=1)
    pred, true = p_fall >= 0.5, IS_FALL[y]
    tp, fn = int(np.sum(true & pred)), int(np.sum(true & ~pred))
    tn, fp = int(np.sum(~true & ~pred)), int(np.sum(~true & pred))
    sens = tp / (tp + fn) if tp + fn else float("nan")
    spec = tn / (tn + fp) if tn + fp else float("nan")
    prec = tp / (tp + fp) if tp + fp else float("nan")
    f1 = 2 * prec * sens / (prec + sens) if prec + sens and not np.isnan(prec + sens) else float("nan")
    return {"fall_sensitivity": sens, "fall_specificity": spec, "fall_precision": prec, "fall_f1": f1,
            "false_alarm_rate": fp / (fp + tn) if fp + tn else float("nan"), "tp": tp, "fn": fn, "tn": tn, "fp": fp}


def train_deep(name, tr, va):
    import tensorflow as tf
    from sklearn.utils.class_weight import compute_class_weight
    tf.keras.utils.set_random_seed(SEED)
    (Xt, Xi, y), (Vt, Vi, vy) = tr, va
    present = np.unique(y)
    cw = {i: 1.0 for i in range(len(ACTIVITY_LABELS))}
    if len(present) > 1:
        cw.update(dict(zip(present, compute_class_weight("balanced", classes=present, y=y))))
    model = build(name)
    path = MODEL_DIR / name / "model.keras"
    path.parent.mkdir(parents=True, exist_ok=True)
    mon = "val_loss" if len(vy) else "loss"
    cbs = [tf.keras.callbacks.ModelCheckpoint(str(path), save_best_only=True, monitor=mon),
           tf.keras.callbacks.EarlyStopping(patience=8, restore_best_weights=True, monitor=mon)]
    t0 = time.time()
    hist = model.fit([Xt[..., None], Xi], y, validation_data=([Vt[..., None], Vi], vy) if len(vy) else None,
                     epochs=40, batch_size=32, class_weight=cw, callbacks=cbs, verbose=2)
    train_s = time.time() - t0
    model.save(path)
    # plain weight arrays too: the dashboard rebuilds the network from model/models.py and loads these,
    # so it works with any TensorFlow/Keras version (a .keras file from a newer Keras can fail to load)
    np.savez(path.parent / "weights.npz", *model.get_weights())
    export_tflite(model, path.parent / "model.tflite")
    predict = lambda T, I: model.predict([T[..., None], I], verbose=0)
    infer = tf.function(lambda a, b: model([a, b], training=False), reduce_retracing=True)   # compiled, like live use
    one = lambda T, I: infer(tf.constant(T[None, ..., None]), tf.constant(I[None])).numpy()
    return predict, one, train_s, path.stat().st_size, model.count_params(), len(hist.history["loss"])


def export_tflite(model, out):
    """Small, fast version for the dashboard. Doesn't depend on the Keras version on the laptop."""
    import tensorflow as tf
    try:
        conv = tf.lite.TFLiteConverter.from_keras_model(model)
        conv.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS]
        out.write_bytes(conv.convert())
        print(f"   saved {out.name} ({out.stat().st_size / 1024:.0f} KB)")
    except Exception as e:                       # LSTMs sometimes need extra ops: the .keras file is used instead
        if out.exists():
            out.unlink()
        print(f"   no TFLite version ({type(e).__name__}); the dashboard will use model.keras")


def save_meta(name, r, per_class):
    """Everything the dashboard's Model page shows about this model, next to the model file."""
    import shutil
    d = MODEL_DIR / name
    shutil.copy(PROCESSED_DIR / "norm_stats.json", d / "norm_stats.json")
    info_path = PROCESSED_DIR / "split_info.json"
    info = json.loads(info_path.read_text()) if info_path.exists() else {}
    meta = {"labels": ACTIVITY_LABELS, "description": DESCRIPTIONS[name], "trained_at": time.time(),
            "thermal_background": "per_frame_median",
            "metrics": {k: (None if isinstance(v, float) and np.isnan(v) else v) for k, v in r.items() if k not in ("model", "description")},
            "per_class": per_class, "test_is_synthetic": info.get("test_is_synthetic"),
            "test_people": info.get("test_people", []), "trials": info.get("trials", {})}
    (d / "meta.json").write_text(json.dumps(meta, indent=2, default=float))


def train_rf(tr, va):
    (Xt, Xi, y), (Vt, Vi, vy) = tr, va
    X = window_features(np.concatenate([Xt, Vt]) if len(vy) else Xt, np.concatenate([Xi, Vi]) if len(vy) else Xi)
    yy = np.concatenate([y, vy]) if len(vy) else y
    rf = build_random_forest(SEED)
    t0 = time.time()
    rf.fit(X, yy)                        # no early stopping to tune, so train + validation are used
    train_s = time.time() - t0
    path = MODEL_DIR / "random_forest" / "model.pkl.gz"       # gzipped: ~60 MB -> ~11 MB, same model
    path.parent.mkdir(parents=True, exist_ok=True)
    import gzip
    path.write_bytes(gzip.compress(pickle.dumps(rf), 6))
    (path.parent / "model.pkl").unlink(missing_ok=True)
    rf.n_jobs = 1                        # one window at a time live: no point spreading it over cores

    def predict(T, I):
        proba = np.zeros((len(T), len(ACTIVITY_LABELS)))
        proba[:, rf.classes_] = rf.predict_proba(window_features(T, I))
        return proba
    one = lambda T, I: predict(T[None], I[None])
    return predict, one, train_s, path.stat().st_size, sum(e.tree_.node_count for e in rf.estimators_), None


def plot_confusion(name, y, proba):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from sklearn.metrics import confusion_matrix
    present = sorted(set(y) | set(proba.argmax(1)))
    cm = confusion_matrix(y, proba.argmax(1), labels=present)
    fig, ax = plt.subplots(figsize=(1.0 + 0.62 * len(present), 0.8 + 0.55 * len(present)))
    ax.imshow(cm, cmap="Oranges")
    names = [ACTIVITY_LABELS[i] for i in present]
    ax.set_xticks(range(len(names)), names, rotation=40, ha="right", fontsize=8)
    ax.set_yticks(range(len(names)), names, fontsize=8)
    for i in range(len(names)):
        for j in range(len(names)):
            ax.text(j, i, cm[i, j], ha="center", va="center", fontsize=8, color="black" if cm[i, j] < cm.max() * .6 else "white")
    ax.set_xlabel("predicted"); ax.set_ylabel("actual"); ax.set_title(name, fontsize=10)
    fig.tight_layout(); fig.savefig(OUT / f"confusion_{name}.png", dpi=150); plt.close(fig)


def plot_summary(rows):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    keys = [("accuracy", "Accuracy"), ("fall_sensitivity", "Falls caught\n(sensitivity)"),
            ("fall_specificity", "No false alarm\n(specificity)"), ("fall_f1", "Fall F1"),
            ("phone_off_specificity", "No false alarm,\nphone off")]
    fig, ax = plt.subplots(figsize=(9, 3.6))
    w = 0.8 / len(rows)
    for i, r in enumerate(rows):
        vals = [r[k] if not np.isnan(r[k]) else 0 for k, _ in keys]
        bars = ax.bar(np.arange(len(keys)) + i * w - 0.4 + w / 2, vals, w, label=r["model"])
        for b, v in zip(bars, vals):
            ax.text(b.get_x() + b.get_width() / 2, v + 0.01, f"{v:.2f}", ha="center", fontsize=7)
    ax.set_xticks(range(len(keys)), [k[1] for k in keys]); ax.set_ylim(0, 1.12)
    ax.legend(frameon=False, fontsize=8, ncol=len(rows), loc="lower center", bbox_to_anchor=(0.5, 1.0))
    for s in ("top", "right"):
        ax.spines[s].set_visible(False)
    fig.tight_layout(); fig.savefig(OUT / "comparison.png", dpi=150); plt.close(fig)


def main(names):
    from sklearn.metrics import accuracy_score, f1_score
    tr, va, te = load("train"), load("val"), load("test")
    if len(te[2]) == 0:
        print("no test windows: run python -m preprocessing.build_dataset first")
        return
    tr, va = phone_dropout(tr), phone_dropout(va, seed=SEED + 1)    # test set stays as recorded
    info_path = PROCESSED_DIR / "split_info.json"
    info = json.loads(info_path.read_text()) if info_path.exists() else {}
    OUT.mkdir(parents=True, exist_ok=True)
    print(f"train {len(tr[2])}  val {len(va[2])}  test {len(te[2])} windows")
    if info.get("test_is_synthetic"):
        print("NOTE: the test set is synthetic. These numbers check the pipeline; they are not report results.")

    rows = []
    for name in names:
        print(f"\n== {name}: {DESCRIPTIONS[name]}")
        if name == "random_forest":
            predict, one, train_s, size, params, epochs = train_rf(tr, va)
        else:
            predict, one, train_s, size, params, epochs = train_deep(name, tr, va)
        proba = predict(te[0], te[1])
        one(te[0][0], te[1][0])                                  # warm-up
        n = min(50, len(te[2]))
        t0 = time.perf_counter()
        for k in range(n):
            one(te[0][k], te[1][k])
        ms = (time.perf_counter() - t0) / n * 1000
        y, pred = te[2], proba.argmax(1)
        r = {"model": name, "description": DESCRIPTIONS[name], "accuracy": accuracy_score(y, pred),
             "macro_f1": f1_score(y, pred, average="macro", zero_division=0), **fall_metrics(y, proba),
             **phone_off_metrics(y, predict, te[0], te[1]),
             "train_seconds": round(train_s, 1), "epochs": epochs, "ms_per_window": round(ms, 2),
             "size_kb": round(size / 1024, 1), "parameters": int(params)}
        rows.append(r)
        from sklearn.metrics import precision_recall_fscore_support
        pr, rc, f1, sup = precision_recall_fscore_support(y, pred, labels=range(len(ACTIVITY_LABELS)), zero_division=0)
        per_class = {ACTIVITY_LABELS[i]: {"precision": round(float(pr[i]), 3), "recall": round(float(rc[i]), 3),
                                          "f1": round(float(f1[i]), 3), "windows": int(sup[i])} for i in range(len(ACTIVITY_LABELS))}
        save_meta(name, r, per_class)
        plot_confusion(name, y, proba)
        print(f"   accuracy {r['accuracy']:.3f}  fall sensitivity {r['fall_sensitivity']:.3f}  "
              f"specificity {r['fall_specificity']:.3f}  F1 {r['fall_f1']:.3f}  {ms:.1f} ms/window  {r['size_kb']} KB\n"
              f"   phone off: sensitivity {r['phone_off_sensitivity']:.3f}  specificity {r['phone_off_specificity']:.3f}")

    cols = ["model", "accuracy", "macro_f1", "fall_sensitivity", "fall_specificity", "fall_precision", "fall_f1",
            "false_alarm_rate", "phone_off_sensitivity", "phone_off_specificity", "phone_off_f1",
            "ms_per_window", "size_kb", "parameters", "train_seconds", "epochs", "tp", "fn", "tn", "fp"]
    fmt = lambda v: f"{v:.3f}" if isinstance(v, float) else str(v)
    with open(OUT / "comparison.csv", "w") as f:
        f.write(",".join(cols) + "\n")
        for r in rows:
            f.write(",".join(fmt(r[c]) for c in cols) + "\n")
    md = ["| Model | Accuracy | Macro F1 | Fall sensitivity | Specificity | Fall precision | Fall F1 | "
          "Sensitivity, phone off | Specificity, phone off | ms / window | Size (KB) |",
          "|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in rows:
        md.append(f"| {r['description']} | {r['accuracy']:.3f} | {r['macro_f1']:.3f} | {r['fall_sensitivity']:.3f} | "
                  f"{r['fall_specificity']:.3f} | {r['fall_precision']:.3f} | {r['fall_f1']:.3f} | "
                  f"{r['phone_off_sensitivity']:.3f} | {r['phone_off_specificity']:.3f} | {r['ms_per_window']} | {r['size_kb']} |")
    note = "\n\nTest set: " + ("SYNTHETIC (pipeline check only)" if info.get("test_is_synthetic") else "real recordings") + \
           f", {len(te[2])} windows from people not used in training: {', '.join(info.get('test_people', [])) or 'see build_dataset output'}."
    (OUT / "comparison.md").write_text("\n".join(md) + note + "\n")
    plot_summary(rows)
    # the dashboard has to work when the phone drops out too, so both count equally
    score = lambda r: (np.nan_to_num(r["fall_f1"]) + np.nan_to_num(r["phone_off_f1"])) / 2
    best = max(rows, key=lambda r: (round(score(r), 3), np.nan_to_num(r["fall_specificity"])))
    (OUT / "best.json").write_text(json.dumps({"best": best["model"], "by": "mean of fall F1 with and without the phone"}))
    print("\n" + "\n".join(md) + note)
    print(f"\nbest (fall F1 with and without the phone): {best['model']}.  Files in {OUT}")


if __name__ == "__main__":
    wanted = [a for a in sys.argv[1:] if a in MODELS] or MODELS
    main(wanted)
