import glob
import os
import numpy as np

from config import RAW_DIR, PROCESSED_DIR, ACTIVITY_LABELS
from preprocessing.sync_align import align_trial
from preprocessing.windowing import make_windows
from preprocessing.normalize import fit_stats, apply_stats, save_stats

LABEL_TO_IDX = {name: i for i, name in enumerate(ACTIVITY_LABELS)}


# webcam/synthetic trials are for testing the pipeline only
ALLOW_SIMULATED = os.environ.get("ALLOW_SIMULATED") == "1"


def load_all_trials():
    trials, skipped = [], 0
    for path in sorted(glob.glob(str(RAW_DIR / "*.npz"))):
        npz = np.load(path)
        source = str(npz["thermal_source"]) if "thermal_source" in npz.files else "unknown"
        if source != "mlx90640" and not ALLOW_SIMULATED:
            skipped += 1
            continue
        label = str(npz["label"])
        if label not in LABEL_TO_IDX:
            print(f"skipping {path}: unknown label '{label}'")
            continue
        trials.append((path, label, npz))
    if skipped:
        print(f"left out {skipped} trials recorded with a simulated thermal source "
              "(set ALLOW_SIMULATED=1 to include them)")
    return trials


def split_trials(trials, val_frac=0.15, test_frac=0.15, seed=0):
    rng = np.random.default_rng(seed)
    by_label = {}
    for t in trials:
        by_label.setdefault(t[1], []).append(t)

    train, val, test = [], [], []
    for label, group in by_label.items():
        idx = rng.permutation(len(group))
        n_val = max(1, int(len(group) * val_frac)) if len(group) > 2 else 0
        n_test = max(1, int(len(group) * test_frac)) if len(group) > 2 else 0
        val += [group[i] for i in idx[:n_val]]
        test += [group[i] for i in idx[n_val:n_val + n_test]]
        train += [group[i] for i in idx[n_val + n_test:]]
    return train, val, test


def build_split(trials):
    Xt_all, Xi_all, y_all = [], [], []
    for path, label, npz in trials:
        thermal, imu_seq = align_trial(npz)
        Xt, Xi = make_windows(thermal, imu_seq, npz["thermal_ts"])
        if len(Xt) == 0:
            print(f"skipping {path}: trial too short for one window")
            continue
        Xt_all.append(Xt)
        Xi_all.append(Xi)
        y_all += [LABEL_TO_IDX[label]] * len(Xt)
    if not Xt_all:
        return np.empty((0,)), np.empty((0,)), np.empty((0,))
    return np.concatenate(Xt_all), np.concatenate(Xi_all), np.array(y_all)


def main():
    trials = load_all_trials()
    print(f"found {len(trials)} raw trials")
    if not trials:
        print("no usable trials in data/raw yet, record some first")
        return

    train_t, val_t, test_t = split_trials(trials)
    print(f"trial split -> train {len(train_t)}  val {len(val_t)}  test {len(test_t)}")

    Xt_tr, Xi_tr, y_tr = build_split(train_t)
    Xt_va, Xi_va, y_va = build_split(val_t)
    Xt_te, Xi_te, y_te = build_split(test_t)
    print(f"windows -> train {len(y_tr)}  val {len(y_va)}  test {len(y_te)}")

    if len(y_tr) == 0:
        print("no training windows produced, check your raw trials")
        return

    stats = fit_stats(Xt_tr, Xi_tr)
    Xt_tr, Xi_tr = apply_stats(Xt_tr, Xi_tr, stats)
    Xt_va, Xi_va = apply_stats(Xt_va, Xi_va, stats) if len(y_va) else (Xt_va, Xi_va)
    Xt_te, Xi_te = apply_stats(Xt_te, Xi_te, stats) if len(y_te) else (Xt_te, Xi_te)

    PROCESSED_DIR.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(PROCESSED_DIR / "train.npz", X_thermal=Xt_tr, X_imu=Xi_tr, y=y_tr)
    np.savez_compressed(PROCESSED_DIR / "val.npz", X_thermal=Xt_va, X_imu=Xi_va, y=y_va)
    np.savez_compressed(PROCESSED_DIR / "test.npz", X_thermal=Xt_te, X_imu=Xi_te, y=y_te)
    save_stats(stats, PROCESSED_DIR / "norm_stats.json")
    print(f"saved to {PROCESSED_DIR}")


if __name__ == "__main__":
    main()