"""Kinemera seed generator (kinemera-seedgen v1).

    python tools/seedgen/generate.py --seeds <folder of seed .npz> --out data/external/seedgen_v1 --subjects 30 --reps 4 --random-seed 1
"""
import argparse
import csv
import glob
import os
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation, gaussian_filter, map_coordinates

H, W = 62, 80
FPS, IMU_HZ, G = 8.0, 100.0, 9.80665
TH_NOISE = 0.122
ACC_NOISE = np.array([0.094, 0.204, 0.208])
GYR_NOISE = np.array([0.088, 0.069, 0.024])

LABELS = ["fall_forward", "fall_backward", "fall_side", "fall_slow_collapse", "sit_quickly", "bend_pick_up",
          "kneel", "lie_down_deliberate", "walking", "running", "stumble_recover", "jump", "sit_on_floor", "standing"]
FALLS = {"fall_forward", "fall_backward", "fall_side", "fall_slow_collapse"}
HARD_FALLS = FALLS - {"fall_slow_collapse"}
END_POSTURE = {"fall_forward": "lying", "fall_backward": "lying", "fall_side": "lying", "fall_slow_collapse": "lying",
               "sit_quickly": "sitting", "bend_pick_up": "standing", "kneel": "standing",
               "lie_down_deliberate": "lying", "walking": "standing", "running": "standing",
               "stumble_recover": "standing", "jump": "standing", "sit_on_floor": "sitting", "standing": "standing"}
BUILT = {"fall_slow_collapse", "lie_down_deliberate"}

SCENARIOS = {
    "hard_fall": {"out_of_view": .10, "partly_in_view": .05, "sensor_not_worn": .08, "second_person": .08,
                  "fall_then_recover": .08, "long_lie": .06},
    "slow_fall": {"out_of_view": .10, "partly_in_view": .05, "sensor_not_worn": .08, "second_person": .08,
                  "long_lie": .06},
    "walking": {"out_of_view": .06, "sensor_not_worn": .08, "second_person": .08, "sensor_dropped": .08},
    "moving": {"out_of_view": .06, "sensor_not_worn": .08, "second_person": .08},
    "standing": {"sensor_not_worn": .08, "second_person": .08, "sensor_dropped": .10},
    "resting": {"resting": .12, "sensor_not_worn": .08, "second_person": .08},
    "other": {"sensor_not_worn": .08, "second_person": .08},
}


def scenario_group(label):
    if label in HARD_FALLS:
        return "hard_fall"
    if label == "fall_slow_collapse":
        return "slow_fall"
    if label == "walking":
        return "walking"
    if label in ("running", "stumble_recover"):
        return "moving"
    if label == "standing":
        return "standing"
    if label in ("lie_down_deliberate", "sit_on_floor", "sit_quickly"):
        return "resting"
    return "other"


def unit(v):
    v = np.asarray(v, float)
    return v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-9)


def rot_matrix(axis, angle):
    k = unit(axis)
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(angle) * K + (1 - np.cos(angle)) * K @ K


def rotate_series(vecs, axis, angles):
    """Rotate each row of vecs about one axis by its own angle (Rodrigues)."""
    k = unit(axis)
    c, s = np.cos(angles)[:, None], np.sin(angles)[:, None]
    return vecs * c + np.cross(k, vecs) * s + k * (vecs @ k)[:, None] * (1 - c)


def perpendicular(v, rng):
    a = rng.normal(size=3)
    a -= a @ unit(v) * unit(v)
    return unit(a)


def smoothstep(x):
    x = np.clip(x, 0, 1)
    return x * x * (3 - 2 * x)


def moving_avg(x, n):
    if n <= 1:
        return x.copy()
    k = np.ones(n) / n
    pad = np.pad(x, ((n // 2, n - 1 - n // 2), (0, 0)), mode="edge")
    return np.stack([np.convolve(pad[:, c], k, mode="valid") for c in range(x.shape[1])], 1)


def smooth_noise(rng, n, std, width):
    """Band-limited noise: white noise smoothed over `width` samples, rescaled to `std`."""
    x = moving_avg(rng.normal(size=(n, 3)), width)
    return x / (x.std() + 1e-9) * std


class Clip:
    """A recording split into a still room and a person layer, with IMU at 100 Hz on the same clock."""

    def __init__(self, label, tt, alpha, at, bg, a0, a1, it, acc, gyr, name):
        self.label, self.tt, self.alpha, self.at, self.bg = label, tt, alpha, at, bg
        self.a0, self.a1, self.it, self.acc, self.gyr, self.name = a0, a1, it, acc, gyr, name

    @property
    def end(self):
        return float(self.tt[-1])

    def layer(self, s):
        """Person layer at source time s (linear blend of the two nearest frames)."""
        s = float(np.clip(s, 0, self.end))
        i = int(np.searchsorted(self.tt, s, side="right") - 1)
        i = min(max(i, 0), len(self.tt) - 1)
        j = min(i + 1, len(self.tt) - 1)
        f = 0.0 if j == i else (s - self.tt[i]) / (self.tt[j] - self.tt[i])
        return (1 - f) * self.alpha[i] + f * self.alpha[j], (1 - f) * self.at[i] + f * self.at[j]

    def anchor(self):
        """Floor line (lowest row the person reaches) and their column while standing at the start."""
        if getattr(self, "_anchor", None) is not None:
            return self._anchor
        self._anchor = self._find_anchor()
        return self._anchor

    def _find_anchor(self):
        m = self.alpha > 0.5
        rows = [np.nonzero(x.any(1))[0] for x in m]
        bottom = max((r.max() for r in rows if len(r)), default=H - 1)
        k = self.tt < max(self.a0, 0.5)
        cols = np.nonzero(m[k].any(0).any(0))[0] if k.any() and m[k].any() else np.nonzero(m.any(0).any(0))[0]
        return float(bottom), float(np.median(cols)) if len(cols) else W / 2

    def width(self):
        m = self.alpha > 0.5
        ws = [np.ptp(np.nonzero(x.any(0))[0]) + 1 for x in m if x.any()]
        return float(max(ws)) if ws else 10.0


def person_mask(frame):
    return frame > np.median(frame) + 2.5


def split_seed(th):
    """Background per pixel from frames where the person isn't on it; the rest is the person layer."""
    masks = np.stack([binary_dilation(person_mask(f), iterations=2) for f in th])
    bg = np.full((H, W), np.nan, np.float32)
    free = ~masks
    cnt = free.sum(0)
    with np.errstate(invalid="ignore"):
        med = np.nanmedian(np.where(free, th, np.nan), axis=0)
    ok = cnt >= 3
    bg[ok] = med[ok]
    for r in range(H):
        row = bg[r]
        if np.isnan(row).any():
            good = row[~np.isnan(row)]
            row[np.isnan(row)] = np.median(good) if len(good) else np.nanmedian(bg)
    bg = np.nan_to_num(bg, nan=float(np.nanmedian(th)))
    d = th - bg[None]
    alpha = np.clip((d - 0.6) / 1.4, 0, 1).astype(np.float32)
    alpha[~masks] = 0
    at = (alpha * th).astype(np.float32)
    return bg, alpha, at


def peak_resample(ts, vals, grid, half=0.005):
    """Resample to `grid` without losing short impact peaks."""
    out = np.empty((len(grid), vals.shape[1]))
    lo = np.searchsorted(ts, grid - half)
    hi = np.searchsorted(ts, grid + half)
    base = np.stack([np.interp(grid, ts, vals[:, c]) for c in range(vals.shape[1])], 1)
    ref = np.median(np.linalg.norm(vals, axis=1))
    for k in range(len(grid)):
        if hi[k] - lo[k] >= 1:
            seg = vals[lo[k]:hi[k]]
            dev = np.abs(np.linalg.norm(seg, axis=1) - ref)
            out[k] = seg[int(np.argmax(dev))]
        else:
            out[k] = base[k]
    return out


def load_seed(path):
    z = np.load(path)
    t0 = float(z["thermal_ts"][0])
    tt = z["thermal_ts"] - t0
    th = z["thermal_data"].astype(np.float32)
    bg, alpha, at = split_seed(th)
    label = str(z["label"])
    it = np.arange(0, tt[-1] + 1e-9, 1 / IMU_HZ)
    acc = peak_resample(z["acc_ts"] - t0, z["acc_data"], it)
    gyr = peak_resample(z["gyr_ts"] - t0, z["gyr_data"], it)
    a0, a1 = float(z["action_start"]) - t0, float(z["action_end"]) - t0
    if label == "standing":
        a0, a1 = 0.0, float(tt[-1])
    a0, a1 = max(a0, 0.0), min(a1, float(tt[-1]))
    if label in ("jump", "running", "walking", "stumble_recover"):
        mag = np.linalg.norm(acc, axis=1)
        for t in np.arange(a1, it[-1] - 0.5, 0.1):
            if mag[(it >= t) & (it < t + 0.5)].std() > 1.0:
                a1 = min(t + 0.5, float(tt[-1]))
    return Clip(label, tt, alpha, at, bg.astype(np.float32), a0, a1, it, acc, gyr, Path(path).name)


def shift_layers(alpha, at, dr, dc):
    """Move a person layer by (dr, dc) pixels (sub-pixel, zeros outside)."""
    r, c = np.mgrid[0:H, 0:W].astype(float)
    coords = [r - dr, c - dc]
    a = np.stack([map_coordinates(x, coords, order=1, cval=0) for x in alpha])
    t = np.stack([map_coordinates(x, coords, order=1, cval=0) for x in at])
    return a.astype(np.float32), t.astype(np.float32)


def bbox(alpha_frame):
    m = alpha_frame > 0.5
    if not m.any():
        return None
    r, c = np.nonzero(m)
    return r.min(), r.max(), c.min(), c.max()


def synth_rotation_imu(rng, it, g0, stages, move_std, bump=None):
    """Acc and gyr for gravity turning from g0 through `stages`."""
    axis = perpendicular(g0, rng)
    ang = np.zeros(len(it))
    total = 0.0
    rate = np.zeros(len(it))
    for ts_, te_, a in stages:
        prog = smoothstep((it - ts_) / max(te_ - ts_, 1e-3))
        ang += a * prog
        total += a
        dprog = np.gradient(prog, it)
        rate += a * dprog
    g = rotate_series(np.tile(unit(g0) * G, (len(it), 1)), axis, ang)
    moving = np.zeros(len(it))
    for ts_, te_, _ in stages:
        moving = np.maximum(moving, ((it >= ts_ - 0.2) & (it <= te_ + 0.2)).astype(float))
    moving = moving_avg(moving[:, None], 15)[:, 0]
    acc = g + smooth_noise(rng, len(it), move_std, 8) * moving[:, None]
    gyr = axis[None] * rate[:, None] + smooth_noise(rng, len(it), 0.25, 8) * moving[:, None]
    if bump is not None:
        tb, size = bump
        k = np.exp(-0.5 * ((it - tb) / 0.04) ** 2)
        acc += unit(g) * (size * k)[:, None]
    return acc, gyr, g


def build_slow_collapse(rng, seeds):
    """Standing, sink like the sit_on_floor seed, then tip into the lying shape of a fall seed."""
    A = seeds["sit_on_floor"][rng.integers(len(seeds["sit_on_floor"]))]
    falls = [c for l in HARD_FALLS for c in seeds.get(l, []) if l != "fall_backward"]
    B = falls[rng.integers(len(falls))]
    pre = rng.uniform(1.8, 2.5)
    t_down = rng.uniform(2.0, 5.0)
    sink, tip = 0.6 * t_down, 0.4 * t_down
    post = rng.uniform(4.0, 6.0)
    total = pre + t_down + post
    tt = np.arange(0, total, 1 / FPS)
    alpha, at = [], []
    A_end_alpha, A_end_at = A.layer(A.a1)
    B_ly_alpha = B.layer(B.end - 0.3)[0]
    bA, bB = bbox(A_end_alpha), bbox(B_ly_alpha)
    dr = (bA[1] - bB[1]) if bA and bB else 0
    dc = ((bA[2] + bA[3]) / 2 - (bB[2] + bB[3]) / 2) if bA and bB else 0
    Bal, Bat = shift_layers(B.alpha[-12:], B.at[-12:], dr, dc)
    for t in tt:
        if t < pre:
            a, b = A.layer(A.a0 - (pre - t))
        elif t < pre + sink:
            a, b = A.layer(A.a0 + (t - pre) / sink * (A.a1 - A.a0))
        elif t < pre + t_down:
            f = smoothstep((t - pre - sink) / tip)
            k = int(rng.integers(len(Bal)))
            a = (1 - f) * A_end_alpha + f * Bal[k]
            b = (1 - f) * A_end_at + f * Bat[k]
        else:
            k = int(rng.integers(len(Bal)))
            a, b = Bal[k], Bat[k]
        alpha.append(a)
        at.append(b)
    it = np.arange(0, total, 1 / IMU_HZ)
    g0 = A.acc[A.it < A.a0].mean(0) if (A.it < A.a0).any() else A.acc[:50].mean(0)
    turn = np.radians(rng.uniform(68, 100))
    stages = [(pre, pre + sink, turn * 0.35), (pre + sink, pre + t_down, turn * 0.65)]
    acc, gyr, _ = synth_rotation_imu(rng, it, g0, stages, rng.uniform(0.3, 0.7),
                                     bump=(pre + t_down + 0.05, rng.uniform(1.0, 3.0)))
    return Clip("fall_slow_collapse", tt, np.stack(alpha), np.stack(at), A.bg, pre, pre + t_down, it, acc, gyr,
                f"{A.name};{B.name}")


def build_lie_down(rng, seeds):
    """Sit down, then lie back, usually raised as on a bed or sofa."""
    A = seeds["sit_quickly"][rng.integers(len(seeds["sit_quickly"]))]
    falls = [c for l in HARD_FALLS for c in seeds.get(l, []) if l != "fall_backward"]
    B = falls[rng.integers(len(falls))]
    furniture = rng.random() < 0.7
    pre = rng.uniform(1.8, 2.5)
    sit = rng.uniform(1.0, 1.6)
    pause = rng.uniform(0.5, 1.2)
    lie = rng.uniform(1.5, 2.5)
    post = rng.uniform(4.0, 6.0)
    total = pre + sit + pause + lie + post
    tt = np.arange(0, total, 1 / FPS)
    A_end_alpha, A_end_at = A.layer(A.a1)
    bA, bB = bbox(A_end_alpha), bbox(B.layer(B.end - 0.3)[0])
    raise_rows = rng.uniform(4, 12) if furniture else 0.0
    dr = ((bA[1] - bB[1]) - raise_rows) if bA and bB else -raise_rows
    dc = ((bA[2] + bA[3]) / 2 - (bB[2] + bB[3]) / 2) if bA and bB else 0
    Bal, Bat = shift_layers(B.alpha[-12:], B.at[-12:], dr, dc)
    alpha, at = [], []
    for t in tt:
        if t < pre:
            a, b = A.layer(A.a0 - (pre - t))
        elif t < pre + sit:
            a, b = A.layer(A.a0 + (t - pre) / sit * (A.a1 - A.a0))
        elif t < pre + sit + pause:
            a, b = A_end_alpha, A_end_at
        elif t < pre + sit + pause + lie:
            f = smoothstep((t - pre - sit - pause) / lie)
            k = int(rng.integers(len(Bal)))
            a = (1 - f) * A_end_alpha + f * Bal[k]
            b = (1 - f) * A_end_at + f * Bat[k]
        else:
            k = int(rng.integers(len(Bal)))
            a, b = Bal[k], Bat[k]
        alpha.append(a)
        at.append(b)
    it = np.arange(0, total, 1 / IMU_HZ)
    g0 = A.acc[A.it < A.a0].mean(0) if (A.it < A.a0).any() else A.acc[:50].mean(0)
    turn = np.radians(rng.uniform(60, 100))
    first = np.radians(rng.uniform(10, 25))
    stages = [(pre, pre + sit, first), (pre + sit + pause, pre + sit + pause + lie, turn - first)]
    acc, gyr, _ = synth_rotation_imu(rng, it, g0, stages, rng.uniform(0.25, 0.5))
    return Clip("lie_down_deliberate", tt, np.stack(alpha), np.stack(at), A.bg, pre, pre + sit + pause + lie,
                it, acc, gyr, f"{A.name};{B.name}")


def hybrid_clip(thermal_clip, imu_clip, label):
    """Thermal from one seed, IMU from another, stretched onto the first's timeline."""
    T, I = thermal_clip, imu_clip
    it = np.arange(0, T.end + 1e-9, 1 / IMU_HZ)
    src = np.interp(it, [0, T.a0, T.a1, T.end], [max(I.a0 - T.a0, 0), I.a0, I.a1, min(I.a1 + (T.end - T.a1), I.end)])
    acc = np.stack([np.interp(src, I.it, I.acc[:, c]) for c in range(3)], 1)
    gyr = np.stack([np.interp(src, I.it, I.gyr[:, c]) for c in range(3)], 1)
    return Clip(label, T.tt, T.alpha, T.at, T.bg, T.a0, T.a1, it, acc, gyr, f"{T.name};{I.name}")


def make_subject(rng, idx):
    return {
        "id": f"sim{idx:02d}",
        "size": rng.uniform(0.85, 1.15),
        "body": rng.uniform(-1.0, 1.0),
        "speed": rng.uniform(0.85, 1.2),
        "phone": rot_matrix(rng.normal(size=3), np.radians(rng.uniform(0, 20))),
        "noise": rng.uniform(0.7, 2.0),
        "blur": rng.uniform(0.0, 0.8),
        "pattern": rng.normal(0, 0.05, (H, W)).astype(np.float32),
        "objects": [(rng.uniform(4, H - 4), rng.uniform(4, W - 4), rng.uniform(1.5, 4), rng.uniform(2, 6))
                    for _ in range(rng.integers(0, 3))],
        "imu_noise": rng.uniform(0.8, 1.3),
    }


def render_person(alpha, at, src_anchor, dst_anchor, scale, mirror):
    """Person layer moved so src_anchor (floor row, column) lands on dst_anchor, scaled about it."""
    r, c = np.mgrid[0:H, 0:W].astype(float)
    sr = src_anchor[0] + (r - dst_anchor[0]) / scale
    dc = (c - dst_anchor[1]) / scale
    sc = src_anchor[1] - dc if mirror else src_anchor[1] + dc
    if scale < 1:
        alpha = gaussian_filter(alpha, 0.5 / scale - 0.5)
        at = gaussian_filter(at, 0.5 / scale - 0.5)
    a = map_coordinates(alpha, [sr, sc], order=1, cval=0)
    t = map_coordinates(at, [sr, sc], order=1, cval=0)
    return a, t


def time_map(clip, pre_new, act_new, post_new):
    act_old = max(clip.a1 - clip.a0, 1e-3)

    def src(tau):
        tau = np.asarray(tau, float)
        out = np.where(tau < pre_new, clip.a0 - (pre_new - tau),
                       np.where(tau < pre_new + act_new, clip.a0 + (tau - pre_new) / act_new * act_old,
                                clip.a1 + (tau - pre_new - act_new)))
        return np.clip(out, 0, clip.end)
    return src, pre_new + act_new + post_new


def imu_at(clip, s):
    acc = np.stack([np.interp(s, clip.it, clip.acc[:, c]) for c in range(3)], 1)
    gyr = np.stack([np.interp(s, clip.it, clip.gyr[:, c]) for c in range(3)], 1)
    return acc, gyr


def add_tilt_events(rng, it, acc, gyr, t_from, t_to, every, angle_range, burst, hold=True):
    """Small shifts while resting or after a fall: a slow tilt (held, or back again) with a brief movement."""
    t = t_from + rng.uniform(0.5, every[0])
    while t < t_to - 1.0:
        g = acc[it >= t][:20].mean(0) if (it >= t).any() else acc[-1]
        axis = perpendicular(g, rng)
        ang = np.radians(rng.uniform(*angle_range))
        dur = rng.uniform(0.6, 1.2)
        prog = smoothstep((it - t) / dur)
        if not hold:
            prog = prog - smoothstep((it - t - dur - rng.uniform(0.3, 1.0)) / dur)
        k = it >= t - 0.1
        acc[k] = rotate_series(acc[k], axis, (ang * prog)[k])
        rate = np.gradient(ang * prog, it)
        gyr += axis[None] * rate[:, None]
        win = (it >= t) & (it <= t + rng.uniform(0.3, 0.8))
        acc[win] += smooth_noise(rng, int(win.sum()), rng.uniform(*burst), 5) if win.sum() > 6 else 0
        t += rng.uniform(*every)


def drop_phone(rng, it, acc, gyr, td):
    """The phone falls on its own: free fall, a knock and a bounce, then still."""
    newg = unit(rng.normal(size=3)) * G
    fall = (it >= td) & (it < td + 0.3)
    acc[fall] = rng.normal(0, 0.4, (fall.sum(), 3))
    gyr[fall] = rng.normal(0, 4.0, (fall.sum(), 3))
    after = it >= td + 0.3
    acc[after] = newg + rng.normal(0, ACC_NOISE * 0.4, (after.sum(), 3))
    gyr[after] = rng.normal(0, GYR_NOISE * 0.4, (after.sum(), 3))
    peak = rng.uniform(20, 60)
    for j, (dt, f) in enumerate([(0.30, 1.0), (0.30 + rng.uniform(0.1, 0.2), rng.uniform(0.2, 0.45)),
                                 (0.30 + rng.uniform(0.25, 0.45), rng.uniform(0.05, 0.2))]):
        if j == 2 and rng.random() < 0.5:
            break
        w = np.exp(-0.5 * ((it - td - dt) / 0.012) ** 2)
        acc += unit(rng.normal(size=3))[None] * (peak * f * w)[:, None]
        gyr += unit(rng.normal(size=3))[None] * (rng.uniform(3, 10) * f * w)[:, None]


def generate_trial(rng, clip, subj, scenario, seeds):
    label = clip.label
    is_fall = label in FALLS
    if label == "standing":
        pre_new, act_new, post_new = 0.0, rng.uniform(6.0, 9.0), 0.0
        src, total = (lambda tau: np.clip(np.asarray(tau, float) * (clip.end / act_new), 0, clip.end)), act_new
    else:
        sp = subj["speed"] if label not in HARD_FALLS else np.clip(subj["speed"], 0.85, 1.15)
        if label in BUILT:
            sp = 1.0
        pre_new = rng.uniform(1.5, 3.0)
        act_new = (clip.a1 - clip.a0) / sp
        post_new = rng.uniform(3.0, 6.0)
        if scenario in ("long_lie", "resting"):
            post_new = rng.uniform(20.0, 40.0)
        if scenario == "fall_then_recover":
            post_new = rng.uniform(3.0, 6.0)
        src, total = time_map(clip, pre_new, act_new, post_new)
    a0n, a1n = pre_new, pre_new + act_new

    n = int(total * FPS)
    tt = np.arange(n) / FPS + rng.uniform(-0.03, 0.03, n) / FPS
    tt[0] = 0.0
    tt = np.maximum.accumulate(np.clip(tt, 0, None))
    it = np.arange(0, tt[-1] + 1 / FPS, 1 / IMU_HZ)
    shift = rng.uniform(-0.03, 0.03)
    a1n = min(a1n, float(tt[-1]))

    mirror = rng.random() < 0.5
    dist = rng.uniform(0.6, 1.1)
    scale = subj["size"] * dist
    floor, col = clip.anchor()
    wid = clip.width() * scale
    dst_floor = float(np.clip(floor + (dist - 1.0) * 25 + rng.uniform(-3, 3), 20, H - 1))
    lo, hi = wid / 2 + 1, W - wid / 2 - 1
    dst_col = float(np.clip(col + rng.uniform(-16, 16), lo, hi)) if lo < hi else W / 2
    if scenario == "partly_in_view":
        out_frac = rng.uniform(0.4, 0.6)
        dst_col = (wid / 2 - out_frac * wid) if rng.random() < 0.5 else (W - wid / 2 + out_frac * wid)
    cols = np.full(n, dst_col)
    visible = np.ones(n, bool)
    if scenario == "out_of_view":
        t_exit = float(np.clip(a0n + rng.uniform(-0.8, 0.3), 0.6, tt[-1] - 0.5))
        edge = (W + wid) if dst_col > W / 2 else -wid
        k = (tt > t_exit - 0.8) & (tt <= t_exit)
        cols[k] = dst_col + (edge - dst_col) * smoothstep((tt[k] - (t_exit - 0.8)) / 0.8)
        visible[tt > t_exit] = False

    room = clip.bg[:, ::-1] if mirror else clip.bg
    room = room + rng.uniform(-3.0, 4.0)
    for (r0, c0, sig, amp) in subj["objects"]:
        rr, cc = np.mgrid[0:H, 0:W]
        room = room + amp * np.exp(-0.5 * (((rr - r0) / sig) ** 2 + ((cc - c0) / sig) ** 2))
    room = room.astype(np.float32)

    visitor = None
    if scenario == "second_person":
        if is_fall and rng.random() < 0.5 and seeds.get("kneel"):
            V = seeds["kneel"][rng.integers(len(seeds["kneel"]))]
            v_start = a1n + rng.uniform(2.0, 4.0) - V.a0
            v_col = dst_col + (wid / 2 + rng.uniform(4, 9)) * (1 if rng.random() < 0.5 else -1)
        else:
            pool = [c for l in ("walking", "standing", "running") for c in seeds.get(l, [])]
            V = pool[rng.integers(len(pool))]
            v_start = rng.uniform(-2.0, 2.0)
            v_col = rng.uniform(10, W - 10)
        vs = rng.uniform(0.6, 1.1)
        visitor = (V, v_start, (float(np.clip(V.anchor()[0] + (vs - 1) * 25, 20, H - 1)), v_col), vs, rng.random() < 0.5,
                   rng.uniform(-1.0, 1.0))

    frames = np.empty((n, H, W), np.float32)
    s_th = src(tt)
    pn = TH_NOISE * subj["noise"]
    for k in range(n):
        f = room.copy()
        layers = []
        if visible[k]:
            a, b = clip.layer(s_th[k])
            layers.append(render_person(a, b, (floor, col), (dst_floor, cols[k]), scale, mirror) + (subj["body"],))
        if visitor is not None:
            V, v_start, v_anchor, vs, vmir, vbody = visitor
            sv = tt[k] - v_start
            if 0 <= sv <= V.end:
                a, b = V.layer(sv)
                layers.append(render_person(a, b, V.anchor(), v_anchor, vs, vmir) + (vbody,))
        for a, b, body in layers:
            with np.errstate(invalid="ignore", divide="ignore"):
                temp = np.where(a > 1e-3, b / np.maximum(a, 1e-3), 0) + body
            temp = np.maximum(temp, f + 3.0)
            a = np.clip(a, 0, 1)
            f = f * (1 - a) + temp * a
        if subj["blur"] > 0.05:
            f = gaussian_filter(f, subj["blur"])
        frames[k] = f + subj["pattern"] + np.random.default_rng(rng.integers(1 << 31)).normal(0, pn, (H, W))
    frames = np.clip(frames, 15, 40)

    s_imu = src(it + shift)
    acc, gyr = imu_at(clip, s_imu)
    held = (s_imu <= 1e-6) | (s_imu >= clip.end - 1e-6)
    k_mov = rng.uniform(0.9, 1.1)
    k_imp = rng.uniform(0.8, 1.3) if label in HARD_FALLS else k_mov
    g_lp = moving_avg(acc, 40)
    in_act = (it >= a0n) & (it <= a1n)
    kk = np.where(in_act, k_imp, k_mov)[:, None]
    acc = g_lp + kk * (acc - g_lp)
    gyr = gyr * rng.uniform(0.9, 1.1)
    breath = rng.uniform(0.02, 0.08) * np.sin(2 * np.pi * rng.uniform(0.2, 0.3) * it + rng.uniform(0, 6.28))
    acc = acc + unit(g_lp) * breath[:, None]
    acc[held] += smooth_noise(rng, int(held.sum()), 0.04, 20) if held.sum() > 25 else 0
    if is_fall and scenario not in ("fall_then_recover",) and rng.random() < 0.25:
        add_tilt_events(rng, it, acc, gyr, a1n + 0.5, it[-1], (1.5, 3.5), (3, 15), (0.3, 1.5), hold=False)
    if scenario == "resting":
        add_tilt_events(rng, it, acc, gyr, a1n + 1.0, it[-1], (5, 15), (5, 20), (0.5, 2.0), hold=True)
    elif label in ("lie_down_deliberate", "sit_on_floor", "sit_quickly") and rng.random() < 0.6:
        add_tilt_events(rng, it, acc, gyr, a1n + 1.0, it[-1], (2.5, 6), (5, 15), (0.5, 1.5), hold=True)

    recover_onset = None
    if scenario == "fall_then_recover":
        recover_onset = float(tt[-1] + 1 / FPS)
        up = rng.uniform(1.6, 2.6)
        stand = rng.uniform(2.0, 3.0)
        act_idx = np.nonzero((tt >= a0n) & (tt <= a1n + 0.3))[0]
        pre_idx = np.nonzero(tt < a0n)[0]
        n_up, n_st = int(up * FPS), int(stand * FPS)
        rev = act_idx[::-1][np.linspace(0, len(act_idx) - 1, n_up).astype(int)] if len(act_idx) else np.zeros(n_up, int)
        st = pre_idx[np.arange(n_st) % max(len(pre_idx), 1)] if len(pre_idx) else np.zeros(n_st, int)
        extra = frames[np.concatenate([rev, st])] + np.random.default_rng(rng.integers(1 << 31)).normal(0, pn * 0.7, (n_up + n_st, H, W))
        frames = np.concatenate([frames, np.clip(extra, 15, 40)])
        tt = np.concatenate([tt, recover_onset + np.arange(n_up + n_st) / FPS])
        it2 = np.arange(it[-1] + 1 / IMU_HZ, tt[-1] + 1 / FPS, 1 / IMU_HZ)
        g_end = acc[-30:].mean(0)
        g_start = acc[it < max(a0n - 0.2, 0.1)].mean(0) if (it < a0n - 0.2).any() else acc[:30].mean(0)
        axis = unit(np.cross(g_end, g_start))
        total_ang = np.arccos(np.clip(unit(g_end) @ unit(g_start), -1, 1))
        prog = smoothstep((it2 - recover_onset) / up)
        g2 = rotate_series(np.tile(unit(g_end) * G, (len(it2), 1)), axis, total_ang * prog)
        movement = ((it2 >= recover_onset) & (it2 <= recover_onset + up)).astype(float)
        acc2 = g2 + smooth_noise(rng, len(it2), rng.uniform(0.6, 1.2), 6) * movement[:, None]
        gyr2 = axis[None] * np.gradient(total_ang * prog, it2)[:, None] + smooth_noise(rng, len(it2), 0.3, 6) * movement[:, None]
        acc = np.concatenate([acc, acc2])
        gyr = np.concatenate([gyr, gyr2])
        it = np.concatenate([it, it2])

    acc = acc @ subj["phone"].T
    gyr = gyr @ subj["phone"].T
    nf = subj["imu_noise"]
    acc = acc + rng.normal(0, ACC_NOISE * 0.6 * nf, acc.shape)
    gyr = gyr + rng.normal(0, GYR_NOISE * 0.6 * nf, gyr.shape)
    if scenario == "sensor_not_worn":
        g = unit(rng.normal(size=3)) * G
        acc = g + rng.normal(0, ACC_NOISE * 0.4, acc.shape)
        gyr = rng.normal(0, GYR_NOISE * 0.4, gyr.shape)
    if scenario == "sensor_dropped":
        td = rng.uniform(max(a0n, 1.5), max(min(a1n, it[-1] - 2.0), max(a0n, 1.5) + 0.1))
        drop_phone(rng, it, acc, gyr, td)

    end_posture = END_POSTURE[label] if scenario != "fall_then_recover" else "standing"
    meta = {
        "label": label, "subject": subj["id"], "scenario": scenario, "seed_file": clip.name,
        "action_onset_s": float(a0n), "action_end_s": float(a1n),
        "fall_onset_s": round(a0n, 3) if is_fall else None,
        "recover_onset_s": recover_onset, "end_posture": END_POSTURE[label],
        "in_view_at_end": bool(visible[-1]) and scenario != "partly_in_view",
        "sensor_worn": scenario != "sensor_not_worn" and scenario != "sensor_dropped",
        "people_in_view": 2 if visitor is not None else 1,
    }
    return tt, frames, it, acc, gyr, meta


def pick_scenarios(rng, label, n):
    shares = SCENARIOS[scenario_group(label)]
    out = ["normal"] * n
    order = rng.permutation(n)
    i = 0
    for name, share in shares.items():
        m = max(1, int(round(share * n)))
        for j in order[i:i + m]:
            out[j] = name
        i += m
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seeds", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--subjects", type=int, default=30)
    ap.add_argument("--reps", type=int, default=4)
    ap.add_argument("--random-seed", type=int, default=1)
    ap.add_argument("--name", default="seedgen_v1")
    ap.add_argument("--labels", default="", help="comma list to generate only some labels (testing)")
    args = ap.parse_args()

    rng = np.random.default_rng(args.random_seed)
    seeds = {}
    for p in sorted(glob.glob(os.path.join(args.seeds, "*.npz"))):
        c = load_seed(p)
        seeds.setdefault(c.label, []).append(c)
    print("seeds:", {k: len(v) for k, v in seeds.items()})
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    subjects = [make_subject(rng, i + 1) for i in range(args.subjects)]
    labels = [l for l in LABELS if not args.labels or l in args.labels.split(",")]
    rows = []
    for label in labels:
        n = args.subjects * args.reps
        scen = pick_scenarios(rng, label, n)
        for k in range(n):
            subj = subjects[k % args.subjects]
            rep = k // args.subjects + 1
            trng = np.random.default_rng(rng.integers(1 << 62))
            if label == "fall_slow_collapse":
                clip = build_slow_collapse(trng, seeds)
            elif label == "lie_down_deliberate":
                clip = build_lie_down(trng, seeds)
            else:
                pool = seeds[label]
                clip = pool[trng.integers(len(pool))]
                if label == "fall_backward" and scen[k] != "out_of_view":
                    others = [c for l in ("fall_forward", "fall_side") for c in seeds.get(l, [])]
                    clip = hybrid_clip(others[trng.integers(len(others))], clip, "fall_backward")
            tt, frames, it, acc, gyr, meta = generate_trial(trng, clip, subj, scen[k], seeds)
            fname = f"{label}_{subj['id']}_{rep:02d}_{k:03d}.npz"
            np.savez_compressed(
                out / fname,
                label=np.array(label), trial=np.array(rep), thermal_source=np.array(f"external:{args.name}"),
                dataset=np.array(args.name), participant=np.array(f"{args.name}:{subj['id']}"), split=np.array(""),
                is_synthetic=np.array(True), original=np.array(meta["seed_file"]), original_path=np.array(fname),
                scenario=np.array(meta["scenario"]),
                event_start=np.array(float(meta["fall_onset_s"]) if meta["fall_onset_s"] is not None else np.nan),
                action_start=np.array(meta["action_onset_s"]), action_end=np.array(meta["action_end_s"]),
                end_upright=np.array(meta["end_posture"] == "standing"),
                recover_onset=np.array(meta["recover_onset_s"] if meta["recover_onset_s"] is not None else np.nan),
                thermal_ts=tt.astype(np.float64), thermal_data=frames.astype(np.float16),
                acc_ts=it.astype(np.float64), acc_data=acc.astype(np.float32),
                gyr_ts=it.astype(np.float64), gyr_data=gyr.astype(np.float32))
            rows.append([fname, label, subj["id"], meta["scenario"], "80x62", meta["seed_file"]])
        print(f"  {label}: {n}")
    with open(out / "manifest.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["file", "label", "subject", "scenario", "sensor", "seed_file"])
        w.writerows(rows)
    print(f"wrote {len(rows)} trials to {out}")


if __name__ == "__main__":
    main()
