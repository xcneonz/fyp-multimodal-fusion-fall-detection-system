"use strict";
window.PasswordCheck = (() => {
  const COMMON = /pass(word|w0rd)|qwerty|letmein|welcome|iloveyou|kinemera|abc123|123123|12345|11111/i;
  const WORDS = ["", "Weak", "Fair", "Good", "Strong"];
  const rules = (v) => ({ len: v.length >= 8, mix: /\p{L}/u.test(v) && /[^\p{L}]/u.test(v) });

  function level(v) {
    if (!v) return 0;
    const r = rules(v);
    if (!r.len || !r.mix || COMMON.test(v)) return 1;
    let s = [/[a-z]/, /[A-Z]/, /\d/, /[^\p{L}\d]/u].filter((x) => x.test(v)).length + (v.length >= 12) + (v.length >= 16);
    if (/(.)\1\1/.test(v)) s -= 2;
    return s <= 2 ? 2 : s <= 4 ? 3 : 4;
  }

  function attach(input, list) {
    const meter = document.createElement("div");
    meter.className = "pw-meter";
    meter.innerHTML = '<span class="pw-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span class="pw-word" aria-live="polite"></span>';
    list.before(meter);
    const update = () => {
      const v = input.value, r = rules(v), n = level(v);
      list.querySelector('[data-rule="len"]').dataset.ok = r.len;
      list.querySelector('[data-rule="mix"]').dataset.ok = r.mix;
      meter.dataset.level = n;
      meter.querySelector(".pw-word").innerHTML = n ? `Strength: <b>${WORDS[n]}</b>` : "";
    };
    input.addEventListener("input", update); update();
    return update;
  }
  return { attach, rules, level };
})();
