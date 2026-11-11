"use strict";
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const OTHER = "__other";

  function labelOf(input) {
    const span = input.closest("label")?.querySelector(":scope > span");
    return span ? span.firstChild?.textContent.trim() || span.textContent.trim() : input.name;
  }

  function mount(input) {
    if (input._picks) return input._picks;
    const add = input.hasAttribute("data-picks-add");
    const box = document.createElement("div");
    box.className = "picks";
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", labelOf(input));
    const host = input.closest(".pw") || input;
    host.parentNode.insertBefore(box, host);
    const p = { input, box, add, list: [], other: false };
    input._picks = p;
    box.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-v]");
      if (b) choose(p, b.dataset.v);
    });
    input.addEventListener("input", () => { if (!add) mark(p); });
    set(input, (input.dataset.picks || input.dataset.picksAdd || "").split("|").filter(Boolean));
    return p;
  }

  function set(input, list) {
    const p = input._picks || mount(input);
    p.list = list;
    p.box.innerHTML = list.map((v) => `<button type="button" class="pick" data-v="${esc(v)}"${p.add ? "" : ' aria-pressed="false"'}>${p.add ? "+ " : ""}${esc(v)}</button>`).join("")
      + (p.add ? "" : `<button type="button" class="pick" data-v="${OTHER}" aria-pressed="false">Other</button>`);
    p.box.hidden = !list.length;
    p.other = false;
    sync(input);
  }

  function sync(input) {
    const p = input._picks;
    if (!p || p.add) return;
    const v = input.value.trim();
    p.other = p.other || (v !== "" && !p.list.includes(v));
    mark(p);
  }

  function mark(p) {
    const v = p.input.value.trim();
    const listed = p.list.includes(v);
    p.box.querySelectorAll("button[data-v]").forEach((b) => {
      b.setAttribute("aria-pressed", b.dataset.v === OTHER ? String(p.other && !listed) : String(listed && b.dataset.v === v));
    });
    const field = p.input.closest(".pw") || p.input;
    field.hidden = p.list.length > 0 && !(p.other && !listed);
  }

  function choose(p, v) {
    const input = p.input;
    if (p.add) {
      const text = input.value.trim();
      if (!text.toLowerCase().includes(v.toLowerCase())) {
        input.value = (text ? text.replace(/[.\s]*$/, ". ") : "") + v + ". ";
      }
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    } else if (v === OTHER) {
      p.other = true;
      if (p.list.includes(input.value.trim())) input.value = "";
      mark(p);
      input.focus();
    } else {
      p.other = false;
      input.value = input.value.trim() === v && !input.required ? "" : v;
      mark(p);
    }
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  window.Picks = { mount, set, sync };
  document.querySelectorAll("[data-picks], [data-picks-add]").forEach(mount);
})();
