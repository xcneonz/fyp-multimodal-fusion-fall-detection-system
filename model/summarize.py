"""One comparison table for every trained model (they may have been trained in separate runs), and the best one.

    python -m model.summarize
"""
import json

import numpy as np

from config import MODEL_DIR

OUT = MODEL_DIR / "comparison"
ORDER = ["random_forest", "cnn_gru", "cnn_lstm", "cnn3d", "transformer"]


def main():
    rows = []
    for name in ORDER:
        p = MODEL_DIR / name / "meta.json"
        if p.exists():
            m = json.loads(p.read_text())
            rows.append((name, m["description"], m["metrics"]))
    f = lambda v: "n/a" if v is None else f"{v:.3f}"
    md = ["| Model | Accuracy | Macro F1 | Fall sensitivity | Specificity | Fall F1 | Sensitivity, phone off | "
          "Specificity, phone off | Sensitivity, out of view | Specificity, out of view | Validation score | ms / window | Size (KB) |",
          "|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for name, desc, r in rows:
        md.append(f"| {desc} | {f(r['accuracy'])} | {f(r['macro_f1'])} | {f(r['fall_sensitivity'])} | "
                  f"{f(r['fall_specificity'])} | {f(r['fall_f1'])} | {f(r['phone_off_sensitivity'])} | "
                  f"{f(r['phone_off_specificity'])} | {f(r['out_of_view_sensitivity'])} | "
                  f"{f(r['out_of_view_specificity'])} | {f(r.get('val_score'))} | {r['ms_per_window']} | {r['size_kb']} |")
    best = max(rows, key=lambda x: np.nan_to_num(x[2].get("val_score") or 0))
    by = "mean of fall F1 as recorded, with the phone off, and out of the heat sensor's view, on the validation people"
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "comparison.md").write_text("\n".join(md) + "\n\nTest set: generated trials of 4 simulated people not used "
                                       "in training or validation. See real_test.md for real recordings.\n")
    (OUT / "best.json").write_text(json.dumps({"best": best[0], "by": by}))
    print("\n".join(md))
    print(f"\nbest: {best[0]}")


if __name__ == "__main__":
    main()
