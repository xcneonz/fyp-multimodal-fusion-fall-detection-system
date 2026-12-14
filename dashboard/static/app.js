"use strict";

const $ = (id) => document.getElementById(id);

const ME = window.ME || { role: "family", name: "", caps: [], invite_roles: [] };
const ROLE = ME.role, CAPS = new Set(ME.caps || []);
const can = (cap) => CAPS.has(cap);
const LIVE = can("monitor");
const HEAT = LIVE || can("heat_view");
const EDIT_ROOM = can("configure") || can("room_settings");
const CAN_PICK_HEAT = can("heat_sensor");
const SRC_TAG = { webcam: "Thermal sensor 32×24", webcam80: "Thermal sensor 80×62" };
const MODE = window.MODE === "home" ? "home" : "centre", HOME = MODE === "home";
const ROLE_WORD = { admin: "Admin", caregiver: "Caregiver", family: "Family" };
const roleWord = (u) => HOME && u.is_primary ? "Main account" : ROLE_WORD[u.role];
const onCall = (al) => HOME || ROLE !== "caregiver" || onDutyNow() || !!(al && al.escalated);
const respondsTo = (al) => can("respond") && onCall(al);
const OUTCOME_WORD = { fall: "Real fall", false_alarm: "False alarm" };
document.querySelectorAll("[data-cap]").forEach((el) => { if (!el.dataset.cap.split(" ").some(can)) el.hidden = true; });
document.querySelectorAll("[data-care]").forEach((el) => { if (el.dataset.care !== MODE) el.hidden = true; });
const SETTABLE = new Set(window.SETTABLE || []);
document.querySelectorAll("[data-setting]").forEach((el) => { if (!SETTABLE.has(el.dataset.setting)) el.hidden = true; });
document.querySelectorAll("#settings-form > fieldset").forEach((f) => {
  const fields = f.querySelectorAll("[data-setting]");
  if (fields.length && [...fields].every((x) => x.hidden)) f.hidden = true;
});
const editable = (key) => {
  const el = document.querySelector(`[data-setting="${key}"]`);
  return SETTABLE.has(key) && !!el && !el.closest("[hidden]:not(.view)");
};
if (!can("devices")) document.querySelectorAll('a.chip[href="#/devices"]').forEach((a) => a.removeAttribute("href"));
if (can("family_alerts")) document.querySelector("#sound-local").closest("label").querySelector("small").textContent = "Only on this phone or computer. Plays once when a caregiver confirms a real fall.";

const rawFetch = window.fetch.bind(window);
window.fetch = async (url, opts = {}) => {
  if ((opts.method || "GET").toUpperCase() !== "GET") opts.headers = { ...(opts.headers || {}), "X-Requested-With": "kinemera" };
  const r = await rawFetch(url, opts);
  if (r.status === 401) location.href = "/login?expired=1&next=" + encodeURIComponent(location.hash);
  return r;
};

const socket = io();
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

const S = {
  status: null, connected: false, view: "monitor", settings: null,
  soundUnlocked: false, lastState: null, recentKey: "", eventFilter: "all",
};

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

function fitText(el) {
  if (!el || !el.clientWidth) return;
  el.style.fontSize = "";
  for (let i = 0; i < 3 && el.scrollWidth > el.clientWidth + 1; i++) {
    el.style.fontSize = `${parseFloat(getComputedStyle(el).fontSize) * (el.clientWidth / el.scrollWidth) * .98}px`;
  }
}
const fitAll = () => document.querySelectorAll(".fit").forEach(fitText);
addEventListener("resize", () => { clearTimeout(fitAll.t); fitAll.t = setTimeout(fitAll, 80); });

function toast(msg, kind = "ok") {
  const el = $("toast");
  el.textContent = msg; el.dataset.kind = kind;
  el.hidden = true; void el.offsetWidth; el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 3200);
}
async function post(url, body, method = "POST") {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || Object.values(data.errors || {})[0] || `request failed (${r.status})`); e.errors = data.errors; throw e; }
  return data;
}
function needsText(btn, field, when = () => true) {
  const sync = () => { btn.disabled = when() && !field.value.trim(); };
  field.addEventListener("input", sync); sync();
  return sync;
}
const initials =(name) => (name || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
const TITLES = /^(nurse|dr\.?|doctor|mdm\.?|madam|mr\.?|mrs\.?|ms\.?|miss|mx\.?|sister|sr\.?|prof\.?|encik|puan|cik|tuan|uncle|auntie|aunty)$/i;
const firstName = (name) => {
  const w = (name || "").trim().split(/\s+/).filter(Boolean);
  while (w.length > 1 && TITLES.test(w[0])) w.shift();
  return w[0] || "";
};
const listNames = (arr) => arr.length <= 1 ? (arr[0] || "") : `${arr.slice(0, -1).join(", ")} and ${arr[arr.length - 1]}`;

const C = {};
function readTheme() {
  const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
  Object.assign(C, {
    ink: v("--ink"), bg: v("--bg"), ink3: v("--ink-3"), ink4: v("--ink-4"),
    grid: v("--line"), grid2: v("--line"), label: v("--ink-3"), empty: v("--ink-4"),
    t1: v("--t1"), t2: v("--t2"), t3: v("--t3"), ember: v("--ember"),
    ok: v("--ok"), warn: v("--watch"), watch: v("--watch"), crit: v("--crit"), info: v("--info"),
    act: { standing: v("--a-standing"), walking: v("--a-walking"), sitting: v("--a-sitting"), bending: v("--a-bending"), lying: v("--a-lying") },
  });
  C.trace = S.lastState === "verifying" ? C.watch : C.ember; C.trace2 = C.info;
}
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
function applyTheme(pref) {
  const dark = pref === "dark" || (pref === "auto" && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.pref = pref;
  $("theme-pick").querySelectorAll("[data-theme]").forEach((b) => b.setAttribute("aria-checked", b.dataset.theme === pref));
  readTheme();
  sizePerimeter();
  drawTimeline();
  redrawThermal();
}
const themePref = () => document.documentElement.dataset.pref || "auto";
$("theme-pick").addEventListener("click", (e) => {
  const b = e.target.closest("[data-theme]"); if (!b) return;
  const next = b.dataset.theme;
  try { localStorage.setItem("fg-theme", next); } catch (err) { }
  if (document.startViewTransition && !reduceMotion) document.startViewTransition(() => applyTheme(next)); else applyTheme(next);
});
darkQuery.addEventListener("change", () => { if (themePref() === "auto") applyTheme("auto"); });

const VIEWS = ["monitor", "events", "care", "record", "devices", "model", "users", "residents", "settings", "setup", "help"];
const VIEW_CAPS = { care: "care_read", record: "research", model: "research", devices: "devices", users: "manage_users", residents: "manage_users", setup: "configure" };
const canSee = (v) => !VIEW_CAPS[v] || can(VIEW_CAPS[v]);
function route() {
  if (location.hash === "#/people") return history.replaceState(null, "", "#/users"), route();
  const [, v, id] = location.hash.match(/^#\/(\w+)(?:\/(\d+))?/) || [];
  const next = VIEWS.includes(v) && canSee(v) ? v : "monitor";
  if (next === "events" && id) { S.focusEvent = Number(id); if (S.view === "events") { history.replaceState(null, "", "#/events"); return loadEvents(); } }
  const changed = next !== S.view || !S.routed;
  showView(next);
  if (changed) enter($("view-" + next));
  S.routed = true;
}
function showView(next) {
  if (next !== "events" && typeof stopPlay === "function") stopPlay();
  if (next === "events" && S.focusEvent != null) history.replaceState(null, "", "#/events");
  S.view = next;
  S.enteredAt = performance.now();
  document.body.dataset.view = S.view;
  VIEWS.forEach((name) => ($("view-" + name).hidden = name !== S.view));
  document.querySelectorAll("[data-nav]").forEach((a) => {
    if (a.dataset.nav === S.view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  moveIndicators(!S.routed);
  if (S.view === "events") loadEvents();
  if (S.view === "settings") { loadSettings(); loadAccount(); }
  if (S.view === "record") { socket.emit("record_page"); loadRecord(); }
  if (S.view === "care") loadCare();
  if (S.view === "users") loadPeople();
  if (S.view === "model") loadModels();
  if (S.view === "monitor") loadActivity();
  if (S.view === "care") { careSeen(); if (can("care_write") && !HOME) loadReport($("care-report")); }
  if (S.view === "residents") loadResidents();
  if (S.status) renderStatus();
  requestAnimationFrame(() => { resizeCanvases(); watchSegs(); });
  if (S.view === "monitor") redrawThermal();
  scrollTo(0, 0);
  if (typeof onView === "function") onView(S.view);
}
addEventListener("hashchange", route);

function enter(view) {
  if (reduceMotion || !view || !view.animate) return;
  view.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
}
function moveIndicators(instant) {
  const ind = $("nav-ind"), a = document.querySelector('.nav-list a[aria-current="page"]');
  if (ind && a && a.offsetParent) {
    ind.classList.toggle("instant", !!instant);
    ind.style.setProperty("--y", `${a.offsetTop}px`); ind.style.height = `${a.offsetHeight}px`; ind.style.opacity = 1;
  } else if (ind) ind.style.opacity = 0;
  const tab = $("tab-ind"), t = document.querySelector('.tabbar a[aria-current="page"]');
  if (tab && t && t.offsetParent) { tab.style.setProperty("--x", `${t.offsetLeft}px`); tab.style.setProperty("--w", `${t.offsetWidth}px`); tab.style.opacity = 1; }
  else if (tab) tab.style.opacity = 0;
}
addEventListener("resize", () => moveIndicators(true));
function syncSeg(seg, instant) {
  const on = seg.querySelector('[aria-checked="true"], [aria-selected="true"]');
  if (!on || !on.offsetWidth) return;
  seg.classList.add("has-thumb");
  seg.classList.toggle("sliding-off", !!instant);
  seg.style.setProperty("--sx", `${on.offsetLeft}px`); seg.style.setProperty("--sw", `${on.offsetWidth}px`);
  seg.style.setProperty("--sy", `${on.offsetTop}px`); seg.style.setProperty("--sh", `${on.offsetHeight}px`);
}
const segWatch = new MutationObserver((ms) => { for (const m of ms) { const seg = m.target.closest?.(".seg"); if (seg) syncSeg(seg, !seg.classList.contains("has-thumb")); } });
function watchSegs() {
  document.querySelectorAll(".seg").forEach((seg) => {
    if (seg.dataset.watched) return syncSeg(seg, true);
    seg.dataset.watched = "1";
    segWatch.observe(seg, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-checked", "aria-selected"] });
    new ResizeObserver(() => syncSeg(seg, true)).observe(seg);
  });
}
function fillRange(r) { const min = +r.min || 0, max = +r.max || 100; r.style.setProperty("--fill", `${(100 * (r.value - min)) / (max - min)}%`); }
document.addEventListener("input", (e) => { if (e.target.matches?.('input[type="range"]')) fillRange(e.target); });
addEventListener("scroll", () => $("content").querySelector(".top").classList.toggle("scrolled", scrollY > 4), { passive: true });

function tickClock() {
  const d = new Date(), h = d.getHours();
  $("clock").textContent = `${pad(h)}:${pad(d.getMinutes())}`;
  $("clock").dateTime = d.toISOString();
  const part = h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  const name = firstName(ME.name), date = d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const html = `${part}${name ? `, ${esc(name)}` : ""}<span class="g-date">. ${date}</span>`;
  if ($("greeting").innerHTML !== html) $("greeting").innerHTML = html;
}
setInterval(tickClock, 1000); tickClock();

socket.on("connect", () => { S.connected = true; S.lostAt = null; renderStatus(); renderTop(); });
socket.on("connect_error", () => { fetch("/api/me").catch(() => {}); });
socket.on("disconnect", () => { S.connected = false; S.lostAt = Date.now() / 1000; renderStatus(); renderTop(); });
socket.on("signed_out", () => {
  fetch("/api/me").then((r) => { if (r.ok) location.reload(); }).catch(() => {});
});
setInterval(() => { if (!S.connected && S.status) renderStatus(); }, 1000);
socket.on("status", (s) => {
  S.status = s;
  if (!S.settings || JSON.stringify(S.settings) !== JSON.stringify(s.settings)) { S.settings = s.settings; syncSound(); }
  renderStatus();
  renderTop();
  renderRecent();
  renderActivity();
  renderCare();
  if (HEAT) renderCamMeta();
  if (S.view === "devices") renderDevices();
  if (S.view === "settings" && EDIT_ROOM) renderVoiceSetting();
  if (S.view === "model") renderAI();
  if (S.view === "record") renderStudioLive();
});

function currentState() {
  const s = S.status;
  if (!S.connected) return s ? "offline" : "connecting";
  if (!s) return "connecting";
  const a = s.alert.state;
  if (a === "verifying" || a === "confirmed" || a === "responding") return a;
  if (freshNews(s)) return "news";
  if (s.recording && s.recording.active) return "recording";
  if (s.coverage === "none" || s.coverage === "thermal_only") return "paused";
  if (s.alert.posture === "lying" && s.alert.lying_for > 3) return "watch";
  return "clear";
}

const HOW_NOW = {
  "AI model": (al) => `What looks like a fall at ${hm(al.started)}.`,
  "motion sensor": (al) => `The motion sensor felt a hard fall and they've stayed down since ${hm(al.started)}, out of the thermal sensor's view.`,
  "impact + posture": (al) => `A hard impact at ${hm(al.started)}, then down on the floor.`,
  "lying rule": () => "Lying still on the floor, with no hard impact.",
  "posture drop": (al) => `Went from upright to lying at ${hm(al.started)}.`,
  test: (al) => `Test alert sent at ${hm(al.started)}.`,
};
const howItStarted = (al) => (HOW_NOW[al.trigger] || ((a) => `Impact detected at ${hm(a.started)}.`))(al);

function describe(state) {
  const s = S.status, name = who(), them = name ? esc(name) : "them";
  const d = { icon: "i-check", kicker: "", title: "", detail: "", short: "", count: null, actions: "" };
  if (state === "connecting") {
    Object.assign(d, { icon: "i-pause", kicker: "Connecting", title: "One moment", detail: "Connecting to the Kinemera hub." });
  } else if (state === "offline") {
    const lost = S.lostAt ? Date.now() / 1000 - S.lostAt : 0;
    Object.assign(d, { icon: "i-unplug", kicker: "Monitoring stopped", title: "Not watching",
      detail: "The Kinemera hub isn't responding, so falls can't be detected. Check it's switched on.",
      short: `Nothing is being watched. Lost ${clockDur(lost)} ago, retrying.`,
      count: { num: clockDur(lost), label: "since the connection was lost, retrying" },
      actions: `<button class="btn btn-watch" data-act="retry">Retry now</button>${can("devices") ? `<a class="btn btn-quiet" href="#/devices">Open Devices</a>` : ""}` });
  } else if (state === "paused" && s.connected === false) {
    const away = kitAt();
    Object.assign(d, away
      ? { icon: "i-unplug", kicker: "Sensors elsewhere", title: "Not watching",
          detail: `The sensors are watching a home kit (${esc(away)}) right now, so ${them} isn't being watched here. Choose this room again on the Devices page.`,
          short: "The sensors are watching a home kit right now.", actions: can("devices") ? `<a class="btn btn-quiet" href="#/devices">Open Devices</a>` : "" }
      : { icon: "i-unplug", kicker: "Kinemera hub", title: "Not connected",
          detail: `Your Kinemera hub isn't sending anything yet, so falls can't be detected. Plug it in near ${them}, switch it on and charge the motion sensor. This page updates by itself.`,
          short: "Your Kinemera hub isn't connected yet.", actions: can("devices") ? `<a class="btn btn-quiet" href="#/devices">Open Devices</a>` : "" });
  } else if (state === "paused") {
    const partial = s.coverage === "thermal_only";
    Object.assign(d, { icon: "i-pause", kicker: "Paused", title: partial ? "Partly watching" : "Not watching",
      detail: partial ? "The motion sensor isn't sending anything, so impacts can't be felt. The thermal sensor still watches for falls to the floor." : "Nothing from the motion sensor or the thermal sensor.",
      short: partial ? "No motion data. Only falls to the floor can be seen." : "Nothing from either sensor.",
      actions: can("devices") ? `<a class="btn btn-quiet" href="#/devices">Open Devices</a>` : "" });
  } else if (state === "recording") {
    const r = s.recording;
    Object.assign(d, { icon: "i-record", kicker: "Fall alerts paused", title: "Recording",
      detail: `Recording “${esc(recordName(r.label))}” for training. Alerts come back as soon as it stops.`,
      short: `“${esc(recordName(r.label))}”. Alerts are paused until it stops.`,
      count: { num: r.elapsed.toFixed(1), label: "seconds recorded" },
      actions: S.view === "record" || !can("research") ? "" : `<a class="btn btn-quiet" href="#/record">Open recorder</a>` });
  } else if (state === "clear") {
    const act = s.activity.label;
    let detail = act !== "away" ? "Nothing needs your attention."
      : s.sensors.acc.ok ? "No one in the thermal sensor's view. The motion sensor they wear still feels for a fall, wherever they are." : "No one in view right now.";
    if (s.alert.activity === "still" && s.alert.last_moved && ["sitting", "lying", "standing"].includes(act)) detail += ` Last movement ${ago(s.alert.last_moved)}.`;
    if (s.coverage === "motion_only") detail += " The thermal sensor is offline, so posture can't be checked.";
    const sim = mockMotion(s);
    if (sim) detail = "The motion readings are test data, so a real fall can't be felt yet. " + (can("devices") ? "Connect the real motion sensor on the Devices page."
      : HOME ? "Ask whoever set Kinemera up to connect the real one." : "The care team can connect the real one.");
    const kicker = sim ? "Thermal sensor and test motion data" : s.coverage === "motion_only" ? "Motion sensor only" : "Thermal and motion sensors on";
    Object.assign(d, { icon: sim ? "i-alert" : "i-check", kicker, title: "All clear", detail, sim });
    const e = pendingOutcome(s);
    if (e) Object.assign(d, { icon: "i-person", kicker: e.detector === "test" ? "Waiting for you (test)" : "Waiting for you", title: "What happened?",
      detail: `You responded to the alert at ${hm(e.resolved_ts)}. Record what you found when you checked on ${them}.`,
      short: "Record what you found.", actions: outcomeButtons(e.id), sim: false });
  } else if (state === "news") {
    const n = s.fall_news, by = esc(firstName(n.by || "The caregiver"));
    const callee = n.phone ? { name: n.by, phone: n.phone } : ((s.care && s.care.on_duty) || []).find((p) => p.phone);
    Object.assign(d, { icon: "i-fall", kicker: n.test ? "Urgent (test)" : "Urgent", title: name ? `${esc(name)} has had a fall` : "There has been a fall",
      detail: `${by} checked on ${them} at ${hm(n.outcome_ts)} and confirmed it was a real fall. ${by} is with ${them} now.`,
      short: `${by} confirmed a real fall at ${hm(n.outcome_ts)} and is with ${them} now.`,
      actions: (callee ? `<a class="btn btn-crit" href="tel:${esc(callee.phone.replace(/[^+\d]/g, ""))}">Call ${esc(firstName(callee.name))}</a>` : "")
        + `<button class="btn btn-quiet" data-act="news-ok">OK</button>` });
  } else if (state === "responding") {
    const al = s.alert, mine = al.responder_id === ME.id, by = esc(firstName(al.responder || "Someone"));
    Object.assign(d, { icon: "i-person", kicker: al.is_test ? "Responding (test)" : "Responding",
      title: mine ? `You're with ${them}` : `${by} is responding`,
      detail: mine ? `When you've checked on ${them}, record what happened.` : `The alarm has stopped. ${by} will record what happened once they've checked on ${them}.`,
      short: mine ? "Record what happened when you've checked on them." : `${by} is responding. The alarm has stopped.`,
      count: { num: clockDur(al.responding_for), label: "since they responded" },
      actions: mine ? outcomeButtons(al.event_id) + sayButtons("btn-quiet") : "" });
  } else if (state === "watch") {
    const al = s.alert, left = Math.max(0, Math.ceil(al.lying_limit - al.lying_for));
    Object.assign(d, { icon: "i-fall", kicker: "Keeping an eye on it", title: "Lying down",
      detail: `${name ? esc(name) + " has" : "Someone has"} been lying down for ${dur(al.lying_for)} ${al.activity === "moving" ? "and is moving" : "without moving"}. If it goes on, the fall check starts automatically.`,
      short: `For ${dur(al.lying_for)}. The fall check starts in ${left} s.`,
      count: { num: left, label: "seconds until the fall check", progress: 100 * left / al.lying_limit } });
  } else if (state === "verifying") {
    const al = s.alert, left = Math.ceil(al.seconds_left), how = howItStarted(al);
    Object.assign(d, { icon: "i-alert", kicker: al.is_test ? "Checking, test" : "Checking", title: "Possible fall",
      detail: `${how} Checking whether they get back up before the alarm.`,
      short: `${how} Alarm in ${left} s unless they get up.`,
      count: { num: left, label: "seconds until the alarm", progress: 100 * al.seconds_left / al.window },
      actions: cancelButton(al, "btn-watch") });
  } else if (state === "confirmed") {
    const al = s.alert, mine = respondsTo(al);
    const duty = (s.care ? s.care.on_duty : []).map((c) => esc(firstName(c.name)));
    Object.assign(d, { icon: "i-alert", kicker: al.is_test ? "Alert, test" : "Alert", title: "Fall detected",
      detail: mine ? `${esc(s.settings.room_name)} at ${hm(al.started)}. ${esc(al.after_fall || "")}. Please check on ${them} now.`
        : `${esc(s.settings.room_name)} at ${hm(al.started)}. ${duty.length && !al.escalated ? `${listNames(duty)} ${duty.length > 1 ? "have" : "has"} been alerted.` : ""}`,
      short: `${esc(s.settings.room_name)} at ${hm(al.started)}. Waiting ${clockDur(al.confirmed_for)} for a response.`,
      count: { num: clockDur(al.confirmed_for), label: "waiting for a response" },
      actions: mine ? `<button class="btn btn-crit" data-act="ack">I'm on it</button>${can("false_alarm") ? `<button class="btn btn-quiet" data-act="cancel">It's a false alarm</button>` : ""}`
        : cancelButton(al, "btn-quiet") });
    d.detail += HOME ? " Everyone in the family has been alerted too."
      : al.escalate_reason === "Nobody was on duty" ? " Nobody is on duty, so every caregiver has been alerted."
      : al.escalated ? " No one responded in time, so every caregiver has been alerted."
      : ` If no one responds in ${clockDur(al.escalate_in)}, every caregiver is alerted.`;
  }
  if (!LIVE) familyCopy(state, d);
  return d;
}

function cancelButton(al, cls) {
  if (can("false_alarm") && onCall(al)) return `<button class="btn ${cls}" data-act="cancel">It's a false alarm</button>`;
  if (al.is_test && can("test_alert") && !can("respond")) return `<button class="btn ${cls}" data-act="cancel">End the test</button>`;
  return "";
}
const outcomeButtons = (id) => `<button class="btn btn-crit" data-act="fall" data-event="${id}">Real fall</button><button class="btn btn-quiet" data-act="false_alarm" data-event="${id}">False alarm</button>`;
const pendingOutcome = (s) => (s.recent || []).find((e) => e.status === "acknowledged" && !e.outcome && e.responder === ME.name
  && s.now - e.resolved_ts < 12 * 3600 && s.alert.event_id !== e.id);
function newsSeen() { try { return Number(localStorage.getItem("kinemera.newsSeen")) || 0; } catch (e) { return 0; } }
const freshNews = (s) => can("family_alerts") && s.fall_news && s.alert.state === "idle" && newsSeen() !== s.fall_news.id ? s.fall_news : null;

function familyCopy(state, d) {
  const s = S.status, name = who(), them = name ? esc(name) : "them", subject = name ? esc(name) : "They";
  const acts = d.actions;
  d.actions = "";
  if (state === "offline") {
    d.detail = "This page can't reach the monitoring service right now, so it isn't updating."; d.short = d.detail;
    d.actions = `<button class="btn btn-watch" data-act="retry">Retry now</button>`;
  } else if (state === "paused" && s.connected !== false) {
    d.detail = HOME ? "The sensors aren't sending data right now, so falls can't be detected. Check the Kinemera hub and the motion sensor are on."
      : "The sensors aren't sending data right now, so falls can't be detected. The care team sees this on their screens too.";
    d.short = "The sensors aren't sending data right now.";
  } else if (state === "recording") {
    d.detail = HOME ? "Someone is recording a short test. Alerts come back in a few seconds." : "The care team is recording a short test. Alerts come back in a few seconds."; d.short = d.detail;
  } else if (state === "watch") {
    d.detail = `${subject} has been lying down for ${dur(s.alert.lying_for)} without moving much. If it goes on, the system checks for a fall by itself.`;
  } else if (state === "verifying") {
    d.detail = `${s.alert.is_test ? "A test alert was sent" : "Something that might be a fall was noticed"} at ${hm(s.alert.started)}. The system is checking whether ${name ? esc(name) : "they"} get${name ? "s" : ""} up before alerting anyone.`;
    d.short = `Checking whether ${name ? esc(name) + " gets" : "they get"} up.`;
    if (d.count) d.count.label = "seconds of checking left";
    d.actions = cancelButton(s.alert, "btn-watch");
  } else if (state === "confirmed" && can("respond")) {
    const al = s.alert;
    Object.assign(d, { kicker: al.is_test ? "Please help (test)" : "Please help", title: "Fall detected",
      detail: `${esc(s.settings.room_name)} at ${hm(al.started)}. ${esc(al.after_fall || "")}. Please check on ${them} now. Everyone in the family has been alerted, so tap “I'm on it” to let them know you've got it.`,
      short: `${esc(s.settings.room_name)} at ${hm(al.started)}. Please check on ${them}.`,
      count: { num: clockDur(al.confirmed_for), label: "since the alert" },
      actions: `<button class="btn btn-crit" data-act="ack">I'm on it</button>${cancelButton(al, "btn-quiet")}` });
  } else if (state === "confirmed") {
    Object.assign(d, { icon: "i-person", kicker: s.alert.is_test ? "Care team alerted (test)" : "Care team alerted", title: "Possible fall",
      detail: `<span class="lead">The care team is checking on ${them}</span>You'll be told here as soon as they have.`,
      short: `The care team is checking on ${them}.`, count: null });
  } else if (state === "responding" && !can("respond")) {
    const by = esc(firstName(s.alert.responder || "A caregiver"));
    Object.assign(d, { kicker: s.alert.is_test ? "Care team with them (test)" : "Care team with them", title: `The care team is with ${them}`,
      detail: `<span class="lead">${by} is checking on ${them} now</span>You'll be told here as soon as they have.`,
      short: `${by} is checking on ${them} now.`, count: null });
  } else if (["news", "responding", "clear"].includes(state)) {
    d.actions = acts;
  }
  if (state === "paused" && can("devices")) d.actions = acts;
}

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
  const look = state === "confirmed" && !respondsTo(s.alert) && !LIVE ? "responding" : state;
  document.body.dataset.alert = look;
  $("stage").dataset.state = look;
  const frozen = state === "offline" || (S.status && !S.status.sensors.thermal.ok);
  $("stage").classList.toggle("frozen", frozen);
  if (thermal.replayAt === null) $("live-text").textContent = frozen ? (state === "offline" ? "Offline" : "No signal") : "Live";
  sizePerimeter();
  const trace = state === "verifying" ? C.watch : C.ember;
  if (C.trace !== trace) C.trace = trace;

  const hero = $("hero");
  hero.dataset.state = look;
  if ($("hero-icon").dataset.icon !== d.icon) { $("hero-icon").innerHTML = use(d.icon); $("hero-icon").dataset.icon = d.icon; }
  $("hero-kicker").textContent = d.kicker;
  if ($("hero-title").textContent !== d.title) {
    const h = $("hero-title");
    h.textContent = d.title;
    if (!reduceMotion) { h.classList.remove("swap"); void h.offsetWidth; h.classList.add("swap"); }
    fitText(h);
  }
  $("hero-detail").innerHTML = d.detail;
  $("hero").toggleAttribute("data-sim", !!d.sim);
  const kitState = s && s.connected === false ? "off" : "on";
  if (HUB_ADMIN && document.body.dataset.kit && document.body.dataset.kit !== kitState) {
    loadHomes().then(() => { HOMES.loaded = true; if (S.view === "devices") renderSensorsAt(); });
  }
  document.body.dataset.kit = kitState;
  $("hero-countdown").hidden = !d.count;
  if (d.count) {
    setTicker($("hero-count"), d.count.num);
    $("hero-count-label").textContent = d.count.label;
    $("hero-progress").parentElement.hidden = d.count.progress === undefined;
    if (d.count.progress !== undefined) $("hero-progress").style.width = d.count.progress + "%";
  }
  const now = nowFor(state);
  $("hero-now").hidden = !now;
  if (now) { $("hero-now-word").textContent = now.word; $("hero-now").dataset.tone = now.up ? "ok" : state === "confirmed" ? "crit" : "watch"; }
  renderSaid(state);
  $("stage").style.setProperty("--drain", d.count && d.count.progress !== undefined ? d.count.progress : look === "confirmed" ? 100 : 0);
  if ($("hero-actions").dataset.key !== d.actions) { $("hero-actions").innerHTML = d.actions; $("hero-actions").dataset.key = d.actions; }
  const dim = state === "verifying" ? [".act", ".strip", ".under", ".journal", ".quick", ".care"] : state === "offline" ? [".act", ".strip", ".under"] : [];
  document.querySelectorAll("#view-monitor .dimmable").forEach((el) => {
    const on = dim.some((sel) => el.matches(sel));
    if (el.classList.contains("dimmed") !== on) { el.classList.toggle("dimmed", on); el.inert = on; }
  });
  renderGuide(state);
  if (s) {
    setTicker($("fact-falls"), s.today.falls);
    setTicker($("fact-fa"), s.today.false_alarms);
    $("fact-since").textContent = hm(s.now - s.uptime);
  }
  if (state === "offline") ["pill-sensors"].forEach((id) => setChip(id, "unknown", "Sensors unknown", "Not connected to the hub, so the sensors can't be checked"));

  const showBanner = S.view !== "monitor" && !["clear", "connecting"].includes(state) && !(state === "recording" && S.view === "record");
  $("banner").hidden = !showBanner;
  if (showBanner) {
    $("banner").dataset.state = look;
    $("banner-icon").innerHTML = use(d.icon);
    $("banner-title").textContent = d.title;
    $("banner-detail").innerHTML = d.short || d.detail;
    $("banner-side").innerHTML = d.count ? `<strong>${d.count.num}</strong>${d.count.label.replace(/, retrying$/, "")}` : "";
    $("banner-progress").hidden = !d.count || d.count.progress === undefined;
    if (d.count && d.count.progress !== undefined) $("banner-progress").style.width = d.count.progress + "%";
    $("banner-go").hidden = (state === "paused" && S.view === "devices") || state === "offline";
    $("banner-go").textContent = state === "paused" ? "Devices" : "Open";
    $("banner-go").href = state === "paused" ? "#/devices" : "#/monitor";
  }

  renderSheet(state, d);
  if (can("location")) renderLocation();

  const titles = { watch: "Lying down", verifying: "Possible fall", confirmed: look === "confirmed" ? "FALL DETECTED" : "Possible fall",
    responding: "Responding", news: "Urgent: a fall", paused: "Not watching", offline: "Disconnected", recording: "Recording" };
  document.title = titles[state] ? `${titles[state]} | Kinemera` : "Kinemera";
  setFavicon(look);
  if (state !== S.lastState) {
    if (S.lastState && S.lastState !== "connecting") fireWave(look);
    if (state === "news") tellNews(s.fall_news, d);
    if (["verifying", "confirmed", "responding"].includes(S.lastState) || state === "verifying") loadActivity();
    if (state === "verifying" && s.alert.started && !traces.motion.markers.includes(s.alert.started)) traces.motion.markers = [...traces.motion.markers, s.alert.started].slice(-3);
    S.lastState = state;
  }
  const alarm = state === "confirmed" && respondsTo(s.alert);
  if (alarm !== !!S.alarm) {
    S.alarm = alarm;
    if (alarm) { startAlarm(); notify(d.title, `${s.settings.room_name}. Please check on ${who() || "them"} now.`); }
    else stopAlarm();
  }
  $("nav-count").hidden = look !== "confirmed";
  $("nav-rec").hidden = state !== "recording";
  watchGap(state, d);
}
const nowFor = (state) => ["verifying", "confirmed", "responding"].includes(state) && S.status.alert.now && (LIVE || respondsTo(S.status.alert)) ? S.status.alert.now : null;

const voiceCheck = (state) => ["verifying", "confirmed", "responding"].includes(state) && (LIVE || respondsTo(S.status.alert)) && S.status.voice ? S.status.voice.check : null;
const SAID = { unclear: "Couldn't make out their answer", none: "No answer" };
function saidFor(state) {
  const c = voiceCheck(state), al = S.status && S.status.alert;
  if (!c) return null;
  if (c.asking) return "Asking them now…";
  const a = c.answer;
  if (!a) return null;
  if (a.result === "help") return `Asked for help at ${hm(a.t)}`;
  if (a.result === "okay") return al.now && al.now.down ? "Said they're okay, but still on the floor" : `Said they're okay at ${hm(a.t)}`;
  return SAID[a.result];
}
const canSay = () => { const v = S.status && S.status.voice; return !!(v && v.ready && v.check); };
const sayButtons = (cls) => canSay() ? `<button class="btn ${cls}" type="button" data-say="on_way">On my way</button><button class="btn ${cls}" type="button" data-say="stay_still">Stay still, help is coming</button>` : "";
function renderSaid(state) {
  const said = saidFor(state);
  for (const [p, w] of [["hero-said", "hero-said-word"], ["sheet-said", "sheet-said-word"]]) { $(p).hidden = !said; if (said) $(w).textContent = said; }
  const sim = window.DEV && voiceCheck(state) ? `Simulate: <button type="button" data-sim="help">Help</button><button type="button" data-sim="okay">Okay</button><button type="button" data-sim="none">No answer</button>` : "";
  document.querySelectorAll("[data-voice-sim]").forEach((el) => { if (el.innerHTML !== sim) el.innerHTML = sim; });
}
document.addEventListener("click", (e) => {
  const say = e.target.closest("[data-say]"), sim = e.target.closest("[data-sim]");
  if (say) { socket.emit("voice_message", { say: say.dataset.say }); toast(`Said in the room: “${say.textContent}”`); }
  if (sim) socket.emit("voice_simulate", { result: sim.dataset.sim });
});

function tellNews(n, d) {
  let rang = 0;
  try { rang = Number(localStorage.getItem("kinemera.newsRang")) || 0; localStorage.setItem("kinemera.newsRang", n.id); } catch (e) {}
  if (rang === n.id || Date.now() / 1000 - n.outcome_ts > 600) return;
  if (soundOn() && S.soundUnlocked) chime();
  notify(d.title, d.short.replace(/<[^>]+>/g, ""));
}

function watchGap(state, d) {
  const gap = state === "paused" || state === "offline";
  if (!gap) { S.gapSince = null; S.gapTold = false; return; }
  S.gapSince = S.gapSince || Date.now();
  if (S.gapTold || Date.now() - S.gapSince < 120000 || !(can("respond") || can("devices"))) return;
  S.gapTold = true;
  notify("Kinemera isn't watching", state === "offline" ? "This device can't reach the Kinemera hub, so it can't tell you about a fall." : d.short.replace(/<[^>]+>/g, ""));
}

function fireWave(state) {
  if (reduceMotion || !["verifying", "confirmed"].includes(state)) return;
  const w = $("wave");
  w.style.setProperty("--c", state === "confirmed" ? C.crit : C.watch);
  w.classList.remove("go"); void w.offsetWidth; w.classList.add("go");
}

function renderSheet(state, d) {
  const sheet = $("sheet"), open = state === "confirmed" && respondsTo(S.status.alert);
  const wasOpen = !sheet.hidden;
  if (sheet.classList.contains("leaving")) return;
  sheet.hidden = !open;
  if (!open) return;
  const al = S.status.alert;
  $("sheet-kicker").textContent = `${S.settings.room_name}, ${hm(al.started)}${al.is_test ? " (test)" : ""}`;
  $("sheet-title").textContent = d.title;
  const care = S.status.care || {};
  $("sheet-cancel").hidden = !can("false_alarm");
  $("sheet-say").hidden = !canSay();
  if (!LIVE) {
    $("sheet-detail").innerHTML = d.detail;
    $("sheet-ack").textContent = "I'm on it";
  } else {
    $("sheet-detail").textContent = `${al.after_fall || "No movement after the fall"}. Please check on ${who() || "them"} now.`;
  }
  $("sheet-timer").textContent = clockDur(al.confirmed_for);
  const n = al.now;
  $("sheet-now").hidden = !n;
  if (n) { $("sheet-now-word").textContent = n.word; $("sheet-now").dataset.tone = n.up ? "ok" : ""; }
  const people = HOME ? [...(care.admins || []), ...(care.family || []), ...(care.caregivers || [])].filter((p) => p.id !== ME.id) : [];
  const withPhone = people.filter((p) => p.phone), sos = (S.emergency || {}).emergency_number;
  const key = JSON.stringify(withPhone);
  if ($("sheet-contacts").dataset.key !== key) {
    $("sheet-contacts").dataset.key = key;
    $("sheet-contacts").innerHTML = withPhone.map((p) => `<li><a href="tel:${esc(p.phone.replace(/[^+\d]/g, ""))}"><svg>${use("i-call")}</svg><span><b>${esc(p.name)}</b>${esc(p.relationship || "Family")}</span><em>${esc(p.phone)}</em></a></li>`).join("");
  }
  $("sheet-contacts").hidden = !withPhone.length;
  renderSheetResident(sos);
  const e = S.emergency || {}, info = [["Who", e.person_name], ["Where", e.address], ["Health", e.medical_info], ["Doctor", e.doctor]];
  const infoKey = JSON.stringify(info);
  if ($("sheet-info").dataset.key !== infoKey) {
    $("sheet-info").dataset.key = infoKey;
    $("sheet-info-list").innerHTML = info.filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("");
  }
  $("sheet-info").hidden = !(e.address || e.medical_info || e.doctor);
  const silent = !soundOn() || !S.soundUnlocked;
  $("sheet-silent").hidden = !silent;
  if (silent) {
    $("silent-title").textContent = soundOn() ? "The alarm is silent on this device" : "The alert sound is off on this device";
    $("silent-detail").textContent = soundOn() ? "Your browser needs one tap first." : "It was turned off in Settings.";
  }
  $("sheet-note").textContent = HOME ? "Everyone in the family has been alerted." : al.escalated ? "Every caregiver has been alerted."
    : `Every caregiver is alerted in ${clockDur(al.escalate_in)} if no one responds.`;
  fitText($("sheet-title"));
  if (!wasOpen) { $("sheet").classList.remove("leaving"); $("sheet-ack").focus(); requestAnimationFrame(() => fitText($("sheet-title"))); requestAnimationFrame(() => startFallReplay(al.started)); loadEmergency(); }
}
function loadEmergency() {
  if (!["respond", "configure", "care_read"].some(can)) return;
  fetch("/api/emergency").then((r) => (r.ok ? r.json() : null)).then((e) => { if (e) { S.emergency = e; if (S.status) renderStatus(); } }).catch(() => {});
  if (!HOME && (can("respond") || can("manage_users")))
    fetch("/api/resident/now").then((r) => (r.ok ? r.json() : null)).then((x) => { if (x) { S.resident = x; if (S.status) renderStatus(); } }).catch(() => {});
}
function dobAge(iso) {
  const [y, m, d] = iso.split("-").map(Number), b = new Date(y, m - 1, d), t = new Date();
  if (b.getFullYear() !== y || b.getMonth() !== m - 1 || b.getDate() !== d || b > t) return null;
  const age = t.getFullYear() - y - ((t.getMonth() < m - 1 || (t.getMonth() === m - 1 && t.getDate() < d)) ? 1 : 0);
  return age < 125 ? age : null;
}
function dobGet(box) {
  const [d, m, y] = [".dob-d", ".dob-m", ".dob-y"].map((s) => box.querySelector(s).value.trim());
  if (!d && !m && !y) return "";
  if (!/^\d{1,2}$/.test(d) || !/^\d{1,2}$/.test(m) || !/^\d{4}$/.test(y)) return null;
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}
function dobShow(box) {
  const v = dobGet(box), age = v ? dobAge(v) : null;
  box.querySelector(".dob-age").textContent = age == null ? "" : `${age} years old`;
}
function dobSet(box, iso) {
  const [y, m, d] = (iso || "").split("-");
  box.querySelector(".dob-d").value = d ? String(Number(d)) : "";
  box.querySelector(".dob-m").value = m ? String(Number(m)) : "";
  box.querySelector(".dob-y").value = y || "";
  dobShow(box);
}
document.querySelectorAll(".dob-row").forEach((box) => {
  const err = box.closest(".field").querySelector(".err");
  box.addEventListener("input", (e) => {
    e.target.value = e.target.value.replace(/\D/g, "");
    dobShow(box);
    err.textContent = "";
  });
  box.addEventListener("focusout", (e) => {
    if (box.contains(e.relatedTarget)) return;
    const v = dobGet(box);
    if (v === null || (v && dobAge(v) == null)) err.textContent = "Enter a real date of birth, like 14 3 1942.";
  });
});
const RS = { list: [], watching: null, conditions: {}, caregivers: [], family: [], edit: null, days: 7 };
async function loadResidents() {
  const r = await fetch("/api/residents").then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (!r) return;
  Object.assign(RS, { list: r.residents, watching: r.watching, conditions: r.conditions || {}, caregivers: r.caregivers || [], family: r.family_accounts || [] });
  renderResidents();
  loadReport($("res-report"));
}
function renderResidents() {
  const names = Object.fromEntries(RS.caregivers.map((c) => [c.id, c.name]));
  $("res-none").hidden = RS.list.length > 0;
  $("res-list").innerHTML = RS.list.map((r) => {
    const here = r.id === RS.watching;
    return `<li class="res spot${here ? " here" : ""}">
      <div class="res-main"><b>${esc(r.name)}${r.age ? `, ${r.age}` : ""}</b><span>${esc(r.where)}</span>
        ${r.birth_date ? "" : `<small class="err">Add their date of birth</small>`}
        ${r.conditions.length ? `<small>${esc(r.conditions.map((k) => RS.conditions[k]).join(", "))}</small>` : ""}
        <small class="muted">${r.caregivers.length ? `Looked after by ${esc(listNames(r.caregivers.map((id) => names[id]).filter(Boolean)))}` : "No caregiver assigned yet"}</small>
        ${(r.family || []).length ? `<small class="muted">Family: ${esc(listNames(r.family.map((id) => (RS.family.find((f) => f.id === id) || {}).name).filter(Boolean)))}</small>` : ""}</div>
      <div class="res-acts">${here ? `<span class="tag-s" data-tone="ok">Sensors here</span>` : `<button class="btn btn-quiet btn-sm" type="button" data-watch="${r.id}">The sensors are in this room</button>`}
        <button class="btn btn-quiet btn-sm" type="button" data-edit="${r.id}">Edit</button></div></li>`;
  }).join("");
}
function openResident(r) {
  RS.edit = r ? r.id : null;
  const f = $("res-form");
  f.reset();
  f.querySelectorAll("[data-err]").forEach((e) => (e.textContent = ""));
  $("res-title").textContent = r ? `Edit ${r.name}` : "Add a resident";
  $("res-delete").hidden = !r;
  for (const k of ["name", "block", "floor", "room", "bed", "notes"]) f[k].value = r ? (r[k] ?? "") : "";
  dobSet($("res-dob"), r && r.birth_date);
  $("res-conditions").innerHTML = Object.entries(RS.conditions).map(([k, t]) => `<label class="check"><input type="checkbox" name="cond" value="${k}"${r && r.conditions.includes(k) ? " checked" : ""}><span>${esc(t)}</span></label>`).join("");
  $("res-carers").innerHTML = RS.caregivers.length ? RS.caregivers.map((c) => `<label class="check"><input type="checkbox" name="carer" value="${c.id}"${r && r.caregivers.includes(c.id) ? " checked" : ""}><span>${esc(c.name)}</span></label>`).join("")
    : `<p class="muted">No caregivers yet. Add them on the Users page.</p>`;
  $("res-dlg").showModal();
  f.name.focus();
}
$("res-add").addEventListener("click", () => openResident(null));
$("res-close").addEventListener("click", () => $("res-dlg").close());
$("res-list").addEventListener("click", async (e) => {
  const ed = e.target.closest("[data-edit]"), w = e.target.closest("[data-watch]");
  if (ed) return openResident(RS.list.find((r) => r.id === Number(ed.dataset.edit)));
  if (w) {
    w.disabled = true;
    try { await post(`/api/residents/${w.dataset.watch}/watch`); toast("The sensors now watch this room. Alerts name this resident."); loadResidents(); }
    catch (err) { toast(err.message, "err"); w.disabled = false; }
  }
});
$("res-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, body = Object.fromEntries(["name", "block", "floor", "room", "bed", "notes"].map((k) => [k, f[k].value]));
  body.conditions = [...f.querySelectorAll("[name=cond]:checked")].map((x) => x.value);
  body.caregivers = [...f.querySelectorAll("[name=carer]:checked")].map((x) => Number(x.value));
  f.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  body.birth_date = dobGet($("res-dob"));
  if (body.birth_date === null) { f.querySelector('[data-err="birth_date"]').textContent = "Enter the day, month and year, like 14 3 1942."; $("res-dob").querySelector("input").focus(); return; }
  try {
    await post(RS.edit ? `/api/residents/${RS.edit}` : "/api/residents", body, RS.edit ? "PATCH" : "POST");
    $("res-dlg").close(); toast(RS.edit ? "Saved" : "Resident added"); loadResidents();
  } catch (err) {
    if (err.errors) for (const [k, v] of Object.entries(err.errors)) { const el = f.querySelector(`[data-err="${k}"]`); if (el) el.textContent = v; }
    else toast(err.message, "err");
  }
});
$("res-delete").addEventListener("click", async () => {
  const r = RS.list.find((x) => x.id === RS.edit);
  if (!r || !confirm(`Remove ${r.name}? Their past events are kept.`)) return;
  try { await post(`/api/residents/${r.id}`, {}, "DELETE"); $("res-dlg").close(); toast("Resident removed"); loadResidents(); }
  catch (err) { toast(err.message, "err"); }
});

async function loadReport(box, days = RS.days) {
  if (!box) return;
  RS.days = days;
  const r = await fetch(`/api/report?days=${days}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (!r) return;
  const mine = !can("manage_users");
  box.innerHTML = `<header class="sec-head"><div><h3>${mine ? "Your residents" : "Report"}</h3><p>${mine ? "Falls, alerts and check-ins for the residents you look after." : "Falls, alerts and check-ins for every resident."}</p></div>
      <div class="seg" role="radiogroup" aria-label="Period"><button type="button" role="radio" aria-checked="${days === 7}" data-days="7">7 days</button><button type="button" role="radio" aria-checked="${days === 30}" data-days="30">30 days</button></div></header>
    ${r.residents.length ? `<ul class="rep-list">${r.residents.map((x) => `<li class="rep spot">
      <p class="rep-who"><b>${esc(x.resident.name)}</b><span>${esc(x.resident.where)}</span></p>
      <dl class="rep-nums"><div><dt>Real falls</dt><dd>${x.falls}</dd></div><div><dt>False alarms</dt><dd>${x.false_alarms}</dd></div>
        <div><dt>Average response</dt><dd>${x.response_avg == null ? "–" : dur(x.response_avg)}</dd></div><div><dt>Check-ins</dt><dd>${x.checkins}${mine && x.checkins ? ` <small>(${x.my_checkins} yours)</small>` : ""}</dd></div></dl>
      <div class="rep-say"><p>${esc(x.summary)}</p><button class="btn btn-quiet btn-sm" type="button" data-copy="${esc(x.summary)}">Copy for the family</button></div></li>`).join("")}</ul>`
      : `<p class="muted">${mine ? "No residents are assigned to you yet. Ask the admin to add you on the Residents page." : "Add residents to see their report."}</p>`}`;
}
document.addEventListener("click", (e) => {
  const d = e.target.closest(".report [data-days]"), c = e.target.closest(".report [data-copy]");
  if (d) loadReport(d.closest(".report"), Number(d.dataset.days));
  if (c) copyText(c.dataset.copy).then(() => toast("Copied. Paste it into a message to the family.")).catch(() => toast("Couldn't copy. Select the text and copy it.", "err"));
});

const SEV_LEVEL = { High: 3, Medium: 2, Low: 1 };
const sevBars = (n) => `<i class="sev-bars" aria-hidden="true">${[1, 2, 3].map((k) => `<b${k <= n ? ' class="on"' : ""}></b>`).join("")}</i>`;
function sevChip(sv) {
  if (!sv) return "";
  return `<span class="sev" data-level="${sv.level.toLowerCase()}" title="${esc(sv.level)} severity: ${esc(sv.reasons.join(", ") || "no warning signs")}">${sv.level}${sevBars(SEV_LEVEL[sv.level])}</span>`;
}
const lower = (s) => s.replace(/^(\S)/, (c) => c.toLowerCase());
function sevSentence(xs) {
  if (!xs.length) return "";
  const t = xs.map((x, i) => (i ? lower(x.text) : x.text));
  return (t.length === 1 ? t[0] : `${t.slice(0, -1).join(", ")} and ${t[t.length - 1]}`) + ".";
}
function sevLine(sv) {
  if (!sv) return "";
  const f = sv.factors || [];
  const top = [...f.filter((x) => x.group === "fall" && x.weight > 0), ...f.filter((x) => x.group !== "fall")].slice(0, 2);
  const them = f.filter((x) => x.group !== "fall"), now = f.filter((x) => x.group === "fall");
  const list = (title, xs) => xs.length ? `<div class="sev-list"><p>${title}</p><ul>${xs.map((x) => `<li${x.weight < 0 ? ' class="calm"' : ""}>${esc(x.text)}</li>`).join("")}</ul></div>` : "";
  return `<details class="sev-line" data-level="${sv.level.toLowerCase()}">
    <summary><span class="sev-tag">${sevBars(SEV_LEVEL[sv.level])}${sv.level} severity</span>${top.length ? `<span class="sev-short">${esc(sevSentence(top).replace(/\.$/, ""))}</span>` : ""}<span class="sev-more">Why</span></summary>
    ${them.length || now.length ? `<div class="sev-lists">${list("About them", them)}${list("This fall", now)}</div>` : `<p class="sev-none">No warning signs, from them or from this fall.</p>`}
  </details>`;
}
function sevCard(sv) {
  if (!sv) return "";
  const f = sv.factors || sv.reasons.map((t) => ({ text: t, group: "fall" }));
  const them = f.filter((x) => x.group !== "fall"), now = f.filter((x) => x.group === "fall");
  const n = SEV_LEVEL[sv.level];
  const why = [sevSentence(them), sevSentence(now)].filter(Boolean).join(" ") || "No warning signs, from them or from this fall.";
  const list = (title, xs) => xs.length ? `<div class="sev-list"><p>${title}</p><ul>${xs.map((x) => `<li${x.weight < 0 ? ' class="calm"' : ""}>${esc(x.text)}</li>`).join("")}</ul></div>` : "";
  return `<section class="sev-card" data-level="${sv.level.toLowerCase()}" aria-label="Severity: ${sv.level}">
    <div class="sev-head">
      <div class="sev-word"><span>Severity</span><b>${sv.level}</b></div>
      <div class="sev-scale" aria-hidden="true">${["Low", "Medium", "High"].map((l, i) => `<span${i < n ? ' class="on"' : ""}${i === n - 1 ? ' data-here=""' : ""}><i></i>${l}</span>`).join("")}</div>
    </div>
    <p class="sev-why">${esc(why)}</p>
    ${them.length || now.length ? `<div class="sev-lists">${list("About them", them)}${list("This fall", now)}</div>` : ""}
  </section>`;
}
function renderSheetResident(sos) {
  const x = S.resident && S.resident.resident, sv = S.status.severity, e = S.emergency || {}, spot = S.status.spot;
  const name = x ? x.name : who(), age = x ? x.age : e.person_age;
  const health = x ? x.health.replace(/^\d+(, )?/, "") : (e.medical_info || "").split(/[.\n]/)[0].trim();
  const where = x ? x.where : S.settings.room_name;
  const head = name ? `<p class="sr-who"><b>${esc(name)}${age ? `, ${age}` : ""}</b>${[where, health].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join("")}</p>` : "";
  const html = head + sevLine(sv);
  if ($("sheet-resident").dataset.html !== html) {
    const open = !!$("sheet-resident").querySelector("details[open]");
    $("sheet-resident").innerHTML = html; $("sheet-resident").dataset.html = html;
    if (open) $("sheet-resident").querySelector("details")?.setAttribute("open", "");
  }
  $("sheet-resident").hidden = !html;
  const healthSay = x ? x.conditions.map((k) => S.resident.conditions[k]).join(". ") : e.medical_info || "";
  const say = [`${name || "Someone"}${age ? `, aged ${age},` : ""} has had a fall.`,
    e.address ? e.address.replace(/[^.!?]$/, "$&.") : "", where ? `${where}.` : "", healthSay ? healthSay.replace(/[^.!?]$/, "$&.") : "", x && x.notes ? x.notes : ""]
    .filter((s) => s && s !== ".").join(" ");
  const sosHtml = sos ? `<a class="sos-btn" href="tel:${esc(sos.replace(/[^+\d]/g, ""))}"><svg>${use("i-siren")}</svg><span><b>Call ${esc(sos)}</b>Emergency services</span></a>
    <div class="sos-say"><b>Tell them</b><p>${esc(say)}</p></div>` : "";
  if ($("sheet-sos").dataset.html !== sosHtml) { $("sheet-sos").innerHTML = sosHtml; $("sheet-sos").dataset.html = sosHtml; }
  $("sheet-sos").hidden = !sos;
  const planKey = JSON.stringify([where, x && S.resident.plan, spot, S.status.settings.rest_zones]);
  if ($("sheet-plan").dataset.key !== planKey) {
    $("sheet-plan").dataset.key = planKey;
    $("sheet-plan").innerHTML = planHtml({ where }, x ? S.resident.plan : [], spot, S.status.settings.rest_zones || []);
  }
  $("sheet-plan").hidden = !where;
}
function planHtml(x, plan, spot, zones) {
  const rooms = [...plan].sort((a, b) => (parseFloat(a.room) || 0) - (parseFloat(b.room) || 0) || String(a.room).localeCompare(b.room));
  const per = Math.max(1, Math.ceil(rooms.length / 2)), W = 300, gap = 4, rw = (W - gap * (per - 1)) / per, rh = 34;
  const box = (r, i) => {
    const row = i < per ? 0 : 1, col = i % per, y = row ? rh + 22 : 0;
    return `<g class="${r.here ? "here" : ""}"><rect x="${(col * (rw + gap)).toFixed(1)}" y="${y}" width="${rw.toFixed(1)}" height="${rh}" rx="4"/>
      <text x="${(col * (rw + gap) + rw / 2).toFixed(1)}" y="${y + rh / 2 + 4}" text-anchor="middle">${esc(r.room)}</text></g>`;
  };
  const floor = `<svg class="plan-floor" viewBox="-2 -2 ${W + 4} ${rh * 2 + 26}" role="img" aria-label="Floor plan, ${esc(x.where)} marked">
    ${rooms.map(box).join("")}<text class="corridor" x="${W / 2}" y="${rh + 15}" text-anchor="middle">Corridor</text></svg>`;
  const RW = 160, RH = 120, sx = RW / 32, sy = RH / 24;
  const room = `<svg class="plan-room" viewBox="-2 -2 ${RW + 4} ${RH + 4}" role="img" aria-label="${esc(spot ? spot.words : "Their room")}">
    <rect class="walls" x="0" y="0" width="${RW}" height="${RH}" rx="6"/>
    ${zones.map((z) => `<rect class="zone" x="${z.c0 * sx}" y="${z.r0 * sy}" width="${(z.c1 - z.c0 + 1) * sx}" height="${(z.r1 - z.r0 + 1) * sy}" rx="3"/>
      <text class="zone-name" x="${(z.c0 + z.c1 + 1) / 2 * sx}" y="${(z.r0 + z.r1 + 1) / 2 * sy + 4}" text-anchor="middle">${esc(z.name)}</text>`).join("")}
    ${spot ? `<circle class="me" cx="${(spot.x * RW).toFixed(1)}" cy="${(spot.y * RH).toFixed(1)}" r="7"/>` : ""}</svg>`;
  return `<p class="plan-words"><svg>${use("i-pin")}</svg>${esc(x.where)}${spot ? `, ${esc(spot.words)}` : ". Not in the thermal sensor's view right now."}</p><div class="plan-pics${rooms.length ? "" : " solo"}">${rooms.length ? floor : ""}${room}</div>`;
}
$("silent-fix").addEventListener("click", () => {
  if (!soundOn()) { setSound(true); } else { unlockAudio(); chime(); if (S.alarm) startAlarm(); }
  syncSound(); if (S.status) renderStatus();
  $("sheet-ack").focus();
});
function respond(act, el) {
  if (act === "retry") { socket.connect(); toast("Trying to reconnect", "info"); return; }
  if (act === "news-ok") {
    try { localStorage.setItem("kinemera.newsSeen", S.status.fall_news.id); } catch (e) {}
    S.status.fall_news = null; renderStatus(); return;
  }
  if (act === "fall" || act === "false_alarm") {
    socket.emit("record_outcome", { outcome: act, event_id: Number(el && el.dataset.event) || null });
    toast(act === "fall" ? (HOME ? "Recorded as a real fall" : "Recorded as a real fall. The family has been told.") : "Recorded as a false alarm");
    return;
  }
  if (act === "cancel") { socket.emit("cancel_alert"); toast(can("false_alarm") ? "Marked as a false alarm" : "Test ended"); }
  if (act === "ack") { socket.emit("acknowledge_alert"); toast("Everyone can see you're responding. Record what happened once you've checked on them."); }
  stopAlarm();
  const sheet = $("sheet");
  if (!sheet.hidden && !reduceMotion) {
    const b = (act === "ack" ? $("sheet-ack") : $("sheet-cancel")).getBoundingClientRect();
    sheet.style.setProperty("--lx", `${b.left + b.width / 2}px`); sheet.style.setProperty("--ly", `${b.top + b.height / 2}px`);
    sheet.classList.add("leaving");
    setTimeout(() => { sheet.hidden = true; sheet.classList.remove("leaving"); }, 360);
  } else sheet.hidden = true;
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-act]");
  if (a && (a.closest("#hero-actions") || a.closest("#banner") || a.closest("#su-alert"))) respond(a.dataset.act, a);
});
socket.on("outcome", (m) => {
  if (m.by_id === ME.id || can("family_alerts")) return;
  toast(`${firstName(m.by)} recorded ${m.outcome === "fall" ? "a real fall" : "a false alarm"}${m.test ? " (test)" : ""}`, "info");
});
$("sheet-ack").addEventListener("click", () => respond("ack"));
$("sheet-cancel").addEventListener("click", () => respond("cancel"));
$("sheet").addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  const f = [...$("sheet").querySelectorAll("button, a[href], summary")].filter((x) => x.offsetParent), i = f.indexOf(document.activeElement);
  e.preventDefault(); f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
});

const favCanvas = document.createElement("canvas"); favCanvas.width = favCanvas.height = 64;
function setFavicon(state) {
  const ring = { clear: "#5FE3C0", watch: "#FFC53D", verifying: "#FFC53D", responding: "#FFC53D", confirmed: "#FF4D5E", news: "#FF4D5E", recording: "#8EA2FF" }[state] || "#8A839E";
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

function renderTop() {
  if (!S.status) return;
  $("room-name").textContent = S.status.settings.room_name;
  if (!LIVE && !can("devices")) return;
  if (!S.connected) return setChip("pill-sensors", "unknown", "Sensors unknown", "Not connected to the hub, so the sensors can't be checked");
  const s = S.status, ph = s.sensors.acc, gy = s.sensors.gyr, th = s.sensors.thermal;
  const sim = mockMotion(s);
  const [st, word] = s.connected === false ? ["bad", "Not connected"] : !ph.ok && !th.ok ? ["bad", "Sensors offline"] : !th.ok ? ["bad", "Thermal sensor offline"] : !ph.ok ? ["bad", "Motion sensor offline"]
    : sim ? ["warn", "Motion test data"]
    : !gy.ok || ph.gravity === false ? ["warn", "Check motion sensor"] : ["ok", "Sensors OK"];
  setChip("pill-sensors", st, word, st === "ok" ? "Both sensors are sending" : sim ? "The motion readings are test data." : "Open Devices to see what's wrong");
  $("nav-warn").hidden = !(!ph.ok || !th.ok || ph.gravity === false || (ph.ok && !gy.ok));
}
const mockMotion = (s) => !!(s.sensors.acc.ok && s.sensors.acc.mock);
function setChip(id, state, text, title) { const el = $(id); if (!el) return; el.dataset.s = state; el.querySelector("span").textContent = text; el.title = title || ""; }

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
const AI_WORD = { fall_forward: "Falling forward", fall_backward: "Falling backward", fall_side: "Falling sideways",
  fall_slow_collapse: "Collapsing", sit_quickly: "Sitting down", bend_pick_up: "Bending down", kneel: "Kneeling",
  lie_down_deliberate: "Lying down", walking: "Walking", running: "Running", stumble_recover: "Stumbled, recovered",
  jump: "Jumping", sit_on_floor: "Sitting on the floor", standing: "Standing" };
const AI_POSE = { fall_forward: "fall", fall_backward: "fall", fall_side: "fall", fall_slow_collapse: "fall",
  sit_quickly: "sitting", sit_on_floor: "sitting", bend_pick_up: "bending", kneel: "bending", lie_down_deliberate: "lying",
  walking: "walking", running: "walking", stumble_recover: "standing", jump: "standing", standing: "standing" };
const POSE_FITS = { upright: ["standing", "walking"], low: ["sitting", "bending"], lying: ["lying"] };
const aiOn = (s) => s && s.ai && s.ai.active && s.ai.fresh && s.ai.top && s.activity.label !== "away";
function aiView(s) {
  if (!aiOn(s)) return null;
  const ai = s.ai, ev = ai.evidence || {}, alert = s.alert.state;
  const isFall = (k) => k.startsWith("fall");
  const backed = ai.fall_p >= ai.threshold && (ev.jolt || ev.low);
  let key = ai.top, p = ai.top_p;
  if (isFall(key) && !backed && alert === "idle") {
    const best = Object.entries(ai.probs || {}).filter(([k]) => !isFall(k)).sort((x, y) => y[1] - x[1])[0];
    if (best) { key = best[0]; p = best[1] / Math.max(1e-6, 1 - ai.fall_p); }
  }
  return { key, p: Math.min(1, p), word: AI_WORD[key], pose: AI_POSE[key], fall_p: ai.fall_p, threshold: ai.threshold };
}

const ALERT_POSE = { lying: ["fall", "On the floor"], low: ["sitting", "Low down"], upright: ["standing", "Upright"], unclear: ["standing", "Too close to tell"] };
const REST_WORD = { bed: "In bed", sofa: "On the sofa", armchair: "In the armchair", recliner: "In the recliner" };
const restWord = (zone) => REST_WORD[zone.toLowerCase()] || `Resting: ${zone}`;
function currentActivity(s) {
  const a = s.activity, alert = s.alert.state;
  if (alert === "verifying" || alert === "confirmed" || alert === "responding") {
    const [act, word] = ALERT_POSE[s.alert.posture] || (a.label === "lying" ? ALERT_POSE.lying : ["away", "Not in view"]);
    return { act, word, ai: null };
  }
  if (s.alert.zone) return { act: "lying", word: restWord(s.alert.zone), ai: null };
  let ai = aiView(s);
  const posture = (a.evidence || {}).posture;
  if (ai && ai.pose !== "fall" && !(POSE_FITS[posture] || []).includes(ai.pose)) ai = null;
  const act = ai ? ai.pose || a.label : a.label;
  return { act, word: ai ? ai.word : act === "fall" ? "Possible fall" : ACT_WORD[act], ai };
}
const liveActivity = () => S.shown || null;
function renderActivity() {
  const s = S.status, a = s.activity;
  const { act, word, ai } = currentActivity(s);
  const changed = !S.shown || S.shown.act !== act || S.shown.word !== word;
  S.shown = { act, word };
  if (changed && thermal.last) redrawThermal();
  $("act").dataset.act = act;
  if (act !== shownAct) { poseFor(act); shownAct = act; }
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
  $("act-for").textContent = act === "away" ? `${a.for >= 1 ? `Nobody in view for ${dur(a.for)}` : "Just left the view"}${s.sensors.acc.ok ? ". The motion sensor is still on" : ""}` : `${name ? name + ", " : ""}${a.for >= 1 ? `for ${dur(a.for)}` : "just now"}`;
  const e = a.evidence || {};
  const camMove = e.thermal_speed > 1.3 ? ", moving across the room" : e.posture && e.posture !== "none" ? ", staying in place" : "";
  $("ev-camera").textContent = !s.sensors.thermal.ok ? "No thermal data" : !e.posture || e.posture === "none" ? "No one in view" : POSTURE_WORD[e.posture] + camMove;
  $("ev-phone").textContent = e.phone_moving === null || e.phone_moving === undefined ? "No motion data"
    : e.walking_rhythm ? `Walking rhythm, ${e.step_hz} steps/s` : e.phone_moving ? "Moving" : "Still";
  actLog.push([Date.now() / 1000, act === "fall" ? "lying" : ACT_WORD[act] ? act : a.label]);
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
  $("ribbon-now").textContent = last ? `now: ${ACT_WORD[last[1]].toLowerCase()}` : "now";
}

const INFERNO = [[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]];
const LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const p = (i / 255) * (INFERNO.length - 1), k = Math.min(INFERNO.length - 2, Math.floor(p)), f = p - k;
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = INFERNO[k][c] + (INFERNO[k + 1][c] - INFERNO[k][c]) * f;
  }
  return lut;
})();
const ROOM_TOP = .42;
const COLD = [[6, 8, 28], [18, 26, 84], [44, 58, 150], [92, 82, 196], [140, 110, 214]];
const COLD_LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const p = (i / 255) * .8 * (COLD.length - 1), k = Math.min(COLD.length - 2, Math.floor(p)), f = p - k;
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = COLD[k][c] + (COLD[k + 1][c] - COLD[k][c]) * f;
  }
  return lut;
})();
function roomBand(frame, amb) {
  const s = Float32Array.from(frame).filter((v) => v < amb + 2).sort();
  if (s.length < 8) return [amb - 1, amb + 1];
  const p = (q) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return [Math.min(p(.1), amb - .55), Math.max(p(.99) + .05, amb + .55)];
}
function roomSmooth(m) {
  const [rows, cols] = dims(m), f = m.frame, out = new Float32Array(f.length);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    if (f[i] > m.cut) { out[i] = f[i]; continue; }
    let sum = 0, n = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
      const v = f[rr * cols + cc];
      if (v <= m.cut) { sum += v; n++; }
    }
    out[i] = sum / n;
  }
  return out;
}
function heatV(t, m) {
  if (m.cut == null) return Math.max(0, Math.min(1, (t - m.lo) / (m.hi - m.lo)));
  if (t <= m.cut) return Math.max(0, ROOM_TOP * (t - m.rlo) / (m.cut - m.rlo));
  return Math.min(1, ROOM_TOP + (1 - ROOM_TOP) * (t - m.cut) / Math.max(.5, m.hi - m.cut));
}
const lutColor = (v, a = 1) => { const i = Math.max(0, Math.min(255, v * 255 | 0)) * 3; return `rgba(${LUT[i]},${LUT[i + 1]},${LUT[i + 2]},${a})`; };
const ROWS = 24, COLS = 32, BUFFER_SEC = 60;
const TRAIL_MIN_CELLS = 1.5;
const dims = (m) => [m.rows || ROWS, m.cols || COLS];
const raw = document.createElement("canvas"); raw.width = COLS; raw.height = ROWS;
const rawCtx = raw.getContext("2d");
const sharp = document.createElement("canvas");
let img = rawCtx.createImageData(COLS, ROWS);
const thermal = { lo: null, hi: null, last: null, buf: [], replayAt: null, mode: "heat", tilt: .5, yaw: 0 };

socket.on("thermal", (m) => {
  const f = m.features;
  if (m.room) thermal.room = Uint8Array.from(atob(m.room), (ch) => ch.charCodeAt(0));
  m.room = thermal.room && thermal.room.length === m.frame.length ? thermal.room : null;
  const lo = f.ambient - 1.5, hi = Math.max(m.max, f.ambient + 8);
  thermal.lo = thermal.lo === null ? lo : thermal.lo * 0.9 + lo * 0.1;
  thermal.hi = thermal.hi === null ? hi : thermal.hi * 0.9 + hi * 0.1;
  const [rl, ct] = roomBand(m.frame, f.ambient);
  thermal.rlo = thermal.rlo == null ? rl : thermal.rlo * 0.9 + rl * 0.1;
  thermal.cut = thermal.cut == null ? ct : thermal.cut * 0.9 + ct * 0.1;
  m.rlo = thermal.rlo; m.cut = m.room ? Math.max(thermal.cut, f.ambient + 1.5) : thermal.cut;
  m.lo = thermal.lo; m.hi = thermal.hi;
  m.shown = liveActivity();
  thermal.buf.push(m);
  while (thermal.buf.length && thermal.buf[0].t < m.t - BUFFER_SEC) thermal.buf.shift();
  thermal.last = m;
  redrawThermal();
  if (S.view === "monitor") {
    $("scale-min").textContent = m.rlo.toFixed(0) + "°";
    $("scale-max").textContent = m.hi.toFixed(0) + "°";
    $("hud-room").textContent = f.ambient.toFixed(1) + "°";
    $("hud-body").textContent = f.present ? f.body_temp.toFixed(1) + "°" : "–";
    if (S.status && S.status.sensors.thermal.ok) { $("scope-empty").hidden = f.present || thermal.replayAt !== null; $("scope-empty").textContent = "No one in view"; }
    syncScrub();
  }
});

const frameAt = (t) => {
  const b = thermal.buf;
  if (!b.length) return null;
  let lo = 0, hi = b.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (b[mid].t < t) lo = mid + 1; else hi = mid; }
  return lo > 0 && Math.abs(b[lo - 1].t - t) < Math.abs(b[lo].t - t) ? b[lo - 1] : b[lo];
};

const zonesNow = () => (S.settings && S.settings.rest_zones) || [];
const Z = { draft: null, from: null, key: null };
function redrawThermal() {
  const live = thermal.last, shown = thermal.replayAt !== null ? frameAt(thermal.replayAt) : live;
  if (S.view === "monitor") { drawScope($("thermal"), shown, { overlay: true, mode: thermal.mode, zones: zonesNow() }); drawGlow(shown); }
  if (S.view === "devices") {
    drawScope($("mini-thermal"), live, { overlay: false });
    if (EDIT_ROOM) drawScope($("zone-canvas"), live, { overlay: false, zones: zonesNow(), draft: Z.draft });
  }
  if (S.view === "record") drawScope($("rec-thermal"), live, { overlay: true, compact: true });
  if (S.view === "setup" && typeof drawSetup === "function") drawSetup(live);
}

function soften(a, rows, cols, mix) {
  const tmp = new Float32Array(a.length), out = new Float32Array(a.length);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    tmp[i] = (a[i - (c > 0)] + 2 * a[i] + a[i + (c < cols - 1)]) / 4;
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c, b = (tmp[i - (r > 0) * cols] + 2 * tmp[i] + tmp[i + (r < rows - 1) * cols]) / 4;
    out[i] = a[i] + (b - a[i]) * mix;
  }
  return out;
}
function paintRaw(m) {
  const [rows, cols] = dims(m);
  if (raw.width !== cols || raw.height !== rows) { raw.width = cols; raw.height = rows; img = rawCtx.createImageData(cols, rows); }
  const mix = cols >= 64 ? 1 : .5;
  const fr = soften(m.cut == null || m.room ? m.frame : roomSmooth(m), rows, cols, mix), shade = m.room && soften(m.room, rows, cols, mix);
  for (let i = 0; i < fr.length; i++) {
    const cold = shade && fr[i] <= m.cut, lut = cold ? COLD_LUT : LUT, v = cold ? Math.min(255, shade[i] | 0) : heatV(fr[i], m) * 255 | 0;
    img.data[i * 4] = lut[v * 3]; img.data[i * 4 + 1] = lut[v * 3 + 1]; img.data[i * 4 + 2] = lut[v * 3 + 2]; img.data[i * 4 + 3] = 255;
  }
  rawCtx.putImageData(img, 0, 0);
}

function drawGlow(m) {
  const cv = $("stage-glow"), ctx = cv.getContext("2d");
  if (!m) { ctx.clearRect(0, 0, cv.width, cv.height); return; }
  paintRaw(m);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(raw, 0, 0, cv.width, cv.height);
}

function fitCanvas(cv) {
  const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  const dpr = Math.min(2.5, (devicePixelRatio || 1) * zoom);
  const w = Math.round((cv.clientWidth || 0) * dpr), h = Math.round((cv.clientHeight || 0) * dpr);
  if (w && h && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
  return dpr;
}

function upsample(m) {
  const frame = m.frame, [ROWS, COLS] = dims(m);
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
  ctx.beginPath();
  const lerp = (a, b) => (level - a) / (b - a);
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const a = g[y * W + x], b = g[y * W + x + 1], c = g[(y + 1) * W + x + 1], d = g[(y + 1) * W + x];
    const idx = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0);
    if (idx === 0 || idx === 15) continue;
    const T = [x + lerp(a, b), y], R = [x + 1, y + lerp(b, c)], B = [x + lerp(d, c), y + 1], L = [x, y + lerp(a, d)];
    const segs = { 1: [L, B], 2: [B, R], 3: [L, R], 4: [T, R], 5: [L, T, B, R], 6: [T, B], 7: [L, T], 8: [L, T], 9: [T, B], 10: [L, B, T, R], 11: [T, R], 12: [L, R], 13: [B, R], 14: [L, B] }[idx];
    for (let i = 0; i < segs.length; i += 2) {
      ctx.moveTo((segs[i][0] + 1) * sx, (segs[i][1] + 1) * sy);
      ctx.lineTo((segs[i + 1][0] + 1) * sx, (segs[i + 1][1] + 1) * sy);
    }
  }
  ctx.stroke();
}

function drawScope(cv, m, { overlay = true, compact = false, mode = "heat", zones = null, draft = null } = {}) {
  const k = fitCanvas(cv);
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  if (!W || !H) return;
  ctx.clearRect(0, 0, W, H);
  if (!m) return;
  if (mode === "terrain") return drawTerrain(ctx, W, H, k, m);
  paintRaw(m);
  const [rows, cols] = dims(m), aspect = cols / rows;
  const fw = Math.min(W, H * aspect), fh = fw / aspect, ox = (W - fw) / 2, oy = (H - fh) / 2;
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  if (ox > 2 || oy > 2) {
    ctx.filter = "blur(24px) brightness(.8)";
    const pad = 40 * k;
    if (ox > 2) {
      ctx.drawImage(raw, 0, 0, 1, rows, -pad, oy - pad, ox + 2 * pad, fh + 2 * pad);
      ctx.drawImage(raw, cols - 1, 0, 1, rows, ox + fw - pad, oy - pad, ox + 2 * pad, fh + 2 * pad);
    } else {
      ctx.drawImage(raw, 0, 0, cols, 1, ox - pad, -pad, fw + 2 * pad, oy + 2 * pad);
      ctx.drawImage(raw, 0, rows - 1, cols, 1, ox - pad, oy + fh - pad, fw + 2 * pad, oy + 2 * pad);
    }
    ctx.filter = "none";
  }
  if (ox > 2 || oy > 2) {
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
  if (zones && (zones.length || draft)) drawZones(ctx, zones, draft, ox, oy, fw / COLS, fh / ROWS, k);
  if (!overlay) return;
  const f = m.features, sx = fw / COLS, sy = fh / ROWS;
  if (!f.present || !f.bbox) return;
  const { g, W: gw, H: gh } = upsample(m);
  const [br, bc, bh, bw] = f.bbox;
  ctx.save();
  ctx.beginPath(); ctx.rect(ox + (bc - 1) * sx, oy + (br - 1) * sy, (bw + 2) * sx, (bh + 2) * sy); ctx.clip();
  ctx.translate(ox, oy);
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(255,255,255,.55)"; ctx.lineWidth = 1.2 * k;
  contour(ctx, g, gw, gh, f.ambient + 2.5, fw / cols / 2, fh / rows / 2);
  ctx.strokeStyle = "rgba(255,255,255,.28)"; ctx.setLineDash([3 * k, 4 * k]);
  contour(ctx, g, gw, gh, f.ambient + 6, fw / cols / 2, fh / rows / 2);
  ctx.setLineDash([]);
  ctx.restore();
  const all = m.trail || [];
  const spread = (i) => all.length ? Math.max(...all.map((p) => p[i])) - Math.min(...all.map((p) => p[i])) : 0;
  const trail = Math.hypot(spread(0), spread(1)) >= TRAIL_MIN_CELLS ? all : [];
  for (let i = 1; i < trail.length; i++) {
    const a = trail[i - 1], b = trail[i];
    ctx.strokeStyle = `rgba(255,255,255,${(0.06 + 0.55 * i / trail.length).toFixed(3)})`;
    ctx.lineWidth = (0.8 + 1.8 * i / trail.length) * k;
    ctx.beginPath(); ctx.moveTo(ox + (a[1] + .5) * sx, oy + (a[0] + .5) * sy); ctx.lineTo(ox + (b[1] + .5) * sx, oy + (b[0] + .5) * sy); ctx.stroke();
  }
  if (compact) return;
  const live = m === thermal.last;
  const shown = live ? liveActivity() : m.shown;
  if (!shown || shown.act === "away") return;
  const { act, word: label } = shown;
  const st = S.status ? currentState() : "clear";
  const alerting = live && (st === "verifying" || st === "confirmed");
  const dotColor = alerting ? (st === "confirmed" ? "#FF4D5E" : "#FFC53D") : TAG_COLOR[act === "fall" ? "lying" : act] || "#fff";
  const [r, c, h, w] = f.bbox;
  const fs = 13 * k;
  ctx.font = `600 ${fs}px "Geist", system-ui, sans-serif`;
  const tw = ctx.measureText(label).width + 26 * k, th = fs + 13 * k;
  let tx = ox + (c + w / 2) * sx - tw / 2, ty = oy + r * sy - th - 12 * k;
  if (ty < 54 * k) ty = oy + (r + h) * sy + 12 * k;
  tx = Math.max(12 * k, Math.min(W - tw - 12 * k, tx));
  ty = Math.max(12 * k, Math.min(H - th - 56 * k, ty));
  ctx.fillStyle = "rgba(11,11,10,.72)"; roundRect(ctx, tx, ty, tw, th, 7 * k); ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,.18)"; ctx.lineWidth = k; ctx.stroke();
  ctx.fillStyle = dotColor; ctx.beginPath(); ctx.arc(tx + 11 * k, ty + th / 2, 3.2 * k, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#fff"; ctx.textBaseline = "middle"; ctx.fillText(label, tx + 19 * k, ty + th / 2 + .5 * k);
  ctx.textBaseline = "alphabetic";
  if (f.body_temp && ty + th + 22 * k < H - 52 * k) {
    ctx.font = `500 ${12 * k}px "Geist Mono", ui-monospace, monospace`; ctx.fillStyle = "rgba(255,255,255,.8)";
    ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 4 * k;
    ctx.fillText(`${f.body_temp.toFixed(1)} °C`, tx + 4 * k, ty + th + 15 * k);
    ctx.shadowBlur = 0;
  }
}
const TAG_COLOR = { standing: "#C9C4DA", walking: "#FFA155", sitting: "#5EE0CF", bending: "#F07FE0", lying: "#8E9CFF" };

function drawZones(ctx, zones, draft, ox, oy, sx, sy, k) {
  ctx.save();
  ctx.font = `600 ${12 * k}px "Geist", system-ui, sans-serif`; ctx.textBaseline = "middle";
  for (const z of draft ? [...zones, draft] : zones) {
    const x = ox + z.c0 * sx, y = oy + z.r0 * sy, w = (z.c1 - z.c0 + 1) * sx, h = (z.r1 - z.r0 + 1) * sy, drawing = z === draft;
    ctx.fillStyle = drawing ? "rgba(143,180,255,.2)" : "rgba(143,180,255,.07)"; ctx.fillRect(x, y, w, h);
    ctx.setLineDash(drawing ? [] : [5 * k, 4 * k]); ctx.lineWidth = 1.5 * k;
    ctx.strokeStyle = drawing ? "rgba(200,215,255,.95)" : "rgba(200,215,255,.55)"; ctx.strokeRect(x + k, y + k, w - 2 * k, h - 2 * k);
    if (!z.name) continue;
    const tw = ctx.measureText(z.name).width + 16 * k, th = 22 * k;
    if (tw > w - 8 * k || th > h - 8 * k) continue;
    ctx.setLineDash([]); ctx.fillStyle = "rgba(10,8,18,.6)"; roundRect(ctx, x + 6 * k, y + 6 * k, tw, th, 6 * k); ctx.fill();
    ctx.fillStyle = "rgba(225,232,255,.92)"; ctx.fillText(z.name, x + 14 * k, y + 6 * k + th / 2 + .5 * k);
  }
  ctx.restore();
}

function drawTerrain(ctx, W, H, k, m) {
  const { g, W: gw, H: gh } = upsample(m);
  const rows = gh, step = Math.max(2, Math.round(gh / 24));
  const top = H * (.1 + .3 * thermal.tilt), bottom = H * .9, yaw = thermal.yaw;
  ctx.fillStyle = "#07060C"; ctx.fillRect(0, 0, W, H);
  for (let r = 0; r < rows; r += step) {
    const depth = r / (rows - 1), scale = .58 + .42 * depth;
    const width = Math.min(W * .9, H * 1.5) * scale, x0 = (W - width) / 2 + (1 - depth) * yaw * W * .18, y0 = top + (bottom - top) * depth, amp = H * (.2 + .2 * thermal.tilt) * scale;
    const pts = [];
    for (let c = 0; c < gw; c++) {
      const v = heatV(g[r * gw + c], m);
      pts.push([x0 + (c / (gw - 1)) * width, y0 - Math.pow(v, 1.4) * amp, v]);
    }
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

document.querySelector(".mode").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  thermal.mode = b.dataset.mode;
  $("stage").dataset.mode = thermal.mode;
  document.querySelectorAll(".mode button").forEach((x) => x.setAttribute("aria-checked", x === b));
  try { localStorage.setItem("fg-view", thermal.mode); } catch (err) { }
  redrawThermal();
});
try { const v = localStorage.getItem("fg-view"); if (v === "terrain") document.querySelector('.mode [data-mode="terrain"]').click(); } catch (err) { }

const replay = { from: 0, to: 0, alertT: 0, start: 0, raf: 0, src: null };
async function startFallReplay(alertT) {
  cancelAnimationFrame(replay.raf);
  const run = replay.run = (replay.run || 0) + 1;
  replay.alertT = alertT; replay.src = null;
  if (thermal.buf.length && thermal.buf[0].t < alertT + 1) {
    replay.src = frameAt;
    replay.from = Math.max(thermal.buf[0].t, alertT - 8);
    replay.to = Math.min(thermal.buf[thermal.buf.length - 1].t, alertT + 3);
  }
  replay.start = performance.now();
  const ev = S.status && S.status.recent.find((e) => Math.abs(e.ts - alertT) < 2);
  if (ev && ev.has_clip) fetchClip(ev.id).then((clip) => {
    if (!clip || replay.run !== run) return;
    replay.src = (t) => { const ts = clip.thermal_ts; let lo = 0, hi = ts.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (ts[m] < t) lo = m + 1; else hi = m; } return clip.objs[lo]; };
    replay.from = Math.max(clip.t0, alertT - 8); replay.to = Math.min(clip.t0 + clip.dur, alertT + 5);
    replay.start = performance.now();
  });
  const tick = () => {
    if ($("sheet").hidden || replay.run !== run) return;
    const hasReplay = !!replay.src && replay.to > replay.from + 1;
    document.querySelector(".replay-bar").hidden = !hasReplay;
    if (!hasReplay) {
      drawScope($("sheet-thermal"), thermal.last, { overlay: true });
      $("replay-label").textContent = "Live view"; $("replay-time").textContent = "";
      replay.raf = requestAnimationFrame(tick); return;
    }
    const len = replay.to - replay.from, loop = len + 1.2;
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
  $("hud-fps").textContent = th.ok && th.fps != null ? `${th.fps.toFixed(0)} fps` : "";
  const badge = $("thermal-badge");
  const want = th.source || src;
  const label = !CAN_PICK_HEAT ? (th.ok ? "Thermal sensor" : "Thermal sensor: not connected")
    : th.ok || want !== src ? (SRC_TAG[want] || "Thermal sensor") : "Thermal sensor: not connected";
  if (badge.dataset.label !== label) badge.dataset.label = label, badge.innerHTML = esc(label).replace(/^Thermal sensor (?=\d)/, '<span class="src-long">Thermal sensor </span>');
  $("src-menu").querySelectorAll("[data-src]").forEach((x) => x.setAttribute("aria-checked", x.dataset.src === want));
  if (!th.ok) {
    $("scope-empty").hidden = false;
    $("scope-empty").textContent = th.error ? "The thermal sensor isn't connected." + (can("devices") ? " See Devices." : "") : "Waiting for the thermal sensor";
  }
}

class Sweep {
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
    const P = this.seconds, edge = 4 * dpr;
    const xOf = (t) => (W - edge) - ((now - t) / P) * (W - edge);
    const yOf = (v) => this.lines === 1 ? H - 3 * dpr - (v / this.range) * (H - 8 * dpr) : H / 2 - (v / this.range) * (H / 2 - 4 * dpr);
    const visible = (t) => t <= now && t >= now - P;
    const colors = this.colorKeys.map((k) => C[k]);
    if (this.lines === 1) {
      ctx.beginPath(); let pen = false, prevT = null, startX = 0;
      for (const [t, v] of this.data) {
        if (!visible(t)) continue;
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
      let pen = false;
      for (const [t, v] of this.data) {
        if (!visible(t)) { pen = false; continue; }
        const val = this.lines === 1 ? v : v[k];
        if (!pen) ctx.moveTo(xOf(t), yOf(val)); else ctx.lineTo(xOf(t), yOf(val));
        pen = true;
      }
      ctx.stroke();
    });
    for (const mt of this.markers) {
      if (!visible(mt)) continue;
      const x = Math.round(xOf(mt)) + .5;
      ctx.strokeStyle = C.warn; ctx.lineWidth = 1.5 * dpr; ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); ctx.setLineDash([]);
    }
    if (this.lines === 1 && this.data.length) {
      const [lt, lv] = this.data[this.data.length - 1];
      ctx.fillStyle = colors[0]; ctx.beginPath(); ctx.arc(xOf(Math.min(lt, now)), yOf(lv), 3.2 * dpr, 0, Math.PI * 2); ctx.fill();
    }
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
  if (S.view === "setup" && typeof setupFrame === "function") setupFrame();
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

const TL = { activity: null, events: [] };
async function loadActivity() {
  try {
    const [act, ev] = await Promise.all([fetch("/api/activity").then((r) => r.json()), fetch("/api/events?kind=all").then((r) => r.json())]);
    TL.activity = act;
    TL.events = ev.filter((e) => e.ts >= act.start);
    drawTimeline(); summariseToday();
  } catch (e) { }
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
  ctx.font = `500 ${11.5 * dpr}px "Geist Mono", ui-monospace, monospace`; ctx.textBaseline = "top";
  const step = W / dpr < 600 ? 6 : 3;
  for (let h = 0; h <= 24; h += step) {
    const x = Math.round((h / 24) * (W - 1)) + .5;
    ctx.strokeStyle = C.grid; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, bandY); ctx.lineTo(x, H - axis); ctx.stroke();
    const nowX = (((Date.now() / 1000 - TL.activity.start) / 60) / 1440) * W;
    if (h < 24 && Math.abs(x + 18 * dpr - nowX) > 40 * dpr) { ctx.fillStyle = C.label; ctx.fillText(`${pad(h)}:00`, x + 4 * dpr, H - axis + 6 * dpr); }
  }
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
  const bins = new Map();
  for (const [m, level] of TL.activity.minutes) { const b = Math.floor(m / 5), cur = bins.get(b) || [0, 0]; bins.set(b, [cur[0] + level, cur[1] + 1]); }
  const binW = W / 288, barW = Math.max(1, binW - 1.5 * dpr);
  for (const [b, [sum, n]] of bins) {
    const level = sum / n, x = b * binW;
    const h = level < 0.15 ? 2 * dpr : Math.max(4 * dpr, Math.min(1, Math.sqrt(level / 1.5)) * barsH);
    ctx.fillStyle = level < 0.15 ? C.ink4 : C.ink3;
    roundRect(ctx, x, barsY + barsH - h, barW, h, Math.min(barW / 2, 2 * dpr)); ctx.fill();
  }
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
  ctx.font = `500 ${11.5 * dpr}px "Geist Mono", ui-monospace, monospace`; ctx.textBaseline = "top";
  const nowLabel = "Now", nlw = ctx.measureText(nowLabel).width;
  ctx.fillText(nowLabel, Math.min(W - nlw, nx + 5 * dpr), H - axis + 6 * dpr);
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
  const falls = real.filter((e) => (e.status === "confirmed" || e.status === "acknowledged") && e.outcome !== "false_alarm").length;
  const fa = real.filter((e) => e.status === "recovered" || e.status === "cancelled" || e.outcome === "false_alarm").length;
  const states = TL.activity.states || [], counts = {};
  for (const [, st] of states) counts[st] = (counts[st] || 0) + 1;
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

function eventKind(e) {
  if (e.detector === "test") return { tone: "test", icon: "i-flask", title: "Test alert" };
  switch (e.status) {
    case "verifying": return { tone: "warn", icon: "i-alert", title: "Possible fall, checking" };
    case "confirmed": return { tone: "crit", icon: "i-fall", title: "Fall, waiting for response" };
    case "acknowledged": return e.outcome === "false_alarm" ? { tone: "ok", icon: "i-ok", title: "False alarm" }
      : { tone: "crit", icon: "i-fall", title: e.outcome === "fall" ? "Real fall" : "Fall, responded" };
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
    case "cancelled": return `Marked as a false alarm by ${e.responder ? firstName(e.responder) : "someone"}${response(e) ? `, ${response(e)} after the alert` : ""}`;
    case "confirmed": return [e.after_fall, posture].filter(Boolean).join(", ") + ". Waiting for someone to respond";
    case "acknowledged": return `${e.responder ? firstName(e.responder) : "Someone"}: “I'm on it” after ${response(e)}`
      + (e.outcome ? `, ${OUTCOME_WORD[e.outcome].toLowerCase()}` : "") + (e.escalated_ts ? `, ${escalatedWord(e).toLowerCase()}` : "");
  }
  return e.after_fall || "";
}
const escalatedWord = (e) => /^(No caregiver was on duty|Everyone is alerted|No response in)/.test(e.escalate_reason || "")
  ? "Family alerted" : "Every caregiver alerted";
function renderRecent() {
  const list = S.status.recent, key = JSON.stringify(list.map((e) => [e.id, e.status, e.outcome])), tick = Math.floor(Date.now() / 30000);
  if (key === S.recentKey && tick === S.recentTick) return;
  const first = S.recentKey === "", changed = key !== S.recentKey;
  S.recentKey = key; S.recentTick = tick;
  if (changed && !first && S.view === "events") loadEvents();
  if (changed && !first) loadActivity();
  const seen = S.seenEvents || new Set(list.map((e) => `${e.id}:${e.status}`));
  S.seenEvents = new Set(list.map((e) => `${e.id}:${e.status}`));
  $("recent-list").innerHTML = list.length ? list.map((e) => {
    const k = eventKind(e), day = dayLabel(e.ts);
    const when = day !== "Today" ? new Date(e.ts * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : Date.now() / 1000 - e.ts < 3600 ? ago(e.ts).replace(" min ago", "m ago").replace(" s ago", "s ago") : "";
    return `<li data-tone="${k.tone}"${seen.has(`${e.id}:${e.status}`) ? "" : ' class="fresh"'}><a class="ev-link" href="#/events/${e.id}" aria-label="Review: ${esc(k.title)} at ${hm(e.ts)}">
      <span class="ev-time">${hm(e.ts)}<small>${when}</small></span>
      <span class="ev-main"><b>${k.title}</b><span>${esc(eventDetail(e))}</span></span>
      <canvas class="ev-thumb" data-thumb="${e.has_clip ? e.id : ""}" width="64" height="48" aria-hidden="true"></canvas></a></li>`;
  }).join("") : `<li class="empty-row"><span class="empty">Nothing yet. Possible falls, false alarms and tests show up here.</span></li>`;
  $("recent-list").querySelectorAll("canvas[data-thumb]").forEach((cv) => drawThumb(cv, cv.dataset.thumb));
}
const HOW = { "AI model": "Detected by the AI model", "impact rule": "Detected by impact", "lying rule": "Lying still too long", "posture drop": "The thermal sensor saw a drop to the floor",
  "motion sensor": "A hard fall, then staying down, out of the thermal sensor's view", "impact + posture": "Detected by impact, then on the floor", test: "A test alert" };
const how = (e) => (e.detector === "test" || can("research") ? HOW[e.detector] || "" : "");
const E = { rows: [], sel: null, clip: null, thumbs: new Map(), labels: null, playing: false, pos: 0, speed: 1, raf: 0, lastT: 0 };
const SPEEDS = [1, 0.5, 0.25];

function frameObj(frame, lo, hi, rows, cols) {
  const s = Float32Array.from(frame).sort(), amb = s[s.length >> 1], [rlo, cut] = roomBand(frame, amb);
  return { frame, rows, cols, lo: lo ?? amb - 1.5, hi: hi ?? Math.max(s[s.length - 1], amb + 8), rlo, cut, features: { ambient: amb, present: false } };
}
function thumbFrame(id) {
  if (!E.thumbs.has(id)) E.thumbs.set(id, fetch(`/api/clips/${id}/thumb`).then((r) => (r.ok ? r.json() : null)).then((d) => d && d.frame && d).catch(() => null));
  return E.thumbs.get(id);
}
async function drawThumb(cv, id) {
  const ctx = cv.getContext("2d");
  ctx.fillStyle = "#07060C"; ctx.fillRect(0, 0, cv.width, cv.height);
  const f = id ? await thumbFrame(Number(id)) : null;
  if (!f) {
    const n = 8, s = cv.width / n, rows = Math.ceil(cv.height / s);
    for (let y = 0; y < rows; y++) for (let x = 0; x < n; x++) {
      ctx.fillStyle = `rgb(${24 + ((x * 7 + y * 5) % 4) * 4}, ${10 + (x + y) % 3 * 2}, ${48 + ((x * 3 + y) % 5) * 6})`;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x * s + 1, y * s + 1, s - 2, s - 2, s * .18) : ctx.rect(x * s + 1, y * s + 1, s - 2, s - 2); ctx.fill();
    }
    return;
  }
  paintRaw(frameObj(f.frame, null, null, f.rows, f.cols));
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(raw, 0, 0, cv.width, cv.height);
}

function eventsEmpty(kind) {
  const box = $("events-empty");
  box.hidden = !kind; box.dataset.kind = kind || "";
  $("review").classList.toggle("is-empty", !!kind);
  if (!kind) return;
  const look = {
    none: ["i-check", "Nothing has happened yet", "When I notice a possible fall, I keep a 16-second replay of it here: the thermal picture and the motion sensor, in sync, with what happened next.",
      can("test_alert") ? `<button class="btn btn-primary" type="button" data-ev="test"><svg>${use("i-flask")}</svg>Send a test alert</button>` : ""],
    filter: ["i-events", "Nothing of this kind", "No events match this filter.", `<button class="btn btn-quiet" type="button" data-ev="all">Show all events</button>`],
    offline: ["i-unplug", "Can't load events while disconnected", "The events are safe on the Kinemera hub. They'll show again as soon as this page can reach it.",
      `<button class="btn btn-watch" type="button" data-ev="retry">Retry</button>`],
  }[kind];
  box.innerHTML = `${kind === "offline" ? `<span class="ee-icon"><svg>${use(look[0])}</svg></span>` : kind === "none" ? emberArt("open") : heatScene(false)}<b>${look[1]}</b><p>${look[2]}</p>${look[3] ? `<div class="btn-row">${look[3]}</div>` : ""}`;
}
const EMBER_URL = (mood) => `/static/ember/ember-${mood}.svg`;
function emberArt(mood, cls = "") {
  return `<span class="ember-art ${cls}" aria-hidden="true"><img src="${EMBER_URL(mood)}" alt="" width="64" height="68" data-mood="${mood}"></span>`;
}
function heatScene(person) {
  const fig = { "1,5": 0, "1,6": 0, "2,4": 1, "2,5": 1, "2,6": 1, "2,7": 1, "3,4": 1, "3,5": 1, "3,6": 1, "3,7": 1, "4,5": 2, "4,6": 2, "5,5": 2, "5,6": 2, "6,5": 2, "6,6": 2 };
  const hot = ["#FAC127", "#F57D15", "#D44842"], cool = ["#1B0C35", "#22103F", "#1E0E3A", "#271248"];
  let cells = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 12; x++) {
    const h = person ? fig[`${y},${x}`] : undefined;
    cells += `<rect x="${x * 10 + 1}" y="${y * 10 + 1}" width="8" height="8" rx="2" fill="${h === undefined ? cool[(x * 7 + y * 3) % 4] : hot[h]}"/>`;
  }
  return `<svg class="heat-scene" viewBox="0 0 120 80" aria-hidden="true">${cells}</svg>`;
}
$("events-empty").addEventListener("click", (e) => {
  const b = e.target.closest("[data-ev]"); if (!b) return;
  if (b.dataset.ev === "test") testAlert();
  if (b.dataset.ev === "retry") { if (!S.connected) socket.connect(); loadEvents(); }
  if (b.dataset.ev === "all") $("event-filter").querySelector('[data-kind="all"]').click();
});
function weekBars(events, test) {
  const day0 = new Date(); day0.setHours(0, 0, 0, 0);
  const n = Array(7).fill(0);
  events.filter((e) => e.detector !== "test" && test(e)).forEach((e) => { const d = 6 - Math.floor((day0 / 1000 - e.ts) / 86400 + 1); if (d >= 0 && d < 7) n[d]++; });
  const max = Math.max(1, ...n);
  return `<span class="spark" aria-hidden="true">${n.map((v, i) => `<i style="--h:${Math.max(6, v / max * 100)}%"${v ? " data-on" : ""}${i === 6 ? " data-today" : ""}></i>`).join("")}</span>`;
}
async function loadWeek() {
  const [w, all] = await Promise.all([fetch("/api/summary").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch("/api/events?kind=all").then((r) => (r.ok ? r.json() : [])).catch(() => [])]);
  $("week").hidden = !w;
  if (!w) return;
  const isFall = (e) => (e.status === "confirmed" || e.status === "acknowledged") && e.outcome !== "false_alarm";
  const isAlarm = (e) => e.status === "recovered" || e.status === "cancelled" || e.outcome === "false_alarm";
  const help = w.median_response_sec == null ? "–" : w.median_response_sec < 60 ? `${Math.round(w.median_response_sec)} s` : `${Math.floor(w.median_response_sec / 60)} min ${Math.round(w.median_response_sec % 60)} s`;
  const notices = w.notices.still + w.notices.bed;
  $("week").innerHTML = `<p class="week-title">Last 7 days</p>
    <dl class="week-grid">
      <div><dt>Falls</dt><dd>${w.falls}</dd>${weekBars(all, isFall)}</div>
      <div><dt>False alarms</dt><dd>${w.false_alarms}</dd>${weekBars(all, isAlarm)}</div>
      <div><dt>Typical time to help</dt><dd>${help}</dd><small>${w.responses ? `from the fall to “I'm on it”, ${w.responses} time${w.responses > 1 ? "s" : ""}` : "no responses yet"}</small></div>
      <div><dt>Wellbeing alerts</dt><dd>${notices}</dd><small>${notices ? `${w.notices.still} no movement, ${w.notices.bed} out of bed` : "no movement or out of bed at night"}</small></div>
    </dl>`;
}
async function loadEvents() {
  loadWeek();
  const rows = await fetch(`/api/events?kind=${S.eventFilter}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  E.rows = rows || [];
  eventsEmpty(!rows ? "offline" : rows.length ? null : S.eventFilter === "all" ? "none" : "filter");
  if (!rows) { $("events-body").innerHTML = ""; return; }
  $("events-body").innerHTML = rows.map((e) => {
    const k = eventKind(e), resp = response(e);
    return `<li><button class="incident-item spot" data-id="${e.id}" aria-pressed="${E.sel === e.id}">
      <canvas class="thumb" data-thumb="${e.has_clip ? e.id : ""}" width="128" height="96" aria-hidden="true"></canvas>
      <span class="ii-main"><b>${k.title}${sevChip(e.severity)}</b>${e.resident ? `<span>${esc(e.resident.name)}, ${esc(e.resident.where)}</span>` : ""}<span>${dayLabel(e.ts)}, ${hm(e.ts)}${resp ? `, ${e.status === "cancelled" ? "false alarm" : "“I'm on it”"} after ${resp}` : ""}</span>${how(e) ? `<span class="muted">${esc(how(e))}</span>` : ""}</span>
      <i class="ii-dot" data-tone="${k.tone}"></i></button></li>`;
  }).join("");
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
  const keep = E.sel === id && E.clip && E.clip.id === id;
  E.sel = id;
  document.querySelectorAll(".incident-item").forEach((b) => b.setAttribute("aria-pressed", Number(b.dataset.id) === id));
  const e = E.rows.find((r) => r.id === id);
  showIncident(e);
  if (keep) return;
  stopPlay();
  E.clip = null;
  if (userPicked && matchMedia("(max-width: 979px)").matches) $("incident").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  if (e && e.has_clip) {
    playerLoading();
    const c = await fetchClip(id);
    if (E.sel !== id) return;
    E.clip = c;
  }
  setupPlayer(e);
}

const CLIPS = new Map();
function fetchClip(id) {
  if (!CLIPS.has(id)) {
    CLIPS.set(id, fetch(`/api/clips/${id}`).then((r) => (r.ok ? r.json() : null)).then((c) => {
      const clip = c ? unpackClip(c) : null;
      if (!clip) CLIPS.delete(id);
      else clip.id = id;
      return clip;
    }).catch(() => { CLIPS.delete(id); return null; }));
    while (CLIPS.size > 4) CLIPS.delete(CLIPS.keys().next().value);
  }
  return CLIPS.get(id);
}
function unpackClip(c) {
  if (typeof c.frames16 === "string") {
    const bin = atob(c.frames16), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const all = new Int16Array(bytes.buffer), size = c.rows * c.cols;
    c.frames = [];
    for (let k = 0; k < c.n; k++) {
      const f = new Float32Array(size);
      for (let j = 0; j < size; j++) f[j] = all[k * size + j] / 10;
      c.frames.push(f);
    }
    delete c.frames16;
  }
  return c.frames && c.frames.length ? prepClip(c) : null;
}
function playerLoading() {
  $("inc-noclip").textContent = "Loading the replay…";
  $("inc-noclip").hidden = false;
  $("player-bar").hidden = true;
  $("inc-moment").hidden = true;
  drawScope($("inc-thermal"), null, {});
}

function prepClip(c) {
  const first = c.frames[0], s = Float32Array.from(first).sort(), amb = s[s.length >> 1];
  let mx = -Infinity;
  for (const f of c.frames) for (const v of f) if (v > mx) mx = v;
  const lo = amb - 1.5, hi = Math.max(mx, amb + 8), [rlo, cut] = roomBand(first, amb);
  c.objs = c.frames.map((f) => ({ frame: f, rows: c.rows, cols: c.cols, lo, hi, rlo, cut, features: { ambient: amb, present: false } }));
  c.t0 = c.thermal_ts[0]; c.dur = Math.max(0.5, c.thermal_ts[c.thermal_ts.length - 1] - c.t0);
  return c;
}

const PUSH_STEP = { escalated: "Every caregiver's phone alerted", responded: "Other phones told someone is responding", real_fall: "The family's phones told" };
const VOICE_STEP = { help: ["asked for help", "crit"], okay: ["said they're okay", "ok"], none: ["no answer", "warn"], unclear: ["couldn't make out the answer", "warn"] };
function showIncident(e) {
  $("incident-empty").hidden = !!e;
  $("incident-body").hidden = !e;
  if (!e) return;
  const k = eventKind(e), posture = e.posture && e.posture !== "none" ? (POSTURE_WORD[e.posture] || e.posture).toLowerCase() : "";
  $("inc-kicker").textContent = `${e.resident ? e.resident.name + ", " : ""}${e.room}, ${/^(Today|Yesterday)$/.test(dayLabel(e.ts)) ? dayLabel(e.ts).toLowerCase() : dayLabel(e.ts)} at ${hms(e.ts)}`;
  $("inc-title").textContent = k.title;
  requestAnimationFrame(() => fitText($("inc-title")));
  $("inc-tag").dataset.tone = k.tone;
  $("inc-tag").textContent = { crit: "Fall", ok: "No fall", warn: "Unresolved", test: "Test" }[k.tone];
  const steps = [[e.ts, "Possible fall", how(e), "warn"]];
  if (e.status === "verifying") steps.push([null, "Checking now", "Watching for movement before alerting.", "warn"]);
  if (e.status === "recovered") steps.push([null, "Got up by themselves", "Moved again in time, so no alert was sent.", "ok"]);
  if (e.status === "confirmed" || e.status === "acknowledged") steps.push([null, "Alert sent", [e.after_fall, posture].filter(Boolean).join(", ") || "No movement after the fall", "crit"]);
  if (e.status === "confirmed") steps.push([null, "Waiting for someone to respond", "", "crit"]);
  if (e.escalated_ts) steps.push([e.escalated_ts, escalatedWord(e), e.escalate_reason || "", "crit"]);
  if (e.status === "acknowledged") steps.push([e.resolved_ts, `${e.responder ? esc(e.responder) : "Someone"}: “I'm on it”`, `${response(e)} after the first warning.`, "ok"]);
  if (e.status === "acknowledged" && e.outcome) steps.push([e.outcome_ts, OUTCOME_WORD[e.outcome], `Recorded by ${e.outcome_by || "the responder"}.`
    + (e.outcome === "fall" && !HOME ? " The family was told." : ""), e.outcome === "fall" ? "crit" : "ok"]);
  if (e.status === "cancelled") steps.push([e.resolved_ts, "Marked as a false alarm", `By ${e.responder || "someone"}, ${response(e)} after the first warning.`, "ok"]);
  if (e.status === "interrupted") steps.push([null, "Monitoring stopped", "Kinemera stopped before anyone responded: the hub was switched off or restarted.", "warn"]);
  for (const v of e.voice || []) {
    const step = v.type === "message" ? [v.t, `${esc(v.by)}: “${esc(v.text)}”`, "Said in the room by the room speaker.", "info"]
      : [v.t, `Voice check-in: ${VOICE_STEP[v.result][0]}`, "", VOICE_STEP[v.result][1]];
    let at = steps.length, last = -Infinity;
    for (let i = 0; i < steps.length; i++) { const t = steps[i][0] ?? last; if (t > v.t) { at = i; break; } last = t; }
    steps.splice(at, 0, step);
  }
  let falls = 0;
  for (const p of e.alerts || []) {
    const word = p.kind === "fall" ? (falls++ ? "Phone alert sent again" : "Phone alert sent") : PUSH_STEP[p.kind];
    if (!word) continue;
    const lost = p.phones - p.ok;
    const step = [p.t, word, `To ${p.phones} phone${p.phones === 1 ? "" : "s"}${lost ? `. ${lost} didn't go out` : ""}.`, lost ? "warn" : "info"];
    let at = steps.length, last = -Infinity;
    for (let i = 0; i < steps.length; i++) { const t = steps[i][0] ?? last; if (t > p.t) { at = i; break; } last = t; }
    steps.splice(at, 0, step);
  }
  $("inc-steps").innerHTML = steps.map(([t, b, d, tone], i) => `<li data-tone="${tone}" style="--i:${i}"><time>${t ? hms(t) : ""}</time><b>${b}</b>${d ? `<span>${esc(d)}</span>` : ""}</li>`).join("");
  facts("inc-facts", [
    ...(can("research") ? [["Detected by", esc((HOW[e.detector] || e.detector).replace("Detected by ", "").replace(/^./, (c) => c.toUpperCase()))]] : []),
    ["Impact", e.peak_accel ? `${e.peak_accel.toFixed(1)} m/s²` : "none measured"],
    ["Posture after", posture ? posture[0].toUpperCase() + posture.slice(1) : "–"],
    ["Response time", response(e) || "–"],
    ["Responded by", esc(e.responder || "–")],
  ]);
  $("inc-sev").innerHTML = sevCard(e.severity);
  $("inc-sev").hidden = !e.severity;
  $("inc-teach").hidden = !e.has_clip || !can("research");
  renderEventNotes(e);
}

function setupPlayer(e) {
  const has = !!E.clip;
  $("inc-noclip").textContent = "No replay was saved for this event.";
  $("inc-noclip").hidden = has;
  $("player-bar").hidden = !has;
  $("inc-moment").hidden = !has;
  if (!has) { drawScope($("inc-thermal"), null, {}); return; }
  E.pos = Math.max(0, E.clip.event_ts - E.clip.t0 - 4);
  if (can("research")) fillTeach(e);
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
    ctx.fillStyle = C.ink3; ctx.font = `500 ${11 * k}px "Geist", system-ui, sans-serif`; ctx.fillText("No motion data in this clip", 8 * k, H / 2 + 4 * k);
  }
  const ex = xOf(c.event_ts);
  ctx.strokeStyle = C.watch; ctx.lineWidth = 1.5 * k; ctx.setLineDash([3 * k, 3 * k]);
  ctx.beginPath(); ctx.moveTo(ex, 0); ctx.lineTo(ex, H); ctx.stroke(); ctx.setLineDash([]);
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

async function fillTeach(e) {
  if (!E.labels) E.labels = await fetch("/api/record").then((r) => r.json()).then((d) => d.labels || []).catch(() => []);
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
  if (!label) { toast("Choose what really happened first", "info"); $("inc-label").focus(); return; }
  try {
    const r = await post(`/api/clips/${E.sel}/save`, { label });
    E.clip.saved = { label, file: r.file };
    toast(`Saved to training data as ${r.file}`);
    fillTeach(E.rows.find((x) => x.id === E.sel));
  } catch (err) { toast(err.message, "err"); }
});
$("event-filter").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  S.eventFilter = b.dataset.kind;
  $("event-filter").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
  E.sel = null;
  loadEvents();
});

const R = { labels: [], target: 15, summary: null, selected: null, phase: "idle", started: 0, goIn: 0, duration: 8, timer: null, result: null, edit: null };
const NUDGE_SEC = 0.1;
const recordName = (id) => (R.labels.find((l) => l.id === id) || { name: (id || "").replace(/_/g, " ") }).name;

async function loadRecord() {
  const d = await fetch("/api/record").then((r) => r.json()).catch(() => null);
  if (!d) return;
  Object.assign(R, { labels: d.labels, target: d.target, summary: d.summary });
  renderTiles(); renderRecRecent(); renderStudio();
}
function renderTiles() {
  const counts = R.summary.counts;
  let total = 0;
  const tile = (l) => {
    const n = counts[l.id] || 0;
    total += n;
    return `<button class="rec-tile spot" data-id="${l.id}" data-kind="${l.kind}" aria-pressed="${R.selected === l.id}">
      <b>${esc(l.name)}</b>
      <span class="count"><span>${n ? `${n} recorded` : "Not started"}</span><span><strong>${n}</strong> / ${R.target}</span></span>
      <span class="bar"><i style="width:${Math.min(100, (n / R.target) * 100)}%"></i></span></button>`;
  };
  $("tiles-daily").innerHTML = R.labels.filter((l) => l.kind === "daily").map(tile).join("");
  $("tiles-fall").innerHTML = R.labels.filter((l) => l.kind === "fall").map(tile).join("");
  $("rec-total").innerHTML = `<b>${total}</b>trials recorded`;
}
function renderRecRecent() {
  const rows = R.summary.recent;
  $("rec-recent").innerHTML = rows.length ? rows.map((t) => `<tr>
    <td><b>${esc(recordName(t.label))}</b> <span class="muted">#${t.trial}</span></td>
    <td class="muted">${dayLabel(t.ts)} ${hm(t.ts)}</td>
    <td><span class="src-tag">${esc((SRC_TAG[t.source] || t.source).replace("Thermal sensor ", ""))}</span></td>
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
    try { await post("/api/record/discard", { file: d.dataset.discard }); toast("Recording discarded"); R.phase = "idle"; loadRecord(); }
    catch (err) { toast(err.message, "err"); }
  }
});

function renderStudio() {
  $("studio").dataset.phase = R.phase;
  const l = R.labels.find((x) => x.id === R.selected);
  $("studio-name").textContent = l ? l.name : "Nothing selected";
  fitText($("studio-name"));
  $("studio-how").textContent = l ? l.how : "Choose what you're about to do. Then press Record, or the space bar.";
  $("studio-safety").hidden = !(l && l.kind === "fall");
  const n = l && R.summary ? R.summary.counts[l.id] || 0 : 0;
  $("studio-kicker").textContent = l ? `Trial ${n + 1} of ${R.target}` : "Pick an activity";
  const s = S.status, phoneOk = s && s.sensors.acc.ok, thermOk = s && s.sensors.thermal.ok;
  $("rec-btn").disabled = !l || (["idle", "done"].includes(R.phase) && (!phoneOk || !thermOk)) || R.phase === "countdown" || R.phase === "saving";
  $("rec-btn-text").textContent = { idle: "Record", done: "Record again", countdown: "Get ready", recording: "Stop", saving: "Saving" }[R.phase];
  $("rec-cancel").hidden = !(R.phase === "countdown" || R.phase === "recording");
  $("studio-live").hidden = R.phase !== "recording";
  $("rec-duration").disabled = R.phase === "recording" || R.phase === "countdown";
  if (R.phase === "idle") { setRing(0); $("ring-big").textContent = l ? "Ready" : "–"; $("ring-small").textContent = l ? "press Record" : ""; }
  let note = "";
  if (s && !phoneOk) note = "The motion sensor isn't sending anything, so the recording would have no motion. Check Devices.";
  else if (s && !thermOk) note = "The thermal sensor isn't sending anything. Check Devices.";
  else if (s && !s.sensors.gyr.ok) note = "No turning readings, so recordings will only have movement. Check Devices.";
  else note = "Fall alerts are paused while this page is open.";
  $("studio-note").textContent = note;
  renderResult();
}
function setRing(p) { $("ring-fill").style.strokeDashoffset = 326.7 * (1 - Math.max(0, Math.min(1, p))); }
function renderResult(force) {
  const box = $("rec-result"), r = R.result;
  box.hidden = !(R.phase === "done" && r);
  if (box.hidden) { box.dataset.for = ""; return; }
  if (!force && box.dataset.for === r.file) return;
  box.dataset.for = r.file;
  const e = R.edit, timed = e && e.a0 != null;
  const changed = timed && (e.label !== r.label || e.a0 !== r.action_start || e.a1 !== r.action_end);
  box.innerHTML = `<h4>${r.usable ? "Saved" : "Saved, but check this one"}: ${esc(recordName(r.label))} #${r.trial}</h4>
    <ul>${r.checks.map(([k, v, st]) => `<li data-s="${st}"><span>${k}</span><b>${v}</b></li>`).join("")}</ul>
    ${timed ? `<label class="dur">What was this?<select id="rec-relabel">${R.labels.map((l) =>
      `<option value="${l.id}"${l.id === e.label ? " selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>
    ${traceChart(r, e)}
    <div class="nudge">${[["a0", "Start"], ["a1", "End"]].map(([k, name]) => `<span><button class="btn btn-quiet btn-sm" data-nudge="${k}" data-by="-1" aria-label="${name} earlier">−</button>
      <b>${name} ${e[k].toFixed(1)} s</b><button class="btn btn-quiet btn-sm" data-nudge="${k}" data-by="1" aria-label="${name} later">+</button></span>`).join("")}</div>
    <p class="studio-note">${r.settled ? "End found where the movement settled." : "The movement didn't settle before Stop, so the end is 2 s before it. Check it."}</p>` : ""}
    <div class="row">${timed ? `<button class="btn btn-sm" id="rec-save-edit"${changed ? "" : " disabled"}>Save changes</button>` : ""}
      <button class="btn btn-quiet btn-sm" data-discard="${esc(r.file)}">Discard</button></div>`;
}
function traceChart(r, e) {
  const W = 320, H = 96, pad = 4, m = r.trace || [], T = r.seconds || 1;
  const lo = Math.min(...m, 9.8) - 0.5, hi = Math.max(...m, 9.8) + 0.5;
  const x = (t) => (pad + (t / T) * (W - 2 * pad)).toFixed(1), y = (v) => (H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad)).toFixed(1);
  const line = m.map((v, i) => `${x(i / r.trace_hz)},${y(v)}`).join(" ");
  const mark = (t, name) => `<line class="mark" x1="${x(t)}" x2="${x(t)}" y1="${pad}" y2="${H - pad}"/><text x="${x(t)}" y="${H - 6}" dx="3">${name}</text>`;
  return `<svg class="trace" viewBox="0 0 ${W} ${H}" role="img" aria-label="Phone movement over the recording, with the start and end of the action marked">
    <rect class="still" x="${pad}" y="${pad}" width="${Math.max(0, x(e.a0) - pad)}" height="${H - 2 * pad}"/>
    ${m.length ? `<polyline points="${line}"/>` : `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">No phone movement recorded</text>`}
    ${mark(e.a0, "Start")}${mark(e.a1, "End")}</svg>`;
}
document.addEventListener("click", async (ev) => {
  const n = ev.target.closest("[data-nudge]");
  if (n && R.edit) {
    const e = R.edit, k = n.dataset.nudge, v = Math.round((e[k] + Number(n.dataset.by) * NUDGE_SEC) * 10) / 10;
    const [min, max] = k === "a0" ? [0, e.a1 - 0.5] : [e.a0 + 0.5, R.result.seconds];
    if (v >= min - 1e-6 && v <= max + 1e-6) { e[k] = v; renderResult(true); }
  }
  if (ev.target.id === "rec-save-edit") {
    const r = R.result, e = R.edit;
    try {
      const d = await post("/api/record/edit", { file: r.file, label: e.label, action_start: r.t0 + e.a0, action_end: r.t0 + e.a1 });
      Object.assign(r, d, { action_start: e.a0, action_end: e.a1 });
      toast("Trial updated"); renderResult(true); loadRecord();
    } catch (err) { toast(err.message, "err"); }
  }
});
document.addEventListener("change", (ev) => {
  if (ev.target.id === "rec-relabel" && R.edit) { R.edit.label = ev.target.value; renderResult(true); }
});
function renderStudioLive() {
  const s = S.status;
  $("rec-act").textContent = ACT_WORD[s.activity.label];
  if (R.phase === "recording" && s.recording.active) {
    $("live-frames").textContent = s.recording.thermal_frames;
    $("live-acc").textContent = s.recording.samples.acc || 0;
    $("live-gyr").textContent = s.recording.samples.gyr || 0;
  }
  if (R.phase === "recording" && !s.recording.active && performance.now() - R.started > 1500) finishRecording(null);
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
  let started;
  try { started = await post("/api/record/start", { label: R.selected }); }
  catch (err) { toast(err.message, "err"); R.phase = "idle"; renderStudio(); return; }
  beep(990, 0.15);
  R.phase = "recording"; R.started = performance.now(); R.goIn = started.go_in || 0; renderStudio();
  let cue = R.goIn ? "still" : "go";
  R.timer = setInterval(() => {
    const el = (performance.now() - R.started) / 1000, sinceGo = el - R.goIn;
    if (cue === "still" && sinceGo >= 0) { cue = "go"; beep(1320, 0.25); }
    $("studio").dataset.cue = cue;
    if (sinceGo < 0) { $("ring-big").textContent = Math.ceil(-sinceGo); $("ring-small").textContent = "stand still"; }
    else if (R.goIn && sinceGo < 1) { $("ring-big").textContent = "Go"; $("ring-small").textContent = "do the movement"; }
    else { $("ring-big").textContent = el.toFixed(1); $("ring-small").textContent = R.duration ? `of ${R.duration} s` : "seconds"; }
    setRing(R.duration ? el / R.duration : (el % 10) / 10);
    if (R.duration && el >= R.duration) stopRecording();
  }, 100);
}
async function stopRecording() {
  if (R.phase !== "recording") return;
  clearInterval(R.timer); R.phase = "saving"; renderStudio();
  try { finishRecording(await post("/api/record/stop")); }
  catch (err) { toast(err.message, "err"); finishRecording(null); }
}
function finishRecording(result) {
  clearInterval(R.timer);
  $("studio").dataset.cue = "";
  R.result = result; R.phase = result ? "done" : "idle";
  R.edit = result ? { label: result.label, a0: result.action_start ?? null, a1: result.action_end ?? null } : null;
  if (result) { beep(520, 0.12); $("ring-big").textContent = "Saved"; $("ring-small").textContent = `${result.seconds} s of data`; setRing(1); }
  loadRecord();
}
setInterval(() => { if (S.view === "record" && can("research")) socket.emit("record_page"); }, 2000);
$("rec-btn").addEventListener("click", startFlow);
$("rec-cancel").addEventListener("click", async () => {
  clearInterval(R.timer);
  if (R.phase === "recording") await post("/api/record/cancel").catch(() => {});
  R.phase = "idle"; $("studio").dataset.cue = ""; renderStudio(); toast("Recording cancelled, nothing saved");
});
document.addEventListener("keydown", (e) => {
  if (S.view !== "record" || e.code !== "Space" || ["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(document.activeElement.tagName)) return;
  e.preventDefault(); startFlow();
});

const LOC = { v: null };
const LOC_FILE = "/phyphox/kinemera.phyphox";
const hasFix = (l) => !!l && (l.state === "on" || l.state === "stale");
const roomWhere = () => { const sp = S.status && S.status.spot; return sp ? `${S.status.settings.room_name}, ${sp.words}` : ""; };
const fixWords = (l) => `${l.state === "on" ? "Located" : "Last located"} ${l.age < 5 ? "just now" : dur(l.age) + " ago"}${l.accuracy == null ? "" : `, within ${Math.round(l.accuracy)} m`}`;
async function loadLocation() {
  if (!can("location") || document.hidden) return;
  try { const r = await fetch("/api/location"); if (r.ok) { LOC.v = await r.json(); renderLocation(); } } catch (e) { }
}
function renderLocation() {
  const l = LOC.v, fix = hasFix(l), w = $("where"), inRoom = roomWhere();
  w.hidden = !inRoom && (!l || l.state === "elsewhere");
  const html = w.hidden ? "" : `<svg>${use("i-pin")}</svg>` + (inRoom ? `<span>${esc(inRoom)}</span>`
    : fix ? `<span>Out of the room. Phone GPS: ${fixWords(l).replace(/^L/, "l")}</span>`
    : l.state === "waiting" ? "<span>Waiting for a location fix</span>"
    : `<span>Location off</span><a class="link" href="#/devices">Set up</a>`);
  if (w.dataset.html !== html) { w.innerHTML = html; w.dataset.html = html; }
  renderDevLoc();
}
function renderDevLoc() {
  const box = $("dev-loc"), l = LOC.v;
  box.hidden = !can("location") || !l || l.state === "elsewhere";
  if (box.hidden) return;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
  let qr = "";
  if (!local) { try { const q = qrcode(0, "M"); q.addData(location.origin + LOC_FILE); q.make(); qr = `<div class="loc-qr">${q.createSvgTag({ cellSize: 3, margin: 2, scalable: true })}</div>`; } catch (e) { } }
  const setup = `<details><summary>How to turn it on</summary><ol>`
    + `<li>In Phyphox, tap + and add the Kinemera experiment: ${local ? "" : "scan this code, or "}<a class="link" href="${LOC_FILE}" download>download it</a> and open it on the phone.</li>`
    + `<li>Open “Kinemera motion and location”, allow location, turn on remote access and press play.</li></ol>${qr}</details>`;
  const key = JSON.stringify([l.state, hasFix(l) ? [l.accuracy, Math.round(l.age / 5), l.lat, l.lon] : null, local]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  box.innerHTML = hasFix(l)
    ? `<p class="dev-loc-line"><svg>${use("i-pin")}</svg><span>Phone GPS: ${fixWords(l).replace(/^L/, "l")}</span></p>`
      + (l.state === "stale" ? `<div class="hint hint-quiet"><b>No new location for a while.</b> GPS often drops out indoors. It comes back by itself near a window or outside.</div>` : "")
    : l.state === "waiting" ? `<div class="hint hint-quiet"><b>Waiting for a location fix.</b> GPS works best outdoors or near a window, and the first fix can take a minute. Deep indoors it may not get one.</div>`
    : `<div class="hint hint-quiet"><b>Location isn't being shared.</b> The motion sensor is sending movement only.${setup}</div>`;
}
if (can("location")) { loadLocation(); setInterval(loadLocation, 5000); }

const facts = (id, rows) => ($(id).innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join(""));
function hint(id, html) { $(id).hidden = !html; if (html) $(id).innerHTML = html; }
function renderDevices() {
  const s = S.status, ph = s.sensors.acc, gy = s.sensors.gyr, th = s.sensors.thermal, info = th.info || {};
  const DEV = can("research");
  const tech = (txt) => DEV ? `<details><summary>Technical details</summary>${txt}</details>` : "";
  const phState = $("dev-phone-state"), kitOff = s.connected === false;
  phState.className = "dev-state " + (ph.ok ? (gy.ok && !ph.mock ? "ok" : "warn") : "bad");
  phState.textContent = kitOff ? "Not connected" : ph.ok ? (ph.mock ? "Test data, no sensor connected" : "Connected") : "Not sending";
  facts("dev-phone-facts", [
    ["Movement readings", ph.ok ? `${ph.rate.toFixed(0)} a second` : "–"],
    ["Turning readings", gy.ok ? `${gy.rate.toFixed(0)} a second` : "not received"],
    ["Last reading", ago(ph.last)],
    ...(DEV ? [["Gravity included", ph.gravity === null ? "–" : ph.gravity ? "Yes" : "No"], ["Source", ph.mock ? "Test data" : "Phone (Phyphox)"]] : []),
  ]);
  let h = "";
  if (kitOff) h = kitAt() ? `<b>The sensors are watching a home kit (${esc(kitAt())}) right now.</b> Choose this room again under Kinemera hub to watch it.`
    : "<b>Your Kinemera hub isn't connected yet.</b> Plug it in at home and switch it on, with the motion sensor charged. This page updates by itself.";
  else if (ph.mock) h = "<b>These readings are test data.</b> No motion sensor is connected, so a real fall can't be felt.";
  else if (!ph.ok) h = `<b>The motion sensor isn't sending anything.</b> Check it's switched on, charged, and on the same Wi-Fi as the hub.`
    + tech(`${ph.problem ? esc(ph.problem) + " " : ""}Phyphox at <code>${esc(ph.url)}</code> (PHONE_URL in config.py), remote access on.`);
  else if (!gy.ok) h = `<b>Only half the motion readings are arriving.</b> Turning isn't being measured, so some falls are harder to tell apart.`
    + tech("Use a Phyphox experiment that records both the accelerometer and the gyroscope.");
  else if (ph.gravity === false) h = `<b>The motion sensor is set up wrongly.</b>` + tech("Use the plain accelerometer in Phyphox, not linear acceleration.");
  hint("dev-phone-hint", h);
  $("dev-thermal-title").textContent = "Thermal sensor";
  const switching = info.source && th.source && info.source !== th.source;
  $("mini-thermal").classList.toggle("frozen", !th.ok || switching);
  $("thermal-switch").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x.dataset.src === th.source));
  const tState = $("dev-thermal-state");
  tState.className = "dev-state " + (switching ? "warn" : th.ok ? "ok" : "bad");
  tState.textContent = kitOff ? "Not connected" : switching ? "Switching…"
    : th.ok ? ({ webcam: "Connected, 32×24", webcam80: "Connected, 80×62" }[info.source] || "Connected")
    : th.error ? "Not connected" : "Connecting…";
  const f = th.features || {};
  facts("dev-thermal-facts", [
    ["Updates a second", th.ok ? `${th.fps.toFixed(1)}` : "–"],
    ["Room temperature", f.ambient ? `${f.ambient} °C` : "–"], ["Person", f.present ? `${POSTURE_WORD[f.posture]}` : "not in view"],
  ]);
  let t = "";
  if (kitOff) t = "Nothing from this place's thermal sensor yet.";
  else if (th.error) t = "<b>The thermal sensor isn't connected.</b> Check its cable into the hub. Falls to the floor can't be seen until it's back." + tech(esc(th.error));
  else if (info.source === "webcam80") t = "Shown at 80 × 62. Falls are checked on the same 32 × 24 grid as the standard sensor, so they're detected the same way. Only thermal readings are kept. The sensor can't take pictures.";
  else t = "Only the 32 × 24 thermal readings are kept. The sensor can't take pictures.";
  hint("dev-thermal-hint", t);
  $("dev-thermal-hint").classList.toggle("hint-quiet", !th.error);
  const crashes = Object.entries(s.crashes || {}).map(([k, v]) => `${k} ×${v}`).join(", ");
  facts("dev-laptop-facts", [
    ["Hub", esc(s.hub || "–")], ["Running for", dur(s.uptime)],
    ["Countdown before the alarm", `${s.settings.verification_sec} s`], ["Sensitivity", s.settings.sensitivity[0].toUpperCase() + s.settings.sensitivity.slice(1)],
    ...(DEV ? [["Detector", esc(s.detector)], ["Trained model", s.model_ready ? "Ready" : "Not trained yet"], ["Restarted after an error", crashes || "never"]] : []),
  ]);
  renderVoiceDevice(s, kitOff);
  renderSensorsAt();
  if (EDIT_ROOM) renderZones();
}
function renderVoiceDevice(s, kitOff) {
  const v = s.voice, st = $("dev-voice-state"), p = (v && v.parts) || {};
  const part = (k, word) => !p[k] ? "–" : p[k][0] ? word || p[k][1] : "Missing";
  st.className = "dev-state " + (!v || v.starting ? "" : !v.ready ? "bad" : v.on ? "ok" : "warn");
  st.textContent = kitOff ? "Not connected" : !v || v.starting ? "Starting…" : !v.ready ? "Not available" : v.on ? "Ready" : "Voice check-in is off";
  facts("dev-voice-facts", v && v.parts ? [["Speaker", esc(part("speaker"))], ["Microphone", esc(part("mic"))], ["Listening", esc(part("model", "Ready"))],
    ["Voice check-in", v.on ? "On" : "Off, in Settings"]] : []);
  hint("dev-voice-hint", kitOff || !v || v.starting ? ""
    : !v.ready ? `<b>${esc(v.why)}</b> Fall alerts work as normal without it.`
    : "During a possible fall it asks if they're okay and tells them help is coming. The microphone is only on while it asks, and no sound is kept.");
}
function kitAt() {
  return HUB_ADMIN ? ((HOMES.list || []).find((h) => h.sensors_here) || {}).kit_id || null : null;
}
function renderSensorsAt() {
  const field = $("sensors-at-field");
  if (!HUB_ADMIN) return;
  if (!HOMES.loaded) { HOMES.loaded = true; loadHomes().then(renderSensorsAt); return; }
  const homes = HOMES.list.filter((h) => h.claimed);
  field.hidden = !homes.length;
  const at = (homes.find((h) => h.sensors_here) || {}).id ?? "";
  const opts = [["", S.status.settings.room_name || "The care centre"], ...homes.map((h) => [h.id, `${h.person_name || "A home"}'s home, ${h.room_name} (${h.kit_id})`])];
  const html = opts.map(([v, t]) => `<option value="${v}"${String(v) === String(at) ? " selected" : ""}>${esc(t)}</option>`).join("");
  if ($("sensors-at").dataset.html !== html) { $("sensors-at").innerHTML = html; $("sensors-at").dataset.html = html; }
}
$("sensors-at").addEventListener("change", async (e) => {
  const v = e.target.value;
  try { await post("/api/sensors", { home: v === "" ? null : Number(v) }); toast("The sensors are watching there now"); HOMES.loaded = false; }
  catch (err) { toast(err.message, "err"); $("sensors-at").dataset.html = ""; renderSensorsAt(); }
});

const MAX_ZONES = 6, zoneForm = $("zone-new"), zoneCv = $("zone-canvas");
function cellAt(e) {
  const r = zoneCv.getBoundingClientRect(), [rows, cols] = thermal.last ? dims(thermal.last) : [ROWS, COLS], aspect = cols / rows;
  const fw = Math.min(r.width, r.height * aspect), fh = fw / aspect, left = r.left + (r.width - fw) / 2, top = r.top + (r.height - fh) / 2;
  return [Math.max(0, Math.min(ROWS - 1, Math.floor(((e.clientY - top) / fh) * ROWS))),
          Math.max(0, Math.min(COLS - 1, Math.floor(((e.clientX - left) / fw) * COLS)))];
}
const spanOf = (a, b) => ({ name: "", r0: Math.min(a[0], b[0]), c0: Math.min(a[1], b[1]), r1: Math.max(a[0], b[0]), c1: Math.max(a[1], b[1]) });
function renderZones() {
  const list = zonesNow(), key = JSON.stringify([list, !!Z.draft]);
  if (key === Z.key) return;
  Z.key = key;
  $("zones-state").className = "dev-state" + (list.length ? " ok" : "");
  $("zones-state").textContent = list.length ? `${list.length} marked` : "None marked";
  $("zone-tip").hidden = !!Z.draft || list.length >= MAX_ZONES;
  $("zone-list").innerHTML = list.map((z, i) => `<li><svg>${use("i-bed")}</svg><span><b>${esc(z.name)}</b><small>Lying here is resting</small></span>
    <button type="button" class="btn btn-quiet btn-sm" data-remove="${i}" aria-label="Remove ${esc(z.name)}">Remove</button></li>`).join("");
}
zoneCv.addEventListener("pointerdown", (e) => {
  if (zonesNow().length >= MAX_ZONES) { toast(`That's ${MAX_ZONES}, the most there can be. Remove one first.`, "info"); return; }
  Z.from = cellAt(e); Z.draft = spanOf(Z.from, Z.from);
  zoneCv.setPointerCapture(e.pointerId); zoneForm.hidden = true; renderZones(); redrawThermal();
});
zoneCv.addEventListener("pointermove", (e) => { if (Z.from) { Z.draft = spanOf(Z.from, cellAt(e)); redrawThermal(); } });
zoneCv.addEventListener("pointerup", (e) => {
  if (!Z.from) return;
  Z.draft = spanOf(Z.from, cellAt(e)); Z.from = null;
  if ((Z.draft.r1 - Z.draft.r0 + 1) * (Z.draft.c1 - Z.draft.c0 + 1) < 6) { Z.draft = null; toast("Drag across the whole bed or sofa", "info"); }
  else { zoneForm.hidden = false; zoneForm.name.value = ""; $("zone-err").textContent = ""; zoneForm.querySelector(".pill").focus(); }
  renderZones(); redrawThermal();
});
zoneCv.addEventListener("pointercancel", () => { Z.from = null; Z.draft = null; renderZones(); redrawThermal(); });
async function saveZones(list, msg) {
  try { S.settings = await post("/api/settings", { rest_zones: list }); Z.draft = null; zoneForm.hidden = true; renderZones(); redrawThermal(); toast(msg); }
  catch (err) { $("zone-err").textContent = err.message; toast(err.message, "err"); }
}
function saveDraft() {
  const name = zoneForm.name.value.trim();
  if (!name) { $("zone-err").textContent = "Choose one, or type a name."; zoneForm.name.focus(); return; }
  saveZones([...zonesNow(), { ...Z.draft, name }], `${name} marked. Lying there now counts as resting.`);
}
zoneForm.addEventListener("click", (e) => { const b = e.target.closest("[data-zone]"); if (b) { zoneForm.name.value = b.dataset.zone; saveDraft(); } });
zoneForm.addEventListener("submit", (e) => { e.preventDefault(); saveDraft(); });
$("zone-cancel").addEventListener("click", () => { Z.draft = null; zoneForm.hidden = true; renderZones(); redrawThermal(); });
$("zone-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-remove]"); if (!b) return;
  const gone = zonesNow()[Number(b.dataset.remove)];
  saveZones(zonesNow().filter((_, i) => i !== Number(b.dataset.remove)), `${gone ? gone.name : "It"} removed`);
});
const SRC_NAME = { webcam: "the 32×24 thermal sensor", webcam80: "the 80×62 thermal sensor" };
async function switchSource(src) {
  try {
    await post("/api/thermal-source", { source: src });
    toast(`Switching to ${SRC_NAME[src]}`);
    document.querySelectorAll("#thermal-switch [data-src], #src-menu [data-src]").forEach((x) =>
      x.setAttribute(x.getAttribute("role") === "radio" ? "aria-checked" : "aria-checked", x.dataset.src === src));
    if (S.status) S.status.sensors.thermal.source = src;
  } catch (err) { toast(err.message, "err"); }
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
if (CAN_PICK_HEAT) {
  $("src-pick").classList.add("can-switch");
  $("thermal-badge").title = "Change the thermal sensor";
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

const form = $("settings-form");
const COUNTDOWN_LOOK = { 3: ["3 seconds", "Fastest. Recommended"], 10: ["10 seconds", "Time to get up after a stumble"],
  30: ["30 seconds", "For someone who often gets up by themselves"], 60: ["1 minute", "Fewest false alarms, slowest help"] };
function renderCountdown(v) {
  const opts = [...new Set([...(window.COUNTDOWNS || [3, 10, 30, 60]), v])].sort((a, b) => a - b);
  $("verify-choice").innerHTML = opts.map((s) => {
    const [b, t] = COUNTDOWN_LOOK[s] || [`${s} seconds`, "Your current choice"];
    return `<label><input type="radio" name="verification_sec" value="${s}"${s === v ? " checked" : ""}><span><b>${b}</b>${t}</span></label>`;
  }).join("");
}
const SOS_FIELDS = ["emergency_number", "address", "medical_info", "doctor"];
if (HOME) Picks.set(form.room_name, ["Living room", "Bedroom", "Bathroom", "Kitchen"]);
form.address.placeholder = HOME ? "e.g. 12 Jalan Mawar, Taman Melati. Gate code 4471" : "e.g. Sunrise Care Home, Jalan 5. Room 12, first floor";
function loadSettings() {
  fetch("/api/settings").then((r) => r.json()).then((st) => {
    form.room_name.value = st.room_name; form.person_name.value = st.person_name;
    form.place_name.value = st.place_name || "";
    renderCountdown(st.verification_sec);
    SOS_FIELDS.forEach((k) => (form[k].value = st[k] || ""));
    dobSet($("sos-dob"), st.person_birth);
    Picks.sync(form.room_name); Picks.sync(form.emergency_number);
    form.querySelector(`[name=sensitivity][value=${st.sensitivity}]`).checked = true;
    for (const k of ["still_alert_hours", "bed_alert_min"]) { const el = form.querySelector(`[name=${k}][value="${st[k] ?? 0}"]`); if (el) el.checked = true; }
    renderBedHelp(st.rest_zones);
    form.voice_checkin.checked = st.voice_checkin !== false;
    renderVoiceSetting();
    const vk = form.querySelector(`[name=voice][value="${st.voice}"]`); if (vk) vk.checked = true;
    form.escalate_after_sec.value = st.escalate_after_sec;
    form.querySelectorAll('input[type="range"]').forEach(fillRange);
    renderEscalation();
    if (!EDIT_ROOM) document.querySelector("#view-settings .view-head p").textContent = "Your details, password, and how this device alerts you.";
    $("save-state").textContent = ""; delete $("save-state").dataset.s;
    $("save-state").hidden = !EDIT_ROOM;
    buildSettingsIndex();
    form.querySelectorAll("[data-err]").forEach((e) => (e.textContent = ""));
    renderNotifyState();
  });
  loadPhoneAlerts();
}
function renderVoiceSetting() {
  const v = S.status && S.status.voice, off = !!(v && !v.ready && !v.starting);
  form.voice_checkin.disabled = off;
  $("voice-why").hidden = !off;
  if (off) $("voice-why").textContent = `Not available on this hub. ${v.why}`;
  const list = Object.entries((v && v.voices) || {}), box = $("voice-choice");
  $("voice-pick").hidden = !list.length || off || !SETTABLE.has("voice");
  const key = list.map(([k]) => k).join();
  if (list.length && box.dataset.keys !== key) {
    box.dataset.keys = key;
    box.innerHTML = list.map(([k, x]) => `<label><input type="radio" name="voice" value="${esc(k)}"><span><b>${esc(x.name)}</b>${esc(x.sound)}</span></label>`).join("");
  }
  const want = (S.settings && S.settings.voice) || (v && v.voice);
  if (!box.querySelector("[name=voice]:checked") && want) { const el = box.querySelector(`[name=voice][value="${want}"]`); if (el) el.checked = true; }
}
const sampleAudio = new Audio();
$("voice-play").addEventListener("click", async () => {
  const k = (form.querySelector("[name=voice]:checked") || {}).value; if (!k) return;
  const b = $("voice-play"); b.disabled = true; b.setAttribute("aria-busy", "true");
  sampleAudio.pause(); sampleAudio.src = `/api/voice/sample/${encodeURIComponent(k)}`;
  try { await sampleAudio.play(); } catch (e) { toast("The sample couldn't play. Try again.", "err"); }
  finally { b.disabled = false; b.removeAttribute("aria-busy"); }
});
function renderBedHelp(zones) {
  const bed = (zones || []).some((z) => /bed/i.test(z.name));
  $("bed-help").innerHTML = "Between 10 pm and 7 am, when they get up and haven't gone back to bed after this long."
    + (bed ? "" : ` <a class="link" href="#/devices">Mark the bed on the Devices page</a> first.`);
}
const minSec =(sec) => sec < 60 ? `${sec} s` : sec % 60 ? `${Math.floor(sec / 60)} min ${sec % 60} s` : `${sec / 60} min`;
function renderEscalation() {
  const sec = Number(form.escalate_after_sec.value);
  $("esc-out").textContent = minSec(sec);
  $("chain-all").textContent = `If no one responds in ${minSec(sec)}`;
}
form.escalate_after_sec.addEventListener("input", renderEscalation);
async function saveSettings() {
  if (!EDIT_ROOM) return;
  const all = {
    room_name: form.room_name.value, person_name: form.person_name.value, place_name: form.place_name.value,
    verification_sec: Number((form.querySelector("[name=verification_sec]:checked") || {}).value || S.settings.verification_sec),
    sensitivity: form.querySelector("[name=sensitivity]:checked").value,
    still_alert_hours: Number((form.querySelector("[name=still_alert_hours]:checked") || {}).value ?? 3),
    bed_alert_min: Number((form.querySelector("[name=bed_alert_min]:checked") || {}).value ?? 0),
    voice_checkin: form.voice_checkin.checked,
    voice: $("voice-pick").hidden ? undefined : (form.querySelector("[name=voice]:checked") || {}).value,
    escalate_after_sec: Number(form.escalate_after_sec.value),
    ...Object.fromEntries(SOS_FIELDS.map((k) => [k, form[k].value])),
    person_birth: dobGet($("sos-dob")) || undefined,
  };
  const body = Object.fromEntries(Object.entries(all).filter(([k]) => editable(k) || (k === "voice" && SETTABLE.has(k))));
  form.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  const st = $("save-state");
  st.textContent = "Saving…"; st.dataset.s = "busy";
  let r, data;
  try { r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); data = await r.json(); }
  catch (err) {
    st.dataset.s = "bad"; st.innerHTML = `Couldn't save. Check the connection. <button type="button" class="link" id="save-retry">Try again</button>`;
    $("save-retry").addEventListener("click", saveSettings);
    return;
  }
  if (!r.ok) {
    for (const [k, msg] of Object.entries(data.errors || {})) { const el = form.querySelector(`[data-err=${k}]`); if (el) el.textContent = msg; }
    st.dataset.s = "bad"; st.textContent = "Not saved. Fix the field marked in red.";
    form.querySelector("[data-err]:not(:empty)")?.closest(".field")?.querySelector("input, textarea")?.focus();
    return;
  }
  S.settings = data;
  st.textContent = "All changes saved";
  st.dataset.s = "ok";
  clearTimeout(S.savedFade); S.savedFade = setTimeout(() => { if (st.dataset.s === "ok") st.dataset.s = "idle"; }, 2500);
  loadEmergency();
  loadGuide();
}
let saveTimer = null;
form.addEventListener("input", (e) => {
  clearTimeout(saveTimer);
  const typing = ["room_name", "person_name", "place_name", ...SOS_FIELDS].includes(e.target.name) || !!e.target.closest(".dob-row");
  $("save-state").textContent = "Saving…"; $("save-state").dataset.s = "busy";
  saveTimer = setTimeout(saveSettings, typing ? 700 : 150);
});
function buildSettingsIndex() {
  const secs = [...document.querySelectorAll("#view-settings fieldset[id]")].filter((f) => !f.hidden && !f.closest("[hidden]"));
  const groups = [["This room", secs.filter((f) => f.closest("#settings-form"))], ["Your account", secs.filter((f) => f.closest("#account-form"))]];
  $("settings-index").innerHTML = groups.filter(([, l]) => l.length).map(([g, l]) => `<p>${g}</p>`
    + l.map((f) => `<a href="#${f.id}" data-sec="${f.id}">${esc(f.querySelector("legend").textContent)}</a>`).join("")).join("");
  S.secSpy?.disconnect();
  S.secSpy = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return;
    $("settings-index").querySelectorAll("a").forEach((a) => a.toggleAttribute("aria-current", a.dataset.sec === e.target.id));
    $("settings-index").querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }), { rootMargin: "-30% 0px -60% 0px" });
  secs.forEach((f) => S.secSpy.observe(f));
}
$("settings-index").addEventListener("click", (e) => {
  const a = e.target.closest("a[data-sec]"); if (!a) return;
  e.preventDefault();
  const f = $(a.dataset.sec);
  f.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  f.querySelector("input, button, textarea")?.focus({ preventScroll: true });
});
form.addEventListener("submit", (e) => { e.preventDefault(); saveSettings(); });
$("test-sound").addEventListener("click", () => { unlockAudio(); chime(); });
function testAlert() { socket.emit("simulate_fall"); location.hash = "#/monitor"; $("content").scrollTop = 0; scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" }); toast("Test alert started"); }
$("test-alert").addEventListener("click", testAlert);
$("qa-test").addEventListener("click", testAlert);

let audio = null, alarmTimer = null, buzzTimer = null;
function unlockAudio() {
  if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state === "suspended") audio.resume();
  S.soundUnlocked = true; syncSound();
}
function tone(f, start, len, vol = 0.35, type = "triangle") {
  const o = audio.createOscillator(), g = audio.createGain();
  o.type = type; o.frequency.value = f;
  g.gain.setValueAtTime(0.0001, start); g.gain.exponentialRampToValueAtTime(vol, start + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, start + len);
  o.connect(g).connect(audio.destination); o.start(start); o.stop(start + len + 0.02);
}
function bell(f, start, len) {
  [[1, .22], [2.76, .06], [5.4, .025]].forEach(([k, vol]) => tone(f * k, start, len / k ** .5, vol, "sine"));
}
function sweep(start, from, to, len, vol = 0.22) {
  const o = audio.createOscillator(), g = audio.createGain();
  o.type = "sawtooth"; o.frequency.setValueAtTime(from, start); o.frequency.exponentialRampToValueAtTime(to, start + len);
  const lp = audio.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2200;
  g.gain.setValueAtTime(0.0001, start); g.gain.exponentialRampToValueAtTime(vol, start + 0.05); g.gain.setValueAtTime(vol, start + len - 0.08); g.gain.exponentialRampToValueAtTime(0.0001, start + len);
  o.connect(lp).connect(g).connect(audio.destination); o.start(start); o.stop(start + len + 0.02);
}
const ALARMS = {
  chime: { name: "Chime", sound: "Two notes, the usual", every: 3500, play: (t) => [[880, 0], [660, .28], [880, .56], [660, .84]].forEach(([f, dt]) => tone(f, t + dt, .25)) },
  bells: { name: "Bells", sound: "Soft and bright", every: 4000, play: (t) => [[1047, 0], [1319, .24], [1568, .48]].forEach(([f, dt]) => bell(f, t + dt, 1.6)) },
  marimba: { name: "Marimba", sound: "Warm and wooden", every: 3500, play: (t) => [[523, 0], [659, .15], [784, .3], [1047, .45], [784, .75], [1047, .9]].forEach(([f, dt]) => tone(f, t + dt, .32, .4, "sine")) },
  pulse: { name: "Pulse", sound: "Quick beeps, like a monitor", every: 2500, play: (t) => [0, .2, .4].forEach((dt) => tone(988, t + dt, .13, .3, "sine")) },
  rising: { name: "Rising", sound: "Climbs, hard to miss", every: 3000, play: (t) => { sweep(t, 520, 1100, .9); sweep(t + 1.05, 520, 1100, .9); } },
  urgent: { name: "Urgent", sound: "Two tones, the loudest", every: 2600, play: (t) => [0, .42, .84, 1.26].forEach((dt, i) => tone(i % 2 ? 740 : 988, t + dt, .38, .16, "square")) },
};
function alarmKind() { try { const k = localStorage.getItem("fg-alarm"); return ALARMS[k] ? k : "chime"; } catch (e) { return "chime"; } }
function chime(kind = alarmKind()) { if (!audio) return; ALARMS[kind].play(audio.currentTime + 0.02); }
function beep(f, len) { if (audio && S.soundUnlocked) tone(f, audio.currentTime, len, 0.2); }
function soundOn() { try { return localStorage.getItem("fg-sound") !== "off"; } catch (e) { return true; } }
function startAlarm() {
  stopAlarm();
  buzz(); buzzTimer = setInterval(buzz, 4000);
  if (!soundOn() || !S.soundUnlocked) return;
  chime(); alarmTimer = setInterval(chime, ALARMS[alarmKind()].every);
}
$("alarm-choice").innerHTML = Object.entries(ALARMS).map(([k, a]) => `<label><input type="radio" name="alarm_sound" value="${k}"${k === alarmKind() ? " checked" : ""}><span><b>${a.name}</b>${a.sound}</span></label>`).join("");
$("alarm-choice").addEventListener("change", (e) => {
  const k = e.target.value; if (!ALARMS[k]) return;
  try { localStorage.setItem("fg-alarm", k); } catch (err) { }
  unlockAudio(); chime(k);
  if (S.alarm && alarmTimer) startAlarm();
  toast(`Alarm sound: ${ALARMS[k].name}`);
});
function stopAlarm() {
  clearInterval(alarmTimer); alarmTimer = null;
  if (buzzTimer) { clearInterval(buzzTimer); buzzTimer = null; try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) { } }
}
function syncSound() {
  const btn = $("sound-btn"), on = soundOn(), live = on && S.soundUnlocked;
  btn.setAttribute("aria-pressed", live);
  btn.innerHTML = `<svg>${use(live ? "i-bell" : "i-bell-off")}</svg><span class="sr">Alert sound</span>`;
  btn.title = live ? "Alert sound is on for this device" : on ? "Click once to allow the alert sound in this browser" : "Alert sound is off for this device";
  btn.classList.toggle("attention", on && !S.soundUnlocked);
  $("sound-local").checked = on;
}
function setSound(on) {
  try { localStorage.setItem("fg-sound", on ? "on" : "off"); } catch (e) { }
  if (on) { unlockAudio(); chime(); if (S.alarm) startAlarm(); } else stopAlarm();
  syncSound(); toast(on ? "Alert sound is on for this device" : "Alert sound is off for this device");
}
$("sound-btn").addEventListener("click", () => {
  if (soundOn() && !S.soundUnlocked) { unlockAudio(); chime(); toast("Alert sound is on"); if (S.alarm) startAlarm(); return; }
  setSound(!soundOn());
});
$("sound-local").addEventListener("change", (e) => setSound(e.target.checked));
document.addEventListener("pointerdown", () => { if (soundOn() && !S.soundUnlocked) { unlockAudio(); if (S.alarm) startAlarm(); } }, { once: true });
function notify(title, body) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try { new Notification(title, { body, requireInteraction: true, tag: "kinemera" }); } catch (e) { }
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

const PA = { v: null };
async function loadPhoneAlerts() {
  try { const r = await fetch("/api/phone-alerts"); if (r.ok) { PA.v = await r.json(); renderPhoneAlerts(); } } catch (e) { }
}
function phoneAlertKinds() {
  const w = [];
  if (can("respond")) w.push("fall alarms", "who is responding");
  if (can("family_alerts")) w.push("a confirmed fall");
  if (can("care_write")) w.push("check-in requests");
  if (can("request_checkin")) w.push("replies to your check-in requests");
  if (can("manage_users") || (HOME && ME.is_primary)) w.push("a sensor going offline");
  return w;
}
function renderPhoneAlerts() {
  const v = PA.v, box = $("phone-alerts");
  if (!v) return;
  const kinds = phoneAlertKinds();
  $("pa-what").textContent = kinds.length ? `You'll get ${listNames(kinds)}.` : "";
  if (!v.on) { box.innerHTML = `<div class="btn-row"><button class="btn btn-primary" type="button" data-pa="on">Turn on phone alerts</button></div>`; return; }
  const other = v.server.replace(/\/$/, "") !== "https://ntfy.sh";
  const state = v.error ? `<p class="pa-state bad">The last alert didn't go out. Check the Kinemera hub is connected to the internet, then send a test.</p>`
    : v.ok_ts ? `<p class="pa-state ok">Last alert sent ${ago(v.ok_ts)}. If it didn't arrive, check the code in ntfy and that ntfy may show notifications.</p>`
    : `<p class="pa-state">Not tested yet.</p>`;
  box.innerHTML = `<ol class="pa-steps">
      <li><b>Install the free ntfy app</b> on your phone: <a class="link" href="https://play.google.com/store/apps/details?id=io.heckel.ntfy" target="_blank" rel="noopener">Android</a> or <a class="link" href="https://apps.apple.com/app/ntfy/id1625396347" target="_blank" rel="noopener">iPhone</a>.</li>
      <li><b>Subscribe to your code.</b> In ntfy, tap +, then type this code${other ? `, and turn on “Use another server” with ${esc(v.server)}` : ""}.
        <span class="pa-code"><code>${esc(v.topic)}</code><button type="button" class="btn btn-quiet btn-sm" data-pa="copy">Copy</button></span></li>
      <li><b>Send a test</b>, and check it arrives with the phone locked.</li>
    </ol>${state}
    <div class="btn-row"><button class="btn btn-primary" type="button" data-pa="test">Send a test</button><button class="btn btn-quiet" type="button" data-pa="off">Turn off</button></div>
    <small class="note">Keep this code to yourself: anyone with it gets your alerts. Alerts say who and where, never health details.</small>`;
}
function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const t = document.createElement("textarea");
  t.value = text; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
  document.body.append(t); t.select();
  try { document.execCommand("copy"); } finally { t.remove(); }
  return Promise.resolve();
}
$("phone-alerts").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-pa]");
  if (!b) return;
  const act = b.dataset.pa;
  if (act === "copy") { copyText(PA.v.topic).then(() => toast("Code copied")).catch(() => toast("Couldn't copy. Select the code and copy it.", "err")); return; }
  b.disabled = true;
  try {
    if (act === "test") {
      PA.v = await post("/api/phone-alerts/test");
      toast(PA.v.sent ? "Test sent. Check your phone." : "The test didn't go out. Check the hub is connected to the internet.", PA.v.sent ? "ok" : "err");
    } else {
      PA.v = await post("/api/phone-alerts", { on: act === "on" });
      toast(act === "on" ? "Phone alerts are on. Now subscribe to your code in ntfy." : "Phone alerts are off");
    }
    renderPhoneAlerts();
  } catch (err) { toast(err.message, "err"); b.disabled = false; }
});

function buzz() { try { if (navigator.vibrate) navigator.vibrate([600, 200, 600, 200, 1200]); } catch (e) { } }
const Wake = { lock: null };
async function syncWake() {
  const want = can("duty") && onDutyNow() && document.visibilityState === "visible" && "wakeLock" in navigator;
  if (want && !Wake.lock) {
    try { Wake.lock = await navigator.wakeLock.request("screen"); Wake.lock.addEventListener("release", () => { Wake.lock = null; }); } catch (e) { Wake.lock = null; }
  } else if (!want && Wake.lock) {
    try { await Wake.lock.release(); } catch (e) { }
    Wake.lock = null;
  }
}
const Away = { at: null };
document.addEventListener("visibilitychange", () => {
  syncWake();
  if (document.hidden) { Away.at = Date.now() / 1000; return; }
  const since = Away.at;
  Away.at = null;
  if (since && Date.now() / 1000 - since > 5) setTimeout(() => missedWhileAway(since), 1500);
});
function missedWhileAway(since) {
  const s = S.status;
  if (!s || !(can("respond") || can("family_alerts")) || ["verifying", "confirmed", "responding"].includes(s.alert.state)) return;
  const missed = (s.recent || []).filter((e) => e.ts > since && !["recovered", "verifying"].includes(e.status));
  if (!missed.length) return;
  const e = missed[0], test = e.detector === "test" ? " (test)" : "";
  const what = missed.length > 1 ? `${missed.length} fall alerts` : `a fall alert at ${hm(e.ts)}${test}`;
  const after = e.outcome === "fall" ? `${firstName(e.outcome_by || e.responder || "Someone")} recorded a real fall.`
    : e.outcome === "false_alarm" || e.status === "cancelled" ? "It was a false alarm."
    : e.responder ? `${firstName(e.responder)} responded.` : "Open Events to see what happened.";
  toast(`While you were away: ${what}. ${after}`, "info");
}



function renderMe() {
  $("me-avatar").textContent = $("me-avatar-lg").textContent = initials(ME.name);
  $("me-name").textContent = ME.name;
  $("me-role").textContent = [roleWord(ME), ME.relationship].filter(Boolean).join(", ");
}
renderMe();
async function signOut() { await post("/api/logout").catch(() => {}); location.href = "/"; }
$("me-signout").addEventListener("click", signOut);
$("signout-2").addEventListener("click", signOut);
$("me-account").addEventListener("click", () => ($("me-menu").open = false));
document.addEventListener("click", (e) => { if (!e.target.closest("#me-menu")) $("me-menu").open = false; });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("me-menu").open) { $("me-menu").open = false; $("me-menu").querySelector("summary").focus(); } });

function onDutyNow() {
  const c = S.status && S.status.care;
  return c ? c.on_duty.some((x) => x.id === ME.id) : !!ME.on_duty;
}
function renderDuty() {
  if (!can("duty")) return;
  syncWake();
  const on = onDutyNow(), b = $("me-btn");
  b.dataset.duty = on ? "on" : "off";
  b.setAttribute("aria-label", on ? "Your account. You're on duty." : "Your account. You're off duty.");
  b.title = on ? "On duty: fall alerts come to you" : "Off duty";
  $("me-duty").checked = on;
  $("me-duty-help").textContent = on ? "Fall alerts come to you" : "Turn on when you're at the centre";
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
    toast(on ? "You're on duty. Fall alerts come to you." : "You're off duty. You're only alerted if no one on duty responds.");
    if (on) showShift(); else try { localStorage.setItem(`kinemera.offDuty.${ME.id}`, Date.now() / 1000); } catch (e) { }
  } catch (err) { toast(err.message, "err"); renderDuty(); }
}
$("me-duty").addEventListener("change", (e) => setDuty(e.target.checked));

const canCheck = () => can("respond") || can("family_alerts") || can("care_write") || can("configure");
function span(sec) { const m = Math.max(1, Math.round(sec / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; }
function noticeTitle(n) { return n.kind === "bed" ? `Out of bed for ${span(Date.now() / 1000 - n.since)}` : `No movement for ${span(Date.now() / 1000 - n.since)}`; }
function noticeText(n) {
  const name = who() || "They";
  return n.kind === "bed" ? `${name} got up at ${hm(n.since)} and hasn't gone back to bed.` : `${name} has been still since ${hm(n.since)}. It may be worth checking on them.`;
}
function renderNotices() {
  const list = (S.status && S.status.notices) || [];
  const html = list.map((n) => `<div class="notice" data-kind="${n.kind}"><span class="notice-icon"><svg>${use(n.kind === "bed" ? "i-bed" : "i-clock")}</svg></span>
    <span class="notice-text"><b>${noticeTitle(n)}</b><small>${esc(noticeText(n))}</small></span>
    ${canCheck() ? `<button class="btn btn-quiet btn-sm" type="button" data-notice="${n.id}">Mark as checked</button>` : ""}</div>`).join("");
  if ($("care-notices").innerHTML !== html) $("care-notices").innerHTML = html;
}
$("care-notices").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-notice]"); if (!b) return;
  b.disabled = true;
  try { await post(`/api/notices/${b.dataset.notice}/done`); toast("Marked as checked"); S.status.notices = S.status.notices.filter((n) => n.id !== Number(b.dataset.notice)); renderNotices(); }
  catch (err) { toast(err.message, "err"); b.disabled = false; }
});
socket.on("notice", (m) => {
  if (!m.ended && canCheck()) { notify(m.title, m.text); toast(m.title, "info"); if (soundOn()) beep(660, .35); }
  fetch("/api/status").then((r) => r.json()).then((st) => { if (st && S.status) { S.status.notices = st.notices || []; renderNotices(); } }).catch(() => {});
  if (S.view === "care") loadCare();
});

function renderCare(force) {
  const s = S.status; if (!s || !s.care) return;
  renderNotices();
  const c = s.care, key = JSON.stringify([c, Math.floor(Date.now() / 30000)]);
  renderDuty();
  const open = c.open_requests || [];
  renderInbox();
  if (!force && key === S.careKey) return;
  S.careKey = key;
  const name = who() || "them";
  if (HOME) {
    $("h-care").textContent = "Who gets alerted";
    const all = [...(c.admins || []), ...(c.family || []), ...(c.caregivers || [])];
    $("duty-list").innerHTML = all.some((p) => p.id !== ME.id) ? all.slice(0, 5).map((p) => `<li><span class="avatar">${esc(initials(p.name))}</span>
      <span class="who"><b>${esc(p.name)}${p.id === ME.id ? " (you)" : ""}</b><small>${esc(p.relationship || ROLE_WORD.family)}</small></span>
      ${p.phone && p.id !== ME.id ? `<a class="icon-btn call" href="tel:${esc(p.phone.replace(/[^+\d]/g, ""))}" title="Call ${esc(p.phone)}" aria-label="Call ${esc(p.name)}"><svg>${use("i-call")}</svg></a>` : ""}</li>`).join("")
      + (all.length > 5 ? `<li class="nobody"><span class="who"><small>and ${all.length - 5} more</small></span></li>` : "")
      : `<li class="nobody"><span class="avatar off">–</span><span class="who"><b>Only you so far</b><small>${can("invite") ? `<a href="#/users" class="link" data-invite-link>Invite the family</a> so they're alerted too.` : "Ask whoever set Kinemera up to invite more of the family."}</small></span></li>`;
  } else
  $("duty-list").innerHTML = c.on_duty.length ? c.on_duty.map((p) => `<li><span class="avatar">${esc(initials(p.name))}</span>
      <span class="who"><b>${esc(p.name)}${p.id === ME.id ? " (you)" : ""}</b><small>${esc(p.relationship || "Caregiver")}, on duty</small></span>
      ${p.phone && p.id !== ME.id ? `<a class="icon-btn call" href="tel:${esc(p.phone.replace(/[^+\d]/g, ""))}" title="Call ${esc(p.phone)}" aria-label="Call ${esc(p.name)}"><svg>${use("i-call")}</svg></a>` : ""}</li>`).join("")
    : `<li class="nobody"><span class="avatar off">–</span><span class="who"><b>No caregiver on duty</b><small>${!LIVE ? "If a fall happens, every caregiver is alerted." : can("duty") ? "Until someone goes on duty, a fall alerts every caregiver." : "A fall alerts every caregiver until someone goes on duty."}</small></span></li>`;
  const lc = c.last_checkin;
  $("last-check").innerHTML = lc ? `<p class="lc-when"><svg>${use("i-heart")}</svg>Last check-in ${ago(lc.ts)} by ${esc(firstName(lc.author))}</p><blockquote>${esc(lc.text)}</blockquote>`
    : `<p class="lc-when muted">No check-ins yet today.</p>`;
  const mine = open.filter((r) => r.author === ME.name);
  $("care-requests").innerHTML = "";
  if (can("request_checkin")) {
    $("care-actions").innerHTML = mine.length ? "" : `<button class="btn btn-quiet btn-block" type="button" id="ask-quick"><svg>${use("i-hand")}</svg>Ask for a check-in on ${esc(name)}</button>`;
    $("ask-quick")?.addEventListener("click", () => askCheckin(""));
  } else {
    $("care-actions").innerHTML = "";
  }
  $("care").dataset.attention = open.length && can("care_write") ? "1" : "0";
}
async function askCheckin(text) {
  try { await post("/api/care", { kind: "request", text }); toast("Asked for a check-in. You'll be told when someone replies."); renderCareSoon(); }
  catch (err) { toast(err.message, "err"); }
}
function renderCareSoon() {
  fetch("/api/status").then((r) => r.json()).then((st) => { if (st && st.care) { S.status.care = st.care; renderCare(true); } }).catch(() => {});
  loadInbox();
  if (S.view === "care") loadCare();
}

const INBOX = { v: null, key: "" };
async function loadInbox() {
  if (!can("care_read")) return;
  try { const r = await fetch("/api/care/inbox"); if (r.ok) { INBOX.v = await r.json(); renderInbox(); } } catch (e) { }
}
async function careSeen() {
  if (!can("care_read")) return;
  try { INBOX.v = await post("/api/care/seen"); renderInbox(); } catch (e) { }
}
function renderInbox() {
  if (!can("care_read")) return;
  const s = S.status, v = INBOX.v, open = (s && s.care && s.care.open_requests) || [];
  const n = can("care_write") ? open.length : v ? v.unread : 0;
  for (const id of ["nav-req", "tab-care-badge"]) { $(id).hidden = !n; $(id).textContent = n > 9 ? "9+" : n; }
  const key = JSON.stringify([open.map((r) => r.id), v && v.reply && v.reply.id, v && v.waiting && v.waiting.id, Math.floor(Date.now() / 30000)]);
  const box = $("inbox"), typing = box.contains(document.activeElement);
  if (key === INBOX.key || (typing && key.slice(0, key.lastIndexOf(",")) === INBOX.key.slice(0, INBOX.key.lastIndexOf(",")))) return;
  INBOX.key = key;
  const typed = Object.fromEntries([...box.querySelectorAll("[data-req]")].map((f) => [f.dataset.req, f.text.value]));
  let html = "";
  if (can("care_write")) {
    html = open.slice(0, 3).map((r) => `<form class="inbox-card" data-req="${r.id}" novalidate>
        <p class="inbox-head"><svg>${use("i-hand")}</svg><span><b>${esc(firstName(r.author))} asked for a check-in</b><small>${ago(r.ts)}${r.text ? `: “${esc(r.text)}”` : ""}</small></span></p>
        <div class="inbox-reply"><input name="text" maxlength="600" autocomplete="off" placeholder="Reply to ${esc(firstName(r.author))}" aria-label="Your reply to ${esc(firstName(r.author))}"><button class="btn btn-primary btn-sm" type="submit" disabled>Send reply</button></div>
      </form>`).join("") + (open.length > 3 ? `<a class="link" href="#/care">${open.length - 3} more in the care log</a>` : "");
  } else if (v && v.reply) {
    html = `<div class="inbox-card" data-tone="ok">
        <p class="inbox-head"><svg>${use("i-heart")}</svg><span><b>${esc(firstName(v.reply.done_by || "The care team"))} replied</b><small>To your check-in request, ${ago(v.reply.done_ts)}</small></span></p>
        <blockquote>${esc(v.reply.done_text || "Checked in. All good.")}</blockquote>
        <div class="btn-row"><button class="btn btn-quiet btn-sm" type="button" data-inbox="seen">Got it</button><a class="link" href="#/care">Open the care log</a></div>
      </div>`;
  } else if (v && v.waiting) {
    html = `<div class="inbox-card"><p class="inbox-head"><svg>${use("i-clock")}</svg><span><b>Waiting for the care team</b><small>You asked for a check-in ${ago(v.waiting.ts)}. You'll be told when someone replies.</small></span></p></div>`;
  }
  box.innerHTML = html;
  box.hidden = !html;
  for (const f of box.querySelectorAll("[data-req]")) {
    if (typed[f.dataset.req]) { f.text.value = typed[f.dataset.req]; f.querySelector("button").disabled = false; }
  }
}
$("inbox").addEventListener("input", (e) => {
  const f = e.target.closest("[data-req]");
  if (f) f.querySelector("button").disabled = !f.text.value.trim();
});
$("inbox").addEventListener("submit", async (e) => {
  const f = e.target.closest("[data-req]");
  if (!f) return;
  e.preventDefault();
  const text = f.text.value.trim(), b = f.querySelector("button");
  if (!text) return;
  b.disabled = true;
  try { await post(`/api/care/${f.dataset.req}/done`, { text }); toast("Reply sent"); f.text.value = ""; INBOX.key = ""; renderCareSoon(); }
  catch (err) { toast(err.message, "err"); b.disabled = false; }
});
$("inbox").addEventListener("click", (e) => { if (e.target.closest('[data-inbox="seen"]')) careSeen(); });
if (can("care_read")) { loadInbox(); setInterval(loadInbox, 60000); }

socket.on("care", (m) => {
  if (can("care_write") && m.kind === "request") { notify("Check-in requested", `${m.author} asked for a check-in.`); beep(740, .18); toast(`${m.author} asked for a check-in`); }
  if (m.kind === "request_done" && m.for === ME.id) { notify("Check-in done", `${m.author}: ${m.text}`); toast(`${firstName(m.author)} replied: ${m.text}`); }
  if (can("request_checkin") && m.kind === "checkin") toast(`${firstName(m.author)} checked in`);
  renderCareSoon();
});

const CL = { notes: [], events: [], filter: "all", kind: "checkin" };
async function loadCare() {
  const [care, events] = await Promise.all([
    fetch("/api/care").then((r) => r.json()).catch(() => null),
    fetch("/api/events").then((r) => r.json()).catch(() => []),
  ]);
  if (!care) return;
  Object.assign(CL, { notes: care.notes, events, contacts: care.contacts, summary: care.summary, notices: care.notices || [] });
  const name = who();
  $("care-intro").textContent = !can("care_write") ? `How ${name ? name + " is" : "things are"} doing: check-ins from the care team, and any alerts.`
    : "Check-ins, notes and alerts in one place. Family members can read check-ins and notes.";
  $("composer-text").placeholder = composerHint();
  renderRequests(); renderTeam(); renderFeed();
}
function renderRequests() {
  const open = CL.notes.filter((n) => n.kind === "request" && !n.done_ts).reverse();
  const list = can("care_write") ? open : open.filter((n) => n.author === ME.name);
  $("requests").hidden = !list.length;
  $("requests-title").textContent = can("care_write") ? `Waiting for a reply (${list.length})` : "Your request";
  $("request-list").innerHTML = list.map((r) => `<li data-id="${r.id}">
      <p><b>${can("care_write") ? esc(r.author) : "You"}</b> asked ${ago(r.ts)}${r.text ? `: “${esc(r.text)}”` : ""}</p>
      ${can("care_write") ? `<form class="reply" data-id="${r.id}"><input maxlength="600" placeholder="Your reply, e.g. Checked, ${who() ? esc(who()) + " is" : "they're"} resting" aria-label="Reply to ${esc(r.author)}"><button class="btn btn-primary btn-sm" type="submit" disabled>Reply</button></form>` : `<p class="muted">The caregiver on duty will reply here.</p>`}</li>`).join("");
}
$("request-list").addEventListener("input", (e) => {
  const f = e.target.closest(".reply"); if (f) f.querySelector("button").disabled = !e.target.value.trim();
});
$("request-list").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.closest(".reply"), text = f.querySelector("input").value.trim();
  if (!text) return f.querySelector("input").focus();
  try { await post(`/api/care/${f.dataset.id}/done`, { text }); toast("Reply sent"); renderCareSoon(); } catch (err) { toast(err.message, "err"); }
});
function renderTeam() {
  const cg = CL.contacts.caregiver, fam = CL.contacts.family;
  const row = (p, role) => `<li><span class="avatar${role === "caregiver" && !p.on_duty ? " off" : ""}">${esc(initials(p.name))}</span>
    <span class="who"><b>${esc(p.name)}${p.id === ME.id ? " (you)" : ""}</b><small>${esc(p.relationship || ROLE_WORD[role])}${role === "caregiver" ? (p.on_duty ? ", on duty" : ", off duty") : ""}</small></span>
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
  if (CL.filter !== "care") for (const w of CL.notices || []) items.push({ ts: w.ts, w });
  items.sort((a, b) => b.ts - a.ts);
  let day = "", html = "";
  for (const it of items.slice(0, 200)) {
    const d = dayLabel(it.ts);
    if (d !== day) { html += `<li class="feed-day">${d}</li>`; day = d; }
    if (it.w) {
      const w = it.w, end = w.ended_ts ? (/^(they moved|back in bed)$/.test(w.ended_by || "") ? `Ended at ${hm(w.ended_ts)}: ${esc(w.ended_by)}.` : `Checked by ${esc(w.ended_by)} at ${hm(w.ended_ts)}.`) : "Still open.";
      html += `<li class="feed-item alert" data-tone="warn"><span class="fi-icon"><svg>${use(w.kind === "bed" ? "i-bed" : "i-clock")}</svg></span>
        <div class="fi-body"><p class="fi-head"><b>${w.kind === "bed" ? "Out of bed at night" : "No movement"}</b><time>${hm(w.ts)}</time></p>
        <p class="fi-text">${w.kind === "bed" ? `Got up at ${hm(w.since)}.` : `Still since ${hm(w.since)}.`} ${end}</p></div></li>`;
    } else if (it.n) {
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
  $("feed").innerHTML = html || (CL.filter === "alerts" ? `<li class="list-empty">${heatScene(false)}No alerts yet.</li>`
    : `<li class="list-empty">${emberArt("open")}${can("care_write") ? "It's quiet so far. Post the first check-in, and the family will see it here." : "It's quiet so far. Check-ins from the care team will show up here."}</li>`);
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
  $("composer-text").placeholder = composerHint();
  composerSync();
});
const composerSync = needsText($("composer").querySelector("[type=submit]"), $("composer-text"), () => CL.kind === "note");
function composerHint() {
  return CL.kind !== "checkin" ? "Anything the next person should know" : `How ${who() ? "is " + who() : "are they"} doing? e.g. Had lunch, watching TV`;
}
$("composer-quick").addEventListener("click", (e) => {
  const b = e.target.closest(".pill"); if (!b) return;
  const t = $("composer-text");
  t.value = t.value.trim() ? `${t.value.trim().replace(/\.$/, "")}. ${b.textContent}.` : `${b.textContent}.`;
  t.focus(); composerSync();
});
$("composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (CL.kind === "note" && !$("composer-text").value.trim()) return $("composer-text").focus();
  try {
    await post("/api/care", { kind: CL.kind, text: $("composer-text").value });
    $("composer-text").value = ""; composerSync();
    toast(CL.kind === "checkin" ? "Check-in posted" : "Note posted");
    renderCareSoon();
  } catch (err) { toast(err.message, "err"); $("composer-text").focus(); }
});
$("ask-form").addEventListener("submit", async (e) => { e.preventDefault(); await askCheckin($("ask-text").value); $("ask-text").value = ""; });

function renderEventNotes(e) {
  const notes = e.notes || [];
  $("inc-notes").hidden = !notes.length && !can("incident_notes");
  $("inc-note-list").innerHTML = notes.length ? notes.map((n) => `<li><span class="avatar">${esc(initials(n.author))}</span><div><p><b>${esc(n.author)}</b><time>${dayLabel(n.ts)}, ${hm(n.ts)}</time></p><p>${esc(n.text)}</p></div></li>`).join("")
    : `<li class="muted">No notes yet. Say what you found, so the family and the next shift know.</li>`;
}
const incNoteSync = needsText($("inc-note-form").querySelector("[type=submit]"), $("inc-note-text"));
$("inc-note-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const t = $("inc-note-text");
  if (!t.value.trim()) return t.focus();
  try { await post(`/api/events/${E.sel}/note`, { text: t.value }); t.value = ""; incNoteSync(); toast("Note added"); S.focusEvent = E.sel; loadEvents(); }
  catch (err) { toast(err.message, "err"); t.focus(); }
});

const P = { users: [], edit: null };
async function loadPeople() {
  const [list, log, invites] = await Promise.all([fetch("/api/users").then((r) => r.json()).catch(() => []), can("audit") ? fetch("/api/audit").then((r) => r.json()).catch(() => []) : [],
    fetch("/api/invites").then((r) => r.json()).catch(() => [])]);
  P.users = list;
  INV.open = invites;
  loadHomes();
  $("people-intro").textContent = HOME ? "Everyone here is alerted the moment a fall is detected. Invite the family so they can sign in on their own phones."
    : "Who can sign in, and what each of them can see and do. Invite new users so they choose their own password.";
  renderWelcome(list, invites);
  $("people-list").innerHTML = invites.map((i) => `<li class="person is-invite"><div class="invite-row">
      <span class="avatar off"><svg>${use("i-send")}</svg></span>
      <span class="who"><b>${esc(i.name || "Invite")}${i.relationship ? ` <em>(${esc(i.relationship)})</em>` : ""}</b><small>Invited as ${esc(ROLE_WORD[i.role].toLowerCase())}${i.resident_name ? ` of ${esc(i.resident_name)}` : ""} by ${esc(firstName(i.created_name))}, code <span class="code">${esc(i.code_shown)}</span></small></span>
      <span class="person-tags"><span class="state-tag">Not used yet, ${inviteLeft(i)}</span></span>
      <span class="invite-btns"><button type="button" class="btn btn-quiet btn-sm" data-show-invite="${i.id}">Show</button><button type="button" class="btn btn-quiet btn-sm" data-cancel-invite="${i.id}">Cancel</button></span></div></li>`).join("")
    + list.map((u) => `<li class="person${u.active ? "" : " is-off"}"><button type="button" data-id="${u.id}" aria-label="Edit ${esc(u.name)}">
      <span class="avatar${u.role === "caregiver" && !u.on_duty ? " off" : ""}">${esc(initials(u.name))}</span>
      <span class="who"><b>${esc(u.name)}${u.id === ME.id ? " (you)" : ""}</b><small>@${esc(u.username)}${u.relationship ? ", " + esc(u.relationship) : ""}${u.phone ? ", " + esc(u.phone) : ""}</small></span>
      <span class="person-tags"><span class="role-tag" data-role="${u.role}">${roleWord(u)}</span>
        ${!u.active ? `<span class="state-tag off">Can't sign in</span>` : u.must_change ? `<span class="state-tag info">Temporary password</span>` : u.role === "caregiver" && u.on_duty ? `<span class="state-tag ok">On duty</span>` : ""}</span>
      <span class="person-seen">${u.last_login_ts ? "Signed in " + ago(u.last_login_ts) : "Never signed in"}</span></button></li>`).join("");
  $("people-tools").hidden = list.length + invites.length <= 8;
  filterPeople();
  markPerson();
  if (P.saved) {
    const li = $("people-list").querySelector(`[data-id="${P.saved}"]`)?.closest("li");
    if (li) {
      li.classList.add("just-saved"); setTimeout(() => li.classList.remove("just-saved"), 1800);
      if (!$("person-panel").open) li.querySelector("button")?.focus({ preventScroll: true });
    }
    P.saved = null;
  }
  P.log = log;
  renderAudit();
}
function filterPeople() {
  const q = $("people-q").value.trim().toLowerCase(), f = P.filter || "all";
  let shown = 0;
  $("people-list").querySelectorAll("li").forEach((li) => {
    const b = li.querySelector("button[data-id]"), u = b && P.users.find((x) => x.id === Number(b.dataset.id));
    const text = li.textContent.toLowerCase();
    const fits = !u ? f === "all" || f === "family" : f === "all" || (f === "duty" ? u.role === "caregiver" && u.on_duty : u.role === f);
    li.hidden = !(fits && (!q || text.includes(q)));
    shown += !li.hidden;
  });
  $("people-none").hidden = shown > 0 || !(P.users.length);
}
$("people-q").addEventListener("input", filterPeople);
$("people-filter").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  P.filter = b.dataset.f;
  $("people-filter").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
  filterPeople();
});
function markPerson() {
  $("people-list").querySelectorAll(".person.is-open").forEach((li) => li.classList.remove("is-open"));
  const b = P.edit && $("person-panel").open && $("people-list").querySelector(`[data-id="${P.edit.id}"]`);
  if (b) b.closest("li").classList.add("is-open");
}
$("audit-more").addEventListener("click", () => { P.logShown = (P.logShown || AUDIT_STEP) + 50; renderAudit(); });
const AUDIT_STEP = 25;
function renderAudit() {
  const log = P.log || [], shown = log.slice(0, P.logShown || AUDIT_STEP);
  $("audit-more").hidden = shown.length >= log.length;
  let day = "";
  $("audit-body").innerHTML = shown.length ? shown.map((l) => {
    const d = dayLabel(l.ts), head = d !== day ? `<tr class="day-row"><th colspan="4" scope="colgroup">${d}</th></tr>` : "";
    day = d;
    return `${head}<tr><td class="when"><b>${hm(l.ts)}</b></td><td>${esc(l.who)}</td><td>${esc(l.action)}</td><td class="sub">${esc(l.detail)}</td></tr>`;
  }).join("") : `<tr><td colspan="4" class="empty">Nothing yet.</td></tr>`;
}
const pf = $("person-form");
function openPerson(u) {
  P.edit = u || null;
  const box = $("person-panel");
  if (!box.open) { P.from = document.activeElement; box.showModal(); }
  $("pp-title").textContent = u ? u.name : "Add person";
  $("pp-username").hidden = !!u;
  $("pp-active").hidden = !u;
  $("pp-reset").hidden = !u;
  $("pp-save").textContent = u ? "Save changes" : "Add person";
  $("pp-temp").hidden = true;
  pf.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  pf.name.value = u ? u.name : ""; pf.username.value = ""; pf.phone.value = u ? u.phone : ""; pf.relationship.value = u ? u.relationship : "";
  pf.email.value = u ? u.email || "" : "";
  pf.querySelector(`[name=role][value=${u ? u.role : HOME ? "family" : "caregiver"}]`).checked = true;
  pf.querySelector("[name=role]").closest(".field").hidden = HOME || !!(u && u.home_id);
  relPicks();
  pf.active.checked = u ? u.active : true;
  pf.name.focus();
  markPerson();
}
$("person-panel").addEventListener("close", () => {
  const id = P.edit && P.edit.id;
  markPerson();
  const back = (id && $("people-list").querySelector(`[data-id="${id}"]`)) || (P.from && P.from.isConnected ? P.from : $("add-person"));
  back.focus({ preventScroll: true });
});
$("person-panel").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
document.querySelectorAll("dialog.invite-dlg").forEach((d) => d.addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  const f = [...d.querySelectorAll("button, a[href], input:not([type=hidden]), select, textarea, summary, [tabindex='0']")].filter((x) => x.offsetParent && !x.disabled);
  if (!f.length) return;
  const i = f.indexOf(document.activeElement);
  if (e.shiftKey ? i <= 0 : i === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); }
}));
function showTemp(name, pw) {
  $("pp-temp").hidden = false;
  $("pp-temp").innerHTML = `<p>Temporary password for <b>${esc(name)}</b>. Give it to them in person or by message. They'll choose their own when they sign in. It won't be shown again.</p>
    <div class="temp-row"><code id="temp-code">${esc(pw)}</code><button type="button" class="btn btn-quiet btn-sm" id="temp-copy">Copy</button></div>`;
  $("temp-copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(pw); toast("Copied"); }
    catch (e) { const r = document.createRange(); r.selectNodeContents($("temp-code")); getSelection().removeAllRanges(); getSelection().addRange(r); toast("Selected. Press Ctrl+C to copy", "info"); }
  });
}
const REL = { caregiver: ["Nurse", "Care assistant", "Doctor"], family: ["Daughter", "Son", "Granddaughter", "Grandson", "Wife", "Husband"] };
function relPicks() {
  const role = pf.querySelector("[name=role]:checked").value;
  pf.relationship.closest(".field").hidden = role === "admin";
  $("pp-rel-label").firstChild.textContent = role === "caregiver" ? "Job " : "Relationship ";
  Picks.set(pf.relationship, REL[role] || []);
}
pf.addEventListener("change", (e) => { if (e.target.name === "role") relPicks(); });
$("add-person").addEventListener("click", () => openPerson(null));
$("people-list").addEventListener("click", (e) => {
  const show = e.target.closest("[data-show-invite]"), cancel = e.target.closest("[data-cancel-invite]");
  if (show) showInvite(INV.open.find((i) => i.id === Number(show.dataset.showInvite)));
  if (cancel) cancelInvite(Number(cancel.dataset.cancelInvite));
});
$("pp-close").addEventListener("click", () => $("person-panel").close());
$("people-list").addEventListener("click", (e) => { const b = e.target.closest("button[data-id]"); if (b) openPerson(P.users.find((u) => u.id === Number(b.dataset.id))); });
pf.addEventListener("submit", async (e) => {
  e.preventDefault();
  pf.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  const body = { name: pf.name.value, role: pf.querySelector("[name=role]:checked").value, phone: pf.phone.value, relationship: pf.relationship.value, email: pf.email.value };
  try {
    if (P.edit) {
      body.active = pf.active.checked;
      const u = await post(`/api/users/${P.edit.id}`, body, "PATCH");
      toast(`${u.name} saved`); P.edit = u; P.saved = u.id;
      $("person-panel").close();
    } else {
      body.username = pf.username.value;
      const r = await post("/api/users", body);
      toast(`${r.user.name} added`);
      P.edit = r.user; P.saved = r.user.id; openPerson(r.user); showTemp(r.user.name, r.temp_password);
    }
    loadPeople();
  } catch (err) {
    for (const [k, msg] of Object.entries(err.errors || {})) { const el = pf.querySelector(`[data-err=${k}]`); if (el) el.textContent = msg; }
    pf.querySelector("[data-err]:not(:empty)")?.closest(".field")?.querySelector("input")?.focus();
    if (!err.errors) toast(err.message, "err");
  }
});
$("pp-reset").addEventListener("click", async () => {
  if (!P.edit) return;
  try { const r = await post(`/api/users/${P.edit.id}/reset`); showTemp(P.edit.name, r.temp_password); loadPeople(); }
  catch (err) { toast(err.message, "err"); }
});

const INV = { open: [], last: null };
const dlg = $("invite-dlg"), invf = $("invite-form");
const inviteLeft = (i) => { const d = Math.max(0, i.expires_ts - Date.now() / 1000); return d > 86400 ? `${Math.round(d / 86400)} days left` : d > 3600 ? `${Math.round(d / 3600)} h left` : "expires soon"; };
const INVITE_LOOK = {
  family: ["Family member", "How they're doing, the care log, and told urgently when a caregiver confirms a real fall."],
  caregiver: ["Caregiver", "Live view, responds to falls, goes on duty, writes check-ins."],
  admin: ["Admin", "Runs the centre: accounts, settings, devices and reports."],
};
function inviteRoles() {
  const opts = (ME.invite_roles || []).map((r) => [r, INVITE_LOOK[r][0], ME.invite_roles.length > 1 ? INVITE_LOOK[r][1] : ""]);
  $("inv-roles").innerHTML = opts.map(([v, b, t], k) => `<label><input type="radio" name="role" value="${v}"${k ? "" : " checked"}><span><b>${b}</b>${t}</span></label>`).join("");
  $("inv-role-field").hidden = opts.length < 2;
}
function openInviteDlg() {
  inviteRoles();
  invf.reset(); invf.querySelector("[name=role]").checked = true;
  Picks.sync(invf.relationship);
  invf.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  $("inv-title").textContent = (ME.invite_roles || []).length > 1 ? "Invite someone" : "Invite a family member";
  $("inv-rel").hidden = false;
  $("invite-form").hidden = false; $("invite-result").hidden = true;
  renderOpenInvites();
  if (!dlg.open) dlg.showModal();
  invf.name.focus();
  if (!can("manage_users")) fetch("/api/invites").then((r) => r.json()).then((l) => { INV.open = l; renderOpenInvites(); }).catch(() => {});
  loadInviteResidents();
}
async function loadInviteResidents() {
  INV.residents = HOME ? [] : await fetch("/api/invites/residents").then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const sel = invf.resident_id, list = INV.residents, mine = list.filter((r) => r.mine), rest = list.filter((r) => !r.mine);
  const opt = (r) => `<option value="${r.id}">${esc(r.name)}${r.where ? ` · ${esc(r.where)}` : ""}</option>`;
  sel.innerHTML = `<option value="">${list.length ? "Choose a resident" : "No residents yet"}</option>`
    + (mine.length && rest.length ? `<optgroup label="You look after">${mine.map(opt).join("")}</optgroup><optgroup label="Everyone else">${rest.map(opt).join("")}</optgroup>` : list.map(opt).join(""));
  sel.disabled = !list.length;
  $("inv-res-help").textContent = list.length ? "They'll only see this resident: their events, check-ins and care team."
    : "No residents added yet, so they'll see the whole centre.";
  inviteResidentField();
}
function inviteResidentField() {
  const role = invf.querySelector("[name=role]:checked")?.value || "family";
  $("inv-res").hidden = HOME || role !== "family" || !INV.residents;
}
invf.addEventListener("change", (e) => { if (e.target.name === "role") { $("inv-rel").hidden = e.target.value !== "family"; inviteResidentField(); } });
function renderOpenInvites() {
  const l = INV.open || [];
  $("inv-open").hidden = !l.length;
  $("inv-open-list").innerHTML = l.map((i) => `<li><span><b>${esc(i.name || ROLE_WORD[i.role])}</b><small>${i.resident_name ? `Family of ${esc(i.resident_name)}, ` : ""}<span class="code">${esc(i.code_shown)}</span>, ${inviteLeft(i)}</small></span>
    <button type="button" class="btn btn-quiet btn-sm" data-show-invite="${i.id}">Show</button><button type="button" class="btn btn-quiet btn-sm" data-cancel-invite="${i.id}">Cancel</button></li>`).join("");
}
$("inv-open-list").addEventListener("click", (e) => {
  const show = e.target.closest("[data-show-invite]"), cancel = e.target.closest("[data-cancel-invite]");
  if (show) showInvite(INV.open.find((i) => i.id === Number(show.dataset.showInvite)));
  if (cancel) cancelInvite(Number(cancel.dataset.cancelInvite));
});
async function cancelInvite(id) {
  try { await post(`/api/invites/${id}`, {}, "DELETE"); toast("Invite cancelled. The code won't work any more."); }
  catch (err) { toast(err.message, "err"); }
  INV.open = INV.open.filter((i) => i.id !== id); renderOpenInvites();
  if (S.view === "users") loadPeople();
}
function inviteMessage(i) {
  const person = i.resident_name || who() || "them", first = i.name ? firstName(i.name) : "";
  const until = new Date(i.expires_ts * 1000).toLocaleDateString([], { day: "numeric", month: "short" });
  const base = i.link.replace(/\/join\/.*$/, "/join");
  return `${first ? `Hi ${first}, y` : "Y"}ou're invited to Kinemera to ${i.role === "family" ? `keep an eye on ${person}` : `help look after ${person}`}. `
    + `Open ${i.link} and create your account. Or go to ${base} and enter the code ${i.code_shown}. It works once, until ${until}.`;
}
function showInvite(i) {
  if (!i) return;
  INV.last = i;
  if (!dlg.open) dlg.showModal();
  $("invite-form").hidden = true; $("invite-result").hidden = false;
  $("inv-res-title").textContent = i.name ? `Send this to ${firstName(i.name)}` : "Send this invite";
  $("inv-code-label").textContent = "Invite code";
  $("inv-again").hidden = false;
  $("inv-code").textContent = i.code_shown;
  $("inv-link").value = i.link;
  try {
    const qr = qrcode(0, "M"); qr.addData(i.link); qr.make();
    $("inv-qr").innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch (e) { $("inv-qr").hidden = true; }
  const msg = inviteMessage(i);
  $("inv-wa").href = `https://wa.me/?text=${encodeURIComponent(msg)}`;
  $("inv-share").hidden = !navigator.share;
  const until = new Date(i.expires_ts * 1000).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const local = /\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.link);
  $("inv-note").innerHTML = `Works once, until ${esc(until)}. They can scan the QR with their phone camera.`
    + (local ? ` <b>Their phone must be on the same Wi-Fi as the Kinemera hub</b> for the link to open.` : "");
  $("inv-done").focus();
}
async function copyText(text, el) {
  try { await navigator.clipboard.writeText(text); toast("Copied"); }
  catch (e) { if (el) { el.select?.(); } toast("Selected. Press Ctrl+C to copy", "info"); }
}
const shareText = (i) => i.message || inviteMessage(i);
invf.addEventListener("submit", async (e) => {
  e.preventDefault();
  invf.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  const body = { role: invf.querySelector("[name=role]:checked")?.value || "family", name: invf.name.value, relationship: invf.relationship.value };
  if (!$("inv-res").hidden) body.resident_id = invf.resident_id.value;
  try {
    const i = await post("/api/invites", body);
    INV.open = [i, ...INV.open];
    showInvite(i);
    loadGuide();
    if (S.view === "users") loadPeople();
  } catch (err) { fieldErrors(invf, err); invf.querySelector("[data-err]:not(:empty)")?.closest(".field")?.querySelector("input, select")?.focus(); }
});
document.querySelectorAll("[data-invite]").forEach((b) => b.addEventListener("click", openInviteDlg));
document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-invite-link]") || can("manage_users")) return;
  e.preventDefault(); openInviteDlg();
});
$("inv-copy").addEventListener("click", () => copyText($("inv-link").value, $("inv-link")));
$("inv-copy-msg").addEventListener("click", () => INV.last && copyText(shareText(INV.last)));
$("inv-share").addEventListener("click", async () => { try { await navigator.share({ title: "Kinemera", text: shareText(INV.last) }); } catch (e) { } });
$("inv-again").addEventListener("click", openInviteDlg);
$("inv-done").addEventListener("click", () => dlg.close());
dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
const HUB_ADMIN = ME.role === "admin" && !ME.home_id && !HOME;
const HOMES = { list: [] };
async function loadHomes() {
  if (!HUB_ADMIN) return;
  HOMES.list = await fetch("/api/homes").then((r) => (r.ok ? r.json() : [])).catch(() => []);
  $("homes").hidden = false;
  $("home-list").innerHTML = HOMES.list.length ? HOMES.list.map((h) => h.claimed
    ? `<li class="home-card"><header><div><b>${esc(h.person_name || "Their home")}</b><small>${esc(h.room_name)} · kit ${esc(h.kit_id)} · signed up ${ago(h.claimed_ts)}</small></div>
        ${h.sensors_here ? `<span class="state-tag ok">Sensors here</span>` : ""}</header>
        <ul class="home-people">${h.people.map((u) => `<li><button type="button" data-home-user="${u.id}" aria-label="Edit ${esc(u.name)}">
          <span class="avatar">${esc(initials(u.name))}</span><span class="who"><b>${esc(u.name)}</b><small>${[u.is_primary ? "Main account" : "Family", u.relationship].filter(Boolean).map(esc).join(", ")}</small></span>
          <span class="person-seen">${!u.active ? "Can't sign in" : u.last_login_ts ? "Signed in " + ago(u.last_login_ts) : "Never signed in"}</span></button></li>`).join("")}</ul>
        ${h.invites ? `<p class="home-note">${h.invites} invite${h.invites > 1 ? "s" : ""} not used yet</p>` : ""}</li>`
    : `<li class="home-card is-new"><header><div><b>Kit ${esc(h.kit_id)}</b><small>Added ${ago(h.created_ts)}, waiting for the family to sign up</small></div>
        <span class="home-code" aria-label="Setup code">${esc(h.setup_code)}</span></header>
        <div class="home-btns"><button type="button" class="btn btn-quiet btn-sm" data-kit="${h.id}">Send the sign-up link</button><button type="button" class="btn btn-quiet btn-sm" data-remove-kit="${h.id}">Remove</button></div></li>`).join("")
    : `<li class="home-empty">No home kits yet. Add one to give a family their kit's setup code: they sign up with it and get the alerts themselves.</li>`;
}
function kitMessage(h) {
  return `Your Kinemera kit ${h.kit_id} is ready. Open ${h.link} to sign up (the setup code ${h.setup_code} is filled in for you). `
    + "You'll be the main account: you invite the rest of the family, and everyone is alerted the moment a fall is detected.";
}
function showKit(h) {
  INV.last = { ...h, message: kitMessage(h) };
  if (!dlg.open) dlg.showModal();
  $("invite-form").hidden = true; $("invite-result").hidden = false;
  $("inv-res-title").textContent = `Kit ${h.kit_id}: send this to the family`;
  $("inv-code-label").textContent = "Setup code";
  $("inv-code").textContent = h.setup_code;
  $("inv-link").value = h.link;
  try { const qr = qrcode(0, "M"); qr.addData(h.link); qr.make(); $("inv-qr").innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); $("inv-qr").hidden = false; }
  catch (e) { $("inv-qr").hidden = true; }
  $("inv-wa").href = `https://wa.me/?text=${encodeURIComponent(INV.last.message)}`;
  $("inv-share").hidden = !navigator.share;
  $("inv-note").innerHTML = "The same code is on the label under the hub. Whoever signs up with it first becomes the home's main account.";
  $("inv-again").hidden = true;
  $("inv-done").focus();
}
$("add-home").addEventListener("click", async () => {
  try { const h = await post("/api/homes"); await loadHomes(); showKit(h); }
  catch (err) { toast(err.message, "err"); }
});
$("home-list").addEventListener("click", async (e) => {
  const k = e.target.closest("[data-kit]"), rm = e.target.closest("[data-remove-kit]"), person = e.target.closest("[data-home-user]");
  if (k) showKit(HOMES.list.find((h) => h.id === Number(k.dataset.kit)));
  if (rm) {
    try { await post(`/api/homes/${rm.dataset.removeKit}`, {}, "DELETE"); toast("Kit removed. Its setup code won't work any more."); loadHomes(); }
    catch (err) { toast(err.message, "err"); }
  }
  if (person) {
    const u = HOMES.list.flatMap((h) => h.people).find((x) => x.id === Number(person.dataset.homeUser));
    if (u) openPerson(u);
  }
});
socket.on("homes", () => { if (S.view === "users") loadHomes(); });
socket.on("people", (m) => {
  if (m.joined) toast(`${m.joined} just joined`);
  if (S.view === "users") loadPeople();
  loadGuide();
  INV.open = INV.open.filter((i) => !(i.name && i.name === m.joined));
  if (dlg.open && !$("invite-form").hidden) renderOpenInvites();
});
function renderWelcome(list, invites) {
  const card = $("welcome-card");
  if (list.length > 1 || (invites || []).length) { card.hidden = true; return; }
  card.hidden = false;
  const person = who();
  card.innerHTML = `${emberArt("open")}<div><h3>It's just you so far</h3><p>${HOME ? `Invite the family, so everyone is alerted if ${person ? esc(person) : "they"} fall${person ? "s" : ""}.`
      : `Invite your caregivers and ${person ? esc(person) + "'s" : "the"} family.`} Each person gets a link, and makes their own account on their phone.</p></div>
    <div class="welcome-actions"><button class="btn btn-primary" type="button" id="welcome-invite"><svg>${use("i-send")}</svg>Invite someone</button></div>`;
  $("welcome-invite").addEventListener("click", openInviteDlg);
}

const SETUP_STEPS = {
  box: { clip: "00-box", title: "What's in the box",
    text: () => "The hub, the thermal sensor with its wall plate, the motion sensor with its clip, two power adapters and the setup card. You'll also need your phone and your home Wi-Fi." },
  hub: { clip: "01-hub", title: "Plug in the hub",
    text: () => "Somewhere central, near a socket. The light turns green when it's ready." },
  card: { clip: "02-scan", title: "Scan the setup card",
    text: () => "You did this when you signed up. The code on the card is how your hub knows it's yours." },
  sensor: { clip: "03-mount", title: "Put up the thermal sensor",
    text: () => `High in a corner of the room ${who() ? esc(who()) + " spends" : "they spend"} the day in, pointing into the room. Then plug its cable into the hub.` },
  aim: { clip: "04-aim", title: "Check what it sees",
    text: () => "Walk to the middle of the room and stand still for a moment. Your whole body should fit in the thermal view, from head to feet." },
  motion: { clip: "05-motion", title: "Clip on the motion sensor",
    text: () => "Clipped at the waist, where it feels a fall most clearly. Small and light enough to forget it's there. Give it a gentle shake to check it." },
  zones: { clip: "06-zones", title: "Mark the bed and sofa",
    text: () => "Drag a box round each one on the thermal view, so lying down to rest there is never taken for a fall." },
  emergency: { clip: "07-details", title: "Add the emergency details",
    text: () => "Where help should come, and what an ambulance crew will ask. Whoever responds to an alert sees it, with the number to call." },
  family: { clip: "08-invite", title: "Invite the family",
    text: () => `Send each person a link. They make their own account on their phone, and everyone is alerted the moment ${who() ? esc(who()) + " falls" : "a fall is detected"}.` },
  caregivers: { clip: "08-invite", title: "Invite your caregivers",
    text: () => "Send each caregiver a link. They make their own account, go on duty, and get the alerts first." },
  escalation: { clip: null, title: "Choose when everyone is alerted",
    text: () => "A fall goes to the caregivers on duty first. If no one answers in time, every caregiver is alerted." },
  test: { clip: "09-test", title: "Send a test alert",
    text: () => HOME ? "Everyone you invited is alerted, marked as a test. Answer it with “I'm on it”, then say it was a false alarm."
      : "The caregivers on duty are alerted, marked as a test. Ask one of them to answer it with “I'm on it” on their phone." },
};

const G = { setup: null, hidden: false, key: `kinemera-guide-${ME.id}` };
try { G.hidden = localStorage.getItem(G.key) === "hidden"; } catch (e) { }
const OPEN_ALERT = ["verifying", "confirmed", "responding"];
async function loadGuide() {
  if (!can("configure")) return;
  const p = await fetch("/api/guide/setup").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!p) return;
  G.setup = p;
  renderGuide();
  if (typeof setupProgress === "function") setupProgress(p);
}
async function openSetup(step) {
  $("me-menu").open = false;
  if (step || G.setup?.finished) {
    const p = await post("/api/guide/setup", { reopen: !!G.setup?.finished, go: step || undefined }).catch(() => null);
    if (p) G.setup = p;
  }
  if (location.hash === "#/setup" && typeof onView === "function") onView("setup"); else location.hash = "#/setup";
}
function renderGuide(state = G.state) {
  const after = G.state !== state && OPEN_ALERT.includes(G.state);
  G.state = state;
  if (after) loadGuide();
  const box = $("guide"), menu = $("me-guide"), p = G.setup;
  if (!can("configure") || !p) { box.hidden = menu.hidden = true; return; }
  menu.hidden = false;
  const left = p.steps.filter((k) => !p.done.includes(k));
  if (!left.length || G.hidden || OPEN_ALERT.includes(state) || !(p.started || HOME)) { box.hidden = true; return; }
  const n = p.steps.length, next = left.find((k) => !p.skipped.includes(k)) || left[0];
  const html = `<header class="guide-head">
      <div><h3 id="h-guide">${p.finished ? "A few things are left" : "Finish setting up"}</h3>
      <p>${n - left.length} of ${n} done. The guided setup checks each step with your own sensors.</p></div>
      <button class="icon-btn" type="button" data-g="hide" aria-label="Hide this list" title="Hide. The guided setup is in your account menu."><svg>${use("i-x")}</svg></button>
    </header>
    <ol class="guide-steps">${left.map((k) => `<li><button type="button" data-g="${k}">
      <span class="g-dot" aria-hidden="true">${p.steps.indexOf(k) + 1}</span><span>${esc(SETUP_STEPS[k].title)}${p.skipped.includes(k) ? ` <em class="g-skip">Skipped</em>` : ""}</span></button></li>`).join("")}</ol>
    <div class="guide-now">
      <p><b>Next: ${esc(SETUP_STEPS[next].title)}.</b> ${SETUP_STEPS[next].text()}</p>
      <button class="btn btn-primary btn-sm" type="button" data-g="go">Continue setup</button></div>`;
  if (box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; }
  box.hidden = false;
}
$("guide").addEventListener("click", (e) => {
  const b = e.target.closest("[data-g]");
  if (!b) return;
  const k = b.dataset.g, p = G.setup;
  if (k === "hide") { G.hidden = true; try { localStorage.setItem(G.key, "hidden"); } catch (err) { } renderGuide(); return; }
  if (k === "go") return openSetup(p.steps.find((s) => !p.done.includes(s) && !p.skipped.includes(s)) || p.steps.find((s) => !p.done.includes(s)));
  openSetup(k);
});
$("me-guide").addEventListener("click", () => {
  G.hidden = false;
  try { localStorage.removeItem(G.key); } catch (e) { }
  openSetup();
});
loadGuide();

const af = $("account-form"), pwCheck = PasswordCheck.attach(af.new, $("pw-rules"));
function loadAccount() {
  af.name.value = ME.name; af.phone.value = ME.phone || ""; af.email.value = ME.email || "";
  af.current.value = af.new.value = "";
  af.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  $("phone-help").textContent = HOME ? "Shown to the rest of the family on the alert screen, so they can call you."
    : !LIVE ? "Shown to the care team, so they can reach you if something happens." : "Shown to the family and on the alert screen, so whoever responds knows who to call.";
  accountDirty();
}
const detailsChanged = () => af.name.value !== ME.name || af.phone.value !== (ME.phone || "") || af.email.value !== (ME.email || "");
function accountDirty() {
  const changed = detailsChanged();
  $("details-save").disabled = !changed; $("details-dirty").hidden = !changed;
  $("pw-save").disabled = !(af.current.value && af.new.value);
  pwCheck();
  $("pw-rules").classList.remove("missed");
}
af.addEventListener("input", accountDirty);
for (const f of [af, pf]) f.addEventListener("input", (e) => {
  const err = e.target.closest(".field")?.querySelector("[data-err]"); if (err) err.textContent = "";
});
af.querySelectorAll(".pw-show").forEach((b) => b.addEventListener("click", () => {
  const i = b.previousElementSibling, show = i.type === "password";
  i.type = show ? "text" : "password"; b.textContent = show ? "Hide" : "Show"; b.setAttribute("aria-label", show ? "Hide password" : "Show password");
}));
async function busy(btn, fn) {
  btn.disabled = true; btn.setAttribute("aria-busy", "true");
  try { await fn(); } finally { btn.removeAttribute("aria-busy"); accountDirty(); }
}
addEventListener("beforeunload", (e) => { if (S.view === "settings" && detailsChanged()) e.preventDefault(); });
function fieldErrors(form, err) {
  for (const [k, msg] of Object.entries(err.errors || {})) { const el = form.querySelector(`[data-err=${k}]`); if (el) el.textContent = msg; }
  form.querySelector("[data-err]:not(:empty)")?.closest(".field")?.querySelector("input")?.focus();
  if (!err.errors) toast(err.message, "err");
}
af.addEventListener("submit", async (e) => {
  e.preventDefault();
  af.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  if (!detailsChanged()) return;
  await busy($("details-save"), async () => {
    try { const u = await post("/api/me", { name: af.name.value, phone: af.phone.value, email: af.email.value }); Object.assign(ME, u); renderMe(); tickClock(); toast("Details saved"); }
    catch (err) { fieldErrors(af, err); }
  });
});
$("pw-save").addEventListener("click", () => busy($("pw-save"), async () => {
  af.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
  try { await post("/api/me/password", { current: af.current.value, new: af.new.value }); af.current.value = af.new.value = ""; toast("Password changed. Other devices are signed out."); }
  catch (err) {
    if (err.errors?.new && $("pw-rules").querySelector('[data-ok="false"]')) { $("pw-rules").classList.add("missed"); delete err.errors.new; af.new.focus(); }
    fieldErrors(af, err);
  }
}));


const M = { data: null, img: null };
const MODEL_NAME = { cnn3d: "3D-CNN fusion", cnn_lstm: "CNN + LSTM fusion", cnn_gru: "CNN + GRU fusion", transformer: "Transformer fusion", random_forest: "Random Forest" };
function balanceCards(grid, min = 280, gap = 16) {
  const n = grid.children.length, fit = Math.max(1, Math.floor((grid.clientWidth + gap) / (min + gap)));
  grid.style.setProperty("--cols", n ? Math.ceil(n / Math.ceil(n / Math.min(fit, n))) : 1);
}
const pct = (v) => v == null || isNaN(v) ? "–" : v > 0.99 && v < 1 ? `${(v * 100).toFixed(1)}%` : `${Math.round(v * 100)}%`;
async function loadModels() {
  const d = await fetch("/api/models").then((r) => r.json()).catch(() => null);
  if (!d) return;
  M.data = d;
  const act = d.active;
  $("model-cards").innerHTML = d.models.length ? d.models.map((m) => {
    const k = m.metrics || {};
    return `<article class="model-card spot${m.name === act ? " is-active" : ""}">
      <header><div><h4>${esc(MODEL_NAME[m.name] || m.name)}</h4><p>${esc(m.description || "")}</p></div>
        ${m.name === act ? `<span class="state-tag ok">${d.loaded ? "Running" : "Selected"}</span>` : can("research") ? `<button class="btn btn-quiet btn-sm" data-use="${m.name}" type="button">Use this model</button>` : ""}</header>
      <dl class="model-stats">
        <div><dt>Falls caught</dt><dd>${pct(k.fall_sensitivity)}</dd></div>
        <div><dt>No false alarm</dt><dd>${pct(k.fall_specificity)}</dd></div>
        <div><dt>Activity accuracy</dt><dd>${pct(k.accuracy)}</dd></div>
        ${k.phone_off_specificity != null ? `<div><dt>Phone off: caught / no false alarm</dt><dd>${pct(k.phone_off_sensitivity)} / ${pct(k.phone_off_specificity)}</dd></div>` : ""}
        ${k.out_of_view_specificity != null ? `<div><dt>Out of view: caught / no false alarm</dt><dd>${pct(k.out_of_view_sensitivity)} / ${pct(k.out_of_view_specificity)}</dd></div>` : ""}
        <div><dt>Speed</dt><dd>${k.ms_per_window != null ? k.ms_per_window + " ms" : "–"}</dd></div>
      </dl>
      <p class="model-foot">${k.size_kb != null ? `${k.size_kb >= 1024 ? (k.size_kb / 1024).toFixed(1) + " MB" : Math.round(k.size_kb) + " KB"}, ` : ""}trained ${m.trained_at ? ago(m.trained_at) : ""}</p>
    </article>`;
  }).join("") : `<p class="muted">No trained models yet. Run <code>python -m model.compare</code>.</p>`;
  balanceCards($("model-cards"));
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
  $("ai-threshold").value = st.ai_threshold ?? 0.6; $("ai-thr-out").textContent = pct(Number($("ai-threshold").value)); fillRange($("ai-threshold"));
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
new ResizeObserver(() => balanceCards($("model-cards"))).observe($("model-cards"));
$("model-cards").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-use]"); if (!b) return;
  b.disabled = true; b.textContent = "Loading…";
  try { await post("/api/models/active", { name: b.dataset.use }); toast(`Now using ${MODEL_NAME[b.dataset.use]}`); }
  catch (err) { toast(err.message, "err"); }
  loadModels();
});
$("ai-threshold").addEventListener("input", () => ($("ai-thr-out").textContent = pct(Number($("ai-threshold").value))));
$("ai-threshold").addEventListener("change", async () => {
  try { S.settings = await post("/api/settings", { ai_threshold: Number($("ai-threshold").value) }); toast(`Fall check starts at ${pct(S.settings.ai_threshold)}`); }
  catch (err) { toast(err.message, "err"); }
});
$("ai-mode").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-mode]"); if (!b) return;
  try { S.settings = await post("/api/settings", { detector_mode: b.dataset.mode });
    $("ai-mode").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", x === b));
    toast(b.dataset.mode === "ai" ? "The AI model now decides when to check" : "Back to the old rules"); }
  catch (err) { toast(err.message, "err"); }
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
    : fp >= thr && ai.blocked_recently ? "Above the threshold, but the thermal sensor doesn't see them on the floor, so no alarm"
    : fp >= thr ? "Above the threshold: a fall check starts if the thermal sensor sees them on the floor" : `Below the ${pct(thr)} threshold`;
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

function setFocus(on) {
  document.body.classList.toggle("focus", on);
  $("focus-btn").innerHTML = `<svg>${use(on ? "i-shrink" : "i-expand")}</svg><span class="sr">${on ? "Leave focus view" : "Focus view"}</span>`;
  $("focus-btn").title = on ? "Leave focus view (F)" : "Focus view (F)";
  if (on && S.view !== "monitor") location.hash = "#/monitor";
  try {
    if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  } catch (e) { }
  requestAnimationFrame(() => { resizeCanvases(); fitAll(); });
}
$("focus-btn").addEventListener("click", () => setFocus(!document.body.classList.contains("focus")));
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && document.body.classList.contains("focus")) setFocus(false); });
document.addEventListener("keydown", (e) => {
  if (!LIVE || e.key.toLowerCase() !== "f" || e.ctrlKey || e.metaKey || e.altKey || ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
  setFocus(!document.body.classList.contains("focus"));
});

applyTheme(themePref());
syncSound();
loadEmergency();
route();
requestAnimationFrame(frame);
setTimeout(resizeCanvases, 50);
document.fonts?.ready.then(() => { readTheme(); resizeCanvases(); fitAll(); moveIndicators(true); watchSegs(); });

const CK = { items: [], shown: [], sel: 0, people: null };
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
$("cmdk-kbd").textContent = isMac ? "⌘K" : "Ctrl K";
function cmdItems() {
  const out = [], add = (group, label, icon, run, detail = "") => out.push({ group, label, icon, run, detail });
  document.querySelectorAll(".nav-list a[data-nav]").forEach((a) => {
    if (!a.closest("[hidden]")) add("Go to", a.querySelector("span").textContent, a.querySelector("use").getAttribute("href").slice(1), () => (location.hash = a.getAttribute("href")));
  });
  if (can("test_alert")) add("Do", "Send a test alert", "i-flask", testAlert, "Runs the whole alert without anyone falling");
  if (can("duty")) add("Do", onDutyNow() ? "Go off duty" : "Go on duty", "i-users", () => setDuty(!onDutyNow()));
  if (can("care_write")) add("Do", "Write a check-in", "i-heart", () => { location.hash = "#/care"; setTimeout(() => $("composer-text").focus(), 250); });
  if (can("invite")) add("Do", "Invite someone", "i-send", openInviteDlg);
  if (can("manage_users")) add("Do", "Add an account", "i-key", () => { location.hash = "#/users"; setTimeout(() => openPerson(null), 250); });
  if (["respond", "family_alerts"].some(can)) add("Do", soundOn() ? "Turn the alert sound off on this device" : "Turn the alert sound on on this device", soundOn() ? "i-bell-off" : "i-bell", () => setSound(!soundOn()));
  if (can("monitor")) add("Do", "Focus view", "i-expand", () => { location.hash = "#/monitor"; setFocus(true); }, "Just the thermal view, full screen");
  const pref = document.documentElement.dataset.pref || "auto";
  [["light", "Use the light appearance"], ["dark", "Use the dark appearance"], ["auto", "Match this device's appearance"]].forEach(([t, l]) => {
    if (t !== pref) add("Do", l, "i-settings", () => $("theme-pick").querySelector(`[data-theme="${t}"]`).click());
  });
  const care = (S.status && S.status.care) || {}, seen = new Set();
  [...(care.on_duty || []), ...(care.caregivers || []), ...(care.family || []), ...(care.admins || [])].forEach((p) => {
    if (!p.phone || p.id === ME.id || seen.has(p.id)) return;
    seen.add(p.id);
    add("Call", `Call ${p.name}`, "i-call", () => (location.href = `tel:${p.phone.replace(/[^+\d]/g, "")}`), [p.relationship, p.phone].filter(Boolean).join(" · "));
  });
  (CK.people || []).forEach((u) => add("Users", u.name, "i-users", () => { location.hash = "#/users"; setTimeout(() => openPerson(P.users.find((x) => x.id === u.id) || u), 300); },
    [ROLE_WORD[u.role], u.relationship].filter(Boolean).join(" · ")));
  ((S.status && S.status.recent) || []).forEach((e) => add("Recent events", eventKind(e).title, "i-events", () => (location.hash = `#/events/${e.id}`), `${dayLabel(e.ts)}, ${hm(e.ts)}`));
  return out;
}
function cmdScore(item, words) {
  const hay = `${item.label} ${item.detail}`.toLowerCase();
  if (!words.every((w) => hay.includes(w))) return -1;
  return (item.label.toLowerCase().startsWith(words[0]) ? 2 : 0) + (item.label.toLowerCase().includes(words.join(" ")) ? 1 : 0);
}
function cmdRender() {
  const words = $("cmdk-q").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  CK.shown = words.length ? CK.items.map((it) => [it, cmdScore(it, words)]).filter(([, s]) => s >= 0).sort((a, b) => b[1] - a[1]).map(([it]) => it) : CK.items;
  CK.sel = Math.min(CK.sel, Math.max(0, CK.shown.length - 1));
  let group = "", html = "";
  CK.shown.forEach((it, i) => {
    if (!words.length && it.group !== group) { html += `<li class="cmdk-group" role="presentation">${esc(it.group)}</li>`; group = it.group; }
    html += `<li class="cmdk-item" role="option" id="ck-${i}" data-i="${i}" aria-selected="${i === CK.sel}"><svg aria-hidden="true">${use(it.icon)}</svg><span><b>${esc(it.label)}</b>${it.detail ? `<small>${esc(it.detail)}</small>` : ""}</span></li>`;
  });
  $("cmdk-list").innerHTML = html || `<li class="cmdk-none" role="presentation">Nothing matches “${esc($("cmdk-q").value.trim())}”.</li>`;
  $("cmdk-q").setAttribute("aria-activedescendant", CK.shown.length ? `ck-${CK.sel}` : "");
  $(`ck-${CK.sel}`)?.scrollIntoView({ block: "nearest" });
}
async function openCmd() {
  const d = $("cmdk");
  if (d.open || !$("sheet").hidden) return;
  CK.items = cmdItems(); CK.sel = 0; $("cmdk-q").value = "";
  cmdRender(); d.showModal(); $("cmdk-q").focus();
  if (can("manage_users") && !CK.people) {
    CK.people = await fetch("/api/users").then((r) => (r.ok ? r.json() : [])).catch(() => []);
    if (d.open) { CK.items = cmdItems(); cmdRender(); }
  }
}
function runCmd(i) {
  const it = CK.shown[i]; if (!it) return;
  $("cmdk").close(); it.run();
}
$("cmdk-btn").addEventListener("click", openCmd);
$("cmdk-q").addEventListener("input", () => { CK.sel = 0; cmdRender(); });
$("cmdk-q").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); CK.sel = (CK.sel + (e.key === "ArrowDown" ? 1 : -1) + CK.shown.length) % Math.max(1, CK.shown.length); cmdRender(); }
  if (e.key === "Enter") { e.preventDefault(); runCmd(CK.sel); }
});
$("cmdk-list").addEventListener("click", (e) => { const li = e.target.closest("[data-i]"); if (li) runCmd(Number(li.dataset.i)); });
$("cmdk-list").addEventListener("pointermove", (e) => {
  const li = e.target.closest("[data-i]"); if (!li || Number(li.dataset.i) === CK.sel) return;
  CK.sel = Number(li.dataset.i);
  $("cmdk-list").querySelectorAll("[aria-selected]").forEach((x) => x.setAttribute("aria-selected", x === li));
  $("cmdk-q").setAttribute("aria-activedescendant", li.id);
});
$("cmdk").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
document.addEventListener("keydown", (e) => {
  const typing = ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName);
  if ((e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey)) {
    e.preventDefault();
    if ($("cmdk").open) $("cmdk").close(); else openCmd();
  }
});

async function showShift() {
  if (document.body.classList.contains("touring")) return;
  let since = 0;
  try { since = Number(localStorage.getItem(`kinemera.offDuty.${ME.id}`)) || 0; } catch (e) { }
  const now = Date.now() / 1000;
  if (!since || now - since > 7 * 86400) since = now - 12 * 3600;
  const [events, care] = await Promise.all([fetch("/api/events?kind=all").then((r) => (r.ok ? r.json() : [])).catch(() => []),
    can("care_read") ? fetch("/api/care").then((r) => (r.ok ? r.json() : null)).catch(() => null) : null]);
  const real = events.filter((e) => e.ts >= since && e.detector !== "test");
  const falls = real.filter((e) => eventKind(e).tone === "crit"), alarms = real.filter((e) => eventKind(e).tone === "ok");
  const notes = ((care && care.notes) || []).filter((n) => n.ts >= since && (n.kind === "checkin" || n.kind === "note"));
  const reqs = (S.status && S.status.care && S.status.care.open_requests) || [], notices = (S.status && S.status.notices) || [];
  const others = ((S.status && S.status.care && S.status.care.on_duty) || []).filter((p) => p.id !== ME.id).map((p) => esc(firstName(p.name)));
  const row = (tone, icon, title, text, href) => `<li data-tone="${tone}"><span class="sh-icon"><svg>${use(icon)}</svg></span><span><b>${title}</b><small>${text}</small></span>${href ? `<a class="link" href="${href}">Open<svg>${use("i-chevron")}</svg></a>` : ""}</li>`;
  const rows = [
    ...falls.map((e) => row("crit", "i-fall", eventKind(e).title, `${dayLabel(e.ts)}, ${hm(e.ts)}. ${esc(eventDetail(e))}`, `#/events/${e.id}`)),
    alarms.length ? row("ok", "i-ok", `${alarms.length} false alarm${alarms.length > 1 ? "s" : ""}`, "Checked and closed, nothing to do.", "#/events") : "",
    ...reqs.map((r) => row("warn", "i-hand", `${esc(firstName(r.author))} asked for a check-in`, `${ago(r.ts)}: “${esc(r.text || "")}”`, "#/care")),
    ...notices.map((n) => row("warn", n.kind === "bed" ? "i-bed" : "i-clock", noticeTitle(n), esc(noticeText(n)), "")),
    notes.length ? row("info", "i-heart", `${notes.length} check-in${notes.length > 1 ? "s" : ""} and notes`, `Latest from ${esc(firstName(notes[0].author))}: “${esc(notes[0].text.slice(0, 80))}”`, "#/care") : "",
  ].filter(Boolean);
  $("shift-body").innerHTML = `<p class="sh-kicker">Since ${dayLabel(since).toLowerCase() === "today" ? "" : dayLabel(since) + ", "}${hm(since)} · ${span(now - since)}</p>
    <h3 id="shift-title">Welcome back, ${esc(firstName(ME.name))}</h3>
    ${rows.length ? `<ul class="sh-list">${rows.join("")}</ul>` : `<div class="sh-calm">${heatScene(true)}<p>Nothing happened while you were away.</p></div>`}
    <p class="sh-also">${others.length ? `Also on duty: ${listNames(others)}.` : "You're the only caregiver on duty, so fall alerts come straight to you."}</p>
    <div class="inv-actions"><button class="btn btn-primary" type="button" id="shift-go">Start my shift</button></div>`;
  const d = $("shift-dlg");
  d.showModal(); $("shift-go").focus();
  $("shift-go").addEventListener("click", () => d.close());
  d.querySelectorAll("a.link").forEach((a) => a.addEventListener("click", () => d.close()));
}
$("shift-dlg").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
