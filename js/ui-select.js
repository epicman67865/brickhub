// <bh-select>: a nicer dropdown that shows a picture and a description for each choice.
// Use it like a <select>: put <option value="..." data-icon="..." data-desc="...">Label</option>
// inside, read/write .value, and listen for "change". data-icon can be an image URL/data URL,
// a #rrggbb color (shown as a swatch) or an emoji. A disabled option with value "" is shown
// when the value is "" (e.g. "Mixed" for multi-selections).
class BhSelect extends HTMLElement {
  connectedCallback() {
    if (this._ready) return;
    this._ready = true;
    this.btn = document.createElement("button");
    this.btn.type = "button";
    this.btn.className = "bh-sel-btn";
    this.prepend(this.btn);
    this.menu = document.createElement("div");
    this.menu.className = "bh-sel-menu";
    this.menu.hidden = true;
    document.body.append(this.menu);
    this.btn.addEventListener("click", () => (this.menu.hidden ? this.open() : this.close()));
    this.btn.addEventListener("keydown", (e) => this.key(e));
    // Re-draw when options are added or removed (only direct children, so drawing the button never loops).
    new MutationObserver(() => this.render()).observe(this, { childList: true });
    this.render();
  }
  disconnectedCallback() { this.menu?.remove(); this._ready = false; }

  get options() { return [...this.querySelectorAll(":scope > option")]; }
  get value() { return this._value ?? this.options.find((o) => !o.disabled)?.value ?? ""; }
  set value(v) { this._value = String(v); this.render(); }

  icon(o) {
    const icon = o?.dataset.icon || "";
    const span = document.createElement("span");
    span.className = "bh-ic";
    if (/^(data:|https?:|\.?\/)/.test(icon)) { const img = document.createElement("img"); img.src = icon; img.alt = ""; span.append(img); }
    else if (/^#[0-9a-f]{6}$/i.test(icon)) { span.classList.add("swatch"); span.style.background = icon; }
    else span.textContent = icon;
    return span;
  }

  render() {
    if (!this.btn) return;
    const o = this.options.find((x) => x.value === this.value);
    const label = document.createElement("span");
    label.className = "bh-lbl";
    label.textContent = o ? o.textContent : "";
    const caret = document.createElement("span");
    caret.className = "bh-caret";
    caret.textContent = "▾";
    this.btn.replaceChildren(...(o?.dataset.icon ? [this.icon(o)] : []), label, caret);
    if (!this.menu.hidden) this.fillMenu();
  }

  fillMenu() {
    this.menu.replaceChildren(...this.options.filter((o) => !o.disabled).map((o) => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "bh-item" + (o.value === this.value ? " on" : "");
      item.dataset.value = o.value;
      const text = document.createElement("span");
      text.className = "bh-text";
      const name = document.createElement("b");
      name.textContent = o.textContent;
      text.append(name);
      if (o.dataset.desc) { const d = document.createElement("small"); d.textContent = o.dataset.desc; text.append(d); }
      item.append(this.icon(o), text);
      item.addEventListener("click", () => this.pick(o.value));
      return item;
    }));
  }

  open() {
    document.querySelectorAll(".bh-sel-menu").forEach((m) => { if (m !== this.menu) m.hidden = true; });
    this.fillMenu();
    this.menu.hidden = false;
    const r = this.btn.getBoundingClientRect();
    const h = this.menu.offsetHeight;
    const below = window.innerHeight - r.bottom;
    this.menu.style.minWidth = `${Math.max(r.width, 220)}px`;
    this.menu.style.left = `${Math.min(r.left, window.innerWidth - this.menu.offsetWidth - 8)}px`;
    this.menu.style.top = `${below < h + 8 && r.top > below ? Math.max(8, r.top - h - 4) : r.bottom + 4}px`;
    this.menu.querySelector(".on")?.scrollIntoView({ block: "nearest" });
    this._outside = (e) => { if (!this.contains(e.target) && !this.menu.contains(e.target)) this.close(); };
    setTimeout(() => document.addEventListener("pointerdown", this._outside), 0);
  }
  close() {
    this.menu.hidden = true;
    document.removeEventListener("pointerdown", this._outside);
  }
  pick(v) {
    this.close();
    this.btn.focus();
    if (v === this.value) return;
    this.value = v;
    this.dispatchEvent(new Event("change", { bubbles: true }));
  }
  key(e) {
    const opts = this.options.filter((o) => !o.disabled);
    const i = opts.findIndex((o) => o.value === this.value);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const next = opts[Math.max(0, Math.min(opts.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
      if (next) this.pick(next.value);
    } else if (e.key === "Escape") this.close();
  }
}
if (!customElements.get("bh-select")) customElements.define("bh-select", BhSelect);
