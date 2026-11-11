"use strict";
(function () {
  const WW = 48, WH = 27;                          // the room, in heat sensor pixels
  const VIEW = { x: 8, y: 2, w: 32, h: 24 };       // what the sensor in the corner sees of it
  const SENSOR = [4.8, 2.7], FLOOR = 25.2;
  const BG = "#0B0A09", INK = "242, 240, 235";
  const INFERNO = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];
  const RGB = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const p = (i / 255) * (INFERNO.length - 1), k = Math.min(INFERNO.length - 2, Math.floor(p)), f = p - k;
    for (let c = 0; c < 3; c++) RGB[i * 3 + c] = INFERNO[k][c] + (INFERNO[k + 1][c] - INFERNO[k][c]) * f;
  }
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  const lerp = (a, b, t) => a + (b - a) * t;
  const hash = (i) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  const heatV = (t) => t < 26 ? .05 + .31 * clamp((t - 20.2) / 4.8) : .46 + .54 * clamp((t - 26) / 9);   // the room violet, people warm
  const color = (t) => { const v = Math.round(heatV(t) * 255) * 3; return `rgb(${RGB[v]}, ${RGB[v + 1]}, ${RGB[v + 2]})`; };

  function box(x, y, x0, y0, x1, y1, soft = .6) {
    return smooth(x0 - soft, x0 + soft, x) * (1 - smooth(x1 - soft, x1 + soft, x)) * smooth(y0 - soft, y0 + soft, y) * (1 - smooth(y1 - soft, y1 + soft, y));
  }
  const ROOM = new Float32Array(WW * WH), JIT = new Float32Array(WW * WH);
  for (let j = 0; j < WH; j++) for (let i = 0; i < WW; i++) {
    const x = i + .5, y = j + .5;
    let t = 22.3 + .5 * (1 - y / WH) + .1 * Math.sin(x * .7 + y * .4) * Math.cos(y * .9 - x * .2);
    t -= 2.3 * box(x, y, 8, 4, 15, 12.5);                                  // window glass
    t -= .8 * box(x, y, 6.6, 3.2, 8.4, 15.5, .4);                          // curtain
    t -= .6 * box(x, y, 7.5, 15, 15.5, 18.5);                              // cabinet
    t += .75 * box(x, y, 16.6, 12.2, 22.9, 18.5);                          // armchair
    t += 2.4 * box(x, y, 23, 7.2, 25.6, 9.2, .5) + .9 * Math.exp(-(((x - 24.3) / 2.4) ** 2 + ((y - 8.4) / 2) ** 2));   // lamp
    t += 1.05 * box(x, y, 27, 14.8, 40.5, 17.8) + .6 * box(x, y, 37.2, 13.6, 40.2, 14.9, .4) - .35 * box(x, y, 40.4, 11.5, 42, 18.5, .4);   // bed, pillow
    t -= .45 * box(x, y, 31, 4.5, 36.5, 8.5, .4);                          // picture glass
    t += 1.2 * box(x, y, 4, 2.2, 5.6, 3.2, .4);                            // the sensor itself
    if (y > 18.5) t -= 1.2 + .04 * (y - 18.5);                             // floor
    t -= .7 * box(x, y, -1, 21, 4.5, 28, 1);                               // plant leaves
    ROOM[j * WW + i] = t; JIT[j * WW + i] = hash(j * WW + i);
  }

  function pose(x, phase = 0, walk = 0, breath = 0) {           // feet at y 0; walk 0..1 blends in the stride
    const s = Math.sin(phase) * walk, b = breath * .05, bob = -Math.abs(Math.cos(phase)) * .18 * walk;
    return {
      head: [x, -10.3 + b + bob], neck: [x, -8.7 + b + bob], hip: [x, -4.7 + bob],
      kneeA: [x + s * .8, -2.3], footA: [x + s * 1.5 + .45, -.2], kneeB: [x - s * .8, -2.3], footB: [x - s * 1.5 - .45, -.2],
      handA: [x + 1.55 - s * .9, -4.7 + b], handB: [x - 1.55 + s * .9, -4.7 + b], shA: [x + 1.15, -8.4 + b + bob], shB: [x - 1.15, -8.4 + b + bob],
    };
  }
  function lying(x) {                                           // on the floor, feet at x, head to the right
    return { head: [x + 10.3, -1.1], neck: [x + 9, -1], hip: [x + 5.2, -.85], kneeA: [x + 2.6, -.7], footA: [x + .2, -.45], kneeB: [x + 2.7, -1], footB: [x + .3, -.85],
             handA: [x + 6.6, -1.8], handB: [x + 7.3, -.25], shA: [x + 8.7, -1.6], shB: [x + 8.7, -.4] };
  }
  function mix(a, b, t) { const o = {}; for (const k in a) o[k] = [lerp(a[k][0], b[k][0], t), lerp(a[k][1], b[k][1], t)]; return o; }
  function falling(x, t) {                                      // tips over around the feet, faster and faster, then settles
    const a = pose(x), ang = Math.PI / 2 * Math.min(1, t * t * 1.15), c = Math.cos(ang), s = Math.sin(ang), o = {};
    for (const k in a) { const dx = a[k][0] - x, dy = a[k][1]; o[k] = [x + dx * c - dy * s, dx * s + dy * c]; }
    return mix(o, lying(x), clamp((t - .8) / .2));
  }
  const AMBIENT = [[0, 5.5, 14, 32], [5.5, 8, 32, 32], [8, 12, 32, 20], [12, 14.5, 20, 20], [14.5, 17, 20, 28], [17, 19, 28, 28], [19, 24, 28, 14]];
  function ambient(t, lo = 14, hi = 32) {                       // she walks about the room, stops, looks around, walks on; lo..hi keeps her in one part of it
    t = ((t % 24) + 24) % 24;
    const [t0, t1, x0, x1] = AMBIENT.find((a) => t < a[1]) || AMBIENT[AMBIENT.length - 1];
    const f = (t - t0) / (t1 - t0), x = lo + (lerp(x0, x1, f) - 14) * (hi - lo) / 18, moving = x0 !== x1;
    const walk = moving ? clamp(Math.min(t - t0, t1 - t) / .35) : 0;
    return { pose: pose(x, Math.abs(x - lo) * 1.9, walk, Math.sin(t * 1.9)), word: moving ? "Walking" : "Standing", x };
  }

  const PARTS = [["head", "head", .95, 34.6], ["neck", "hip", 1.15, 31.4], ["shA", "shB", .6, 31], ["hip", "kneeA", .55, 29.8], ["kneeA", "footA", .45, 29],
                 ["hip", "kneeB", .55, 29.8], ["kneeB", "footB", .45, 29], ["shA", "handA", .38, 31.2], ["shB", "handB", .38, 31.2]];
  function seg(px, py, a, b) {
    const vx = b[0] - a[0], vy = b[1] - a[1], l = vx * vx + vy * vy, t = l ? clamp(((px - a[0]) * vx + (py - a[1]) * vy) / l) : 0;
    return Math.hypot(px - a[0] - vx * t, py - a[1] - vy * t);
  }
  function addPerson(temps, p) {
    let i0 = WW, i1 = 0, j0 = WH, j1 = 0;
    for (const k in p) { i0 = Math.min(i0, p[k][0]); i1 = Math.max(i1, p[k][0]); j0 = Math.min(j0, p[k][1] + FLOOR); j1 = Math.max(j1, p[k][1] + FLOOR); }
    i0 = Math.max(0, Math.floor(i0 - 2)); i1 = Math.min(WW - 1, Math.ceil(i1 + 2)); j0 = Math.max(0, Math.floor(j0 - 2)); j1 = Math.min(WH - 1, Math.ceil(j1 + 2));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      let sum = 0;
      for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
        const px = i + (sx + .5) / 3, py = j + (sy + .5) / 3 - FLOOR;
        let best = 0;
        for (const [a, b, r, t] of PARTS) { const d = seg(px, py, p[a], p[b]); if (d < r + 1) best = Math.max(best, t * (d < r ? 1 : Math.exp(-(((d - r) / .45) ** 2)))); }
        sum += best;
      }
      const k = j * WW + i, v = sum / 9;
      if (v > temps[k]) temps[k] += (v - temps[k]) * .92;
    }
  }

  function lines(ctx, s, dpr, alpha, clock, person) {          // the room as a camera would see it, in thin lines
    if (alpha <= .01) return;
    const lw = 1.15 * dpr / s, st = (a) => { ctx.strokeStyle = `rgba(${INK}, ${a * alpha})`; };
    ctx.lineWidth = lw; ctx.lineCap = "round"; ctx.lineJoin = "round";
    const P = (pts, close) => { ctx.beginPath(); pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); if (close) ctx.closePath(); ctx.stroke(); };
    const R = (x, y, w, h, r = .25) => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h); ctx.stroke(); };
    st(.34);
    P([[3, 1.5], [45, 1.5], [45, 18.5], [3, 18.5]], true);
    P([[3, 1.5], [-8, -8]]); P([[45, 1.5], [56, -8]]); P([[3, 18.5], [-8, 32]]); P([[45, 18.5], [56, 32]]);
    st(.12);
    for (const fx of [9, 15, 21, 27, 33, 39]) P([[fx, 18.5], [24 + (fx - 24) * 2.6, 34]]);
    st(.5);
    R(4, 2.2, 1.6, 1, .2); ctx.beginPath(); ctx.arc(4.8, 2.7, .22, 0, 7); ctx.stroke();
    R(8, 4, 7, 8.5, .15); R(8.45, 4.45, 6.1, 7.6, .1); P([[11.5, 4.45], [11.5, 12.05]]); P([[8.45, 8.25], [14.55, 8.25]]);
    P([[7.5, 12.5], [15.5, 12.5], [15.5, 13], [7.5, 13]], true);
    st(.36); P([[6, 3.2], [16.2, 3.2]]);
    st(.44);
    for (const cx of [6.9, 7.6, 8.3]) { ctx.beginPath(); ctx.moveTo(cx, 3.3); for (let y = 3.3; y <= 15.5; y += .5) ctx.lineTo(cx + .12 * Math.sin(y * 1.3 + cx * 3), y); ctx.stroke(); }
    st(.4); R(7.5, 15, 8, 3.5, .2); P([[11.5, 15], [11.5, 18.5]]); P([[10.6, 16.6], [10.9, 16.6]]); P([[12.1, 16.6], [12.4, 16.6]]);
    st(.48);
    ctx.beginPath(); ctx.moveTo(17.6, 15.4); ctx.lineTo(17.6, 13); ctx.quadraticCurveTo(17.6, 12.2, 18.5, 12.2); ctx.lineTo(21, 12.2); ctx.quadraticCurveTo(21.9, 12.2, 21.9, 13); ctx.lineTo(21.9, 15.4); ctx.stroke();
    R(16.6, 14.6, 1.2, 3.5, .5); R(21.7, 14.6, 1.2, 3.5, .5); R(17.8, 15.3, 3.9, 1.3, .4); P([[17.2, 18.1], [17.2, 18.5]]); P([[22.3, 18.1], [22.3, 18.5]]);
    P([[24.3, 9.2], [24.3, 18.3]]); ctx.beginPath(); ctx.ellipse(24.3, 18.4, .8, .14, 0, 0, 7); ctx.stroke();
    P([[23.5, 7.2], [25.1, 7.2], [25.7, 9.2], [22.9, 9.2]], true);
    R(40.4, 11.5, 1.6, 7, .7); R(27, 14.8, 13.4, 2, .3); P([[27.2, 16.8], [27.2, 18.5]]); P([[40.2, 16.8], [40.2, 18.5]]);
    R(37.2, 13.6, 3, 1.3, .6);
    ctx.beginPath(); ctx.moveTo(27, 15); ctx.bezierCurveTo(30, 14.2, 33, 14.9, 36.6, 14.4); ctx.lineTo(36.9, 16.6); ctx.quadraticCurveTo(32, 17.6, 27.1, 17.4); ctx.stroke();
    st(.4); R(31, 4.5, 5.5, 4, .1); R(31.5, 5, 4.5, 3, .05);
    P([[31.6, 7.8], [33, 6.4], [34, 7.2], [34.8, 6.5], [35.9, 7.8]]); ctx.beginPath(); ctx.arc(34.9, 5.7, .32, 0, 7); ctx.stroke();
    R(42.4, 15.6, 2.2, 2.9, .2); P([[43.2, 15.6], [43.2, 15], [44, 15], [44, 15.6]]);
    st(.46); ctx.beginPath(); ctx.arc(19.8, 6.5, 1.3, 0, 7); ctx.stroke();
    const d = new Date(clock || Date.now()), hr = ((d.getHours() % 12) + d.getMinutes() / 60) / 12 * Math.PI * 2, mn = d.getMinutes() / 60 * Math.PI * 2;
    P([[19.8, 6.5], [19.8 + Math.sin(hr) * .65, 6.5 - Math.cos(hr) * .65]]); P([[19.8, 6.5], [19.8 + Math.sin(mn) * 1, 6.5 - Math.cos(mn) * 1]]);
    if (person) {                                             // a person, as a camera would see her
      const x = person.hip[0], fy = FLOOR;
      st(.72); ctx.beginPath(); ctx.arc(x, fy - 10.3, .95, 0, 7); ctx.stroke();
      const half = [[.38, -9.2], [1.35, -8.65], [1.7, -7.6], [1.8, -5.1], [1.7, -4.35], [1.38, -4.5], [1.32, -6.5], [1.08, -7.2], [1.02, -5.5], [1.18, -4.6], [1.02, -2.2], [.72, -.25], [.95, 0], [.2, 0], [.25, -2.6], [0, -4.1]];
      ctx.beginPath();
      half.forEach(([hx, hy], k) => (k ? ctx.lineTo(x + hx, fy + hy) : ctx.moveTo(x + hx, fy + hy)));
      [...half].reverse().forEach(([hx, hy]) => ctx.lineTo(x - hx, fy + hy));
      ctx.closePath(); ctx.stroke();
      st(.3); P([[x - .75, fy - 7.9], [x - .1, fy - 7.4], [x + .75, fy - 7.9]]);
    }
    ctx.save(); ctx.filter = `blur(${2.2 * dpr}px)`; st(.42); ctx.lineWidth = lw * 1.6;      // a plant in front, out of focus
    R(0, 24, 3.4, 4, .3);
    for (const [ang, len] of [[-2.2, 6], [-1.7, 7.4], [-1.25, 6.6], [-.85, 5.2], [-2.6, 4.6]]) {
      const ex = 1.7 + Math.cos(ang) * len, ey = 24 + Math.sin(ang) * len, mx = 1.7 + Math.cos(ang + .25) * len * .55, my = 24 + Math.sin(ang + .25) * len * .55;
      ctx.beginPath(); ctx.moveTo(1.7, 24); ctx.quadraticCurveTo(mx, my, ex, ey); ctx.quadraticCurveTo(1.7 + Math.cos(ang - .2) * len * .5, 24 + Math.sin(ang - .2) * len * .5, 1.7, 24); ctx.stroke();
    }
    ctx.restore();
  }

  const small = document.createElement("canvas"); small.width = WW; small.height = WH;
  const sctx = small.getContext("2d"), simg = sctx.createImageData(WW, WH);
  const glow = document.createElement("canvas"); glow.width = WW; glow.height = WH;
  const gctx = glow.getContext("2d"), gimg = gctx.createImageData(WW, WH);
  const soft = document.createElement("canvas"); soft.width = 16; soft.height = 9;
  const TILE = 64, tile = document.createElement("canvas"); tile.width = tile.height = TILE;   // one sensor pixel: a rounded square
  { const c = tile.getContext("2d"); c.fillStyle = "#000"; c.beginPath(); c.roundRect ? c.roundRect(3, 3, TILE - 6, TILE - 6, 12) : c.rect(3, 3, TILE - 6, TILE - 6); c.fill(); }
  const tiles = document.createElement("canvas"), tctx = tiles.getContext("2d"), mask = tctx.createPattern(tile, "repeat");
  const mem = new Float32Array(WW * WH); let memT = 0;           // what the cursor has read lately
  const last = { temps: new Float32Array(WW * WH), reveal: new Float32Array(WW * WH), body: new Float32Array(WW * WH), cam: null, clip: null };

  function render(ctx, W, H, o) {
    const { s, ox, oy } = o.cam, sy = o.cam.sy || s, dpr = o.dpr || 1, now = o.now || performance.now();
    const temps = last.temps, reveal = last.reveal, body = last.body, p = o.pose || pose(26);
    temps.set(ROOM); addPerson(temps, p);
    const tr = o.torch, wave = o.wave ?? 1e9, outside = o.outside ?? 1, show = o.show ?? 0, dim = o.dim || 0, sweep = o.sweep;
    for (let k = 0; k < WW * WH; k++) body[k] = clamp((temps[k] - ROOM[k] - .6) / 2.4);
    const decay = Math.exp(-clamp(now - memT, 0, 1000) / 380); memT = now;
    const pops = [];
    for (let j = 0; j < WH; j++) for (let i = 0; i < WW; i++) {
      const k = j * WW + i, jit = JIT[k], d = Math.hypot(i + .5 - SENSOR[0], j + .5 - SENSOR[1]);
      let r = clamp((wave - d - jit * 2.4) / 5);
      if (o.wipe != null) r = Math.max(r, clamp((o.wipe - i - .5 - jit * 1.6) / 2.2));                  // heat moving across, left to right
      if (sweep != null) r = Math.max(r, .9 * clamp(1 - Math.abs(d - sweep - jit * 1.6) / 2.6));      // the sensor's scan passing through
      if (o.trail) {                                             // the cursor reads a few pixels; they stay a moment, then cool back into the lines
        let tv = 0;
        if (tr) { const dd = Math.hypot(ox + (i + .5) * s - tr.x, oy + (j + .5) * sy - tr.y); tv = clamp((tr.r - dd - jit * s * .3) / (s * .6)); }
        mem[k] = Math.max(mem[k] * decay, tv); r = Math.max(r, mem[k]);
      } else if (tr) { const dd = Math.hypot(ox + (i + .5) * s - tr.x, oy + (j + .5) * sy - tr.y); r = Math.max(r, clamp((tr.r - dd - jit * s * .9) / (tr.r * .4))); }
      if (show) {                                                // she is always seen as warmth
        let b = body[k];
        if (i > 0) b = Math.max(b, body[k - 1] * .55); if (i < WW - 1) b = Math.max(b, body[k + 1] * .55);
        if (j > 0) b = Math.max(b, body[k - WW] * .55); if (j < WH - 1) b = Math.max(b, body[k + WW] * .55);
        r = Math.max(r, show * clamp(b * 1.6));
      }
      if (outside < 1 && (i < VIEW.x || i >= VIEW.x + VIEW.w || j < VIEW.y || j >= VIEW.y + VIEW.h)) r *= outside;
      reveal[k] = r;
      const t = temps[k] + (o.shimmer ? (hash(k + Math.floor(now / 125)) - .5) * .08 : 0), hv = heatV(t), v = Math.round(hv * 255) * 3;
      const fade = 1 - dim * .72 * (1 - body[k]);
      const R = RGB[v] * fade, G = RGB[v + 1] * fade, B = RGB[v + 2] * fade;
      simg.data[k * 4] = R; simg.data[k * 4 + 1] = G; simg.data[k * 4 + 2] = B;
      if (r >= .985) simg.data[k * 4 + 3] = 255;
      else { simg.data[k * 4 + 3] = 0; if (r > .03) pops.push(i, j, r, R, G, B); }
      const g = clamp((hv - .5) / .5) * r;
      gimg.data[k * 4] = RGB[v]; gimg.data[k * 4 + 1] = RGB[v + 1]; gimg.data[k * 4 + 2] = RGB[v + 2]; gimg.data[k * 4 + 3] = g * 255;
    }
    sctx.putImageData(simg, 0, 0); gctx.putImageData(gimg, 0, 0);
    last.cam = { s, sy, ox, oy }; last.clip = o.clip || null;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    ctx.save();
    if (o.clip) {
      const c = o.clip, path = () => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(c.x, c.y, c.w, c.h, c.r) : ctx.rect(c.x, c.y, c.w, c.h); };
      if (o.lift > 0) { ctx.save(); ctx.shadowColor = "rgba(0, 0, 0, .75)"; ctx.shadowBlur = 70 * dpr * o.lift; ctx.shadowOffsetY = 30 * dpr * o.lift; ctx.fillStyle = BG; path(); ctx.fill(); ctx.restore(); }
      path(); ctx.clip();
    }
    ctx.setTransform(s, 0, 0, sy, ox, oy);
    lines(ctx, s, dpr, o.lines ?? 0, o.clock, o.linePerson ? p : null);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (tiles.width !== W || tiles.height !== H) { tiles.width = W; tiles.height = H; }
    tctx.globalCompositeOperation = "source-over"; tctx.clearRect(0, 0, W, H);
    tctx.imageSmoothingEnabled = false; tctx.drawImage(small, ox, oy, WW * s, WH * sy);
    mask.setTransform(new DOMMatrix([s / TILE, 0, 0, sy / TILE, ox, oy]));
    tctx.globalCompositeOperation = "destination-in"; tctx.fillStyle = mask; tctx.fillRect(0, 0, W, H);
    ctx.drawImage(tiles, 0, 0);
    for (let n = 0; n < pops.length; n += 6) {                  // pixels arriving: they grow into place
      const r = pops[n + 2], w = s * .9 * (.4 + .6 * r), h = sy * .9 * (.4 + .6 * r), x = ox + (pops[n] + .5) * s - w / 2, y = oy + (pops[n + 1] + .5) * sy - h / 2;
      ctx.globalAlpha = Math.min(1, r * 1.5); ctx.fillStyle = `rgb(${pops[n + 3] | 0}, ${pops[n + 4] | 0}, ${pops[n + 5] | 0})`;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, Math.min(w, h) * .19) : ctx.rect(x, y, w, h); ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (o.bloom > 0) {                                        // soft bloom on the warm parts
      const sc = soft.getContext("2d"); sc.clearRect(0, 0, 16, 9); sc.imageSmoothingEnabled = true; sc.drawImage(glow, 0, 0, 16, 9);
      ctx.imageSmoothingEnabled = true; ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = .45 * o.bloom; ctx.drawImage(soft, ox - s * 2, oy - sy * 2, (WW + 4) * s, (WH + 4) * sy);
      ctx.globalAlpha = .28 * o.bloom; ctx.drawImage(glow, ox, oy, WW * s, WH * sy);
      ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
    }
    const at = (x, y) => [ox + x * s, oy + y * sy];
    if (o.ring && o.ring.a > 0) {                             // the countdown, traced round her as the seconds pass
      const g = o.ring, [x0, y0] = at(g.x0, g.y0), [x1, y1] = at(g.x1, g.y1), w = x1 - x0, h = y1 - y0, rr = Math.min(h / 2, 14 * dpr);
      const len = 2 * (w + h) - (8 - 2 * Math.PI) * rr, path = () => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x0, y0, w, h, rr) : ctx.rect(x0, y0, w, h); };
      ctx.globalAlpha = g.a; ctx.lineCap = "round"; ctx.lineWidth = 2.5 * dpr;
      ctx.strokeStyle = "rgba(242, 240, 235, .2)"; ctx.setLineDash([3 * dpr, 5 * dpr]); path(); ctx.stroke();
      ctx.strokeStyle = g.color; ctx.setLineDash([len * clamp(g.p), len]); path(); ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    if (o.finder && o.finder.k > 0) {                         // the sensor's field of view, marked like a viewfinder
      const [x0, y0] = at(VIEW.x, VIEW.y), [x1, y1] = at(VIEW.x + VIEW.w, VIEW.y + VIEW.h), len = Math.min(s * 2.2, 46 * dpr) * o.finder.k, pad = 4 * dpr;
      ctx.strokeStyle = o.finder.color || "rgba(242, 240, 235, .85)"; ctx.lineWidth = 2 * dpr; ctx.lineCap = "square"; ctx.globalAlpha = Math.min(1, o.finder.k * 1.4);
      for (const [cx, cy, dx, dy] of [[x0 - pad, y0 - pad, 1, 1], [x1 + pad, y0 - pad, -1, 1], [x0 - pad, y1 + pad, 1, -1], [x1 + pad, y1 + pad, -1, -1]]) {
        ctx.beginPath(); ctx.moveTo(cx + dx * len, cy); ctx.lineTo(cx, cy); ctx.lineTo(cx, cy + dy * len); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    let hot = 0; for (let k = 0; k < WW * WH; k++) if (body[k] > .5) hot = Math.max(hot, temps[k]);
    return { head: at(p.head[0], p.head[1] + FLOOR), centre: at((p.neck[0] + p.hip[0]) / 2, (p.neck[1] + p.hip[1]) / 2 + FLOOR), temp: hot };
  }

  function cellAt(x, y) {                                     // canvas pixels -> the sensor pixel under them, from the last frame
    const c = last.cam; if (!c) return null;
    const i = Math.floor((x - c.ox) / c.s), j = Math.floor((y - c.oy) / c.sy);
    if (i < 0 || j < 0 || i >= WW || j >= WH) return null;
    const cl = last.clip;
    if (cl && (x < cl.x || y < cl.y || x > cl.x + cl.w || y > cl.y + cl.h)) return null;
    const k = j * WW + i;
    return { temp: last.temps[k], reveal: last.reveal[k], x: c.ox + i * c.s, y: c.oy + j * c.sy, size: c.s };
  }
  function frame(p) { const t = new Float32Array(WW * WH); t.set(ROOM); addPerson(t, p || pose(26)); return t; }

  window.HeatRoom = { WW, WH, VIEW, FLOOR, render, cellAt, frame, color, pose, lying, falling, mix, ambient };
})();
