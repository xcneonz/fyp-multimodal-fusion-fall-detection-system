"""Simple features from one 32x24 thermal frame: where the body is, its posture, and the bed or sofa it's on."""
import numpy as np

MIN_AREA = 6
WARM_ABOVE = 2.5
ON_ZONE = 0.5


def _blobs(mask):
    """Every warm shape, 4-connected."""
    rows, cols = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    found = []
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
        found.append(blob)
    return found


def room_temp(frame):
    """The room's temperature."""
    med, p10 = float(np.median(frame)), float(np.percentile(frame, 10))
    return p10 + 0.5 if med - p10 > WARM_ABOVE else med


def on_zone(rs, cs, zones):
    """The marked bed or sofa most of the body is on, or None."""
    best, share = None, ON_ZONE
    for z in zones or ():
        inside = np.mean((rs >= z["r0"]) & (rs <= z["r1"]) & (cs >= z["c0"]) & (cs <= z["c1"]))
        if inside >= share:
            best, share = z["name"], inside
    return best


def extract(frame, zones=None, pick=None):
    """pick(people) chooses the person wearing the motion sensor when more than one is in view; else the biggest."""
    ambient = room_temp(frame)
    mask = frame > ambient + WARM_ABOVE
    people = [b for b in _blobs(mask) if len(b) >= MIN_AREA]
    out = {"ambient": round(ambient, 1), "peak": round(float(frame.max()), 1),
           "present": False, "posture": "none", "bbox": None, "zone": None, "people": len(people)}
    if not people:
        return out
    blob = pick(people) if pick and len(people) > 1 else max(people, key=len)

    rs = np.array([p[0] for p in blob])
    cs = np.array([p[1] for p in blob])
    h = int(rs.max() - rs.min() + 1)
    w = int(cs.max() - cs.min() + 1)
    aspect = h / w
    rows, cols = frame.shape
    low_and_flat = aspect < 1.05 and rs.max() >= rows * 0.66 and h < rows * 0.4
    cut_off = rs.min() == 0 and h >= rows * 0.5
    too_close = len(blob) > rows * cols * 0.45 or (cs.min() == 0 and cs.max() == cols - 1)
    if too_close or (cut_off and aspect < 1.25):
        posture = "unclear"
    elif aspect >= 1.25:
        posture = "upright"
    elif aspect <= 0.8 or low_and_flat:
        posture = "lying"
    else:
        posture = "low"
    body_t = frame[rs, cs]
    out.update({
        "present": True,
        "posture": posture,
        "aspect": round(aspect, 2),
        "area": len(blob),
        "bbox": [int(rs.min()), int(cs.min()), h, w],
        "centroid": [round(float(rs.mean()), 1), round(float(cs.mean()), 1)],
        "body_temp": round(float(np.percentile(body_t, 90)), 1),
        "zone": on_zone(rs, cs, zones),
    })
    return out
