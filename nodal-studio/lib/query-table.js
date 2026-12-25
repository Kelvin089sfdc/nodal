// Nodal Studio · Resultados grandes de Data Export dentro del worker de datos: guardado por bloques,
// filtro, orden, exportación e Ids. La vista (filtro y orden) es una lista de posiciones de
// 4 bytes por fila; los valores sólo se leen del almacén cuando hacen falta.
import { BlockStore, FileSink } from "./block-store.js";
import { dateFormatter, formatDates } from "./date-format.js";
import { DelimitedParser, quoteCell } from "./delimited.js";
import { isRecordId, toId18 } from "./record-id.js";
import { PartWriter } from "./split-export.js";

const TEXT_CHUNK = 1024 * 1024;
const MAX_TEXT_SORT = 3_000_000;      // filas que se ordenan por texto (las claves van en memoria)
const KEY_CHARS = 200;
const SORTED_WINDOW = 100_000_000;    // caracteres que se reúnen a la vez al exportar con orden
const NUMERIC = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:T|$)/;

const throwIfAborted = (signal) => {
  if (signal?.aborted) throw new DOMException("Operación cancelada", "AbortError");
};

/** Texto de una celda. fmt: formato corto de las fechas, o null. */
const asText = (v, fmt = null) =>
  v == null ? "" : typeof v === "string" ? (fmt ? fmt(v) : v) : typeof v === "object" ? JSON.stringify(formatDates(v, fmt)) : String(v);
/** Búsqueda que podría estar en una fecha corta (22/12/2026 11:14) y no en el valor original. */
const DATE_QUERY = /^[\d/: -]+$/;

/** Texto comparable: sin tildes ni mayúsculas y con los números en orden natural (2 < 10). */
function sortKey(v) {
  const s = asText(v).slice(0, KEY_CHARS).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  // Cada grupo de cifras va precedido por su longitud, de modo que el más corto es el menor.
  return s.replace(/\d+/g, (d) => {
    const t = d.replace(/^0+(?=\d)/, "");
    return String.fromCharCode(48 + Math.min(40, t.length)) + t;
  });
}

/** Valor numérico de una celda según el tipo de la columna; NaN si no encaja. */
const NUMBER_OF = {
  number: (v) => (typeof v === "number" ? v : NUMERIC.test(v) ? Number(v) : NaN),
  date: (v) => (ISO_DATE.test(v) ? Date.parse(String(v).replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) : NaN),
  boolean: (v) => (v === true || v === "true" ? 0 : v === false || v === "false" ? 1 : NaN),
};
const kindOf = (v) => Object.keys(NUMBER_OF).find((k) => !Number.isNaN(NUMBER_OF[k](v))) || "text";

export class QueryTable {
  constructor(id) {
    this.id = id;
    this.store = new BlockStore(id);
    this.columns = [];
    this.chars = 0;          // tamaño aproximado, para calcular cuánto cabe en memoria al exportar
    this.gone = null;        // filas eliminadas en Salesforce
    this.goneCount = 0;
    this.errors = new Map(); // fila → motivo por el que no se pudo eliminar
    this.view = null;        // null: todas las filas en su orden
    this.sorted = false;
  }

  // ======================= Carga =======================
  async appendRows({ rows, columns }) {
    this.columns = columns;
    if (rows.length) this.chars += JSON.stringify(rows[0]).length * rows.length;
    await this.store.append(rows);
    return { count: this.store.count };
  }

  /** Página de resultados de Bulk API 2.0 (CSV con cabecera). */
  async appendCsv({ buffer }) {
    const decoder = new TextDecoder("utf-8");
    let head = null;
    let rows = [];
    const parser = new DelimitedParser(",", (r) => (head ? rows.push(r) : (head = r)));
    let added = 0;
    const store = async () => {
      if (!rows.length) return;
      const ready = rows;
      rows = [];
      added += ready.length;
      await this.store.append(ready);
    };
    for (let off = 0; off < buffer.byteLength; off += TEXT_CHUNK) {
      parser.push(decoder.decode(new Uint8Array(buffer, off, Math.min(TEXT_CHUNK, buffer.byteLength - off)), { stream: true }));
      await store();
    }
    parser.push(decoder.decode());
    parser.end();
    await store();
    if (head && !this.columns.length) this.columns = head;
    this.chars += buffer.byteLength;
    return { count: this.store.count, added, columns: this.columns };
  }

  // ======================= Vista =======================
  get visible() {
    return this.view ? this.view.length : this.store.count;
  }

  /** Aplica filtro y orden. Una llamada posterior la cancela a través de signal. */
  async setView({ filter = "", sort = null, dates = null }, { signal, progress }) {
    const q = filter.trim().toLowerCase();
    const fmt = DATE_QUERY.test(q) ? dateFormatter(dates) : null;
    const matches = (v) => v != null && v !== "" && (asText(v).toLowerCase().includes(q) || (!!fmt && typeof v === "string" && fmt(v).includes(q)));
    if (!q && !sort && !this.gone) {
      this.view = null;
      this.sorted = false;
      return { visible: this.visible };
    }
    const n = this.store.count;
    let idx = new Uint32Array(n);
    let size = 0;
    const col = sort ? this.columns.indexOf(sort.col) : -1;
    if (!q && !this.gone) {
      for (let i = 0; i < n; i++) idx[i] = i;
      size = n;
    } else {
      const inJson = q ? JSON.stringify(q).slice(1, -1) : "";
      for await (const block of this.store.scan()) {
        throwIfAborted(signal);
        progress({ rows: block.start, size: n, step: "filter" });
        // Si el texto del bloque no contiene la búsqueda, ninguna de sus filas la contiene.
        if (q && !fmt && block.text && !block.text.toLowerCase().includes(inJson)) continue;
        const rows = q ? block.rows() : null;
        const len = rows ? rows.length : Math.min(BlockStore.blockRows, n - block.start);
        for (let k = 0; k < len; k++) {
          if (this.gone?.[block.start + k]) continue;
          if (!q || rows[k].some(matches)) idx[size++] = block.start + k;
        }
      }
      idx = idx.slice(0, size);
    }
    if (col >= 0) idx = await this._sort(idx, col, sort.dir, { signal, progress });
    throwIfAborted(signal);
    this.view = idx;
    this.sorted = col >= 0;
    return { visible: size };
  }

  async _sort(idx, col, dir, ctx) {
    // Primero como número, fecha o booleano (8 bytes por fila); si algún valor no encaja, como texto.
    const typed = await this._keys(idx, col, null, ctx);
    const keys = typed || (await this._keys(idx, col, "text", ctx));
    const full = [];
    const empty = [];
    for (let i = 0; i < idx.length; i++) (keys.blank[i] ? empty : full).push(i);
    const order = Uint32Array.from(full);
    const { values } = keys;
    ctx.progress({ rows: idx.length, size: idx.length, step: "sort" });
    order.sort((a, b) => {
      const x = values[a];
      const y = values[b];
      return x < y ? -dir : x > y ? dir : a - b;
    });
    const out = new Uint32Array(idx.length);
    order.forEach((p, i) => (out[i] = idx[p]));
    empty.forEach((p, i) => (out[order.length + i] = idx[p])); // los vacíos, siempre al final
    return out;
  }

  /** Claves de orden de la columna para las filas de idx (ascendente). null si no son del mismo tipo. */
  async _keys(idx, col, kind, { signal, progress }) {
    if (kind === "text" && idx.length > MAX_TEXT_SORT) {
      throw new Error(`Ordenar por texto admite hasta ${MAX_TEXT_SORT.toLocaleString()} filas: filtra antes o añade ORDER BY a la consulta.`);
    }
    let read = kind === "text" ? sortKey : null;
    const values = kind === "text" ? new Array(idx.length) : new Float64Array(idx.length);
    const blank = new Uint8Array(idx.length);
    let p = 0;
    for await (const block of this.store.scan()) {
      throwIfAborted(signal);
      if (p >= idx.length) break;
      const end = block.start + BlockStore.blockRows;
      if (idx[p] >= end) continue;
      const rows = block.rows();
      for (; p < idx.length && idx[p] < end; p++) {
        const v = rows[idx[p] - block.start][col];
        if (v == null || v === "") {
          blank[p] = 1;
          continue;
        }
        if (!read) {
          const guess = kindOf(v);
          if (guess === "text") return null;
          read = NUMBER_OF[guess];
        }
        const key = read(v);
        if (kind !== "text" && Number.isNaN(key)) return null;
        values[p] = key;
      }
      progress({ rows: p, size: idx.length, step: "sort" });
    }
    return { values, blank };
  }

  async rows({ from, to }) {
    const pos = [];
    for (let k = from; k < Math.min(to, this.visible); k++) pos.push(this.view ? this.view[k] : k);
    const cells = await this.store.rows(pos);
    return pos.map((i, k) => ({ cells: cells[k], error: this.errors.get(i) || null }));
  }

  // ======================= Recorrido y exportación =======================
  /** Filas de la vista, en su orden: yield [líneas producidas por map(fila)]. */
  async *_ordered(map, signal) {
    const { view } = this;
    if (!this.sorted) {
      let p = 0;
      for await (const block of this.store.scan()) {
        throwIfAborted(signal);
        const end = block.start + BlockStore.blockRows;
        if (view && (p >= view.length || view[p] >= end)) continue;
        const rows = block.rows();
        if (!view) yield rows.map(map);
        else {
          const out = [];
          for (; p < view.length && view[p] < end; p++) out.push(map(rows[view[p] - block.start]));
          yield out;
        }
      }
      return;
    }
    // Con orden, cada fila puede estar en un bloque distinto: se recorren los datos una vez por
    // cada tramo del resultado que cabe en memoria, en lugar de leer un bloque por fila.
    const average = Math.max(20, this.chars / Math.max(1, this.store.count));
    const window = Math.max(1000, Math.floor(SORTED_WINDOW / average));
    const place = new Uint32Array(this.store.count).fill(0xffffffff);
    view.forEach((i, k) => (place[i] = k));
    for (let from = 0; from < view.length; from += window) {
      const to = Math.min(view.length, from + window);
      const out = new Array(to - from);
      for await (const block of this.store.scan()) {
        throwIfAborted(signal);
        let rows = null;
        for (let i = block.start; i < Math.min(this.store.count, block.start + BlockStore.blockRows); i++) {
          if (place[i] < from || place[i] >= to) continue;
          rows ||= block.rows();
          out[place[i] - from] = map(rows[i - block.start]);
        }
      }
      yield out;
    }
  }

  /**
   * format: csv | tsv | json. to: "text" (portapapeles) o "file" (descarga).
   * types: { columna: "number" | "boolean" } para que el JSON de Bulk no lleve todo como texto.
   * dates: preferencia de formato de las fechas (ver date-format.js).
   */
  async export({ format, to, types = {}, dates = null }, { signal, progress }) {
    const { columns } = this;
    const fmt = dateFormatter(dates);
    const json = format === "json";
    const sep = format === "tsv" ? "\t" : ",";
    const eol = json ? ",\n" : "\r\n";
    const paths = columns.map((c) => c.split("."));
    const toObject = (row) => {
      const rec = {};
      columns.forEach((c, k) => {
        let v = row[k] ?? null;
        if (v === "") v = null;
        else if (types[c] === "number" && NUMERIC.test(v)) v = Number(v);
        else if (types[c] === "boolean" && (v === "true" || v === "false")) v = v === "true";
        else v = formatDates(v, fmt);
        let at = rec;
        for (const part of paths[k].slice(0, -1)) {
          if (!at[part] || typeof at[part] !== "object") at[part] = {};
          at = at[part];
        }
        at[paths[k][paths[k].length - 1]] = v;
      });
      return `  ${JSON.stringify(rec)}`;
    };
    const map = json ? toObject : (row) => columns.map((_, k) => quoteCell(asText(row[k], fmt), sep)).join(sep);
    const sink = to === "file" ? new FileSink(this.id, json ? "application/json" : "text/csv;charset=utf-8") : null;
    const out = [];
    const write = async (text) => (sink ? sink.write(text) : void out.push(text));
    const total = this.visible;
    let done = 0;
    try {
      if (json) await write("[\n");
      else await write((sink ? "\uFEFF" : "") + columns.map((c) => quoteCell(c, sep)).join(sep));
      for await (const lines of this._ordered(map, signal)) {
        for (let k = 0; k < lines.length; k += 1000) {
          await write((json && !done && !k ? "" : eol) + lines.slice(k, k + 1000).join(eol));
        }
        done += lines.length;
        progress({ rows: done, size: total, step: "export" });
      }
      if (json) await write("\n]\n");
      return sink ? { file: await sink.close(), rows: total } : { text: out.join(""), rows: total };
    } catch (e) {
      await sink?.abandon();
      throw e;
    }
  }

  /** Vista actual como CSV repartido en archivos. limits: { rows, bytes, bom } (ver PartWriter). */
  async exportParts({ limits, dates = null }, { signal, progress }) {
    const encoder = new TextEncoder();
    const fmt = dateFormatter(dates);
    const line = (cells) => `${cells.map((v) => quoteCell(asText(v, fmt), ",")).join(",")}\n`;
    const map = (row) => line(this.columns.map((_, k) => row[k]));
    const writer = new PartWriter(this.id, limits);
    const parts = [];
    let done = 0;
    try {
      await writer.append(encoder.encode(line(this.columns)), { header: true });
      for await (const lines of this._ordered(map, signal)) {
        for (let k = 0; k < lines.length; k += 1000) parts.push(...(await writer.append(encoder.encode(lines.slice(k, k + 1000).join("")))));
        done += lines.length;
        progress({ rows: done, size: this.visible, step: "export" });
      }
      parts.push(...(await writer.finish()));
      return { parts, rows: writer.rows };
    } catch (e) {
      await writer.cancel();
      throw e;
    }
  }

  // ======================= Ids =======================
  /** Ids únicos (a 18 caracteres) de una columna en las filas visibles. */
  async ids({ col }, { signal, progress }) {
    const c = this.columns.indexOf(col);
    const seen = new Set();
    const ids = [];
    let dupes = 0;
    let empty = 0;
    let done = 0;
    for await (const values of this._ordered((row) => row[c], signal)) {
      for (const v of values) {
        if (!isRecordId(v)) empty++;
        else {
          const k = toId18(v);
          if (seen.has(k)) dupes++;
          else {
            seen.add(k);
            ids.push(v);
          }
        }
      }
      done += values.length;
      progress({ rows: done, size: this.visible, step: "ids" });
    }
    return { ids, dupes, empty };
  }

  /** Quita las filas eliminadas en Salesforce y marca las que fallaron. Hay que rehacer la vista después. */
  async applyDeletion({ deleted, errors }) {
    const c = this.columns.indexOf("Id");
    const gone = new Set(deleted.map(toId18));
    const failed = new Map(errors.map(([id, msg]) => [toId18(id), msg]));
    this.gone ||= new Uint8Array(this.store.count);
    let removed = 0;
    for await (const block of this.store.scan()) {
      const rows = block.rows();
      for (let k = 0; k < rows.length; k++) {
        const i = block.start + k;
        if (this.gone[i] || typeof rows[k][c] !== "string") continue;
        const id = toId18(rows[k][c]);
        if (gone.has(id)) {
          this.gone[i] = 1;
          this.errors.delete(i);
          removed++;
        } else if (failed.has(id)) this.errors.set(i, `No se pudo eliminar · ${failed.get(id)}`);
      }
    }
    this.goneCount += removed;
    return { removed, count: this.store.count - this.goneCount };
  }

  dispose() {
    return this.store.destroy();
  }
}
