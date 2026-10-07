// FallGuard dashboard client.
// Socket events from dashboard/app.py:
//   status  (1/s)   sensor health, alert, activity, recording, latest events
//   thermal (~8/s)  32x24 frame + posture features + movement trail
//   imu     (~10/s) phone samples: motion, rotation, raw axes
"use strict";

const $ = (id) => document.getElementById(id);
const socket = io();
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const S = {
  status: null, connected: false, view: "monitor", settings: null,
  soundUnlocked: false, lastState: null, recentKey: "", eventFilter: "all",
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
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
const clockDur = (sec) => { sec = Math.max(0, Math.floor(sec)); return `${Math.floor(sec / 60)}:${pad(sec % 60)}`; };
const ago = (t) => { if (!t) return "never"; const d = Date.now() / 1000 - t; return d < 5 ? "just now" : dur(d) + " ago"; };
function dayLabel(t) {
  const d = new Date(t * 1000), today = new Date(), y = new Date();
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const who = () => (S.settings && S.settings.person_name) || "";
const use = (id) => `<use href="#${id}"/>`;
const POSTURE_WORD = { upright: "Upright", low: "Sitting or bending", lying: "Lying down", none: "Not in view" };
const ACT_WORD = { standing: "Standing", walking: "Walking", sitting: "Sitting", bending: "Bending", lying: "Lying down", away: "Not in view" };

function toast(msg) {
  const el = $("toast");
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 3200);
}
async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `request failed (${r.status})`);
  return data;
}

/* ------------------------------------------------------------------ theme */
// colours for canvases come from the CSS tokens, so both themes stay in sync
const C = {};
function readTheme() {
  const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
  Object.assign(C, {
    ink: v("--ink"), inkHex: v("--ink"), bg: v("--bg"), ink2: v("--ink-2"), ink3: v("--ink-3"), ink4: v("--ink-4"),
    grid: v("--line"), grid2: v("--line"), line2: v("--line-2"), label: v("--ink-3"), empty: v("--ink-4"),
    t1: v("--t1"), t2: v("--t2"), t3: v("--t3"), ember: v("--ember"), tagBg: v("--tag-bg"),
    ok: v("--ok"), safe: v("--ok"), warn: v("--watch"), watch: v("--watch"), crit: v("--crit"), info: v("--info"),
    act: { standing: v("--a-standing"), walking: v("--a-walking"), sitting: v("--a-sitting"), bending: v("--a-bending"), lying: v("--a-lying") },
  });
  C.trace = S.lastState === "verifying" ? C.watch : C.ember; C.trace2 = C.info;
}
const THEME_ICON = { auto: "i-auto", light: "i-sun", dark: "i-moon" };
const THEME_NEXT = { auto: "light", light: "dark", dark: "auto" };
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
function applyTheme(pref) {
  const dark = pref === "dark" || (pref === "auto" && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.pref = pref;
  $("theme-btn").innerHTML = `<svg>${use(THEME_ICON[pref])}</svg><span class="sr">Change theme</span>`;
  $("theme-btn").title = { auto: "Theme follows your system", light: "Light theme", dark: "Dark theme" }[pref];
  readTheme();
  sizePerimeter();
  drawTimeline();
  redrawThermal();
}
const themePref = () => document.documentElement.dataset.pref || "auto";
$("theme-btn").addEventListener("click", () => {
  const next = THEME_NEXT[themePref()];
  try { localStorage.setItem("fg-theme", next); } catch (e) { /* private mode */ }
  applyTheme(next);
  toast({ auto: "Theme follows your system", light: "Light theme", dark: "Dark theme" }[next]);
});
darkQuery.addEventListener("change", () => { if (themePref() === "auto") applyTheme("auto"); });

/* ------------------------------------------------------------------ router */
const VIEWS = ["monitor", "events", "record", "devices", "settings"];
function route() {
  const v = (location.hash.match(/^#\/(\w+)/) || [])[1];
  const next = VIEWS.includes(v) ? v : "monitor";
  if (document.startViewTransition && !reduceMotion && S.routed && next !== S.view) document.startViewTransition(() => showView(next));
  else showView(next);
  S.routed = true;
}
function showView(next) {
  S.view = next;
  document.body.dataset.view = S.view;
  VIEWS.forEach((name) => ($("view-" + name).hidden = name !== S.view));
  document.querySelectorAll("[data-nav]").forEach((a) => {
    if (a.dataset.nav === S.view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  if (S.view === "events") loadEvents();
  if (S.view === "settings") loadSettings();
  if (S.view === "record") loadRecord();
  if (S.view === "monitor") loadActivity();
  if (S.status) renderStatus();
  requestAnimationFrame(resizeCanvases);
  if (S.view === "monitor") replayReveal();
  scrollTo(0, 0);
}
addEventListener("hashchange", route);

function tickClock() {
  const d = new Date(), h = d.getHours();
  $("clock").textContent = `${pad(h)}:${pad(d.getMinutes())}`;
  $("clock").dateTime = d.toISOString();
  const part = h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  $("greeting").textContent = `${part} · ${d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}`;
}
setInterval(tickClock, 1000); tickClock();

/* ------------------------------------------------------------------ socket */
socket.on("connect", () => { S.connected = true; renderStatus(); });
socket.on("disconnect", () => { S.connected = false; renderStatus(); });
socket.on("status", (s) => {
  S.status = s;
  if (!S.settings || JSON.stringify(S.settings) !== JSON.stringify(s.settings)) { S.settings = s.settings; syncSound(); }
  renderStatus();
  renderTop();
  renderRecent();
  renderActivity();
  renderCamMeta();
  if (S.view === "devices") renderDevices();
  if (S.view === "record") renderStudioLive();
});

/* ================================================================== status: hero, banner, sheet */
function currentState() {
  const s = S.status;
  if (!S.connected) return s ? "offline" : "connecting";
  if (!s) return "connecting";
  const a = s.alert.state;
  if (a === "verifying" || a === "confirmed") return a;
  if (s.recording && s.recording.active) return "recording";
  if (s.coverage === "none" || s.coverage === "thermal_only") return "paused";
  if (s.alert.posture === "lying" && s.alert.lying_for > 3) return "watch";
  return "clear";
}

// everything the hero, banner and sheet need, worked out once
function describe(state) {
  const s = S.status, name = who(), them = name ? esc(name) : "them";
  const d = { icon: "i-check", kicker: "", title: "", detail: "", short: "", count: null, actions: "" };
  if (state === "connecting") {
    Object.assign(d, { icon: "i-pause", kicker: "Connecting", title: "One moment", detail: "Waiting for the monitoring service on this laptop." });
  } else if (state === "offline") {
    Object.assign(d, { icon: "i-unplug", kicker: "Offline", title: "Disconnected",
      detail: "Can't reach the monitoring service, so nothing is being watched. If its terminal was closed, start it again with <code>python -m dashboard.app</code>." });
    d.short = "Nothing is being watched until the service is running again.";
  } else if (state === "paused") {
    const why = s.sensors.acc.problem ? ` ${esc(s.sensors.acc.problem)}` : " Check that Phyphox is open with remote access on.";
    const partial = s.coverage === "thermal_only";
    Object.assign(d, { icon: "i-pause", kicker: "Paused", title: partial ? "Partly watching" : "Not watching",
      detail: partial ? `No motion from the phone, so impacts can't be detected. The camera still checks for falls to the floor.${why}` : `No data from the phone or the thermal sensor.${why}`,
      short: partial ? "No phone data. Only falls to the floor can be seen." : "No data from either sensor.",
      actions: `<a class="btn btn-quiet" href="#/devices">Open Devices</a>` });
  } else if (state === "recording") {
    const r = s.recording;
    Object.assign(d, { icon: "i-record", kicker: "Fall alerts paused", title: "Recording",
      detail: `Recording “${esc(recordName(r.label))}” for training. Alerts come back as soon as it stops.`,
      short: `“${esc(recordName(r.label))}”. Alerts are paused until it stops.`,
      count: { num: r.elapsed.toFixed(1), label: "seconds recorded" },
      actions: S.view === "record" ? "" : `<a class="btn btn-quiet" href="#/record">Open recorder</a>` });
  } else if (state === "clear") {
    const act = s.activity.label, subject = name ? esc(name) : "Someone";
    let detail = act === "away" ? "No one in view right now." : act === "lying" ? `${subject} is lying down.` : `${subject} is ${act}.`;
    if (s.alert.activity === "still" && s.alert.last_moved && ["sitting", "lying", "standing"].includes(act)) detail += ` Phone last moved ${ago(s.alert.last_moved)}.`;
    if (s.coverage === "motion_only") detail += " The thermal view is offline, so posture can't be checked.";
    Object.assign(d, { icon: "i-check", kicker: s.coverage === "motion_only" ? "Watching with the phone only" : "Watching with camera and phone", title: "All clear", detail });
  } else if (state === "watch") {
    const al = s.alert, left = Math.max(0, Math.ceil(al.lying_limit - al.lying_for));
    Object.assign(d, { icon: "i-fall", kicker: "Keeping an eye on it", title: "Lying down",
      detail: `${name ? esc(name) + " has" : "Someone has"} been lying down for ${dur(al.lying_for)} ${al.activity === "moving" ? "and is moving" : "without moving"}. If it goes on, the fall check starts automatically.`,
      short: `For ${dur(al.lying_for)}. The fall check starts in ${left} s.`,
      count: { num: left, label: "seconds until the fall check", progress: 100 * left / al.lying_limit } });
  } else if (state === "verifying") {
    const al = s.alert, left = Math.ceil(al.seconds_left);
    const how = al.trigger === "lying rule" ? "Lying still with no hard impact." : al.trigger === "posture drop" ? `Went from upright to lying at ${hm(al.started)}.` : `Impact detected at ${hm(al.started)}.`;
    Object.assign(d, { icon: "i-alert", kicker: al.is_test ? "Checking · test" : "Checking", title: "Possible fall",
      detail: `${how} ${al.moving_now ? "Movement seen, checking whether they get up." : "No movement since. Checking before alerting."}`,
      short: `${how} Alert in ${left} s unless they get up.`,
      count: { num: left, label: "seconds until the alert", progress: 100 * al.seconds_left / al.window },
      actions: `<button class="btn btn-watch" data-act="cancel">It's a false alarm</button>` });
  } else if (state === "confirmed") {
    const al = s.alert;
    Object.assign(d, { icon: "i-alert", kicker: al.is_test ? "Alert · test" : "Alert", title: "Fall detected",
      detail: `${esc(s.settings.room_name)} at ${hm(al.started)}. ${esc(al.after_fall || "")}. Please check on ${them} now.`,
      short: `${esc(s.settings.room_name)} at ${hm(al.started)}. Waiting ${clockDur(al.confirmed_for)} for a response.`,
      count: { num: clockDur(al.confirmed_for), label: "waiting for a response" },
      actions: `<button class="btn btn-crit" data-act="ack">I'm on it</button><button class="btn btn-quiet" data-act="cancel">False alarm</button>` });
  }
  return d;
}

// rolling digits: only the characters that changed slide in
function setTicker(el, text) {
  text = String(text);
  const old = el.dataset.v || "";
  if (old === text) return;
  el.dataset.v = text;
  const prev = old.padStart(text.length).slice(-text.length);
  el.innerHTML = [...text].map((ch, i) => `<span class="d${/\d/.test(ch) ? " n" : ""}${!reduceMotion && old && prev[i] !== ch ? " roll" : ""}"><span>${ch}</span></span>`).join("");
  el.setAttribute("aria-label", text);
}

function renderStatus() {
  const state = currentState(), s = S.status, d = describe(state);
  document.body.dataset.alert = state;
  $("stage").dataset.state = state;
  sizePerimeter();
  const trace = state === "verifying" ? C.watch : C.ember;
  if (C.trace !== trace) C.trace = trace;

  // hero
  const hero = $("hero");
  hero.dataset.state = state;
  if ($("hero-icon").dataset.icon !== d.icon) { $("hero-icon").innerHTML = use(d.icon); $("hero-icon").dataset.icon = d.icon; }
  $("hero-kicker").textContent = d.kicker;
  if ($("hero-title").textContent !== d.title) {
    $("hero-title").textContent = d.title;
    $("hero-title").animate?.([{ opacity: 0, transform: "translateY(8px)", filter: "blur(6px)" }, { opacity: 1, transform: "none", filter: "blur(0)" }], { duration: reduceMotion ? 0 : 420, easing: "cubic-bezier(.23,1,.32,1)" });
  }
  $("hero-detail").innerHTML = d.detail;
  $("hero-countdown").hidden = !d.count;
  if (d.count) {
    setTicker($("hero-count"), d.count.num);
    $("hero-count-label").textContent = d.count.label;
    $("hero-progress").parentElement.hidden = d.count.progress === undefined;
    if (d.count.progress !== undefined) $("hero-progress").style.width = d.count.progress + "%";
  }
  $("stage").style.setProperty("--drain", d.count && d.count.progress !== undefined ? d.count.progress : state === "confirmed" ? 100 : 0);
  const actKey = state + (S.view === "record");
  if ($("hero-actions").dataset.key !== actKey) { $("hero-actions").innerHTML = d.actions; $("hero-actions").dataset.key = actKey; }
  if (s) {
    $("fact-falls").textContent = s.today.falls;
    $("fact-fa").textContent = s.today.false_alarms;
    $("fact-since").textContent = hm(s.now - s.uptime);
  }

  // banner on the other pages
  const showBanner = S.view !== "monitor" && !["clear", "connecting"].includes(state) && !(state === "recording" && S.view === "record");
  $("banner").hidden = !showBanner;
  if (showBanner) {
    $("banner").dataset.state = state;
    $("banner-icon").innerHTML = use(d.icon);
    $("banner-title").textContent = d.title;
    $("banner-detail").innerHTML = d.short || d.detail;
    $("banner-side").innerHTML = d.count ? `<strong>${d.count.num}</strong>${d.count.label}` : "";
    $("banner-progress").hidden = !d.count || d.count.progress === undefined;
    if (d.count && d.count.progress !== undefined) $("banner-progress").style.width = d.count.progress + "%";
    $("banner-go").hidden = state === "paused" && S.view === "devices";
    $("banner-go").textContent = state === "paused" ? "Devices" : "Open";
    $("banner-go").href = state === "paused" ? "#/devices" : "#/monitor";
  }

  // full-screen sheet for a confirmed fall, on every page
  renderSheet(state, d);

  const titles = { watch: "Lying down", verifying: "Possible fall", confirmed: "FALL DETECTED", paused: "Not watching", offline: "Disconnected", recording: "Recording" };
  document.title = titles[state] ? `${titles[state]} · FallGuard` : "FallGuard";
  setFavicon(state);
  if (state !== S.lastState) {
    if (state === "confirmed") { startAlarm(); notify(d.title, `${s.settings.room_name}. Please check on them now.`); }
    if (S.lastState === "confirmed") stopAlarm();
    if (["verifying", "confirmed"].includes(S.lastState) || state === "verifying") loadActivity();
    if (state === "verifying" && s.alert.started && !traces.motion.markers.includes(s.alert.started)) traces.motion.markers = [...traces.motion.markers, s.alert.started].slice(-3);
    S.lastState = state;
  }
  $("nav-count").hidden = state !== "confirmed";
  $("nav-rec").hidden = state !== "recording";
}

function renderSheet(state, d) {
  const sheet = $("sheet"), open = state === "confirmed";
  const wasOpen = !sheet.hidden;
  sheet.hidden = !open;
  if (!open) return;
  const al = S.status.alert;
  $("sheet-kicker").textContent = `${S.settings.room_name} · ${hm(al.started)}${al.is_test ? " · test" : ""}`;
  $("sheet-title").textContent = d.title;
  $("sheet-detail").textContent = `${al.after_fall || "No movement after the fall"}. Please check on ${who() || "them"} now.`;
  $("sheet-timer").textContent = clockDur(al.confirmed_for);
  $("sheet-note").textContent = !S.settings.sound ? "The alert sound is off. You can turn it on in Settings."
    : S.soundUnlocked ? "The alert sound repeats until someone responds." : "Click anywhere on this page to allow the alert sound.";
  if (!wasOpen) { $("sheet-ack").focus(); requestAnimationFrame(() => startFallReplay(al.started)); }
}
function respond(act) {
  if (act === "cancel") { socket.emit("cancel_alert"); toast("Marked as a false alarm"); }
  if (act === "ack") { socket.emit("acknowledge_alert"); toast("Response recorded"); }
  stopAlarm();
  $("sheet").hidden = true;
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-act]");
  if (a && (a.closest("#hero-actions") || a.closest("#banner"))) respond(a.dataset.act);
});
$("sheet-ack").addEventListener("click", () => respond("ack"));
$("sheet-cancel").addEventListener("click", () => respond("cancel"));
$("sheet").addEventListener("keydown", (e) => {          // keep keyboard focus inside the sheet
  if (e.key !== "Tab") return;
  const f = [$("sheet-ack"), $("sheet-cancel")], i = f.indexOf(document.activeElement);
  e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + 2) % 2].focus();
});

function setFavicon(state) {
  const color = { clear: "%234ADE9B", watch: "%23F5B544", verifying: "%23F5B544", confirmed: "%23FF5A5F", recording: "%237AA7FF" }[state] || "%238A93A6";
  if (setFavicon.c === color) return;
  setFavicon.c = color;
  $("favicon").href = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%2311141A'/%3E%3Ccircle cx='16' cy='16' r='7' fill='${color}'/%3E%3C/svg%3E`;
}

/* ================================================================== top bar + device tiles */
function renderTop() {
  const s = S.status, ph = s.sensors.acc, gy = s.sensors.gyr, th = s.sensors.thermal, src = (th.info && th.info.source) || th.source;
  $("room-name").textContent = s.settings.room_name;
  setChip("pill-phone", ph.ok ? (ph.mock ? "warn" : "ok") : "bad", ph.ok ? "Phone" : "Phone offline", ph.mock ? "Simulated phone data (MOCK_IMU=1)" : "");
  setChip("pill-thermal", th.ok ? (src === "mlx90640" ? "ok" : "warn") : "bad", th.ok ? "Thermal" : "Thermal offline",
    src === "webcam" ? "Simulated from the webcam" : src === "synthetic" ? "Synthetic test pattern" : "");
  $("nav-warn").hidden = !(!ph.ok || !th.ok || ph.gravity === false || (ph.ok && !gy.ok));
}
function setChip(id, state, text, title) { const el = $(id); el.dataset.s = state; el.querySelector("span").textContent = text; el.title = title || ""; }

/* ================================================================== activity + pose */
// side-view pictogram; every pose has the same path structure so CSS can morph between them
const POSES = {
  standing: { head: [60, 20], torso: "M60 33 L60 76", armL: "M60 41 L63 58 L65 76", armR: "M60 41 L57 58 L56 76", legL: "M60 76 L62 103 L63 129", legR: "M60 76 L58 103 L56 129" },
  walkA: { head: [62, 21], torso: "M62 34 L60 76", armL: "M62 41 L70 56 L77 69", armR: "M62 41 L53 58 L47 72", legL: "M60 76 L70 101 L79 128", legR: "M60 76 L54 103 L43 129" },
  walkB: { head: [62, 21], torso: "M62 34 L60 76", armL: "M62 41 L53 58 L47 72", armR: "M62 41 L70 56 L77 69", legL: "M60 76 L54 103 L43 129", legR: "M60 76 L70 101 L79 128" },
  sitting: { head: [53, 33], torso: "M52 46 L50 88", armL: "M52 53 L61 68 L73 74", armR: "M52 53 L59 70 L71 78", legL: "M50 88 L76 89 L77 129", legR: "M50 88 L74 92 L72 129" },
  bending: { head: [93, 46], torso: "M82 54 L54 78", armL: "M80 56 L86 77 L88 99", armR: "M80 56 L82 79 L82 101", legL: "M54 78 L58 104 L59 129", legR: "M54 78 L52 104 L50 129" },
  lying: { head: [18, 118], torso: "M30 121 L68 123", armL: "M34 121 L46 113 L58 117", armR: "M34 122 L45 126 L57 126", legL: "M68 123 L88 120 L108 122", legR: "M68 124 L88 126 L108 127" },
};
const poseEls = { head: $("p-head"), torso: $("p-torso"), armL: $("p-armL"), armR: $("p-armR"), legL: $("p-legL"), legR: $("p-legR") };
function setPose(name) {
  const p = POSES[name] || POSES.standing;
  poseEls.head.style.transform = `translate(${p.head[0]}px, ${p.head[1]}px)`;
  for (const k of ["torso", "armL", "armR", "legL", "legR"]) poseEls[k].style.d = `path("${p[k]}")`;
}
let walkTimer = null, walkPhase = false, shownAct = null;
function poseFor(act) {
  clearInterval(walkTimer); walkTimer = null;
  if (act === "walking") {
    setPose("walkA");
    if (!reduceMotion) walkTimer = setInterval(() => { walkPhase = !walkPhase; setPose(walkPhase ? "walkB" : "walkA"); }, 420);
  } else setPose({ fall: "lying", away: "standing" }[act] || act);
}
setPose("standing");

const actLog = [];
function renderActivity() {
  const s = S.status, a = s.activity, alert = s.alert.state;
  let act = a.label;
  if ((alert === "verifying" || alert === "confirmed") && (a.label === "lying" || s.alert.posture === "lying")) act = "fall";
  $("act").dataset.act = act;
  if (act !== shownAct) {
    poseFor(act);
    const w = $("act-word");
    w.textContent = act === "fall" ? (alert === "confirmed" ? "Fall detected" : "Possible fall") : ACT_WORD[act];
    w.classList.remove("swap"); void w.offsetWidth; w.classList.add("swap");
    shownAct = act;
  }
  const name = who();
  $("act-for").textContent = act === "away" ? `Nobody in view for ${dur(a.for)}` : `${name ? name + ", " : ""}for ${dur(a.for)}`;
  const e = a.evidence || {};
  const camMove = e.thermal_speed > 1.3 ? ", moving across the room" : e.posture && e.posture !== "none" ? ", staying in place" : "";
  $("ev-camera").textContent = !s.sensors.thermal.ok ? "No thermal data" : !e.posture || e.posture === "none" ? "No one in view" : POSTURE_WORD[e.posture] + camMove;
  $("ev-phone").textContent = e.phone_moving === null || e.phone_moving === undefined ? "No phone data"
    : e.walking_rhythm ? `Walking rhythm, ${e.step_hz} steps/s` : e.phone_moving ? "Moving" : "Still";
  actLog.push([Date.now() / 1000, a.label]);
  while (actLog.length && actLog[0][0] < Date.now() / 1000 - 120) actLog.shift();
  renderRibbon();
}
function renderRibbon() {
  const now = Date.now() / 1000, out = [];
  for (let i = 0; i < 60; i++) {
    const t0 = now - 120 + i * 2, count = {};
    for (const [t, l] of actLog) if (t >= t0 && t < t0 + 2) count[l] = (count[l] || 0) + 1;
    const top = Object.entries(count).sort((x, y) => y[1] - x[1])[0];
    out.push(`<span class="${top ? top[0] : ""}"></span>`);
  }
  $("ribbon").innerHTML = out.join("");
  const last = actLog[actLog.length - 1];
  $("ribbon-now").textContent = last ? `now · ${ACT_WORD[last[1]].toLowerCase()}` : "now";
}

/* ================================================================== thermal view
   Real thermal colours (inferno). Every frame is kept for 60 s so the caregiver can rewind,
   and so the alert screen can replay the fall itself. */
const INFERNO = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];
const LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const p = (i / 255) * (INFERNO.length - 1), k = Math.min(INFERNO.length - 2, Math.floor(p)), f = p - k;
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = INFERNO[k][c] + (INFERNO[k + 1][c] - INFERNO[k][c]) * f;
  }
  return lut;
})();
const lutColor = (v, a = 1) => { const i = Math.max(0, Math.min(255, v * 255 | 0)) * 3; return `rgba(${LUT[i]},${LUT[i + 1]},${LUT[i + 2]},${a})`; };
const ROWS = 24, COLS = 32, BUFFER_SEC = 60;
const raw = document.createElement("canvas"); raw.width = COLS; raw.height = ROWS;
const rawCtx = raw.getContext("2d");
const sharp = document.createElement("canvas");
const img = rawCtx.createImageData(COLS, ROWS);
const thermal = { lo: null, hi: null, last: null, buf: [], replayAt: null, mode: "heat" };
const reveal = { start: 0 };

socket.on("thermal", (m) => {
  const f = m.features;
  const lo = f.ambient - 1.5, hi = Math.max(m.max, f.ambient + 8);
  thermal.lo = thermal.lo === null ? lo : thermal.lo * 0.9 + lo * 0.1;
  thermal.hi = thermal.hi === null ? hi : thermal.hi * 0.9 + hi * 0.1;
  m.lo = thermal.lo; m.hi = thermal.hi; m.act = S.status ? S.status.activity.label : "standing";
  thermal.buf.push(m);
  while (thermal.buf.length && thermal.buf[0].t < m.t - BUFFER_SEC) thermal.buf.shift();
  thermal.last = m;
  redrawThermal();
  if (S.view === "monitor") {
    $("scale-min").textContent = m.lo.toFixed(0) + "°";
    $("scale-max").textContent = m.hi.toFixed(0) + "°";
    $("hud-room").textContent = f.ambient.toFixed(1) + "°";
    $("hud-body").textContent = f.present ? f.body_temp.toFixed(1) + "°" : "–";
    if (S.status && S.status.sensors.thermal.ok) { $("scope-empty").hidden = f.present || thermal.replayAt !== null; $("scope-empty").textContent = "No one in view"; }
    syncScrub();
  }
});

const frameAt = (t) => {      // nearest buffered frame to time t
  const b = thermal.buf;
  if (!b.length) return null;
  let lo = 0, hi = b.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (b[mid].t < t) lo = mid + 1; else hi = mid; }
  return lo > 0 && Math.abs(b[lo - 1].t - t) < Math.abs(b[lo].t - t) ? b[lo - 1] : b[lo];
};

function redrawThermal() {
  const live = thermal.last, shown = thermal.replayAt !== null ? frameAt(thermal.replayAt) : live;
  if (S.view === "monitor") { drawScope($("thermal"), shown, { overlay: true, mode: thermal.mode }); drawGlow(shown); }
  if (S.view === "devices") drawScope($("mini-thermal"), live, { overlay: false });
  if (S.view === "record") drawScope($("rec-thermal"), live, { overlay: true, compact: true });
}

function paintRaw(m) {
  const span = m.hi - m.lo;
  for (let i = 0; i < m.frame.length; i++) {
    const v = Math.max(0, Math.min(255, ((m.frame[i] - m.lo) / span) * 255)) | 0;
    img.data[i * 4] = LUT[v * 3]; img.data[i * 4 + 1] = LUT[v * 3 + 1]; img.data[i * 4 + 2] = LUT[v * 3 + 2]; img.data[i * 4 + 3] = 255;
  }
  rawCtx.putImageData(img, 0, 0);
}

// the heat image lights the page around it: a tiny, heavily blurred copy sits behind the stage
function drawGlow(m) {
  const cv = $("stage-glow"), ctx = cv.getContext("2d");
  if (!m) { ctx.clearRect(0, 0, cv.width, cv.height); return; }
  paintRaw(m);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(raw, 0, 0, cv.width, cv.height);
}

function replayReveal() { reveal.start = performance.now(); requestAnimationFrame(revealLoop); }
function revealLoop() { redrawThermal(); if (performance.now() - reveal.start < 1000) requestAnimationFrame(revealLoop); }

function fitCanvas(cv) {
  const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const dpr = Math.min(2.5, (devicePixelRatio || 1) * zoom);
  const w = Math.round((cv.clientWidth || 0) * dpr), h = Math.round((cv.clientHeight || 0) * dpr);
  if (w && h && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
  return dpr;
}

function upsample(frame) {
  // 32x24 -> 63x47 bilinear, so contour lines and the 3D view come out smooth
  const W = COLS * 2 - 1, H = ROWS * 2 - 1, out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const fx = x / 2, fy = y / 2, x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(COLS - 1, x0 + 1), y1 = Math.min(ROWS - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
    const a = frame[y0 * COLS + x0], b = frame[y0 * COLS + x1], c = frame[y1 * COLS + x0], d = frame[y1 * COLS + x1];
    out[y * W + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  }
  return { g: out, W, H };
}
function contour(ctx, g, W, H, level, sx, sy) {
  // marching squares: one line segment per cell edge crossing
  ctx.beginPath();
  const lerp = (a, b) => (level - a) / (b - a);
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const a = g[y * W + x], b = g[y * W + x + 1], c = g[(y + 1) * W + x + 1], d = g[(y + 1) * W + x];
    const idx = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0);
    if (idx === 0 || idx === 15) continue;
    const T = [x + lerp(a, b), y], R = [x + 1, y + lerp(b, c)], B = [x + lerp(d, c), y + 1], L = [x, y + lerp(a, d)];
    const segs = { 1: [L, B], 2: [B, R], 3: [L, R], 4: [T, R], 5: [L, T, B, R], 6: [T, B], 7: [L, T], 8: [L, T], 9: [T, B], 10: [L, B, T, R], 11: [T, R], 12: [L, R], 13: [B, R], 14: [L, B] }[idx];
    for (let i = 0; i < segs.length; i += 2) {
      // grid point g sits at sensor cell g/2, whose centre is at pixel (g + 1) * half-cell
      ctx.moveTo((segs[i][0] + 1) * sx, (segs[i][1] + 1) * sy);
      ctx.lineTo((segs[i + 1][0] + 1) * sx, (segs[i + 1][1] + 1) * sy);
    }
  }
  ctx.stroke();
}

function drawScope(cv, m, { overlay = true, compact = false, mode = "heat" } = {}) {
  const k = fitCanvas(cv);
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  if (!W || !H) return;
  ctx.clearRect(0, 0, W, H);
  if (!m) return;
  if (mode === "terrain") return drawTerrain(ctx, W, H, k, m);
  paintRaw(m);
  // the sensor is 4:3; any extra room around it is filled with a soft, dimmed copy of the same heat
  const fw = Math.min(W, H * 4 / 3), fh = fw * 3 / 4, ox = (W - fw) / 2, oy = (H - fh) / 2;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  if (ox > 2 || oy > 2) {
    // stretch the picture's outermost pixels outwards (room temperature, never a ghost of the person)
    ctx.filter = "blur(24px) brightness(.8)";
    const pad = 40 * k;
    if (ox > 2) {
      ctx.drawImage(raw, 0, 0, 1, ROWS, -pad, oy - pad, ox + 2 * pad, fh + 2 * pad);
      ctx.drawImage(raw, COLS - 1, 0, 1, ROWS, ox + fw - pad, oy - pad, ox + 2 * pad, fh + 2 * pad);
    } else {
      ctx.drawImage(raw, 0, 0, COLS, 1, ox - pad, -pad, fw + 2 * pad, oy + 2 * pad);
      ctx.drawImage(raw, 0, ROWS - 1, COLS, 1, ox - pad, oy + fh - pad, fw + 2 * pad, oy + 2 * pad);
    }
    ctx.filter = "none";
  }
  // boot-up sweep: a scan line wipes the picture in, like a thermal camera starting
  const age = performance.now() - reveal.start, sweep = Math.min(1, age / 900), sweeping = sweep < 1;
  ctx.save();
  if (sweeping) { ctx.beginPath(); ctx.rect(0, 0, ox + fw * sweep, H); ctx.clip(); }
  if (ox > 2 || oy > 2) {
    // feather the edges so the sharp picture melts into the blurred surround
    const sw = Math.round(fw), sh = Math.round(fh);
    if (sharp.width !== sw || sharp.height !== sh) { sharp.width = sw; sharp.height = sh; }
    const sc = sharp.getContext("2d");
    sc.globalCompositeOperation = "source-over"; sc.clearRect(0, 0, sw, sh);
    sc.imageSmoothingEnabled = true; sc.imageSmoothingQuality = "high";
    sc.drawImage(raw, 0, 0, sw, sh);
    sc.globalCompositeOperation = "destination-in";
    const horiz = ox > 2, len = horiz ? sw : sh, e = Math.min(.14, 90 * k / len);
    const g = horiz ? sc.createLinearGradient(0, 0, sw, 0) : sc.createLinearGradient(0, 0, 0, sh);
    g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(e, "#000"); g.addColorStop(1 - e, "#000"); g.addColorStop(1, "rgba(0,0,0,0)");
    sc.fillStyle = g; sc.fillRect(0, 0, sw, sh);
    sc.globalCompositeOperation = "source-over";
    ctx.drawImage(sharp, ox, oy);
  } else ctx.drawImage(raw, ox, oy, fw, fh);
  ctx.restore();
  if (sweeping) {
    const x = ox + fw * sweep;
    const g = ctx.createLinearGradient(x - 60 * k, 0, x, 0); g.addColorStop(0, "rgba(255,240,220,0)"); g.addColorStop(1, "rgba(255,240,220,.35)");
    ctx.fillStyle = g; ctx.fillRect(x - 60 * k, 0, 60 * k, H);
    ctx.fillStyle = "rgba(255,248,235,.9)"; ctx.fillRect(x - k, 0, 2 * k, H);
    return;
  }
  if (!overlay) return;
  const f = m.features, sx = fw / COLS, sy = fh / ROWS;
  // isotherms: body outline and warmest core
  const { g, W: gw, H: gh } = upsample(m.frame);
  ctx.save(); ctx.translate(ox, oy);
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(255,255,255,.55)"; ctx.lineWidth = 1.2 * k;
  contour(ctx, g, gw, gh, f.ambient + 2.5, sx / 2, sy / 2);
  ctx.strokeStyle = "rgba(255,255,255,.28)"; ctx.setLineDash([3 * k, 4 * k]);
  contour(ctx, g, gw, gh, f.ambient + 6, sx / 2, sy / 2);
  ctx.setLineDash([]);
  ctx.restore();
  if (!f.present || !f.bbox) return;
  // movement trail
  const trail = m.trail || [];
  for (let i = 1; i < trail.length; i++) {
    const a = trail[i - 1], b = trail[i];
    ctx.strokeStyle = `rgba(255,255,255,${(0.06 + 0.55 * i / trail.length).toFixed(3)})`;
    ctx.lineWidth = (0.8 + 1.8 * i / trail.length) * k;
    ctx.beginPath(); ctx.moveTo(ox + (a[1] + .5) * sx, oy + (a[0] + .5) * sy); ctx.lineTo(ox + (b[1] + .5) * sx, oy + (b[0] + .5) * sy); ctx.stroke();
  }
  if (compact) return;
  // label above the head
  const replaying = thermal.replayAt !== null && cv.id === "thermal";
  const act = replaying ? m.act : (S.status && S.status.activity.label) || "standing";
  const st = S.status ? currentState() : "clear";
  const alerting = !replaying && (st === "verifying" || st === "confirmed");
  const label = alerting ? (st === "confirmed" ? "Fall detected" : "Possible fall") : ACT_WORD[act] || POSTURE_WORD[f.posture];
  const dotColor = alerting ? (st === "confirmed" ? "#FF4D5E" : "#FFC53D") : TAG_COLOR[act] || "#fff";
  const [r, c, h, w] = f.bbox;
  const fs = 13 * k;
  ctx.font = `560 ${fs}px Mona, sans-serif`;
  const tw = ctx.measureText(label).width + 26 * k, th = fs + 13 * k;
  let tx = ox + (c + w / 2) * sx - tw / 2, ty = oy + r * sy - th - 12 * k;
  if (ty < 54 * k) ty = oy + (r + h) * sy + 12 * k;
  tx = Math.max(12 * k, Math.min(W - tw - 12 * k, tx));
  ty = Math.max(12 * k, Math.min(H - th - 56 * k, ty));
  ctx.fillStyle = "rgba(10,8,18,.66)"; roundRect(ctx, tx, ty, tw, th, 7 * k); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,.18)"; ctx.lineWidth = k; ctx.stroke();
  ctx.fillStyle = dotColor; ctx.beginPath(); ctx.arc(tx + 11 * k, ty + th / 2, 3.2 * k, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.textBaseline = "middle"; ctx.fillText(label, tx + 19 * k, ty + th / 2 + .5 * k);
  ctx.textBaseline = "alphabetic";
  if (f.body_temp && ty + th + 22 * k < H - 52 * k) {
    ctx.font = `500 ${12 * k}px Mona, sans-serif`; ctx.fillStyle = "rgba(255,255,255,.8)";
    ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 4 * k;
    ctx.fillText(`${f.body_temp.toFixed(1)} °C`, tx + 4 * k, ty + th + 15 * k);
    ctx.shadowBlur = 0;
  }
}
// label dots stay the same in both themes: the heat picture is always dark
const TAG_COLOR = { standing: "#C9C4DA", walking: "#FFA155", sitting: "#5EE0CF", bending: "#F07FE0", lying: "#8E9CFF" };

// 3D view: each row of the heat picture becomes a ridge; warmer = taller and brighter
function drawTerrain(ctx, W, H, k, m) {
  const { g, W: gw, H: gh } = upsample(m.frame);
  const span = m.hi - m.lo, rows = gh, step = 2;
  const top = H * .24, bottom = H * .9;
  ctx.fillStyle = "#07060C"; ctx.fillRect(0, 0, W, H);
  for (let r = 0; r < rows; r += step) {
    const depth = r / (rows - 1), scale = .58 + .42 * depth;
    const width = Math.min(W * .9, H * 1.5) * scale, x0 = (W - width) / 2, y0 = top + (bottom - top) * depth, amp = H * .3 * scale;
    const pts = [];
    for (let c = 0; c < gw; c++) {
      const v = Math.max(0, Math.min(1, (g[r * gw + c] - m.lo) / span));
      pts.push([x0 + (c / (gw - 1)) * width, y0 - Math.pow(v, 1.4) * amp, v]);
    }
    // hide the ridges behind this one
    ctx.beginPath(); ctx.moveTo(pts[0][0], y0 + 2 * k);
    for (const p of pts) ctx.lineTo(p[0], p[1]);
    ctx.lineTo(pts[pts.length - 1][0], y0 + 2 * k); ctx.closePath();
    ctx.fillStyle = "#07060C"; ctx.fill();
    ctx.lineWidth = (1 + .9 * depth) * k; ctx.lineJoin = "round";
    for (let c = 1; c < pts.length; c++) {
      const v = (pts[c][2] + pts[c - 1][2]) / 2;
      ctx.strokeStyle = lutColor(.18 + .82 * v, .35 + .65 * Math.min(1, v * 1.8 + .25 * depth));
      ctx.beginPath(); ctx.moveTo(pts[c - 1][0], pts[c - 1][1]); ctx.lineTo(pts[c][0], pts[c][1]); ctx.stroke();
    }
  }
}

/* ---------------- rewind: drag back through the last minute */
function syncScrub() {
  const newest = thermal.buf.length ? thermal.buf[thermal.buf.length - 1].t : 0;
  const oldest = thermal.buf.length ? thermal.buf[0].t : 0;
  const s = $("scrub");
  s.min = String(-Math.max(1, Math.round(newest - oldest)));
  if (thermal.replayAt === null) { s.value = "0"; $("scrub-time").textContent = `Last ${Math.round(newest - oldest)} s`; }
  else {
    thermal.replayAt = Math.max(oldest, thermal.replayAt);
    const back = thermal.replayAt - newest;
    s.value = String(back);
    $("scrub-time").textContent = `${Math.abs(back).toFixed(1)} s ago`;
  }
  s.style.setProperty("--p", `${100 * (1 - Number(s.value) / Number(s.min))}%`);
}
function setReplay(on) {
  const live = $("live-tag");
  live.classList.toggle("replaying", on);
  $("live-text").textContent = on ? "Replay" : "Live";
  $("scrub-live").hidden = !on;
  $("stage").classList.toggle("is-replay", on);
}
$("scrub").addEventListener("input", (e) => {
  const v = Number(e.target.value), newest = thermal.buf.length ? thermal.buf[thermal.buf.length - 1].t : 0;
  if (v > -0.3) { thermal.replayAt = null; setReplay(false); }
  else { thermal.replayAt = newest + v; setReplay(true); }
  syncScrub(); redrawThermal();
});
$("scrub-live").addEventListener("click", () => { thermal.replayAt = null; setReplay(false); syncScrub(); redrawThermal(); });

/* ---------------- 2D / 3D */
document.querySelector(".mode").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  thermal.mode = b.dataset.mode;
  $("stage").dataset.mode = thermal.mode;
  document.querySelectorAll(".mode button").forEach((x) => x.setAttribute("aria-checked", x === b));
  try { localStorage.setItem("fg-view", thermal.mode); } catch (err) { /* private mode */ }
  redrawThermal();
});
try { const v = localStorage.getItem("fg-view"); if (v === "terrain") document.querySelector('.mode [data-mode="terrain"]').click(); } catch (err) { /* ignore */ }

/* ---------------- the alert screen replays the fall */
const replay = { from: 0, to: 0, alertT: 0, start: 0, raf: 0 };
function startFallReplay(alertT) {
  const b = thermal.buf;
  cancelAnimationFrame(replay.raf);
  if (!b.length) return;
  replay.alertT = alertT;
  replay.from = Math.max(b[0].t, alertT - 8);
  replay.to = Math.min(b[b.length - 1].t, alertT + 3);
  replay.start = performance.now();
  const tick = () => {
    if ($("sheet").hidden) return;
    const len = Math.max(1, replay.to - replay.from), loop = len + 1.2;    // short pause at the end
    const el = ((performance.now() - replay.start) / 1000) % loop, t = replay.from + Math.min(el, len);
    const m = frameAt(t);
    drawScope($("sheet-thermal"), m, { overlay: true });
    const p = (t - replay.from) / len, rel = t - replay.alertT;
    $("replay-progress").style.width = `${p * 100}%`;
    const mk = 100 * (replay.alertT - replay.from) / len;
    $("replay-mark").hidden = mk < 0 || mk > 100;
    $("replay-mark").style.left = `${mk}%`;
    $("replay-label").textContent = rel < -0.4 ? "Before the fall" : rel < 0.6 ? "The fall" : "After the fall";
    $("replay-time").textContent = `${rel >= 0 ? "+" : "−"}${Math.abs(rel).toFixed(1)} s`;
    replay.raf = requestAnimationFrame(tick);
  };
  tick();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function renderCamMeta() {
  const th = S.status.sensors.thermal, src = (th.info && th.info.source) || th.source;
  $("hud-fps").textContent = th.ok ? `${th.fps.toFixed(0)} fps` : "";
  const badge = $("thermal-badge");
  badge.textContent = { webcam: "Simulated from webcam", synthetic: "Synthetic test pattern", mlx90640: "MLX90640" }[src] || src;
  badge.dataset.sim = src === "mlx90640" ? "0" : "1";
  if (!th.ok) {
    $("scope-empty").hidden = false;
    $("scope-empty").textContent = th.error ? "Thermal sensor not available. See Devices." : "Waiting for the thermal sensor";
  }
}

/* ================================================================== sweep traces */
class Sweep {
  // bedside-monitor style: a cursor sweeps left to right and erases the old trace just ahead of it
  constructor(canvas, colorKeys, { seconds = 12, minRange = 1, lines = 1 } = {}) {
    Object.assign(this, { cv: canvas, colorKeys, seconds, minRange, lines, data: [], range: minRange, markers: [], lastT: null, lastArrive: 0 });
  }
  push(ts, vs) {
    for (let i = 0; i < ts.length; i++) this.data.push([ts[i], vs[i]]);
    this.lastT = ts[ts.length - 1]; this.lastArrive = performance.now();
    const cut = this.lastT - this.seconds - 1;
    while (this.data.length && this.data[0][0] < cut) this.data.shift();
  }
  now() { return this.lastT === null ? null : this.lastT + Math.min(0.25, (performance.now() - this.lastArrive) / 1000); }
  peak(sec) {
    const n = this.now(); let m = 0;
    for (const [t, v] of this.data) if (t > n - sec) m = Math.max(m, Math.abs(Array.isArray(v) ? Math.max(...v.map(Math.abs)) : v));
    return m;
  }
  draw() {
    const cv = this.cv, ctx = cv.getContext("2d"), W = cv.width, H = cv.height, dpr = devicePixelRatio || 1;
    ctx.clearRect(0, 0, W, H);
    ctx.lineWidth = 1;
    ctx.strokeStyle = C.grid;
    for (let i = 1; i < 4; i++) { const y = Math.round(H * i / 4) + .5; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    ctx.strokeStyle = C.grid2;
    for (let i = 1; i < this.seconds; i++) { const x = Math.round(W * i / this.seconds) + .5; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    const now = this.now();
    if (now === null) return;
    this.range += (Math.max(this.minRange, this.peak(this.seconds) * 1.2) - this.range) * 0.08;
    const P = this.seconds, cycle = Math.floor(now / P) * P, gap = 0.6;
    const xOf = (t) => ((t % P) / P) * W;
    const yOf = (v) => this.lines === 1 ? H - 3 * dpr - (v / this.range) * (H - 8 * dpr) : H / 2 - (v / this.range) * (H / 2 - 4 * dpr);
    const visible = (t) => t <= now && (t >= cycle || t >= now - P + gap);
    const colors = this.colorKeys.map((k) => C[k]);
    if (this.lines === 1) {          // soft fill under the single trace
      ctx.beginPath(); let pen = false, prevT = null, startX = 0;
      for (const [t, v] of this.data) {
        if (!visible(t) || (prevT !== null && (t >= cycle) !== (prevT >= cycle))) { if (pen) { ctx.lineTo(xOf(prevT), H); ctx.lineTo(startX, H); } pen = false; if (!visible(t)) { prevT = t; continue; } }
        if (!pen) { startX = xOf(t); ctx.moveTo(startX, H); ctx.lineTo(startX, yOf(v)); pen = true; } else ctx.lineTo(xOf(t), yOf(v));
        prevT = t;
      }
      if (pen) { ctx.lineTo(xOf(prevT), H); ctx.lineTo(startX, H); }
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, colors[0] + "40"); grad.addColorStop(1, colors[0] + "00");
      ctx.fillStyle = grad; ctx.fill();
    }
    ctx.lineWidth = 1.8 * dpr; ctx.lineJoin = "round"; ctx.lineCap = "round";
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
      const x = Math.round(xOf(mt)) + .5;
      ctx.strokeStyle = C.warn; ctx.lineWidth = 1.5 * dpr; ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); ctx.setLineDash([]);
    }
    const cx = xOf(now);
    ctx.fillStyle = colors[0]; ctx.beginPath(); ctx.arc(cx, this.lines === 1 ? yOf(this.data[this.data.length - 1][1]) : H / 2, 3.2 * dpr, 0, Math.PI * 2);
    if (this.lines === 1) ctx.fill();
    ctx.fillStyle = C.label; ctx.fillRect(cx, 0, 1 * dpr, H);
  }
}
const traces = {
  motion: new Sweep($("trace-motion"), ["trace"], { minRange: 2 }),
  rotation: new Sweep($("trace-rotation"), ["trace2"], { minRange: 1.5 }),
  raw: new Sweep($("raw-acc"), ["t1", "t2", "t3"], { minRange: 3, lines: 3, seconds: 8 }),
};
socket.on("imu", (m) => {
  if (m.acc) { traces.motion.push(m.acc.t, m.acc.dyn); traces.raw.push(m.acc.t, m.acc.xyz); }
  if (m.gyr) traces.rotation.push(m.gyr.t, m.gyr.mag);
});
function frame() {
  if (S.view === "monitor") { traces.motion.draw(); traces.rotation.draw(); }
  if (S.view === "devices") traces.raw.draw();
  requestAnimationFrame(frame);
}
setInterval(() => {
  if (S.view !== "monitor") return;
  for (const k of ["motion", "rotation"]) {
    const t = traces[k], fresh = t.lastT !== null && performance.now() - t.lastArrive < 3000;
    $("val-" + k).textContent = fresh ? t.peak(0.5).toFixed(k === "motion" ? 1 : 2) : "–";
    $("peak-" + k).textContent = fresh ? `Peak ${t.peak(12).toFixed(1)} in the last 12 s` : k === "rotation" && S.status && !S.status.sensors.gyr.ok ? "No gyroscope data" : "No data";
  }
}, 250);

// keep the countdown border in real pixels so it drains evenly around the corners
function sizePerimeter() {
  const stage = $("stage"), w = stage.clientWidth, h = stage.clientHeight;
  if (!w || (sizePerimeter.w === w && sizePerimeter.h === h)) return;
  sizePerimeter.w = w; sizePerimeter.h = h;
  $("perimeter-svg").setAttribute("viewBox", `0 0 ${w} ${h}`);
  const r = $("perimeter"); r.setAttribute("width", w - 2.5); r.setAttribute("height", h - 2.5);
  r.setAttribute("rx", parseFloat(getComputedStyle(stage).borderTopLeftRadius) - 1.25);
}
function resizeCanvases() {
  const dpr = devicePixelRatio || 1;
  for (const cv of document.querySelectorAll(".strip-canvas, .raw-canvas, #timeline-canvas")) {
    const r = cv.getBoundingClientRect();
    if (!r.width) continue;
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  }
  drawTimeline();
  redrawThermal();
}
const ro = new ResizeObserver(() => { clearTimeout(resizeCanvases.t); resizeCanvases.t = setTimeout(resizeCanvases, 60); });
document.querySelectorAll(".strip-canvas, .raw-canvas, #timeline-canvas, #stage").forEach((el) => ro.observe(el));

/* ================================================================== today timeline */
const TL = { activity: null, events: [] };
async function loadActivity() {
  try {
    const [act, ev] = await Promise.all([fetch("/api/activity").then((r) => r.json()), fetch("/api/events?kind=all").then((r) => r.json())]);
    TL.activity = act;
    TL.events = ev.filter((e) => e.ts >= act.start);
    drawTimeline(); summariseToday();
  } catch (e) { /* server restarting; the next refresh retries */ }
}
setInterval(() => { if (S.view === "monitor") loadActivity(); }, 60000);
const moveWord = (l) => l === undefined ? "no motion data" : l < 0.15 ? "still" : l < 0.6 ? "light movement" : "active";
const TONE = (k) => ({ crit: C.crit, ok: C.ok, warn: C.watch, test: C.info }[k]);

function drawTimeline() {
  const cv = $("timeline-canvas");
  if (!cv.width || !TL.activity || !C.grid) return;
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height, dpr = devicePixelRatio || 1;
  const axis = 22 * dpr, pinH = 14 * dpr, bandY = pinH + 4 * dpr, bandH = 34 * dpr, barsY = bandY + bandH + 8 * dpr, barsH = H - axis - barsY;
  ctx.clearRect(0, 0, W, H);
  ctx.font = `500 ${11.5 * dpr}px "Instrument Sans", sans-serif`; ctx.textBaseline = "top";
  const step = W / dpr < 600 ? 6 : 3;
  for (let h = 0; h <= 24; h += step) {
    const x = Math.round((h / 24) * (W - 1)) + .5;
    ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, bandY); ctx.lineTo(x, H - axis); ctx.stroke();
    const nowX = (((Date.now() / 1000 - TL.activity.start) / 60) / 1440) * W;
    if (h < 24 && Math.abs(x + 18 * dpr - nowX) > 40 * dpr) { ctx.fillStyle = C.label; ctx.fillText(`${pad(h)}:00`, x + 4 * dpr, H - axis + 6 * dpr); }
  }
  // activity band: consecutive minutes with the same state become one block
  ctx.save();
  roundRect(ctx, 0, bandY, W, bandH, 8 * dpr); ctx.clip();
  ctx.fillStyle = C.empty; ctx.fillRect(0, bandY, W, bandH);
  const states = TL.activity.states || [];
  let i = 0;
  while (i < states.length) {
    let j = i;
    while (j + 1 < states.length && states[j + 1][1] === states[i][1] && states[j + 1][0] === states[j][0] + 1) j++;
    const x0 = (states[i][0] / 1440) * W, x1 = ((states[j][0] + 1) / 1440) * W, st = states[i][1];
    ctx.fillStyle = st === "away" ? C.grid : C.act[st] || C.ink3;
    ctx.fillRect(x0, bandY, Math.max(1.5 * dpr, x1 - x0), bandH);
    i = j + 1;
  }
  ctx.restore();
  // movement bars, 5-minute bins
  const bins = new Map();
  for (const [m, level] of TL.activity.minutes) { const b = Math.floor(m / 5), cur = bins.get(b) || [0, 0]; bins.set(b, [cur[0] + level, cur[1] + 1]); }
  const binW = W / 288, barW = Math.max(1, binW - 1.5 * dpr);
  for (const [b, [sum, n]] of bins) {
    const level = sum / n, x = b * binW;
    const h = level < 0.15 ? 2 * dpr : Math.max(4 * dpr, Math.min(1, Math.sqrt(level / 1.5)) * barsH);
    ctx.fillStyle = level < 0.15 ? C.ink4 : C.ink3;
    roundRect(ctx, x, barsY + barsH - h, barW, h, Math.min(barW / 2, 2 * dpr)); ctx.fill();
  }
  // now marker; the rest of the day is hatched
  const nx = (((Date.now() / 1000 - TL.activity.start) / 60) / 1440) * W;
  ctx.save();
  ctx.beginPath(); ctx.rect(nx, bandY, W - nx, bandH); ctx.clip();
  ctx.fillStyle = C.bg; ctx.fillRect(nx, bandY, W - nx, bandH);
  ctx.strokeStyle = C.ink4; ctx.lineWidth = 1 * dpr;
  ctx.beginPath();
  for (let x = nx - bandH; x < W + bandH; x += 6 * dpr) { ctx.moveTo(x, bandY + bandH); ctx.lineTo(x + bandH, bandY); }
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = C.ink; ctx.fillRect(nx - dpr / 2, bandY - 4 * dpr, 1.5 * dpr, H - axis - bandY + 4 * dpr);
  ctx.font = `600 ${11 * dpr}px Mona, sans-serif`; ctx.textBaseline = "top";
  const nowLabel = "Now", nlw = ctx.measureText(nowLabel).width;
  ctx.fillText(nowLabel, Math.min(W - nlw, nx + 5 * dpr), H - axis + 6 * dpr);
  // event pins
  for (const e of TL.events) {
    const x = ((e.ts - TL.activity.start) / 60 / 1440) * W, y = pinH / 2, r = 5 * dpr, kind = eventKind(e);
    ctx.fillStyle = TONE(kind.tone);
    ctx.beginPath();
    if (kind.tone === "crit") { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); } else ctx.arc(x, y, r * .8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(x - dpr / 2, y, dpr, H - axis - y);
  }
}
$("timeline-canvas").addEventListener("mousemove", (e) => {
  if (!TL.activity) return;
  const r = e.currentTarget.getBoundingClientRect();
  const minute = Math.floor(((e.clientX - r.left) / r.width) * 1440), bin = Math.floor(minute / 5);
  const inBin = TL.activity.minutes.filter(([m]) => Math.floor(m / 5) === bin);
  const level = inBin.length ? inBin.reduce((a, [, l]) => a + l, 0) / inBin.length : undefined;
  const st = (TL.activity.states || []).find(([m]) => m === minute);
  const t = TL.activity.start + bin * 300;
  const evs = TL.events.filter((ev) => ev.ts >= t && ev.ts < t + 300).map((ev) => eventKind(ev).title);
  const tip = $("tl-tip");
  tip.innerHTML = `<b>${hm(TL.activity.start + minute * 60)}</b>&ensp;${st ? ACT_WORD[st[1]] : "Not monitored"}<br><span class="muted">${moveWord(level)}${evs.length ? ", " + esc(evs.join(", ")) : ""}</span>`;
  tip.style.left = Math.min(Math.max(e.clientX - r.left, 90), r.width - 90) + "px";
  tip.hidden = false;
});
$("timeline-canvas").addEventListener("mouseleave", () => ($("tl-tip").hidden = true));

function summariseToday() {
  const real = TL.events.filter((e) => e.detector !== "test");
  const falls = real.filter((e) => e.status === "confirmed" || e.status === "acknowledged").length;
  const fa = real.filter((e) => e.status === "recovered" || e.status === "cancelled").length;
  const states = TL.activity.states || [], counts = {};
  for (const [, st] of states) counts[st] = (counts[st] || 0) + 1;
  const parts = [falls === 0 ? "No falls" : falls === 1 ? "1 fall" : `${falls} falls`, fa === 1 ? "1 false alarm" : `${fa} false alarms`];
  const down = (counts.sitting || 0) + (counts.lying || 0);
  $("today-summary").textContent = states.length
    ? `${parts.join(", ")}. Walking ${dur((counts.walking || 0) * 60)}, standing ${dur((counts.standing || 0) * 60)}, sitting or lying ${dur(down * 60)}.`
    : `${parts.join(", ")}. The activity band fills in minute by minute.`;
}

/* ================================================================== events */
function eventKind(e) {
  if (e.detector === "test") return { tone: "test", icon: "i-flask", title: "Test alert" };
  switch (e.status) {
    case "verifying": return { tone: "warn", icon: "i-alert", title: "Possible fall, checking" };
    case "confirmed": return { tone: "crit", icon: "i-fall", title: "Fall, waiting for response" };
    case "acknowledged": return { tone: "crit", icon: "i-fall", title: "Fall, responded" };
    case "recovered": return { tone: "ok", icon: "i-person", title: "Got up by themselves" };
    case "cancelled": return { tone: "ok", icon: "i-ok", title: "False alarm" };
    case "interrupted": return { tone: "warn", icon: "i-unplug", title: "Alert interrupted" };
  }
  return { tone: "warn", icon: "i-alert", title: e.status };
}
const response = (e) => (e.resolved_ts && (e.status === "acknowledged" || e.status === "cancelled")) ? dur(e.resolved_ts - e.ts) : "";
function eventDetail(e) {
  const posture = e.posture && e.posture !== "none" ? (POSTURE_WORD[e.posture] || e.posture).toLowerCase() : "";
  switch (e.status) {
    case "verifying": return "Watching for movement";
    case "interrupted": return "Monitoring stopped before anyone responded";
    case "recovered": return "Moved again before the alert was sent";
    case "cancelled": return `Cancelled by caregiver after ${response(e)}`;
    case "confirmed": return [e.after_fall, posture].filter(Boolean).join(", ") + ". Waiting for someone to respond";
    case "acknowledged": return [e.after_fall, posture].filter(Boolean).join(", ") + `. Responded in ${response(e)}`;
  }
  return e.after_fall || "";
}
function renderRecent() {
  const list = S.status.recent, key = JSON.stringify(list.map((e) => [e.id, e.status])), tick = Math.floor(Date.now() / 30000);
  if (key === S.recentKey && tick === S.recentTick) return;      // re-render every 30 s so "5 min ago" stays true
  const first = S.recentKey === "", changed = key !== S.recentKey;
  S.recentKey = key; S.recentTick = tick;
  if (changed && !first && S.view === "events") loadEvents();
  if (changed && !first) loadActivity();
  $("recent-list").innerHTML = list.length ? list.map((e) => {
    const k = eventKind(e), day = dayLabel(e.ts);
    return `<li data-tone="${k.tone}"><span class="ev-time">${hm(e.ts)}</span>
      <span class="ev-main"><b>${k.title}</b><span>${esc(eventDetail(e))}</span></span><span class="ev-meta">${day !== "Today" ? day : Date.now() / 1000 - e.ts < 3600 ? ago(e.ts) : ""}</span></li>`;
  }).join("") : `<li class="empty-row"><span class="empty">Nothing yet. Possible falls, false alarms and tests show up here.</span></li>`;
}
const HOW = { "impact rule": "Detected by impact", "lying rule": "Lying still too long", "posture drop": "Camera saw a drop to the floor", test: "Sent from the dashboard" };
async function loadEvents() {
  const rows = await fetch(`/api/events?kind=${S.eventFilter}`).then((r) => r.json()).catch(() => []);
  $("events-body").innerHTML = rows.length ? rows.map((e) => {
    const k = eventKind(e);
    return `<tr><td class="when"><b>${hms(e.ts)}</b><span>${dayLabel(e.ts)}, ${esc(e.room)}</span></td>
      <td><span class="tag-s" data-tone="${k.tone}">${k.title}</span><span class="sub block">${HOW[e.detector] || ""}</span></td>
      <td>${esc(e.status === "interrupted" ? "Monitoring stopped mid-alert" : e.after_fall || "–")}</td>
      <td>${e.posture ? POSTURE_WORD[e.posture] || esc(e.posture) : "–"}</td>
      <td class="num">${e.peak_accel ? e.peak_accel.toFixed(1) + " m/s²" : "–"}</td><td class="num">${response(e) || "–"}</td></tr>`;
  }).join("") : `<tr><td colspan="6" class="empty">No events match this filter.</td></tr>`;
}
$("event-filter").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  S.eventFilter = b.dataset.kind;
  $("event-filter").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
  loadEvents();
});

/* ================================================================== record studio */
const R = { labels: [], target: 15, summary: null, selected: null, phase: "idle", started: 0, duration: 6, timer: null, result: null };
const recordName = (id) => (R.labels.find((l) => l.id === id) || { name: (id || "").replace(/_/g, " ") }).name;

async function loadRecord() {
  const d = await fetch("/api/record").then((r) => r.json()).catch(() => null);
  if (!d) return;
  Object.assign(R, { labels: d.labels, target: d.target, summary: d.summary });
  renderTiles(); renderRecRecent(); renderStudio();
}
function renderTiles() {
  const counts = R.summary.counts;
  let total = 0, real = 0;
  const tile = (l) => {
    const c = counts[l.id] || { real: 0, simulated: 0 }, n = c.real + c.simulated;
    total += n; real += c.real;
    const pr = Math.min(100, (c.real / R.target) * 100), ps = Math.min(100 - pr, (c.simulated / R.target) * 100);
    const word = n === 0 ? "Not started" : c.simulated && c.real ? `${c.real} real, ${c.simulated} sim.` : c.simulated ? `${c.simulated} simulated` : `${c.real} real`;
    return `<button class="rec-tile" data-id="${l.id}" data-kind="${l.kind}" aria-pressed="${R.selected === l.id}">
      <b>${esc(l.name)}</b>
      <span class="count"><span>${word}</span><span><strong>${n}</strong> / ${R.target}</span></span>
      <span class="bar"><i style="width:${pr}%"></i><i class="part" style="width:${ps}%"></i></span></button>`;
  };
  $("tiles-daily").innerHTML = R.labels.filter((l) => l.kind === "daily").map(tile).join("");
  $("tiles-fall").innerHTML = R.labels.filter((l) => l.kind === "fall").map(tile).join("");
  $("rec-total").innerHTML = `<b>${total}</b>trials recorded${real ? `, ${real} with the real camera` : ""}`;
}
function renderRecRecent() {
  const rows = R.summary.recent;
  $("rec-recent").innerHTML = rows.length ? rows.map((t) => `<tr>
    <td><b>${esc(recordName(t.label))}</b> <span class="muted">#${t.trial}</span></td>
    <td class="muted">${dayLabel(t.ts)} ${hm(t.ts)}</td>
    <td>${t.source === "mlx90640" ? '<span class="real-tag">Real</span>' : `<span class="sim-tag">${esc(t.source)}</span>`}</td>
    <td class="num">${t.frames}</td><td class="num">${t.acc}</td>
    <td class="num"><button data-discard="${esc(t.file)}" title="Discard this recording" aria-label="Discard ${esc(recordName(t.label))} trial ${t.trial}"><svg>${use("i-trash")}</svg></button></td></tr>`).join("")
    : `<tr><td colspan="6" class="empty">No recordings yet.</td></tr>`;
}
document.addEventListener("click", async (e) => {
  const t = e.target.closest(".rec-tile");
  if (t && R.phase !== "recording" && R.phase !== "countdown") {
    R.selected = t.dataset.id; R.phase = "idle"; R.result = null;
    document.querySelectorAll(".rec-tile").forEach((x) => x.setAttribute("aria-pressed", x === t));
    renderStudio();
  }
  const d = e.target.closest("[data-discard]");
  if (d) {
    try { await post("/api/record/discard", { file: d.dataset.discard }); toast("Moved to data/raw/_discarded"); R.phase = "idle"; loadRecord(); }
    catch (err) { toast(err.message); }
  }
});

function renderStudio() {
  $("studio").dataset.phase = R.phase;
  const l = R.labels.find((x) => x.id === R.selected);
  $("studio-name").textContent = l ? l.name : "Nothing selected";
  $("studio-how").textContent = l ? l.how : "Choose what you're about to do. Then press Record, or the space bar.";
  $("studio-safety").hidden = !(l && l.kind === "fall");
  const c = l && R.summary ? (R.summary.counts[l.id] || { real: 0, simulated: 0 }) : null;
  $("studio-kicker").textContent = l ? `Trial ${c.real + c.simulated + 1} of ${R.target}` : "Pick an activity";
  const s = S.status, phoneOk = s && s.sensors.acc.ok, thermOk = s && s.sensors.thermal.ok;
  $("rec-btn").disabled = !l || (["idle", "done"].includes(R.phase) && (!phoneOk || !thermOk)) || R.phase === "countdown" || R.phase === "saving";
  $("rec-btn-text").textContent = { idle: "Record", done: "Record again", countdown: "Get ready", recording: "Stop", saving: "Saving" }[R.phase];
  $("rec-cancel").hidden = !(R.phase === "countdown" || R.phase === "recording");
  $("studio-live").hidden = R.phase !== "recording";
  $("rec-duration").disabled = R.phase === "recording" || R.phase === "countdown";
  if (R.phase === "idle") { setRing(0); $("ring-big").textContent = l ? "Ready" : "–"; $("ring-small").textContent = l ? "press Record" : ""; }
  let note = "";
  if (s && !phoneOk) note = "The phone isn't sending data, so the recording would have no motion. Check Devices.";
  else if (s && !thermOk) note = "The thermal source isn't sending frames. Check Devices.";
  else if (s && !s.sensors.gyr.ok) note = "No gyroscope data. Recordings will only have acceleration. Add the gyroscope in Phyphox for better training data.";
  else if (s && ((s.sensors.thermal.info || {}).source || s.sensors.thermal.source) !== "mlx90640") note = "Thermal is simulated from the webcam, so these recordings are marked simulated and left out of training unless you allow them.";
  $("studio-note").textContent = note;
  renderResult();
}
function setRing(p) { $("ring-fill").style.strokeDashoffset = 326.7 * (1 - Math.max(0, Math.min(1, p))); }
function renderResult() {
  const box = $("rec-result"), r = R.result;
  box.hidden = !(R.phase === "done" && r);
  if (box.hidden) return;
  box.innerHTML = `<h4>${r.usable ? "Saved" : "Saved, but check this one"}: ${esc(recordName(r.label))} #${r.trial}</h4>
    <ul>${r.checks.map(([k, v, st]) => `<li data-s="${st}"><span>${k}</span><b>${v}</b></li>`).join("")}</ul>
    <div class="row"><button class="btn btn-quiet btn-sm" data-discard="${esc(r.file)}">Discard</button></div>`;
}
function renderStudioLive() {
  const s = S.status;
  $("rec-act").textContent = ACT_WORD[s.activity.label];
  if (R.phase === "recording" && s.recording.active) {
    $("live-frames").textContent = s.recording.thermal_frames;
    $("live-acc").textContent = s.recording.samples.acc || 0;
    $("live-gyr").textContent = s.recording.samples.gyr || 0;
  }
  if (R.phase === "recording" && !s.recording.active && performance.now() - R.started > 1500) finishRecording(null);   // stopped by the safety limit
  if (R.phase === "idle" || R.phase === "done") renderStudio();
}
async function startFlow() {
  if (!R.selected) return;
  if (R.phase === "recording") return stopRecording();
  if (R.phase !== "idle" && R.phase !== "done") return;
  R.duration = Number($("rec-duration").value);
  R.phase = "countdown"; R.result = null; renderStudio();
  for (const n of [3, 2, 1]) {
    if (R.phase !== "countdown") return;
    $("ring-big").textContent = n; $("ring-small").textContent = "get in position"; setRing((4 - n) / 3);
    beep(660, 0.08);
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (R.phase !== "countdown") return;
  try { await post("/api/record/start", { label: R.selected }); }
  catch (err) { toast(err.message); R.phase = "idle"; renderStudio(); return; }
  beep(990, 0.15);
  R.phase = "recording"; R.started = performance.now(); renderStudio();
  R.timer = setInterval(() => {
    const el = (performance.now() - R.started) / 1000;
    $("ring-big").textContent = el.toFixed(1);
    $("ring-small").textContent = R.duration ? `of ${R.duration} s` : "seconds";
    setRing(R.duration ? el / R.duration : (el % 10) / 10);
    if (R.duration && el >= R.duration) stopRecording();
  }, 100);
}
async function stopRecording() {
  if (R.phase !== "recording") return;
  clearInterval(R.timer); R.phase = "saving"; renderStudio();
  try { finishRecording(await post("/api/record/stop")); }
  catch (err) { toast(err.message); finishRecording(null); }
}
function finishRecording(result) {
  clearInterval(R.timer);
  R.result = result; R.phase = result ? "done" : "idle";
  if (result) { beep(520, 0.12); $("ring-big").textContent = "Saved"; $("ring-small").textContent = `${result.seconds} s of data`; setRing(1); }
  loadRecord();
}
$("rec-btn").addEventListener("click", startFlow);
$("rec-cancel").addEventListener("click", async () => {
  clearInterval(R.timer);
  if (R.phase === "recording") await post("/api/record/cancel").catch(() => {});
  R.phase = "idle"; renderStudio(); toast("Recording cancelled, nothing saved");
});
document.addEventListener("keydown", (e) => {
  if (S.view !== "record" || e.code !== "Space" || ["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(document.activeElement.tagName)) return;
  e.preventDefault(); startFlow();
});

/* ================================================================== devices */
const facts = (id, rows) => ($(id).innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join(""));
function hint(id, html) { $(id).hidden = !html; if (html) $(id).innerHTML = html; }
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
  if (!ph.ok && ph.problem) h = `<b>No data from the phone.</b> ${esc(ph.problem)}`;
  else if (!ph.ok) h = `<b>No data from the phone.</b> Check that Phyphox is open with <b>Remote access</b> on and measuring, that both devices are on the same Wi-Fi, and that <code>PHONE_URL</code> in config.py matches (now ${esc(ph.url)}).`;
  else if (!gy.ok) h = `<b>No gyroscope data.</b> Rotation is part of the model's input. In Phyphox, make a simple experiment with both <b>Accelerometer</b> and <b>Gyroscope</b>, and turn on remote access for that one.`;
  else if (ph.gravity === false) h = `<b>Acceleration without gravity.</b> Live detection still works, but training data should include gravity. Use the plain <b>Accelerometer</b> sensor, not linear acceleration.`;
  hint("dev-phone-hint", h);
  $("dev-thermal-title").textContent = info.label || "Thermal sensor";
  const tState = $("dev-thermal-state");
  tState.className = "dev-state " + (th.ok ? (info.simulated ? "warn" : "ok") : "bad");
  tState.textContent = th.ok ? (info.simulated ? "Running, simulated" : "Streaming") : "Not available";
  const f = th.features || {};
  facts("dev-thermal-facts", [
    ["Frame rate", th.ok ? `${th.fps.toFixed(1)} fps` : "–"], ["Method", esc(info.mode || "–")],
    ["Room temperature", f.ambient ? `${f.ambient} °C` : "–"], ["Person", f.present ? `${POSTURE_WORD[f.posture]}, ${f.area} warm cells` : "not in view"],
  ]);
  let t = "";
  if (th.error) t = `<b>${esc(th.error)}</b>` + ((info.source || th.source) === "webcam" ? " Close other apps using the webcam (Zoom, Teams, Camera), then wait a few seconds." : "");
  else if (info.calibrating) t = "<b>Learning the empty room.</b> Step out of the webcam's view for a few seconds.";
  else if (info.source === "webcam") t = "Simulated from the webcam until the MLX90640 arrives. Each webcam image is used to find the body and then thrown away. Only the 32×24 heat map is shown or recorded.";
  hint("dev-thermal-hint", t);
  $("dev-thermal-hint").classList.toggle("hint-quiet", !th.error && !info.calibrating);
  $("recal-btn").hidden = !info.can_recalibrate;
  const crashes = Object.entries(s.crashes || {}).map(([k, v]) => `${k} ×${v}`).join(", ");
  facts("dev-laptop-facts", [
    ["Running for", dur(s.uptime)], ["Detector", esc(s.detector)], ["Trained model", s.model_ready ? "model.tflite found" : "not trained yet"],
    ["Wait before alerting", `${s.settings.verification_sec} s`], ["Sensitivity", s.settings.sensitivity[0].toUpperCase() + s.settings.sensitivity.slice(1)],
    ["Recovered errors", crashes || "none"],
  ]);
}
$("recal-btn").addEventListener("click", async () => { await post("/api/recalibrate"); toast("Step out of view. Learning the empty room."); });

/* ================================================================== settings */
const form = $("settings-form");
function loadSettings() {
  fetch("/api/settings").then((r) => r.json()).then((st) => {
    form.room_name.value = st.room_name; form.person_name.value = st.person_name;
    form.verification_sec.value = st.verification_sec; $("verify-out").textContent = st.verification_sec + " s";
    form.querySelector(`[name=sensitivity][value=${st.sensitivity}]`).checked = true;
    form.sound.checked = !!st.sound;
    $("save-state").textContent = "";
    form.querySelectorAll("[data-err]").forEach((e) => (e.textContent = ""));
    renderNotifyState();
  });
}
form.verification_sec.addEventListener("input", () => ($("verify-out").textContent = form.verification_sec.value + " s"));
async function saveSettings() {
  const body = {
    room_name: form.room_name.value, person_name: form.person_name.value, verification_sec: Number(form.verification_sec.value),
    sensitivity: form.querySelector("[name=sensitivity]:checked").value, sound: form.sound.checked,
  };
  form.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  $("save-state").textContent = "Saving…";
  const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) {
    for (const [k, msg] of Object.entries(data.errors || {})) { const el = form.querySelector(`[data-err=${k}]`); if (el) el.textContent = msg; }
    $("save-state").textContent = "Not saved. Fix the field marked below.";
    return;
  }
  S.settings = data;
  if (data.sound) unlockAudio();
  syncSound();
  $("save-state").textContent = "All changes saved";
}
let saveTimer = null;
form.addEventListener("input", (e) => {
  clearTimeout(saveTimer);
  const typing = e.target.name === "room_name" || e.target.name === "person_name";
  $("save-state").textContent = "Saving…";
  saveTimer = setTimeout(saveSettings, typing ? 700 : 150);
});
form.addEventListener("submit", (e) => { e.preventDefault(); saveSettings(); });
$("test-sound").addEventListener("click", () => { unlockAudio(); chime(); });
function testAlert() { socket.emit("simulate_fall"); location.hash = "#/monitor"; $("content").scrollTop = 0; scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" }); toast("Test alert started"); }
$("test-alert").addEventListener("click", testAlert);
$("qa-test").addEventListener("click", testAlert);

/* ================================================================== sound + notifications */
let audio = null, alarmTimer = null;
function unlockAudio() {
  if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state === "suspended") audio.resume();
  S.soundUnlocked = true; syncSound();
}
function tone(f, start, len, vol = 0.35) {
  const o = audio.createOscillator(), g = audio.createGain();
  o.type = "triangle"; o.frequency.value = f;
  g.gain.setValueAtTime(0.0001, start); g.gain.exponentialRampToValueAtTime(vol, start + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, start + len);
  o.connect(g).connect(audio.destination); o.start(start); o.stop(start + len + 0.02);
}
function chime() { if (!audio) return; const t = audio.currentTime; [[880, 0], [660, .28], [880, .56], [660, .84]].forEach(([f, dt]) => tone(f, t + dt, .25)); }
function beep(f, len) { if (audio && S.soundUnlocked) tone(f, audio.currentTime, len, 0.2); }
function startAlarm() { stopAlarm(); if (!S.settings?.sound || !S.soundUnlocked) return; chime(); alarmTimer = setInterval(chime, 3500); }
function stopAlarm() { clearInterval(alarmTimer); alarmTimer = null; }
function syncSound() {
  const btn = $("sound-btn"), on = !!S.settings?.sound, live = on && S.soundUnlocked;
  btn.setAttribute("aria-pressed", live);
  btn.innerHTML = `<svg>${use(on ? "i-bell" : "i-bell-off")}</svg><span class="sr">Alert sound</span>`;
  btn.title = live ? "Alert sound is on" : on ? "Click once to allow the alert sound in this browser" : "Alert sound is off";
  btn.classList.toggle("attention", on && !S.soundUnlocked);
}
async function toggleSound() {
  const on = !!S.settings?.sound;
  if (on && !S.soundUnlocked) { unlockAudio(); chime(); toast("Alert sound is on"); return; }
  S.settings = await post("/api/settings", { sound: !on });
  if (S.settings.sound) { unlockAudio(); chime(); } else stopAlarm();
  syncSound(); toast(S.settings.sound ? "Alert sound is on" : "Alert sound is off");
}
$("sound-btn").addEventListener("click", toggleSound);
document.addEventListener("pointerdown", () => { if (S.settings?.sound && !S.soundUnlocked) { unlockAudio(); if (S.lastState === "confirmed") startAlarm(); } }, { once: true });
function notify(title, body) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try { new Notification(title, { body, requireInteraction: true, tag: "fallguard" }); } catch (e) { /* ignore */ }
}
function renderNotifyState() {
  const el = $("notify-state"), btn = $("notify-btn");
  if (!("Notification" in window)) { el.textContent = "This browser doesn't support desktop notifications."; btn.hidden = true; return; }
  const p = Notification.permission;
  btn.hidden = p === "granted";
  el.textContent = p === "granted" ? "Desktop notifications are on. A confirmed fall shows one even when this tab is in the background."
    : p === "denied" ? "Notifications are blocked for this page. Allow them in the browser's site settings."
    : "Get a desktop notification for a confirmed fall, even when this tab is in the background.";
}
$("notify-btn").addEventListener("click", async () => { await Notification.requestPermission(); renderNotifyState(); });

/* ------------------------------------------------------------------ start */
applyTheme(themePref());
syncSound();
route();
requestAnimationFrame(frame);
setTimeout(resizeCanvases, 50);
document.fonts?.ready.then(() => { readTheme(); resizeCanvases(); });
