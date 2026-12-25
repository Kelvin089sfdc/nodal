// Nodal Studio · Data Import dentro del worker de datos: lectura del archivo por trozos, estado de
// cada fila, lotes de REST, cargas de Bulk API 2.0 y emparejado de sus resultados.
//
// Por fila sólo se guardan números: un byte de estado, el índice del mensaje (los textos
// repetidos se comparten) y los 18 bytes del Id. Los valores están en el almacén por bloques.
import { BlockStore, FileSink } from "./block-store.js";
import { DelimitedParser, detectSeparator, quoteCell } from "./delimited.js";
import { ColumnHints, buildRecord, bulkName, bulkValue, cellText, rowProblem } from "./import-values.js";
import { openWorkbook } from "./spreadsheet.js";

const TEXT_CHUNK = 1024 * 1024;
const HEAD_ROWS = 500;             // filas que recibe la página para detectar el objeto
const HEAD_SEARCH = 256 * 1024;    // texto en el que se busca el final de la cabecera
const FLUSH_ROWS = 500;

/** Códigos de estado de una fila (la página los recibe tal cual). */
export const STATUS = { pending: 0, queued: 1, processing: 2, ok: 3, err: 4, unk: 5 };
const LABEL = ["Pendiente", "Queued", "Processing", "Succeeded", "Failed", "Sin confirmar"];

/** Huella de 53 bits de una fila: permite emparejar resultados sin guardar su texto. */
function hash53(s) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return 4294967296 * (2097151 & b) + (a >>> 0);
}

/** Clave de una fila por sus valores, sin las diferencias que introduce el CSV de vuelta. */
const rowKey = (vals) => hash53(vals.map((v) => v.replace(/\r\n?/g, "\n").trim()).join("\u0001"));

const throwIfAborted = (signal) => {
  if (signal?.aborted) throw new DOMException("Operación cancelada", "AbortError");
};
const pause = () => new Promise((r) => setTimeout(r, 0));

export class ImportJob {
  constructor(id) {
    this.id = id;
    this.store = new BlockStore(id);
    this.book = null;          // libro de Excel abierto, para poder cambiar de hoja
    this._resetRows([]);
  }

  _resetRows(columns) {
    const n = this.store.count;
    this.columns = columns;
    this.status = new Uint8Array(n);
    this.message = new Uint32Array(n);
    this.ids = null;
    this.texts = [""];
    this.textIndex = new Map([["", 0]]);
    this.counts = [n, 0, 0, 0, 0, 0];
    this.view = null;
    this.marks = null;
    this.problems = null;
    this.plan = null;
    this.cursor = 0;
    this.chunk = null;
  }

  // ======================= Lectura =======================
  /**
   * source: texto pegado o archivo (Blob). Los archivos se leen por trozos, nunca enteros.
   * Sin source, sheet cambia de hoja en el libro de Excel ya abierto.
   */
  async load({ source, sheet }, { signal, progress }) {
    if (source === undefined) return this._readSheet(sheet, { signal, progress });
    this.book = null;
    if (typeof source === "string") return this._read(async (feed) => {
      for (let i = 0; i < source.length; i += TEXT_CHUNK) {
        throwIfAborted(signal);
        await feed(source.slice(i, i + TEXT_CHUNK));
        progress({ read: Math.min(source.length, i + TEXT_CHUNK), size: source.length, rows: this.store.count });
      }
    }, "texto");

    this.book = await openWorkbook(source, { signal });
    if (this.book) return this._readFirstSheet({ signal, progress });
    const start = new Uint8Array(await source.slice(0, 2).arrayBuffer());
    const utf16 = start[0] === 0xff && start[1] === 0xfe ? "utf-16le" : start[0] === 0xfe && start[1] === 0xff ? "utf-16be" : null;
    const decode = (encoding, label) =>
      this._read(async (feed) => {
        const decoder = new TextDecoder(encoding, { fatal: encoding === "utf-8" });
        const reader = source.stream().getReader();
        let read = 0;
        try {
          for (;;) {
            throwIfAborted(signal);
            const { done, value } = await reader.read();
            await feed(done ? decoder.decode() : decoder.decode(value, { stream: true }));
            if (done) return;
            read += value.byteLength;
            progress({ read, size: source.size, rows: this.store.count });
          }
        } finally {
          reader.cancel().catch(() => {});
        }
      }, label);
    if (utf16) return decode(utf16, "UTF-16");
    try {
      return await decode("utf-8", "UTF-8");
    } catch (e) {
      // No es UTF-8 válido: es la codificación con la que Excel guarda "CSV" en Windows.
      if (e instanceof TypeError) return decode("windows-1252", "Windows-1252");
      throw e;
    }
  }

  /** Vacía el conjunto y prepara la llegada de filas: la primera es la cabecera. */
  async _collect() {
    await this.store.destroy();
    this._resetRows([]);
    let columns = null;
    let hints = null;
    let pending = [];
    const head = [];
    const onRow = (row) => {
      if (!columns) {
        columns = row.map((c) => cellText(c).trim());
        hints = new ColumnHints(columns.length);
        return;
      }
      hints.add(row);
      if (head.length < HEAD_ROWS) head.push(row.map(cellText));
      pending.push(row);
    };
    const flush = async (min = FLUSH_ROWS) => {
      if (pending.length < min) return;
      const rows = pending;
      pending = [];
      await this.store.append(rows);
    };
    const finish = async (encoding) => {
      await flush(1);
      this._resetRows(columns || []);
      return { columns: this.columns, count: this.store.count, hints: hints?.cols || [], head, encoding };
    };
    return { onRow, flush, finish };
  }

  /** Lee una hoja del libro. errors: celdas con un error de Excel (#N/A, #REF!…). */
  async _readSheet(k, { signal, progress }) {
    const { onRow, flush, finish } = await this._collect();
    const errors = await this.book.read(k, onRow, { signal, flush: () => flush(), progress: (p) => progress({ ...p, rows: this.store.count }) });
    return { ...(await finish("Excel")), sheets: this.book.sheets, sheet: k, errors };
  }

  /** Lee la primera hoja con datos, dejando para el final las ocultas y las que sólo tienen cabecera. */
  async _readFirstSheet(ctx) {
    const { sheets } = this.book;
    const order = [...sheets.keys()].sort((a, b) => sheets[a].hidden - sheets[b].hidden || a - b);
    let onlyHeader = -1;
    let last = -1;
    for (const k of order) {
      const res = await this._readSheet(k, ctx);
      if (res.count) return res;
      if (res.columns.length && onlyHeader < 0) onlyHeader = k;
      last = k;
    }
    if (last < 0) throw new Error("El libro no tiene hojas con celdas.");
    if (onlyHeader < 0) throw new Error("El libro está vacío: ninguna hoja tiene datos.");
    return this._readSheet(onlyHeader, ctx);
  }

  async _read(pump, encoding) {
    const { onRow, flush, finish } = await this._collect();
    let parser = null;
    let intro = "";
    const feed = async (text) => {
      if (!parser) {
        intro += text;
        if (!intro.includes("\n") && intro.length < HEAD_SEARCH) return;
        parser = new DelimitedParser(detectSeparator(intro), onRow);
        text = intro;
        intro = "";
      }
      parser.push(text);
      await flush();
    };
    await pump(async (text) => feed(text.replace(/^\uFEFF/, "")));
    if (!parser) {
      parser = new DelimitedParser(detectSeparator(intro), onRow);
      parser.push(intro);
    }
    parser.end();
    return finish(encoding);
  }

  async clear() {
    this.book = null;
    await this.store.destroy();
    this._resetRows([]);
  }

  // ======================= Estado de las filas =======================
  _text(s) {
    let k = this.textIndex.get(s);
    if (k === undefined) {
      k = this.texts.push(s) - 1;
      this.textIndex.set(s, k);
    }
    return k;
  }

  _set(i, code, message = "", id = "") {
    this.counts[this.status[i]]--;
    this.counts[code]++;
    this.status[i] = code;
    this.message[i] = this._text(message);
    if (id) {
      this.ids ||= new Uint8Array(this.store.count * 18);
      for (let k = 0; k < 18; k++) this.ids[i * 18 + k] = k < id.length ? id.charCodeAt(k) : 0;
    } else if (this.ids) this.ids.fill(0, i * 18, i * 18 + 18);
  }

  _id(i) {
    if (!this.ids || !this.ids[i * 18]) return "";
    let s = "";
    for (let k = i * 18; k < i * 18 + 18 && this.ids[k]; k++) s += String.fromCharCode(this.ids[k]);
    return s;
  }

  /** Aplica los filtros de estado (códigos ocultos) y devuelve contadores y filas visibles. */
  summary({ hidden = [] } = {}) {
    this.hidden = hidden;
    this.view = null;
    if (hidden.some((code) => this.counts[code])) {
      const hide = new Set(hidden);
      const view = new Uint32Array(this.store.count);
      let n = 0;
      for (let i = 0; i < view.length; i++) if (!hide.has(this.status[i])) view[n++] = i;
      this.view = view.subarray(0, n);
    }
    return { counts: this.counts, visible: this.view ? this.view.length : this.store.count };
  }

  /** Filas visibles [desde, hasta): { i, cells, status, id, message }. */
  async rows({ from, to }) {
    const pos = [];
    const max = this.view ? this.view.length : this.store.count;
    for (let k = from; k < Math.min(to, max); k++) pos.push(this.view ? this.view[k] : k);
    const cells = await this.store.rows(pos);
    return pos.map((i, k) => ({ i, cells: cells[k], status: this.status[i], id: this._id(i), message: this.texts[this.message[i]] }));
  }

  // ======================= Preparación =======================
  /**
   * Revisa las filas que tocaría enviar sin cambiar todavía su estado.
   * scope: "all" | "pending" (las que quedaron sin enviar) | "failed" (y las dudosas con retryUnknown).
   * Devuelve { total, invalid, noKey, example } para la confirmación.
   */
  async check({ plan, scope = "all", retryUnknown = false }, { signal, progress }) {
    const n = this.store.count;
    this.plan = plan;
    this.marks = new Uint8Array(n);
    this.problems = new Map();
    const out = { total: 0, invalid: 0, noKey: 0, example: "" };
    const emptyKey = plan.action === "upsert" ? "External Id vacío" : "Id vacío";
    for await (const block of this.store.scan()) {
      throwIfAborted(signal);
      const rows = block.rows();
      for (let k = 0; k < rows.length; k++) {
        const i = block.start + k;
        const s = this.status[i];
        if (scope === "failed" && s !== STATUS.err && !(retryUnknown && s === STATUS.unk)) continue;
        if (scope === "pending" && s !== STATUS.pending) continue;
        out.total++;
        let why = rowProblem(plan, rows[k]);
        if (why) {
          out.invalid++;
          out.example ||= why;
          why = `No enviada · ${why}`;
        } else if (plan.action !== "insert" && !cellText(rows[k][plan.keyCol]).trim()) {
          out.noKey++;
          why = emptyKey;
        }
        this.marks[i] = why ? 2 : 1;
        if (why) this.problems.set(i, this._text(why));
      }
      progress({ rows: block.start + rows.length, size: n });
      await pause();
    }
    return out;
  }

  /** Pone en cola lo revisado por check(). Devuelve { queued, rejected }. */
  begin() {
    let queued = 0;
    let rejected = 0;
    for (let i = 0; i < this.marks.length; i++) {
      if (this.marks[i] === 1) {
        this._set(i, STATUS.queued);
        queued++;
      } else if (this.marks[i] === 2) {
        this._set(i, STATUS.err, this.texts[this.problems.get(i)]);
        rejected++;
      }
    }
    this.marks = this.problems = null;
    this.cursor = 0;
    this.chunk = null;
    return { queued, rejected };
  }

  /** Cambia de golpe las filas que siguen en un estado: { queued: {status, message}, processing: … }. */
  settle(changes) {
    for (const [name, to] of Object.entries(changes)) {
      const from = STATUS[name];
      if (!this.counts[from]) continue;
      for (let i = 0; i < this.status.length; i++) if (this.status[i] === from) this._set(i, STATUS[to.status], to.message);
    }
    return { counts: this.counts };
  }

  // ======================= REST y Tooling =======================
  /** Siguiente lote de filas en cola, ya marcado como en proceso. null si no quedan. */
  async nextBatch({ size }) {
    const idx = [];
    for (; this.cursor < this.status.length && idx.length < size; this.cursor++) {
      if (this.status[this.cursor] === STATUS.queued) idx.push(this.cursor);
    }
    if (!idx.length) return null;
    idx.forEach((i) => this._set(i, STATUS.processing));
    const rows = await this.store.rows(idx);
    const { plan } = this;
    return {
      idx,
      keys: plan.keyCol >= 0 ? rows.map((r) => cellText(r[plan.keyCol]).trim()) : null,
      records: plan.action === "delete" ? null : rows.map((r) => buildRecord(plan, r)),
    };
  }

  /** results: [{ status, id, message }] alineados con idx. */
  setResults({ idx, results }) {
    idx.forEach((i, k) => this._set(i, STATUS[results[k].status], results[k].message, results[k].id));
  }

  // ======================= Bulk API 2.0 =======================
  /**
   * CSV de la siguiente carga con las filas en cola, hasta maxRows filas o maxBytes de texto.
   * Devuelve { blob, rows, bytes } o null si no quedan filas.
   */
  async nextChunk({ maxBytes, maxRows }, { signal }) {
    const { plan } = this;
    const idx = [];
    const next = [];           // filas con los mismos valores, encadenadas por orden
    const last = new Map();
    const first = new Map();   // huella → primera fila sin resultado
    const encoder = new TextEncoder();
    const parts = [];
    let bytes = 0;
    let text = `${plan.cols.map((c) => quoteCell(bulkName(c), ",")).join(",")}\n`;
    const flush = () => {
      const chunk = encoder.encode(text);
      bytes += chunk.byteLength;
      parts.push(chunk);
      text = "";
    };
    const size = BlockStore.blockRows;
    outer: while (this.cursor < this.status.length) {
      throwIfAborted(signal);
      const b = Math.floor(this.cursor / size);
      const rows = await this.store.block(b);
      for (; this.cursor < Math.min(this.status.length, (b + 1) * size); this.cursor++) {
        if (this.status[this.cursor] !== STATUS.queued) continue;
        if (idx.length >= maxRows || bytes + text.length >= maxBytes) break outer;
        const vals = plan.cols.map((c) => bulkValue(plan, c, rows[this.cursor % size]));
        text += `${vals.map((v) => quoteCell(v, ",")).join(",")}\n`;
        const key = rowKey(vals);
        const k = idx.push(this.cursor) - 1;
        next.push(-1);
        if (last.has(key)) next[last.get(key)] = k;
        else first.set(key, k);
        last.set(key, k);
        if (text.length > TEXT_CHUNK) flush();
      }
    }
    if (!idx.length) return null;
    if (text) flush();
    this.chunk = { idx: Uint32Array.from(idx), next: Int32Array.from(next), first, extra: { count: 0, statuses: new Set(), first: null } };
    return { blob: new Blob(parts, { type: "text/csv" }), rows: idx.length, bytes };
  }

  /** Cambia el estado de las filas de la carga actual que aún no tienen resultado. */
  setChunk({ status, message = "" }) {
    for (const i of this.chunk.idx) {
      if (this.status[i] === STATUS.queued || this.status[i] === STATUS.processing) this._set(i, STATUS[status], message);
    }
  }

  /** Empareja un CSV de resultados del job con las filas de la carga actual. */
  async applyBulk({ kind, buffer, state }) {
    const { plan, chunk } = this;
    const decoder = new TextDecoder("utf-8");
    let head = null;
    let pos = null;
    let col = null;
    const make = {
      successfulResults: (r) => ({
        status: "ok",
        id: r[col.sf__id] || "",
        message: plan.action === "delete" ? "Eliminado" : r[col.sf__created] === "true" ? "Creado" : "Actualizado",
      }),
      failedResults: (r) => ({ status: "err", id: r[col.sf__id] || "", message: r[col.sf__error] || "Error sin detalle" }),
      unprocessedrecords: () => ({ status: "pending", id: "", message: `No procesada (job ${state === "Aborted" ? "abortado" : "detenido"})` }),
    }[kind];
    const parser = new DelimitedParser(",", (r) => {
      if (!head) {
        head = r.map((x) => x.toLowerCase());
        pos = plan.cols.map((c) => head.indexOf(bulkName(c).toLowerCase()));
        col = Object.fromEntries(["sf__id", "sf__created", "sf__error"].map((n) => [n, head.indexOf(n)]));
        return;
      }
      const result = make(r);
      const key = rowKey(pos.map((p) => (p >= 0 ? r[p] ?? "" : "")));
      const k = chunk.first.get(key);
      if (k === undefined) {
        chunk.extra.count++;
        chunk.extra.statuses.add(result.status);
        chunk.extra.first ||= result;
        return;
      }
      if (chunk.next[k] >= 0) chunk.first.set(key, chunk.next[k]);
      else chunk.first.delete(key);
      this._set(chunk.idx[k], STATUS[result.status], result.message, result.id);
    });
    for (let off = 0; off < buffer.byteLength; off += TEXT_CHUNK) {
      parser.push(decoder.decode(new Uint8Array(buffer, off, Math.min(TEXT_CHUNK, buffer.byteLength - off)), { stream: true }));
      await pause();
    }
    parser.push(decoder.decode());
    parser.end();
  }

  /**
   * Cierra la carga actual. Los resultados que no se pudieron atribuir a una fila concreta sólo
   * se dan por buenos si no hay duda: tantos como filas pendientes y todos con el mismo final.
   */
  closeChunk({ state, errorMessage = "", missing = "" }) {
    const { idx, extra } = this.chunk;
    const pending = [...idx].filter((i) => this.status[i] === STATUS.processing);
    const certain = !missing && extra.count === pending.length && extra.statuses.size === 1 ? extra.first.status : null;
    let result;
    if (certain === "ok") result = ["ok", "Procesada (Salesforce no permite saber qué Id le corresponde)"];
    else if (certain) result = [certain, extra.first.message];
    else if (missing) result = ["unk", `El job terminó (${state}), pero no se pudo descargar su resultado: ${missing}`];
    else if (state === "Failed" && !extra.count) result = ["err", errorMessage || "El job de Bulk API falló"];
    else result = ["unk", `El job terminó (${state}), pero su resultado no se pudo emparejar con esta fila`];
    pending.forEach((i) => this._set(i, STATUS[result[0]], result[1]));
    this.chunk = null;
    return { counts: this.counts };
  }

  // ======================= Copiar y descargar =======================
  /** Resultados como texto (to: "text") o archivo (to: "file"). */
  async export({ sep, withStatus, withData, visible, to }, { signal, progress }) {
    const width = this.columns.length;
    const line = (cells) => cells.map((v) => quoteCell(v, sep)).join(sep);
    const head = line([...(withStatus ? ["Estado", "Id", "Mensaje"] : []), ...(withData ? this.columns : [])]);
    const view = visible ? this.view : null;
    const total = view ? view.length : this.store.count;
    const sink = to === "file" ? new FileSink(this.id, "text/csv;charset=utf-8") : null;
    const out = [];
    const write = async (text) => (sink ? sink.write(text) : void out.push(text));
    try {
      await write((sink ? "\uFEFF" : "") + head);
      let p = 0;
      for await (const block of this.store.scan()) {
        throwIfAborted(signal);
        const rows = block.rows();
        const end = block.start + rows.length;
        const lines = [];
        for (let i = block.start; i < end; i++) {
          if (view) {
            if (view[p] !== i) continue;
            p++;
          }
          const cells = withStatus ? [LABEL[this.status[i]], this._id(i), this.texts[this.message[i]]] : [];
          if (withData) for (let c = 0; c < width; c++) cells.push(rows[i - block.start][c] ?? "");
          lines.push(line(cells));
        }
        if (lines.length) await write(`\r\n${lines.join("\r\n")}`);
        progress({ rows: view ? p : end, size: total });
      }
      return sink ? { file: await sink.close(), rows: total } : { text: out.join(""), rows: total };
    } catch (e) {
      await sink?.abandon();
      throw e;
    }
  }

  /** Ids únicos de las filas correctas. */
  okIds() {
    const ids = new Set();
    for (let i = 0; i < this.status.length; i++) {
      if (this.status[i] !== STATUS.ok) continue;
      const id = this._id(i);
      if (id) ids.add(id);
    }
    return [...ids];
  }

  dispose() {
    return this.store.destroy();
  }
}
