// Nodal Studio · Tabla virtual: en el DOM sólo están las filas que se ven (más un margen).
//
// Es una <table> normal con una fila de relleno encima y otra debajo. Todas las filas miden lo
// mismo. Los navegadores no admiten elementos de decenas de millones de píxeles, así que por
// encima de MAX_PX el alto se comprime: la rueda y el teclado siguen avanzando fila a fila y
// arrastrar la barra lleva a la posición proporcional.
//
// El borde derecho de cada cabecera se arrastra para cambiar el ancho de su columna.
import { h, pageZoom } from "./ui.js";

const MAX_PX = 8_000_000;
const OVERSCAN = 12;
const MEASURE_ROWS = 60;       // filas que se pintan la primera vez para medir las columnas
const MAX_COL = 460;
const MIN_COL = 56;
const SPARE = 1.15;            // holgura: las filas siguientes pueden tener valores algo más largos
const SETTLE_MS = 160;

export class VirtualTable {
  /**
   * wrap: contenedor con desplazamiento · grid: <table>
   * peek(i): datos de la fila o undefined si aún no están · ensure(desde, hasta): pedirlos
   * renderRow(datos, i): <tr> · onRemove(tr): antes de quitar del DOM una fila que salió de la vista
   */
  constructor({ wrap, grid, peek, ensure, renderRow, onRemove }) {
    Object.assign(this, { wrap, grid, peek, ensure, renderRow, onRemove });
    this.count = 0;
    this.columns = 0;
    this.rowH = 36;
    this.headH = 0;
    this.top = 0;           // posición virtual en píxeles
    this.last = 0;          // último scrollTop procesado
    this.shown = new Map(); // índice → <tr>
    this.frozen = false;    // anchos de columna ya fijados
    this.widths = [];       // ancho de cada columna, en píxeles
    this.wheelAt = 0;       // último movimiento de rueda o trackpad
    grid.classList.add("vgrid");
    wrap.classList.add("vwrap");
    this.above = h("tr", { class: "vt-pad", "aria-hidden": "true" }, h("td", {}));
    this.below = h("tr", { class: "vt-pad", "aria-hidden": "true" }, h("td", {}));
    this.body = document.createElement("tbody");
    wrap.addEventListener("wheel", () => (this.wheelAt = performance.now()), { passive: true });
    wrap.addEventListener("scroll", () => this._onScroll(), { passive: true });
    // Una celda recortada muestra su contenido completo al pasar el cursor.
    grid.addEventListener("mouseover", (e) => {
      const td = e.target.closest?.("td");
      if (td && !td.title && td.scrollWidth > td.clientWidth + 1) td.title = td.textContent.slice(0, 2000);
    });
    grid.addEventListener("pointerdown", (e) => this._startResize(e));
    // Soltar el divisor no cuenta como un clic en la cabecera (ordenaría la columna).
    grid.addEventListener("click", (e) => e.target.closest?.(".col-resize") && e.stopImmediatePropagation(), true);
    this.observer = new ResizeObserver(() => {
      this._measureRow(); // la escala de la interfaz puede haber cambiado
      this._paint();
    });
    this.observer.observe(wrap);
  }

  /** Alto de todas las filas, real y comprimido. */
  get _full() {
    return this.count * this.rowH;
  }

  get _height() {
    return Math.min(MAX_PX, this._full);
  }

  get _view() {
    return Math.max(this.rowH, this.wrap.clientHeight - this.headH);
  }

  /**
   * Nueva cabecera (<tr>) y número de columnas. Vuelve a medir los anchos.
   * Sin keepScroll, la tabla vuelve al principio.
   */
  setHeader(headRow, { keepScroll = false } = {}) {
    this._removeAll();
    this.count = 0; // setCount() vuelve a llenar la tabla con las columnas nuevas
    this.columns = headRow.cells.length;
    this.frozen = false;
    for (const p of ["width", "minWidth", "tableLayout"]) this.grid.style[p] = "";
    this.above.firstChild.colSpan = this.below.firstChild.colSpan = this.columns;
    const thead = document.createElement("thead");
    thead.append(this._resizable(headRow));
    this.body.replaceChildren(this.above, this.below);
    this.grid.replaceChildren(thead, this.body);
    this.headH = thead.offsetHeight;
    if (!keepScroll) this._jump(0);
  }

  /** Sustituye sólo la fila de cabecera (p. ej. el indicador de orden) sin tocar los anchos. */
  replaceHeader(headRow) {
    this.grid.tHead.replaceChildren(this._resizable(headRow));
  }

  // ======================= Ancho de las columnas =======================
  /** Añade el divisor a cada cabecera, salvo a la del número de fila. */
  _resizable(headRow) {
    for (const th of [...headRow.cells].slice(1)) th.append(h("span", { class: "col-resize" }));
    return headRow;
  }

  _startResize(e) {
    const handle = e.target.closest?.(".col-resize");
    if (!handle || e.button !== 0 || !this.frozen) return;
    e.preventDefault();
    const c = handle.parentElement.cellIndex;
    const cols = this.grid.querySelector("colgroup").children;
    // La tabla pudo estirarse hasta el ancho del contenedor: se parte de los anchos reales.
    const zoom = pageZoom();
    this.widths = [...this.grid.tHead.rows[0].cells].map((th) => th.getBoundingClientRect().width / zoom);
    this.widths.forEach((w, i) => (cols[i].style.width = `${w}px`));
    this.grid.style.minWidth = "0";
    this._fitGrid();
    const from = this.widths[c];
    const x = e.clientX;
    const move = (ev) => {
      this.widths[c] = Math.max(MIN_COL, from + (ev.clientX - x) / zoom);
      cols[c].style.width = `${this.widths[c]}px`;
      this._fitGrid();
    };
    handle.classList.add("is-active");
    handle.setPointerCapture(e.pointerId);
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", () => {
      handle.removeEventListener("pointermove", move);
      handle.classList.remove("is-active");
    }, { once: true });
  }

  _fitGrid() {
    this.grid.style.width = `${this.widths.reduce((a, b) => a + b, 0)}px`;
  }

  setCount(n) {
    this.count = n;
    this.grid.setAttribute("aria-rowcount", String(n + 1));
    this.top = Math.min(this.top, Math.max(0, this._full - this._view));
    this._paint();
    this._sync();
  }

  /** Vacía la tabla. */
  clear() {
    this._removeAll();
    this.count = 0;
    this.grid.replaceChildren();
  }

  /** Vuelve a pintar las filas visibles (los datos cambiaron). */
  refresh() {
    for (const [i] of this.shown) this.refreshRow(i);
    this._paint();
  }

  refreshRow(i) {
    const old = this.shown.get(i);
    if (!old || i >= this.count) return;
    const tr = this._make(i);
    old.replaceWith(tr);
    this.shown.set(i, tr);
  }

  /** Llegaron las filas [desde, hasta): sustituye las que se habían pintado sin datos. */
  loaded(from, to) {
    for (const [i] of this.shown) if (i >= from && i < to) this.refreshRow(i);
    this._measure();
  }

  scrollToTop() {
    this._jump(0);
    this._paint();
  }

  /** Lleva la fila i al centro de la vista. */
  scrollToRow(i) {
    this._jump(Math.min(Math.max(0, this._full - this._view), Math.max(0, i * this.rowH - this._view / 2)));
  }

  /** <tr> visible de la fila i, o null. */
  rowEl(i) {
    return this.shown.get(i) || null;
  }

  // ======================= Desplazamiento =======================
  _jump(top) {
    this.top = top;
    this._sync();
  }

  /** Coloca la barra en el punto proporcional a la posición virtual, sin que se mueva lo que se ve. */
  _sync() {
    const range = Math.max(0, this._full - this._view);
    const px = Math.max(0, this._height - this._view);
    const want = range ? (this.top / range) * px : 0;
    if (Math.abs(this.wrap.scrollTop - want) > 1) this.wrap.scrollTop = want;
    this.last = this.wrap.scrollTop;
    this._paint();
  }

  _onScroll() {
    const at = this.wrap.scrollTop;
    const delta = at - this.last;
    this.last = at;
    if (!delta) return this._paint(); // sólo horizontal, o movimiento propio de _sync
    const range = Math.max(0, this._full - this._view);
    const px = Math.max(1, this._height - this._view);
    const edge = at <= 0 ? 0 : at >= px - 1 ? range : null;
    if (this._full <= MAX_PX) this.top = at;
    // Un salto grande es de la barra (posición proporcional), salvo que venga de una rueda rápida.
    else if (Math.abs(delta) > this._view * 1.5 && performance.now() - this.wheelAt > 250) this.top = (at / px) * range;
    else this.top += delta;
    // En los extremos de la barra se está de verdad al principio o al final sólo si la posición coincide.
    if (edge != null && Math.abs(this.top - edge) < this._view * 2) this.top = edge;
    this.top = Math.min(range, Math.max(0, this.top));
    this._paint();
    if (this._full <= MAX_PX) return;
    if (edge != null) return this._sync();
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._sync(), SETTLE_MS);
  }

  // ======================= Pintado =======================
  _make(i) {
    const data = this.peek(i);
    let tr;
    if (data === undefined) {
      tr = h("tr", { class: "vt-wait" }, h("td", { class: "rownum" }, (i + 1).toLocaleString()));
      for (let c = 1; c < this.columns; c++) tr.append(h("td", { class: "null" }, c === 1 ? "…" : ""));
    } else tr = this.renderRow(data, i);
    tr.setAttribute("aria-rowindex", String(i + 2));
    return tr;
  }

  _drop(i, tr) {
    this.shown.delete(i);
    this.onRemove?.(tr);
    tr.remove();
  }

  _removeAll() {
    for (const [i, tr] of [...this.shown]) this._drop(i, tr);
  }

  _paint() {
    if (!this.grid.tHead || this._painting) return;
    this._painting = true;
    try {
      const { count, rowH } = this;
      const first = Math.max(0, Math.floor(this.top / rowH) - OVERSCAN);
      const visible = Math.ceil(this._view / rowH) + 1 + OVERSCAN * 2;
      const last = Math.min(count, first + Math.max(visible, this.frozen ? 0 : MEASURE_ROWS));
      this.ensure?.(first, last, count);

      for (const [i, tr] of [...this.shown]) if (i < first || i >= last) this._drop(i, tr);
      let ref = this.above;
      for (let i = first; i < last; i++) {
        let tr = this.shown.get(i);
        if (!tr) {
          tr = this._make(i);
          this.shown.set(i, tr);
          ref.after(tr);
        }
        ref = tr;
      }
      // Los rellenos sitúan las filas respecto a la barra comprimida.
      const offset = this._full > MAX_PX ? this.top - this.wrap.scrollTop : 0;
      const before = Math.max(0, first * rowH - offset);
      this.above.firstChild.style.height = `${before}px`;
      this.above.hidden = before <= 0;
      const after = Math.max(0, this._height - before - (last - first) * rowH);
      this.below.firstChild.style.height = `${after}px`;
      this.below.hidden = after <= 0;
    } finally {
      this._painting = false;
    }
    this._measure();
  }

  /**
   * Con las primeras filas en el DOM fija el alto de fila y el ancho de cada columna, para que
   * no cambien al desplazarse.
   */
  _measure() {
    if (this.frozen || !this.shown.size || !this.wrap.clientWidth) return;
    const rows = [...this.shown.values()];
    if (rows.some((tr) => tr.classList.contains("vt-wait"))) return;
    this.frozen = true;
    const zoom = pageZoom();
    const widths = (this.widths = [...this.grid.tHead.rows[0].cells].map((c) => Math.min(MAX_COL, Math.ceil((c.getBoundingClientRect().width / zoom) * SPARE))));
    // La columna del número de fila deja sitio para el mayor.
    const digits = this.count.toLocaleString().length;
    widths[0] = Math.max(widths[0], digits * 8 + 22);
    this.grid.prepend(h("colgroup", {}, widths.map((w) => h("col", { style: `width:${w}px` }))));
    this.grid.style.tableLayout = "fixed";
    this._fitGrid();
    this._measureRow();
    this._paint();
  }

  /** Alto real de las filas y de la cabecera: a ciertas escalas el borde se redondea a un píxel. */
  _measureRow() {
    const row = this.frozen && this.shown.values().next().value;
    const height = row ? row.getBoundingClientRect().height / pageZoom() : 0;
    if (!height) return;
    if (Math.abs(height - this.rowH) > 0.01) this.rowH = height;
    this.headH = this.grid.tHead.offsetHeight;
  }
}
