"use strict";
(function () {
  const ok = matchMedia("(pointer: fine)").matches && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const readers = [];
  window.HeatCursor = { read: (fn) => readers.push(fn), refresh: () => {} };   // read: fn(clientX, clientY) -> { x, y, size, temp } in client pixels, or null
  if (!ok) return;
  HeatCursor.refresh = () => { if (seen) { reading = null; for (const fn of readers) { const r = fn(mx, my); if (r) { reading = r; break; } } wake(); } };

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const COLORS =[[252, 255, 164], [250, 193, 39], [245, 125, 21], [212, 72, 66], [159, 42, 99], [101, 21, 110]];
  const heat = (v) => {                                     // 1 = fresh warmth, 0 = cooled to the room
    const p = (1 - v) * (COLORS.length - 1), k = Math.min(COLORS.length - 2, Math.floor(p)), f = p - k;
    return COLORS[k].map((c, j) => Math.round(c + (COLORS[k + 1][j] - c) * f));
  };
  const el = (cls) => { const d = document.createElement("div"); d.className = cls; d.setAttribute("aria-hidden", "true"); document.body.append(d); return d; };
  const dot = el("hc-dot"), ring = el("hc-ring"), reticle = el("hc-reticle");
  reticle.innerHTML = "<i></i><b></b>";
  const label = reticle.querySelector("b");
  const trail = document.createElement("canvas"); trail.className = "hc-trail"; trail.setAttribute("aria-hidden", "true"); document.body.append(trail);
  const tctx = trail.getContext("2d");
  document.documentElement.classList.add("hc-on");

  let mx = -100, my = -100, rx = -100, ry = -100, seen = false, target = null, dark = false, reading = null, puffs = [], lastPuff = 0, raf = 0, dpr = 1;
  const size = () => { dpr = Math.min(2, devicePixelRatio || 1); trail.width = innerWidth * dpr; trail.height = innerHeight * dpr; };
  size(); addEventListener("resize", size);

  addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    mx = e.clientX; my = e.clientY;
    if (!seen) { rx = mx; ry = my; seen = true; document.documentElement.classList.add("hc-seen"); }
    const t = e.target instanceof Element ? e.target : null;
    target = t && t.closest("a, button, summary, label, select, [role=button], [role=tab], input[type=range]");
    const text = t && t.closest("input:not([type=range]), textarea, [contenteditable]");
    dark = !!(t && t.closest(".band-dark"));
    reading = null;
    for (const fn of readers) { const r = fn(mx, my); if (r) { reading = r; break; } }
    document.documentElement.classList.toggle("hc-text", !!text);
    dot.classList.toggle("light", !dark);
    if (dark && !reading && !target && performance.now() - lastPuff > 16) { puffs.push({ x: mx, y: my, born: performance.now() }); lastPuff = performance.now(); }
    wake();
  }, { passive: true });
  document.addEventListener("pointerleave", () => { seen = false; document.documentElement.classList.remove("hc-seen"); });
  addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse") return;
    dot.classList.add("down");
    const r = el("hc-ripple"); r.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`; r.classList.toggle("light", !dark);
    r.addEventListener("animationend", () => r.remove());
  }, { passive: true });
  addEventListener("pointerup", () => dot.classList.remove("down"), { passive: true });
  addEventListener("scroll", () => { if (seen) { reading = null; for (const fn of readers) { const r = fn(mx, my); if (r) { reading = r; break; } } wake(); } }, { passive: true });

  function wake() { if (!raf) raf = requestAnimationFrame(frame); }
  function frame(now) {
    raf = 0;
    dot.style.transform = `translate3d(${mx}px, ${my}px, 0)`;
    let tx = mx, ty = my, big = false;
    if (target && !reading) {                                // a soft ring, pulled a little towards the button
      const b = target.getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height / 2;
      tx = mx + (cx - mx) * .3; ty = my + (cy - my) * .3; big = true;
    }
    rx += (tx - rx) * .28; ry += (ty - ry) * .28;
    ring.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
    ring.classList.toggle("on", big); ring.classList.toggle("light", !dark);
    if (reading) {                                           // over a heat view: snap to the sensor pixel and read it
      reticle.style.transform = `translate3d(${reading.x}px, ${reading.y}px, 0)`;
      reticle.style.setProperty("--s", `${reading.size}px`);
      label.textContent = `${reading.temp.toFixed(1)} °C`;
      reticle.classList.add("on"); dot.classList.add("reading");
    } else { reticle.classList.remove("on"); dot.classList.remove("reading"); }
    tctx.setTransform(dpr, 0, 0, dpr, 0, 0); tctx.clearRect(0, 0, innerWidth, innerHeight);
    puffs = puffs.filter((p) => now - p.born < 900);
    tctx.globalCompositeOperation = "lighter";
    for (const p of puffs) {                                 // each spot of warmth spreads out and cools, like heat does
      const age = clamp01((now - p.born) / 900), v = 1 - age, r = 4 + Math.sqrt(age) * 26, [cr, cg, cb] = heat(v);
      const g = tctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, `rgba(${cr},${cg},${cb},${.1 * v * v})`); g.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      tctx.fillStyle = g; tctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
    }
    if (puffs.length || Math.abs(tx - rx) > .3 || Math.abs(ty - ry) > .3) wake();
  }
})();
