// FallGuard dashboard client.
// Socket events from dashboard/app.py:
//   status  (1/s)   sensor health, alert state, today's numbers, latest events
//   thermal (~8/s)  32x24 frame + posture features
//   imu     (~10/s) phone samples: motion, rotation, raw axes
"use strict";

const $ = (id) => document.getElementById(id);
const socket = io();

const S = {
  status: null,
  connected: false,
  view: "monitor",
  settings: null,
  soundUnlocked: false,
  lastAlertState: null,
  recentKey: "",
  eventFilter: "all",
};

/* ------------------------------------------------------------------ formatting */
const pad = (n) => String(n).padStart(2, "0");
const hm = (t) => { const d = new Date(t * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const hms = (t) => { const d = new Date(t * 1000); return `${hm(t)}:${pad(d.getSeconds())}`; };
function dur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec} s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}
function clockDur(sec) {
  sec = Math.max(0, Math.floor(sec));
  return `${Math.floor(sec / 60)}:${pad(sec % 60)}`;
}
function ago(t) {
  if (!t) return "never";
  const d = Date.now() / 1000 - t;
  if (d < 5) return "just now";
  return dur(d) + " ago";
}
function dayLabel(t) {
  const d = new Date(t * 1000), today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const who = () => (S.settings && S.settings.person_name) || "";
const POSTURE_WORD = { upright: "Upright", low: "Sitting or bending", lying: "Lying down", none: "Not in view" };

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 3200);
}

/* ------------------------------------------------------------------ router */
const VIEWS = ["monitor", "events", "devices", "settings"];
function route() {
  const v = (location.hash.match(/^#\/(\w+)/) || [])[1];
  S.view = VIEWS.includes(v) ? v : "monitor";
  document.body.dataset.view = S.view;
  VIEWS.forEach((name) => ($("view-" + name).hidden = name !== S.view));
  document.querySelectorAll("[data-nav]").forEach((a) => {
    if (a.dataset.nav === S.view) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  if (S.view === "events") loadEvents();
  if (S.view === "settings") loadSettings();
  if (S.view === "monitor") { loadActivity(); requestAnimationFrame(resizeCanvases); }
  if (S.view === "devices") requestAnimationFrame(resizeCanvases);
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);

/* ------------------------------------------------------------------ clock */
function tick() {
  const d = new Date();
  $("clock").textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  $("clock").dateTime = d.toISOString();
}
setInterval(tick, 1000); tick();

/* ------------------------------------------------------------------ socket */
socket.on("connect", () => { S.connected = true; renderBand(); });
socket.on("disconnect", () => { S.connected = false; renderBand(); });
socket.on("status", (s) => {
  S.status = s;
  if (!S.settings || JSON.stringify(S.settings) !== JSON.stringify(s.settings)) {
    S.settings = s.settings;
    syncSoundButton();
  }
  renderTop();
  renderBand();
  renderRecent();
  renderVitalsMeta();
  if (S.view === "devices") renderDevices();
});

/* ================================================================== status band */
function bandState() {
  const s = S.status;
  if (!S.connected) return s ? "offline" : "connecting";
  if (!s) return "connecting";
  const a = s.alert.state;
  if (a === "verifying" || a === "confirmed") return a;
  if (s.coverage === "none" || s.coverage === "thermal_only") return "paused";
  if (s.alert.posture === "lying" && s.alert.lying_for > 3) return "watch";
  return "clear";
}

function renderBand() {
  const s = S.status;
  const state = bandState();
  const band = $("band");
  band.dataset.state = state;
  document.body.dataset.alert = state;
  const name = who();
  let icon = "i-check", title = "", detail = "", side = "", actions = "", progress = null;

  if (state === "connecting") {
    icon = "i-pause"; title = "Connecting";
    detail = "Waiting for the monitoring service on this laptop";
  } else if (state === "offline") {
    icon = "i-unplug"; title = "Dashboard disconnected";
    detail = "Can't reach the monitoring service, so nothing is being watched. If the terminal running it was closed, start it again with python -m dashboard.app.";
  } else if (state === "paused") {
    icon = "i-pause"; title = "Not detecting falls";
    detail = s.coverage === "thermal_only"
      ? "The phone has stopped sending motion data, and falls are detected from its movement. Check that Phyphox is open with remote access on."
      : "No data from the phone or the thermal sensor. Check both on the Devices page.";
    actions = `<a class="btn btn-secondary" href="#/devices">Open Devices</a>`;
  } else if (state === "clear") {
    icon = "i-check"; title = "All clear";
    const al = s.alert;
    if (al.activity === "moving") detail = name ? `${esc(name)} is moving around.` : "Moving around normally.";
    else if (al.activity === "still") {
      const since = al.last_moved ? ` Last movement ${ago(al.last_moved)}.` : "";
      detail = (name ? `${esc(name)} is resting.` : "Resting, not moving.") + since;
    } else detail = "Watching.";
    if (s.coverage === "motion_only") detail += " Thermal view offline, so posture can't be checked.";
    const lf = s.today.last_fall;
    const since = s.now - s.uptime;
    side = `<span>Monitoring since ${hm(since)}</span><span>${lf ? "Last fall " + dayLabel(lf).toLowerCase() + " at " + hm(lf) : "No falls today"}</span>`;
  } else if (state === "watch") {
    const al = s.alert;
    icon = "i-fall"; title = "Lying down";
    detail = `${name ? esc(name) + " has" : "Someone has"} been lying down for ${dur(al.lying_for)} ` +
      (al.activity === "moving" ? "and is moving." : "without moving.") +
      ` If it continues, the fall check starts at ${al.lying_limit} s.`;
    side = `<strong>${Math.max(0, Math.ceil(al.lying_limit - al.lying_for))} s</strong>until the fall check`;
  } else if (state === "verifying") {
    const al = s.alert;
    icon = "i-alert"; title = al.is_test ? "Possible fall (test)" : "Possible fall";
    const how = al.trigger === "lying rule" ? `Lying still since about ${hm(al.started - al.lying_limit)}, no hard impact.`
      : `Impact detected at ${hm(al.started)}.`;
    detail = `${how} ` +
      (al.moving_now ? "Movement seen, checking whether they get up." : "No movement since, checking before alerting.");
    side = `<strong>${Math.ceil(al.seconds_left)} s</strong>until alert`;
    actions = `<button class="btn btn-warn" data-act="cancel">It's a false alarm</button>`;
    progress = 100 * al.seconds_left / al.window;
  } else if (state === "confirmed") {
    const al = s.alert;
    icon = "i-alert"; title = al.is_test ? "Fall detected (test)" : "Fall detected";
    detail = `${esc(s.settings.room_name)} at ${hm(al.started)}. ${esc(al.after_fall || "")}. Please check on ${name ? esc(name) : "them"} now.`;
    side = `<strong>${clockDur(al.confirmed_for)}</strong>waiting for a response`;
    actions = `<button class="btn btn-alarm" data-act="ack">I'm on it</button>
               <button class="btn btn-ghost-light" data-act="cancel">False alarm</button>`;
  }

  $("band-icon").innerHTML = `<use href="#${icon}"/>`;
  $("band-title").textContent = title;
  $("band-detail").innerHTML = detail;
  $("band-side").innerHTML = side;
  if ($("band-actions").dataset.key !== state) {       // don't rebuild buttons every second (keeps focus)
    $("band-actions").innerHTML = actions;
    $("band-actions").dataset.key = state;
  }
  $("band-progress").hidden = progress === null;
  if (progress !== null) $("band-progress-fill").style.width = progress + "%";

  // title, favicon, sound, notification
  const titles = { watch: "Lying down", verifying: "Possible fall", confirmed: "FALL DETECTED", paused: "Not detecting", offline: "Disconnected" };
  document.title = titles[state] ? `${titles[state]} · FallGuard` : "FallGuard";
  setFavicon(state);
  if (state !== S.lastAlertState) {
    if (state === "confirmed") { startAlarm(); notify(title, `${s.settings.room_name}. Please check on them now.`); }
    if (S.lastAlertState === "confirmed") stopAlarm();
    if (state === "verifying" || (S.lastAlertState === "verifying" && state === "clear")) loadActivity();
    S.lastAlertState = state;
  }
  $("nav-count").hidden = state !== "confirmed";
  $("nav-count").textContent = "1";
}

$("band-actions").addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "cancel") { socket.emit("cancel_alert"); toast("Marked as a false alarm"); }
  if (act === "ack") { socket.emit("acknowledge_alert"); stopAlarm(); toast("Response recorded"); }
});

function setFavicon(state) {
  const color = { clear: "%2334C77B", watch: "%23E9A23B", verifying: "%23E9A23B", confirmed: "%23EF4B4F" }[state] || "%237C88A1";
  if (setFavicon.c === color) return;
  setFavicon.c = color;
  $("favicon").href = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230F1729'/%3E%3Cpath d='M6 17h5l2.5-6 4 12 2.5-6H26' fill='none' stroke='${color}' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E`;
}

/* ================================================================== top bar */
function renderTop() {
  const s = S.status;
  $("room-name").textContent = s.settings.room_name;
  const d = new Date();
  const date = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  $("top-sub").innerHTML = who() ? `<span>${esc(who())}</span><span>${date}</span>` : `<span>${date}</span>`;

  const ph = s.sensors.acc, th = s.sensors.thermal;
  setPill("pill-phone", ph.ok ? "ok" : "bad", ph.mock, ph.ok ? "Phone" : "Phone offline");
  const tinfo = th.info || {};
  setPill("pill-thermal", th.ok ? "ok" : th.error ? "bad" : "warn", tinfo.simulated,
    th.ok ? (tinfo.source === "webcam" ? "Thermal (webcam)" : "Thermal") : "Thermal offline");
  const needsAttention = !ph.ok || !th.ok || ph.gravity === false || (ph.ok && !s.sensors.gyr.ok);
  $("nav-warn").hidden = !needsAttention;
}
function setPill(id, state, sim, text) {
  const el = $(id);
  el.dataset.s = state;
  el.dataset.sim = sim ? "1" : "0";
  el.lastChild.textContent = text;
  el.title = sim ? "Simulated data" : "";
}

/* ================================================================== thermal */
const INFERNO = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];
const LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const p = (i / 255) * (INFERNO.length - 1), k = Math.min(INFERNO.length - 2, Math.floor(p)), f = p - k;
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = INFERNO[k][c] + (INFERNO[k + 1][c] - INFERNO[k][c]) * f;
  }
  return lut;
})();
const ROWS = 24, COLS = 32;
const raw = document.createElement("canvas"); raw.width = COLS; raw.height = ROWS;
const rawCtx = raw.getContext("2d");
const img = rawCtx.createImageData(COLS, ROWS);
const thermal = { lo: null, hi: null, last: null };

socket.on("thermal", (m) => {
  thermal.last = m;
  // colour range follows the scene slowly, so the image doesn't flicker
  const lo = m.features.ambient - 1.5, hi = Math.max(m.max, m.features.ambient + 8);
  thermal.lo = thermal.lo === null ? lo : thermal.lo * 0.9 + lo * 0.1;
  thermal.hi = thermal.hi === null ? hi : thermal.hi * 0.9 + hi * 0.1;
  const span = thermal.hi - thermal.lo;
  for (let i = 0; i < m.frame.length; i++) {
    const v = Math.max(0, Math.min(255, ((m.frame[i] - thermal.lo) / span) * 255)) | 0;
    img.data[i * 4] = LUT[v * 3]; img.data[i * 4 + 1] = LUT[v * 3 + 1]; img.data[i * 4 + 2] = LUT[v * 3 + 2]; img.data[i * 4 + 3] = 255;
  }
  rawCtx.putImageData(img, 0, 0);
  if (S.view === "monitor") drawThermal($("thermal"), m.features, true);
  if (S.view === "devices") drawThermal($("mini-thermal"), m.features, false);
  addPosture(m.features.posture);
  if (S.view === "monitor") {
    $("scale-min").textContent = thermal.lo.toFixed(0) + " °C";
    $("scale-max").textContent = thermal.hi.toFixed(0) + " °C";
    $("fact-room").textContent = m.features.ambient.toFixed(1) + " °C";
    $("fact-body").textContent = m.features.present ? m.features.body_temp.toFixed(1) + " °C" : "–";
    $("posture-now").textContent = POSTURE_WORD[m.features.posture];
    $("thermal-empty").hidden = m.features.present;
    $("thermal-empty").textContent = "No one in view";
  }
});

function drawThermal(cv, f, overlay) {
  const ctx = cv.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(raw, 0, 0, cv.width, cv.height);
  if (!overlay || !f.present || !f.bbox) return;
  const sx = cv.width / COLS, sy = cv.height / ROWS;
  const [r, c, h, w] = f.bbox;
  const x = c * sx, y = r * sy, bw = w * sx, bh = h * sy;
  ctx.strokeStyle = "rgba(255,255,255,.85)";
  ctx.lineWidth = 2;
  ctx.setLineDash([]);
  roundRect(ctx, x, y, bw, bh, 6); ctx.stroke();
  const label = POSTURE_WORD[f.posture];
  ctx.font = "600 22px 'Barlow Semi Condensed', sans-serif";
  const tw = ctx.measureText(label).width + 20, th = 32;
  const ly = y - th - 6 < 4 ? y + 6 : y - th - 6;
  ctx.fillStyle = f.posture === "lying" ? "#E9A23B" : "rgba(10,16,32,.86)";
  roundRect(ctx, x, ly, tw, th, 6); ctx.fill();
  ctx.fillStyle = f.posture === "lying" ? "#1A1305" : "#EAF0FA";
  ctx.fillText(label, x + 10, ly + 23);
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

/* posture ribbon: last 120 s in 2 s cells */
const postureLog = [];
function addPosture(p) {
  const now = Date.now() / 1000;
  postureLog.push([now, p]);
  while (postureLog.length && postureLog[0][0] < now - 120) postureLog.shift();
}
function renderRibbon() {
  const now = Date.now() / 1000, cells = 60, out = [];
  for (let i = 0; i < cells; i++) {
    const t0 = now - 120 + i * 2, t1 = t0 + 2, count = {};
    for (const [t, p] of postureLog) if (t >= t0 && t < t1) count[p] = (count[p] || 0) + 1;
    const top = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
    out.push(`<span class="${top ? top[0] : "gap"}"></span>`);
  }
  $("ribbon").innerHTML = out.join("");
}
setInterval(() => { if (S.view === "monitor") renderRibbon(); }, 1000);

/* ================================================================== sweep traces */
class Sweep {
  // bedside-monitor style: a cursor sweeps left to right, old trace is erased just ahead of it
  constructor(canvas, color, { seconds = 12, minRange = 1, lines = 1 } = {}) {
    this.cv = canvas; this.color = color; this.seconds = seconds; this.minRange = minRange;
    this.lines = lines; this.data = []; this.range = minRange; this.markers = [];
    this.lastT = null; this.lastArrive = 0;
  }
  push(ts, vs) {
    for (let i = 0; i < ts.length; i++) this.data.push([ts[i], vs[i]]);
    this.lastT = ts[ts.length - 1];
    this.lastArrive = performance.now();
    const cut = this.lastT - this.seconds - 1;
    while (this.data.length && this.data[0][0] < cut) this.data.shift();
  }
  now() {
    if (this.lastT === null) return null;
    return this.lastT + Math.min(0.25, (performance.now() - this.lastArrive) / 1000);
  }
  peak(sec) {
    const n = this.now(); let m = 0;
    for (const [t, v] of this.data) if (t > n - sec) m = Math.max(m, Math.abs(Array.isArray(v) ? Math.max(...v.map(Math.abs)) : v));
    return m;
  }
  draw() {
    const cv = this.cv, ctx = cv.getContext("2d"), W = cv.width, H = cv.height, dpr = window.devicePixelRatio || 1;
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = "#1E2A44"; ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) { const y = Math.round(H * i / 4) + 0.5; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    ctx.strokeStyle = "#172238";
    for (let i = 1; i < this.seconds; i++) { const x = Math.round(W * i / this.seconds) + 0.5; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    const now = this.now();
    if (now === null) return;
    const target = Math.max(this.minRange, this.peak(this.seconds) * 1.2);
    this.range += (target - this.range) * 0.08;
    const P = this.seconds, cycle = Math.floor(now / P) * P, gap = 0.5;
    const xOf = (t) => ((t % P) / P) * W;
    const yOf = (v) => this.lines === 1 ? H - 3 * dpr - (v / this.range) * (H - 8 * dpr) : H / 2 - (v / this.range) * (H / 2 - 4 * dpr);
    const visible = (t) => t <= now && (t >= cycle || (t >= now - P + gap));
    ctx.lineWidth = 2 * dpr; ctx.lineJoin = "round";
    const colors = Array.isArray(this.color) ? this.color : [this.color];
    colors.forEach((col, k) => {
      ctx.strokeStyle = col; ctx.beginPath();
      let pen = false, prevT = null;
      for (const [t, v] of this.data) {
        if (!visible(t)) { pen = false; continue; }
        const val = this.lines === 1 ? v : v[k];
        const wrapped = prevT !== null && (t >= cycle) !== (prevT >= cycle);
        if (!pen || wrapped) ctx.moveTo(xOf(t), yOf(val)); else ctx.lineTo(xOf(t), yOf(val));
        pen = true; prevT = t;
      }
      ctx.stroke();
    });
    for (const mt of this.markers) {
      if (!visible(mt)) continue;
      const x = Math.round(xOf(mt)) + 0.5;
      ctx.strokeStyle = "#E9A23B"; ctx.lineWidth = 1.5 * dpr; ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); ctx.setLineDash([]);
    }
    const cx = xOf(now);
    ctx.fillStyle = "rgba(234,240,250,.35)"; ctx.fillRect(cx, 0, 1.5 * dpr, H);
  }
}

const traces = {
  motion: new Sweep($("trace-motion"), "#1C9EC1", { minRange: 2 }),
  rotation: new Sweep($("trace-rotation"), "#8C6CF2", { minRange: 1.5 }),
  raw: new Sweep($("raw-acc"), ["#1C9EC1", "#8C6CF2", "#D45A8C"], { minRange: 3, lines: 3, seconds: 8 }),
};

socket.on("imu", (m) => {
  if (m.acc) {
    traces.motion.push(m.acc.t, m.acc.dyn);
    traces.raw.push(m.acc.t, m.acc.xyz);
  }
  if (m.gyr) traces.rotation.push(m.gyr.t, m.gyr.mag);
});

function frame() {
  if (S.view === "monitor") { traces.motion.draw(); traces.rotation.draw(); }
  if (S.view === "devices") traces.raw.draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// numbers update 4x a second (readable, not a blur)
setInterval(() => {
  if (S.view !== "monitor") return;
  for (const k of ["motion", "rotation"]) {
    const t = traces[k];
    const fresh = t.lastT !== null && performance.now() - t.lastArrive < 3000;
    $("val-" + k).textContent = fresh ? t.peak(0.5).toFixed(k === "motion" ? 1 : 2) : "–";
    $("peak-" + k).textContent = fresh ? `peak ${t.peak(12).toFixed(1)} in 12 s` : "no data";
  }
}, 250);

function renderVitalsMeta() {
  const a = S.status.alert;
  const el = $("activity");
  el.dataset.a = a.activity;
  el.textContent = { moving: "Moving", still: "Still", unknown: "No phone data" }[a.activity];
  // mark the impact on the motion trace once
  if (a.state === "verifying" && a.started && !traces.motion.markers.includes(a.started)) {
    traces.motion.markers.push(a.started);
    traces.motion.markers = traces.motion.markers.slice(-3);
  }
  const th = S.status.sensors.thermal;
  $("fact-fps").textContent = th.ok ? th.fps.toFixed(1) + " fps" : "–";
  const src = (th.info && th.info.source) || th.source;
  const badge = $("thermal-badge");
  badge.textContent = { webcam: "Simulated from webcam", synthetic: "Synthetic test pattern", mlx90640: "MLX90640" }[src] || src;
  badge.dataset.sim = src === "mlx90640" ? "0" : "1";
  if (!th.ok) {
    $("thermal-empty").hidden = false;
    $("thermal-empty").textContent = th.error ? "Thermal sensor not available. See Devices." : "Waiting for the thermal sensor";
  }
}

/* canvases need real pixel sizes */
function resizeCanvases() {
  const dpr = window.devicePixelRatio || 1;
  for (const cv of document.querySelectorAll(".strip-canvas, .raw-canvas, #timeline-canvas")) {
    const r = cv.getBoundingClientRect();
    if (!r.width) continue;
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  }
  drawTimeline();
}
const ro = new ResizeObserver(() => { clearTimeout(resizeCanvases.t); resizeCanvases.t = setTimeout(resizeCanvases, 60); });
document.querySelectorAll(".strip, .raw-canvas, .timeline").forEach((el) => ro.observe(el));

/* ================================================================== today timeline */
const TL = { activity: null, events: [] };
async function loadActivity() {
  try {
    const [act, ev] = await Promise.all([fetch("/api/activity").then((r) => r.json()), fetch("/api/events?kind=all").then((r) => r.json())]);
    TL.activity = act;
    TL.events = ev.filter((e) => e.ts >= act.start);
    drawTimeline();
    summariseToday();
  } catch (e) { /* server restarting, next refresh will retry */ }
}
setInterval(() => { if (S.view === "monitor") loadActivity(); }, 60000);

function activityWord(level) {
  if (level === undefined) return "no data";
  if (level < 0.15) return "still";
  if (level < 0.6) return "light movement";
  return "active";
}

function drawTimeline() {
  const cv = $("timeline-canvas");
  if (!cv.width || !TL.activity) return;
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height, dpr = window.devicePixelRatio || 1;
  const axis = 22 * dpr, top = 18 * dpr, plotH = H - axis - top;
  ctx.clearRect(0, 0, W, H);
  ctx.font = `500 ${12 * dpr}px Barlow, sans-serif`;
  ctx.textBaseline = "top";
  const step = W / dpr < 600 ? 6 : 3;
  for (let h = 0; h <= 24; h += step) {
    const x = Math.round((h / 24) * (W - 1)) + 0.5;
    ctx.strokeStyle = "#1E2A44"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, H - axis); ctx.stroke();
    if (h < 24) { ctx.fillStyle = "#74819B"; ctx.fillText(`${pad(h)}:00`, x + 4 * dpr, H - axis + 6 * dpr); }
  }
  // 5-minute bins: tall teal bar = movement, short grey tick = monitored but still, nothing = not monitored
  const bins = new Map();
  for (const [m, level] of TL.activity.minutes) {
    const b = Math.floor(m / 5), cur = bins.get(b) || [0, 0];
    bins.set(b, [cur[0] + level, cur[1] + 1]);
  }
  const binW = W / 288, barW = Math.max(1, binW - 1.5 * dpr);
  for (const [b, [sum, n]] of bins) {
    const level = sum / n, x = b * binW;
    if (level < 0.15) { ctx.fillStyle = "#3A4766"; ctx.fillRect(x, top + plotH - 3 * dpr, barW, 3 * dpr); continue; }
    const h = Math.max(4 * dpr, Math.min(1, Math.sqrt(level / 1.5)) * plotH);
    ctx.fillStyle = "#1C9EC1";
    ctx.fillRect(x, top + plotH - h, barW, h);
  }
  const nowMin = (Date.now() / 1000 - TL.activity.start) / 60;
  const nx = (nowMin / 1440) * W;
  ctx.fillStyle = "rgba(234,240,250,.06)"; ctx.fillRect(nx, top, W - nx, plotH);
  ctx.fillStyle = "#EAF0FA"; ctx.fillRect(nx - dpr / 2, top - 6 * dpr, 1.5 * dpr, plotH + 6 * dpr);
  ctx.fillText("now", Math.min(nx + 4 * dpr, W - 30 * dpr), top - 16 * dpr);
  for (const e of TL.events) {
    const x = ((e.ts - TL.activity.start) / 60 / 1440) * W, y = top + 2 * dpr, r = 5 * dpr;
    const kind = eventKind(e);
    ctx.fillStyle = { crit: "#EF4B4F", ok: "#34C77B", warn: "#E9A23B", test: "#7EA6FF" }[kind.tone];
    ctx.beginPath();
    if (kind.tone === "crit") { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); }
    else ctx.arc(x, y, r * 0.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(x - dpr / 2, y, dpr, plotH - 2 * dpr);
  }
}

$("timeline-canvas").addEventListener("mousemove", (e) => {
  if (!TL.activity) return;
  const r = e.currentTarget.getBoundingClientRect();
  const bin = Math.floor(((e.clientX - r.left) / r.width) * 288);
  const inBin = TL.activity.minutes.filter(([m]) => Math.floor(m / 5) === bin);
  const level = inBin.length ? inBin.reduce((a, [, l]) => a + l, 0) / inBin.length : undefined;
  const tip = $("tl-tip");
  const t = TL.activity.start + bin * 300;
  const evs = TL.events.filter((ev) => ev.ts >= t && ev.ts < t + 300).map((ev) => eventKind(ev).title);
  tip.innerHTML = `<b>${hm(t)}–${hm(t + 300)}</b>&emsp;${level === undefined ? "not monitored" : activityWord(level)}${evs.length ? "<br>" + esc(evs.join(", ")) : ""}`;
  tip.style.left = Math.min(Math.max(e.clientX - r.left, 60), r.width - 60) + "px";
  tip.hidden = false;
});
$("timeline-canvas").addEventListener("mouseleave", () => ($("tl-tip").hidden = true));

function summariseToday() {
  const mins = TL.activity.minutes;
  const active = mins.filter(([, l]) => l >= 0.15).length;
  const real = TL.events.filter((e) => e.detector !== "test");
  const falls = real.filter((e) => e.status === "confirmed" || e.status === "acknowledged").length;
  const fa = real.filter((e) => e.status === "recovered" || e.status === "cancelled").length;
  const parts = [
    falls === 0 ? "No falls" : falls === 1 ? "1 fall" : `${falls} falls`,
    fa === 1 ? "1 false alarm" : `${fa} false alarms`,
  ];
  $("today-summary").textContent = mins.length
    ? `${parts.join(", ")}. Moving for ${dur(active * 60)} of ${dur(mins.length * 60)} monitored.`
    : `${parts.join(", ")}. Activity appears here minute by minute.`;
}

/* ================================================================== events */
function eventKind(e) {
  if (e.detector === "test") return { tone: "test", icon: "i-bell", title: "Test alert" };
  switch (e.status) {
    case "verifying": return { tone: "warn", icon: "i-alert", title: "Possible fall, checking" };
    case "confirmed": return { tone: "crit", icon: "i-fall", title: "Fall, waiting for response" };
    case "acknowledged": return { tone: "crit", icon: "i-fall", title: "Fall, responded" };
    case "recovered": return { tone: "ok", icon: "i-person", title: "Got up by themselves" };
    case "cancelled": return { tone: "ok", icon: "i-check", title: "False alarm" };
    case "interrupted": return { tone: "warn", icon: "i-unplug", title: "Alert interrupted" };
  }
  return { tone: "warn", icon: "i-alert", title: e.status };
}
const response = (e) => (e.resolved_ts && (e.status === "acknowledged" || e.status === "cancelled")) ? dur(e.resolved_ts - e.ts) : "";
function eventDetail(e) {
  const posture = e.posture && e.posture !== "none" ? POSTURE_WORD[e.posture].toLowerCase() : "";
  switch (e.status) {
    case "verifying": return "Watching for movement";
    case "interrupted": return "Monitoring was stopped before anyone responded";
    case "recovered": return "Moved again before the alert was sent";
    case "cancelled": return `Cancelled by caregiver after ${response(e)}`;
    case "confirmed": return [e.after_fall, posture].filter(Boolean).join(", ") + ". Waiting for someone to respond";
    case "acknowledged": return [e.after_fall, posture].filter(Boolean).join(", ") + `. Responded in ${response(e)}`;
  }
  return e.after_fall || "";
}

function renderRecent() {
  const list = S.status.recent;
  const key = JSON.stringify(list.map((e) => [e.id, e.status]));
  if (key === S.recentKey) return;
  const first = S.recentKey === "";
  S.recentKey = key;
  if (!first && S.view === "events") loadEvents();
  if (!first) loadActivity();
  $("recent-list").innerHTML = list.length ? list.map((e) => {
    const k = eventKind(e);
    return `<li data-tone="${k.tone}">
      <span class="ev-time">${hm(e.ts)}</span>
      <span class="ev-icon"><svg><use href="#${k.icon}"/></svg></span>
      <span class="ev-main"><b>${k.title}</b><span>${esc(eventDetail(e))}</span></span>
      <span class="ev-meta">${dayLabel(e.ts) === "Today" ? "" : dayLabel(e.ts)}</span>
    </li>`;
  }).join("") : `<li class="empty-row"><span class="empty">Nothing yet. Possible falls, false alarms and tests will be listed here.</span></li>`;
}

const HOW = { "impact rule": "Detected by impact", "lying rule": "Lying still too long", test: "Sent from Settings" };
async function loadEvents() {
  const rows = await fetch(`/api/events?kind=${S.eventFilter}`).then((r) => r.json()).catch(() => []);
  $("events-body").innerHTML = rows.length ? rows.map((e) => {
    const k = eventKind(e);
    return `<tr>
      <td class="when"><b>${hms(e.ts)}</b><span>${dayLabel(e.ts)}, ${esc(e.room)}</span></td>
      <td><span class="tag" data-tone="${k.tone}">${k.title}</span><span class="sub block">${HOW[e.detector] || ""}</span></td>
      <td>${esc(e.status === "interrupted" ? "Monitoring stopped mid-alert" : e.after_fall || "–")}</td>
      <td>${e.posture ? POSTURE_WORD[e.posture] || esc(e.posture) : "–"}</td>
      <td class="num">${e.peak_accel ? e.peak_accel.toFixed(1) + " m/s²" : "–"}</td>
      <td class="num">${response(e) || "–"}</td></tr>`;
  }).join("") : `<tr><td colspan="6" class="empty">No events match this filter.</td></tr>`;
}
$("event-filter").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  S.eventFilter = b.dataset.kind;
  $("event-filter").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
  loadEvents();
});

/* ================================================================== devices */
function facts(id, rows) {
  $(id).innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
}
function hint(id, html) {
  $(id).hidden = !html;
  if (html) $(id).innerHTML = html;
}
function renderDevices() {
  const s = S.status, ph = s.sensors.acc, gy = s.sensors.gyr, th = s.sensors.thermal, info = th.info || {};

  const phState = $("dev-phone-state");
  phState.className = "dev-state " + (ph.ok ? (gy.ok ? "ok" : "warn") : "bad");
  phState.textContent = ph.ok ? (ph.mock ? "Simulated phone" : "Streaming") : "No data";
  facts("dev-phone-facts", [
    ["Accelerometer", ph.ok ? `${ph.rate.toFixed(0)} samples/s` : "–"],
    ["Gyroscope", gy.ok ? `${gy.rate.toFixed(0)} samples/s` : "not received"],
    ["Gravity included", ph.gravity === null ? "–" : ph.gravity ? "Yes" : "No"],
    ["Last sample", ago(ph.last)],
    ["Address", ph.mock ? "simulated (MOCK_IMU=1)" : esc(ph.url)],
  ]);
  let h = "";
  if (!ph.ok) h = `<b>No data from the phone.</b> Check that Phyphox is open with <b>Remote access</b> on, that the phone and laptop are on the same Wi-Fi, and that <code>PHONE_URL</code> in config.py matches the address Phyphox shows (now ${esc(ph.url)}).`;
  else if (!gy.ok) h = `<b>No gyroscope data.</b> Rotation is part of the model's input. In Phyphox, create a simple experiment with both <b>Accelerometer</b> and <b>Gyroscope</b>, then turn on remote access for that one.`;
  else if (ph.gravity === false) h = `<b>Acceleration without gravity.</b> Live detection still works, but the training data should include gravity (it shows orientation when someone ends up on the floor). Use the plain <b>Accelerometer</b> sensor, not linear acceleration.`;
  hint("dev-phone-hint", h);

  $("dev-thermal-title").textContent = info.label || "Thermal sensor";
  const tState = $("dev-thermal-state");
  tState.className = "dev-state " + (th.ok ? (info.simulated ? "warn" : "ok") : "bad");
  tState.textContent = th.ok ? (info.simulated ? "Running, simulated" : "Streaming") : "Not available";
  const f = th.features || {};
  facts("dev-thermal-facts", [
    ["Frame rate", th.ok ? `${th.fps.toFixed(1)} fps` : "–"],
    ["Method", esc(info.mode || "–")],
    ["Room temperature", f.ambient ? `${f.ambient} °C` : "–"],
    ["Person", f.present ? `${POSTURE_WORD[f.posture]}, ${f.area} warm cells` : "not in view"],
  ]);
  let t = "";
  if (th.error) t = `<b>${esc(th.error)}</b>` + (info.source === "webcam" || !info.source ? " Close other apps that use the webcam (Zoom, Teams, Camera), then wait a few seconds." : "");
  else if (info.calibrating) t = "<b>Learning the empty room.</b> Step out of the webcam's view for a few seconds.";
  else if (info.source === "webcam") t = "Simulated from the webcam until the MLX90640 arrives. Each webcam image is used to find the body and then discarded. Only the 32×24 heat map is shown or recorded.";
  hint("dev-thermal-hint", t);
  $("dev-thermal-hint").classList.toggle("hint-quiet", !th.error && !info.calibrating);
  $("recal-btn").hidden = !info.can_recalibrate;

  facts("dev-laptop-facts", [
    ["Running for", dur(s.uptime)],
    ["Detector", esc(s.detector)],
    ["Trained model", s.model_ready ? "model.tflite found" : "not trained yet"],
    ["Wait before alerting", `${s.settings.verification_sec} s`],
    ["Sensitivity", s.settings.sensitivity[0].toUpperCase() + s.settings.sensitivity.slice(1)],
    ["Dashboard", esc(location.host)],
  ]);
}
$("recal-btn").addEventListener("click", async () => {
  await fetch("/api/recalibrate", { method: "POST" });
  toast("Step out of view. Learning the empty room.");
});

/* ================================================================== settings */
const form = $("settings-form");
function loadSettings() {
  fetch("/api/settings").then((r) => r.json()).then((st) => {
    form.room_name.value = st.room_name;
    form.person_name.value = st.person_name;
    form.verification_sec.value = st.verification_sec;
    $("verify-out").textContent = st.verification_sec + " s";
    form.querySelector(`[name=sensitivity][value=${st.sensitivity}]`).checked = true;
    form.sound.checked = !!st.sound;
    $("save-state").textContent = "";
    form.querySelectorAll("[data-err]").forEach((e) => (e.textContent = ""));
    renderNotifyState();
  });
}
form.verification_sec.addEventListener("input", () => ($("verify-out").textContent = form.verification_sec.value + " s"));
// settings save themselves: text fields after a short pause, everything else at once
async function saveSettings() {
  const body = {
    room_name: form.room_name.value, person_name: form.person_name.value,
    verification_sec: Number(form.verification_sec.value),
    sensitivity: form.querySelector("[name=sensitivity]:checked").value, sound: form.sound.checked,
  };
  form.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  $("save-state").textContent = "Saving";
  const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) {
    for (const [k, msg] of Object.entries(data.errors || {})) { const el = form.querySelector(`[data-err=${k}]`); if (el) el.textContent = msg; }
    $("save-state").textContent = "Not saved, fix the field marked below";
    return;
  }
  S.settings = data;
  if (data.sound) unlockAudio();
  syncSoundButton();
  $("save-state").textContent = "All changes saved";
}
let saveTimer = null;
form.addEventListener("input", (e) => {
  clearTimeout(saveTimer);
  const typing = e.target.name === "room_name" || e.target.name === "person_name";
  $("save-state").textContent = "Saving";
  saveTimer = setTimeout(saveSettings, typing ? 700 : 150);
});
form.addEventListener("submit", (e) => { e.preventDefault(); saveSettings(); });
$("test-sound").addEventListener("click", () => { unlockAudio(); chime(); });
$("test-alert").addEventListener("click", () => {
  socket.emit("simulate_fall");
  location.hash = "#/monitor";
  toast("Test alert started");
});

/* ================================================================== sound + notifications */
let audio = null, alarmTimer = null;
function unlockAudio() {
  if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state === "suspended") audio.resume();
  S.soundUnlocked = true;
  syncSoundButton();
}
function chime() {
  if (!audio) return;
  const t0 = audio.currentTime;
  [[880, 0], [660, 0.28], [880, 0.56], [660, 0.84]].forEach(([f, dt]) => {
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = "triangle"; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t0 + dt);
    g.gain.exponentialRampToValueAtTime(0.35, t0 + dt + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.25);
    o.connect(g).connect(audio.destination); o.start(t0 + dt); o.stop(t0 + dt + 0.27);
  });
}
function startAlarm() {
  stopAlarm();
  if (!S.settings?.sound || !S.soundUnlocked) return;
  chime();
  alarmTimer = setInterval(chime, 3500);
}
function stopAlarm() { clearInterval(alarmTimer); alarmTimer = null; }

function syncSoundButton() {
  const btn = $("sound-btn"), on = !!S.settings?.sound;
  const live = on && S.soundUnlocked;
  btn.setAttribute("aria-pressed", live);
  btn.innerHTML = `<svg><use href="#${on ? "i-bell" : "i-bell-off"}"/></svg><span class="sr">Alert sound</span>`;
  btn.title = live ? "Alert sound is on" : on ? "Click once to allow the alert sound in this browser" : "Alert sound is off";
  btn.style.borderColor = on && !S.soundUnlocked ? "var(--warn)" : "";
}
$("sound-btn").addEventListener("click", async () => {
  const on = !!S.settings?.sound;
  if (on && !S.soundUnlocked) { unlockAudio(); chime(); toast("Alert sound is on"); return; }
  const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sound: !on }) });
  S.settings = await r.json();
  if (S.settings.sound) { unlockAudio(); chime(); }
  else stopAlarm();
  syncSoundButton();
  toast(S.settings.sound ? "Alert sound is on" : "Alert sound is off");
});
// any first click on the page counts as permission to play sound later
document.addEventListener("pointerdown", () => { if (S.settings?.sound && !S.soundUnlocked) unlockAudio(); }, { once: true });

function notify(title, body) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try { new Notification(title, { body, requireInteraction: true, tag: "fallguard" }); } catch (e) { /* ignore */ }
}
function renderNotifyState() {
  const el = $("notify-state"), btn = $("notify-btn");
  if (!("Notification" in window)) { el.textContent = "This browser doesn't support desktop notifications."; btn.hidden = true; return; }
  const p = Notification.permission;
  btn.hidden = p === "granted";
  el.textContent = p === "granted" ? "Desktop notifications are on. A confirmed fall shows a notification even if this tab is in the background."
    : p === "denied" ? "Notifications are blocked for this page. Allow them in the browser's site settings."
    : "Get a desktop notification for a confirmed fall, even when this tab is in the background.";
}
$("notify-btn").addEventListener("click", async () => { await Notification.requestPermission(); renderNotifyState(); });

/* ------------------------------------------------------------------ start */
route();
setTimeout(resizeCanvases, 50);
document.fonts?.ready.then(resizeCanvases);
