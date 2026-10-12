"""
Simple, explainable features from one 32x24 thermal frame:
where the warm body is, how big it is, and whether it looks upright or lying.

These drive the posture readout on the dashboard and the post-fall check.
They are hand-made rules, not the trained model.
"""
import numpy as np

MIN_AREA = 6          # cells; smaller warm spots are ignored (a mug, a lamp)
WARM_ABOVE = 2.5      # deg C above the room's median counts as "body"


def _largest_blob(mask):
    """4-connected flood fill, fine for 768 cells. Returns list of (r, c)."""
    rows, cols = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    best = []
    for r0, c0 in zip(*np.nonzero(mask)):
        if seen[r0, c0]:
            continue
        stack, blob = [(r0, c0)], []
        seen[r0, c0] = True
        while stack:
            r, c = stack.pop()
            blob.append((r, c))
            for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                rr, cc = r + dr, c + dc
                if 0 <= rr < rows and 0 <= cc < cols and mask[rr, cc] and not seen[rr, cc]:
                    seen[rr, cc] = True
                    stack.append((rr, cc))
        if len(blob) > len(best):
            best = blob
    return best


def room_temp(frame):
    """The room's temperature. Normally the median cell, but when someone stands close and fills
    most of the view the median IS the body, and they'd vanish. Then the coolest cells are the room."""
    med, p10 = float(np.median(frame)), float(np.percentile(frame, 10))
    return p10 + 0.5 if med - p10 > WARM_ABOVE else med


def extract(frame):
    ambient = room_temp(frame)
    mask = frame > ambient + WARM_ABOVE
    blob = _largest_blob(mask)
    out = {"ambient": round(ambient, 1), "peak": round(float(frame.max()), 1),
           "present": False, "posture": "none", "bbox": None}
    if len(blob) < MIN_AREA:
        return out

    rs = np.array([p[0] for p in blob])
    cs = np.array([p[1] for p in blob])
    h = int(rs.max() - rs.min() + 1)
    w = int(cs.max() - cs.min() + 1)
    aspect = h / w
    rows, cols = frame.shape
    low_and_flat = aspect < 1.05 and rs.max() >= rows * 0.66 and h < rows * 0.4
    # Too close to the camera, or cut off at the top: the box shape says nothing about posture
    # (a head and shoulders filling the view looks "wide" = lying). Someone on the floor across
    # the room never touches the top edge, so call it unclear instead of guessing.
    cut_off = rs.min() == 0 and h >= rows * 0.5
    too_close = len(blob) > rows * cols * 0.45 or (cs.min() == 0 and cs.max() == cols - 1)
    if too_close or (cut_off and aspect < 1.25):
        posture = "unclear"
    elif aspect >= 1.25:
        posture = "upright"
    elif aspect <= 0.8 or low_and_flat:
        posture = "lying"
    else:
        posture = "low"           # sitting, bending, crouching
    body_t = frame[rs, cs]
    out.update({
        "present": True,
        "posture": posture,
        "aspect": round(aspect, 2),
        "area": len(blob),
        "bbox": [int(rs.min()), int(cs.min()), h, w],      # row, col, height, width
        "centroid": [round(float(rs.mean()), 1), round(float(cs.mean()), 1)],
        "body_temp": round(float(np.percentile(body_t, 90)), 1),
    })
    return out
