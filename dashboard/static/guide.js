"use strict";
// The guided setup (#/setup), Help (#/help) and Ember, the guide character: its tips and the first-sign-in welcome.
// Loaded after app.js, and uses its helpers. Ember is for learning, so it never shows while an alert is open.

const MEDIA = "/static/media/setup/";
const clipUrl = (c) => `${MEDIA}clips/setup-${c}.mp4`, posterUrl = (c) => `${MEDIA}posters/setup-${c}.jpg`;
const FRIDGE = `${MEDIA}kinemera-when-the-alarm-goes-off.pdf`, QUICK = `${MEDIA}kinemera-home-quick-start.pdf`;
const ALERT_LOOKS = ["verifying", "confirmed", "responding", "news"];
const alertOpen = () => ALERT_LOOKS.includes(document.body.dataset.alert) || !$("sheet").hidden;

// ---------------------------------------------------------------- Ember

const ember = {
  img(mood, w = 56) { return `<span class="ember-art" aria-hidden="true"><img src="${EMBER_URL(mood)}" alt="" width="${w}" height="${Math.round(w * 1.06)}" data-mood="${mood}"></span>`; },
  mood(el, mood) { const i = el && el.querySelector("img"); if (i && i.dataset.mood !== mood) { i.src = EMBER_URL(mood); i.dataset.mood = mood; } },
  hop(el) { if (!el || reduceMotion) return; el.classList.remove("hop"); void el.offsetWidth; el.classList.add("hop"); },
};
setInterval(() => {                       // a blink every few seconds, on whichever Ember is on screen
  if (reduceMotion || document.hidden) return;
  document.querySelectorAll(".ember-art img").forEach((i) => {
    if (!i.offsetParent || !i.dataset.mood || i.dataset.mood === "happy" || i.dataset.mood === "blink") return;
    const back = i.dataset.mood;
    i.src = EMBER_URL("blink"); i.dataset.mood = "blink";
    setTimeout(() => { if (i.dataset.mood === "blink") { i.src = EMBER_URL(back); i.dataset.mood = back; } }, 170);
  });
}, 4200);
["open", "happy", "blink", "look-right"].forEach((m) => { const i = new Image(); i.src = EMBER_URL(m); });   // no flicker when the mood changes

// ---------------------------------------------------------------- the guided setup

const SU = { p: null, step: null, check: null, since: 0, poll: null, ok: false, sweep: null, borrowed: [], escTimer: null, sosTimer: null, finished: false };
const FIX_AFTER = 30;              // seconds without success before the fix and "Skip for now" show: a check never blocks forever
const SKIP_NOW = { zones: "No bed or sofa in view", family: "Skip for now", caregivers: "Skip for now", emergency: "Skip for now" };
const LIVE_KIND = { sensor: "heat", aim: "heat", motion: "motion", zones: "zones", emergency: "sos", family: "invite", caregivers: "invite", escalation: "escalation", test: "test" };

async function enterSetup() {
  const p = await fetch("/api/guide/setup").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!p) { $("su-screen").innerHTML = `<p class="su-error">The setup couldn't load. Check the connection, then try again.</p>`; return; }
  SU.p = p; G.setup = p;
  if (p.finished) showFinish(false); else showStep(p.at);
}
function setupProgress(p) { SU.p = p; }

function borrow(el, into) {         // the real zone drawing and invite sheet, shown inside the step, and put back after
  SU.borrowed.push({ el, parent: el.parentNode, next: el.nextSibling });
  into.append(el);
}
function giveBack() {
  SU.returning = true;
  for (const b of SU.borrowed.reverse()) {
    if (b.el.tagName === "DIALOG" && b.el.open) b.el.close();
    b.parent.insertBefore(b.el, b.next);
  }
  SU.borrowed = []; SU.returning = false;
}
function stopStep() {
  clearInterval(SU.poll); SU.poll = null;
  SU.sweep = null;
  giveBack();
  const v = $("su-video"); if (v) v.pause();
}

function showStep(key) {
  stopStep();
  const p = SU.p, steps = p.steps, i = steps.indexOf(key), s = SETUP_STEPS[key], kind = LIVE_KIND[key];
  SU.step = key; SU.ok = false; SU.check = null; SU.since = Date.now(); SU.finished = false;
  document.body.dataset.suStep = key;
  $("su-count").textContent = `Step ${i + 1} of ${steps.length}`;
  $("su-bar").style.width = `${((i + (p.done.includes(key) ? 1 : 0)) / steps.length) * 100}%`;
  $("su-foot").hidden = false; $("su-later").hidden = false;
  $("su-back").disabled = i === 0;
  $("su-skip").hidden = !SKIP_NOW[key];
  $("su-skip").textContent = SKIP_NOW[key] || "Skip for now";
  const media = s.clip ? `<video id="su-video" muted loop playsinline preload="auto" ${reduceMotion ? "" : "autoplay"} poster="${posterUrl(s.clip)}"><source src="${clipUrl(s.clip)}" type="video/mp4"></video>
      <div class="su-media-ctl"><button class="su-round" type="button" id="su-pause" aria-label="${reduceMotion ? "Play the video" : "Pause the video"}"><svg>${use(reduceMotion ? "i-play" : "i-stop")}</svg></button>
      <button class="su-round" type="button" id="su-sound" aria-pressed="false" aria-label="Hear the narration"><svg>${use("i-volume-x")}</svg></button></div>`
    : `<div class="su-chain">${chainHTML()}</div>`;
  $("su-screen").innerHTML = `<div class="su-step" data-step="${key}">
      <div class="su-media">${media}</div>
      <div class="su-main">
        <h2 id="su-title" tabindex="-1">${esc(s.title)}</h2>
        <p class="su-text">${s.text()}</p>
        ${s.clip ? `<p class="su-whole"><a class="link" href="#/help">Watch the whole setup video</a> (1:53). Your place here is saved.</p>` : ""}
        <div class="su-check" id="su-check" data-ok="false">
          ${kind ? `<div class="su-live" id="su-live" data-kind="${kind}">${liveHTML(kind)}</div>` : ""}
          <div class="su-say">
            ${ember.img("look-right", 44).replace("ember-art", "ember-art su-ember")}
            <p><b id="su-say" aria-live="polite">Checking…</b><em class="su-sim" id="su-sim" hidden>Test data</em></p>
            <span class="su-tick" aria-hidden="true"><svg>${use("i-ok")}</svg></span>
          </div>
          <p class="su-fix" id="su-fix" hidden></p>
        </div>
      </div>
    </div>`;
  wireMedia();
  wireLive(kind);
  setNext(p.done.includes(key));
  runCheck();
  if (!["box", "hub", "card"].includes(key)) SU.poll = setInterval(runCheck, 1200);
  requestAnimationFrame(() => { resizeCanvases(); $("su-title")?.focus({ preventScroll: true }); });
  scrollTo(0, 0);
}

function liveHTML(kind) {
  if (kind === "heat") return `<div class="su-heat"><canvas id="su-heat" aria-label="What the thermal sensor sees right now"></canvas><p class="su-heat-empty" id="su-heat-empty" hidden>Waiting for the thermal sensor</p></div>`;
  if (kind === "motion") return `<div class="su-motion"><canvas class="strip-canvas" id="su-motion" aria-label="Movement the motion sensor feels, over the last 12 seconds"></canvas><span class="su-axis"><span>12 s ago</span><span>now</span></span></div>`;
  if (kind === "sos") return `<form class="settings su-sos" id="su-sos" novalidate>
      <label class="field"><span>Emergency number</span><input name="emergency_number" maxlength="20" inputmode="tel" autocomplete="off" placeholder="Type the number" data-picks="999|112"><small class="err" data-err="emergency_number"></small></label>
      <label class="field"><span>Where to send help</span><textarea name="address" rows="2" maxlength="200" autocomplete="off" placeholder="${HOME ? "e.g. 12 Jalan Mawar, Taman Melati. Gate code 4471" : "e.g. Sunrise Care Home, Jalan 5. Room 12, first floor"}"></textarea><small>The address, which floor, and how to get in.</small><small class="err" data-err="address"></small></label>
      <label class="field"><span>Health information <em>optional</em></span><textarea name="medical_info" rows="3" maxlength="600" autocomplete="off" placeholder="e.g. Takes warfarin. Allergic to penicillin." data-picks-add="Diabetic|High blood pressure|Heart condition|Takes blood thinners|Dementia|Uses a walking aid|Hard of hearing"></textarea><small>Tap what applies, then add medicines and allergies.</small><small class="err" data-err="medical_info"></small></label>
      <label class="field"><span>Doctor or clinic <em>optional</em></span><input name="doctor" maxlength="120" autocomplete="off" placeholder="e.g. Dr Lim, Klinik Melati, 03-1234 5678"><small class="err" data-err="doctor"></small></label>
      <span class="save-state" id="su-sos-state" role="status"></span>
    </form>`;
  if (kind === "escalation") return `<div class="su-esc field"><span id="lbl-su-esc">Alert every caregiver if no one responds within</span>
      <div class="range-row"><input type="range" id="su-esc" min="30" max="900" step="30" aria-labelledby="lbl-su-esc"><output id="su-esc-out"></output></div>
      <small>Shorter means help comes sooner. Longer gives the caregiver on duty time to finish what they're doing.</small></div>`;
  if (kind === "test") return `<div class="su-test"><button class="btn btn-primary" type="button" id="su-test-send"><svg>${use("i-flask")}</svg>Send a test alert</button>
      <div class="su-alert" id="su-alert" hidden></div></div>`;
  return "";
}

function chainHTML() {
  const sec = (S.settings && S.settings.escalate_after_sec) || 120;
  return `<ol class="chain" aria-label="Who is alerted after a fall">
    <li><b>Fall confirmed</b><span>Still down when the countdown ends</span></li>
    <li><b>Caregivers on duty</b><span>Alerted straight away</span></li>
    <li><b>Every caregiver</b><span id="su-chain-all">If no one responds in ${minSec(sec)}</span></li>
    <li><b>Family</b><span>Told once a caregiver has checked</span></li></ol>`;
}

function wireMedia() {
  const v = $("su-video"); if (!v) return;
  $("su-pause").addEventListener("click", () => {
    if (v.paused) v.play().catch(() => {}); else v.pause();
  });
  const sync = () => {
    $("su-pause").innerHTML = `<svg>${use(v.paused ? "i-play" : "i-stop")}</svg>`;
    $("su-pause").setAttribute("aria-label", v.paused ? "Play the video" : "Pause the video");
  };
  v.addEventListener("play", sync); v.addEventListener("pause", sync);
  $("su-sound").addEventListener("click", () => {
    v.muted = !v.muted;
    if (!v.muted) { v.currentTime = 0; v.play().catch(() => {}); }
    $("su-sound").setAttribute("aria-pressed", String(!v.muted));
    $("su-sound").setAttribute("aria-label", v.muted ? "Hear the narration" : "Turn the narration off");
    $("su-sound").innerHTML = `<svg>${use(v.muted ? "i-volume-x" : "i-volume")}</svg>`;
  });
}

function wireLive(kind) {
  const live = $("su-live");
  if (kind === "motion") { SU.sweep = new Sweep($("su-motion"), ["trace"], { minRange: 2 }); ro.observe($("su-motion")); }
  if (kind === "zones") { Z.key = null; borrow($("dev-zones"), live); renderZones(); }
  if (kind === "invite") {
    borrow($("invite-dlg"), live);
    openInline();
  }
  if (kind === "sos") wireSos();
  if (kind === "escalation") {
    const r = $("su-esc");
    r.value = (S.settings && S.settings.escalate_after_sec) || 120; fillRange(r);
    const show = () => { $("su-esc-out").textContent = minSec(Number(r.value)); const c = $("su-chain-all"); if (c) c.textContent = `If no one responds in ${minSec(Number(r.value))}`; };
    show();
    r.addEventListener("input", () => {
      show(); clearTimeout(SU.escTimer);
      SU.escTimer = setTimeout(() => post("/api/settings", { escalate_after_sec: Number(r.value) }).then((st) => (S.settings = st)).catch((e) => toast(e.message, "err")), 300);
    });
  }
  if (kind === "test") {
    $("su-test-send").addEventListener("click", () => {
      if (!S.status || S.status.connected === false) { toast("Connect your Kinemera hub first. A test alert goes through it.", "info"); return; }
      socket.emit("simulate_fall"); toast("Test alert started");
    });
    renderTestAlert();
  }
}

function openInline() {              // the invite sheet, open in the page instead of over it
  const dlg = $("invite-dlg");
  if (!dlg.open) dlg.show();
  openInviteDlg();
  if (SU.step === "caregivers") {
    const r = invf.querySelector('[name=role][value="caregiver"]');
    if (r) { r.checked = true; $("inv-rel").hidden = true; }
    $("inv-title").textContent = "Invite a caregiver";
  }
}
$("invite-dlg").addEventListener("close", () => {          // Done or the close button: back to a fresh invite, never an empty step
  if (SU.returning || !SU.borrowed.some((b) => b.el.id === "invite-dlg")) return;
  setTimeout(openInline, 0);
});

function wireSos() {
  const f = $("su-sos");
  f.querySelectorAll("[data-picks], [data-picks-add]").forEach((x) => Picks.mount(x));
  fetch("/api/settings").then((r) => r.json()).then((st) => {
    ["emergency_number", "address", "medical_info", "doctor"].forEach((k) => (f[k].value = st[k] || ""));
    Picks.sync(f.emergency_number);
  }).catch(() => {});
  const save = async () => {
    f.querySelectorAll("[data-err]").forEach((x) => (x.textContent = ""));
    $("su-sos-state").textContent = "Saving…"; $("su-sos-state").dataset.s = "busy";
    try {
      S.settings = await post("/api/settings", Object.fromEntries(["emergency_number", "address", "medical_info", "doctor"].map((k) => [k, f[k].value])));
      $("su-sos-state").textContent = "Saved"; $("su-sos-state").dataset.s = "ok";
      loadEmergency(); runCheck();
    } catch (err) {
      for (const [k, msg] of Object.entries(err.errors || {})) { const el = f.querySelector(`[data-err=${k}]`); if (el) el.textContent = msg; }
      $("su-sos-state").textContent = err.errors ? "Not saved. Fix the field marked in red." : err.message; $("su-sos-state").dataset.s = "bad";
    }
  };
  f.addEventListener("input", () => { clearTimeout(SU.sosTimer); $("su-sos-state").textContent = ""; SU.sosTimer = setTimeout(save, 700); });
  f.addEventListener("submit", (e) => { e.preventDefault(); clearTimeout(SU.sosTimer); save(); });
}

function renderTestAlert() {           // the test alert as it happens, with the same buttons as Home
  const box = $("su-alert"); if (!box || !S.status) return;
  const state = currentState(), e = pendingOutcome(S.status);
  const show = OPEN_ALERT.includes(state) || !!e;
  box.hidden = !show;
  $("su-test-send").hidden = show;
  if (!show) return;
  const d = describe(state);
  const html = `<p class="su-alert-kicker">${esc(d.kicker)}</p><b>${esc(d.title)}</b>${d.count ? `<span class="su-alert-count">${esc(d.count.num)} ${esc(d.count.label)}</span>` : ""}
    <p>${d.detail}</p>${d.actions ? `<div class="btn-row">${d.actions}</div>` : ""}`;
  if (box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; }
  box.dataset.state = state;
}

async function runCheck() {
  const key = SU.step; if (!key || S.view !== "setup") return;
  const c = await fetch(`/api/guide/check/${key}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!c || key !== SU.step) return;
  applyCheck(c);
}
function applyCheck(c) {
  const key = SU.step, was = SU.ok, box = $("su-check");
  SU.check = c; SU.ok = !!c.ok;
  box.dataset.ok = c.ok;
  $("su-say").textContent = c.say || "";
  $("su-sim").hidden = !c.sim;
  const late = (Date.now() - SU.since) / 1000 > FIX_AFTER;
  $("su-fix").hidden = c.ok || !late || !c.fix;
  if (!$("su-fix").hidden) $("su-fix").textContent = c.fix;
  if (!c.ok && late) $("su-skip").hidden = false;
  const em = box.querySelector(".su-ember");
  ember.mood(em, c.ok ? "happy" : "look-right");
  if (c.ok && !was) {
    ember.hop(em);
    if (!SU.p.done.includes(key) && key !== "escalation") post("/api/guide/setup", { done: key }).then((p) => { SU.p = p; G.setup = p; }).catch(() => {});
  }
  setNext(c.ok || SU.p.done.includes(key));
  const send = $("su-test-send");                 // once it's worked, sending another is the quiet option
  if (send) { send.classList.toggle("btn-primary", !c.ok); send.classList.toggle("btn-quiet", c.ok); send.lastChild.textContent = c.ok ? "Send another" : "Send a test alert"; }
}
function setNext(on) {
  $("su-next").disabled = !on;
  const last = SU.p.steps.indexOf(SU.step) === SU.p.steps.length - 1;
  $("su-next").textContent = last ? "Finish" : "Next";
}

async function goStep(key) {
  if (!key) return showFinish(true);
  showStep(key);
  post("/api/guide/setup", { go: key }).then((p) => { SU.p = p; G.setup = p; }).catch(() => {});
}
$("su-next").addEventListener("click", async () => {
  const steps = SU.p.steps, key = SU.step;
  if (key === "escalation" && !SU.p.done.includes(key)) {
    clearTimeout(SU.escTimer);
    await post("/api/settings", { escalate_after_sec: Number($("su-esc").value) }).then((st) => (S.settings = st)).catch(() => {});
    SU.p = await post("/api/guide/setup", { done: key }).catch(() => SU.p);
  }
  goStep(steps[steps.indexOf(key) + 1]);
});
$("su-back").addEventListener("click", () => { const steps = SU.p.steps, i = steps.indexOf(SU.step); if (SU.finished) return goStep(steps[steps.length - 1]); if (i > 0) goStep(steps[i - 1]); });
$("su-skip").addEventListener("click", async () => {
  const steps = SU.p.steps, key = SU.step;
  SU.p = await post("/api/guide/setup", { skip: key }).catch(() => SU.p);
  G.setup = SU.p;
  goStep(steps[steps.indexOf(key) + 1]);
});
$("su-later").addEventListener("click", () => {
  location.hash = "#/monitor";
  toast("Saved. Carry on from Home, or from Help, whenever you like.", "info");
});

async function showFinish(mark) {
  stopStep();
  SU.step = null; SU.finished = true;
  document.body.dataset.suStep = "done";
  if (mark) { const p = await post("/api/guide/setup", { finish: true }).catch(() => null); if (p) { SU.p = p; G.setup = p; } }
  const p = SU.p, left = p.steps.filter((k) => !p.done.includes(k)), name = who();
  $("su-count").textContent = "All steps";
  $("su-bar").style.width = "100%";
  $("su-foot").hidden = true; $("su-later").hidden = true;
  $("su-screen").innerHTML = `<div class="su-step su-finish">
      <div class="su-media"><video id="su-video" muted loop playsinline preload="auto" ${reduceMotion ? "" : "autoplay"} poster="${posterUrl("outro")}"><source src="${clipUrl("outro")}" type="video/mp4"></video>
        <div class="su-media-ctl"><button class="su-round" type="button" id="su-pause" aria-label="Pause the video"><svg>${use("i-stop")}</svg></button>
        <button class="su-round" type="button" id="su-sound" aria-pressed="false" aria-label="Hear the narration"><svg>${use("i-volume-x")}</svg></button></div></div>
      <div class="su-main">
        ${ember.img("happy", 72).replace("ember-art", "ember-art su-ember su-ember-big")}
        <h2 id="su-title" tabindex="-1">You're all set</h2>
        <p class="su-text">Kinemera is now looking after ${name ? esc(name) : "them"}. If they fall and don't get up, ${HOME ? "everyone you invited is alerted at once" : "the caregivers on duty are alerted straight away"}.</p>
        ${left.length ? `<p class="su-left">Still to do: ${esc(listNames(left.map((k) => SETUP_STEPS[k].title.toLowerCase())))}. ${left.length > 1 ? "They're" : "It's"} waiting on Home whenever you're ready.</p>` : ""}
        <div class="su-fridge">
          <p><b>Print the fridge sheet.</b> It says what to do when the alarm goes off. Put it where everyone will see it.</p>
          <a class="btn btn-quiet" href="${FRIDGE}" target="_blank" rel="noopener"><svg>${use("i-file")}</svg>Print the fridge sheet</a>
        </div>
        <div class="btn-row su-finish-btns"><button class="btn btn-primary" type="button" id="su-home">Go to Home</button>${left.length ? `<button class="btn btn-quiet" type="button" id="su-again">Back to the steps</button>` : ""}</div>
      </div>
    </div>`;
  wireMedia();
  ember.hop($("su-screen").querySelector(".su-ember"));
  $("su-home").addEventListener("click", () => (location.hash = "#/monitor"));
  $("su-again")?.addEventListener("click", async () => {
    const p2 = await post("/api/guide/setup", { reopen: true, go: left[0] }).catch(() => null);
    if (p2) { SU.p = p2; G.setup = p2; }
    showStep(left[0]);
  });
  requestAnimationFrame(() => $("su-title")?.focus({ preventScroll: true }));
  renderGuide();
}

function drawSetup(live) {
  if (SU.step === "sensor" || SU.step === "aim") {
    const cv = $("su-heat"); if (!cv) return;
    drawScope(cv, live, { overlay: true, compact: true });
    if (SU.step === "aim") drawAim(cv, live);
  }
  if (SU.step === "zones") drawScope($("zone-canvas"), live, { overlay: false, zones: zonesNow(), draft: Z.draft });
}
function drawAim(cv, m) {              // the outline of their body, and the edge it's cut off at
  if (!m || !m.features || !m.features.present || !m.features.bbox) return;
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height, k = W / (cv.clientWidth || W);
  const [rows, cols] = dims(m), aspect = cols / rows, fw = Math.min(W, H * aspect), fh = fw / aspect, ox = (W - fw) / 2, oy = (H - fh) / 2;
  const sx = fw / COLS, sy = fh / ROWS, [r, c, h, w] = m.features.bbox;
  ctx.strokeStyle = "rgba(255,255,255,.75)"; ctx.lineWidth = 1.5 * k; ctx.setLineDash([5 * k, 4 * k]);
  ctx.strokeRect(ox + c * sx, oy + r * sy, w * sx, h * sy); ctx.setLineDash([]);
  ctx.fillStyle = "#F2B544";
  if (r <= 0) ctx.fillRect(ox, oy, fw, 4 * k);
  if (r + h >= ROWS) ctx.fillRect(ox, oy + fh - 4 * k, fw, 4 * k);
}
function setupFrame() { if (SU.sweep) SU.sweep.draw(); }
socket.on("imu", (m) => { if (SU.sweep && m.acc) SU.sweep.push(m.acc.t, m.acc.dyn); });

function setupStatus() {
  if (!SU.step) return;
  const th = S.status && S.status.sensors.thermal;
  if ($("su-heat-empty")) $("su-heat-empty").hidden = !!(th && th.ok);
  if (SU.step === "zones") renderZones();
  if (SU.step === "test") renderTestAlert();
}

// ---------------------------------------------------------------- Help

const HELP_CLIPS = [["intro", "Before you start"], ["00-box", "What's in the box"], ["01-hub", "Plug in the hub"], ["02-scan", "Scan the setup card"],
  ["03-mount", "Put up the thermal sensor"], ["04-aim", "Check what it sees"], ["05-motion", "Clip on the motion sensor"], ["06-zones", "Mark the bed and sofa"],
  ["07-details", "Add the emergency details"], ["08-invite", "Invite the family"], ["09-test", "Send a test alert"], ["outro", "You're all set"]];

function helpAnswers() {
  const staff = ROLE === "admin" || ROLE === "caregiver", cg = ROLE === "caregiver", fam = !HOME && ROLE === "family";
  const name = who() ? esc(who()) : "them";
  const a = [
    ["The heat view", "The picture of the room in warm colours. It comes from the thermal sensor, which only sees warmth: a person shows as a bright shape, with no face and no detail. It can't take photos, and nothing that could identify anyone is kept."],
    ["Fall check and fall alert", HOME
      ? "A fall check starts when Kinemera notices what might be a fall. It waits a few seconds for them to get back up, and if they do, nobody is disturbed. If they don't, it becomes a fall alert, and everyone in the family is alerted at once."
      : fam ? "A fall check starts when Kinemera notices what might be a fall, and waits a few seconds for them to get back up. If they don't, it becomes a fall alert for the care team, who go and check. You're told straight away if it was a real fall."
      : "A fall check starts when Kinemera notices what might be a fall, and waits a few seconds for them to get back up. If they don't, it becomes a fall alert: the caregivers on duty are alerted first, then every caregiver if no one answers in time."],
    !HOME && ["On duty", cg ? "While you're on duty, fall alerts come to you first. Switch it on in your account menu when your shift starts, and off when you leave. If no one on duty answers in time, every caregiver is alerted."
      : ROLE === "admin" ? "Caregivers switch on duty when their shift starts, and fall alerts go to them first. If nobody is on duty, every caregiver is alerted straight away."
      : `The caregivers looking after ${name} right now. A fall alert goes to them first.`],
    ["Wellbeing notices", `Gentle alerts for things that aren't a fall: no movement for a few hours during the day, or out of bed for a long time at night. ${fam ? "The care team gets them and looks in." : "They go to the same people as a fall alert, without the alarm."}`],
    ["Real fall and False alarm", fam ? "What the caregiver found when they checked. If it was a real fall, you're told straight away. A false alarm is only noted in the care log."
      : ROLE === "admin" ? "What the caregiver who responded found. Real fall means they did fall. False alarm means they were fine, for example they sat down quickly. It's kept with each event, for your reports."
      : "After you've checked on them, say what you found. Real fall means they did fall. False alarm means they were fine, for example they sat down quickly. Your answer is kept with the event."],
    ["Test data", `When a sensor isn't connected yet, Kinemera can show test readings, so you can see how it works. Test readings never count as a connected sensor, and a real fall can't be felt or seen with them. ${staff || can("devices") ? "Connect the real sensor on the Devices page." : "Ask whoever set Kinemera up to connect the real sensor."}`],
  ].filter(Boolean);
  return a;
}

function renderHelp() {
  const v = $("view-help"), setupLine = can("configure") && G.setup
    ? (G.setup.finished && G.setup.steps.every((k) => G.setup.done.includes(k)) ? "Every step is done. Go through it again any time, for example after moving the sensor."
      : `${G.setup.done.length} of ${G.setup.steps.length} steps done. Carry on where you left off.`) : "";
  v.innerHTML = `<header class="view-head"><div><h2 id="h-help">Help</h2><p>Short videos, guides to print, and what the words on screen mean.</p></div></header>
    <div class="help-hello">${ember.img("open", 48)}<p>I'm Ember. The first time you open a page, I point out the most important thing on it. Everything I show you is here too.</p></div>
    <div class="help-grid">
      <section class="help-video spot" aria-labelledby="h-video">
        <h3 id="h-video">Setting up a kit</h3>
        <div class="help-player"><video id="help-video" controls playsinline preload="none" poster="${posterUrl("intro")}"><source src="${MEDIA}kinemera-home-setup.mp4" type="video/mp4"></video></div>
        <p class="help-now" id="help-now">The whole setup, 1:53. Narrated, with captions in the picture.</p>
        <ol class="help-clips" aria-label="Jump to a step">
          <li><button type="button" data-clip="all" aria-pressed="true"><img src="${posterUrl("intro")}" alt="" loading="lazy"><span>The whole setup<small>1:53</small></span></button></li>
          ${HELP_CLIPS.map(([c, t]) => `<li><button type="button" data-clip="${c}" aria-pressed="false"><img src="${posterUrl(c)}" alt="" loading="lazy"><span>${esc(t)}</span></button></li>`).join("")}
        </ol>
      </section>
      <aside class="help-side">
        <section class="help-card spot" aria-labelledby="h-print">
          <h3 id="h-print">To print</h3>
          <a class="help-doc" href="${QUICK}" target="_blank" rel="noopener"><svg>${use("i-file")}</svg><span><b>Quick-start guide</b><small>Three pages, PDF</small></span></a>
          <a class="help-doc" href="${FRIDGE}" target="_blank" rel="noopener"><svg>${use("i-file")}</svg><span><b>When the alarm goes off</b><small>One page for the fridge, PDF</small></span></a>
        </section>
        ${can("configure") ? `<section class="help-card spot" aria-labelledby="h-setup"><h3 id="h-setup">Guided setup</h3><p>${setupLine || "One step at a time, checked with your own sensors."}</p>
          <button class="btn btn-quiet" type="button" id="help-setup"><svg>${use("i-list")}</svg>Open the guided setup</button></section>` : ""}
        <section class="help-card spot" aria-labelledby="h-tips"><h3 id="h-tips">Tips from Ember</h3><p id="help-tips-state">${EM.on === false ? "Tips are off." : "Tips are on. Each one shows once, the first time you open a page."}</p>
          <button class="btn btn-quiet" type="button" id="help-tips">Show tips again</button></section>
      </aside>
    </div>
    <section class="help-faq" aria-labelledby="h-faq">
      <h3 id="h-faq">What does this mean?</h3>
      ${helpAnswers().map(([q, t]) => `<details class="help-q"><summary>${esc(q)}<svg>${use("i-chevron")}</svg></summary><p>${t}</p></details>`).join("")}
    </section>`;
  const vid = $("help-video");
  v.querySelector(".help-clips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-clip]"); if (!b) return;
    const c = b.dataset.clip, all = c === "all";
    v.querySelectorAll("[data-clip]").forEach((x) => x.setAttribute("aria-pressed", x === b));
    vid.poster = posterUrl(all ? "intro" : c);
    vid.src = all ? `${MEDIA}kinemera-home-setup.mp4` : clipUrl(c);
    $("help-now").textContent = all ? "The whole setup, 1:53. Narrated, with captions in the picture." : `${b.textContent.trim()}. One short step, narrated.`;
    vid.play().catch(() => {});
    vid.scrollIntoView({ block: "nearest", behavior: reduceMotion ? "auto" : "smooth" });
  });
  $("help-setup")?.addEventListener("click", () => openSetup());
  $("help-tips").addEventListener("click", async () => {
    await setTips(true);
    $("help-tips-state").textContent = "Tips are back on. I'll point things out again as you go.";
  });
}

// ---------------------------------------------------------------- tips and the welcome

const EM = { on: null, tip: null, target: null, asked: "", welcomed: false };
async function setTips(on) {
  const r = await post("/api/guide/tip", { tips: on }).catch((e) => { toast(e.message, "err"); return null; });
  if (!r) return;
  EM.on = r.tips_on; $("tips-on").checked = EM.on;
  if (!on) hideTip();
}
$("tips-on").addEventListener("change", (e) => setTips(e.target.checked).then(() => toast(e.target.checked ? "Tips are on" : "Tips are off. Turn them back on here, or from Help.")));

async function emberTip(view) {
  if (alertOpen() || view === "setup" || view === "help") return;
  EM.asked = view;
  const r = await fetch(`/api/guide/tip?page=${encodeURIComponent(view)}`).then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (!r || EM.asked !== view || S.view !== view) return;
  EM.on = r.tips_on; $("tips-on").checked = !!EM.on;
  if (r.paused || alertOpen()) return;
  if (r.welcome && !EM.welcomed) return showWelcome(r.welcome);
  if (r.tip) setTimeout(() => { if (S.view === view) showTip(r.tip); }, 600);      // after the page has settled
}

function showTip(t) {
  if (alertOpen() || S.view === "setup" || document.querySelector("dialog[open]")) return;
  const target = [...document.querySelectorAll(t.at)].find((x) => x.offsetParent && x.closest(".view") === $(`view-${S.view}`)) || null;
  if (!target) return;
  hideTip();
  EM.tip = t; EM.target = target;
  target.setAttribute("data-ember-at", "");
  $("ember-tip-text").textContent = t.text;
  $("ember-tip").hidden = false;
  placeTip();
  ember.hop($("ember-tip").querySelector(".ember-art"));
}
function placeTip() {
  const box = $("ember-tip"), t = EM.target;
  if (box.hidden || !t) return;
  const r = t.getBoundingClientRect(), bw = box.offsetWidth, bh = box.offsetHeight, gap = 12;
  const below = r.bottom + gap + bh < innerHeight - 80 || r.top < bh + gap + 70;
  const top = (below ? r.bottom + gap : r.top - gap - bh) + scrollY;
  const left = Math.max(16, Math.min(innerWidth - bw - 16, r.left + Math.min(24, r.width / 2) - 22)) + scrollX;
  box.style.top = `${Math.round(top)}px`; box.style.left = `${Math.round(left)}px`;
  box.dataset.side = below ? "below" : "above";
  box.style.setProperty("--ax", `${Math.round(Math.max(18, Math.min(bw - 18, r.left + Math.min(24, r.width / 2) - (left - scrollX))))}px`);
}
addEventListener("resize", placeTip);
function hideTip() {
  $("ember-tip").hidden = true;
  EM.target?.removeAttribute("data-ember-at");
  EM.target = null;
}
$("ember-tip-ok").addEventListener("click", () => {
  const t = EM.tip; hideTip(); EM.tip = null;
  if (t) post("/api/guide/tip", { seen: t.key }).catch(() => {});
});
$("ember-tip-off").addEventListener("click", () => { EM.tip = null; setTips(false).then(() => toast("Tips are off. Turn them back on from Help.", "info")); });

function showWelcome(cards) {
  const d = $("welcome-dlg");
  if (d.open || alertOpen()) return;
  EM.welcomed = true;
  $("welcome-body").innerHTML = `${ember.img("happy", 56)}
    <h3 id="welcome-title">Welcome, ${esc(firstName(ME.name) || "there")}</h3>
    <p class="muted">I'm Ember. Here's what you'll see and do here.</p>
    <ol class="welcome-cards">${cards.map((c, i) => `<li><span class="g-dot" aria-hidden="true">${i + 1}</span><span><b>${esc(c.title)}</b>${esc(c.text)}</span></li>`).join("")}</ol>
    <button class="btn btn-primary btn-block" type="button" id="welcome-go">Got it</button>
    <p class="welcome-foot">You'll find all of this again under Help, in your account menu.</p>`;
  d.returnValue = "";
  d.showModal();
  ember.hop(d.querySelector(".ember-art"));
  $("welcome-go").focus();
  $("welcome-go").addEventListener("click", () => d.close());
}
$("welcome-dlg").addEventListener("close", (e) => {
  if (e.target.returnValue === "alert") return;          // put away for an alert: shown again afterwards
  post("/api/guide/tip", { welcomed: true }).catch(() => {});
  setTimeout(() => emberTip(S.view), 300);
});

socket.on("status", () => {
  if (alertOpen()) {                    // Ember steps aside the moment an alert opens
    hideTip();
    if ($("welcome-dlg").open) { EM.welcomed = false; $("welcome-dlg").close("alert"); }
  }
  if (S.view === "setup") setupStatus();
});

// ---------------------------------------------------------------- views

function onView(v) {
  hideTip();
  if (v !== "setup") { stopStep(); SU.step = null; delete document.body.dataset.suStep; }
  if (v === "setup") enterSetup();
  if (v === "help") { renderHelp(); if (can("configure") && !G.setup) loadGuide().then(() => S.view === "help" && renderHelp()); }
  emberTip(v);
}
onView(S.view);
