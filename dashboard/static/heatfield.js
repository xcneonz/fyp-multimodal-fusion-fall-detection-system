"use strict";
(function () {
  const W = 32, H = 24, FPS = 8, T_MIN = 20.6, T_MAX = 35.2, OUTSIDE = 0.42, ROOM = 21.6;
  const LO = 20.2, HI = 34.4;                      // the smooth view's colour range: the room reads as deep violet
  const INFERNO = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];
  const LUT = [], RGB = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const p = (i / 255) * (INFERNO.length - 1), k = Math.min(INFERNO.length - 2, Math.floor(p)), f = p - k;
    const c = INFERNO[k].map((v, j) => Math.round(v + (INFERNO[k + 1][j] - v) * f));
    LUT.push(`rgb(${c.join(",")})`); RGB.set(c, i * 3);
  }
  const clamp01 = (t) => Math.max(0, Math.min(1, t));
  const ease = (t) => t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  const TONE = { calm: "#7FD1A8", watch: "#FFC24B", crit: "#FF5B4F", ok: "#7FD1A8" };

  const CHAIR = 24.5;
  function room(x, y) {
    let t = ROOM + 0.35 * Math.sin(x * 0.31 + 1.3) * Math.cos(y * 0.27 - 0.4) + 0.2 * Math.sin(x * 0.9 + y * 0.6);
    t -= 1.6 * Math.exp(-(((x - 5) / 3.2) ** 2 + ((y - 4) / 2.4) ** 2));       // window: a little cooler
    t += 1.2 * Math.exp(-(((x - 30.5) / 1.4) ** 2 + ((y - 9) / 4) ** 2));      // the laptop on a shelf
    t += 0.9 * Math.exp(-(((x + 9) / 2.2) ** 2 + ((y - 15) / 5) ** 2));        // a lamp, out of the sensor's view
    if (y >= 22) t -= 0.7;                                                      // floor
    return t;
  }

  function standing(x, bob = 0) {
    return { head: [x, 8.2 + bob], neck: [x, 10.6 + bob], hip: [x, 15.3 + bob], kneeA: [x + .3, 18.7], footA: [x + .4, 22], kneeB: [x - .3, 18.7], footB: [x - .4, 22], hand: [x + .9, 15 + bob] };
  }
  function walking(x, phase, dir) {
    const s = Math.sin(phase), p = standing(x, Math.abs(Math.cos(phase)) * -.25);
    p.kneeA = [x + s * .9 * dir, 18.7]; p.footA = [x + s * 1.8 * dir, 22];
    p.kneeB = [x - s * .9 * dir, 18.7]; p.footB = [x - s * 1.8 * dir, 22];
    p.hand = [x - s * 1.3 * dir, 14.8];
    return p;
  }
  function sitting(x, breath = 0) {
    return { head: [x - .7, 11.7 + breath], neck: [x - .6, 13.2 + breath], hip: [x - .2, 17.4], kneeA: [x + 2.5, 17.6], footA: [x + 2.7, 22], kneeB: [x + 2.3, 17.8], footB: [x + 2.4, 22], hand: [x + 1.6, 16.6] };
  }
  function lying(x) {                         // feet at x, head to the right
    return { head: [x + 12.8, 20.7], neck: [x + 11.3, 20.8], hip: [x + 6.4, 21], kneeA: [x + 3.2, 21.2], footA: [x, 21.5], kneeB: [x + 3.2, 21.4], footB: [x + .2, 21.6], hand: [x + 8.5, 20.2] };
  }
  function mix(a, b, t) {
    const o = {};
    for (const k in a) o[k] = [a[k][0] + (b[k][0] - a[k][0]) * t, a[k][1] + (b[k][1] - a[k][1]) * t];
    return o;
  }
  function falling(x, t) {                    // tips over around the feet, faster and faster, then settles
    const a = standing(x), ang = (Math.PI / 2) * Math.min(1, t * t * 1.15), o = {};
    const c = Math.cos(ang), s = Math.sin(ang);
    for (const k in a) { const dx = a[k][0] - x, dy = a[k][1] - 22; o[k] = [x - dy * s + dx * c, 22 + dy * c + dx * s]; }
    return mix(o, lying(x), clamp01((t - .8) / .2));
  }
  const PARTS = [["head", "head", 1.1, 34.8], ["neck", "hip", 1.4, 30.8], ["hip", "kneeA", .72, 29.4], ["kneeA", "footA", .6, 28.6],
                 ["hip", "kneeB", .72, 29.4], ["kneeB", "footB", .6, 28.6], ["neck", "hand", .45, 31.6]];
  function segDist(px, py, a, b) {
    const vx = b[0] - a[0], vy = b[1] - a[1], l = vx * vx + vy * vy;
    const t = l ? clamp01(((px - a[0]) * vx + (py - a[1]) * vy) / l) : 0;
    return Math.hypot(px - a[0] - vx * t, py - a[1] - vy * t);
  }
  function bodyHeat(p, x, y) {                // a sensor pixel averages a small patch: sample it 3 x 3
    let sum = 0;
    for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
      const px = x + (sx + .5) / 3, py = y + (sy + .5) / 3;
      let best = 0;
      for (const [a, b, rad, temp] of PARTS) {
        const d = segDist(px, py, p[a], p[b]);
        if (d < rad + 1.2) best = Math.max(best, temp * (d < rad ? 1 : Math.exp(-(((d - rad) / .55) ** 2))));
      }
      sum += best;
    }
    return sum / 9;
  }
  function bbox(p) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const k in p) { x0 = Math.min(x0, p[k][0]); x1 = Math.max(x1, p[k][0]); y0 = Math.min(y0, p[k][1]); y1 = Math.max(y1, p[k][1]); }
    return [Math.floor(x0 - 3), Math.floor(y0 - 3), Math.ceil(x1 + 3), Math.ceil(y1 + 3)];
  }

  const STORY_LEN = 22;
  function story(t) {
    if (t < 3.2) { const x = 31 - 14 * (t / 3.2); return { pose: walking(x, t * 7, -1), cap: ["Walking", "Moving around the room", "calm"] }; }
    if (t < 4.6) return { pose: standing(17), cap: ["Standing", "Upright, in view", "calm"] };
    if (t < 6.6) { const x = 17 + (CHAIR - 17) * ((t - 4.6) / 2); return { pose: walking(x, t * 7, 1), cap: ["Walking", "Moving around the room", "calm"] }; }
    if (t < 7.4) return { pose: mix(standing(CHAIR), sitting(CHAIR), ease((t - 6.6) / .8)), cap: ["Sitting down", "Lower, and slowly. That's normal.", "calm"], seat: (t - 6.6) / .8 };
    if (t < 10) return { pose: sitting(CHAIR, Math.sin(t * 2.2) * .08), cap: ["Sitting", "Resting in the chair", "calm"], seat: 1 };
    if (t < 10.8) return { pose: mix(sitting(CHAIR), standing(CHAIR), ease((t - 10) / .8)), cap: ["Standing up", "Back on their feet", "calm"], seat: 1 };
    if (t < 12.4) { const x = CHAIR - (CHAIR - 15) * ((t - 10.8) / 1.6); return { pose: walking(x, t * 6, -1), cap: ["Walking", "Moving around the room", "calm"] }; }
    if (t < 13.1) return { pose: falling(15, (t - 12.4) / .7), cap: ["Possible fall", "A fast drop to the floor", "watch"] };
    if (t < 15.7) { const left = Math.max(1, Math.ceil(3 * (1 - (t - 13.1) / 2.6))); return { pose: lying(15), cap: ["Checking", `Did they get up? Alarm in ${left} s`, "watch"] }; }
    if (t < 18.6) return { pose: lying(15), cap: ["Fall detected", "Aina, the caregiver on duty, is alerted", "crit"], alert: 1 };
    return { pose: lying(15), cap: ["Aina is on her way", "She responded 38 seconds after the alert", "ok"], alert: .4 };
  }
  const AMBIENT_LEN = 26;
  function ambient(t) {
    const W1 = ["Walking", "Moving around the room", "calm"], ST = ["Standing", "Upright, in view", "calm"], SI = ["Sitting", "Resting in the chair", "calm"];
    if (t < 6) { const x = 8 + 12 * (t / 6); return { pose: walking(x, t * 4.5, 1), cap: W1 }; }
    if (t < 7.5) return { pose: standing(20), cap: ST };
    if (t < 10) { const x = 20 + (CHAIR - 20) * ((t - 7.5) / 2.5); return { pose: walking(x, t * 4.5, 1), cap: W1 }; }
    if (t < 11.2) return { pose: mix(standing(CHAIR), sitting(CHAIR), ease((t - 10) / 1.2)), seat: (t - 10) / 1.2, cap: ["Sitting down", "Lower, and slowly. That's normal.", "calm"] };
    if (t < 21) return { pose: sitting(CHAIR, Math.sin(t * 1.6) * .1), seat: 1, cap: SI };
    if (t < 22.2) return { pose: mix(sitting(CHAIR), standing(CHAIR), ease((t - 21) / 1.2)), seat: 1, cap: ["Standing up", "Back on their feet", "calm"] };
    const x = CHAIR - 16 * ((t - 22.2) / 3.8); return { pose: walking(x, t * 4.5, -1), cap: W1 };
  }

  function motionAt(t) {
    const n = Math.sin(t * 91.7) * .12 + Math.sin(t * 53.3) * .1;
    const walk = (a, b) => t >= a && t < b;
    if (walk(0, 3.2) || walk(4.6, 6.6) || walk(10.8, 12.4)) return 9.8 + 2.3 * Math.abs(Math.sin(t * 7)) - 1 + n;
    if (t >= 6.6 && t < 7.4) return 9.8 - 2.6 * Math.sin((t - 6.6) / .8 * Math.PI) + n;
    if (t >= 10 && t < 10.8) return 9.8 + 2.4 * Math.sin((t - 10) / .8 * Math.PI) + n;
    if (t >= 12.4 && t < 12.95) return 9.8 - 7 * Math.sin((t - 12.4) / .55 * Math.PI / 2) + n;
    if (t >= 12.95 && t < 13.3) return 2.8 + 25 * Math.exp(-(((t - 13.02) / .06) ** 2)) + 7 * clamp01((t - 12.95) / .2) + n;
    return 9.8 + n * .6;
  }
  function fallAt(t) {
    if (t < 12.6) return .03 + (t > 6.6 && t < 7.6 ? .1 * Math.sin((t - 6.6) * Math.PI) : 0) + Math.abs(Math.sin(t * 3.1)) * .02;
    if (t < 13.2) return .03 + .87 * clamp01((t - 12.6) / .6);
    return .88 + Math.sin(t * 2.3) * .03;
  }

  function place(cw, ch, layout, top = 0) {
    const r = cw / ch;
    if (typeof layout === "function") layout = layout();
    if (!layout) layout = Math.abs(r - 4 / 3) < .12 ? "fit" : r < 1.05 ? "panel" : "hero";
    let cell, wx, wy;
    if (layout === "fit") { cell = Math.min(cw / (W + .6), ch / (H + .6)); wx = (cw - cell * W) / 2; wy = (ch - cell * H) / 2; }
    else if (layout === "panel") {
      cell = Math.min(cw / (W + 2), ch / (H + 6));
      wx = (cw - cell * W) / 2; wy = Math.min(ch - cell * (H + 1.5), Math.max(cell, ch * .56 - cell * H / 2));
    } else {
      cell = Math.min((ch - top) / (H + 1.2), cw * .6 / W);
      wx = cw - cell * (W + Math.max(1, Math.min(2.5, (cw - cell * W) / cell * .08)));
      wy = ch - cell * (H + .75);
    }
    const gx = wx - Math.ceil(wx / cell) * cell, gy = wy - Math.ceil(wy / cell) * cell;
    return { layout, cell, wx, wy, gx, gy, cols: Math.ceil((cw - gx) / cell), rows: Math.ceil((ch - gy) / cell), i0: Math.round((wx - gx) / cell), j0: Math.round((wy - gy) / cell) };
  }

  function brackets(ctx, L, dpr, alert) {
    const { cell, gx, gy, i0, j0 } = L;
    const gap = Math.max(1, Math.round(cell * .07));
    const x0 = gx + i0 * cell, y0 = gy + j0 * cell, x1 = x0 + W * cell, y1 = y0 + H * cell;
    const len = Math.min(cell * 1.4, 40 * dpr), lw = Math.max(1.5 * dpr, cell * .05), o = gap;
    ctx.strokeStyle = alert ? "#FF5B4F" : "rgba(242, 240, 235, .5)"; ctx.lineWidth = lw; ctx.lineCap = "square";
    for (const [cx, cy, dx, dy] of [[x0 - o, y0 - o, 1, 1], [x1 + o, y0 - o, -1, 1], [x0 - o, y1 + o, 1, -1], [x1 + o, y1 + o, -1, -1]]) {
      ctx.beginPath(); ctx.moveTo(cx + dx * len, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + dy * len); ctx.stroke();
    }
    if (alert) { ctx.lineWidth = lw * .6; ctx.strokeRect(x0 - o, y0 - o, x1 - x0 + 2 * o, y1 - y0 + 2 * o); }
  }

  function drawPixels(ctx, cw, ch, L, temps, dpr, alert) {
    const { cell, gx, gy, cols, rows, i0, j0 } = L;
    const gap = Math.max(1, Math.round(cell * .07)), rad = Math.min(cell * .14, 3 * dpr), s = cell - gap;
    ctx.fillStyle = "#0B0B0A"; ctx.fillRect(0, 0, cw, ch);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const v = temps[j * cols + i], inside = i >= i0 && i < i0 + W && j >= j0 && j < j0 + H;
      ctx.globalAlpha = inside ? 1 : OUTSIDE;
      ctx.fillStyle = LUT[Math.round(clamp01((v - T_MIN) / (T_MAX - T_MIN)) * 255)];
      const px = gx + i * cell + gap / 2, py = gy + j * cell + gap / 2;
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(px, py, s, s, rad); ctx.fill(); } else ctx.fillRect(px, py, s, s);
    }
    ctx.globalAlpha = 1;
    brackets(ctx, L, dpr, alert);
  }

  function windowFrame(L, temps) {
    const f = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) f[y * W + x] = temps[(y + L.j0) * L.cols + x + L.i0];
    return f;
  }
  function upsample(frame) {
    const UW = W * 2 - 1, UH = H * 2 - 1, out = new Float32Array(UW * UH);
    for (let y = 0; y < UH; y++) for (let x = 0; x < UW; x++) {
      const fx = x / 2, fy = y / 2, x0 = Math.floor(fx), y0 = Math.floor(fy);
      const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
      const a = frame[y0 * W + x0], b = frame[y0 * W + x1], c = frame[y1 * W + x0], d = frame[y1 * W + x1];
      out[y * UW + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
    return { g: out, UW, UH };
  }
  function contour(ctx, g, UW, UH, level, sx, sy) {
    ctx.beginPath();
    const lerp = (a, b) => (level - a) / (b - a);
    for (let y = 0; y < UH - 1; y++) for (let x = 0; x < UW - 1; x++) {
      const a = g[y * UW + x], b = g[y * UW + x + 1], c = g[(y + 1) * UW + x + 1], d = g[(y + 1) * UW + x];
      const idx = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0);
      if (idx === 0 || idx === 15) continue;
      const T = [x + lerp(a, b), y], R = [x + 1, y + lerp(b, c)], B = [x + lerp(d, c), y + 1], Lf = [x, y + lerp(a, d)];
      const segs = { 1: [Lf, B], 2: [B, R], 3: [Lf, R], 4: [T, R], 5: [Lf, T, B, R], 6: [T, B], 7: [Lf, T], 8: [Lf, T], 9: [T, B], 10: [Lf, B, T, R], 11: [T, R], 12: [Lf, R], 13: [B, R], 14: [Lf, B] }[idx];
      for (let i = 0; i < segs.length; i += 2) { ctx.moveTo((segs[i][0] + 1) * sx, (segs[i][1] + 1) * sy); ctx.lineTo((segs[i + 1][0] + 1) * sx, (segs[i + 1][1] + 1) * sy); }
    }
    ctx.stroke();
  }
  const raw = document.createElement("canvas"); raw.width = W; raw.height = H;
  const rawCtx = raw.getContext("2d"), img = rawCtx.createImageData(W, H);

  function drawSmooth(ctx, cw, ch, L, temps, dpr, alert, label, zone) {
    const f = windowFrame(L, temps);
    for (let i = 0; i < W * H; i++) {
      const v = Math.round(clamp01((f[i] - LO) / (HI - LO)) * 255) * 3;
      img.data[i * 4] = RGB[v]; img.data[i * 4 + 1] = RGB[v + 1]; img.data[i * 4 + 2] = RGB[v + 2]; img.data[i * 4 + 3] = 255;
    }
    rawCtx.putImageData(img, 0, 0);
    const x0 = L.gx + L.i0 * L.cell, y0 = L.gy + L.j0 * L.cell, fw = W * L.cell, fh = H * L.cell, sx = fw / W, sy = fh / H;
    ctx.fillStyle = "#0B0B0A"; ctx.fillRect(0, 0, cw, ch);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    ctx.save(); ctx.globalAlpha = .55; ctx.filter = `blur(${Math.round(18 * dpr)}px)`;
    ctx.drawImage(raw, x0 - 30 * dpr, y0 - 30 * dpr, fw + 60 * dpr, fh + 60 * dpr); ctx.restore();
    ctx.drawImage(raw, x0, y0, fw, fh);
    const { g, UW, UH } = upsample(f);
    ctx.save(); ctx.translate(x0, y0); ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.strokeStyle = "rgba(255,255,255,.5)"; ctx.lineWidth = 1.1 * dpr; contour(ctx, g, UW, UH, ROOM + 2.6, sx / 2, sy / 2);
    ctx.strokeStyle = "rgba(255,255,255,.26)"; ctx.setLineDash([3 * dpr, 4 * dpr]); contour(ctx, g, UW, UH, ROOM + 6, sx / 2, sy / 2);
    ctx.setLineDash([]); ctx.restore();
    if (zone) {                                          // a bed or sofa, marked the way the Devices page does
      const zx = x0 + zone.c0 * sx, zy = y0 + zone.r0 * sy, zw = (zone.c1 - zone.c0 + 1) * sx, zh = (zone.r1 - zone.r0 + 1) * sy;
      ctx.fillStyle = "rgba(143,176,255,.1)"; ctx.fillRect(zx, zy, zw, zh);
      ctx.setLineDash([5 * dpr, 4 * dpr]); ctx.lineWidth = 1.5 * dpr; ctx.strokeStyle = "rgba(200,215,255,.7)"; ctx.strokeRect(zx, zy, zw, zh); ctx.setLineDash([]);
      tag(ctx, zone.name, null, zx + 6 * dpr, zy + 6 * dpr, dpr, "rgba(143,176,255,.9)");
    }
    if (label) {
      let bx0 = W, by0 = H, bx1 = -1, by1 = -1;
      for (let i = 0; i < W * H; i++) if (f[i] > ROOM + 3.4) { const x = i % W, y = (i / W) | 0; bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); by1 = Math.max(by1, y); }
      if (bx1 >= 0) {
        const cx = x0 + ((bx0 + bx1 + 1) / 2) * sx, top = y0 + by0 * sy, bottom = y0 + (by1 + 1) * sy;
        tag(ctx, label.word, TONE[label.tone] || TONE.calm, cx, top - 10 * dpr, dpr, null, true, bottom + 10 * dpr, y0, y0 + fh);
      }
    }
    brackets(ctx, L, dpr, alert);
  }
  function tag(ctx, text, dot, x, y, dpr, textColor, centre, below, minY, maxY) {
    const fs = 12.5 * dpr;
    ctx.font = `600 ${fs}px Geist, system-ui, sans-serif`;
    const pad = 9 * dpr, dotW = dot ? 12 * dpr : 0, tw = ctx.measureText(text).width + pad * 2 + dotW, th = fs + 12 * dpr;
    let tx = centre ? x - tw / 2 : x, ty = centre ? y - th : y;
    if (centre && ty < (minY ?? 0) + 8 * dpr) ty = below;
    if (maxY !== undefined) ty = Math.min(ty, maxY - th - 8 * dpr);
    ctx.fillStyle = "rgba(11,11,10,.74)"; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(tx, ty, tw, th, 7 * dpr) : ctx.rect(tx, ty, tw, th); ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.14)"; ctx.lineWidth = dpr; ctx.stroke();
    if (dot) { ctx.fillStyle = dot; ctx.beginPath(); ctx.arc(tx + pad + 3 * dpr, ty + th / 2, 3.2 * dpr, 0, 7); ctx.fill(); }
    ctx.fillStyle = textColor || "#fff"; ctx.textBaseline = "middle"; ctx.fillText(text, tx + pad + dotW, ty + th / 2 + .5 * dpr); ctx.textBaseline = "alphabetic";
  }

  function compute(script, t, L, temps, seatHeat, noise) {
    const s = script(t), p = s.pose, { cols, rows, i0, j0 } = L;
    const [bx0, by0, bx1, by1] = bbox(p);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const x = i - i0, y = j - j0;
      let v = room(x, y) + (noise ? (Math.random() - .5) * .22 : 0);
      v += 4.2 * seatHeat * Math.exp(-(((x - CHAIR - .4) / 1.6) ** 2 + ((y - 17.6) / .7) ** 2));
      if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) { const b = bodyHeat(p, x, y); if (b > v) v += (b - v) * .92; }
      temps[j * cols + i] = v;
    }
    return s;
  }

  function mount(canvas, opts = {}) {
    const ctx = canvas.getContext("2d"), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const script = opts.story ? story : ambient, len = opts.story ? STORY_LEN : AMBIENT_LEN;
    let L = null, temps = null, seat = 0, lastCap = "", start = performance.now(), lastFrame = -1, visible = true, dpr = 1, alert = false;
    let render = opts.render || "smooth", lastT = 0;

    function resize() {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      dpr = Math.min(2, devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr));
      L = place(canvas.width, canvas.height, opts.layout, (opts.top || 0) * dpr);
      temps = new Float32Array(L.cols * L.rows);
      step(still ? (opts.story ? 4 : 15) : ((performance.now() - start) / 1000) % len, false);
      opts.onLayout && opts.onLayout({ x: L.wx / dpr, y: L.wy / dpr, w: L.cell * W / dpr, h: L.cell * H / dpr, cell: L.cell / dpr });
    }
    function step(t, noise = true) {
      if (!L) return;                                      // not laid out yet (hidden, e.g. on a phone)
      lastT = t;
      const target = script(t).seat ? 1 : 0;
      seat += (target - seat) * (target ? .08 : .012);     // a warm seat cools slowly after they stand up
      const s = compute(script, t, L, temps, seat, noise);
      alert = (s.alert || 0) > .5;
      if (s.cap && opts.onCaption) {
        const key = s.cap.join("|");
        if (key !== lastCap) { lastCap = key; opts.onCaption({ word: s.cap[0], detail: s.cap[1], tone: s.cap[2], t }); }
      }
      if (opts.story && opts.onFrame) opts.onFrame({ t, motion: motionAt(t), fall: fallAt(t) });
      if (render === "pixels") drawPixels(ctx, canvas.width, canvas.height, L, temps, dpr, alert);
      else drawSmooth(ctx, canvas.width, canvas.height, L, temps, dpr, alert, opts.labels === false ? null : { word: s.cap[0], tone: s.cap[2] });
    }
    function tick(now) {
      if (visible) {
        const f = Math.floor((now - start) / (1000 / FPS));
        if (f !== lastFrame) { lastFrame = f; step(((now - start) / 1000) % len); }
      }
      requestAnimationFrame(tick);
    }
    new ResizeObserver(resize).observe(canvas);
    new IntersectionObserver((e) => { visible = e[0].isIntersecting; }).observe(canvas);
    resize();
    const view = { setRender(mode) { render = mode; step(lastT, false); } };
    if (still) {
      if (opts.onCaption) opts.onCaption(opts.story ? { word: "Standing", detail: "Upright, in view", tone: "calm", t: 4 } : { word: "Sitting", detail: "Resting in the chair", tone: "calm", t: 15 });
      return view;
    }
    requestAnimationFrame(tick);
    return view;
  }

  function stillFrame(canvas, t, opts = {}) {
    const r = canvas.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (!r.width) return;
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    const L = place(canvas.width, canvas.height, "fit"), temps = new Float32Array(L.cols * L.rows);
    const s = compute(story, t, L, temps, opts.seat ?? seatAt(t), false);
    const ctx = canvas.getContext("2d"), alert = opts.alert ?? (s.alert || 0) > .5;
    if ((opts.render || "smooth") === "pixels") {
      drawPixels(ctx, canvas.width, canvas.height, L, temps, dpr, alert);
      if (opts.zone) {                                   // a marked bed or sofa: a dashed outline round its squares
        const z = opts.zone, x0 = L.gx + (L.i0 + z.c0) * L.cell, y0 = L.gy + (L.j0 + z.r0) * L.cell;
        ctx.setLineDash([5 * dpr, 4 * dpr]); ctx.lineWidth = 1.5 * dpr; ctx.strokeStyle = "rgba(200,215,255,.75)";
        ctx.strokeRect(x0, y0, (z.c1 - z.c0 + 1) * L.cell, (z.r1 - z.r0 + 1) * L.cell); ctx.setLineDash([]);
        if (z.name) tag(ctx, z.name, null, x0 + 6 * dpr, y0 - 24 * dpr, dpr, "rgba(200,215,255,.95)");
      }
    } else drawSmooth(ctx, canvas.width, canvas.height, L, temps, dpr, alert, opts.labels === false ? null : opts.label || { word: s.cap[0], tone: s.cap[2] }, opts.zone);
  }

  function seatAt(t) { return t < 6.6 ? 0 : t < 10.8 ? Math.min(1, (t - 6.6) / 1.5) : Math.exp(-.096 * (t - 10.8)); }
  function sensorFrame(t) {
    const temps = new Float32Array(W * H);
    compute(story, t, { cols: W, rows: H, i0: 0, j0: 0 }, temps, seatAt(t), false);
    return temps;
  }
  function storyAt(t) { const s = story(t); return { word: s.cap[0], detail: s.cap[1], tone: s.cap[2], alert: (s.alert || 0) > .5 }; }

  window.HeatField = { mount, still: stillFrame, frame: sensorFrame, storyAt, seatAt, motion: motionAt, fall: fallAt, STORY_LEN,
    color: (v) => LUT[Math.round(clamp01((v - T_MIN) / (T_MAX - T_MIN)) * 255)] };
})();
