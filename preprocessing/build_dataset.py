import glob
import os
import sys
import numpy as np

from config import RAW_DIR, PROCESSED_DIR, ACTIVITY_LABELS, EXTERNAL_DIR, WINDOW_FRAMES, WINDOW_STRIDE
from preprocessing.sync_align import align_trial
from preprocessing.windowing import make_windows
from preprocessing.normalize import fit_stats, apply_stats, save_stats

LABEL_TO_IDX = {name: i for i, name in enumerate(ACTIVITY_LABELS)}


# webcam/synthetic trials are for testing the pipeline only
ALLOW_SIMULATED = os.environ.get("ALLOW_SIMULATED") == "1"

# converted datasets in data/external/<name>/ (preprocessing/import_external.py):
#   python -m preprocessing.build_dataset --external all        (or --external friend_v1,friend_v2)
# or set EXTERNAL=all. Off by default, so your own recordings are used unless you ask.
def _external_names():
    val = os.environ.get("EXTERNAL", "")
    if "--external" in sys.argv:
        i = sys.argv.index("--external")
        val = sys.argv[i + 1] if i + 1 < len(sys.argv) else "all"
    if not val:
        return []
    if val == "all":
        return sorted(p.name for p in EXTERNAL_DIR.glob("*") if p.is_dir())
    return [v.strip() for v in val.split(",") if v.strip()]


def load_external_trials():
    trials = []
    for name in _external_names():
        files = sorted(glob.glob(str(EXTERNAL_DIR / name / "*.npz")))
        if not files:
            print(f"no converted trials in data/external/{name}")
        for path in files:
            npz = np.load(path)
            label = str(npz["label"])
            if label in LABEL_TO_IDX:
                trials.append((path, label, npz))
    if trials:
        print(f"added {len(trials)} trials from data/external ({', '.join(_external_names())})")
    return trials


def _meta(npz, key, default=""):
    return str(npz[key]) if key in npz.files else default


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
    return trials + load_external_trials()


def split_by_person(trials, val_frac=0.15, test_frac=0.15, seed=0, allow_test=True):
    """Trials that carry a participant ID are split by PERSON, so the test set is people
    the model never trained on. A dataset's own train/test split is respected when it has one."""
    rng = np.random.default_rng(seed)
    train, val, test = [], [], []
    marked = [t for t in trials if _meta(t[2], "split") in ("train", "test")]
    rest = [t for t in trials if t not in marked]
    for t in marked:
        (test if _meta(t[2], "split") == "test" and allow_test else train).append(t)
    people = sorted({_meta(t[2], "participant") for t in rest})
    order = [people[i] for i in rng.permutation(len(people))]
    n_test = max(1, round(len(people) * test_frac)) if allow_test and len(people) >= 3 else 0
    n_val = max(1, round(len(people) * val_frac)) if len(people) >= 3 else 0
    test_p, val_p = set(order[:n_test]), set(order[n_test:n_test + n_val])
    for t in rest:
        p = _meta(t[2], "participant")
        (test if p in test_p else val if p in val_p else train).append(t)
    # validation from the marked "train" people too, if none was set aside
    if not val and train:
        tp = sorted({_meta(t[2], "participant") for t in train})
        if len(tp) >= 3:
            vp = set(tp[i] for i in rng.permutation(len(tp))[:max(1, round(len(tp) * val_frac))])
            val = [t for t in train if _meta(t[2], "participant") in vp]
            train = [t for t in train if _meta(t[2], "participant") not in vp]
    return train, val, test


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


STANDING_KEEP = 3        # keep 1 in 3 "standing" windows, so standing doesn't swamp the other activities


def window_labels(npz, label, n):
    """A label per window. Recordings with known action times are labelled second by second:
    before the action = standing, during = the activity, after = the activity if the person stays
    down (falls, lying, sitting...) or standing if they're upright again. -1 = leave the window out.
    Recordings without timing (our own Record page trials) keep one label for the whole trial."""
    ts = npz["thermal_ts"]
    starts = list(range(0, len(ts) - WINDOW_FRAMES + 1, WINDOW_STRIDE))[:n]
    w0 = np.array([ts[i] for i in starts]); w1 = np.array([ts[i + WINDOW_FRAMES - 1] for i in starts])
    a0 = float(npz["action_start"]) if "action_start" in npz.files else float("nan")
    a1 = float(npz["action_end"]) if "action_end" in npz.files else float("nan")
    if not (np.isfinite(a0) and np.isfinite(a1)):
        # older converted data: only the fall start is known; windows before a fall are dropped
        start = float(npz["event_start"]) if "event_start" in npz.files else float("nan")
        out = np.full(n, LABEL_TO_IDX[label])
        if label.startswith("fall") and np.isfinite(start):
            out[w1 < start] = -1
        return out
    upright_after = bool(npz["end_upright"]) if "end_upright" in npz.files else False
    stays = label.startswith("fall") or not upright_after
    standing = LABEL_TO_IDX.get("standing", -1)
    out = np.full(n, -1)
    for k in range(n):
        overlap = min(w1[k], a1) - max(w0[k], a0)
        if overlap >= 0.25 or (w0[k] >= a0 and w1[k] <= a1):
            out[k] = LABEL_TO_IDX[label]                       # the action itself
        elif w1[k] < a0:
            out[k] = standing if k % STANDING_KEEP == 0 else -1 # waiting to start
        elif w0[k] > a1:
            out[k] = LABEL_TO_IDX[label] if stays else (standing if k % STANDING_KEEP == 0 else -1)
        # windows just touching the start/end of the action are ambiguous: left out
    return out


def build_split(trials):
    Xt_all, Xi_all, y_all = [], [], []
    for path, label, npz in trials:
        thermal, imu_seq = align_trial(npz)
        Xt, Xi = make_windows(thermal, imu_seq, npz["thermal_ts"])
        if len(Xt) == 0:
            print(f"skipping {path}: trial too short for one window")
            continue
        labels = window_labels(npz, label, len(Xt))
        keep = labels >= 0
        if not keep.any():
            continue
        Xt_all.append(Xt[keep])
        Xi_all.append(Xi[keep])
        y_all += labels[keep].tolist()
    if not Xt_all:
        return np.empty((0,)), np.empty((0,)), np.empty((0,))
    return np.concatenate(Xt_all), np.concatenate(Xi_all), np.array(y_all)


def main():
    trials = load_all_trials()
    print(f"found {len(trials)} raw trials")
    if not trials:
        print("no usable trials in data/raw yet, record some first")
        return

    # our own recordings (no participant ID yet) keep the original per-activity split;
    # anything with participant IDs is split by person
    own = [t for t in trials if "participant" not in t[2].files]
    grouped = [t for t in trials if "participant" in t[2].files]
    synthetic = [t for t in grouped if _meta(t[2], "is_synthetic") == "True"]
    real_exists = bool(own) or len(synthetic) < len(grouped)
    train_t, val_t, test_t = split_trials(own) if own else ([], [], [])
    if grouped:
        real_grouped = [t for t in grouped if t not in synthetic]
        a, b, c = split_by_person(real_grouped)
        # synthetic data never goes into the test set when there is real data to test on
        d, e, f = split_by_person(synthetic, allow_test=not real_exists)
        train_t, val_t, test_t = train_t + a + d, val_t + b + e, test_t + c + f
        if synthetic and not real_exists:
            print("note: the test set is synthetic. Fine for checking the pipeline, NOT for report results.")
    print(f"trial split -> train {len(train_t)}  val {len(val_t)}  test {len(test_t)}")
    split_people = {n: sorted({_meta(t[2], "participant") for t in g if "participant" in t[2].files})
                    for n, g in (("train", train_t), ("val", val_t), ("test", test_t))}
    if any(split_people.values()):
        print("people per split -> " + "  ".join(f"{k}: {', '.join(v) or '-'}" for k, v in split_people.items()))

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
    # what the test set is, so model/compare.py can say so next to the results
    import json
    (PROCESSED_DIR / "split_info.json").write_text(json.dumps({
        "test_is_synthetic": bool(test_t) and all(_meta(t[2], "is_synthetic") == "True" for t in test_t),
        "test_people": split_people["test"], "val_people": split_people["val"], "train_people": split_people["train"],
        "trials": {"train": len(train_t), "val": len(val_t), "test": len(test_t)}}, indent=2))
    print(f"saved to {PROCESSED_DIR}")


if __name__ == "__main__":
    main()