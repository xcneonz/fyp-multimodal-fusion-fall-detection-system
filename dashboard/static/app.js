// FallGuard dashboard client.
// Socket events from dashboard/app.py:
//   status  (1/s)   sensor health, alert, activity, recording, latest events
//   thermal (~8/s)  32x24 frame + posture features + movement trail
//   imu     (~10/s) phone samples: motion, rotation, raw axes
"use strict";

const $ = (id) => document.getElementById(id);

/* ------------------------------------------------------------------ who is signed in
   The server decides what each role may do (dashboard/auth.py). The page only hides what a role can't use. */
const ME = window.ME || { role: "family", name: "" };
const ROLE = ME.role, IS_STAFF = ROLE === "admin" || ROLE === "caregiver", IS_FAMILY = ROLE === "family";
const ROLE_WORD = { admin: "Admin", caregiver: "Caregiver", family: "Family" };
document.querySelectorAll("[data-roles]").forEach((el) => { if (!el.dataset.roles.split(" ").includes(ROLE)) el.hidden = true; });

// every request carries the header the server checks against cross-site requests,
// and a signed-out session goes straight back to the sign-in page
const rawFetch = window.fetch.bind(window);
window.fetch = async (url, opts = {}) => {
  if ((opts.method || "GET").toUpperCase() !== "GET") opts.headers = { ...(opts.headers || {}), "X-Requested-With": "kinemera" };
  const r = await rawFetch(url, opts);
  if (r.status === 401) location.href = "/login";
  return r;
};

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
const POSTURE_WORD = { upright: "Upright", low: "Sitting or bending", lying: "Lying down", unclear: "Too close to tell", none: "Not in view" };
const ACT_WORD = { standing: "Standing", walking: "Walking", sitting: "Sitting", bending: "Bending", lying: "Lying down", away: "Not in view" };

// big headings shrink to fit their box instead of spilling out ("Disconnected" in a narrow panel)
function fitText(el) {
  if (!el || !el.clientWidth) return;
  el.style.fontSize = "";
  for (let i = 0; i < 3 && el.scrollWidth > el.clientWidth + 1; i++) {
    el.style.fontSize = `${parseFloat(getComputedStyle(el).fontSize) * (el.clientWidth / el.scrollWidth) * .98}px`;
  }
}
const fitAll = () => document.querySelectorAll(".fit").forEach(fitText);
addEventListener("resize", () => { clearTimeout(fitAll.t); fitAll.t = setTimeout(fitAll, 80); });

function toast(msg) {
  const el = $("toast");
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 3200);
}
async function post(url, body, method = "POST") {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || Object.values(data.errors || {})[0] || `request failed (${r.status})`); e.errors = data.errors; throw e; }
  return data;
}
const initials = (name) => (name || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const firstName = (name) => (name || "").trim().split(/\s+/)[0] || "";
const listNames = (arr) => arr.length <= 1 ? (arr[0] || "") : `${arr.slice(0, -1).join(", ")} and ${arr[arr.length - 1]}`;

/* ------------------------------------------------------------------ theme */
// colours for canvases come from the CSS tokens, so both themes stay in sync
const C = {};
function readTheme() {
  const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
  Object.assign(C, {
    ink: v("--ink"), inkHex: v("--ink"), bg: v("--bg"), ink2: v("--ink-2"), ink3: v("--ink-3"), ink4: v("--ink-4"),
    grid: v("--line"), grid2: v("--line"), line2: v("--line-2"), label: v("--ink-3"), empty: v("--ink-4"),
    t1: v("--t1"), t2: v("--t2"), t3: v("--t3"), ember: v("--ember"), tagBg: v("--tag-bg"),
    ok: v("--ok"), safe: v("--safe"), warn: v("--watch"), watch: v("--watch"), crit: v("--crit"), info: v("--info"),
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
const VIEWS = ["monitor", "events", "care", "record", "devices", "model", "people", "settings"];
const VIEW_ROLES = { record: ["admin"], devices: ["admin", "caregiver"], model: ["admin", "caregiver"], people: ["admin"] };
const canSee = (v) => !VIEW_ROLES[v] || VIEW_ROLES[v].includes(ROLE);
function route() {
  const [, v, id] = location.hash.match(/^#\/(\w+)(?:\/(\d+))?/) || [];
  const next = VIEWS.includes(v) && canSee(v) ? v : "monitor";
  if (next === "events" && id) { S.focusEvent = Number(id); if (S.view === "events") { history.replaceState(null, "", "#/events"); return loadEvents(); } }
  if (document.startViewTransition && !reduceMotion && S.routed && next !== S.view) document.startViewTransition(() => showView(next));
  else showView(next);
  S.routed = true;
}
function showView(next) {
  if (next !== "events" && typeof stopPlay === "function") stopPlay();
  if (next === "events" && S.focusEvent != null) history.replaceState(null, "", "#/events");
  S.view = next;
  document.body.dataset.view = S.view;
  VIEWS.forEach((name) => ($("view-" + name).hidden = name !== S.view));
  document.querySelectorAll("[data-nav]").forEach((a) => {
    if (a.dataset.nav === S.view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  if (S.view === "events") loadEvents();
  if (S.view === "settings") { loadSettings(); loadAccount(); }
  if (S.view === "record") loadRecord();
  if (S.view === "care") loadCare();
  if (S.view === "people") loadPeople();
  if (S.view === "model") loadModels();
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
  $("greeting").textContent = `${part}, ${firstName(ME.name)} · ${d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}`;
}
setInterval(tickClock, 1000); tickClock();

/* ------------------------------------------------------------------ socket */
socket.on("connect", () => { S.connected = true; renderStatus(); });
socket.on("connect_error", () => { fetch("/api/me").catch(() => {}); });     // signed out -> the fetch guard redirects
socket.on("disconnect", () => { S.connected = false; renderStatus(); });
socket.on("status", (s) => {
  S.status = s;
  if (!S.settings || JSON.stringify(S.settings) !== JSON.stringify(s.settings)) { S.settings = s.settings; syncSound(); }
  renderStatus();
  renderTop();
  renderRecent();
  renderActivity();
  renderCare();
  if (IS_STAFF) renderCamMeta();
  if (S.view === "devices") renderDevices();
  if (S.view === "model") renderAI();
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
    Object.assign(d, { icon: "i-unplug", kicker: "Monitoring stopped", title: "Disconnected",
      detail: "FallGuard on this laptop has stopped, so nothing is being watched right now." });
    d.short = "Nothing is being watched until the service is running again.";
  } else if (state === "paused") {
    const partial = s.coverage === "thermal_only";
    Object.assign(d, { icon: "i-pause", kicker: "Paused", title: partial ? "Partly watching" : "Not watching",
      detail: partial ? "The IMU isn't sending motion, so impacts can't be detected. The thermal camera still watches for falls to the floor." : "No data from the IMU or the thermal camera.",
      short: partial ? "No IMU data. Only falls to the floor can be seen." : "No data from either sensor.",
      actions: `<a class="btn btn-quiet" href="#/devices">Open Devices</a>` });
  } else if (state === "recording") {
    const r = s.recording;
    Object.assign(d, { icon: "i-record", kicker: "Fall alerts paused", title: "Recording",
      detail: `Recording “${esc(recordName(r.label))}” for training. Alerts come back as soon as it stops.`,
      short: `“${esc(recordName(r.label))}”. Alerts are paused until it stops.`,
      count: { num: r.elapsed.toFixed(1), label: "seconds recorded" },
      actions: S.view === "record" ? "" : `<a class="btn btn-quiet" href="#/record">Open recorder</a>` });
  } else if (state === "clear") {
    const act = s.activity.label, subject = name ? esc(name) : "Someone", av = aiView(s);
    let detail = act === "away" ? "No one in view right now." : av ? `${subject}: ${av.word.toLowerCase()}, says the AI.`
      : act === "lying" ? `${subject} is lying down.` : `${subject} is ${act}.`;
    if (s.alert.activity === "still" && s.alert.last_moved && ["sitting", "lying", "standing"].includes(act)) detail += ` Last movement ${ago(s.alert.last_moved)}.`;
    if (s.coverage === "motion_only") detail += " The thermal camera is offline, so posture can't be checked.";
    Object.assign(d, { icon: "i-check", kicker: s.coverage === "motion_only" ? "Watching with the IMU only" : "Watching with thermal and IMU", title: "All clear", detail });
  } else if (state === "watch") {
    const al = s.alert, left = Math.max(0, Math.ceil(al.lying_limit - al.lying_for));
    Object.assign(d, { icon: "i-fall", kicker: "Keeping an eye on it", title: "Lying down",
      detail: `${name ? esc(name) + " has" : "Someone has"} been lying down for ${dur(al.lying_for)} ${al.activity === "moving" ? "and is moving" : "without moving"}. If it goes on, the fall check starts automatically.`,
      short: `For ${dur(al.lying_for)}. The fall check starts in ${left} s.`,
      count: { num: left, label: "seconds until the fall check", progress: 100 * left / al.lying_limit } });
  } else if (state === "verifying") {
    const al = s.alert, left = Math.ceil(al.seconds_left);
    const how = al.trigger === "AI model" ? `The AI saw what looks like a fall at ${hm(al.started)}${al.confidence ? ` (${Math.round(al.confidence * 100)}% sure)` : ""}.`
      : al.trigger === "lying rule" ? "Lying still with no hard impact." : al.trigger === "posture drop" ? `Went from upright to lying at ${hm(al.started)}.` : `Impact detected at ${hm(al.started)}.`;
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
    d.detail += al.escalated ? ` The family has been alerted too: ${esc(al.escalate_reason.toLowerCase())}.`
      : ` If no one responds in ${clockDur(al.escalate_in)}, the family is alerted too.`;
  }
  if (IS_FAMILY) familyCopy(state, d);
  return d;
}

// family members see the same states in calmer words, without buttons they can't use
function familyCopy(state, d) {
  const s = S.status, name = who(), them = name ? esc(name) : "them", subject = name ? esc(name) : "They";
  const duty = (s && s.care ? s.care.on_duty : []).map((c) => esc(firstName(c.name)));
  d.actions = "";
  if (state === "offline") {
    d.detail = "This page can't reach the monitoring service right now, so it isn't updating."; d.short = d.detail;
  } else if (state === "paused") {
    d.detail = "The sensors aren't sending data right now, so falls can't be detected. The care team sees this on their screens too.";
    d.short = "The sensors aren't sending data right now.";
  } else if (state === "recording") {
    d.detail = "The care team is recording a short test. Alerts come back in a few seconds."; d.short = d.detail;
  } else if (state === "watch") {
    d.detail = `${subject} has been lying down for ${dur(s.alert.lying_for)} without moving much. If it goes on, the system checks for a fall by itself.`;
  } else if (state === "verifying") {
    d.detail = `Something that might be a fall was noticed at ${hm(s.alert.started)}. The system is checking whether ${name ? esc(name) : "they"} get${name ? "s" : ""} up before alerting anyone.`;
    d.short = `Checking whether ${name ? esc(name) + " gets" : "they get"} up.`;
    if (d.count) d.count.label = "seconds of checking left";
  } else if (state === "confirmed" && !s.alert.escalated) {
    const al = s.alert;
    Object.assign(d, { kicker: al.is_test ? "Care team alerted · test" : "Care team alerted", title: "Fall detected",
      detail: `${esc(s.settings.room_name)} at ${hm(al.started)}. ${duty.length ? `${listNames(duty)} ${duty.length > 1 ? "have" : "has"} been alerted.` : "The care team has been alerted."} If no one responds in time, you'll be alerted here.`,
      short: `${duty.length ? listNames(duty) : "The care team"} ${duty.length > 1 ? "have" : "has"} been alerted.`,
      count: { num: clockDur(al.escalate_in), label: "until you're alerted too", progress: 100 * al.escalate_in / al.escalate_after } });
  } else if (state === "confirmed") {
    const al = s.alert, noDuty = al.escalate_reason === "No caregiver was on duty";
    Object.assign(d, { kicker: al.is_test ? "Please help · test" : "Please help", title: "No one has responded",
      detail: `A fall was detected in ${esc(s.settings.room_name)} at ${hm(al.started)}, and ${noDuty ? "no caregiver is on duty right now" : "the care team hasn't responded"}. Please check on ${them}, or call someone nearby.`,
      short: `${noDuty ? "No caregiver is on duty." : "The care team hasn't responded."} Please check on ${them}.`,
      count: { num: clockDur(al.confirmed_for), label: "since the alert" },
      actions: `<button class="btn btn-crit" data-act="ack">I'm handling it</button>` });
  }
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
  const frozen = state === "offline" || (S.status && !S.status.sensors.thermal.ok);
  $("stage").classList.toggle("frozen", frozen);
  if (thermal.replayAt === null) $("live-text").textContent = frozen ? (state === "offline" ? "Offline" : "No signal") : "Live";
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
    fitText($("hero-title"));
    // the headline arrives by stretching out along the font's width axis
    const a = $("hero-title").animate?.([{ fontStretch: "75%", opacity: 0, filter: "blur(10px)", transform: "translateY(6px)" },
      { fontStretch: "116%", opacity: 1, filter: "blur(0)", transform: "none" }], { duration: reduceMotion ? 0 : 760, easing: "cubic-bezier(.23,1,.32,1)" });
    if (a) a.finished.then(() => fitText($("hero-title"))).catch(() => {});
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
  const actKey = state + (S.view === "record") + !!(s && s.alert.escalated);
  if ($("hero-actions").dataset.key !== actKey) { $("hero-actions").innerHTML = d.actions; $("hero-actions").dataset.key = actKey; }
  if (s) {
    setTicker($("fact-falls"), s.today.falls);
    setTicker($("fact-fa"), s.today.false_alarms);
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
    if (S.lastState && S.lastState !== "connecting") fireWave(state);
    if (state === "confirmed" && IS_FAMILY && !s.alert.escalated) notify("Fall detected", "The care team has been alerted. You'll be told here if no one responds.");
    if (["verifying", "confirmed"].includes(S.lastState) || state === "verifying") loadActivity();
    if (state === "verifying" && s.alert.started && !traces.motion.markers.includes(s.alert.started)) traces.motion.markers = [...traces.motion.markers, s.alert.started].slice(-3);
    S.lastState = state;
  }
  // the alarm sound: caregivers and admins for every confirmed fall, family only once it's escalated to them
  const alarm = state === "confirmed" && (IS_STAFF || s.alert.escalated);
  if (alarm !== !!S.alarm) {
    S.alarm = alarm;
    if (alarm) { startAlarm(); notify(IS_STAFF ? d.title : "No one has responded", IS_STAFF ? `${s.settings.room_name}. Please check on them now.` : `A fall was detected. Please check on ${who() || "them"}.`); }
    else stopAlarm();
  }
  $("nav-count").hidden = state !== "confirmed";
  $("nav-rec").hidden = state !== "recording";
}

// a ripple of the new status colour spreads out from the heat view when the status changes
function fireWave(state) {
  if (reduceMotion) return;
  const w = $("wave"), r = $("stage").getBoundingClientRect();
  const c = { verifying: C.watch, watch: C.watch, confirmed: C.crit, clear: C.safe || C.ok, recording: C.info }[state] || C.ink3;
  w.style.setProperty("--x", `${r.width ? r.left + r.width / 2 : innerWidth / 2}px`);
  w.style.setProperty("--y", `${r.height ? r.top + r.height / 2 : innerHeight / 2}px`);
  w.style.setProperty("--c", c);
  w.classList.remove("go"); void w.offsetWidth; w.classList.add("go");
}

function renderSheet(state, d) {
  const sheet = $("sheet"), open = state === "confirmed" && (IS_STAFF || S.status.alert.escalated);
  const wasOpen = !sheet.hidden;
  sheet.hidden = !open;
  if (!open) return;
  const al = S.status.alert;
  $("sheet-kicker").textContent = `${S.settings.room_name} · ${hm(al.started)}${al.is_test ? " · test" : ""}`;
  $("sheet-title").textContent = d.title;
  const care = S.status.care || {};
  if (IS_FAMILY) {
    $("sheet-detail").innerHTML = d.detail;
    $("sheet-ack").textContent = "I'm handling it";
    $("sheet-cancel").hidden = true;
  } else {
    $("sheet-detail").textContent = `${al.after_fall || "No movement after the fall"}. Please check on ${who() || "them"} now.`;
  }
  $("sheet-timer").textContent = clockDur(al.confirmed_for);
  // who to call: the caregivers for family, the family for caregivers once they've been brought in
  const people = IS_FAMILY ? [...(care.caregivers || [])].sort((a, b) => b.on_duty - a.on_duty) : al.escalated ? (care.family || []) : [];
  const withPhone = people.filter((p) => p.phone);
  const key = JSON.stringify(withPhone);
  if ($("sheet-contacts").dataset.key !== key) {
    $("sheet-contacts").dataset.key = key;
    $("sheet-contacts").innerHTML = withPhone.map((p) => `<li><a href="tel:${esc(p.phone.replace(/[^+\d]/g, ""))}"><svg>${use("i-call")}</svg><span><b>${esc(p.name)}</b>${esc(p.relationship || ROLE_WORD[IS_FAMILY ? "caregiver" : "family"])}${p.on_duty ? " · on duty" : ""}</span><em>${esc(p.phone)}</em></a></li>`).join("");
  }
  $("sheet-contacts").hidden = !withPhone.length;
  const esc2 = IS_STAFF ? (al.escalated ? ` The family has been alerted too.` : ` The family is alerted in ${clockDur(al.escalate_in)} if no one responds.`) : "";
  $("sheet-note").textContent = (!S.settings.sound ? "The alert sound is off." : S.soundUnlocked ? "The alert sound repeats until someone responds." : "Click anywhere on this page to allow the alert sound.") + esc2;
  fitText($("sheet-title"));
  if (!wasOpen) { $("sheet-ack").focus(); requestAnimationFrame(() => fitText($("sheet-title"))); requestAnimationFrame(() => startFallReplay(al.started)); }
}
function respond(act) {
  if (act === "cancel") { socket.emit("cancel_alert"); toast("Marked as a false alarm"); }
  if (act === "ack") { socket.emit("acknowledge_alert"); toast(IS_FAMILY ? "Thanks. Everyone can see you're handling it." : "Response recorded"); }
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
  const f = [...$("sheet").querySelectorAll("button, a[href]")].filter((x) => x.offsetParent), i = f.indexOf(document.activeElement);
  e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
});

// the browser tab icon is a tiny live heat map of the room, ringed in the status colour
const favCanvas = document.createElement("canvas"); favCanvas.width = favCanvas.height = 64;
function setFavicon(state) {
  const ring = { clear: "#5FE3C0", watch: "#FFC53D", verifying: "#FFC53D", confirmed: "#FF4D5E", recording: "#8EA2FF" }[state] || "#8A839E";
  const ctx = favCanvas.getContext("2d");
  ctx.clearRect(0, 0, 64, 64);
  ctx.save(); roundRect(ctx, 0, 0, 64, 64, 16); ctx.clip();
  if (thermal.last && state !== "offline") {
    paintRaw(thermal.last); ctx.imageSmoothingEnabled = true; ctx.drawImage(raw, -11, 0, 86, 64);
  } else { ctx.fillStyle = "#15111F"; ctx.fillRect(0, 0, 64, 64); }
  ctx.restore();
  ctx.lineWidth = 8; ctx.strokeStyle = ring; roundRect(ctx, 4, 4, 56, 56, 13); ctx.stroke();
  $("favicon").href = favCanvas.toDataURL("image/png");
}

/* ================================================================== top bar + device tiles */
function renderTop() {
  $("room-name").textContent = S.status.settings.room_name;
  if (!IS_STAFF) return;
  const s = S.status, ph = s.sensors.acc, gy = s.sensors.gyr, th = s.sensors.thermal, src = (th.info && th.info.source) || th.source;
  $("room-name").textContent = s.settings.room_name;
  setChip("pill-phone", ph.ok ? (ph.mock ? "warn" : "ok") : "bad", ph.ok ? "IMU" : "IMU offline", ph.mock ? "Simulated IMU data" : "");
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
// what the AI says, in words, and which pose/colour to show for it
const AI_WORD = { fall_forward: "Falling forward", fall_backward: "Falling backward", fall_side: "Falling sideways",
  fall_slow_collapse: "Collapsing", sit_quickly: "Sitting down", bend_pick_up: "Bending down", kneel: "Kneeling",
  lie_down_deliberate: "Lying down", walking: "Walking", running: "Running", stumble_recover: "Stumbled, recovered",
  jump: "Jumping", sit_on_floor: "Sitting on the floor", standing: "Standing" };
const AI_POSE = { fall_forward: "fall", fall_backward: "fall", fall_side: "fall", fall_slow_collapse: "fall",
  sit_quickly: "sitting", sit_on_floor: "sitting", bend_pick_up: "bending", kneel: "bending", lie_down_deliberate: "lying",
  walking: "walking", running: "walking", stumble_recover: "standing", jump: "standing", standing: "standing" };
const aiOn = (s) => s && s.ai && s.ai.active && s.ai.fresh && s.ai.top && s.activity.label !== "away";
// what to show for the AI: a fall only when it's confident AND the sensors back it up;
// otherwise its most likely everyday activity
function aiView(s) {
  if (!aiOn(s)) return null;
  const ai = s.ai, ev = ai.evidence || {}, alert = s.alert.state;
  const isFall = (k) => k.startsWith("fall");
  const backed = ai.fall_p >= ai.threshold && (ev.jolt || ev.low);
  let key = ai.top, p = ai.top_p;
  if (isFall(key) && !backed && alert === "idle") {
    const best = Object.entries(ai.probs || {}).filter(([k]) => !isFall(k)).sort((x, y) => y[1] - x[1])[0];
    if (best) { key = best[0]; p = best[1] / Math.max(1e-6, 1 - ai.fall_p); }     // share among everyday activities
  }
  return { key, p: Math.min(1, p), word: AI_WORD[key], pose: AI_POSE[key], fall_p: ai.fall_p, threshold: ai.threshold };
}

function renderActivity() {
  const s = S.status, a = s.activity, alert = s.alert.state;
  const ai = aiView(s);
  let act = ai ? ai.pose || a.label : a.label;
  if ((alert === "verifying" || alert === "confirmed") && (a.label === "lying" || s.alert.posture === "lying")) act = "fall";
  $("act").dataset.act = act;
  if (act !== shownAct) { poseFor(act); shownAct = act; }
  const word = alert === "confirmed" && act === "fall" ? "Fall detected" : alert === "verifying" && act === "fall" ? "Possible fall"
    : ai ? ai.word : act === "fall" ? "Possible fall" : ACT_WORD[act];
  const w = $("act-word");
  if (w.textContent !== word) { w.textContent = word; w.classList.remove("swap"); void w.offsetWidth; w.classList.add("swap"); fitText(w); }
  $("ai-line").hidden = !ai;
  if (ai) {
    $("ai-top-pct").textContent = `${Math.round(ai.p * 100)}%`;
    $("ai-fall-pct").textContent = `${Math.round(ai.fall_p * 100)}%`;
    $("ai-fall-bar").style.width = `${Math.round(ai.fall_p * 100)}%`;
    $("ai-thr").style.left = `${Math.round(ai.threshold * 100)}%`;
    $("ai-line").dataset.hot = ai.fall_p >= ai.threshold ? "1" : "0";
  }
  const name = who();
  $("act-for").textContent = act === "away" ? `Nobody in view for ${dur(a.for)}` : `${name ? name + ", " : ""}for ${dur(a.for)}`;
  const e = a.evidence || {};
  const camMove = e.thermal_speed > 1.3 ? ", moving across the room" : e.posture && e.posture !== "none" ? ", staying in place" : "";
  $("ev-camera").textContent = !s.sensors.thermal.ok ? "No thermal data" : !e.posture || e.posture === "none" ? "No one in view" : POSTURE_WORD[e.posture] + camMove;
  $("ev-phone").textContent = e.phone_moving === null || e.phone_moving === undefined ? "No IMU data"
    : e.walking_rhythm ? `Walking rhythm, ${e.step_hz} steps/s` : e.phone_moving ? "Moving" : "Still";
  actLog.push([Date.now() / 1000, ai ? (act === "fall" ? "lying" : act) : a.label]);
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
const thermal = { lo: null, hi: null, last: null, buf: [], replayAt: null, mode: "heat", tilt: .5, yaw: 0 };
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
  const top = H * (.1 + .3 * thermal.tilt), bottom = H * .9, yaw = thermal.yaw;
  ctx.fillStyle = "#07060C"; ctx.fillRect(0, 0, W, H);
  for (let r = 0; r < rows; r += step) {
    const depth = r / (rows - 1), scale = .58 + .42 * depth;
    const width = Math.min(W * .9, H * 1.5) * scale, x0 = (W - width) / 2 + (1 - depth) * yaw * W * .18, y0 = top + (bottom - top) * depth, amp = H * (.2 + .2 * thermal.tilt) * scale;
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
  $("live-text").textContent = on ? "Replay" : $("stage").classList.contains("frozen") ? "Offline" : "Live";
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

/* ---------------- 3D: drag to tilt and turn the landscape */
(() => {
  const st = $("stage"); let drag = null;
  st.addEventListener("pointerdown", (e) => {
    if (thermal.mode !== "terrain" || e.target.closest("button, input, .scrub")) return;
    drag = { x: e.clientX, y: e.clientY, tilt: thermal.tilt, yaw: thermal.yaw }; st.setPointerCapture(e.pointerId); st.classList.add("dragging");
  });
  st.addEventListener("pointermove", (e) => {
    if (!drag) return;
    thermal.tilt = Math.max(0, Math.min(1, drag.tilt - (e.clientY - drag.y) / 300));
    thermal.yaw = Math.max(-1, Math.min(1, drag.yaw + (e.clientX - drag.x) / 300));
    redrawThermal();
  });
  const end = () => { drag = null; st.classList.remove("dragging"); };
  st.addEventListener("pointerup", end); st.addEventListener("pointercancel", end);
})();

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
const replay = { from: 0, to: 0, alertT: 0, start: 0, raf: 0, src: null };
// The fall is replayed from the clip the server saved (works even if this page was opened after the fall);
// if that isn't ready yet, from what this page has buffered; if neither has the moment, the live view is shown.
async function startFallReplay(alertT) {
  cancelAnimationFrame(replay.raf);
  replay.alertT = alertT; replay.src = null;
  const ev = S.status && S.status.recent.find((e) => Math.abs(e.ts - alertT) < 2);
  if (ev && ev.has_clip) {
    const c = await fetch(`/api/clips/${ev.id}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (c && c.frames && c.frames.length) {
      const clip = prepClip(c);
      replay.src = (t) => { const ts = clip.thermal_ts; let lo = 0, hi = ts.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < t) lo = m + 1; else hi = m; } return clip.objs[lo]; };
      replay.from = Math.max(clip.t0, alertT - 8); replay.to = Math.min(clip.t0 + clip.dur, alertT + 5);
    }
  }
  if (!replay.src && thermal.buf.length && thermal.buf[0].t < alertT + 1) {
    replay.src = frameAt;
    replay.from = Math.max(thermal.buf[0].t, alertT - 8);
    replay.to = Math.min(thermal.buf[thermal.buf.length - 1].t, alertT + 3);
  }
  const hasReplay = !!replay.src && replay.to > replay.from + 1;
  document.querySelector(".replay-bar").hidden = !hasReplay;
  replay.start = performance.now();
  const tick = () => {
    if ($("sheet").hidden) return;
    if (!hasReplay) {
      drawScope($("sheet-thermal"), thermal.last, { overlay: true });
      $("replay-label").textContent = "Live view"; $("replay-time").textContent = "";
      replay.raf = requestAnimationFrame(tick); return;
    }
    const len = replay.to - replay.from, loop = len + 1.2;     // short pause at the end of each loop
    const el = ((performance.now() - replay.start) / 1000) % loop, t = replay.from + Math.min(el, len);
    drawScope($("sheet-thermal"), replay.src(t), { overlay: true });
    const rel = t - replay.alertT, mk = 100 * (replay.alertT - replay.from) / len;
    $("replay-progress").style.width = `${100 * (t - replay.from) / len}%`;
    $("replay-mark").hidden = mk < 0 || mk > 100;
    $("replay-mark").style.left = `${mk}%`;
    $("replay-label").textContent = rel < -0.4 ? "Before the fall" : rel < 0.8 ? "The fall" : "After the fall";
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
  const want = th.source || src;
  badge.textContent = th.ok || want !== src ? ({ webcam: "Webcam (simulated)", synthetic: "Test pattern", mlx90640: "Thermal camera" }[want] || want)
    : want === "mlx90640" ? "Thermal camera: not connected" : "Heat source";
  badge.dataset.sim = want === "mlx90640" ? "0" : "1";
  $("src-menu").querySelectorAll("[data-src]").forEach((x) => x.setAttribute("aria-checked", x.dataset.src === want));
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
  // longest unbroken rest (sitting or lying), and when it started
  let best = [0, null], run = [0, null], prev = null;
  for (const [m, st] of states) {
    const rest = st === "sitting" || st === "lying";
    if (rest && prev !== null && m === prev + 1 && run[0]) run[0]++;
    else run = rest ? [1, m] : [0, null];
    if (run[0] > best[0]) best = [...run];
    prev = rest ? m : null;
  }
  const first = falls === 0 ? "No falls today" : falls === 1 ? "1 fall today" : `${falls} falls today`;
  const alarms = fa ? `, ${fa} false alarm${fa > 1 ? "s" : ""}` : "";
  const walked = counts.walking ? ` ${dur(counts.walking * 60)} walking.` : "";
  const rest = best[0] >= 2 ? ` Longest rest ${dur(best[0] * 60)}, from ${hm(TL.activity.start + best[1] * 60)}.` : "";
  $("today-summary").textContent = states.length ? `${first}${alarms}.${walked}${rest}` : `${first}${alarms}. The activity band fills in minute by minute.`;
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
    case "cancelled": return `Marked a false alarm by ${e.responder ? esc(firstName(e.responder)) : "the caregiver"} after ${response(e)}`;
    case "confirmed": return [e.after_fall, posture].filter(Boolean).join(", ") + ". Waiting for someone to respond";
    case "acknowledged": return `${e.responder ? firstName(e.responder) + " responded" : "Responded"} in ${response(e)}${e.escalated_ts ? ", family alerted" : ""}`;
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
    const when = day !== "Today" ? new Date(e.ts * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : Date.now() / 1000 - e.ts < 3600 ? ago(e.ts).replace(" min ago", "m ago").replace(" s ago", "s ago") : "";
    return `<li data-tone="${k.tone}"><a class="ev-link" href="#/events/${e.id}" aria-label="Review: ${esc(k.title)} at ${hm(e.ts)}">
      <span class="ev-time">${hm(e.ts)}<small>${when}</small></span>
      <span class="ev-main"><b>${k.title}</b><span>${esc(eventDetail(e))}</span></span>
      <canvas class="ev-thumb" data-thumb="${e.has_clip ? e.id : ""}" width="64" height="48" aria-hidden="true"></canvas></a></li>`;
  }).join("") : `<li class="empty-row"><span class="empty">Nothing yet. Possible falls, false alarms and tests show up here.</span></li>`;
  $("recent-list").querySelectorAll("canvas[data-thumb]").forEach((cv) => drawThumb(cv, cv.dataset.thumb));
}
/* ================================================================== events: incident review
   Every event with a clip can be replayed (heat picture + phone motion, in sync, with slow motion),
   and saved as a labelled training example. */
const HOW = { "AI model": "Detected by the AI model", "impact rule": "Detected by impact", "lying rule": "Lying still too long", "posture drop": "Camera saw a drop to the floor", test: "Sent from the dashboard" };
const E = { rows: [], sel: null, clip: null, thumbs: new Map(), labels: null, playing: false, pos: 0, speed: 1, raf: 0, lastT: 0 };
const SPEEDS = [1, 0.5, 0.25];

function frameObj(frame, lo, hi) {
  const s = Float32Array.from(frame).sort(), amb = s[s.length >> 1];
  return { frame, lo: lo ?? amb - 1.5, hi: hi ?? Math.max(s[s.length - 1], amb + 8), features: { ambient: amb, present: false } };
}
function thumbFrame(id) {
  if (!E.thumbs.has(id)) E.thumbs.set(id, fetch(`/api/clips/${id}/thumb`).then((r) => (r.ok ? r.json() : null)).then((d) => d && d.frame).catch(() => null));
  return E.thumbs.get(id);
}
async function drawThumb(cv, id) {
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#07060C"; ctx.fillRect(0, 0, cv.width, cv.height);
  const f = id ? await thumbFrame(Number(id)) : null;
  if (!f) {      // no clip: a quiet dotted placeholder
    ctx.fillStyle = "rgba(255,255,255,.16)";
    for (let y = 6; y < cv.height; y += 9) for (let x = 6; x < cv.width; x += 9) { ctx.beginPath(); ctx.arc(x, y, .9, 0, 7); ctx.fill(); }
    return;
  }
  paintRaw(frameObj(f));
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(raw, 0, 0, cv.width, cv.height);
}

async function loadEvents() {
  const rows = await fetch(`/api/events?kind=${S.eventFilter}`).then((r) => r.json()).catch(() => []);
  E.rows = rows;
  $("events-body").innerHTML = rows.length ? rows.map((e) => {
    const k = eventKind(e), resp = response(e);
    return `<li><button class="incident-item" data-id="${e.id}" aria-pressed="${E.sel === e.id}">
      <canvas class="thumb" data-thumb="${e.has_clip ? e.id : ""}" width="128" height="96" aria-hidden="true"></canvas>
      <span class="ii-main"><b>${k.title}</b><span>${dayLabel(e.ts)}, ${hm(e.ts)}${resp ? ` · responded in ${resp}` : ""}</span><span class="muted">${esc(HOW[e.detector] || "")}</span></span>
      <i class="ii-dot" data-tone="${k.tone}"></i></button></li>`;
  }).join("") : `<li class="list-empty">No events match this filter.</li>`;
  $("events-body").querySelectorAll("canvas[data-thumb]").forEach((cv) => drawThumb(cv, cv.dataset.thumb));
  const want = S.focusEvent ?? E.sel ?? (rows[0] && rows[0].id);
  S.focusEvent = null;
  if (want != null && rows.some((r) => r.id === want)) selectEvent(want, false);
  else showIncident(null);
}
$("events-body").addEventListener("click", (e) => {
  const b = e.target.closest(".incident-item"); if (!b) return;
  selectEvent(Number(b.dataset.id), true);
});

async function selectEvent(id, userPicked) {
  E.sel = id;
  document.querySelectorAll(".incident-item").forEach((b) => b.setAttribute("aria-pressed", Number(b.dataset.id) === id));
  const e = E.rows.find((r) => r.id === id);
  stopPlay();
  E.clip = null;
  showIncident(e);
  if (userPicked && matchMedia("(max-width: 979px)").matches) $("incident").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  if (e && e.has_clip) {
    const c = await fetch(`/api/clips/${id}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (E.sel !== id) return;
    E.clip = c && c.frames && c.frames.length ? prepClip(c) : null;
  }
  setupPlayer(e);
}

function prepClip(c) {
  const first = c.frames[0], s = Float32Array.from(first).sort(), amb = s[s.length >> 1];
  let mx = -Infinity;
  for (const f of c.frames) for (const v of f) if (v > mx) mx = v;
  const lo = amb - 1.5, hi = Math.max(mx, amb + 8);
  c.objs = c.frames.map((f) => ({ frame: f, lo, hi, features: { ambient: amb, present: false } }));
  c.t0 = c.thermal_ts[0]; c.dur = Math.max(0.5, c.thermal_ts[c.thermal_ts.length - 1] - c.t0);
  return c;
}

function showIncident(e) {
  $("incident-empty").hidden = !!e;
  $("incident-body").hidden = !e;
  if (!e) return;
  const k = eventKind(e), posture = e.posture && e.posture !== "none" ? (POSTURE_WORD[e.posture] || e.posture).toLowerCase() : "";
  $("inc-kicker").textContent = `${dayLabel(e.ts)} at ${hms(e.ts)} · ${e.room}`;
  $("inc-title").textContent = k.title;
  requestAnimationFrame(() => fitText($("inc-title")));
  $("inc-tag").dataset.tone = k.tone;
  $("inc-tag").textContent = { crit: "Fall", ok: "No fall", warn: "Unresolved", test: "Test" }[k.tone];
  const steps = [[e.ts, "Possible fall", HOW[e.detector] || "", "warn"]];
  if (e.status === "verifying") steps.push([null, "Checking now", "Watching for movement before alerting.", "warn"]);
  if (e.status === "recovered") steps.push([null, "Got up by themselves", "Moved again in time, so no alert was sent.", "ok"]);
  if (e.status === "confirmed" || e.status === "acknowledged") steps.push([null, "Alert sent", [e.after_fall, posture].filter(Boolean).join(", ") || "No movement after the fall", "crit"]);
  if (e.status === "confirmed") steps.push([null, "Waiting for someone to respond", "", "crit"]);
  if (e.escalated_ts) steps.push([e.escalated_ts, "Family alerted", e.escalate_reason || "", "crit"]);
  if (e.status === "acknowledged") steps.push([e.resolved_ts, `${e.responder ? esc(e.responder) : "Someone"} responded`, `${response(e)} after the first warning.`, "ok"]);
  if (e.status === "cancelled") steps.push([e.resolved_ts, "Marked as a false alarm", `By ${e.responder ? e.responder : "the caregiver"}, ${response(e)} after the first warning.`, "ok"]);
  if (e.status === "interrupted") steps.push([null, "Monitoring stopped", "The dashboard was closed before anyone responded.", "warn"]);
  $("inc-steps").innerHTML = steps.map(([t, b, d, tone]) => `<li data-tone="${tone}"><time>${t ? hms(t) : ""}</time><b>${b}</b>${d ? `<span>${esc(d)}</span>` : ""}</li>`).join("");
  facts("inc-facts", [
    ["Detected by", esc((HOW[e.detector] || e.detector).replace("Detected by ", "").replace(/^./, (c) => c.toUpperCase()))],
    ["Impact", e.peak_accel ? `${e.peak_accel.toFixed(1)} m/s²` : "none measured"],
    ["Posture after", posture ? posture[0].toUpperCase() + posture.slice(1) : "–"],
    ["Response time", response(e) || "–"],
    ["Responded by", esc(e.responder || "–")],
  ]);
  $("inc-teach").hidden = !e.has_clip || !IS_STAFF;
  renderEventNotes(e);
}

/* ---------------- player */
function setupPlayer(e) {
  const has = !!E.clip;
  $("inc-noclip").hidden = has;
  $("player-bar").hidden = !has;
  $("inc-moment").hidden = !has;
  if (!has) { drawScope($("inc-thermal"), null, {}); return; }
  E.pos = Math.max(0, E.clip.event_ts - E.clip.t0 - 4);       // start a few seconds before the event
  fillTeach(e);
  renderClip();
  startPlay();
}
function clipFrameAt(sec) {
  const ts = E.clip.thermal_ts, t = E.clip.t0 + sec;
  let lo = 0, hi = ts.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < t) lo = m + 1; else hi = m; }
  return E.clip.objs[lo];
}
function renderClip() {
  const c = E.clip; if (!c) return;
  drawScope($("inc-thermal"), clipFrameAt(E.pos), { overlay: true });
  const rel = c.t0 + E.pos - c.event_ts;
  $("inc-time").textContent = `${rel >= 0 ? "+" : "−"}${Math.abs(rel).toFixed(1)} s`;
  $("inc-moment").textContent = rel < -0.4 ? "Before" : rel < 2 ? "The event" : "After";
  $("inc-moment").dataset.now = rel >= -0.4 && rel < 2 ? "1" : "0";
  $("inc-scrub").value = String(Math.round(1000 * E.pos / c.dur));
  drawClipMotion();
}
function drawClipMotion() {
  const cv = $("inc-motion"), k = fitCanvas(cv), ctx = cv.getContext("2d"), W = cv.width, H = cv.height, c = E.clip;
  ctx.clearRect(0, 0, W, H);
  if (!c) return;
  const xOf = (t) => ((t - c.t0) / c.dur) * W;
  // movement from the phone, as an area
  if (c.acc_ts && c.acc_ts.length) {
    const mx = Math.max(2, ...c.acc_dyn) * 1.1;
    ctx.beginPath(); ctx.moveTo(xOf(c.acc_ts[0]), H);
    c.acc_ts.forEach((t, i) => ctx.lineTo(xOf(t), H - 3 * k - (c.acc_dyn[i] / mx) * (H - 8 * k)));
    ctx.lineTo(xOf(c.acc_ts[c.acc_ts.length - 1]), H); ctx.closePath();
    const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, C.ember + "66"); g.addColorStop(1, C.ember + "08");
    ctx.fillStyle = g; ctx.fill();
    ctx.beginPath(); c.acc_ts.forEach((t, i) => { const x = xOf(t), y = H - 3 * k - (c.acc_dyn[i] / mx) * (H - 8 * k); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.strokeStyle = C.ember; ctx.lineWidth = 1.4 * k; ctx.stroke();
  } else {
    ctx.fillStyle = C.ink3; ctx.font = `500 ${11 * k}px Mona, sans-serif`; ctx.fillText("No IMU data in this clip", 8 * k, H / 2 + 4 * k);
  }
  // the moment the check started
  const ex = xOf(c.event_ts);
  ctx.strokeStyle = C.watch; ctx.lineWidth = 1.5 * k; ctx.setLineDash([3 * k, 3 * k]);
  ctx.beginPath(); ctx.moveTo(ex, 0); ctx.lineTo(ex, H); ctx.stroke(); ctx.setLineDash([]);
  // playhead
  const px = (E.pos / c.dur) * W;
  ctx.fillStyle = C.ink; ctx.fillRect(px - k, 0, 2 * k, H);
  ctx.beginPath(); ctx.arc(px, 4 * k, 4 * k, 0, 7); ctx.fill();
}
function startPlay() {
  if (!E.clip) return;
  E.playing = true; E.lastT = performance.now();
  $("inc-play").innerHTML = `<svg>${use("i-stop")}</svg>`; $("inc-play").setAttribute("aria-label", "Pause");
  cancelAnimationFrame(E.raf);
  const step = (now) => {
    if (!E.playing || S.view !== "events") return;
    E.pos += ((now - E.lastT) / 1000) * E.speed; E.lastT = now;
    if (E.pos > E.clip.dur) E.pos = 0;
    renderClip();
    E.raf = requestAnimationFrame(step);
  };
  E.raf = requestAnimationFrame(step);
}
function stopPlay() {
  E.playing = false; cancelAnimationFrame(E.raf);
  $("inc-play").innerHTML = `<svg>${use("i-play")}</svg>`; $("inc-play").setAttribute("aria-label", "Play");
}
$("inc-play").addEventListener("click", () => (E.playing ? stopPlay() : startPlay()));
$("inc-scrub").addEventListener("input", (e) => { if (!E.clip) return; stopPlay(); E.pos = (Number(e.target.value) / 1000) * E.clip.dur; renderClip(); });
$("inc-speed").addEventListener("click", () => {
  E.speed = SPEEDS[(SPEEDS.indexOf(E.speed) + 1) % SPEEDS.length];
  $("inc-speed").textContent = `${E.speed}×`.replace("0.", ".");
  toast(E.speed === 1 ? "Normal speed" : `Slow motion, ${E.speed}×`);
});

/* ---------------- teach the model */
async function fillTeach(e) {
  if (!E.labels) E.labels = await fetch("/api/record").then((r) => r.json()).then((d) => d.labels).catch(() => []);
  const sel = $("inc-label"), daily = E.labels.filter((l) => l.kind === "daily"), falls = E.labels.filter((l) => l.kind === "fall");
  sel.innerHTML = `<option value="">What really happened?</option><optgroup label="A fall">${falls.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join("")}</optgroup>`
    + `<optgroup label="Not a fall">${daily.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join("")}</optgroup>`;
  const saved = E.clip && E.clip.saved;
  $("inc-save").disabled = false;
  $("inc-save").textContent = saved ? "Save again" : "Save to training data";
  $("inc-teach-help").textContent = saved
    ? `Saved as “${(E.labels.find((l) => l.id === saved.label) || { name: saved.label }).name}” (${saved.file}).`
    : e && e.detector !== "test" && ["recovered", "cancelled"].includes(e.status)
      ? "This was a false alarm. Saving it as the activity it really was teaches the model not to alert on it again."
      : "Save this clip as a training example, labelled with what really happened.";
  if (saved) sel.value = saved.label;
}
$("inc-save").addEventListener("click", async () => {
  const label = $("inc-label").value;
  if (!label) { toast("Choose what really happened first"); $("inc-label").focus(); return; }
  try {
    const r = await post(`/api/clips/${E.sel}/save`, { label });
    E.clip.saved = { label, file: r.file };
    toast(`Saved to training data as ${r.file}`);
    fillTeach(E.rows.find((x) => x.id === E.sel));
  } catch (err) { toast(err.message); }
});
$("event-filter").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  S.eventFilter = b.dataset.kind;
  $("event-filter").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
  E.sel = null;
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
  fitText($("studio-name"));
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
  if (s && !phoneOk) note = "The IMU isn't sending data, so the recording would have no motion. Check Devices.";
  else if (s && !thermOk) note = "The thermal source isn't sending frames. Check Devices.";
  else if (s && !s.sensors.gyr.ok) note = "No gyroscope data, so recordings will only have acceleration. Check Devices.";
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
  phState.textContent = ph.ok ? (ph.mock ? "Simulated" : "Streaming") : "No data";
  facts("dev-phone-facts", [
    ["Accelerometer", ph.ok ? `${ph.rate.toFixed(0)} samples/s` : "–"],
    ["Gyroscope", gy.ok ? `${gy.rate.toFixed(0)} samples/s` : "not received"],
    ["Gravity included", ph.gravity === null ? "–" : ph.gravity ? "Yes" : "No"],
    ["Last sample", ago(ph.last)],
    ["Source", ph.mock ? "Simulated" : "Phone (Phyphox)"],
  ]);
  let h = "";
  // plain sentence for everyone; the technical reason sits in a collapsed "Technical details"
  const tech = (txt) => `<details><summary>Technical details</summary>${txt}</details>`;
  if (!ph.ok) h = `<b>No data from the IMU.</b> Open Phyphox on the phone and turn on remote access.`
    + tech(`${ph.problem ? esc(ph.problem) + " " : ""}Phone address: <code>${esc(ph.url)}</code> (PHONE_URL in config.py). Both devices must be on the same network.`);
  else if (!gy.ok) h = `<b>No gyroscope data.</b> Use a Phyphox experiment that records both the accelerometer and the gyroscope.`;
  else if (ph.gravity === false) h = `<b>Acceleration without gravity.</b> Use the plain accelerometer in Phyphox, not linear acceleration.`;
  hint("dev-phone-hint", h);
  $("dev-thermal-title").textContent = "Thermal camera";
  const switching = info.source && th.source && info.source !== th.source;
  $("mini-thermal").classList.toggle("frozen", !th.ok || switching);
  $("thermal-switch").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x.dataset.src === th.source));
  const tState = $("dev-thermal-state");
  tState.className = "dev-state " + (switching ? "warn" : th.ok ? (info.simulated ? "warn" : "ok") : "bad");
  tState.textContent = switching ? "Switching…" : th.ok ? ({ webcam: "Simulated from the webcam", synthetic: "Test pattern" }[info.source] || "Streaming from the MLX90640")
    : th.error ? "Not available" : "Connecting…";
  const f = th.features || {};
  facts("dev-thermal-facts", [
    ["Frame rate", th.ok ? `${th.fps.toFixed(1)} fps` : "–"],
    ["Room temperature", f.ambient ? `${f.ambient} °C` : "–"], ["Person", f.present ? `${POSTURE_WORD[f.posture]}, ${f.area} warm cells` : "not in view"],
  ]);
  let t = "";
  if (th.error && th.source === "mlx90640") t = `<b>${esc(th.error.split(". ")[0])}.</b> ${esc(th.error.split(". ").slice(1).join(". "))}`;
  else if (th.error) t = `<b>The ${th.source === "webcam" ? "webcam" : "thermal source"} isn't available.</b> ${th.source === "webcam" ? "Close other apps using the webcam, then wait a few seconds." : "Check that it's plugged in."}<details><summary>Technical details</summary>${esc(th.error)}</details>`;
  else if (info.source === "mlx90640" && !th.ok && info.status) t = `<b>Camera connected, no frames yet.</b> ${esc(info.status)}`;
  else if (info.calibrating) t = "<b>Learning the empty room.</b> Step out of view for a few seconds.";
  else if (info.source === "webcam") t = "Simulated from the webcam until the thermal camera arrives. Only the 32×24 heat map is kept, never the picture.";
  hint("dev-thermal-hint", t);
  $("dev-thermal-hint").classList.toggle("hint-quiet", !th.error && !info.calibrating);
  $("recal-btn").hidden = !info.can_recalibrate;
  const crashes = Object.entries(s.crashes || {}).map(([k, v]) => `${k} ×${v}`).join(", ");
  facts("dev-laptop-facts", [
    ["Running for", dur(s.uptime)], ["Detector", esc(s.detector)], ["Trained model", s.model_ready ? "model.tflite found" : "not trained yet"],
    ["Wait before alerting", `${s.settings.verification_sec} s`], ["Sensitivity", s.settings.sensitivity[0].toUpperCase() + s.settings.sensitivity.slice(1)],
    ["Restarted after an error", crashes || "never"],
  ]);
}
// switching the heat source: from the Devices page, or the menu on the Home heat view (admin)
const SRC_NAME = { webcam: "the webcam", mlx90640: "the thermal camera", synthetic: "the test pattern" };
async function switchSource(src) {
  try {
    await post("/api/thermal-source", { source: src });
    toast(`Switching to ${SRC_NAME[src]}`);
    document.querySelectorAll("#thermal-switch [data-src], #src-menu [data-src]").forEach((x) =>
      x.setAttribute(x.getAttribute("role") === "radio" ? "aria-checked" : "aria-checked", x.dataset.src === src));
    if (S.status) S.status.sensors.thermal.source = src;
  } catch (err) { toast(err.message); }
}
$("thermal-switch").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-src]"); if (!b || b.getAttribute("aria-checked") === "true") return;
  switchSource(b.dataset.src);
});
function setSrcMenu(open) {
  $("src-menu").hidden = !open;
  $("thermal-badge").setAttribute("aria-expanded", open);
  if (open) ($("src-menu").querySelector('[aria-checked="true"]') || $("src-menu").querySelector("[data-src]")).focus();
}
if (ROLE === "admin") {
  $("src-pick").classList.add("can-switch");
  $("thermal-badge").title = "Change the heat source";
  $("thermal-badge").addEventListener("click", (e) => { e.stopPropagation(); setSrcMenu($("src-menu").hidden); });
  $("src-menu").addEventListener("click", (e) => {
    const b = e.target.closest("[data-src]"); if (!b) return;
    setSrcMenu(false);
    if (b.getAttribute("aria-checked") !== "true") switchSource(b.dataset.src);
  });
  document.addEventListener("click", (e) => { if (!e.target.closest("#src-pick")) setSrcMenu(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("src-menu").hidden) { setSrcMenu(false); $("thermal-badge").focus(); } });
} else {
  $("thermal-badge").tabIndex = -1;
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
    form.escalate_after_sec.value = st.escalate_after_sec; form.escalate_if_no_duty.checked = !!st.escalate_if_no_duty;
    renderEscalation();
    if (IS_FAMILY) document.querySelector("#view-settings .view-head p").textContent = "Your details, password and notifications.";
    $("save-state").textContent = "";
    $("save-state").hidden = IS_FAMILY;
    form.querySelectorAll("[data-err]").forEach((e) => (e.textContent = ""));
    renderNotifyState();
  });
}
form.verification_sec.addEventListener("input", () => ($("verify-out").textContent = form.verification_sec.value + " s"));
const minSec = (sec) => sec < 60 ? `${sec} s` : sec % 60 ? `${Math.floor(sec / 60)} min ${sec % 60} s` : `${sec / 60} min`;
function renderEscalation() {
  const sec = Number(form.escalate_after_sec.value);
  $("esc-out").textContent = minSec(sec);
  $("chain-family").textContent = `If no one responds in ${minSec(sec)}${form.escalate_if_no_duty.checked ? ", or straight away when no caregiver is on duty" : ""}`;
}
form.escalate_after_sec.addEventListener("input", renderEscalation);
form.escalate_if_no_duty.addEventListener("change", renderEscalation);
async function saveSettings() {
  const body = {
    room_name: form.room_name.value, person_name: form.person_name.value, verification_sec: Number(form.verification_sec.value),
    sensitivity: form.querySelector("[name=sensitivity]:checked").value, sound: form.sound.checked,
    escalate_after_sec: Number(form.escalate_after_sec.value), escalate_if_no_duty: form.escalate_if_no_duty.checked,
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


/* ================================================================== people and roles
   Account menu, on duty / off duty, the care team card on Home, the care log, People (admin) and account settings. */

/* ---------------- account menu */
function renderMe() {
  $("me-avatar").textContent = $("me-avatar-lg").textContent = initials(ME.name);
  $("me-name").textContent = ME.name;
  $("me-role").textContent = [ROLE_WORD[ROLE], ME.relationship].filter(Boolean).join(" · ");
}
renderMe();
async function signOut() { await post("/api/logout").catch(() => {}); location.href = "/login"; }
$("me-signout").addEventListener("click", signOut);
$("signout-2").addEventListener("click", signOut);
$("me-account").addEventListener("click", () => ($("me-menu").open = false));
document.addEventListener("click", (e) => { if (!e.target.closest("#me-menu")) $("me-menu").open = false; });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("me-menu").open) { $("me-menu").open = false; $("me-menu").querySelector("summary").focus(); } });

/* ---------------- on duty / off duty (caregivers) */
function onDutyNow() {
  const c = S.status && S.status.care;
  return c ? c.on_duty.some((x) => x.id === ME.id) : !!ME.on_duty;
}
function renderDuty() {
  if (ROLE !== "caregiver") return;
  const on = onDutyNow(), b = $("duty-btn");
  b.dataset.s = on ? "ok" : "";
  b.setAttribute("aria-pressed", on);
  b.querySelector("span").textContent = on ? "On duty" : "Off duty";
  b.title = on ? "Alerts come to you first. Click to go off duty." : "You're off duty. Click to get alerts first.";
  $("me-duty").checked = on;
  $("me-duty-help").textContent = on ? "Alerts come to you first" : "Turn on to get alerts first";
}
async function setDuty(on) {
  try {
    const u = await post("/api/me/duty", { on_duty: on });
    ME.on_duty = u.on_duty;
    if (S.status && S.status.care) {
      const rest = S.status.care.on_duty.filter((x) => x.id !== ME.id);
      S.status.care.on_duty = on ? [...rest, { id: ME.id, name: ME.name, phone: ME.phone }] : rest;
    }
    renderDuty(); renderCare(true);
    toast(on ? "You're on duty. Alerts come to you first." : "You're off duty.");
  } catch (err) { toast(err.message); renderDuty(); }
}
$("duty-btn").addEventListener("click", () => setDuty(!onDutyNow()));
$("me-duty").addEventListener("change", (e) => setDuty(e.target.checked));

/* ---------------- care team card on Home */
function renderCare(force) {
  const s = S.status; if (!s || !s.care) return;
  const c = s.care, key = JSON.stringify([c, Math.floor(Date.now() / 30000)]);
  renderDuty();
  const open = c.open_requests || [];
  $("nav-req").hidden = !IS_STAFF || !open.length;
  $("nav-req").textContent = open.length;
  if (!force && key === S.careKey) return;
  S.careKey = key;
  const name = who() || "them";
  $("duty-list").innerHTML = c.on_duty.length ? c.on_duty.map((p) => `<li><span class="avatar">${esc(initials(p.name))}</span>
      <span class="who"><b>${esc(p.name)}${p.id === ME.id ? " (you)" : ""}</b><small>${esc(p.relationship || "Caregiver")} · on duty</small></span>
      ${p.phone && p.id !== ME.id ? `<a class="icon-btn call" href="tel:${esc(p.phone.replace(/[^+\d]/g, ""))}" title="Call ${esc(p.phone)}" aria-label="Call ${esc(p.name)}"><svg>${use("i-call")}</svg></a>` : ""}</li>`).join("")
    : `<li class="nobody"><span class="avatar off">–</span><span class="who"><b>No caregiver on duty</b><small>${IS_FAMILY ? "If a fall happens, you'll be alerted straight away." : ROLE === "caregiver" ? "Go on duty to get alerts first." : "Falls go straight to the family."}</small></span></li>`;
  const lc = c.last_checkin;
  $("last-check").innerHTML = lc ? `<p class="lc-when"><svg>${use("i-heart")}</svg>Last check-in ${ago(lc.ts)} by ${esc(firstName(lc.author))}</p><blockquote>${esc(lc.text)}</blockquote>`
    : `<p class="lc-when muted">No check-ins yet today.</p>`;
  const mine = open.filter((r) => r.author === ME.name);
  if (IS_FAMILY) {
    $("care-requests").innerHTML = mine.length ? `<p class="req-wait"><i class="pulse"></i>You asked for a check-in ${ago(mine[mine.length - 1].ts)}. Waiting for a reply.</p>` : "";
    $("care-actions").innerHTML = mine.length ? "" : `<button class="btn btn-quiet btn-block" type="button" id="ask-quick"><svg>${use("i-hand")}</svg>Ask for a check-in on ${esc(name)}</button>`;
    $("ask-quick")?.addEventListener("click", () => askCheckin(""));
  } else {
    $("care-requests").innerHTML = open.map((r) => `<a class="req" href="#/care"><i class="pulse"></i><span><b>${esc(firstName(r.author))} asked for a check-in</b><small>${ago(r.ts)}${r.text ? ` · “${esc(r.text)}”` : ""}</small></span><svg>${use("i-chevron")}</svg></a>`).join("");
    $("care-actions").innerHTML = "";
  }
  $("care").dataset.attention = open.length && IS_STAFF ? "1" : "0";
}
async function askCheckin(text) {
  try { await post("/api/care", { kind: "request", text }); toast("Asked for a check-in. You'll be told when someone replies."); renderCareSoon(); }
  catch (err) { toast(err.message); }
}
function renderCareSoon() {
  fetch("/api/status").then((r) => r.json()).then((st) => { if (st && st.care) { S.status.care = st.care; renderCare(true); } }).catch(() => {});
  if (S.view === "care") loadCare();
}
socket.on("care", (m) => {
  if (IS_STAFF && m.kind === "request") { notify("Check-in requested", `${m.author} asked for a check-in.`); beep(740, .18); toast(`${m.author} asked for a check-in`); }
  if (IS_FAMILY && m.kind === "request_done" && m.for === ME.id) { notify("Check-in done", `${m.author}: ${m.text}`); toast(`${firstName(m.author)} replied: ${m.text}`); }
  if (IS_FAMILY && m.kind === "checkin") toast(`${firstName(m.author)} checked in`);
  renderCareSoon();
});

/* ---------------- care log page */
const CL = { notes: [], events: [], filter: "all", kind: "checkin" };
async function loadCare() {
  const [care, events] = await Promise.all([
    fetch("/api/care").then((r) => r.json()).catch(() => null),
    fetch("/api/events").then((r) => r.json()).catch(() => []),
  ]);
  if (!care) return;
  Object.assign(CL, { notes: care.notes, events, contacts: care.contacts, summary: care.summary });
  const name = who() || "her";
  $("care-intro").textContent = IS_FAMILY ? `How ${name === "her" ? "things are" : name + " is"} doing: check-ins from the care team, and any alerts.`
    : "Check-ins, notes and alerts in one place. Family members can read check-ins and notes.";
  $("composer-text").placeholder = CL.kind === "checkin" ? `How is ${name} doing? e.g. Had lunch, watching TV` : "Anything the next person should know";
  renderRequests(); renderTeam(); renderFeed();
}
function renderRequests() {
  const open = CL.notes.filter((n) => n.kind === "request" && !n.done_ts).reverse();
  const list = IS_FAMILY ? open.filter((n) => n.author === ME.name) : open;
  $("requests").hidden = !list.length;
  $("requests-title").textContent = IS_FAMILY ? "Your request" : `Waiting for a reply (${list.length})`;
  $("request-list").innerHTML = list.map((r) => `<li data-id="${r.id}">
      <p><b>${IS_FAMILY ? "You" : esc(r.author)}</b> asked ${ago(r.ts)}${r.text ? `: “${esc(r.text)}”` : ""}</p>
      ${IS_STAFF ? `<form class="reply" data-id="${r.id}"><input maxlength="600" placeholder="Your reply, e.g. Checked, she's resting" aria-label="Reply to ${esc(r.author)}"><button class="btn btn-primary btn-sm" type="submit">Reply</button></form>` : `<p class="muted">The caregiver on duty will reply here.</p>`}</li>`).join("");
}
$("request-list").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.closest(".reply"), text = f.querySelector("input").value;
  try { await post(`/api/care/${f.dataset.id}/done`, { text }); toast("Reply sent"); renderCareSoon(); } catch (err) { toast(err.message); }
});
function renderTeam() {
  const cg = CL.contacts.caregiver, fam = CL.contacts.family;
  const row = (p, role) => `<li><span class="avatar${role === "caregiver" && !p.on_duty ? " off" : ""}">${esc(initials(p.name))}</span>
    <span class="who"><b>${esc(p.name)}${p.id === ME.id ? " (you)" : ""}</b><small>${esc(p.relationship || ROLE_WORD[role])}${role === "caregiver" ? (p.on_duty ? " · on duty" : " · off duty") : ""}</small></span>
    ${p.phone ? `<a class="phone" href="tel:${esc(p.phone.replace(/[^+\d]/g, ""))}">${esc(p.phone)}</a>` : ""}</li>`;
  $("team-list").innerHTML = (cg.length ? cg.map((p) => row(p, "caregiver")).join("") : `<li class="muted">No caregivers yet.</li>`)
    + (fam.length ? `<li class="team-sep">Family</li>` + fam.map((p) => row(p, "family")).join("") : "");
}
const NOTE_LOOK = {
  checkin: { icon: "i-heart", tone: "ok", label: "Checked in" },
  note: { icon: "i-notebook", tone: "info", label: "Note" },
  request: { icon: "i-hand", tone: "warn", label: "Asked for a check-in" },
  event: { icon: "i-notebook", tone: "info", label: "Note on an alert" },
};
function renderFeed() {
  const items = [];
  if (CL.filter !== "alerts") for (const n of CL.notes) items.push({ ts: n.ts, n });
  if (CL.filter !== "care") for (const e of CL.events) if (e.status !== "verifying") items.push({ ts: e.ts, e });
  items.sort((a, b) => b.ts - a.ts);
  let day = "", html = "";
  for (const it of items.slice(0, 200)) {
    const d = dayLabel(it.ts);
    if (d !== day) { html += `<li class="feed-day">${d}</li>`; day = d; }
    if (it.n) {
      const n = it.n, look = NOTE_LOOK[n.kind] || NOTE_LOOK.note;
      const label = n.kind === "event" ? `<a href="#/events/${n.event_id}">Note on an alert</a>` : look.label;
      html += `<li class="feed-item" data-tone="${n.kind === "request" && n.done_ts ? "ok" : look.tone}"><span class="fi-icon"><svg>${use(look.icon)}</svg></span>
        <div class="fi-body"><p class="fi-head"><b>${esc(n.author)}</b><span>${label}</span><time>${hm(n.ts)}</time></p>
        ${n.text ? `<p class="fi-text">${esc(n.text)}</p>` : ""}
        ${n.kind === "request" ? (n.done_ts ? `<p class="fi-reply"><b>${esc(n.done_by)}</b> replied at ${hm(n.done_ts)}: ${esc(n.done_text || "")}</p>` : `<p class="fi-reply waiting"><i class="pulse"></i>Waiting for a reply</p>`) : ""}</div></li>`;
    } else {
      const e = it.e, k = eventKind(e);
      html += `<li class="feed-item alert" data-tone="${k.tone}"><span class="fi-icon"><svg>${use(k.icon)}</svg></span>
        <div class="fi-body"><p class="fi-head"><b>${k.title}</b><time>${hm(e.ts)}</time></p><p class="fi-text">${esc(eventDetail(e))}</p>
        ${(e.notes || []).map((n) => `<p class="fi-reply"><b>${esc(n.author)}</b>: ${esc(n.text)}</p>`).join("")}
        <a class="link" href="#/events/${e.id}">Review<svg>${use("i-chevron")}</svg></a></div></li>`;
    }
  }
  $("feed").innerHTML = html || `<li class="list-empty">${CL.filter === "alerts" ? "No alerts yet." : IS_STAFF ? "Nothing here yet. Post the first check-in on the left." : "Nothing here yet. Check-ins from the care team show up here."}</li>`;
}
$("feed-filter").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  CL.filter = b.dataset.kind;
  $("feed-filter").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
  renderFeed();
});
$("composer-kind").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  CL.kind = b.dataset.kind;
  $("composer-kind").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
  $("composer-quick").hidden = CL.kind !== "checkin";
  $("composer-btn").textContent = CL.kind === "checkin" ? "Post check-in" : "Post note";
  $("composer-text").setAttribute("aria-label", CL.kind === "checkin" ? "Check-in message" : "Note");
  $("composer-text").placeholder = CL.kind === "checkin" ? `How is ${who() || "she"} doing? e.g. Had lunch, watching TV` : "Anything the next person should know";
});
$("composer-quick").addEventListener("click", (e) => {
  const b = e.target.closest(".pill"); if (!b) return;
  const t = $("composer-text");
  t.value = t.value.trim() ? `${t.value.trim().replace(/\.$/, "")}. ${b.textContent}.` : `${b.textContent}.`;
  t.focus();
});
$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await post("/api/care", { kind: CL.kind, text: $("composer-text").value });
    $("composer-text").value = "";
    toast(CL.kind === "checkin" ? "Check-in posted" : "Note posted");
    renderCareSoon();
  } catch (err) { toast(err.message); $("composer-text").focus(); }
});
$("ask-form").addEventListener("submit", async (e) => { e.preventDefault(); await askCheckin($("ask-text").value); $("ask-text").value = ""; });

/* ---------------- notes on an incident (Events page) */
function renderEventNotes(e) {
  const notes = e.notes || [];
  $("inc-notes").hidden = !notes.length && !IS_STAFF;
  $("inc-note-list").innerHTML = notes.length ? notes.map((n) => `<li><span class="avatar">${esc(initials(n.author))}</span><div><p><b>${esc(n.author)}</b><time>${dayLabel(n.ts)}, ${hm(n.ts)}</time></p><p>${esc(n.text)}</p></div></li>`).join("")
    : `<li class="muted">No notes yet. Say what you found, so the family and the next shift know.</li>`;
}
$("inc-note-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const t = $("inc-note-text");
  try { await post(`/api/events/${E.sel}/note`, { text: t.value }); t.value = ""; toast("Note added"); S.focusEvent = E.sel; loadEvents(); }
  catch (err) { toast(err.message); t.focus(); }
});

/* ---------------- People (admin) */
const P = { users: [], edit: null };
async function loadPeople() {
  const [list, log] = await Promise.all([fetch("/api/users").then((r) => r.json()).catch(() => []), fetch("/api/audit").then((r) => r.json()).catch(() => [])]);
  P.users = list;
  $("people-list").innerHTML = list.map((u) => `<li class="person${u.active ? "" : " is-off"}"><button type="button" data-id="${u.id}" aria-label="Edit ${esc(u.name)}">
      <span class="avatar${u.role === "caregiver" && !u.on_duty ? " off" : ""}">${esc(initials(u.name))}</span>
      <span class="who"><b>${esc(u.name)}${u.id === ME.id ? " (you)" : ""}</b><small>@${esc(u.username)}${u.relationship ? " · " + esc(u.relationship) : ""}${u.phone ? " · " + esc(u.phone) : ""}</small></span>
      <span class="person-tags"><span class="role-tag" data-role="${u.role}">${ROLE_WORD[u.role]}</span>
        ${!u.active ? `<span class="state-tag off">Can't sign in</span>` : u.must_change ? `<span class="state-tag warn">Temporary password</span>` : u.role === "caregiver" && u.on_duty ? `<span class="state-tag ok">On duty</span>` : ""}</span>
      <span class="person-seen">${u.last_login_ts ? "Signed in " + ago(u.last_login_ts) : "Never signed in"}</span></button></li>`).join("");
  $("audit-body").innerHTML = log.length ? log.slice(0, 60).map((l) => `<tr><td class="when"><b>${hm(l.ts)}</b><span>${dayLabel(l.ts)}</span></td><td>${esc(l.who)}</td><td>${esc(l.action)}</td><td class="sub">${esc(l.detail)}</td></tr>`).join("")
    : `<tr><td colspan="4" class="empty">Nothing yet.</td></tr>`;
}
const pf = $("person-form");
function openPerson(u) {
  P.edit = u || null;
  $("person-panel").hidden = false;
  $("pp-title").textContent = u ? u.name : "Add person";
  $("pp-username").hidden = !!u;
  $("pp-active").hidden = !u;
  $("pp-reset").hidden = !u;
  $("pp-save").textContent = u ? "Save changes" : "Add person";
  $("pp-temp").hidden = true;
  pf.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  pf.name.value = u ? u.name : ""; pf.username.value = ""; pf.phone.value = u ? u.phone : ""; pf.relationship.value = u ? u.relationship : "";
  pf.querySelector(`[name=role][value=${u ? u.role : "caregiver"}]`).checked = true;
  pf.active.checked = u ? u.active : true;
  (u ? pf.name : pf.name).focus();
  if (matchMedia("(max-width: 979px)").matches) $("person-panel").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
}
function showTemp(name, pw) {
  $("pp-temp").hidden = false;
  $("pp-temp").innerHTML = `<p>Temporary password for <b>${esc(name)}</b>. Give it to them in person or by message. They'll choose their own when they sign in. It won't be shown again.</p>
    <div class="temp-row"><code id="temp-code">${esc(pw)}</code><button type="button" class="btn btn-quiet btn-sm" id="temp-copy">Copy</button></div>`;
  $("temp-copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(pw); toast("Copied"); }
    catch (e) { const r = document.createRange(); r.selectNodeContents($("temp-code")); getSelection().removeAllRanges(); getSelection().addRange(r); toast("Selected. Press Ctrl+C to copy"); }
  });
}
$("add-person").addEventListener("click", () => openPerson(null));
$("pp-close").addEventListener("click", () => { $("person-panel").hidden = true; });
$("people-list").addEventListener("click", (e) => { const b = e.target.closest("button[data-id]"); if (b) openPerson(P.users.find((u) => u.id === Number(b.dataset.id))); });
pf.addEventListener("submit", async (e) => {
  e.preventDefault();
  pf.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  const body = { name: pf.name.value, role: pf.querySelector("[name=role]:checked").value, phone: pf.phone.value, relationship: pf.relationship.value };
  try {
    if (P.edit) {
      body.active = pf.active.checked;
      const u = await post(`/api/users/${P.edit.id}`, body, "PATCH");
      toast("Saved"); P.edit = u; $("pp-title").textContent = u.name;
    } else {
      body.username = pf.username.value;
      const r = await post("/api/users", body);
      toast(`${r.user.name} added`);
      P.edit = r.user; openPerson(r.user); showTemp(r.user.name, r.temp_password);
    }
    loadPeople();
  } catch (err) {
    for (const [k, msg] of Object.entries(err.errors || {})) { const el = pf.querySelector(`[data-err=${k}]`); if (el) el.textContent = msg; }
    if (!err.errors) toast(err.message);
  }
});
$("pp-reset").addEventListener("click", async () => {
  if (!P.edit) return;
  try { const r = await post(`/api/users/${P.edit.id}/reset`); showTemp(P.edit.name, r.temp_password); loadPeople(); }
  catch (err) { toast(err.message); }
});

/* ---------------- my account (Settings page, every role) */
const af = $("account-form");
function loadAccount() {
  af.name.value = ME.name; af.phone.value = ME.phone || "";
  af.current.value = af.new.value = "";
  af.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  $("phone-help").textContent = IS_FAMILY ? "Shown to the care team, so they can reach you if something happens." : "Shown to the family and on the alert screen, so people know who to call.";
}
function fieldErrors(form, err) {
  for (const [k, msg] of Object.entries(err.errors || {})) { const el = form.querySelector(`[data-err=${k}]`); if (el) el.textContent = msg; }
  if (!err.errors) toast(err.message);
}
af.addEventListener("submit", async (e) => {
  e.preventDefault();
  af.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  try { const u = await post("/api/me", { name: af.name.value, phone: af.phone.value }); Object.assign(ME, u); renderMe(); tickClock(); toast("Details saved"); }
  catch (err) { fieldErrors(af, err); }
});
$("pw-save").addEventListener("click", async () => {
  af.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  try { await post("/api/me/password", { current: af.current.value, new: af.new.value }); af.current.value = af.new.value = ""; toast("Password changed. Other devices are signed out."); }
  catch (err) { fieldErrors(af, err); }
});


/* ================================================================== AI model page */
const M = { data: null, img: null };
const MODEL_NAME = { cnn3d: "3D-CNN fusion", cnn_lstm: "CNN + LSTM fusion", random_forest: "Random Forest" };
const pct = (v) => v == null || isNaN(v) ? "–" : v > 0.99 && v < 1 ? `${(v * 100).toFixed(1)}%` : `${Math.round(v * 100)}%`;
async function loadModels() {
  const d = await fetch("/api/models").then((r) => r.json()).catch(() => null);
  if (!d) return;
  M.data = d;
  const act = d.active;
  $("model-cards").innerHTML = d.models.length ? d.models.map((m) => {
    const k = m.metrics || {};
    return `<article class="model-card${m.name === act ? " is-active" : ""}">
      <header><div><h4>${esc(MODEL_NAME[m.name] || m.name)}</h4><p>${esc(m.description || "")}</p></div>
        ${m.name === act ? `<span class="state-tag ok">${d.loaded ? "Running" : "Selected"}</span>` : ROLE === "admin" ? `<button class="btn btn-quiet btn-sm" data-use="${m.name}" type="button">Use this model</button>` : ""}</header>
      <dl class="model-stats">
        <div><dt>Falls caught</dt><dd>${pct(k.fall_sensitivity)}</dd></div>
        <div><dt>No false alarm</dt><dd>${pct(k.fall_specificity)}</dd></div>
        <div><dt>Activity accuracy</dt><dd>${pct(k.accuracy)}</dd></div>
        ${k.phone_off_specificity != null ? `<div><dt>Phone off: caught / no false alarm</dt><dd>${pct(k.phone_off_sensitivity)} / ${pct(k.phone_off_specificity)}</dd></div>` : ""}
        <div><dt>Speed</dt><dd>${k.ms_per_window != null ? k.ms_per_window + " ms" : "–"}</dd></div>
      </dl>
      <p class="model-foot">${k.size_kb != null ? `${k.size_kb >= 1024 ? (k.size_kb / 1024).toFixed(1) + " MB" : Math.round(k.size_kb) + " KB"} · ` : ""}trained ${m.trained_at ? ago(m.trained_at) : ""}</p>
    </article>`;
  }).join("") : `<p class="muted">No trained models yet. Run <code>python -m model.compare</code>.</p>`;
  const first = d.models.find((m) => m.name === act) || d.models[0];
  $("ai-test-note").textContent = first ? `Scores on ${first.test_people?.length || "the"} test people the models never trained on${first.test_is_synthetic ? " (synthetic data: a pipeline check, not real-world results)" : ""}.` : "";
  const imgs = d.images.slice().sort((a, b) => (a === "comparison.png" ? -1 : b === "comparison.png" ? 1 : a.localeCompare(b)));
  const label = (f) => f === "comparison.png" ? "Side by side" : `Mix-ups: ${MODEL_NAME[f.replace("confusion_", "").replace(".png", "")] || f}`;
  $("ai-img-tabs").innerHTML = imgs.map((f) => `<button role="tab" type="button" data-img="${f}" aria-selected="${f === (M.img || imgs[0])}">${esc(label(f))}</button>`).join("");
  showImg(M.img && imgs.includes(M.img) ? M.img : imgs[0]);
  const pc = (d.models.find((m) => m.name === act) || {}).per_class || {};
  $("ai-pc-note").textContent = `For ${MODEL_NAME[act] || act || "the active model"}, on the test people.`;
  $("ai-pc-body").innerHTML = Object.entries(pc).filter(([, v]) => v.windows).sort((a, b) => b[1].f1 - a[1].f1).map(([k, v]) =>
    `<tr><td>${esc(AI_WORD[k] || k)}${k.startsWith("fall") ? ' <span class="role-tag" data-role="admin">fall</span>' : ""}</td><td class="num">${pct(v.recall)}</td><td class="num">${pct(v.precision)}</td><td class="num">${v.f1.toFixed(2)}</td><td class="num">${v.windows}</td></tr>`).join("")
    || `<tr><td colspan="5" class="empty">No results yet.</td></tr>`;
  const st = S.settings || {};
  $("ai-threshold").value = st.ai_threshold ?? 0.6; $("ai-thr-out").textContent = pct(Number($("ai-threshold").value));
  $("ai-mode").querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", b.dataset.mode === (st.detector_mode || "ai")));
  renderAI();
}
function showImg(f) {
  M.img = f;
  $("ai-img-tabs").querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", b.dataset.img === f));
  if (!f) { $("ai-img").hidden = true; return; }
  $("ai-img").hidden = false;
  $("ai-img").src = `/api/models/image/${encodeURIComponent(f)}?t=${M.data?.models?.[0]?.trained_at || 0}`;
  $("ai-img").alt = f === "comparison.png" ? "Bar chart comparing the three models" : "Confusion matrix: which activities the model mixes up";
  $("ai-img-cap").textContent = f === "comparison.png" ? "Accuracy across all activities, falls caught, no false alarm, fall F1, and false alarms with the phone off, per model."
    : "Rows are what really happened, columns are what the model said. The diagonal is right; everything else is a mix-up.";
}
$("ai-img-tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-img]"); if (b) showImg(b.dataset.img); });
$("model-cards").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-use]"); if (!b) return;
  b.disabled = true; b.textContent = "Loading…";
  try { await post("/api/models/active", { name: b.dataset.use }); toast(`Now using ${MODEL_NAME[b.dataset.use]}`); }
  catch (err) { toast(err.message); }
  loadModels();
});
$("ai-threshold").addEventListener("input", () => ($("ai-thr-out").textContent = pct(Number($("ai-threshold").value))));
$("ai-threshold").addEventListener("change", async () => {
  try { S.settings = await post("/api/settings", { ai_threshold: Number($("ai-threshold").value) }); toast(`Fall check starts at ${pct(S.settings.ai_threshold)}`); }
  catch (err) { toast(err.message); }
});
$("ai-mode").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-mode]"); if (!b) return;
  try { S.settings = await post("/api/settings", { detector_mode: b.dataset.mode });
    $("ai-mode").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
    toast(b.dataset.mode === "ai" ? "The AI model now decides when to check" : "Back to the old rules"); }
  catch (err) { toast(err.message); }
});
function renderAI() {
  const s = S.status; if (!s || !s.ai) return;
  const ai = s.ai, thr = ai.threshold ?? 0.6;
  const st = !ai.ready ? ["bad", ai.loading ? "Loading the model…" : "No model running"] : !ai.active ? ["warn", "Model loaded, old rules in charge"]
    : ai.fresh ? ["ok", `${MODEL_NAME[ai.name] || ai.name} running`] : ["warn", "Waiting for sensor data"];
  $("ai-status").className = "ai-status dev-state " + st[0]; $("ai-status").textContent = st[1];
  $("ai-speed").textContent = ai.ms ? `${ai.ms} ms per prediction` : "";
  const fp = ai.fresh ? ai.fall_p : null;
  $("ai-big").textContent = fp == null ? "–" : pct(fp);
  $("ai-big").dataset.hot = fp != null && fp >= thr ? "1" : "0";
  const ev = ai.evidence || {};
  $("ai-big-label").textContent = !ai.ready ? (ai.error || "No trained model found") : fp == null ? "Waiting for sensor data"
    : fp >= thr && ai.blocked_recently ? "Above the threshold, but the sensors disagree (no jolt, not on the floor), so no alarm"
    : fp >= thr ? "Above the threshold: a fall check starts if the sensors agree" : `Below the ${pct(thr)} threshold`;
  $("ai-evidence").innerHTML = `<span data-on="${ev.jolt ? 1 : 0}">Phone jolt ${ev.imu ? `${ev.peak ?? 0} m/s²` : "no data"}</span>`
    + `<span data-on="${ev.low ? 1 : 0}">Thermal posture: ${esc(POSTURE_WORD[ev.posture] || "–")}</span>`;
  const probs = ai.probs || {};
  const rows = Object.entries(probs).sort((a, b) => b[1] - a[1]);
  $("ai-bars").innerHTML = rows.length ? rows.map(([k, v], i) => `<li data-fall="${k.startsWith("fall") ? 1 : 0}"${i === 0 ? ' data-top="1"' : ""}>
      <span class="ab-name">${esc(AI_WORD[k] || k)}</span><i class="ab-track"><i style="width:${Math.max(0.5, v * 100).toFixed(1)}%"></i></i><b>${pct(v)}</b></li>`).join("")
    : `<li class="muted">${ai.ready ? "Waiting for the first prediction…" : "The model isn't running."}</li>`;
  drawSpark(ai.fall_history || [], thr);
}
function drawSpark(hist, thr) {
  const cv = $("ai-spark"), k = fitCanvas(cv), ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const now = Date.now() / 1000, x = (t) => W - ((now - t) / 30) * W, y = (v) => H - 4 * k - v * (H - 8 * k);
  ctx.strokeStyle = C.grid; ctx.lineWidth = k;
  for (const v of [0, .5, 1]) { ctx.beginPath(); ctx.moveTo(0, y(v)); ctx.lineTo(W, y(v)); ctx.stroke(); }
  ctx.setLineDash([4 * k, 4 * k]); ctx.strokeStyle = C.crit; ctx.beginPath(); ctx.moveTo(0, y(thr)); ctx.lineTo(W, y(thr)); ctx.stroke(); ctx.setLineDash([]);
  const pts = hist.filter(([t]) => now - t <= 30);
  if (pts.length < 2) return;
  ctx.beginPath(); pts.forEach(([t, v], i) => (i ? ctx.lineTo(x(t), y(v)) : ctx.moveTo(x(t), y(v))));
  ctx.lineTo(x(pts[pts.length - 1][0]), H); ctx.lineTo(x(pts[0][0]), H); ctx.closePath();
  const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, C.ember + "55"); g.addColorStop(1, C.ember + "05"); ctx.fillStyle = g; ctx.fill();
  ctx.beginPath(); pts.forEach(([t, v], i) => (i ? ctx.lineTo(x(t), y(v)) : ctx.moveTo(x(t), y(v))));
  ctx.strokeStyle = C.ember; ctx.lineWidth = 2 * k; ctx.stroke();
  const [lt, lv] = pts[pts.length - 1]; ctx.fillStyle = lv >= thr ? C.crit : C.ember; ctx.beginPath(); ctx.arc(x(lt), y(lv), 3.5 * k, 0, 7); ctx.fill();
}

/* ------------------------------------------------------------------ focus view
   Full screen, just the heat view and the status in huge type: for a wall screen, or a demo. */
function setFocus(on) {
  document.body.classList.toggle("focus", on);
  $("focus-btn").innerHTML = `<svg>${use(on ? "i-shrink" : "i-expand")}</svg><span class="sr">${on ? "Leave focus view" : "Focus view"}</span>`;
  $("focus-btn").title = on ? "Leave focus view (F)" : "Focus view (F)";
  if (on && S.view !== "monitor") location.hash = "#/monitor";
  try {
    if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  } catch (e) { /* fullscreen not allowed here */ }
  requestAnimationFrame(() => { resizeCanvases(); fitAll(); });
}
$("focus-btn").addEventListener("click", () => setFocus(!document.body.classList.contains("focus")));
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && document.body.classList.contains("focus")) setFocus(false); });
document.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() !== "f" || e.ctrlKey || e.metaKey || e.altKey || ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
  setFocus(!document.body.classList.contains("focus"));
});

/* ------------------------------------------------------------------ start */
applyTheme(themePref());
syncSound();
route();
requestAnimationFrame(frame);
setTimeout(resizeCanvases, 50);
document.fonts?.ready.then(() => { readTheme(); resizeCanvases(); fitAll(); });
