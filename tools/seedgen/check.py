"""Checks every generated trial against the rules in the brief and writes check_report.md (+ plots)."""
import glob
import os
import sys
from collections import Counter
from pathlib import Path

import numpy as np

FALLS = {"fall_forward", "fall_backward", "fall_side", "fall_slow_collapse"}
HARD = FALLS - {"fall_slow_collapse"}
UPRIGHT = {"bend_pick_up", "kneel", "walking", "running", "stumble_recover", "jump", "standing"}


def angle(a, b):
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
    return float(np.degrees(np.arccos(np.clip(a @ b, -1, 1))))


def check(path):
    z = np.load(path)
    lab, scen = str(z["label"]), str(z["scenario"])
    tt, th = z["thermal_ts"], z["thermal_data"].astype(np.float32)
    it, acc = z["acc_ts"], z["acc_data"]
    a0, a1 = float(z["action_start"]), float(z["action_end"])
    mag = np.linalg.norm(acc, axis=1)
    fails = []
    if th.shape[1:] != (62, 80):
        fails.append("shape")
    if th.min() < 15 or th.max() > 40:
        fails.append("temp range")
    fps = (len(tt) - 1) / (tt[-1] - tt[0])
    hz = (len(it) - 1) / (it[-1] - it[0])
    if not 7.5 <= fps <= 8.5:
        fails.append(f"fps {fps:.1f}")
    if not 95 <= hz <= 105:
        fails.append(f"imu {hz:.0f} Hz")
    if abs(it[-1] - tt[-1]) > 0.3 or tt[0] != 0 or it[0] != 0:
        fails.append("time span")
    if not (0 <= a0 < a1 <= tt[-1] + 1e-6):
        fails.append("action times")
    start = acc[it < max(a0 - 0.2, 0.3)] if a0 > 0.5 else acc[:30]
    end = acc[it > it[-1] - 1.0]
    still_med = float(np.median(np.linalg.norm(start, axis=1)))
    worn = scen not in ("sensor_not_worn",)
    if not 9.3 <= still_med <= 10.3 and lab not in ("walking", "running"):
        fails.append(f"still |a| {still_med:.2f}")
    turn = angle(start.mean(0), end.mean(0))
    peak = float(mag[(it >= a0 - 0.2) & (it <= a1 + 0.2)].max()) if ((it >= a0 - 0.2) & (it <= a1 + 0.2)).any() else 0
    if worn and scen != "sensor_dropped":
        if lab in HARD and scen != "fall_then_recover":
            if peak < 18:
                fails.append(f"fall peak {peak:.1f}")
            if turn < 60:
                fails.append(f"fall turn {turn:.0f}")
        if lab == "fall_slow_collapse":
            if turn < 60:
                fails.append(f"collapse turn {turn:.0f}")
            if peak > 14:
                fails.append(f"collapse peak {peak:.1f}")
        if lab == "lie_down_deliberate" and peak > 13.5:
            fails.append(f"lie peak {peak:.1f}")
        limit = {"kneel": 60, "running": 45, "jump": 30}.get(lab, 25)
        if (lab in UPRIGHT or scen == "fall_then_recover") and turn > limit:
            fails.append(f"upright turn {turn:.0f}")
    if scen == "out_of_view":
        last = th[-3:]
        if (last > np.median(last) + 4).sum() > 3 * 25:
            fails.append("person still visible at end")
    if scen == "sensor_not_worn" and np.std(mag) > 0.3:
        fails.append("not-worn signal moves")
    return dict(file=Path(path).name, label=lab, scenario=scen, subject=str(z["participant"]).split(":")[-1],
                fps=fps, hz=hz, still=still_med, turn=turn, peak=peak, fails=fails, dur=float(tt[-1]))


def plots(folder, picks, out):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(len(picks), 4, figsize=(15, 3.1 * len(picks)), gridspec_kw={"width_ratios": [1, 1, 1, 1.7]})
    for r, f in enumerate(picks):
        z = np.load(f)
        tt, th = z["thermal_ts"], z["thermal_data"].astype(np.float32)
        a0, a1 = float(z["action_start"]), float(z["action_end"])
        for c, (t, lab) in enumerate([(a0 - 0.5, "before"), ((a0 + a1) / 2, "during"), (tt[-1] - 0.5, "end")]):
            i = int(np.argmin(abs(tt - t)))
            ax[r, c].imshow(th[i], cmap="inferno", vmin=np.percentile(th, 2), vmax=36)
            ax[r, c].set_title(f"{z['label']} / {z['scenario']}: {lab}", fontsize=8)
            ax[r, c].axis("off")
        it = z["acc_ts"]
        ax[r, 3].plot(it, np.linalg.norm(z["acc_data"], axis=1), lw=.7, label="|acc| m/s²")
        ax[r, 3].plot(it, np.linalg.norm(z["gyr_data"], axis=1) * 5, lw=.7, label="|gyr| ×5")
        ax[r, 3].axvspan(a0, a1, color="orange", alpha=.2)
        ax[r, 3].legend(fontsize=7)
    plt.tight_layout()
    plt.savefig(out, dpi=90)


def main():
    folder = sys.argv[1]
    files = sorted(glob.glob(os.path.join(folder, "*.npz")))
    res = [check(f) for f in files]
    bad = [r for r in res if r["fails"]]
    lines = ["# Generated data check\n",f"{len(res)} trials checked, {len(bad)} with a problem.\n"]
    lines.append("| label | trials | median fall/impact peak (m/s²) | median turn (°) | median length (s) |")
    lines.append("|---|---|---|---|---|")
    for lab in sorted({r['label'] for r in res}):
        g = [r for r in res if r["label"] == lab and r["scenario"] in ("normal",)]
        g = g or [r for r in res if r["label"] == lab]
        lines.append(f"| {lab} | {sum(r['label'] == lab for r in res)} | {np.median([r['peak'] for r in g]):.1f} | "
                     f"{np.median([r['turn'] for r in g]):.0f} | {np.median([r['dur'] for r in g]):.1f} |")
    lines.append("\n## Scenarios\n")
    for k, v in sorted(Counter(r["scenario"] for r in res).items()):
        lines.append(f"- {k}: {v}")
    lines.append(f"\n## Simulated people\n\n{len({r['subject'] for r in res})} people, "
                 f"{min(Counter(r['subject'] for r in res).values())} to {max(Counter(r['subject'] for r in res).values())} trials each.")
    if bad:
        lines.append("\n## Problems\n")
        for r in bad[:60]:
            lines.append(f"- {r['file']}: {', '.join(r['fails'])}")
    Path(folder, "check_report.md").write_text("\n".join(lines))
    print("\n".join(lines[:40]))
    if len(sys.argv) > 2:
        want = [("fall_forward", "normal"), ("fall_backward", "normal"), ("fall_slow_collapse", "normal"),
                ("lie_down_deliberate", "normal"), ("fall_side", "out_of_view"), ("standing", "sensor_dropped"),
                ("fall_forward", "second_person"), ("jump", "normal")]
        picks = []
        for lab, sc in want:
            m = [Path(folder, r["file"]) for r in res if r["label"] == lab and r["scenario"] == sc]
            if m:
                picks.append(m[0])
        plots(folder, picks, sys.argv[2])


if __name__ == "__main__":
    main()
