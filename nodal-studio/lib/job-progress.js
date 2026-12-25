// Nodal Studio · Barra de progreso de una operación larga: registros, lotes, tiempo transcurrido y Cancelar.
import { h } from "./ui.js";

const fmt = (n) => Math.round(n).toLocaleString();

function clock(ms) {
  const s = Math.floor(ms / 1000);
  const two = (n) => String(n).padStart(2, "0");
  return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

export class JobProgress {
  /** root: contenedor vacío (se oculta cuando no hay nada en marcha). */
  constructor(root) {
    this.root = root;
    root.classList.add("job");
    this.fill = h("div");
    this.bar = h("div", { class: "progress job-bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100" }, this.fill);
    this.step = h("b", { class: "job-step", "aria-live": "polite" });
    this.facts = h("span", { class: "job-facts" });
    this.note = h("span", { class: "job-note" });
    this.cancel = h("button", { class: "btn btn-sm btn-destructive-text", type: "button", "data-icon": "x" }, "\u00a0Cancelar");
    this.cancel.addEventListener("click", () => this.onCancel?.());
    root.replaceChildren(h("div", { class: "job-row" }, this.step, this.facts, this.note, h("span", { class: "spacer" }), this.cancel), this.bar);
    globalThis.NodalIcons?.hydrate(root);
    root.hidden = true;
  }

  get active() {
    return !this.root.hidden;
  }

  /** onCancel: acción del botón Cancelar (null: la operación no se puede cancelar). */
  start(step, onCancel = null) {
    this.t0 = performance.now();
    this.data = {};
    this.onCancel = onCancel;
    this.cancel.hidden = !onCancel;
    this.cancel.disabled = false;
    this.cancel.lastChild.textContent = "\u00a0Cancelar";
    this.root.hidden = false;
    this.update({ step });
    clearInterval(this.timer);
    this.timer = setInterval(() => this._render(), 1000);
  }

  /**
   * data: { step, done, total, unit, batch, batches, batchName, failed, note, percent }.
   * Sin total ni percent la barra queda en modo indeterminado. Lo que no se indica se conserva.
   */
  update(data) {
    Object.assign(this.data, data);
    if (!this._raf) this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this._render();
    });
  }

  cancelling(text = "Cancelando…") {
    this.cancel.disabled = true;
    this.cancel.lastChild.textContent = "\u00a0Cancelando…";
    this.update({ step: text });
  }

  stop() {
    clearInterval(this.timer);
    this.onCancel = null;
    this.root.hidden = true;
  }

  get elapsed() {
    return performance.now() - this.t0;
  }

  _render() {
    if (this.root.hidden) return;
    const { step, done, total, unit = "registros", batch, batches, batchName = "lote", failed, note, percent } = this.data;
    const pct = total ? Math.min(100, ((done || 0) / total) * 100) : percent ?? null;
    this.bar.classList.toggle("is-busy", pct == null);
    this.fill.style.width = pct == null ? "" : `${pct}%`;
    if (pct == null) this.bar.removeAttribute("aria-valuenow");
    else this.bar.setAttribute("aria-valuenow", String(Math.floor(pct)));
    if (this.step.textContent !== step) this.step.textContent = step || "";
    this.bar.setAttribute("aria-label", step || "Progreso");
    this.facts.textContent = [
      done != null && (total ? `${fmt(done)} de ${fmt(total)} ${unit} (${Math.floor(pct)} %)` : `${fmt(done)} ${unit}`),
      batch != null && (batches ? `${batchName} ${fmt(batch)} de ${fmt(batches)}` : `${batchName} ${fmt(batch)}`),
      failed ? `${fmt(failed)} con error` : null,
      clock(this.elapsed),
    ].filter(Boolean).join(" · ");
    this.note.textContent = note || "";
  }
}
