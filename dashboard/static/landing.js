"use strict";
(function () {
  const $ = (id) => document.getElementById(id);
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const ease = (t) => 1 - (1 - t) ** 3;
  const once = (els, fn, threshold = .3) => {
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); fn(e.target); } }), { threshold });
    els.forEach((el) => io.observe(el));
  };
  const onScroll = [];
  let ticking = false;
  const runScroll = () => { ticking = false; onScroll.forEach((f) => f()); };
  addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(runScroll); } }, { passive: true });
  addEventListener("resize", () => requestAnimationFrame(runScroll));
  const progress = (el, start = 1, end = 0) => {          // 0 when el's top is at start*vh, 1 when it reaches end*vh
    const r = el.getBoundingClientRect(), vh = innerHeight;
    return clamp((start * vh - r.top) / ((start - end) * vh));
  };

  const nav = $("nav");
  const bands = [...document.querySelectorAll(".band-dark, [data-on]")].filter((el) => el !== nav);
  onScroll.push(() => {
    const y = 40;
    const under = bands.find((el) => { const r = el.getBoundingClientRect(); return r.top <= y && r.bottom > y; });
    nav.dataset.on = under && under.classList.contains("band-dark") ? "dark" : "light";
    nav.classList.toggle("scrolled", scrollY > 8);
  });

  const track = $("story-track"), stage = $("stage"), roomCv = $("room"), rctx = roomCv.getContext("2d");
  const frameView = $("frame-view"), frameChip = $("frame-chip"), notify = $("notify"), wire = $("wire"), wirePath = $("wire-path"), wireDot = $("wire-dot");
  const tag = $("person-tag"), finderLabel = $("finder-label"), beats = [...$("minute-track").children], ticks = [...document.querySelectorAll(".minute-rail span")];
  const heroCopy = document.querySelector("#intro .hero-copy"), minuteCopy = document.querySelector("#minute .minute-copy");
  const stageQuery = matchMedia("(prefers-reduced-motion: no-preference) and (min-height: 560px)");
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  const lerp = (a, b, t) => a + (b - a) * t;
  const VIEW = HeatRoom.VIEW, FALL_AT = 17, IMPACT = .195;
  let staged = false, SW = 0, SH = 0, sdpr = 1, frameR = null, hero0 = null, sVisible = true, dirty = true, lastDraw = 0, torch = null, cssShown = {}, lastS = 0, domShown = {};
  const vars = (o) => { for (const k in o) { const v = o[k].toFixed(3); if (cssShown[k] !== v) { cssShown[k] = v; stage.style.setProperty(`--s-${k}`, v); } } };
  const put = (el, key, value, fn) => { if (domShown[key] !== value) { domShown[key] = value; fn(el, value); } };
  const text = (el, v) => { el.textContent = v; };

  function stageLayout() {
    staged = stageQuery.matches;
    track.classList.toggle("pinned", staged);
    stage.style.setProperty("--hero-h", `${$("intro").offsetHeight}px`);
    const r = roomCv.getBoundingClientRect();
    sdpr = Math.min(2, devicePixelRatio || 1);
    SW = roomCv.width = Math.max(1, Math.round(r.width * sdpr)); SH = roomCv.height = Math.max(1, Math.round(r.height * sdpr));
    if (r.width < r.height) {                                // a phone: the whole room as a band under the words, so she stays in view
      const s0 = SW / 34; hero0 = { s: s0, ox: SW / 2 - 24 * s0, oy: SH - HeatRoom.WH * s0 - 8 * sdpr, mid: (SH - HeatRoom.WH * s0) / 2 };
    } else {
      const s0 = Math.max(SW / HeatRoom.WW, SH / HeatRoom.WH), focus = r.width > 900 ? .64 : .5;
      // her feet stay clear of the bottom edge, and she walks only in the open part of the room, never behind the words
      const oy = clamp(SH - 64 * sdpr - HeatRoom.FLOOR * s0, SH - HeatRoom.WH * s0, 0);
      hero0 = { s: s0, ox: clamp(SW * focus - 24 * s0, SW - HeatRoom.WW * s0, 0), oy };
      const right = Math.max(...[...heroCopy.querySelectorAll(".ln > span, .lede, .actions > *")].map((e) => e.getBoundingClientRect().right));
      const lo = ((right - r.left) * sdpr - hero0.ox) / s0 + 4.2, hi = Math.min(37.5, lo + 18);
      hero0.walk = hi - lo >= 9 ? [lo, hi] : [28.5, 37.5];
    }
    const f = frameView.getBoundingClientRect();
    frameR = { x: (f.left - r.left) * sdpr, y: (f.top - r.top) * sdpr, w: f.width * sdpr, h: f.height * sdpr };
    if (!staged) { heroCopy.inert = minuteCopy.inert = false; stillFrames(); }
    dirty = true;
  }
  const progressG = () => { const r = track.getBoundingClientRect(); return clamp(-r.top / Math.max(1, r.height - innerHeight)); };

  function minute(s) {                                        // the first minute, as a share of its part of the scroll
    const alarm = smooth(.38, .41, s) * (1 - smooth(.6, .64, s)), done = s >= .6;
    const p = s < .14 ? HeatRoom.pose(lerp(29, FALL_AT, s / .14), Math.abs(lerp(29, FALL_AT, s / .14) - 14) * 1.9, clamp(s / .02 + .4)) :
              s < .2 ? HeatRoom.falling(FALL_AT, (s - .14) / .06) : HeatRoom.lying(FALL_AT);
    const left = Math.max(1, Math.ceil(3 * (1 - (s - .22) / .16)));
    const chip = s < .14 ? ["Walking", "calm"] : s < .22 ? ["Possible fall", "watch"] : s < .38 ? [`Checking. Alarm in ${left} s`, "watch"] : !done ? ["Fall detected", "crit"] : ["Being handled", "ok"];
    const step = s < .22 ? 0 : s < .38 ? 1 : !done ? 2 : s < .74 ? 3 : 4;
    const BEATS = [.14, .22, .38, .6, .74], k = BEATS.findIndex((b) => s < b), j = k < 0 ? BEATS.length - 1 : k - 1;   // the moment we're in, for the sideways strip
    const pos = j < 1 ? 0 : j - 1 + smooth(0, 1, Math.min(1, (s - BEATS[j]) / .05));   // each moment slides in just as it happens, then holds
    const phone = done ? ["Being handled", s < .74 ? "Aina is on her way" : "Sarah has been told", "#7FD1A8"] : s >= .38 ? ["Fall detected", "Aina has been alerted", "#FF5B4F"] : s >= .14 ? ["Checking", "Did she get up?", "#FFC24B"] : ["All clear", "Mdm Tan is walking", "#7FD1A8"];
    return { p, alarm, done, chip, step, pos, phone, ring: { x0: FALL_AT - 1.2, y0: HeatRoom.FLOOR - 3.4, x1: FALL_AT + 12, y1: HeatRoom.FLOOR + .55, p: clamp((s - .22) / .16), a: smooth(.2, .23, s) * (1 - smooth(.62, .68, s)), color: s >= .38 ? "#FF5B4F" : "#FFC24B" } };
  }

  function drawStage(now) {
    const G = progressG(), s2 = clamp((G - .41) / .59), m = minute(s2);
    const heroCam = hero0.mid == null ? hero0 : { ...hero0, oy: lerp(hero0.oy, hero0.mid, smooth(.12, .22, G)) };   // on a phone the room rises once the words have gone
    const k = ease(smooth(.29, .4, G)), s1 = frameR.w / VIEW.w, sh = heroCam.s;
    const sc = sh * (s1 / sh) ** k;
    const cx = lerp(heroCam.ox + 24 * sh, frameR.x - VIEW.x * s1 + 24 * s1, k), cy = lerp(heroCam.oy + 14 * sh, frameR.y - VIEW.y * s1 + 14 * s1, k);
    const vr = { x: heroCam.ox + VIEW.x * sh, y: heroCam.oy + VIEW.y * sh, w: VIEW.w * sh, h: VIEW.h * sh }, rad = lerp(4, 20, k) * sdpr;
    const clip = k > 0 ? { x: lerp(vr.x, frameR.x, k), y: lerp(vr.y, frameR.y, k), w: lerp(vr.w, frameR.w, k), h: lerp(vr.h, frameR.h, k), r: [rad * (1 - k), rad * (1 - k), rad, rad] } : null;
    const lines = 1 - smooth(.09, .19, G), amb = HeatRoom.ambient(now / 1000, ...(hero0.walk || [])), blend = smooth(.36, .43, G);
    const sweepT = (now / 1000) % 7;
    const finderK = smooth(.22, .27, G);
    const info = HeatRoom.render(rctx, SW, SH, {
      cam: { s: sc, ox: cx - 24 * sc, oy: cy - 14 * sc }, dpr: sdpr, now, clock: Date.now(), shimmer: true, clip, lift: Math.sin(Math.PI * k) * .9,
      wave: 1.5 + smooth(0, .15, G) * 58, sweep: lines > .5 && sweepT < 2.6 ? sweepT / 2.6 * 58 : null, torch: lines > .05 ? torch : null, trail: lines > .05, lines, show: 1,
      bloom: .55 + .45 * smooth(.05, .15, G), outside: (1 - .75 * smooth(.25, .29, G)) * (1 - smooth(.29, .32, G)), dim: m.alarm,
      pose: blend <= 0 ? amb.pose : blend >= 1 ? m.p : HeatRoom.mix(amb.pose, m.p, blend), ring: m.ring,
      finder: { k: finderK, color: m.alarm > .5 ? "#FF5B4F" : `rgba(242, 240, 235, ${lerp(.85, .4, k)})` },
    });
    const word = G < .41 ? amb.word : m.chip[0], tone = G < .41 ? "calm" : m.chip[1];
    put(frameChip, "chip", word, text); put(frameChip, "tone", tone, (el, v) => { el.dataset.tone = v; });
    put($("tag-word"), "tag", amb.word, text); put($("tag-temp"), "temp", `${info.temp.toFixed(1)} °C`, text);
    tag.style.transform = `translate3d(${info.head[0] / sdpr}px, ${info.head[1] / sdpr}px, 0)`;
    finderLabel.style.transform = `translate3d(${(heroCam.ox + VIEW.x * sh) / sdpr}px, ${(heroCam.oy + VIEW.y * sh) / sdpr}px, 0)`;
    beats.forEach((li, i) => put(li, `step${i}`, i === m.step, (el, v) => el.setAttribute("aria-current", v)));
    ticks.forEach((t, i) => put(t, `tick${i}`, s2 >= .14 && i <= m.step, (el, v) => el.classList.toggle("on", v)));
    put(notify, "nstate", m.done ? "ok" : "crit", (el, v) => {
      el.dataset.state = v;
      $("nt-title").textContent = v === "ok" ? "Aina is on her way" : "Fall detected";
      $("nt-body").textContent = v === "ok" ? "Responded in 38 s. The family can see it's being handled." : "Room 12, Bed B. Mdm Tan hasn't got up. You're on duty, Aina.";
    });
    put(notify, "nshow", s2 >= .48, (el, v) => el.classList.toggle("show", v));
    put($("nt-yes"), "press", s2 >= .55 && !m.done, (el, v) => el.classList.toggle("pressed", v));
    put($("wg-word"), "wg", m.phone[0], text); put($("wg-detail"), "wgd", m.phone[1], text); put($("widget"), "wgc", m.phone[2], (el, v) => el.style.setProperty("--wc", v));
    const wp = clamp((s2 - .4) / .08);                         // the alert leaving the room for Aina's phone
    if (wp > 0 && s2 < .9) {
      const sr = stage.getBoundingClientRect(), nr = notify.getBoundingClientRect();
      const ax = info.centre[0] / sdpr, ay = info.centre[1] / sdpr;
      const bx = (ax > nr.right - sr.left ? nr.right : nr.left + nr.width / 2) - sr.left, by = (ax > nr.right - sr.left ? nr.top + 30 : nr.top) - sr.top;
      wirePath.setAttribute("d", `M${ax},${ay} C${ax},${ay + 90} ${bx + 90},${by} ${bx},${by}`);
      const len = wirePath.getTotalLength(), pt = wirePath.getPointAtLength(len * wp);
      wirePath.style.strokeDasharray = `${len} ${len}`; wirePath.style.strokeDashoffset = `${len * (1 - wp)}`;
      wireDot.setAttribute("cx", pt.x); wireDot.setAttribute("cy", pt.y);
      wire.dataset.state = m.done ? "ok" : "crit"; wire.classList.toggle("moving", wp < 1);
    }
    wire.classList.toggle("on", wp > 0 && s2 < .9);
    if (lastS < IMPACT && s2 >= IMPACT && !stage.classList.contains("jolt")) {   // the one loud moment: she hits the floor
      stage.classList.add("jolt"); setTimeout(() => stage.classList.remove("jolt"), 460);
    }
    lastS = s2;
    heroCopy.inert = G > .17; minuteCopy.inert = G < .38;     // nothing faded out can take keyboard focus
    if (torch) HeatCursor.refresh();                          // read the pixel under the cursor from this frame, not the last
    vars({ mpos: m.pos, cue: 1 - smooth(.005, .03, G), copy: smooth(.12, .18, G), line: smooth(.15, .19, G) * (1 - smooth(.23, .26, G)), tag: 1 - smooth(.19, .24, G),
           finder: finderK * (1 - smooth(.29, .33, G)), minute: smooth(.33, .41, G), frame: smooth(.37, .41, G), phone: smooth(.33, .4, s2), alarm: m.alarm });
  }
  function stageLoop(now) {
    if (staged && sVisible && (dirty || now - lastDraw > 66)) { dirty = false; lastDraw = now; drawStage(now); }
    requestAnimationFrame(stageLoop);
  }
  function stillFrames() {                                    // no scroll scene: every stage shows its key moment
    HeatRoom.render(rctx, SW, SH, { cam: hero0, dpr: sdpr, clock: Date.now(), wave: 30, lines: 1, bloom: .6, show: 1, pose: HeatRoom.ambient(2.2).pose });
    let fc = frameView.querySelector("canvas");
    if (!fc) { fc = document.createElement("canvas"); fc.setAttribute("aria-hidden", "true"); frameView.prepend(fc); }
    const f = frameView.getBoundingClientRect(); if (!f.width) return;
    fc.width = Math.round(f.width * sdpr); fc.height = Math.round(f.height * sdpr);
    const s = fc.width / VIEW.w, m = minute(.45);
    HeatRoom.render(fc.getContext("2d"), fc.width, fc.height, { cam: { s, ox: -VIEW.x * s, oy: -VIEW.y * s }, dpr: sdpr, wave: 1e9, lines: 0, bloom: .8, outside: 0, pose: m.p, ring: { ...m.ring, p: 1 }, dim: .6 });
    frameChip.textContent = "Fall detected"; frameChip.dataset.tone = "crit"; notify.classList.add("show");
    $("wg-word").textContent = "Fall detected"; $("wg-detail").textContent = "Aina has been alerted"; $("widget").style.setProperty("--wc", "#FF5B4F");
    tag.hidden = finderLabel.hidden = wire.hidden = true;
  }
  const grain = document.createElement("canvas"), gc = grain.getContext("2d"), gd = gc.createImageData(128, 128);   // a fine grain over the scene
  grain.width = grain.height = 128;
  for (let i = 0; i < gd.data.length; i += 4) { const v = Math.random() * 255; gd.data[i] = gd.data[i + 1] = gd.data[i + 2] = v; gd.data[i + 3] = 255; }
  gc.putImageData(gd, 0, 0); stage.style.setProperty("--grain", `url(${grain.toDataURL()})`);
  new ResizeObserver(stageLayout).observe(stage);
  stageQuery.addEventListener("change", stageLayout);
  new IntersectionObserver((e) => { sVisible = e[0].isIntersecting; dirty = true; }).observe(track);
  onScroll.push(() => { dirty = true; });
  const aim = (e) => { const r = roomCv.getBoundingClientRect(); torch = { x: (e.clientX - r.left) * sdpr, y: (e.clientY - r.top) * sdpr, r: (e.pointerType === "touch" ? 84 : 58) * sdpr }; dirty = true; };
  stage.addEventListener("pointermove", (e) => { if (e.pointerType !== "touch" || e.buttons) aim(e); }, { passive: true });
  stage.addEventListener("pointerdown", aim, { passive: true });
  stage.addEventListener("pointerleave", () => { torch = null; dirty = true; });
  stage.addEventListener("pointerup", (e) => { if (e.pointerType === "touch") { torch = null; dirty = true; } });
  stage.addEventListener("pointercancel", () => { torch = null; dirty = true; });
  HeatCursor.read((x, y) => {
    if (!staged || !sVisible) return null;
    const over = document.elementFromPoint(x, y);
    if (!over || !stage.contains(over) || over.closest(".hero-copy, .minute-copy, .screen-bar, .phone, a, button")) return null;
    const r = roomCv.getBoundingClientRect(), c = HeatRoom.cellAt((x - r.left) * sdpr, (y - r.top) * sdpr);
    return c && c.reveal > .5 ? { x: r.left + c.x / sdpr, y: r.top + c.y / sdpr, size: c.size / sdpr, temp: c.temp } : null;
  });
  stageLayout();
  requestAnimationFrame(stageLoop);

  const LEN = HeatField.STORY_LEN;
  const MOMENTS = [
    [0, "Walking", "Moving around the room as usual. Nothing to do.", "calm"],
    [3.2, "Standing", "Standing still. Nothing to do.", "calm"],
    [4.6, "Walking to the chair", "On the move again.", "calm"],
    [6.6, "Sitting down", "Sitting down is slow and controlled, so Kinemera knows it isn't a fall.", "calm"],
    [10, "Standing up", "Back on their feet. The chair stays warm for a while.", "calm"],
    [10.8, "Walking", "Across the room again.", "calm"],
    [12.4, "The fall", "A sudden drop to the floor, felt by the motion sensor at the waist and seen by the thermal sensor.", "watch"],
    [13.1, "A few seconds to get up", "Kinemera waits. If they get back up, nobody is disturbed.", "watch"],
    [15.7, "The alarm", "Still on the floor. Aina's phone rings, with a replay of the fall and a live view of the room. The family are told if nobody answers.", "crit"],
    [18.6, "Help is on the way", "Aina taps “I'm on it”. Everyone can see she responded in 38 seconds.", "ok"],
  ];
  const momentIndex = (t) => MOMENTS.reduce((k, m, i) => (m[0] <= t ? i : k), 0);
  const list = $("moments");
  list.innerHTML = MOMENTS.map((m, i) => `<li data-i="${i}" data-tone="${m[3]}" tabindex="0" aria-label="Jump to ${m[0].toFixed(1)} seconds: ${m[1]}"><time>${m[0].toFixed(1)} s</time><h3>${m[1]}</h3><p><span>${m[2]}</span></p></li>`).join("");
  const lanes = $("rp-lanes"), view = $("rp-view"), scrub = $("rp-scrub"), story = $("story");
  const pinQuery = matchMedia("(min-width: 1081px) and (min-height: 720px) and (prefers-reduced-motion: no-preference)");
  let T = still ? 12.9 : 1, playing = !still, last = 0, inView = false, shown = -1, pinned = false;
  if (!playing) { $("rp-play").textContent = "Play"; $("rp-play").setAttribute("aria-pressed", "false"); }
  function drawLanes() {
    const r = lanes.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (!r.width) return;
    if (lanes.width !== Math.round(r.width * dpr) || lanes.height !== Math.round(r.height * dpr)) { lanes.width = Math.round(r.width * dpr); lanes.height = Math.round(r.height * dpr); }
    const c = lanes.getContext("2d"), Wd = lanes.width, Hd = lanes.height, LH = 44 * dpr, cs = getComputedStyle(lanes);
    const tok = (n) => cs.getPropertyValue(n).trim();
    const ink = tok("--ink"), ink3 = tok("--ink-3"), line = tok("--line");
    const x = (t) => (t / LEN) * Wd;
    c.clearRect(0, 0, Wd, Hd);
    c.font = `500 ${11.5 * dpr}px "Geist Mono", ui-monospace, monospace`; c.textBaseline = "middle";
    c.fillStyle = line; for (let k = 0; k <= 4; k++) c.fillRect(0, k * LH, Wd, dpr);
    c.fillStyle = ink3;
    const step = Wd / dpr < 640 ? 4 : 2;
    for (let s = 0; s <= LEN; s += step) { c.fillRect(x(s), 4 * LH, dpr, 5 * dpr); if (s < LEN) c.fillText(`${s} s`, x(s) + 4 * dpr, 4 * LH + 16 * dpr); }
    const lane = (fn, y, color, width) => {
      for (const [a, b, alpha] of [[0, x(T), 1], [x(T), Wd, .22]]) {
        if (b <= a) continue;
        c.beginPath(); for (let px = a; px <= b; px += dpr) { const v = y(fn((px / Wd) * LEN)); px === a ? c.moveTo(px, v) : c.lineTo(px, v); }
        c.globalAlpha = alpha; c.strokeStyle = color; c.lineWidth = width; c.stroke(); c.globalAlpha = 1;
      }
    };
    lane(HeatField.motion, (v) => LH - 6 * dpr - (Math.min(30, v) / 30) * (LH - 12 * dpr), ink, 1.4 * dpr);
    const y1 = (v) => 2 * LH - 6 * dpr - v * (LH - 12 * dpr);
    c.setLineDash([3 * dpr, 4 * dpr]); c.strokeStyle = ink3; c.lineWidth = dpr; c.beginPath(); c.moveTo(0, y1(.6)); c.lineTo(Wd, y1(.6)); c.stroke(); c.setLineDash([]);
    c.fillStyle = ink3; c.fillText("60%", Wd - 30 * dpr, y1(.6) - 8 * dpr);
    lane(HeatField.fall, y1, tok("--ember") || "#D9531A", 1.8 * dpr);
    c.font = `500 ${12 * dpr}px "Geist", system-ui, sans-serif`;
    const span = (a, b, row, color, labels, dashed) => {
      if (T < a) return;
      const end = Math.min(b, Math.max(T, a)), y = row * LH + LH * .62, h = 4 * dpr;
      c.fillStyle = color; c.globalAlpha = dashed ? .45 : 1;
      c.beginPath(); c.roundRect ? c.roundRect(x(a), y - h / 2, Math.max(h, x(end) - x(a) - 2 * dpr), h, h / 2) : c.rect(x(a), y - h / 2, x(end) - x(a), h); c.fill();
      c.globalAlpha = 1;
      c.beginPath(); c.arc(x(a) + 4 * dpr, row * LH + LH * .3, 3.5 * dpr, 0, 7); c.fill();
      const room = x(b) - x(a) - 18 * dpr, label = labels.find((l) => c.measureText(l).width <= room);
      if (label) { c.fillStyle = ink; c.fillText(label, x(a) + 12 * dpr, row * LH + LH * .3 + .5 * dpr); }
    };
    span(13.1, 15.7, 2, tok("--watch") || "#9A5B00", ["Waiting"], true);
    span(15.7, 18.6, 3, "#D2453A", ["Aina alerted", "Alerted"]);
    span(18.6, LEN, 3, "#2E9467", ["On her way", "Answered"]);
    c.fillStyle = ink; c.fillRect(x(T) - dpr / 2, 0, 1.5 * dpr, 4 * LH);
    c.beginPath(); c.arc(x(T), 4 * LH, 4 * dpr, 0, 7); c.fill();
  }
  function render() {
    HeatField.still(view, T, { render: "pixels" });
    drawLanes();
    $("rp-t").textContent = T.toFixed(1);
    scrub.value = T;
    const i = momentIndex(T);
    if (i !== shown) { shown = i; list.querySelectorAll("li").forEach((li) => li.setAttribute("aria-current", +li.dataset.i === i)); placeText(); setTimeout(placeText, 420); }
  }
  function placeText() {                                      // split screen: the scene stays put, the words scroll past it
    if (!pinned) { list.style.transform = ""; return; }
    const li = list.children[Math.max(0, shown)], side = list.parentElement;
    if (li) list.style.transform = `translateY(${Math.round(side.clientHeight * .32 - li.offsetTop - 30)}px)`;
  }
  const storyTop = () => story.getBoundingClientRect().top + scrollY - 92;
  const storyRun = () => story.offsetHeight - innerHeight + 92 + 32;
  function fromScroll() {
    if (!pinned) return;
    const y = scrollY - storyTop(), rew = y < 0 && y > -innerHeight;    // the fall above is saved: it rewinds as it slides in, then plays
    const t = y >= 0 ? clamp(y / storyRun()) * (LEN - .05) : (LEN - .05) * (1 - ease(clamp(1 + y / innerHeight)));
    $("replay").classList.toggle("rewinding", rew && t > .2);
    if (Math.abs(t - T) > .01) { T = t; render(); }
  }
  const scrollToT = (t) => scrollTo({ top: storyTop() + (t / (LEN - .05)) * storyRun(), behavior: still ? "auto" : "smooth" });
  function setPinned() { pinned = pinQuery.matches; story.classList.toggle("pinned", pinned); if (pinned) { setPlaying(false); fromScroll(); } else render(); placeText(); }
  pinQuery.addEventListener("change", setPinned);
  onScroll.push(fromScroll);
  function loop(ts) {
    if (!pinned && playing && inView && ts - last > 120) { T = (T + (ts - last > 400 ? .125 : (ts - last) / 1000)) % LEN; last = ts; render(); }
    else if (pinned || !playing || !inView) last = ts;
    requestAnimationFrame(loop);
  }
  scrub.addEventListener("input", () => { setPlaying(false); if (pinned) scrollToT(+scrub.value); T = +scrub.value; render(); });
  const jump = (e) => {
    if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
    const li = e.target.closest("li"); if (!li) return;
    e.preventDefault();
    const t = MOMENTS[+li.dataset.i][0] + .05;
    if (pinned) scrollToT(t); else { setPlaying(false); T = t; render(); }
  };
  list.addEventListener("click", jump); list.addEventListener("keydown", jump);
  function setPlaying(on) { playing = on; $("rp-play").textContent = on ? "Pause" : "Play"; $("rp-play").setAttribute("aria-pressed", on); }
  $("rp-play").addEventListener("click", () => setPlaying(!playing));
  new IntersectionObserver((e) => { inView = e[0].isIntersecting; }, { threshold: .25 }).observe($("replay"));
  let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { lanes.width = 0; render(); drawMinis(); }, 120); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => render());
  setPinned();
  document.fonts?.ready.then(render);
  render(); requestAnimationFrame(loop);

  const gal = $("gallery"), cards = [...gal.querySelectorAll(".card")], dots = $("gal-dots");
  dots.innerHTML = cards.map(() => "<i></i>").join("");
  const galStep = (dir) => {
    const first = cards.find((c) => c.offsetLeft - cards[0].offsetLeft >= gal.scrollLeft - 10) || cards[0];
    const i = Math.max(0, Math.min(cards.length - 1, cards.indexOf(first) + dir));
    gal.scrollTo({ left: cards[i].offsetLeft - cards[0].offsetLeft, behavior: still ? "auto" : "smooth" });
  };
  $("gal-prev").addEventListener("click", () => galStep(-1));
  $("gal-next").addEventListener("click", () => galStep(1));
  function galState() {
    const max = gal.scrollWidth - gal.clientWidth;
    $("gal-prev").disabled = gal.scrollLeft < 8; $("gal-next").disabled = gal.scrollLeft > max - 8;
    const at = cards.reduce((k, c, i) => (c.offsetLeft - cards[0].offsetLeft <= gal.scrollLeft + 40 ? i : k), 0);
    const i = gal.scrollLeft > max - 8 ? cards.length - 1 : at;
    [...dots.children].forEach((d, k) => d.classList.toggle("on", k === i));
  }
  gal.addEventListener("scroll", () => requestAnimationFrame(galState), { passive: true });
  galState();
  onScroll.push(() => {                                       // the alert travels on through the product, card by card
    const p = still ? 1 : progress($("features"), .7, .05);
    $("gal-wire").style.transform = `scaleX(${p.toFixed(3)})`;
    cards.forEach((c, i) => c.classList.toggle("lit", p * (cards.length + .5) > i + .5));
  });
  gal.addEventListener("pointermove", (e) => {
    const v = e.target.closest(".card-vis"); if (!v) return;
    const r = v.getBoundingClientRect(); v.style.setProperty("--mx", `${e.clientX - r.left}px`); v.style.setProperty("--my", `${e.clientY - r.top}px`);
  }, { passive: true });
  function drawMinis() {
    const z = $("mini-zone");
    if (z.getBoundingClientRect().width) HeatField.still(z, 17, { render: "pixels", alert: false, zone: { c0: 12, r0: 17, c1: 30, r1: 23, name: "Bed" } });
    document.querySelectorAll(".strip canvas").forEach((c) => HeatField.still(c, +c.dataset.t, { render: "pixels" }));
  }
  once([gal], drawMinis, .05);
  document.fonts?.ready.then(drawMinis);
  once(document.querySelectorAll("[data-watch]"), (el) => el.classList.add("in"));
  const cv = $("count-canvas"), chip = $("count-chip"), fill = $("count-fill");
  let countOn = false, lastPhase = "";
  new IntersectionObserver((e) => { countOn = e[0].isIntersecting; }).observe(cv);
  function countFrame(phase, left) {
    if (phase !== lastPhase || phase === "count") {
      if (phase !== lastPhase) {
        const t = phase === "up" ? 3.6 : phase === "down" ? 16.4 : 13.6;
        HeatField.still(cv, t, { render: "pixels", alert: phase === "down" });
      }
      lastPhase = phase;
    }
    const look = { count: ["watch", `Alarm in ${Math.max(1, Math.ceil(left))} s`, "#FFC24B"], up: ["ok", "Back on their feet. Nobody disturbed", "#7FD1A8"],
                   down: ["crit", "Still down. The alarm rings", "#FF5B4F"] }[phase];
    chip.dataset.tone = look[0]; $("count-text").textContent = look[1];
    fill.style.setProperty("--bc", look[2]);
    fill.style.setProperty("--w", phase === "count" ? `${(left / 3) * 100}%` : "100%");
  }
  addEventListener("resize", () => { lastPhase = ""; });                 // redraw the screen at its new size
  if (still) countFrame("up", 0);
  else {
    const t0 = performance.now();
    const tick = (now) => {
      if (countOn) {
        const e = (now - t0) / 1000, t = e % 5.6, end = Math.floor(e / 5.6) % 2 ? "down" : "up";
        countFrame(t < 3 ? "count" : end, 3 - t);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  document.querySelectorAll(".chain").forEach((ol) => ol.querySelectorAll("li:not(.chain-head)").forEach((li, k) => li.style.setProperty("--row", k)));
  const modes = document.querySelector(".modes");
  onScroll.push(() => {                                       // the scroll plays the minutes after a fall is confirmed
    const t = still ? 1 : progress(modes, .8, .25);
    modes.style.setProperty("--t", t.toFixed(3));
    modes.querySelectorAll(".chain").forEach((c) => c.classList.toggle("in", t > .06));
  });

  const small = matchMedia("(max-width: 600px)"), fig = $("numbers-fig"), storePin = $("store-pin"), numCv = $("num-canvas"), numGrid = $("numbers");
  const SHE = HeatRoom.pose(24), she = HeatRoom.frame(SHE);
  let crop = null, cells = [], dissolved = false;
  function cropNumbers() {                                    // the readings round her: what the sensor actually stores
    const cw = small.matches ? 8 : 16, ch = 12, x0 = 24 - cw / 2, y0 = 14;
    crop = { cw, ch, x0, y0 };
    numGrid.style.setProperty("--cols", cw);
    const html = [];
    for (let y = y0; y < y0 + ch; y++) for (let x = x0; x < x0 + cw; x++) {
      const v = she[y * HeatRoom.WW + x];
      html.push(`<span${v > 26 ? ` class="warm" style="--c:${HeatRoom.color(v)}"` : ""}>${v.toFixed(1)}</span>`);
    }
    numGrid.innerHTML = html.join(""); cells = [...numGrid.children];
    dissolve();
  }
  function dissolve() {                                       // a camera's view, then heat, then numbers, then the one note that is kept
    const pr = storePin.getBoundingClientRect();
    if (dissolved && (pr.bottom < -200 || pr.top > innerHeight + 200)) return;   // off screen: nothing to draw
    dissolved = true;
    const pinned = storePin.offsetHeight > innerHeight * 1.5, r = numGrid.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    const p = still ? 1 : pinned ? clamp((64 - pr.top) / Math.max(1, pr.height - innerHeight + 64)) : progress(fig, .9, .1);   // pinned: the figure holds still while it changes
    const heat = smooth(.04, .34, p), toNumbers = smooth(.4, .5, p), quiet = smooth(.5, .58, p), fold = pinned ? smooth(.6, .8, p) : 0, note = pinned ? smooth(.66, .84, p) : smooth(.72, .86, p);
    fig.style.setProperty("--n-canvas", (1 - toNumbers).toFixed(3)); fig.style.setProperty("--n-num", toNumbers.toFixed(3));
    fig.style.setProperty("--n-quiet", quiet.toFixed(3)); fig.style.setProperty("--n-note", note.toFixed(3)); fig.style.setProperty("--n-fold", (still ? 0 : fold).toFixed(3));
    fig.style.setProperty("--n-lift", `${Math.round(-fold * (fig.querySelector(".num-stage").offsetHeight * .62 + 40))}px`);   // the note rises into the space the readings leave
    if (still || toNumbers >= 1 || !r.width) return;
    const W = numCv.width = Math.round(r.width * dpr), H = numCv.height = Math.round(r.height * dpr), s = W / crop.cw, sy = H / crop.ch;
    HeatRoom.render(numCv.getContext("2d"), W, H, { cam: { s, sy, ox: -crop.x0 * s, oy: -crop.y0 * sy }, dpr, pose: SHE, lines: 1 - heat * .9, linePerson: true,
      wave: -1e9, wipe: crop.x0 - 3 + heat * (crop.cw + 6), bloom: heat, show: 0 });   // a camera's view, wiped away sideways by heat
  }
  cropNumbers(); small.addEventListener("change", cropNumbers);
  onScroll.push(dissolve);


  const kit = $("kit3d"), parts = [...kit.querySelectorAll(".k3-part")], links = [...$("k3-links").children], tags = [...kit.querySelectorAll(".k3-tag")];
  const KIT = {                                               // where each part ends up, and where it floats when the kit is apart: x, y, z, rotateX, rotateY
    sensor: { at: [-250, -96, 0, 0, 0], apart: [-420, -50, -140, -24, 38] },
    hub: { at: [0, 92, 0, 0, 0], apart: [10, 190, 120, 30, -26] },
    worn: { at: [262, -10, 20, -10, 12], apart: [440, 20, 180, 20, -60] },
  };
  const cuboid = (w, h, d, cls = "") => {                     // six lit faces: a simple box, drawn in CSS 3D
    const faces = [["front", w, h, `translateZ(${d / 2}px)`], ["back", w, h, `rotateY(180deg) translateZ(${d / 2}px)`], ["right", d, h, `rotateY(90deg) translateZ(${w / 2}px)`],
                   ["left", d, h, `rotateY(-90deg) translateZ(${w / 2}px)`], ["top", w, d, `rotateX(90deg) translateZ(${h / 2}px)`], ["bottom", w, d, `rotateX(-90deg) translateZ(${h / 2}px)`]];
    return faces.map(([n, fw, fh, tf]) => `<i class="k3-f k3-${n} ${cls}" style="width:${fw}px;height:${fh}px;margin:${-fh / 2}px 0 0 ${-fw / 2}px;transform:${tf}"></i>`).join("");
  };
  const mark = (name, x, y, z) => `<b class="k3-pt" data-pt="${name}" style="transform:translate3d(${x}px,${y}px,${z}px)"></b>`;
  const part = (name) => kit.querySelector(`.k3-part[data-part=${name}]`);
  part("sensor").innerHTML = cuboid(116, 88, 40) + mark("out", 0, 0, -20);
  part("hub").innerHTML = '<i class="k3-shadow"></i>' + cuboid(220, 42, 148) + mark("inL", -78, 0, -74) + mark("inR", 78, 0, -74);
  // the motion sensor: a small pod with a belt clip on its back, worn at the waist
  part("worn").innerHTML = `<div class="k3-pod">${cuboid(54, 74, 20)}</div>` +
    `<div class="k3-pod k3-clip" style="transform:translate3d(0,4px,-17px)">${cuboid(38, 60, 4)}</div>` +
    `<div class="k3-pod k3-clip" style="transform:translate3d(0,-28px,-12px)">${cuboid(38, 8, 10)}</div>`;
  part("sensor").querySelector(".k3-front").innerHTML = "<span></span>".repeat(12);
  part("hub").querySelector(".k3-top").innerHTML = "<span class=k3-led></span>";
  part("worn").querySelector(".k3-pod .k3-front").innerHTML = "<span class=k3-glass></span>";
  function assemble() {
    const f = still ? 1 : ease(progress(kit, .95, .45)), kr = kit.getBoundingClientRect();
    if (kr.bottom < 0 || kr.top > innerHeight) return;
    kit.style.setProperty("--zoom", (.8 + .22 * f).toFixed(3));   // the scroll moves in towards the kit as it comes together
    parts.forEach((el) => {
      const { at, apart } = KIT[el.dataset.part], v = at.map((a, i) => lerp(apart[i], a, f));
      el.style.transform = `translate3d(${v[0]}px, ${v[1]}px, ${v[2]}px) rotateX(${v[3]}deg) rotateY(${v[4]}deg)`;
    });
    const pt = (name, p) => { const b = part(name).querySelector(`[data-pt=${p}]`).getBoundingClientRect(); return [b.left - kr.left, b.top - kr.top]; };
    const bounds = (name) => {                                // what the part covers on screen, from its faces
      let l = 1e9, t = 1e9, r = -1e9, b = -1e9;
      part(name).querySelectorAll(".k3-f").forEach((fc) => { const q = fc.getBoundingClientRect(); l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom); });
      return { l: l - kr.left, t: t - kr.top, r: r - kr.left, b: b - kr.top };
    };
    // the links leave from behind the sensor and from the motion sensor's edge, and meet the back of the hub, so they never cross over anything (they're drawn underneath the kit)
    const bw = bounds("worn"), [s, iL, iR, w] = [pt("sensor", "out"), pt("hub", "inL"), pt("hub", "inR"), [bw.l + 2, lerp(bw.t, bw.b, .62)]];
    links[0].setAttribute("d", `M${s[0]},${s[1]} C${s[0]},${lerp(s[1], iL[1], .8)} ${iL[0] - 70},${iL[1]} ${iL[0]},${iL[1]}`);
    links[1].setAttribute("d", `M${w[0]},${w[1]} C${w[0]},${lerp(w[1], iR[1], .8)} ${iR[0] + 70},${iR[1]} ${iR[0]},${iR[1]}`);
    kit.classList.toggle("joined", f > .92); kit.style.setProperty("--f", f.toFixed(3));
    tags.forEach((t) => {
      const b = bounds(t.dataset.for), side = kr.width >= 640 ? t.dataset.side : t.dataset.side === "left" ? "above" : "below";   // no room beside the parts on a phone
      const x = side === "left" ? b.l - 28 : side === "right" ? b.r + 28 : (b.l + b.r) / 2, y = side === "below" ? b.b + 14 : side === "above" ? b.t - 12 : (b.t + b.b) / 2;
      if (t.dataset.at !== side) t.dataset.at = side;
      t.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    });
  }
  onScroll.push(assemble);
  addEventListener("resize", assemble);

  // Who gets the alarm: start close on the room, then pull back ring by ring to everyone who hears about it
  const reach = $("reach"), zoomG = $("reach-zoom"), say = $("reach-say"), NS = "http://www.w3.org/2000/svg";
  const RINGS = { centre: [125, 205, 290, 372], home: [125, 215] };
  const PEOPLE = {
    centre: [[1, -55, "hub"], [2, 200, "A", "Aina", "on duty"], [2, 255, "H", "Hafiz", "on duty"], [3, 330, "B", "Ben"], [3, 125, "K", "Kumar"], [3, 25, "P", "Priya"],
             [4, 40, "S", "Sarah", "daughter"], [4, 160, "N", "Nurse Lim", "admin"]],
    home: [[1, -55, "hub"], [2, 205, "A", "Aisha", "granddaughter"], [2, 330, "O", "Omar", "son"], [2, 95, "M", "Mei", "niece"]],
  };
  const SAYS = {
    centre: ["A fall in Mdm Tan's room.", "The hub in her room hears it first, and waits a few seconds.", "The caregivers on duty are alerted straight away.",
             "If nobody answers within 2 minutes, every caregiver is.", "The family is told once someone has checked on her."],
    home: ["A fall in Grandma's room.", "The hub in her room hears it first, and waits a few seconds.", "Then the whole family is alerted at once. Anyone can answer."],
  };
  let reachMode = "centre", replayFrom = 0;
  const el = (tag, attrs, parent) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); parent.append(n); return n; };
  function buildReach() {
    zoomG.textContent = ""; delete say.dataset.at;
    const rings = RINGS[reachMode];
    rings.forEach((r, k) => el("circle", { cx: 500, cy: 300, r, class: "r-ring", "data-k": k + 1 }, zoomG));
    const spot = (k, deg) => [500 + rings[k - 1] * Math.cos(deg * Math.PI / 180), 300 + rings[k - 1] * Math.sin(deg * Math.PI / 180)];
    const hub = spot(1, PEOPLE[reachMode][0][1]), linesG = el("g", {}, zoomG);   // every line sits under the people and the hub
    PEOPLE[reachMode].forEach(([k, deg, ini, name, role]) => {
      const a = deg * Math.PI / 180, [x, y] = spot(k, deg), [x1, y1] = k === 1 ? [500, 300] : hub;   // the room tells the hub, the hub calls everyone else
      el("line", { x1, y1, x2: x, y2: y, class: "r-link", "data-k": k, pathLength: 1 }, linesG);
      const g = el("g", { class: `r-node${ini === "hub" ? " r-hub" : ""}`, "data-k": k, transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})` }, zoomG);
      if (ini === "hub") { el("rect", { x: -26, y: -15, width: 52, height: 30, rx: 9 }, g); el("circle", { cx: -13, cy: 0, r: 4, class: "r-led" }, g); el("text", { x: 0, y: -26, class: "r-name", "text-anchor": "middle" }, g).textContent = "Kinemera hub"; return; }
      el("circle", { r: 21 }, g); el("text", { y: 6, class: "r-ini" }, g).textContent = ini;
      const below = Math.abs(Math.cos(a)) > .9, left = Math.cos(a) < -.2;   // near the sides, the name goes underneath so it never runs off the edge
      const at = below ? { x: 0, anchor: "middle", y1: 50, y2: 68 } : { x: left ? -32 : 32, anchor: left ? "end" : "start", y1: -2, y2: 17 };
      el("text", { x: at.x, y: at.y1, class: "r-name", "text-anchor": at.anchor }, g).textContent = name;
      if (role) el("text", { x: at.x, y: at.y2, class: "r-role", "text-anchor": at.anchor }, g).textContent = role;
    });
    const room = el("g", { class: "r-room" }, zoomG);
    el("rect", { x: 456, y: 266, width: 88, height: 68, rx: 14 }, room);
    [[497, 279, "#FAC127"], [497, 289, "#F57D15"], [490, 289, "#D44842"], [504, 289, "#D44842"], [497, 299, "#F57D15"], [493, 309, "#D44842"], [501, 309, "#D44842"]]
      .forEach(([x, y, c]) => el("rect", { x, y, width: 6, height: 8, rx: 1.5, fill: c }, room));
    el("text", { x: 500, y: 356, class: "r-name", "text-anchor": "middle" }, room).textContent = reachMode === "home" ? "Grandma's room" : "Room 12";
    drawReach(true);
  }
  function drawReach(force) {
    const r = reach.getBoundingClientRect();
    if (!force && (r.bottom < 0 || r.top > innerHeight)) return;
    const n = RINGS[reachMode].length;
    let p = still ? 1 : clamp((-r.top + innerHeight * .15) / Math.max(1, r.height - innerHeight * .85));
    if (replayFrom) p *= clamp((performance.now() - replayFrom) / 2600);
    const z = 1 + 2.6 * (1 - ease(clamp(p / .85)));                // pull back from the room
    zoomG.setAttribute("transform", `translate(500 300) scale(${z.toFixed(3)}) translate(-500 -300)`);
    const stage = Math.min(n, Math.floor(p * (n + .6) + .15));
    if (say.dataset.at !== `${reachMode}${stage}`) {            // only touch the rings and people when the stage changes, not every frame
      say.dataset.at = `${reachMode}${stage}`; say.textContent = SAYS[reachMode][stage];
      zoomG.querySelectorAll("[data-k]").forEach((e) => e.classList.toggle("on", +e.dataset.k <= stage));
    }
  }
  document.querySelectorAll(".reach-switch button").forEach((b) => b.addEventListener("click", () => {   // the switch plays it again for the other place
    reachMode = b.dataset.mode;
    document.querySelectorAll(".reach-switch button").forEach((x) => x.setAttribute("aria-checked", x === b));
    replayFrom = still ? 0 : performance.now();
    buildReach();
    const tick = () => { drawReach(); if (replayFrom && performance.now() - replayFrom < 2700) requestAnimationFrame(tick); else replayFrom = 0; };
    if (replayFrom) requestAnimationFrame(tick);
  }));
  buildReach();
  onScroll.push(() => drawReach());

  // Setting it up: the video and the nine step clips load only when the section is close, never with the page
  const sv = $("sv-video"), track2 = $("st-track"), cardsS = [...track2.children], dotsS = $("st-dots"), ember = $("ember"), emberImg = ember.querySelector("img");
  const EMBER = (mood) => emberImg.dataset.src.replace(/ember-\w+(-\w+)?\.svg$/, `ember-${mood}.svg`);
  dotsS.innerHTML = cardsS.map((_, i) => `<button type="button" aria-label="Step ${i + 1}"></button>`).join("");
  let stepAt = -1, setupNear = false, setupVisible = false, blinkT = 0;
  const nearIO = new IntersectionObserver((e) => { if (e[0].isIntersecting) { nearIO.disconnect(); nearSetup(); } }, { rootMargin: "800px 0px" });
  nearIO.observe($("setup"));
  function nearSetup() {
    setupNear = true;
    sv.poster = sv.dataset.poster;
    cardsS.forEach((c) => { const v = c.querySelector("video"); v.poster = v.dataset.poster; });
    ["open", "look-right", "blink", "happy", "wide"].forEach((m) => { const i = new Image(); i.src = EMBER(m); });
    stepAt = -1; showStep(stepNow());
  }
  new IntersectionObserver((e) => { setupVisible = e[0].isIntersecting; playStep(); }, { threshold: .2 }).observe($("stepper"));
  function playStep() {                                         // only the step in front of them plays, looping and muted
    cardsS.forEach((c, i) => {
      const v = c.querySelector("video");
      if (i === stepAt && setupNear && setupVisible && !still) { if (!v.src) v.src = v.dataset.src; v.play().catch(() => {}); }
      else if (!v.paused) v.pause();
    });
  }
  function showStep(i, quiet) {
    if (i === stepAt) return;
    stepAt = i;
    [...dotsS.children].forEach((d, k) => d.setAttribute("aria-current", k === i));
    cardsS.forEach((c, k) => c.classList.toggle("on", k === i));
    $("st-prev").disabled = i === 0; $("st-next").disabled = i === cardsS.length - 1;
    if (setupNear) {                                            // Ember watches each step, and hops when the last one is done
      const last = i === cardsS.length - 1;
      emberImg.src = EMBER(last ? "happy" : i % 2 ? "look-right" : "open");
      ember.classList.remove("hop"); if (last && !still) { void ember.offsetWidth; ember.classList.add("hop"); }
    }
    if (!quiet) playStep();
  }
  const stepWidth = () => cardsS[1].offsetLeft - cardsS[0].offsetLeft;
  const goStep = (i) => track2.scrollTo({ left: Math.max(0, Math.min(cardsS.length - 1, i)) * stepWidth(), behavior: still ? "auto" : "smooth" });
  const stepNow = () => track2.scrollLeft >= track2.scrollWidth - track2.clientWidth - 4 ? cardsS.length - 1 : Math.round(track2.scrollLeft / stepWidth());   // the end of the row is the last step
  track2.addEventListener("scroll", () => requestAnimationFrame(() => showStep(stepNow())), { passive: true });
  $("st-prev").addEventListener("click", () => goStep(stepAt - 1));
  $("st-next").addEventListener("click", () => goStep(stepAt + 1));
  dotsS.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) goStep([...dotsS.children].indexOf(b)); });
  track2.addEventListener("keydown", (e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); goStep(stepAt + (e.key === "ArrowRight" ? 1 : -1)); } });
  showStep(0, true);
  if (!still) setInterval(() => {                               // a blink now and then, while it watches
    if (!setupVisible || stepAt === cardsS.length - 1 || document.hidden) return;
    const was = emberImg.src; emberImg.src = EMBER("blink"); clearTimeout(blinkT); blinkT = setTimeout(() => { if (emberImg.src.endsWith("ember-blink.svg")) emberImg.src = was; }, 170);
  }, 4200);

  // The way in: a phone screen that opens up into the page, ending on sign up
  const door = $("door");
  onScroll.push(() => { door.style.setProperty("--door", (still ? 1 : ease(progress(door, 1, .55))).toFixed(3)); });

  $("signout")?.addEventListener("click", async () => {
    await fetch("/api/logout", { method: "POST", headers: { "X-Requested-With": "kinemera" } }).catch(() => {});
    location.reload();
  });
  runScroll();
})();
