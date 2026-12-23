// Nodal · Tabla de resultados de Data Export
// Ordenación, filtro en vivo, edición inline (sObject Collections PATCH), acciones
// rápidas en celdas de ID y exportación (Excel/TSV, CSV, JSON y Copy IDs).
//
// Rendimiento: la tabla es virtual (sólo existen en el DOM las filas que se ven), los eventos
// son delegados y al editar se repinta una sola fila. Hasta LARGE_FROM filas de REST están en
// memoria y se pueden editar; los resultados mayores y los de Bulk API 2.0 viven en un
// worker (query-large.js) y son de sólo lectura.
import { isFatalApiError, isRecordId, toId18 } from "../lib/salesforce-api.js";
import { h, toast, setBadge, showError, hideError, copyText, download, sortIndicator, toDelimited, timestamp, confirmInProduction } from "../lib/ui.js";
import { renderJson } from "../lib/json-view.js";
import { VirtualTable } from "../lib/virtual-table.js";
import { dateFormatter, formatDates, isoTime, normalizeDates } from "../lib/date-format.js";
import { getDates, onDatesChange } from "../lib/date-prefs.js";
import { openDeleteDialog } from "./query-delete.js";
import { LargeResults, LARGE_FROM } from "./query-large.js";

const ID_PREFS_KEY = "nodal.qe.idCopy"; // chrome.storage.local: { format }

/** Formatos de Copy IDs. */
const ID_FORMATS = {
  in: { label: "SOQL IN", join: (ids) => ids.map((id) => `'${id}'`).join(", ") },
  inParen: { label: "SOQL IN ( )", join: (ids) => `(${ids.map((id) => `'${id}'`).join(", ")})` },
  lines: { label: "uno por línea", join: (ids) => ids.join("\n") },
  csv: { label: "CSV", join: (ids) => ids.join(",") },
};
const NO_EDIT_TYPES = new Set(["id", "address", "location", "base64", "anyType", "complexvalue", "json", "encryptedstring"]);
const NUMBER_TYPES = new Set(["int", "double", "currency", "percent", "long"]);
const Icons = globalThis.NodalIcons;
const local = () => globalThis.NodalCompat.api.storage.local;

const isSubquery = (v) => v && typeof v === "object" && Array.isArray(v.records);

function stripAttributes(obj) {
  if (Array.isArray(obj)) return obj.map(stripAttributes);
  if (!obj || typeof obj !== "object") return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (k !== "attributes") out[k] = stripAttributes(v);
  return out;
}

/** Campos de relación del SELECT principal: [["Owner", "Name"], ["c", "Account", "Name"]…] */
function selectPaths(soql) {
  let s = String(soql || "").replace(/'(?:\\.|[^'\\])*'/g, "''");
  for (let prev = null; prev !== s; ) {
    prev = s;
    s = s.replace(/\([^()]*\)/g, " "); // subconsultas y funciones
  }
  const m = /^\s*select\s+([\s\S]+?)\s+from\s/i.exec(s);
  return m ? m[1].split(",").map((x) => x.trim()).filter((x) => /^\w+(\.\w+)+$/.test(x)).map((x) => x.split(".")) : [];
}

/**
 * Aplana relaciones padre (Owner.Name); deja subconsultas y campos compuestos como objeto.
 * Anota en relations las claves que son relaciones.
 */
function flatten(rec, relations, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(rec)) {
    if (k === "attributes") continue;
    const key = prefix + k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      if (isSubquery(v)) out[key] = v;
      else if (v.attributes) {
        relations.add(key);
        flatten(v, relations, key + ".", out);
      } else out[key] = v;
    } else out[key] = v;
  }
  return out;
}

/** Texto de un valor. fmt: formato corto de las fechas (ver lib/date-format.js), o null. */
function exportValue(v, fmt = null) {
  if (v == null) return "";
  if (typeof v === "string") return fmt ? fmt(v) : v;
  if (isSubquery(v)) return JSON.stringify(formatDates(stripAttributes(v.records), fmt));
  if (typeof v === "object") return JSON.stringify(formatDates(v, fmt));
  return String(v);
}

/** Por qué no se puede guardar lo escrito en una celda ("" si es válido). */
function inputProblem(input, f) {
  // El navegador entrega "" para un valor a medias: sin esta comprobación se guardaría como vacío.
  if (input.validity?.badInput) return NUMBER_TYPES.has(f.type) ? "El número no es válido" : "La fecha está incompleta o no es válida";
  if (f.type === "reference" && input.value.trim() && !isRecordId(input.value.trim())) return "Introduce un Id de 15 o 18 caracteres";
  return "";
}

/** Quita de la fila el valor por corregir de una columna. */
function dropDraft(r, col) {
  if (!r.drafts || !(col in r.drafts)) return;
  delete r.drafts[col];
  if (!Object.keys(r.drafts).length) r.drafts = null;
}

const pad = (n) => String(n).padStart(2, "0");
const fmtMs = (ms) => `${Math.round(ms).toLocaleString()} ms`;
const parseSfDate = (s) => new Date(String(s).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
/** Mismo instante al segundo (el editor no muestra milisegundos y Salesforce usa otro formato). */
const sameInstant = (a, b) => Math.floor(parseSfDate(a) / 1000) === Math.floor(parseSfDate(b) / 1000);
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Valor con el que se ordena: las fechas con hora, por su instante y no por su texto. */
const sortValue = (v) => {
  const time = isoTime(v);
  return Number.isNaN(time) ? v : time;
};

function compare(a, b) {
  const an = a == null || a === "";
  const bn = b == null || b === "";
  if (an || bn) return an && bn ? 0 : an ? 1 : -1; // nulos siempre al final
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? -1 : 1;
  return collator.compare(exportValue(a), exportValue(b));
}

export class ResultsTable {
  /**
   * progress: barra de progreso (JobProgress) para las operaciones largas sobre los resultados.
   * parts: lista de archivos (PartsList) de la descarga en partes.
   */
  constructor({ host, getApi, els, onRerun, progress, parts }) {
    this.host = host;
    this.progress = progress;
    this.parts = parts;
    this.large = null;           // LargeResults cuando las filas viven en el worker
    this.fieldTypes = new Map(); // campo del objeto principal → tipo
    this.getApi = getApi;
    this.els = els;
    this.onRerun = onRerun;      // volver a ejecutar la consulta (tras eliminar registros)
    this.deleting = false;
    this.meta = {};
    this.rows = [];
    this.columns = [];
    this.colSet = new Set();
    this.view = [];
    this.totalSize = 0;
    this.elapsed = 0;
    this.sort = { col: null, dir: 1 };
    this.editable = new Map();   // columna → describe del campo
    this.saving = false;
    this.state = "idle";
    this.idColumn = null;        // columna elegida para Copy IDs (null = automática)
    this._viewDirty = true;      // hay que recalcular filtro/orden
    this._headKey = "";          // columnas con las que se pintó la cabecera
    this._editing = null;        // celda en edición: { input, finish }
    this._editCols = new Set();
    this._idColSet = new Set();
    this._resetColumns("");
    this.table = new VirtualTable({
      wrap: els.wrap,
      grid: els.grid,
      peek: (i) => (this.large ? this.large.pages.peek(i) : this.view[i]),
      ensure: (from, to, n) => this.large?.pages.ensure(from, to, n),
      renderRow: (r, i) => this._rowEl(r, i),
      // Si la fila que se está editando sale de la vista, se guarda lo escrito (o queda por corregir).
      onRemove: (tr) => tr.contains(this._editing?.input) && this._editing.finish(true),
    });
    this.dates = normalizeDates(null); // formato de las fechas (Options › Data Export)
    this._fmt = null;
    this._bind();
    this._bindGrid();
    this._loadIdPrefs();
    getDates().then((p) => this._setDates(p));
    onDatesChange((p) => this._setDates(p));
    this.render();
  }

  async _loadIdPrefs() {
    try {
      const v = (await local().get(ID_PREFS_KEY))[ID_PREFS_KEY];
      if (v?.format && ID_FORMATS[v.format]) this.els.idFormat.value = v.format;
    } catch {
      /* sin storage: formato predeterminado */
    }
  }

  /** Cambió el formato de las fechas: sólo afecta a lo que se muestra y se exporta. */
  _setDates(prefs) {
    this.dates = prefs;
    this._fmt = dateFormatter(prefs);
    this._viewDirty = true;
    for (const r of this.rows) r.text = null; // el filtro también busca en la fecha corta
    if (this.large && this.els.filter.value.trim()) this._changeView();
    this.render();
  }

  get count() {
    return this.large ? this.large.count : this.rows.length;
  }

  get visibleCount() {
    return this.large ? this.large.visible : this._visible().length;
  }

  /** Nombre canónico del objeto principal (el del FROM puede venir en minúsculas). */
  get objectName() {
    return this.meta.object || this.meta.sobject;
  }

  hasEdits() {
    return this.rows.some((r) => r.edits || r.drafts);
  }

  // ======================= Ciclo de vida =======================
  reset(meta) {
    this._editing?.finish(false);
    this.large?.dispose();
    this.large = null;
    this.meta = meta;
    this.rows = [];
    this.view = [];
    this._resetColumns(meta.soql);
    this.editable = new Map();
    this.fieldTypes = new Map();
    this.totalSize = 0;
    this.elapsed = 0;
    this.sort = { col: null, dir: 1 };
    this.state = "running";
    this.idColumn = null;
    this.els.filter.value = "";
    this._headKey = "";
    if (meta.bulk) this.large = new LargeResults(this);
    this._viewDirty = true;
    this._loadEditable(meta);
    this.render();
  }

  _resetColumns(soql) {
    this.columns = [];
    this.colSet = new Set();
    this._colLower = new Map();   // columna en minúsculas → columna
    this._relations = new Set();  // claves que son relaciones padre: nunca son una columna
    this._paths = selectPaths(soql);
    this._hasChildren = false;    // algún registro trae subconsultas
  }

  _addColumn(k) {
    const low = k.toLowerCase();
    const prev = this._colLower.get(low);
    if (prev === k) return;
    this._colLower.set(low, k);
    this.colSet.add(k);
    if (prev === undefined) {
      this.columns.push(k);
      return;
    }
    // Se añadió con las mayúsculas de la SOQL y ahora llega el nombre real.
    this.colSet.delete(prev);
    this.columns[this.columns.indexOf(prev)] = k;
    if (this.sort.col === prev) this.sort.col = k;
  }

  /** Columnas de un resultado de Bulk API 2.0 (las de la cabecera del CSV). */
  setColumns(columns) {
    if (this.columns.length) return;
    this.columns = [...columns];
    this.colSet = new Set(columns);
  }

  /** Columnas de la SOQL que cuelgan de una relación vacía: con Account = null, "Account.Name". */
  _relationPaths(key) {
    const segs = key.toLowerCase().split(".");
    for (const off of [0, 1]) { // 1: la ruta empieza por el objeto o su alias (c.Account.Name)
      const found = this._paths.filter((p) => p.length > segs.length + off && segs.every((s, i) => s === p[i + off].toLowerCase()));
      if (found.length) return found.map((p) => `${key}.${p.slice(off + segs.length).join(".")}`);
    }
    return [];
  }

  /** Añade una página de REST. Devuelve una promesa: esperarla evita acumular páginas sin guardar. */
  async append(records, totalSize, { signal } = {}) {
    this.totalSize = totalSize ?? this.totalSize;
    if (!this.large && this.totalSize <= LARGE_FROM) {
      for (const raw of records) this.rows.push({ flat: this._ingest(raw), raw, text: null, edits: null, error: null, saved: false });
      this._viewDirty = true;
      this._renderSoon();
      return;
    }
    this.large ||= new LargeResults(this);
    const { large } = this;
    // Las filas se guardan ya sin el registro original: las subconsultas deben ir completas.
    if (records.some((r) => Object.values(r).some(isSubquery))) await this._completeChildren(records, { signal });
    const flats = records.map((raw) => this._ingest(raw));
    const columns = [...this.columns];
    const cells = flats.map((flat) => columns.map((c) => (isSubquery(flat[c]) ? stripAttributes(flat[c].records) : flat[c] ?? null)));
    if (large !== this.large) return;
    await large.appendRows(cells, columns);
    this._renderSoon();
  }

  /** Lote de resultados de Bulk API 2.0. Devuelve cuántas filas traía. */
  async appendCsv(buffer, total) {
    this.totalSize = total;
    const added = await this.large.appendCsv(buffer);
    this._renderSoon();
    return added;
  }

  /** Aplana un registro y da de alta sus columnas. */
  _ingest(raw) {
    let known = this._relations.size;
    const flat = flatten(raw, this._relations);
    // En los resultados grandes las filas ya guardadas dependen de la posición de cada columna: no se quita ninguna.
    if (this._relations.size !== known && !this.large) {
      known = this._relations.size;
      // Una relación que llegó vacía en filas anteriores pudo quedar como columna.
      for (const k of this.columns.filter((c) => this._relations.has(c))) {
        this.columns.splice(this.columns.indexOf(k), 1);
        this.colSet.delete(k);
        this._colLower.delete(k.toLowerCase());
      }
    }
    for (const k of Object.keys(flat)) {
      const v = flat[k];
      if (v && !this._hasChildren && isSubquery(v)) this._hasChildren = true;
      if (this.colSet.has(k) || this._relations.has(k)) continue;
      const paths = v === null ? this._relationPaths(k) : [];
      if (paths.length) {
        this._relations.add(k);
        paths.forEach((p) => this._addColumn(p));
      } else this._addColumn(k);
    }
    return flat;
  }

  finish(elapsed, outcome = "done") {
    this.elapsed = elapsed;
    this.state = outcome;
    if (outcome === "done") {
      const n = this.count;

      if (n === 0 && this.totalSize > 0) setBadge(this.els.status, "success", `COUNT() = ${this.totalSize.toLocaleString()}`);
      else setBadge(this.els.status, n ? "success" : "neutral", plural(n, "registro", "registros"));
    }
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
    this.render();
  }

  /** Campos editables: columnas simples del objeto principal con Id en los resultados. */
  async _loadEditable(meta) {
    const sf = this.getApi();
    if (!sf || !meta.sobject || meta.aggregate) return;
    try {
      const d = await sf.describe(meta.sobject, meta.tooling);
      if (this.meta !== meta) return;
      meta.object = d.name;
      for (const f of d.fields) {
        this.fieldTypes.set(f.name.toLowerCase(), f.type);
        if (f.updateable && !NO_EDIT_TYPES.has(f.type)) this.editable.set(f.name.toLowerCase(), f);
      }
      this.render();
    } catch {
      /* sin describe: la tabla queda de sólo lectura */
    }
  }

  _fieldFor(col) {
    if (this.large || col.includes(".") || !this.colSet.has("Id")) return null;
    return this.editable.get(col.toLowerCase()) || null;
  }

  get _canEdit() {
    return this.colSet.has("Id") && this.editable.size > 0 && this.columns.some((c) => this._fieldFor(c));
  }

  // ======================= Eventos =======================
  _bind() {
    const e = this.els;
    let t;
    e.filter.addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(() => this._changeView(), this.large ? 300 : 120);
    });
    e.copyExcel.addEventListener("click", () => this._copy("tsv"));
    e.copyCsv.addEventListener("click", () => this._copy("csv"));
    e.copyJson.addEventListener("click", () => this._copy("json"));
    e.copyIds.addEventListener("click", () => this.copyIds());
    e.idFormat.addEventListener("change", () => {
      local().set({ [ID_PREFS_KEY]: { format: e.idFormat.value } }).catch(() => {}); // sólo es una preferencia
      this.copyIds();
    });
    e.idColumn.addEventListener("change", () => {
      this.idColumn = e.idColumn.value || null;
      this.copyIds();
    });
    e.dlCsv.addEventListener("click", () => this._download("csv"));
    e.dlJson.addEventListener("click", () => this._download("json"));
    e.dlParts.addEventListener("click", () => this.large?.downloadParts());
    e.deleteBtn?.addEventListener("click", () => this.deleteVisible());
    e.commit.addEventListener("click", () => this.commit());
    e.discard.addEventListener("click", () => {
      for (const r of this.rows) {
        r.edits = null;
        r.drafts = null;
        r.error = null;
      }
      this._editing = null;
      this.render();
    });
    e.dialogClose.addEventListener("click", () => e.dialog.close());
    e.dialog.addEventListener("click", (ev) => ev.target === e.dialog && e.dialog.close());
    e.dialogCopy.addEventListener("click", async () => {
      await copyText(e.dialog._json || "");
      toast("JSON copiado");
    });
  }

  /** Un único juego de listeners para toda la tabla (cabecera, celdas e IDs). */
  _bindGrid() {
    const grid = this.els.grid;
    grid.addEventListener("click", async (ev) => {
      const th = ev.target.closest("th[data-col]");
      if (th) return this._toggleSort(th.dataset.col);
      const act = ev.target.closest("[data-act]");
      if (!act || !grid.contains(act)) return;
      if (act.dataset.act === "edit") this._editCell(act.closest("td"));
      else if (act.dataset.act === "copy") {
        ev.preventDefault();
        const id = act.closest(".id-wrap")?.dataset.id;
        if (!id) return;
        await copyText(id);
        toast(`ID copiado: ${id}`, "success", 1600);
      } else if (act.dataset.act === "json") {
        const cell = this._cellAt(act.closest("td"));
        if (!cell) return;
        const v = this._value(cell.row, cell.col);
        if (isSubquery(v) && !(await this._completeChildren([{ child: v }]))) return;
        if (isSubquery(v)) this._openJson(`${cell.col} · ${plural(v.totalSize, "registro", "registros")}`, stripAttributes(v.records));
        else this._openJson(cell.col, v);
      }
    });
    grid.addEventListener("dblclick", (ev) => this._editCell(ev.target.closest("td.editable")));
    // Un único lápiz para toda la tabla: se coloca en la celda editable que está bajo el cursor.
    const pencil = h("button", { class: "cell-edit", type: "button", tabindex: "-1", title: "Editar", "aria-label": "Editar la celda", "data-act": "edit" });
    pencil.innerHTML = Icons.svg("edit"); // marcado propio (lib/icons.js)
    grid.addEventListener("mouseover", (ev) => {
      const td = ev.target.closest("td.editable:not(.editing)");
      if (!td) pencil.remove();
      else if (pencil.parentElement !== td) td.append(pencil);
    });
    grid.addEventListener("mouseleave", () => pencil.remove());
  }

  _editCell(td) {
    const cell = td && this._cellAt(td);
    const f = cell && this._fieldFor(cell.col);
    if (f) this._startEdit(td, cell.row, cell.col, f);
  }

  /** Fila y columna de una celda del cuerpo (la 1.ª columna es el número de fila). */
  _cellAt(td) {
    const tr = td?.parentElement;
    if (!tr || tr.dataset.i == null) return null;
    const row = this.table.peek(Number(tr.dataset.i));
    const col = this.columns[td.cellIndex - 1];
    return row && col ? { row, col } : null;
  }

  _renderSoon() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      // Sin filtro ni orden, los lotes nuevos sólo alargan la tabla: lo ya pintado no cambia.
      const plain = !this.els.filter.value.trim() && !this.sort.col;
      if (plain && this.table.count && this._headKey === this._columnsKey()) {
        this._renderControls();
        this.table.setCount(this.visibleCount);
        this._renderFooter();
        return;
      }
      this.render();
    });
  }

  /** Cambió el filtro o el orden: recalcula la vista (en el worker si el resultado es grande). */
  async _changeView() {
    if (this.large) {
      const { large } = this;
      if (this.state === "running" || !(await large.applyView(this.els.filter.value, this.sort)) || large !== this.large) return;
    } else this._viewDirty = true;
    this.table.scrollToTop();
    this.render();
  }

  // ======================= Datos visibles =======================
  _rowText(r) {
    if (r.text == null) {
      const values = Object.values(r.flat);
      const texts = values.map((v) => exportValue(v));
      if (this._fmt) texts.push(...values.filter((v) => typeof v === "string" && !Number.isNaN(isoTime(v))).map(this._fmt));
      r.text = texts.join("\u0001").toLowerCase();
    }
    return r.text;
  }

  _value(r, col) {
    return r.edits && col in r.edits ? r.edits[col] : r.flat[col];
  }

  _computeView() {
    const q = this.els.filter.value.trim().toLowerCase();
    let view = q ? this.rows.filter((r) => this._rowText(r).includes(q)) : this.rows;
    const { col, dir } = this.sort;
    if (col) {
      view = view
        .map((r, i) => [r, i, sortValue(this._value(r, col))])
        .sort((a, b) => {
          const c = compare(a[2], b[2]);
          // los nulos quedan al final en ambos sentidos
          return (a[2] == null || b[2] == null ? c : c * dir) || a[1] - b[1];
        })
        .map(([r]) => r);
    }
    this.view = view;
    this._viewDirty = false;
  }

  /** Filas visibles (filtro y orden actuales): base de Copy IDs, copiar y descargar. */
  _visible() {
    if (this._viewDirty) this._computeView();
    return this.view;
  }

  // ======================= Render =======================
  _renderControls() {
    const e = this.els;
    const n = this.visibleCount;
    const loading = !!this.large && this.state === "running";
    [e.copyExcel, e.copyCsv, e.copyJson, e.dlCsv, e.dlJson, e.dlParts].forEach((b) => (b.disabled = !n || loading));
    e.dlParts.hidden = !this.large; // con menos filas basta un archivo
    e.filter.disabled = loading;
    e.filter.title = loading ? "Disponible cuando termine la consulta" : "";
    this._renderIdControls(loading ? 0 : n);
    this._renderDeleteControl(n);
  }

  // ======================= Eliminar registros =======================
  /** Sólo con la columna Id del objeto principal y si la consulta no es de agregación. */
  get _canDelete() {
    return this.colSet.has("Id") && !!this.meta?.sobject && !this.meta.aggregate;
  }

  _renderDeleteControl(n) {
    const b = this.els.deleteBtn;
    if (!b) return;
    b.hidden = !this._canDelete;
    b.disabled = !n || this.state === "running" || this.saving || this.deleting || !this.getApi();
    b.title = this.state === "running"
      ? "Espera a que termine la consulta para eliminar"
      : `Eliminar en Salesforce los registros de las ${plural(n, "fila visible", "filas visibles")}`;
  }

  /** Ids únicos y válidos de las filas visibles (filtro actual). */
  async _deleteIds() {
    if (this.large) return (await this.large.ids("Id"))?.ids;
    const seen = new Set();
    const ids = [];
    for (const r of this._visible()) {
      const id = r.flat.Id;
      if (typeof id !== "string" || !isRecordId(id)) continue;
      const k = toId18(id);
      if (seen.has(k)) continue;
      seen.add(k);
      ids.push(id);
    }
    return ids;
  }

  async deleteVisible() {
    const sf = this.getApi();
    if (!sf || !this._canDelete || this.deleting || this.saving || this.state === "running") return;
    this.deleting = true;
    this._renderControls();
    try {
      const ids = await this._deleteIds();
      if (!ids) return;
      if (!ids.length) return toast("Las filas visibles no tienen Ids de registro", "error");
      const sobject = this.rows.find((r) => r.raw?.attributes?.type)?.raw.attributes.type || this.objectName;
      await openDeleteDialog({
        sf,
        sobject,
        tooling: !!this.meta.tooling,
        ids,
        totalRows: this.count,
        filtered: this.visibleCount !== this.count,
        onApplied: (res) => this._applyDeletion(res),
        onRerun: this.onRerun,
      });
    } finally {
      this.deleting = false;
      this._renderControls();
    }
  }

  /** Quita de la tabla las filas eliminadas y marca con "!" las que fallaron. */
  async _applyDeletion({ deleted, errors }) {
    const done = (removed) => {
      this.totalSize = Math.max(0, this.totalSize - removed);
      this.render();
      if (removed) setBadge(this.els.status, "success", `${plural(this.count, "registro", "registros")} · ${plural(removed, "eliminado", "eliminados")}`);
    };
    if (this.large) {
      const { large } = this;
      const removed = await large.applyDeletion({ deleted, errors });
      if (large !== this.large) return;
      await large.applyView(this.els.filter.value, this.sort);
      return done(removed);
    }
    const gone = new Set([...deleted].map(toId18));
    const failed = new Map([...errors].map(([id, msg]) => [toId18(id), msg]));
    const before = this.rows.length;
    if (gone.size) this.rows = this.rows.filter((r) => !(typeof r.flat.Id === "string" && gone.has(toId18(r.flat.Id))));
    const removed = before - this.rows.length;
    for (const r of this.rows) {
      const msg = typeof r.flat.Id === "string" ? failed.get(toId18(r.flat.Id)) : null;
      if (msg) r.error = `No se pudo eliminar · ${msg}`;
    }
    this._viewDirty = true;
    done(removed);
  }

  /** Columnas, si se pueden editar y formato de fechas: si no cambian, la cabecera y los anchos se conservan. */
  _columnsKey() {
    return JSON.stringify([this.columns, this._canEdit, this.dates]);
  }

  render() {
    const e = this.els;
    this._editing?.finish(true);
    const n = this.visibleCount;
    this._renderControls();
    const hasData = this.count > 0;

    e.empty.hidden = hasData;
    e.grid.hidden = !hasData;
    if (!hasData) {
      this.table.clear();
      this._headKey = "";
      e.empty.textContent =
        this.totalSize > 0 ? `La consulta devolvió COUNT() = ${this.totalSize.toLocaleString()}` :
        this.state === "running" ? "Ejecutando…" :
        this.state === "idle" ? "Ejecuta una consulta para ver resultados." :
        this.state === "error" ? "La consulta no se pudo ejecutar: revisa el mensaje de arriba." : "Sin registros.";
      e.summary.textContent = this.elapsed ? fmtMs(this.elapsed) : "";
      e.editHint.hidden = true;
      this._renderSaveBar();
      return;
    }

    const canEdit = this._canEdit;
    this._editCols = new Set(canEdit ? this.columns.filter((c) => this._fieldFor(c)) : []);
    this._idColSet = new Set(this._idCols || []);

    // Cabecera (la ordenación se gestiona con el listener delegado de la tabla).
    const headRow = document.createElement("tr");
    headRow.append(h("th", { class: "rownum" }, "#"));
    for (const c of this.columns) {
      const f = this._editCols.has(c) ? this._fieldFor(c) : null;
      const sorted = this.sort.col === c;
      headRow.append(h("th", {
        class: "sortable",
        "data-col": c,
        title: f ? `${f.label} · ${f.type} · editable` : c,
        "aria-sort": sorted ? (this.sort.dir > 0 ? "ascending" : "descending") : null,
      }, c, sortIndicator(sorted ? this.sort.dir : 0)));
    }
    const key = this._columnsKey();
    if (key !== this._headKey) {
      this._headKey = key;
      this.table.setHeader(headRow, { keepScroll: true });
      this.table.setCount(n);
    } else {
      this.table.replaceHeader(headRow);
      this.table.setCount(n);
      this.table.refresh();
    }
    this._renderFooter();
    this._renderSaveBar();
  }

  /** Ayuda de edición (tooltip) y resumen (filas · totalSize · tiempo). */
  _renderFooter() {
    const e = this.els;
    let tip = "";
    if (this.large) {
      if (this.state !== "running") tip = `Resultado grande, de solo lectura. La edición en la tabla está disponible con REST hasta ${LARGE_FROM.toLocaleString()} filas.`;
    } else if (this._editCols.size) {
      tip = `Doble clic o el lápiz editan una celda de ${this.objectName}. Enter guarda el valor en la fila y Ctrl/Cmd+Enter lo aplica a todas las filas visibles.`;
    }
    e.editHint.hidden = !tip;
    e.editHint.dataset.tip = tip;
    e.editHint.setAttribute("aria-label", tip);

    const q = e.filter.value.trim();
    const total = this.count;
    const parts = [q ? `Mostrando ${this.visibleCount.toLocaleString()} de ${total.toLocaleString()}` : plural(total, "fila", "filas")];
    if (this.totalSize > total) parts.push(`totalSize ${this.totalSize.toLocaleString()}`);
    if (this.elapsed) parts.push(fmtMs(this.elapsed));
    e.summary.textContent = parts.join(" · ");
  }

  async _toggleSort(col) {
    if (this.large && this.state === "running") return toast("Podrás ordenar cuando termine la consulta", "info");
    const prev = this.sort;
    if (prev.col !== col) this.sort = { col, dir: 1 };
    else if (prev.dir === 1) this.sort = { col, dir: -1 };
    else this.sort = { col: null, dir: 1 };
    try {
      await this._changeView();
    } catch (e) {
      this.sort = prev; // p. ej. demasiadas filas para ordenar por texto
      throw e;
    }
  }

  _rowEl(r, i) {
    const tr = document.createElement("tr");
    tr.dataset.i = i;
    if (r.error) tr.className = "row-error";
    else if (r.saved) tr.className = "row-saved";
    const num = document.createElement("td");
    num.className = "rownum";
    if (r.error) {
      num.title = r.error;
      num.textContent = "!";
    } else num.textContent = i + 1;
    tr.append(num);
    for (const c of this.columns) tr.append(this._cellEl(r, c));
    return tr;
  }

  /** Vuelve a pintar sólo la fila indicada (tras editar una celda). */
  _refreshRow(r) {
    this.table.refreshRow(this.view.indexOf(r));
    this._renderSaveBar();
  }

  _cellEl(r, col) {
    const td = document.createElement("td");
    const draft = r.drafts?.[col];
    if (draft) {
      td.className = "editable editing";
      td.append(draft);
      return td;
    }
    const changed = r.edits && col in r.edits;
    const v = this._value(r, col);
    if (this._editCols.has(col)) td.className = "editable";
    if (changed) {
      td.classList.add("changed");
      td.title = `Antes: ${exportValue(r.flat[col]) || "null"}`;
    }
    if (v == null || v === "") {
      td.classList.add("null");
      td.textContent = changed ? "null (vaciar)" : "null";
      return td;
    }
    if (isSubquery(v)) {
      td.append(h("button", { class: "link-btn", type: "button", "data-act": "json" }, `[${plural(v.totalSize, "registro", "registros")}]`));
      return td;
    }
    if (typeof v === "object") {
      const s = JSON.stringify(v);
      td.append(h("button", { class: "link-btn", type: "button", title: s, "data-act": "json" }, s));
      return td;
    }
    const s = String(v);
    if ((this._idColSet.has(col) || /Id$/.test(col)) && isRecordId(s)) {
      td.classList.add("id-cell");
      td.append(this._idCell(s));
      return td;
    }
    if (typeof v === "boolean") td.classList.add(v ? "bool-true" : "bool-false");
    const text = this._fmt && typeof v === "string" ? this._fmt(v) : s;
    td.textContent = text;
    if (text !== s) td.title = changed ? `${td.title}\nAhora: ${s}` : s; // el valor original completo
    else if (!changed && s.length > 50) td.title = s;
    return td;
  }

  /** Plantilla de la celda de ID (íconos ya hidratados): se clona en cada celda. */
  _idTemplate() {
    const hasSf = !!this.getApi();
    if (!this._idTpl || this._idTplSf !== hasSf) {
      const act = (tag, icon, label, extra) => h(tag, { class: "id-act", title: label, "aria-label": label, "data-icon": icon, ...extra });
      this._idTpl = h("span", { class: "id-wrap" },
        h("a", { target: "_blank", rel: "noopener", title: hasSf ? "Abrir el registro en Salesforce" : "Show All Data de este registro" }),
        h("span", { class: "id-acts" },
          act("button", "copy", "Copiar ID", { type: "button", "data-act": "copy" }),
          act("a", "eye", "Abrir en Show All Data", { target: "_blank", "data-link": "all" }),
          hasSf ? act("a", "external", "Abrir en Salesforce", { target: "_blank", rel: "noopener", "data-link": "sf" }) : null));
      Icons.hydrate(this._idTpl);
      this._idTplSf = hasSf;
    }
    return this._idTpl;
  }

  /** Celda de ID: enlace al registro en Salesforce (o a Show All Data si no hay conexión)
   *  + acciones rápidas (copiar en 1 clic, abrir en Show All Data, abrir en Salesforce). */
  _idCell(id) {
    const wrap = this._idTemplate().cloneNode(true);
    const showAll = `show-all.html?host=${encodeURIComponent(this.host)}&id=${id}`;
    const sfUrl = this._idTplSf ? this.getApi().recordUrl(id) : null;
    wrap.dataset.id = id;
    const link = wrap.firstChild;
    link.href = sfUrl || showAll;
    link.textContent = id;
    const sfLink = wrap.querySelector('[data-link="sf"]');
    if (sfLink) sfLink.href = sfUrl;
    wrap.querySelector('[data-link="all"]').href = showAll;
    return wrap;
  }

  _openJson(title, value) {
    const d = this.els;
    d.dialogTitle.textContent = title;
    d.dialog._json = JSON.stringify(value, null, 2);
    d.dialogBody.replaceChildren(renderJson(value, { expandDepth: 3 }));
    d.dialog.showModal();
  }

  // ======================= Edición inline =======================
  _startEdit(td, r, col, f) {
    if (this.saving || td.querySelector(".cell-input")) return;
    const current = this._value(r, col);
    // Si la tabla muestra las fechas en UTC, también se editan en UTC.
    const utc = this.dates.short && this.dates.zone === "utc";
    let input;
    if (f.type === "boolean") {
      input = h("input", { type: "checkbox" });
      input.checked = !!current;
    } else if (f.type === "picklist") {
      const values = f.picklistValues.filter((p) => p.active);
      input = h("select", {}, h("option", { value: "" }, "-- Ninguno --"),
        values.map((p) => h("option", { value: p.value }, p.label === p.value ? p.value : `${p.label} (${p.value})`)));
      if (current && !values.some((p) => p.value === current)) input.append(h("option", { value: current }, current));
      input.value = current ?? "";
    } else if (f.type === "date") {
      input = h("input", { type: "date" });
      input.value = current ?? "";
    } else if (f.type === "datetime") {
      input = h("input", { type: "datetime-local", step: "1" });
      if (current) {
        const d = parseSfDate(current);
        if (!isNaN(d)) {
          input.value = utc
            ? d.toISOString().slice(0, 19)
            : `${String(d.getFullYear()).padStart(4, "0")}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        }
      }
    } else if (NUMBER_TYPES.has(f.type)) {
      input = h("input", { type: "number", step: "any" });
      input.value = current ?? "";
    } else {
      input = h("input", {
        type: "text",
        maxlength: f.length || null,
        placeholder: f.type === "multipicklist" ? "Valor1;Valor2" : f.type === "reference" ? "Id de 15 o 18 caracteres" : "",
      });
      input.value = current ?? "";
    }
    input.classList.add("cell-input");
    input.title = `Enter guarda en la fila · Ctrl+Enter aplica a todas las filas visibles · Esc cancela${f.type === "datetime" ? ` · Hora ${utc ? "UTC" : "local"}` : ""}`;

    let done = false;
    const finish = (commit, { all = false, enter = false } = {}) => {
      if (done) return;
      const problem = commit && inputProblem(input, f);
      if (problem) {
        // La celda queda en rojo con lo escrito, aunque la fila salga de la vista, hasta corregirla o pulsar Esc.
        if (enter || !input.classList.contains("invalid")) toast(problem, "error");
        input.classList.add("invalid");
        r.drafts = { ...r.drafts, [col]: input };
        this._renderSaveBar();
        return;
      }
      done = true;
      if (this._editing?.input === input) this._editing = null;
      dropDraft(r, col);
      if (commit && all) {
        this._applyEdit(this.view, col, this._readInput(input, f, utc), f);
        this.render();
        return;
      }
      if (commit) this._applyEdit([r], col, this._readInput(input, f, utc), f);
      this._refreshRow(r);
    };
    input.addEventListener("keydown", (ev) => {
      ev.stopPropagation();
      if (ev.key === "Escape") finish(false);
      else if (ev.key === "Enter") {
        ev.preventDefault();
        finish(true, { all: ev.ctrlKey || ev.metaKey, enter: true });
      }
    });
    input.addEventListener("input", () => input.classList.remove("invalid"));
    input.addEventListener("focus", () => (this._editing = { input, finish }));
    input.addEventListener("blur", () => finish(true));
    if (f.type === "boolean" || f.type === "picklist") input.addEventListener("change", () => finish(true));
    td.replaceChildren(input);
    td.classList.remove("null", "changed");
    td.classList.add("editing");
    this._editing = { input, finish };
    input.focus();
    if (input.select && input.type === "text") input.select();
  }

  _readInput(input, f, utc) {
    if (f.type === "boolean") return input.checked;
    const raw = input.value;
    if (raw === "") return null;
    if (NUMBER_TYPES.has(f.type)) return Number(raw);
    if (f.type === "datetime") return new Date(utc ? `${raw}Z` : raw).toISOString(); // siempre ISO 8601
    if (f.type === "reference") return raw.trim();
    return raw;
  }

  /** Aplica el valor a las filas indicadas (una o todas las visibles con Ctrl+Enter). */
  _applyEdit(targets, col, value, f) {
    for (const r of targets) {
      dropDraft(r, col);
      const original = r.flat[col];
      const same = (original ?? null) === (value ?? null) ||
        (original != null && value != null && (String(original) === String(value) || (f?.type === "datetime" && sameInstant(original, value))));
      if (same) {
        if (r.edits) {
          delete r.edits[col];
          if (!Object.keys(r.edits).length) r.edits = null;
        }
      } else {
        r.edits = { ...(r.edits || {}), [col]: value };
      }
      r.saved = false;
    }
    if (targets.length > 1) toast(`${col} aplicado a ${plural(targets.length, "fila visible", "filas visibles")}`, "info");
  }

  _renderSaveBar() {
    const e = this.els;
    const rows = this.rows.filter((r) => r.edits);
    const cells = rows.reduce((n, r) => n + Object.keys(r.edits).length, 0);
    const drafts = this.rows.reduce((n, r) => n + (r.drafts ? Object.keys(r.drafts).length : 0), 0);
    e.saveBar.hidden = !rows.length && !drafts && !this.saving;
    e.saveCount.textContent = [
      (rows.length || !drafts) && `${plural(cells, "cambio", "cambios")} en ${plural(rows.length, "registro", "registros")}`,
      drafts && `${plural(drafts, "valor", "valores")} por corregir`,
    ].filter(Boolean).join(" · ");
    e.commit.disabled = this.saving || (!rows.length && !drafts);
    e.discard.disabled = this.saving;
  }

  /** Antes de guardar hay que corregir los valores no válidos: lleva a la primera celda con uno. */
  _showDraft(r) {
    if (!this.view.includes(r)) {
      this.els.filter.value = ""; // el filtro la ocultaba
      this._viewDirty = true;
      this.render();
    }
    this.table.scrollToRow(this.view.indexOf(r));
    const [input] = Object.values(r.drafts);
    input.classList.add("invalid");
    input.focus();
    toast("Corrige el valor marcado en rojo antes de guardar, o pulsa Esc para descartarlo", "error", 5000);
  }

  /** Guarda los cambios: sObject Collections en lotes de 200 (Tooling: registro a registro). */
  async commit() {
    const sf = this.getApi();
    const wrong = this.rows.find((r) => r.drafts);
    if (wrong) return this._showDraft(wrong);
    const rows = this.rows.filter((r) => r.edits);
    if (!sf || !rows.length || this.saving) return;
    const { sobject, tooling } = this.meta;
    this.saving = true;
    this._renderSaveBar();
    if (!(await confirmInProduction(`Vas a guardar los cambios de ${plural(rows.length, "registro", "registros")} de ${sobject} en ${sf.apiHost}.`))) {
      this.saving = false;
      this._renderSaveBar();
      return;
    }
    rows.forEach((r) => (r.error = null));
    const e = this.els;
    const bar = e.saveProgress.firstElementChild;
    e.saveProgress.hidden = false;
    bar.style.width = "0%";
    this._renderSaveBar();
    setBadge(e.status, "info", `Guardando ${rows.length.toLocaleString()} registros…`);

    const items = rows.map((r) => ({ attributes: { type: sobject }, Id: r.flat.Id, ...r.edits }));
    let results = [];
    let failure = null; // corta el envío: lo ya guardado se conserva y el resto queda pendiente
    try {
      if (tooling) {
        for (let i = 0; i < items.length; i++) {
          const { attributes, Id, ...data } = items[i];
          try {
            await sf.updateRecord(sobject, Id, data, { tooling: true });
            results.push({ success: true, id: Id });
          } catch (err) {
            if (err.unknown || !err.status || isFatalApiError(err)) throw Object.assign(err, { partial: results, failedCount: 1 });
            results.push({ success: false, id: Id, errors: err.errors?.length ? err.errors : [{ message: err.message }] });
          }
          bar.style.width = `${Math.round(((i + 1) / items.length) * 100)}%`;
        }
      } else {
        results = await sf.collection("update", sobject, items, {
          allOrNone: false,
          onBatch: ({ done, total }) => (bar.style.width = `${Math.round((done / total) * 100)}%`),
        });
      }
    } catch (err) {
      failure = err;
      results = err.partial || [];
    }

    let ok = 0;
    let failed = 0;
    let unsent = 0;
    rows.forEach((r, i) => {
      if (failure && i >= results.length) {
        if (i < results.length + (failure.failedCount || 0)) {
          failed++;
          r.error = failure.unknown ? `Sin confirmar: puede haberse guardado. ${failure.message}` : failure.message;
        } else unsent++;
        return;
      }
      const res = results[i];
      if (res?.success) {
        ok++;
        Object.assign(r.flat, r.edits);
        for (const [k, v] of Object.entries(r.edits)) if (k in r.raw) r.raw[k] = v;
        r.edits = null;
        r.text = null;
        r.saved = true;
      } else {
        failed++;
        r.error = (res?.errors || []).map((x) => `${x.statusCode || x.errorCode || ""}${x.fields?.length ? ` [${x.fields.join(", ")}]` : ""}: ${x.message}`).join("\n") || "Error desconocido";
      }
    });
    this.saving = false;
    this._viewDirty = true; // los valores guardados pueden cambiar filtro y orden
    e.saveProgress.hidden = true;
    if (failure) {
      showError(e.error, `${failure.message}\n${plural(ok, "registro guardado", "registros guardados")} antes del fallo. Los demás siguen pendientes: vuelve a guardar para reintentarlos.`);
    } else hideError(e.error);
    setBadge(e.status, failed ? "error" : "success", failed
      ? [`${ok.toLocaleString()} guardado${ok === 1 ? "" : "s"}`, `${failed.toLocaleString()} con error`, unsent && `${unsent.toLocaleString()} sin enviar`].filter(Boolean).join(" · ")
      : `${ok.toLocaleString()} registros guardados`);
    toast(failed ? `${plural(failed, "registro", "registros")} con error: pasa el cursor por "!" para ver el motivo` : `${ok.toLocaleString()} registro${ok === 1 ? "" : "s"} actualizado${ok === 1 ? "" : "s"}`, failed ? "error" : "success", failed ? 5000 : 2600);
    this.render();
    setTimeout(() => {
      if (!this.rows.some((r) => r.saved)) return;
      this.rows.forEach((r) => (r.saved = false));
      this.els.grid.querySelectorAll("tr.row-saved").forEach((tr) => tr.classList.remove("row-saved"));
    }, 2500);
  }

  // ======================= Exportar =======================
  /**
   * Columnas con IDs de registro (Id, AccountId, OwnerId, Account.OwnerId…):
   * todas sus celdas no vacías (muestra de 200 filas) son Ids de Salesforce.
   */
  _idColumns() {
    const sample = this.large ? this.large.sample : this.rows.slice(0, 200);
    const cols = this.columns.filter((c) => {
      let seen = false;
      for (const r of sample) {
        const v = r.flat[c];
        if (v == null || v === "") continue;
        if (typeof v !== "string" || !isRecordId(v)) return false;
        seen = true;
      }
      return seen;
    });
    return cols.sort((a, b) => (a === "Id" ? -1 : b === "Id" ? 1 : 0));
  }

  _renderIdControls(n) {
    const e = this.els;
    const cols = this._idColumns();
    this._idCols = cols;
    if (this.idColumn && !cols.includes(this.idColumn)) this.idColumn = null;
    const col = this.idColumn || cols[0] || null;
    e.copyIds.disabled = !n || !col;
    e.idFormat.disabled = e.copyIds.disabled;
    e.idColumn.hidden = cols.length < 2;
    const key = cols.join("\u0001");
    if (e.idColumn._key !== key) {
      e.idColumn._key = key;
      e.idColumn.replaceChildren(...cols.map((c) => h("option", { value: c }, c)));
    }
    if (col) e.idColumn.value = col;
    e.copyIds.title = col ? `Copiar IDs únicos de "${col}" (filas visibles con el filtro actual)` : "No hay columnas de ID en los resultados";
  }

  /** Copia los IDs únicos (sin vacíos ni duplicados) de la columna elegida en el formato elegido. */
  async copyIds() {
    const e = this.els;
    const col = this.idColumn || this._idColumns()[0];
    if (!col || !this.visibleCount) return;
    const found = this.large ? await this.large.idsToCopy(col) : this._uniqueIds(col);
    if (!found) return;
    const { ids, dupes, empty } = found;
    if (!ids.length) return toast(`La columna ${col} no tiene IDs en las filas visibles`, "error");
    const fmt = ID_FORMATS[e.idFormat.value] || ID_FORMATS.in;
    await copyText(fmt.join(ids));
    const extra = [dupes && plural(dupes, "duplicado", "duplicados"), empty && plural(empty, "vacío", "vacíos")].filter(Boolean);
    toast(`${ids.length.toLocaleString()} ID${ids.length === 1 ? "" : "s"} único${ids.length === 1 ? "" : "s"} copiado${ids.length === 1 ? "" : "s"} · ${col} · ${fmt.label}${extra.length ? ` (omitidos: ${extra.join(", ")})` : ""}`);
  }

  _uniqueIds(col) {
    const seen = new Set();
    const ids = [];
    let empty = 0;
    let dupes = 0;
    for (const r of this._visible()) {
      const v = r.flat[col];
      if (v == null || v === "" || !isRecordId(String(v))) {
        empty++;
        continue;
      }
      const k = toId18(String(v));
      if (seen.has(k)) {
        dupes++;
        continue;
      }
      seen.add(k);
      ids.push(String(v));
    }
    return { ids, dupes, empty };
  }

  _table(rows) {
    return [this.columns, ...rows.map((r) => this.columns.map((c) => exportValue(r.flat[c], this._fmt)))];
  }

  _json(rows) {
    return JSON.stringify(rows.map((r) => formatDates(stripAttributes(r.raw), this._fmt)), null, 2);
  }

  _scope(rows) {
    return `${plural(rows.length, "fila", "filas")}${rows.length < this.rows.length ? " filtradas" : ""}`;
  }

  /**
   * Salesforce entrega cada subconsulta por páginas. Antes de exportar descarga las que falten;
   * si no puede, no exporta: un archivo incompleto parecería correcto.
   * roots: registros en los que buscar subconsultas. Devuelve false si ya hay otra descarga.
   */
  async _completeChildren(roots, { signal } = {}) {
    if (this._completing) return false;
    const pending = [];
    const collect = (rec) => {
      for (const v of Object.values(rec)) {
        if (!v || typeof v !== "object") continue;
        if (isSubquery(v)) {
          if (v.done === false && v.nextRecordsUrl) pending.push(v);
          v.records.forEach(collect);
        } else if (v.attributes) collect(v);
      }
    };
    roots.forEach(collect);
    if (!pending.length) return true;

    const sf = this.getApi();
    const { className, textContent } = this.els.status;
    this._completing = true;
    try {
      if (!sf) throw new Error("no hay sesión de Salesforce.");
      let loaded = 0;
      for (let i = 0; i < pending.length; i++) { // la lista crece si hay subconsultas anidadas
        const v = pending[i];
        while (v.nextRecordsUrl) {
          setBadge(this.els.status, "info", `Descargando registros hijos… ${loaded.toLocaleString()} (lista ${(i + 1).toLocaleString()} de ${pending.length.toLocaleString()})`);
          const res = await sf.queryMore(v.nextRecordsUrl, { signal });
          res.records.forEach(collect);
          for (const r of res.records) v.records.push(r);
          loaded += res.records.length;
          v.done = res.done;
          v.nextRecordsUrl = res.done ? null : res.nextRecordsUrl;
        }
      }
      for (const r of this.rows) r.text = null;
      return true;
    } catch (err) {
      if (err.name === "AbortError") throw err;
      throw new Error(`No se pudieron descargar todos los registros hijos y no se exportó nada: ${err.message}`);
    } finally {
      this._completing = false;
      Object.assign(this.els.status, { className, textContent });
    }
  }

  /** Filas visibles listas para exportar, o null si no hay o ya se está preparando otra exportación. */
  async _exportRows() {
    const rows = this._visible();
    if (!rows.length) return null;
    if (this._hasChildren && !(await this._completeChildren(rows.map((r) => r.raw)))) return null;
    return rows;
  }

  async _copy(kind) {
    if (this.large) return this.large.copy(kind);
    const rows = await this._exportRows();
    if (!rows) return;
    if (kind === "tsv") {
      await copyText(toDelimited(this._table(rows), "\t"));
      toast(`${this._scope(rows)} copiadas para Excel`);
    } else if (kind === "csv") {
      await copyText(toDelimited(this._table(rows), ","));
      toast(`${this._scope(rows)} copiadas como CSV`);
    } else if (kind === "json") {
      await copyText(this._json(rows));
      toast(`${this._scope(rows)} copiadas como JSON`);
    }
  }

  async _download(kind) {
    if (this.large) return this.large.download(kind);
    const rows = await this._exportRows();
    if (!rows) return;
    const name = `${this.meta.sobject || "query"}-${timestamp()}.${kind}`;
    if (kind === "csv") download(name, "﻿" + toDelimited(this._table(rows), ","), "text/csv;charset=utf-8");
    else download(name, this._json(rows), "application/json");
    toast(`${name} descargado`);
  }
}
