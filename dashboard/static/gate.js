"use strict";
const $ = (id) => document.getElementById(id);
const DATA = JSON.parse($("page-data").textContent || "{}");
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

HeatField.mount($("field"), {
  story: false,
  render: "pixels",
  layout: "fit",
  onLayout: (r) => Object.assign($("win").style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` }),
  onCaption: (c) => { $("cap-word").textContent = c.word; $("cap-detail").textContent = c.detail; },
});
if ($("hello")) { const h = new Date().getHours(); $("hello").textContent = h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; }

const OFFLINE = "Can't reach the Kinemera hub. Check it's switched on and you're on the same Wi-Fi, then try again.";
async function send(url, body) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);
  try {
    const r = await fetch(url, { method: "POST", signal: stop.signal, headers: { "Content-Type": "application/json", "X-Requested-With": "kinemera" }, body: JSON.stringify(body || {}) });
    return { ok: r.ok, status: r.status, data: await r.json().catch(() => ({})) };
  } finally { clearTimeout(timer); }
}
document.querySelectorAll(".field").forEach((f, i) => {           // hints, rules and errors are read out with their field
  const input = f.querySelector("input"); if (!input) return;
  const ids = [...f.querySelectorAll("small, .rules")].map((el, k) => (el.id = el.id || `d${i}-${k}`));
  if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
});
document.querySelectorAll(".rules").forEach((list) => {
  const input = list.closest(".field").querySelector("input");
  const check = () => {
    const v = input.value;
    list.querySelector('[data-rule="len"]').dataset.ok = v.length >= 8;
    list.querySelector('[data-rule="mix"]').dataset.ok = !!v && !/^\d+$/.test(v) && !/^\p{L}+$/u.test(v);
  };
  input.addEventListener("input", check); check();
});
function clearErrors(form) {
  form.querySelectorAll("[data-err]").forEach((e) => (e.textContent = ""));
  form.querySelectorAll(".rules.missed").forEach((e) => e.classList.remove("missed"));
  form.querySelectorAll("[aria-invalid]").forEach((e) => e.removeAttribute("aria-invalid"));
  const box = form.querySelector(".form-error"); if (box) box.textContent = "";
}
function showErrors(form, data, focus) {
  clearErrors(form);
  const box = form.querySelector(".form-error");
  if (box) box.textContent = data.error || "";
  for (const [k, msg] of Object.entries(data.errors || {})) {
    const el = form.querySelector(`[data-err="${k}"]`);
    if (el) {
      const field = el.closest(".field"), rules = field?.querySelector(".rules");
      field?.querySelector("input")?.setAttribute("aria-invalid", "true");
      if (rules && rules.querySelector('[data-ok="false"]')) rules.classList.add("missed");   // the rule it breaks turns red, instead of saying it twice
      else el.textContent = msg;
    }
    else if (box) box.textContent = msg;
  }
  const to = form.querySelector("[aria-invalid=true]") || focus || form.querySelector("input:not([type=hidden])");
  to?.focus(); if (to === focus) focus.select();
  if (!still) { form.classList.remove("shake"); void form.offsetWidth; form.classList.add("shake"); }
}
async function submitting(form, fn, focus) {
  const btn = form.querySelector("[type=submit]"), label = btn.textContent;
  btn.disabled = true; btn.setAttribute("aria-busy", "true");
  btn.innerHTML = `<i class="spin" aria-hidden="true"></i>${btn.dataset.busy || "Checking"}…`;
  let res;
  try { res = await fn(); } catch (err) { res = { ok: false, data: { error: OFFLINE } }; }
  if (!res.ok) { btn.disabled = false; btn.removeAttribute("aria-busy"); btn.textContent = label; showErrors(form, res.data, focus); }
  if (res.status === 429) { btn.dataset.label = label; holdOff(btn, 600); }    // too many wrong codes: the button waits it out, so it can't look pressable
  return res;
}
const values = (form) => Object.fromEntries(new FormData(form));
function arrive(form, word, url) {
  const btn = form.querySelector("[type=submit]");
  btn.classList.add("done"); btn.textContent = word;
  setTimeout(() => (location.href = url), still ? 0 : 450);
}

document.querySelectorAll(".pw-show").forEach((b) => b.addEventListener("click", () => {
  const i = b.previousElementSibling, show = i.type === "password";
  i.type = show ? "text" : "password"; b.textContent = show ? "Hide" : "Show";
  b.setAttribute("aria-label", show ? "Hide password" : "Show password");
}));
document.querySelectorAll("[data-signout]").forEach((b) => b.addEventListener("click", async () => {
  await send("/api/logout");
  if (b.dataset.signout === "reload") location.reload(); else location.href = "/";
}));

const loginForm = $("login-form");
const params = new URLSearchParams(location.search);
const next = /^#\/[\w/-]*$/.test(params.get("next") || "") ? params.get("next") : "";     // back to the page they were on
if (loginForm && params.has("expired")) $("expired").hidden = false;
function holdOff(btn, wait) {
  if (btn.dataset.holding) return;
  btn.dataset.holding = "1";
  const label = btn.dataset.label || btn.textContent, end = Date.now() + wait * 1000;
  btn.disabled = true;
  const tick = () => {
    const left = Math.ceil((end - Date.now()) / 1000);
    if (left <= 0) { btn.disabled = false; btn.textContent = label; delete btn.dataset.holding; return; }
    btn.textContent = `Try again in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    setTimeout(tick, 1000);
  };
  tick();
}
loginForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = values(loginForm);
  const missing = !f.username.trim() ? { username: "Enter your username." } : !f.password ? { password: "Enter your password." } : null;
  if (missing) { showErrors(loginForm, { errors: missing }); return; }          // nothing to check yet: say what's missing, by the field
  const res = await submitting(loginForm, () => send("/api/login", { username: f.username, password: f.password, remember: !!f.remember }),
                               loginForm.password);
  if (res.ok) { if (res.data.must_change) location.href = "/login"; else arrive(loginForm, "Signed in", "/app" + next); return; }
  const box = loginForm.querySelector(".form-error");
  if (res.data.wait) {                                        // locked: the button counts down, so the message doesn't repeat the time
    clearErrors(loginForm);
    box.innerHTML = `Too many wrong passwords, so this account is paused for a few minutes. <a class="text-link" href="/forgot">Reset your password</a>`;
    loginForm.password.value = "";
    holdOff(loginForm.querySelector("[type=submit]"), res.data.wait);
    box.querySelector("a").focus();
  } else if (/^Wrong username or password/.test(res.data.error || "")) {   // the usual mistake: shown under the password, which is cleared to type again
    showErrors(loginForm, { errors: { password: res.data.error } });
    loginForm.password.value = "";
  }
});

const forgotForm = $("forgot-form");
forgotForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const who = forgotForm.who.value.trim();
  const res = await submitting(forgotForm, () => send("/api/forgot", { who }));
  if (res.ok) { $("sent-to").textContent = who; forgotForm.hidden = true; $("forgot-sent").hidden = false; $("forgot-sent").querySelector("h1").focus(); }
});
const resetForm = $("reset-form");
resetForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const res = await submitting(resetForm, () => send("/api/reset", { token: resetForm.dataset.token, new: resetForm.new.value }));
  if (res.ok) arrive(resetForm, "Saved. Sign in with it", "/login");
});

const changeForm = $("change-form");
changeForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const res = await submitting(changeForm, () => send("/api/me/password", { new: changeForm.new.value }));
  if (res.ok) arrive(changeForm, "Saved", "/app");
});

const fmtSetup = (v) => { const s = v.replace(/\D/g, "").slice(0, 8); return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s; };
function codeBox(input) {
  input.addEventListener("input", () => { const end = input.selectionStart === input.value.length; input.value = fmtSetup(input.value); if (end) input.selectionStart = input.value.length; });
  input.value = fmtSetup(input.value);
}

const kitForm = $("kit-form"), setup = $("setup-form");
function toAccount(kitId, code) {
  $("kit-id").textContent = kitId;
  setup.setup_code.value = code;
  setup.querySelectorAll(".gate-foot a[href^='/start']").forEach((a) => { const u = new URL(a.href); u.searchParams.set("code", code.replace(/\D/g, "")); a.href = u.pathname + u.search; });
  kitForm.hidden = true; setup.hidden = false;
  setup.querySelector("input:not([type=hidden])").focus();
}
if (kitForm) {
  const input = kitForm.setup_code;
  codeBox(input);
  kitForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await submitting(kitForm, () => send("/api/setup/check", { setup_code: input.value }));
    if (res.ok) { const b = kitForm.querySelector("[type=submit]"); b.disabled = false; b.textContent = "Continue"; toAccount(res.data.kit_id, input.value); }
  });
  $("kit-back").addEventListener("click", () => { setup.hidden = true; kitForm.hidden = false; clearErrors(kitForm); input.select(); });
  if ("auto" in kitForm.dataset) kitForm.requestSubmit();       // opened from the QR code on the card in the box
}
setup?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const res = await submitting(setup, () => send("/api/setup", values(setup)));
  if (res.ok) arrive(setup, "Signed up", "/app#/setup");          // straight into the guided setup, one step at a time
  else if (res.data.code) { setup.hidden = true; kitForm.hidden = false; showErrors(kitForm, res.data); }
});

const findForm = $("find-form");
if (findForm) {
  const input = findForm.setup_code, box = $("found");
  codeBox(input);
  findForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    box.hidden = true;
    const res = await submitting(findForm, () => send("/api/kit/find", { setup_code: input.value }));
    if (!res.ok) return;
    clearErrors(findForm);
    const b = findForm.querySelector("[type=submit]"); b.disabled = false; b.textContent = "Continue";
    const h = res.data, centre = h.mode === "centre";
    if (h.url && h.url.startsWith("/start")) { b.disabled = true; b.textContent = "Opening sign-up…"; location.href = h.url; return; }   // a new kit on this Kinemera: straight to making the account
    const owner = h.owner ? esc(h.owner) : "";
    box.innerHTML = h.here
      ? (h.claimed
        ? `<p><b>That's the code for this hub, and it's already set up${centre ? (owner ? ` for ${owner}` : " for a care centre") : owner ? ` by ${owner}` : ""}.</b> ${centre ? "Ask the care team for an invite." : `Ask ${owner || "whoever set it up"} to invite you from their People page.`}</p><a class="btn btn-primary btn-block" href="/join">I have an invite</a>`
        : `<p><b>That's the code for this hub, and it's new.</b></p><a class="btn btn-primary btn-block" href="/start?code=${encodeURIComponent(input.value)}">Sign up</a>`)
      : (h.claimed
        ? `<p><b>Found your hub, ${esc(h.kit_id)}.</b> It's already set up, so ask whoever did it for an invite.</p><a class="btn btn-primary btn-block" href="${esc(h.url)}">Open your hub</a>`
        : `<p><b>Found your hub, ${esc(h.kit_id)}.</b> It's new and ready for you to sign up.</p><a class="btn btn-primary btn-block" href="${esc(h.url)}">Sign up on your hub</a>`);
    box.hidden = false;
    box.querySelector("a")?.focus();
  });
}

const codeForm = $("code-form"), joinForm = $("join-form");
let joinCode = "";
const fmtCode = (v) => { const s = v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8); return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s; };
function openInvite(inv) {
  joinCode = inv.code;
  const who = inv.person ? esc(inv.person) : "someone";
  const where = [inv.room, inv.place].filter(Boolean).map(esc).join(", ");
  const days = Math.max(1, Math.round((inv.expires_ts * 1000 - Date.now()) / 86400000));
  const what = inv.role === "family"
    ? (inv.mode === "home" ? "You'll be alerted the moment a fall is detected, and can say you're on your way."
                           : "You'll see how they're doing, read the care log, and be told straight away if they have a fall.")
    : inv.role === "caregiver" ? "You'll see the live view, go on duty, and respond to falls."
    : "You'll manage the centre: accounts, settings, devices and reports.";
  $("invite").innerHTML = `<p><b>${esc(inv.from || "Someone")}</b> invited you to help look after <b>${who}</b>, as ${/^[aeiou]/i.test(inv.role_name) ? "an" : "a"} ${esc(inv.role_name)}.</p>
    ${where ? `<small>${where}</small>` : ""}<small>${what}</small>
    <small class="meta">Code <span class="code">${esc(inv.code)}</span>. Works once, for ${days} more day${days > 1 ? "s" : ""}.</small>`;
  joinForm.name.value = inv.name || "";
  joinForm.relationship.value = inv.relationship || "";
  window.Picks?.sync(joinForm.relationship);
  $("join-rel").hidden = inv.role !== "family";
  $("join-phone-help").textContent = inv.role === "family"
    ? (inv.mode === "home" ? "Your phone number is shown to the rest of the family on the alert screen, so they can call you."
                           : "Your phone number lets the care team call you if something happens.")
    : "Your phone number is shown on the alert screen, so people know who to call.";
  codeForm.hidden = true; joinForm.hidden = false;
  (inv.name ? joinForm.username : joinForm.name).focus();
  if (location.pathname === "/join") history.replaceState(null, "", "/join/" + inv.code.replace("-", ""));
}
if (codeForm) {
  const input = codeForm.code;
  input.addEventListener("input", () => { const end = input.selectionStart === input.value.length; input.value = fmtCode(input.value); if (end) input.selectionStart = input.value.length; });
  codeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await submitting(codeForm, () => send("/api/join/check", { code: input.value }));
    if (res.ok) { const b = codeForm.querySelector("[type=submit]"); b.disabled = false; b.textContent = "Continue"; openInvite(res.data); }
  });
  $("other-code").addEventListener("click", () => {
    joinForm.hidden = true; codeForm.hidden = false; input.value = ""; clearErrors(codeForm); input.focus();
    history.replaceState(null, "", "/join");
  });
  joinForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await submitting(joinForm, () => send("/api/join", { code: joinCode, ...values(joinForm) }));
    if (res.ok) { arrive(joinForm, "Welcome", "/app"); return; }
    if (res.data.error && !res.data.errors) { joinForm.hidden = true; codeForm.hidden = false; showErrors(codeForm, res.data); }
  });
  if (DATA.invite) openInvite(DATA.invite);
  else if (/^Too many wrong codes/.test(codeForm.querySelector(".form-error").textContent)) {   // opened a link while this device is waiting
    const b = codeForm.querySelector("[type=submit]"); b.dataset.label = b.textContent; holdOff(b, 600);
  }
}
