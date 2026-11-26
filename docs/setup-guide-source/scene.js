"use strict";
/* Kinemera home setup video. draw(name, t) paints one frame; every value is a function of t, so frames are exact. */
const cl = (x) => Math.max(0, Math.min(1, x));
const p = (t, a, b) => cl((t - a) / (b - a));
const eo = (x) => 1 - Math.pow(1 - x, 3);
const eio = (x) => x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
const back = (x) => { const c1 = 1.5, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const lerp = (a, b, k) => a + (b - a) * k;
const inn = (t, a, d = .6) => eo(p(t, a, a + d));
const pop = (t, a, d = .5) => back(p(t, a, a + d));
const rise = (k, dy = 26) => `opacity:${cl(k)};transform:translateY(${(1 - k) * dy}px)`;
const TICK = `<svg width="20" height="20" viewBox="0 0 20 20"><path d="M4.5 10.5l3.6 3.6L15.5 6.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const tick = (bg = "var(--ok)") => `<span class="tick" style="background:${bg}">${TICK}</span>`;
let POST = [];

/* ---------- heat ---------- */
const INFERNO = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];
const LUT = [];
for (let i = 0; i < 256; i++) {
  const q = (i / 255) * (INFERNO.length - 1), k = Math.min(INFERNO.length - 2, Math.floor(q)), f = q - k;
  LUT.push(INFERNO[k].map((v, j) => Math.round(v + (INFERNO[k + 1][j] - v) * f)));
}
const LO = 20.2, HI = 34.4;
function roomT(x, y, warm) {
  let t = 21.6 + 0.35 * Math.sin(x * 0.31 + 1.3) * Math.cos(y * 0.27 - 0.4) + 0.2 * Math.sin(x * 0.9 + y * 0.6);
  t -= 1.6 * Math.exp(-(((x - 5) / 3.2) ** 2 + ((y - 4) / 2.4) ** 2));
  t += 1.0 * Math.exp(-(((x - 30.5) / 1.4) ** 2 + ((y - 9) / 4) ** 2));
  if (y >= 22) t -= 0.7;
  for (const w of warm || []) if (x >= w[0] && x <= w[1] && y >= w[2] && y <= w[3]) t += w[4];
  return t;
}
function blob(x, y, cx, cy, rx, ry, amp) { return amp * Math.exp(-(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2)); }
function personT(x, y, pp) {
  const a = pp.a ?? 1, X = pp.x, Y = pp.y ?? 0, b = pp.bob || 0;
  let v = 0;
  if (pp.pose === "lie") {
    v = Math.max(blob(x, y, X - 4.6, Y - .2, 1.3, 1.2, 13), blob(x, y, X - 1, Y, 2.6, 1.35, 11.5), blob(x, y, X + 3.4, Y + .2, 2.4, .95, 9.5));
  } else {
    const sw = pp.swing || 0;
    v = Math.max(blob(x, y, X, 6.4 + b, 1.55, 1.6, 13.5), blob(x, y, X, 11.3 + b, 2.35, 3.2, 11.5),
      blob(x, y, X - .95 + sw, 17.7, 1.0, 3.5, 9.5), blob(x, y, X + .95 - sw, 17.7, 1.0, 3.5, 9.5),
      blob(x, y, X - 2.7 - sw * .5, 12.4 + b, .75, 2.6, 8), blob(x, y, X + 2.7 + sw * .5, 12.4 + b, .75, 2.6, 8));
  }
  return v * a;
}
function drawHeat(id, o) {
  POST.push(() => {
    const c = document.getElementById(id); if (!c) return;
    const g = c.getContext("2d"), W = c.width, H = c.height, cols = 32, rows = 24, cw = W / cols, ch = H / rows;
    g.fillStyle = "#000004"; g.fillRect(0, 0, W, H);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const x = i + .5, y = j + .5;
      let t = roomT(x, y, o.warm);
      for (const pp of o.people || []) t = Math.max(t, roomT(x, y, o.warm) + personT(x, y, pp));
      const k = Math.round(cl((t - LO) / (HI - LO)) * 255), c3 = LUT[k];
      g.fillStyle = `rgb(${c3[0]},${c3[1]},${c3[2]})`;
      g.fillRect(i * cw + .8, j * ch + .8, cw - 1.6, ch - 1.6);
    }
  });
}

/* ---------- the character: Ember, the warm square over the i in Kinemera ---------- */
const DEFS = `<svg width="0" height="0" style="position:absolute"><defs>
<linearGradient id="eg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FAC127"/><stop offset=".55" stop-color="#F57D15"/><stop offset="1" stop-color="#D44842"/></linearGradient>
<radialGradient id="eglow"><stop offset="0" stop-color="#F57D15" stop-opacity=".55"/><stop offset="1" stop-color="#F57D15" stop-opacity="0"/></radialGradient>
<linearGradient id="warm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FAC127"/><stop offset=".5" stop-color="#F57D15"/><stop offset="1" stop-color="#D44842"/></linearGradient>
<radialGradient id="lens" cx=".4" cy=".35"><stop offset="0" stop-color="#5B2A7E"/><stop offset=".6" stop-color="#22103A"/><stop offset="1" stop-color="#0B0A09"/></radialGradient>
</defs></svg>`;
function emberSVG(o = {}) {
  const eyes = o.eyes || "open", lx = (o.look || [0, 0])[0], ly = (o.look || [0, 0])[1], face = o.face ?? 1;
  let e = "";
  if (eyes === "happy") e = `<path d="M${25 + lx} ${51 + ly} Q${34 + lx} ${39 + ly} ${43 + lx} ${51 + ly}M${57 + lx} ${51 + ly} Q${66 + lx} ${39 + ly} ${75 + lx} ${51 + ly}" stroke="#3A1606" stroke-width="6.5" fill="none" stroke-linecap="round"/>`;
  else if (eyes === "blink") e = `<path d="M${26 + lx} ${48 + ly}H${42 + lx}M${58 + lx} ${48 + ly}H${74 + lx}" stroke="#3A1606" stroke-width="6" stroke-linecap="round"/>`;
  else { const r = eyes === "wide" ? 1.18 : 1; e = `<ellipse cx="${34 + lx}" cy="${47 + ly}" rx="${7.6 * r}" ry="${11 * r}" fill="#3A1606"/><ellipse cx="${66 + lx}" cy="${47 + ly}" rx="${7.6 * r}" ry="${11 * r}" fill="#3A1606"/><circle cx="${36.5 + lx}" cy="${42.5 + ly}" r="2.6" fill="#fff"/><circle cx="${68.5 + lx}" cy="${42.5 + ly}" r="2.6" fill="#fff"/>`; }
  const mouth = eyes === "happy" || o.smile ? `<path d="M${43 + lx} ${66 + ly} Q${50 + lx} ${74 + ly} ${57 + lx} ${66 + ly}" stroke="#3A1606" stroke-width="4.5" fill="none" stroke-linecap="round"/>` : `<path d="M${46 + lx} ${67 + ly} Q${50 + lx} ${70 + ly} ${54 + lx} ${67 + ly}" stroke="#3A1606" stroke-width="4" fill="none" stroke-linecap="round"/>`;
  const sq = o.squash || 0, lift = o.lift || 0;
  return `<svg viewBox="-40 -40 180 190" width="100%" height="100%" style="overflow:visible">
    <ellipse cx="50" cy="${112}" rx="${40 * (1 - lift * .4)}" ry="7" fill="rgba(26,25,21,${.13 * (1 - lift * .6)})"/>
    <g transform="translate(0 ${-lift * 60}) rotate(${o.tilt || 0} 50 100) translate(50 100) scale(${1 + sq * .45} ${1 - sq}) translate(-50 -100)">
      <circle cx="50" cy="50" r="${82 * (o.glow ?? 1)}" fill="url(#eglow)"/>
      <rect x="0" y="0" width="100" height="100" rx="31" fill="url(#eg)"/>
      <rect x="15" y="10" width="28" height="10" rx="5" fill="#fff" opacity=".42"/>
      <g opacity="${face}">
        <ellipse cx="${20 + lx}" cy="${63 + ly}" rx="7" ry="4" fill="#FF6F5E" opacity=".55"/><ellipse cx="${80 + lx}" cy="${63 + ly}" rx="7" ry="4" fill="#FF6F5E" opacity=".55"/>
        ${e}${mouth}
      </g>
    </g></svg>`;
}
/* idle life: a slow bob and a blink every few seconds */
function emberIdle(t, mood) {
  const blink = (t % 3.4) > 3.25;
  return { eyes: mood === "happy" ? "happy" : blink ? "blink" : (mood || "open"), lift: (Math.sin(t * 2.2) * .5 + .5) * .06 };
}
function ember(x, y, size, o, k = 1) {
  return `<div class="abs" style="left:${x}px;top:${y}px;width:${size}px;height:${size * 190 / 180}px;${rise(k, 20)}">${emberSVG(o)}</div>`;
}
function bubble(x, y, text, k) {
  return `<div class="abs bubble" style="left:${x}px;top:${y}px;opacity:${cl(k)};transform:translateY(${(1 - k) * 14}px) scale(${.92 + .08 * k});transform-origin:0 50%">${text}</div>`;
}

/* ---------- objects ---------- */
function mark(x, y, s, cool = "rgba(242,240,235,.3)") {
  const r = (cx, cy, f) => `<rect x="${x + cx * s}" y="${y + cy * s}" width="${5 * s}" height="${5 * s}" rx="${1.1 * s}" fill="${f}"/>`;
  let o = "";
  for (const [cx, cy] of [[0, 0], [7, 0], [21, 0], [0, 7], [7, 7], [21, 7], [0, 14], [7, 14], [21, 14]]) o += r(cx, cy, cool);
  return o + r(14, 0, "#FAC127") + r(14, 7, "#F57D15") + r(14, 14, "#D44842");
}
function hubSVG(w, led = "#3A3834", glow = 0) {
  return `<svg width="${w}" height="${w * .55}" viewBox="0 0 300 165" style="overflow:visible">
    <ellipse cx="150" cy="140" rx="140" ry="12" fill="rgba(26,25,21,.12)"/>
    <rect x="10" y="22" width="280" height="110" rx="44" fill="#262421"/>
    <rect x="10" y="22" width="280" height="56" rx="28" fill="#2E2C28"/>
    <rect x="34" y="28" width="232" height="6" rx="3" fill="#45423C"/>
    ${mark(42, 66, 1.5)}
    <circle cx="250" cy="78" r="${18 * glow}" fill="${led}" opacity=".25"/>
    <circle cx="250" cy="78" r="7.5" fill="${led}"/>
  </svg>`;
}
function sensorSVG(w, plate = true) {
  return `<svg width="${w}" height="${w}" viewBox="0 0 200 200" style="overflow:visible">
    ${plate ? `<rect x="42" y="18" width="116" height="164" rx="26" fill="#E2DFD8"/><circle cx="100" cy="38" r="5" fill="#C9C5BC"/><circle cx="100" cy="162" r="5" fill="#C9C5BC"/>` : ""}
    <rect x="52" y="52" width="96" height="96" rx="30" fill="#FFFFFF" stroke="rgba(26,25,21,.08)" stroke-width="2"/>
    <circle cx="100" cy="98" r="27" fill="#1A1915"/><circle cx="100" cy="98" r="18" fill="url(#lens)"/>
    <path d="M88 89 A14 14 0 0 1 103 84" stroke="#fff" stroke-opacity=".55" stroke-width="3.5" fill="none" stroke-linecap="round"/>
    <circle cx="128" cy="134" r="3.5" fill="#5CC99A"/>
  </svg>`;
}
function motionSVG(w, clip = true) {
  return `<svg width="${w}" height="${w * 1.2}" viewBox="0 0 200 240" style="overflow:visible">
    ${clip ? `<rect x="118" y="40" width="30" height="120" rx="12" fill="#CFCBC3"/>` : ""}
    <rect x="52" y="28" width="96" height="176" rx="48" fill="#FFFFFF" stroke="rgba(26,25,21,.1)" stroke-width="2"/>
    ${mark(80, 100, 1.55, "rgba(26,25,21,.2)")}
    <circle cx="100" cy="176" r="4" fill="#5CC99A"/>
  </svg>`;
}
function adapterSVG(w) {
  const one = (x) => `<rect x="${x}" y="40" width="74" height="86" rx="18" fill="#fff" stroke="rgba(26,25,21,.12)" stroke-width="2"/>
    <rect x="${x + 22}" y="18" width="8" height="26" rx="3" fill="#B9B4AA"/><rect x="${x + 44}" y="18" width="8" height="26" rx="3" fill="#B9B4AA"/>
    <path d="M${x + 37} 126 C${x + 37} 170 ${x + 90} 150 ${x + 70} 188" stroke="#3A3834" stroke-width="7" fill="none" stroke-linecap="round"/>`;
  return `<svg width="${w}" height="${w}" viewBox="0 0 220 210">${one(22)}${one(118)}</svg>`;
}
function qrSVG(size, fg = "#1A1915") {
  const m = window.QR, n = m.length, c = size / n; let r = "";
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (m[j][i]) r += `<rect x="${i * c}" y="${j * c}" width="${c + .3}" height="${c + .3}" fill="${fg}"/>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${r}</svg>`;
}
function setupCard(w) {
  const s = w / 520;
  return `<div class="card" style="width:${w}px;height:${320 * s}px;padding:${34 * s}px ${36 * s}px;position:relative;font-size:${s * 22}px">
    <div style="display:flex;align-items:center;gap:${12 * s}px"><svg width="${34 * s}" height="${25 * s}" viewBox="0 0 26 19">${mark(0, 0, 1, "rgba(26,25,21,.22)")}</svg><b style="font-size:${30 * s}px;letter-spacing:-.03em">Kinemera</b></div>
    <div style="margin-top:${34 * s}px;color:var(--ink-3)">Kit ID</div><div class="mono" style="font-size:${28 * s}px;font-weight:600">KM-7Q3D</div>
    <div style="margin-top:${16 * s}px;color:var(--ink-3)">Setup code</div><div class="mono" style="font-size:${34 * s}px;font-weight:600;letter-spacing:.02em">4821-0936</div>
    <div style="position:absolute;right:${36 * s}px;top:${70 * s}px">${qrSVG(200 * s)}</div>
    <div style="position:absolute;right:${36 * s}px;top:${282 * s}px;width:${200 * s}px;text-align:center;color:var(--ink-3);font-size:${17 * s}px">Scan to set up</div>
  </div>`;
}
function phone(x, y, w, h, inner, o = {}) {
  return `<div class="abs phone" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;${o.style || ""}"><div class="screen ${o.dark ? "dark" : ""}" style="${o.bg ? `background:${o.bg}` : ""}">
    <div class="abs" style="left:0;right:0;top:0;height:44px;display:flex;justify-content:space-between;align-items:center;padding:6px 38px 0;font-size:17px;font-weight:600;z-index:5">
      <span>9:41</span><span style="width:96px;height:28px;border-radius:14px;background:#1A1915;position:absolute;left:50%;top:10px;transform:translateX(-50%)"></span><span style="letter-spacing:1px">●●●</span></div>
    ${inner}</div></div>`;
}
function finger(x, y, k = 1, press = 0) {
  return `<div class="abs" style="left:${x - 30}px;top:${y - 30}px;width:60px;height:60px;border-radius:50%;opacity:${k};
    background:rgba(26,25,21,${.16 + press * .14});box-shadow:0 0 0 ${2 + press * 10}px rgba(26,25,21,${.12 * (1 - press)});transform:scale(${1 - press * .18})"></div>`;
}

/* ---------- layout ---------- */
const STEPS = 9;
function frame(t, D, html) {
  const out = 1 - eio(p(t, D - .5, D - .02));
  return `${DEFS}<div class="abs" style="inset:0;opacity:${out}">${html}</div>`;
}
function progress(n, t) {
  let s = "";
  for (let i = 1; i <= STEPS; i++) {
    const c = i < n ? "var(--ink)" : i === n ? "var(--ember)" : "rgba(26,25,21,.14)";
    s += `<span style="width:${i === n ? 64 : 34}px;height:7px;border-radius:4px;background:${c}"></span>`;
  }
  return `<div class="abs" style="left:120px;top:968px;display:flex;gap:10px;${rise(inn(t, .1))}">${s}</div>`;
}
function left(t, n, title, cap, extra = "") {
  return `<div class="abs" style="left:120px;top:226px;width:640px">
    <div class="kicker" style="${rise(inn(t, .1))}">${typeof n === "number" ? `Step ${n} of ${STEPS}` : n}</div>
    <div class="title" style="margin-top:20px;${rise(inn(t, .2))}">${title}</div>
    <div class="cap" style="margin-top:28px;${rise(inn(t, .35))}">${cap}</div>${extra}</div>
    ${typeof n === "number" ? progress(n, t) : ""}`;
}
function guide(t, at, text, D) {
  const k = inn(t, at, .45), mood = t > at ? "happy" : null, id = emberIdle(t, mood);
  const hop = t > at && t < at + .5 ? Math.sin(p(t, at, at + .5) * Math.PI) : 0;
  return ember(120, 760, 128, { ...id, lift: id.lift + hop * .5, squash: t > at + .45 && t < at + .62 ? .08 : 0 }, inn(t, .45)) +
    (text ? bubble(272, 790, text, k) : "");
}

/* ---------- scenes ---------- */
const S = {};

S.intro = { D: 6.5, f(t) {
  const up = eio(p(t, 2.3, 3.2));
  const wmY = lerp(420, 168, up), wmS = lerp(1, .5, up);
  const jump = p(t, 1.2, 2.3), jk = eio(jump);
  const sx = 960 + 33, sy = wmY - 64;             // where the i-dot sits
  const ex = lerp(sx - 14, 618, jk), ey = lerp(sy - 14, 640, jk) - Math.sin(jump * Math.PI) * 220;
  const size = lerp(28, 190, eo(jump));
  const landed = t > 2.3, land = p(t, 2.3, 2.6);
  const sq = landed ? Math.sin(land * Math.PI) * .14 : 0;
  const id = emberIdle(t, t > 4 && t < 5.4 ? "happy" : null);
  const dot = t < 1.2 ? `<span style="position:absolute;left:50%;top:.05em;width:.18em;height:.18em;border-radius:.05em;background:var(--ember);transform:translateX(-52%)"></span>` : "";
  return frame(t, this.D, `<div class="abs" style="left:0;right:0;top:${wmY - 90}px;text-align:center;font-size:150px;font-weight:600;letter-spacing:-.035em;transform:scale(${wmS});opacity:${inn(t, .1, .8)}">
      <span>K<span style="position:relative">ı${dot}</span>nemera</span></div>
    ${t >= 1.2 ? `<div class="abs" style="left:${ex}px;top:${ey}px;width:${size}px;height:${size * 190 / 180}px">${emberSVG({ ...id, face: p(t, 2.2, 2.6), squash: sq, eyes: t < 2.6 ? "open" : id.eyes, glow: lerp(.3, 1, jk) })}</div>` : ""}
    <div class="abs" style="left:0;right:0;top:330px;text-align:center">
      <div class="title" style="font-size:96px;${rise(inn(t, 2.7))}">Setting up Kinemera at home</div>
      <div class="cap" style="margin-top:26px;font-size:36px;${rise(inn(t, 2.95))}">Nine short steps. About 15 minutes.</div></div>
    ${bubble(836, 700, "Hi, I'm Ember. I'll check each step with you.", inn(t, 3.6, .45))}`);
} };

S.box = { D: 8.6, f(t) {
  const items = [["Kinemera hub", hubSVG(240, "#5CC99A", 0)], ["Thermal sensor and wall plate", sensorSVG(200)], ["Motion sensor with clip", motionSVG(150)],
    ["Two power adapters", adapterSVG(190)], ["Setup card", `<div style="transform:scale(.48);transform-origin:50% 50%;width:520px;height:320px;margin:-80px -130px">${setupCard(520)}</div>`]];
  let h = "";
  items.forEach(([name, art], i) => {
    const k = pop(t, .7 + i * .32, .55), row = i < 3 ? 0 : 1, col = i < 3 ? i : i - 3;
    const x = 860 + (row ? 166 + col * 332 : col * 332), y = 140 + row * 400;
    h += `<div class="abs card" style="left:${x}px;top:${y}px;width:296px;height:360px;display:grid;grid-template-rows:1fr auto;padding:26px;opacity:${cl(k * 2)};transform:translateY(${(1 - k) * 30}px) scale(${.9 + .1 * k})">
      <div style="display:grid;place-items:center">${art}</div><div class="label" style="text-align:center;font-size:23px">${name}</div></div>`;
  });
  return frame(t, this.D, left(t, "Before you start", "What's in the box", "Check you have everything. You'll also need your phone and your home Wi-Fi.") + h + guide(t, 3, "", this.D));
} };

S.hub = { D: 7.5, f(t) {
  const plug = eio(p(t, .9, 1.7)), starting = t > 1.9 && t < 3.9, ready = t >= 3.9;
  const led = ready ? "#5CC99A" : starting ? (Math.floor(t * 3) % 2 ? "#F2B544" : "#5E4A1E") : "#3A3834";
  const glow = ready ? 1 + .15 * Math.sin(t * 5) : starting ? .7 : 0;
  const hubIn = inn(t, .3, .7);
  return frame(t, this.D, left(t, 1, "Plug in the hub", "Put it on a shelf near a power socket and switch it on. Wait for the light to turn green.") +
    `<div class="abs" style="left:1660px;top:430px;width:150px;height:200px;border-radius:24px;background:#fff;box-shadow:0 1px 2px rgba(26,25,21,.06),0 20px 40px -24px rgba(26,25,21,.35);${rise(inn(t, .4))}">
       <div style="position:absolute;left:40px;top:62px;width:70px;height:70px;border-radius:50%;background:#EEECE7"></div>
       <div style="position:absolute;left:58px;top:88px;width:8px;height:20px;border-radius:3px;background:#B9B4AA"></div><div style="position:absolute;left:84px;top:88px;width:8px;height:20px;border-radius:3px;background:#B9B4AA"></div></div>
     <svg class="abs" style="left:860px;top:300px;opacity:${hubIn}" width="960" height="560" viewBox="0 0 960 560">
       <path d="M690 380 C 760 380, ${lerp(980, 830, plug)} ${lerp(160, 330, plug)}, ${lerp(980, 850, plug)} ${lerp(160, 230, plug)}" stroke="#3A3834" stroke-width="10" fill="none" stroke-linecap="round"/>
       <rect x="${lerp(950, 820, plug)}" y="${lerp(110, 180, plug)}" width="60" height="60" rx="14" fill="#fff" stroke="rgba(26,25,21,.15)" stroke-width="2"/>
     </svg>
     <div class="abs" style="left:900px;top:${lerp(470, 430, hubIn)}px;opacity:${hubIn}">${hubSVG(640, led, glow)}</div>
     <div class="abs pill" style="left:1060px;top:300px;${rise(inn(t, 2, .4) * (1 - inn(t, 3.7, .2)))}"><span style="width:14px;height:14px;border-radius:50%;background:#F2B544"></span>Starting up</div>
     <div class="abs pill" style="left:1090px;top:300px;${rise(pop(t, 3.9))}">${tick()}Ready</div>` + guide(t, 4.1, "Green means it's ready.", this.D));
} };

S.scan = { D: 10, f(t) {
  const cam = t < 3, flash = 1 - p(t, 2.75, 3.1) - (1 - p(t, 2.6, 2.75));
  const lock = inn(t, 1.6, .5);
  const type = (s, a, b) => s.slice(0, Math.round(s.length * p(t, a, b)));
  const caret = (a, b) => t > a && t < b + .4 && Math.floor(t * 3) % 2 ? `<span style="display:inline-block;width:2px;height:24px;background:var(--ink);vertical-align:-4px"></span>` : "";
  const press = t > 7 && t < 7.35 ? Math.sin(p(t, 7, 7.35) * Math.PI) : 0;
  const field = (lab, val, cur, ok) => `<div style="margin-top:16px"><div style="font-size:16px;color:var(--ink-3);margin-bottom:6px">${lab}</div>
      <div style="height:54px;border-radius:12px;background:#fff;box-shadow:inset 0 0 0 1.5px rgba(26,25,21,.2);display:flex;align-items:center;justify-content:space-between;padding:0 16px;font-size:20px">${val}${cur}${ok ? `<span style="transform:scale(.8)">${tick()}</span>` : ""}</div></div>`;
  const app = `<div style="padding:70px 26px 0">
      <div style="font-size:15px;color:var(--ember);font-weight:600">Kit KM-7Q3D found</div>
      <div style="font-size:31px;font-weight:650;letter-spacing:-.03em;margin-top:6px;line-height:1.1">Set up Kinemera</div>
      ${field("Setup code", `<span class="mono" style="font-weight:600">4821-0936</span>`, "", true)}
      ${field("Your name", type("Aisyah", 3.7, 4.4), caret(3.7, 4.4))}
      ${field("Username", type("aisyah", 4.6, 5.3), caret(4.6, 5.3))}
      ${field("Password", type("••••••••••", 5.5, 6.4), caret(5.5, 6.4))}
      <div style="margin-top:26px;height:60px;border-radius:14px;background:var(--ink);color:#fff;display:grid;place-items:center;font-size:21px;font-weight:600;transform:scale(${1 - press * .04})">Create account</div></div>`;
  const viewfinder = `<div style="position:absolute;inset:0;background:#2B2925">
      <div style="position:absolute;left:-60px;top:190px;transform:rotate(-6deg) scale(.86)">${setupCard(520)}</div>
      <div style="position:absolute;left:${lerp(70, 175, lock)}px;top:${lerp(240, 268, lock)}px;width:${lerp(260, 200, lock)}px;height:${lerp(260, 200, lock)}px;
        border:5px solid ${lock > .9 ? "#FAC127" : "#fff"};border-radius:26px;clip-path:polygon(0 0,30% 0,30% 6%,70% 6%,70% 0,100% 0,100% 30%,94% 30%,94% 70%,100% 70%,100% 100%,70% 100%,70% 94%,30% 94%,30% 100%,0 100%,0 70%,6% 70%,6% 30%,0 30%)"></div>
      <div style="position:absolute;left:0;right:0;bottom:60px;text-align:center;color:#fff;font-size:19px;opacity:${lock}"><span style="background:rgba(0,0,0,.55);padding:10px 18px;border-radius:99px">Open Kinemera setup</span></div></div>`;
  const phIn = inn(t, .3, .7);
  return frame(t, this.D, left(t, 2, "Scan the setup card", "Open your phone's camera and scan the code on the card. It takes you straight to sign-up, with the code already filled in.") +
    `<div class="abs" style="left:880px;top:560px;transform:rotate(-8deg);${rise(inn(t, .2))}">${setupCard(470)}</div>` +
    phone(1350, 120, 410, 820, (cam ? viewfinder : app) + `<div style="position:absolute;inset:0;background:#fff;opacity:${cl(flash)};pointer-events:none"></div>`, { style: rise(phIn, 40) }) +
    (t > 6.9 && t < 7.6 ? finger(1555, 750, 1 - p(t, 7.35, 7.6), press) : "") +
    `<div class="abs pill" style="left:900px;top:260px;${rise(pop(t, 7.5))}">${tick()}You're the main account</div>` + guide(t, 7.7, "Your kit is now yours.", this.D));
} };

S.mount = { D: 12.8, f(t) {
  const M = 200, fx = 80, fy = 780;                 // 1 m = 200 px; the wall is at x 80, the floor at y 780
  const sx = fx + 34, sy = fy - 2.05 * M;
  const sIn = eio(p(t, .6, 1.5)), arrowV = eio(p(t, 2, 3)), cone = eio(p(t, 3.4, 4.8)), arrowH = eio(p(t, 6.8, 7.9)), warm = p(t, 7.2, 8.2);
  const px = fx + 2.6 * M, ph = 1.6 * M;
  const shimmer = (Math.sin(t * 3) * .5 + .5) * .06;
  const bedX = 700, bedW = 230;
  const svg = `<svg class="abs" style="left:860px;top:0" width="1000" height="1000" viewBox="0 0 1000 1000">
    <defs><linearGradient id="cone" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F57D15" stop-opacity="${.28 + shimmer}"/><stop offset="1" stop-color="#FAC127" stop-opacity=".04"/></linearGradient></defs>
    <rect x="0" y="${fy}" width="1000" height="18" fill="#E4E1DA"/><rect x="${fx - 22}" y="120" width="22" height="${fy - 120 + 18}" fill="#DCD8D0"/>
    <g opacity="${inn(t, .3)}">
      <rect x="${bedX}" y="${fy - 92}" width="${bedW}" height="70" rx="14" fill="#E9E5DD"/><rect x="${bedX}" y="${fy - 112}" width="${bedW}" height="30" rx="12" fill="#F3F0EA" stroke="rgba(26,25,21,.08)"/>
      <rect x="${bedX + bedW - 18}" y="${fy - 170}" width="18" height="170" rx="6" fill="#D9D4CA"/><rect x="${bedX + 6}" y="${fy - 22}" width="12" height="22" fill="#D9D4CA"/>
      <text x="${bedX + bedW / 2}" y="${fy + 56}" text-anchor="middle" font-size="22" fill="#6B6860" font-family="Geist">Bed</text>
    </g>
    <path d="M${sx + 30} ${sy + 34} L ${fx + 20} ${fy} L ${lerp(sx + 30, 1000, cone)} ${lerp(sy + 34, fy - 330, cone)} Z" fill="url(#cone)" opacity="${cone}"/>
    <g opacity="${cone}"><path d="M${sx + 30} ${sy + 34} L ${fx + 20} ${fy}" stroke="#F57D15" stroke-width="2" stroke-dasharray="8 8" opacity=".6"/>
      <path d="M${sx + 30} ${sy + 34} L ${lerp(sx + 30, 1000, cone)} ${lerp(sy + 34, fy - 330, cone)}" stroke="#F57D15" stroke-width="2" stroke-dasharray="8 8" opacity=".6"/></g>
    <g transform="translate(${px} ${fy})" opacity="${inn(t, .5)}">
      <circle cx="0" cy="${-ph + 30}" r="30" fill="${warm > 0 ? "url(#warm)" : "#B9B4AA"}" opacity="1"/>
      <rect x="-36" y="${-ph + 68}" width="72" height="${ph * .5}" rx="32" fill="${warm > 0 ? "url(#warm)" : "#B9B4AA"}"/>
      <rect x="-30" y="${-ph * .45}" width="26" height="${ph * .45}" rx="12" fill="${warm > 0 ? "url(#warm)" : "#B9B4AA"}"/><rect x="4" y="${-ph * .45}" width="26" height="${ph * .45}" rx="12" fill="${warm > 0 ? "url(#warm)" : "#B9B4AA"}"/>
      <g opacity="${1 - warm}"><circle cx="0" cy="${-ph + 30}" r="30" fill="#B9B4AA"/><rect x="-36" y="${-ph + 68}" width="72" height="${ph * .5}" rx="32" fill="#B9B4AA"/>
      <rect x="-30" y="${-ph * .45}" width="26" height="${ph * .45}" rx="12" fill="#B9B4AA"/><rect x="4" y="${-ph * .45}" width="26" height="${ph * .45}" rx="12" fill="#B9B4AA"/></g>
    </g>
    <g opacity="${arrowV}"><path d="M${fx + 150} ${fy - 6} V ${lerp(fy - 6, sy + 40, arrowV)}" stroke="#1A1915" stroke-width="3"/>
      <path d="M${fx + 138} ${sy + 52} l12 -14 12 14" stroke="#1A1915" stroke-width="3" fill="none" opacity="${p(t, 2.8, 3)}"/>
      <rect x="${fx + 170}" y="${(fy + sy) / 2 + 10}" width="146" height="50" rx="25" fill="#fff"/><text x="${fx + 243}" y="${(fy + sy) / 2 + 43}" text-anchor="middle" font-size="25" font-weight="600" font-family="Geist" fill="#1A1915">about 2 m</text></g>
    <g opacity="${arrowH}"><path d="M${fx + 6} ${fy + 50} H ${lerp(fx + 6, px, arrowH)}" stroke="#1A1915" stroke-width="3"/>
      <path d="M${px - 14} ${fy + 38} l14 12 -14 12" stroke="#1A1915" stroke-width="3" fill="none" opacity="${p(t, 7.7, 7.9)}"/>
      <rect x="${(fx + px) / 2 - 64}" y="${fy + 68}" width="128" height="50" rx="25" fill="#fff"/><text x="${(fx + px) / 2}" y="${fy + 101}" text-anchor="middle" font-size="25" font-weight="600" font-family="Geist" fill="#1A1915">2 to 3 m</text></g>
  </svg>
  <div class="abs" style="left:${860 + sx - 88 + (1 - sIn) * -40}px;top:${sy - 92}px;opacity:${sIn};transform:rotate(${lerp(0, 24, eio(p(t, 1.4, 2)))}deg);transform-origin:20% 50%">${sensorSVG(190, false)}</div>`;
  const tip = `<div class="abs pill" style="left:1260px;top:150px;${rise(pop(t, 9.2))}"><span class="tick" style="background:#9A5B00;font-weight:700;color:#fff;font-size:22px">!</span>Away from heaters and direct sun</div>`;
  return frame(t, this.D, left(t, 3, "Put up the thermal sensor", "High on the wall, about 2 m up, angled down so it sees the floor. Point it at where they sit and sleep, 2 to 3 m away.") + svg + tip + guide(t, 10.2, "Up high sees the whole floor.", this.D));
} };

function heatCard(x, y, w, h, id, opt, extra = "", k = 1) {
  drawHeat(id, opt);
  return `<div class="abs" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:28px;overflow:hidden;background:#000;box-shadow:0 2px 4px rgba(26,25,21,.1),0 50px 90px -40px rgba(26,25,21,.6);${rise(k, 40)}">
    <canvas id="${id}" width="${w}" height="${h}"></canvas>
    <div class="abs" style="left:22px;top:20px;display:flex;gap:10px;align-items:center;padding:9px 16px 9px 13px;border-radius:99px;background:rgba(11,10,9,.62);color:#F2F0EB;font-size:19px;font-weight:600">
      <span style="width:11px;height:11px;border-radius:50%;background:#5CC99A;box-shadow:0 0 0 ${3 + 3 * Math.sin(opt.t * 4)}px rgba(92,201,154,.25)"></span>Live</div>${extra}</div>`;
}

S.aim = { D: 10, f(t) {
  const W = 960, H = 720, cw = W / 32, ch = H / 24;
  const walk = eio(p(t, .9, 4.6)), X = lerp(36, 16, walk), moving = t > .9 && t < 4.6;
  const bob = moving ? Math.abs(Math.sin(t * 7)) * -.3 : 0, sw = moving ? Math.sin(t * 7) * .55 : 0;
  const box = inn(t, 4.9, .5);
  const bx = (X - 3.8) * cw, by = 4.4 * ch, bw = 7.6 * cw, bh = 18 * ch;
  const overlay = `<div class="abs" style="left:${bx}px;top:${by}px;width:${bw}px;height:${bh}px;border:3px dashed rgba(127,209,168,${box});border-radius:18px;transform:scale(${1.08 - .08 * box})"></div>
    <div class="abs" style="left:${bx + bw + 18}px;top:${by + 20}px;${rise(pop(t, 5.3))}"><div class="pill" style="font-size:23px">${tick()}Whole body in view</div></div>`;
  return frame(t, this.D, left(t, 4, "Check what it sees", "Walk to the middle of the room. On your phone you'll see yourself as warmth. Your whole body should be in view, head to feet.") +
    heatCard(860, 150, W, H, "h-aim", { t, people: [{ x: X, bob, swing: sw }] }, overlay, inn(t, .2, .7)) + guide(t, 5.5, "I can see you!", this.D));
} };

S.motion = { D: 9.5, f(t) {
  const clip = eio(p(t, .8, 1.8)), shake = t > 3 && t < 4.8 ? Math.sin(t * 38) * 14 * Math.sin(p(t, 3, 4.8) * Math.PI) : 0;
  const felt = pop(t, 4.9);
  const N = 80; let d = "";
  for (let i = 0; i <= N; i++) {
    const tt = t - (N - i) * .045, amp = tt > 3 && tt < 4.8 ? Math.sin(p(tt, 3, 4.8) * Math.PI) * 70 : 4;
    const y = 120 + Math.sin(tt * 31 + i * .3) * amp + Math.sin(tt * 2 + i) * 3;
    d += `${i ? "L" : "M"}${20 + i * 6.2} ${y.toFixed(1)}`;
  }
  return frame(t, this.D, left(t, 5, "Clip on the motion sensor", "Clip it to a belt or waistband, at the side. Then give it a gentle shake so the hub can feel it.") +
    `<svg class="abs" style="left:860px;top:150px;${rise(inn(t, .2))}" width="560" height="760" viewBox="0 0 560 760">
       <path d="M96 0 H464 L486 110 H74 Z" fill="#C9D3D8"/><path d="M110 0 C 200 30, 360 30, 450 0" stroke="#B4C0C6" stroke-width="4" fill="none"/>
       <path d="M70 120 H490 L470 760 H300 L280 330 L260 760 H90 Z" fill="#E4E1DA"/>
       <rect x="62" y="96" width="436" height="56" rx="14" fill="#3A3834"/><rect x="240" y="100" width="80" height="48" rx="10" fill="#B9B4AA"/>
       <path d="M280 152 V 330" stroke="#CFCBC3" stroke-width="4"/>
     </svg>
     <div class="abs" style="left:${lerp(1500, 1268, clip)}px;top:${lerp(60, 206, clip)}px;opacity:${clip};transform:rotate(${lerp(30, 0, clip) + shake}deg)">${motionSVG(120)}</div>
     ${t > 3 && t < 4.8 ? `<div class="abs" style="left:1240px;top:200px;width:190px;height:180px;border-radius:50%;box-shadow:0 0 0 ${6 + 4 * Math.sin(t * 20)}px rgba(245,125,21,.18)"></div>` : ""}
     <div class="abs card" style="left:1460px;top:470px;width:400px;height:300px;padding:24px;${rise(inn(t, 2.4))}">
       <div class="label" style="font-size:22px">Motion</div><div class="small" style="font-size:18px">Live from the motion sensor</div>
       <svg width="352" height="200" viewBox="0 0 540 240" style="margin-top:6px"><path d="${d}" stroke="#E0591F" stroke-width="5" fill="none" stroke-linejoin="round"/></svg></div>
     <div class="abs pill" style="left:1490px;top:370px;${rise(felt)}">${tick()}Felt it</div>` + guide(t, 5.1, "Wear it every day.", this.D));
} };

S.zones = { D: 10.5, f(t) {
  const W = 960, H = 720, cw = W / 32, ch = H / 24;
  const bed = [17.5, 30, 14.5, 21.5], sofa = [2, 11.5, 14.5, 21.5];
  const drag = (z, a, b) => { const k = eio(p(t, a, b)); return [z[0], lerp(z[0], z[1], k), z[2], lerp(z[2], z[3], k), k]; };
  const zb = drag(bed, 1.2, 2.7), zs = drag(sofa, 4.1, 5.6);
  const zone = (z, name, a, labelAt) => t < a ? "" : `<div class="abs" style="left:${z[0] * cw}px;top:${z[2] * ch}px;width:${(z[1] - z[0]) * cw}px;height:${(z[3] - z[2]) * ch}px;border:3px solid #fff;border-radius:16px;background:rgba(255,255,255,.12)"></div>
     <div class="abs" style="left:${z[0] * cw + 12}px;top:${z[2] * ch - 56}px;${rise(pop(t, labelAt))}"><span class="pill" style="font-size:22px;padding:10px 18px">${name}</span></div>`;
  const fx = t < 4 ? zb[1] * cw : zs[1] * cw, fy = t < 4 ? zb[3] * ch : zs[3] * ch;
  const fing = (t > .9 && t < 3) || (t > 3.8 && t < 5.9) ? finger(860 + fx, 150 + fy, cl(Math.min(p(t, .9, 1.2) + p(t, 3.8, 4.1) * (t > 3.8), 1 - p(t, 2.7, 3) * (t < 3.8) - p(t, 5.6, 5.9) * (t > 3.8)))) : "";
  return frame(t, this.D, left(t, 6, "Mark the bed and sofa", "Drag over them on the thermal view and give each a name. Lying down there counts as resting, not as a fall.") +
    heatCard(860, 150, W, H, "h-zone", { t, warm: [[18, 29.5, 15.5, 21, .9], [2.5, 11, 16, 21, .6]], people: [{ pose: "lie", x: 24, y: 17.3 }] },
      zone(zb, "Bed", 1.2, 2.8) + zone(zs, "Sofa", 4.1, 5.7), inn(t, .2, .7)) + fing + guide(t, 6.2, "Now I know where they rest.", this.D));
} };

S.details = { D: 9, f(t) {
  const type = (s, a, b) => s.slice(0, Math.round(s.length * p(t, a, b)));
  const chip = (txt, on, k = 1) => `<span style="display:inline-flex;align-items:center;height:46px;padding:0 18px;border-radius:12px;font-size:18px;font-weight:600;margin:0 8px 8px 0;
     background:${on ? "var(--ink)" : "#fff"};color:${on ? "#fff" : "var(--ink)"};box-shadow:inset 0 0 0 1.5px rgba(26,25,21,${on ? 0 : .18});transform:scale(${on ? 1 - .06 * Math.sin(k * Math.PI) : 1})">${txt}</span>`;
  const on999 = t > 3.6, onWalk = t > 4.6;
  const press = t > 6 && t < 6.35 ? Math.sin(p(t, 6, 6.35) * Math.PI) : 0;
  const lab = (s) => `<div style="font-size:16px;color:var(--ink-3);margin:20px 0 8px">${s}</div>`;
  const app = `<div style="padding:68px 26px 0">
     <div style="font-size:15px;color:var(--ink-3)">Settings</div>
     <div style="font-size:30px;font-weight:650;letter-spacing:-.03em;margin-top:4px">In an emergency</div>
     ${lab("Where to send help")}<div style="min-height:82px;border-radius:12px;background:#fff;box-shadow:inset 0 0 0 1.5px rgba(26,25,21,.2);padding:14px 16px;font-size:19px;line-height:1.35">${type("Block B, 12-3, Jalan Mawar, Petaling Jaya", .9, 3.1)}</div>
     ${lab("Emergency number")}<div>${chip("999", on999, p(t, 3.6, 3.9))}${chip("112", false)}${chip("Other", false)}</div>
     ${lab("Health information")}<div>${chip("Uses a walking aid", onWalk, p(t, 4.6, 4.9))}${chip("Diabetic", false)}${chip("Other", false)}</div>
     <div style="margin-top:28px;height:60px;border-radius:14px;background:var(--ink);color:#fff;display:grid;place-items:center;font-size:21px;font-weight:600;transform:scale(${1 - press * .04})">Save</div></div>`;
  const fp = t < 4.2 ? [1555, 600] : t < 5.5 ? [1460, 690] : [1555, 822];
  return frame(t, this.D, left(t, 7, "Add the address and emergency details", "Whoever responds sees these on the alert, so help can find them quickly.") +
    phone(1350, 120, 410, 820, app, { style: rise(inn(t, .3, .7), 40) }) +
    ((t > 3.3 && t < 3.9) || (t > 4.3 && t < 4.9) || (t > 5.7 && t < 6.5) ? finger(fp[0], fp[1], .9, t > 6 ? press : .3) : "") +
    `<div class="abs pill" style="left:900px;top:340px;${rise(pop(t, 6.4))}">${tick()}Saved</div>` + guide(t, 6.6, "Only the people who respond see it.", this.D));
} };

S.invite = { D: 9, f(t) {
  const app = `<div style="padding:70px 26px 0;text-align:center">
     <div style="font-size:15px;color:var(--ink-3)">People</div>
     <div style="font-size:30px;font-weight:650;letter-spacing:-.03em;margin-top:4px">Invite family</div>
     <div style="margin:26px auto 0;width:236px;padding:18px;border-radius:20px;background:#fff;box-shadow:0 10px 30px -18px rgba(26,25,21,.4)">${qrSVG(200)}</div>
     <div style="margin-top:20px;font-size:16px;color:var(--ink-3)">Or type this code</div>
     <div class="mono" style="font-size:32px;font-weight:600;letter-spacing:.06em;margin-top:4px">HXZG-JN6K</div>
     <div style="margin-top:24px;height:60px;border-radius:14px;background:var(--ink);color:#fff;display:grid;place-items:center;font-size:21px;font-weight:600">Share invite</div>
     <div style="margin-top:12px;font-size:15px;color:var(--ink-3)">Works once, for 7 days</div></div>`;
  const ppl = [["Farid", "Son", "#F57D15"], ["Mei Ling", "Granddaughter", "#D44842"], ["Hakim", "Grandson", "#FAC127"]];
  let cards = "";
  ppl.forEach(([n, r, c], i) => {
    const k = pop(t, 2.4 + i * .9);
    cards += `<div class="abs card" style="left:880px;top:${300 + i * 150}px;width:400px;height:118px;display:flex;align-items:center;gap:18px;padding:0 24px;${rise(k)}">
      <span style="width:64px;height:64px;border-radius:50%;background:${c};display:grid;place-items:center;color:#fff;font-size:27px;font-weight:650">${n[0]}</span>
      <span style="flex:1"><b style="font-size:25px;display:block">${n}</b><span class="small">${r}</span></span><span style="font-size:19px;font-weight:600;color:var(--ok)">Joined</span></div>`;
  });
  return frame(t, this.D, left(t, 8, "Invite the family", "Send each person an invite. They open it on their phone and choose their own password.") +
    phone(1350, 120, 410, 820, app, { style: rise(inn(t, .3, .7), 40) }) + cards + guide(t, 5.4, "At home, everyone gets the alarm.", this.D));
} };

S.test = { D: 13.3, f(t) {
  const T = t - 2.3;          /* the tap waits for "Tap I'm on it" in the voiceover */
  const resp = T >= 5, k2 = inn(T, 5, .5), press = T > 4.7 && T < 5.05 ? Math.sin(p(T, 4.7, 5.05) * Math.PI) : 0;
  const ring = (s) => `<div style="position:absolute;left:50%;top:300px;width:${s}px;height:${s}px;margin-left:${-s / 2}px;margin-top:${-s / 2}px;border-radius:50%;border:3px solid rgba(255,255,255,${cl(.5 - s / 900)})"></div>`;
  const ph = (t * 1.2) % 1;
  const alarm = (big) => `<div style="position:absolute;inset:0;background:#B42A21;color:#fff;text-align:center;opacity:${1 - k2}">
     ${big ? ring(140 + ph * 260) + ring(140 + ((ph + .5) % 1) * 260) : ""}
     <div style="position:absolute;left:50%;top:${big ? 300 : 180}px;transform:translate(-50%,-50%) scale(${1 + .06 * Math.sin(t * 9)});width:${big ? 120 : 80}px;height:${big ? 120 : 80}px;border-radius:50%;background:#fff;display:grid;place-items:center">
       <svg width="${big ? 64 : 44}" height="${big ? 64 : 44}" viewBox="0 0 24 24"><path d="M12 3l9 16H3z" fill="#B42A21"/><path d="M12 9v5" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="17" r="1.3" fill="#fff"/></svg></div>
     <div style="position:absolute;left:0;right:0;top:${big ? 420 : 260}px">
       <div style="font-size:${big ? 18 : 13}px;opacity:.85">Living room, 10:42</div>
       <div style="font-size:${big ? 40 : 26}px;font-weight:650;letter-spacing:-.03em;margin-top:6px">Test alert</div>
       ${big ? `<div style="font-size:18px;opacity:.85;margin-top:8px">This is only a test</div>
       <div style="margin:44px 26px 0;height:70px;border-radius:18px;background:#fff;color:#B42A21;display:grid;place-items:center;font-size:24px;font-weight:650;transform:scale(${1 - press * .05})">I'm on it</div>` : ""}</div></div>`;
  const calm = (big) => `<div style="position:absolute;inset:0;background:#123B2B;color:#fff;text-align:center;opacity:${k2}">
     <div style="position:absolute;left:50%;top:${big ? 300 : 180}px;transform:translate(-50%,-50%) scale(${.8 + .2 * back(p(T, 5, 5.5))});width:${big ? 120 : 80}px;height:${big ? 120 : 80}px;border-radius:50%;background:#5CC99A;display:grid;place-items:center">
       <svg width="${big ? 60 : 40}" height="${big ? 60 : 40}" viewBox="0 0 20 20"><path d="M4.5 10.5l3.6 3.6L15.5 6.5" fill="none" stroke="#123B2B" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
     <div style="position:absolute;left:0;right:0;top:${big ? 420 : 260}px;padding:0 20px">
       <div style="font-size:${big ? 34 : 22}px;font-weight:650;letter-spacing:-.03em">Aisyah is responding</div>
       <div style="font-size:${big ? 19 : 14}px;opacity:.8;margin-top:10px">Test finished. The alarm reached everyone.</div></div></div>`;
  const shake = !resp ? Math.sin(t * 40) * 1.2 * p(t, 1, 1.3) : 0;
  const small = (x, rot, a) => phone(x, 330, 260, 540, alarm(false) + calm(false), { style: `opacity:${inn(t, a)};transform:rotate(${rot + shake}deg) translateY(${(1 - inn(t, a)) * 30}px)` });
  return frame(t, this.D, left(t, 9, "Send a test alert", "Everyone you invited gets the alarm, just like a real fall. Tap I'm on it to stop it.") +
    small(890, -7, 1.4) + small(1600, 7, 1.7) +
    phone(1200, 110, 410, 840, alarm(true) + calm(true), { style: `${rise(inn(t, .3, .7), 40)};transform:rotate(${shake}deg)` }) +
    (T > 4.3 && T < 5.4 ? finger(1405, 707, 1 - p(T, 5.05, 5.4), press) : "") + guide(t, 7.9, "It works!", this.D));
} };

S.outro = { D: 6.5, f(t) {
  const hop = p(t, .6, 1.3), id = emberIdle(t, t > 1.1 ? "happy" : null);
  return frame(t, this.D, `<div class="abs" style="left:870px;top:${180}px;width:180px;height:190px;${rise(inn(t, .1))}">${emberSVG({ ...id, lift: id.lift + Math.sin(hop * Math.PI) * .8, squash: t > 1.3 && t < 1.5 ? .1 : 0 })}</div>
    <div class="abs" style="left:0;right:0;top:470px;text-align:center">
      <div class="title" style="font-size:104px;${rise(inn(t, .9))}">You're all set.</div>
      <div class="cap" style="margin:30px auto 0;max-width:1100px;font-size:36px;${rise(inn(t, 1.2))}">Kinemera is looking after them now. This guide is under <b style="color:var(--ink)">Help</b> in the menu whenever you need it.</div></div>
    <div class="abs" style="left:0;right:0;top:900px;display:flex;justify-content:center;align-items:center;gap:16px;${rise(inn(t, 1.6))}">
      <svg width="46" height="34" viewBox="0 0 26 19">${mark(0, 0, 1, "rgba(26,25,21,.22)")}</svg><b style="font-size:38px;letter-spacing:-.03em">Kinemera</b></div>`);
} };

const ORDER = ["intro", "box", "hub", "scan", "mount", "aim", "motion", "zones", "details", "invite", "test", "outro"];
window.SCENES = ORDER.map((k) => [k, S[k].D]);
window.draw = (name, t) => {
  POST = [];
  document.getElementById("v").innerHTML = S[name].f(t);
  for (const f of POST) f();
};
