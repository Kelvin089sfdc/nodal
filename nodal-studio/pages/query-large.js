// Nodal Studio · Data Export · Resultados grandes (más de LARGE_FROM filas o Bulk API 2.0)
// Las filas viven en un Web Worker, por bloques en IndexedDB. La página sólo recibe las que se
// ven; el filtro, el orden, las copias y las descargas se calculan en el worker.
import { Dataset, RowPages } from "../lib/dataset.js";
import { download, copyText, timestamp, toast, showError } from "../lib/ui.js";
import { isAbort } from "../lib/retry.js";
import { askSplit, partName, splitLimits } from "../lib/split-download.js";

/** Desde aquí un resultado de REST pasa a este modo (por debajo se puede editar en la tabla). */
export const LARGE_FROM = 50_000;
const COPY_MAX = 100_000;            // filas que se llevan al portapapeles
const COPY_IDS_MAX = 250_000;
const EXCEL_ROWS = 1_048_576;
const NUMERIC_TYPES = new Set(["int", "double", "currency", "percent", "long"]);

const fmt = (n) => n.toLocaleString();

export class LargeResults {
  constructor(owner) {
    this.owner = owner;
    this.count = 0;      // filas cargadas (sin las eliminadas)
    this.visible = 0;    // filas con el filtro actual
    this.sample = [];    // primeras filas, para reconocer las columnas de Ids
    this.task = null;
    this.data = new Dataset("query", { onCrash: (e) => showError(owner.els.error, e.message) });
    this.pages = new RowPages(this.data, (from, to) => owner.table.loaded(from, to), (r) => this._row(r));
  }

  /** Fila con la misma forma que las de la tabla en memoria, para pintarla con el mismo código. */
  _row({ cells, error }) {
    const flat = {};
    this.owner.columns.forEach((c, k) => (flat[c] = cells[k] ?? null));
    return { flat, raw: null, edits: null, saved: false, error };
  }

  // ======================= Carga =======================
  async appendRows(rows, columns) {
    const { count } = await this.data.call("appendRows", { rows, columns });
    await this._grown(count);
  }

  /** Lote de Bulk API 2.0. Devuelve cuántas filas traía. */
  async appendCsv(buffer) {
    const { count, added, columns } = await this.data.call("appendCsv", { buffer }, { transfer: [buffer] });
    this.owner.setColumns(columns);
    await this._grown(count);
    return added;
  }

  async _grown(count) {
    const first = !this.count && count;
    this.count = this.visible = count;
    if (first) this.sample = (await this.data.call("rows", { from: 0, to: 200 })).map((r) => this._row(r));
  }

  // ======================= Filtro y orden =======================
  /**
   * Ejecuta una operación larga del worker con progreso y Cancelar. Sólo hay una a la vez: la
   * nueva cancela la anterior. Devuelve undefined si se canceló.
   */
  async _task(step, fn) {
    this.task?.abort();
    const ctl = (this.task = new AbortController());
    const { progress } = this.owner;
    const timer = setTimeout(() => progress.start(step, () => ctl.abort()), 250); // las rápidas no parpadean
    try {
      return await fn({
        signal: ctl.signal,
        onProgress: (p) => this.task === ctl && progress.active && progress.update({ step: p.step === "sort" ? "Ordenando…" : step, done: p.rows, total: p.size, unit: "filas" }),
      });
    } catch (e) {
      if (!isAbort(e)) throw e;
      return undefined;
    } finally {
      clearTimeout(timer);
      if (this.task === ctl) {
        this.task = null;
        progress.stop();
      }
    }
  }

  /** Recalcula la vista en el worker. Devuelve false si se canceló o la sustituyó otra. */
  async applyView(filter, sort) {
    const res = await this._task("Filtrando…", (opts) => this.data.call("setView", { filter, sort: sort.col ? sort : null, dates: this.owner.dates }, opts));
    if (!res) return false;
    this.visible = res.visible;
    this.pages.invalidate();
    return true;
  }

  // ======================= Copiar, descargar e Ids =======================
  /** Tipos de las columnas simples, para que el JSON de Bulk lleve números y booleanos. */
  _types() {
    const types = {};
    for (const c of this.owner.columns) {
      const t = this.owner.fieldTypes.get(c.toLowerCase());
      if (NUMERIC_TYPES.has(t)) types[c] = "number";
      else if (t === "boolean") types[c] = "boolean";
    }
    return types;
  }

  async copy(kind) {
    if (this.visible > COPY_MAX) {
      return toast(`El portapapeles admite hasta ${fmt(COPY_MAX)} filas y hay ${fmt(this.visible)}: usa Descargar o aplica un filtro`, "error", 6000);
    }
    const res = await this._task("Preparando la copia…", (o) => this.data.call("export", { format: kind, to: "text", types: this._types(), dates: this.owner.dates }, o));
    if (!res) return;
    await copyText(res.text);
    toast(`${fmt(res.rows)} filas copiadas ${kind === "tsv" ? "para Excel" : `como ${kind.toUpperCase()}`}`);
  }

  async download(kind) {
    const res = await this._task("Generando el archivo…", (o) => this.data.call("export", { format: kind, to: "file", types: this._types(), dates: this.owner.dates }, o));
    if (!res) return toast("Descarga cancelada", "info");
    const name = `${this.owner.objectName || "query"}-${timestamp()}.${kind}`;
    download(name, res.file);
    toast(`${name} descargado · ${fmt(res.rows)} filas${kind === "csv" && res.rows >= EXCEL_ROWS ? ` (Excel sólo abre las primeras ${fmt(EXCEL_ROWS)})` : ""}`, "success", 4500);
  }

  /** CSV de las filas visibles repartido en varios archivos. */
  async downloadParts() {
    const { objectName, parts } = this.owner;
    const choice = await askSplit({ dates: this.owner.dates, title: `Descargar ${objectName || "resultados"} en partes`, detail: `${fmt(this.visible)} filas` });
    if (!choice) return;
    const res = await this._task("Generando los archivos…", (o) => this.data.call("exportParts", { limits: splitLimits(choice), dates: this.owner.dates }, o));
    if (!res) return toast("Descarga cancelada", "info");
    parts.reset();
    for (const p of res.parts) parts.add(partName(objectName, p.number, res.parts.length === 1), p);
    toast(`${fmt(res.rows)} filas descargadas en ${res.parts.length} ${res.parts.length === 1 ? "archivo" : "archivos"}`, "success", 4500);
  }

  /** Ids únicos de la columna en las filas visibles: { ids, dupes, empty } o undefined si se canceló. */
  ids(col) {
    return this._task("Reuniendo los Ids…", (o) => this.data.call("ids", { col }, o));
  }

  async idsToCopy(col) {
    const res = await this.ids(col);
    if (res && res.ids.length > COPY_IDS_MAX) {
      toast(`Hay ${fmt(res.ids.length)} Ids y el portapapeles admite ${fmt(COPY_IDS_MAX)}: aplica un filtro o descarga el CSV`, "error", 6000);
      return undefined;
    }
    return res;
  }

  async applyDeletion({ deleted, errors }) {
    const { removed, count } = await this.data.call("applyDeletion", { deleted: [...deleted], errors: [...errors] });
    this.count = count;
    return removed;
  }

  dispose() {
    this.task?.abort();
    this.task = null; // la barra de progreso ya es de la siguiente consulta
    this.data.dispose();
  }
}
