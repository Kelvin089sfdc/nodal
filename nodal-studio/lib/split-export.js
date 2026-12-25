// Nodal Studio · CSV dividido en partes, dentro del worker de datos.
//
// Trabaja con los bytes que envía Salesforce, sin convertirlos en filas: busca el final de cada
// registro (un salto de línea fuera de comillas) y copia los tramos al archivo de la parte
// actual. En memoria sólo está el lote que se acaba de descargar; las partes van al disco.
import { FileSink } from "./block-store.js";
import { dateFormatter, formatCsvDates } from "./date-format.js";

const QUOTE = 34;
const LF = 10;
const CR = 13;
const BOM = Uint8Array.of(0xef, 0xbb, 0xbf);

/** Escribe registros en archivos sucesivos. rows y bytes: límite de cada parte (0 = sin límite). */
export class PartWriter {
  constructor(id, { rows = 0, bytes = 0, bom = true } = {}) {
    Object.assign(this, { id, limitRows: rows, limitBytes: bytes, bom });
    this.header = null;    // bytes de la fila de encabezados, con su salto de línea
    this.sink = null;
    this.number = 0;       // parte en curso
    this.partRows = 0;
    this.partBytes = 0;
    this.rows = 0;         // registros en total
  }

  async _open() {
    this.sink = new FileSink(this.id, "text/csv;charset=utf-8");
    this.number++;
    this.partRows = 0;
    if (this.bom) await this.sink.writeBytes(BOM);
    await this.sink.writeBytes(this.header);
    this.partBytes = this.header.length + (this.bom ? BOM.length : 0);
  }

  async _close() {
    const { number, partRows: rows, partBytes: bytes, sink } = this;
    this.sink = null;
    return { number, rows, bytes, file: await sink.close() };
  }

  /**
   * Añade un trozo de CSV con registros completos. header: el trozo empieza por los encabezados
   * (se guardan los del primero y se omiten los demás). Devuelve las partes que se han llenado.
   */
  async append(data, { header = false } = {}) {
    const done = [];
    let quoted = false;
    let start = 0;            // principio del registro actual
    let run = 0;              // principio de lo que falta por escribir
    const write = async (to) => {
      if (to > run) await this.sink.writeBytes(data.subarray(run, to));
      run = to;
    };
    for (let i = 0; i < data.length; i++) {
      const c = data[i];
      if (c === QUOTE) quoted = !quoted;
      if (i + 1 < data.length && (c !== LF || quoted)) continue; // el último byte siempre cierra un registro
      const end = i + 1;
      const size = end - start;
      if (header) {
        if (!this.header) {
          this.header = new Uint8Array(size + (c === LF ? 0 : 1)).fill(LF);
          this.header.set(data.subarray(0, end));
        }
        header = false;
        run = start = end;
        continue;
      }
      if (c === LF && (size === 1 || (size === 2 && data[start] === CR))) { // línea en blanco
        await write(start);
        run = start = end;
        continue;
      }
      const full = this.partRows > 0 && ((this.limitRows && this.partRows >= this.limitRows) || (this.limitBytes && this.partBytes + size > this.limitBytes));
      if (this.sink && full) {
        await write(start);
        done.push(await this._close());
      }
      if (!this.sink) await this._open();
      this.partRows++;
      this.rows++;
      this.partBytes += size;
      start = end;
      if (c !== LF) { // el último registro llegó sin salto de línea
        await write(end);
        await this.sink.writeBytes(Uint8Array.of(LF));
        this.partBytes++;
      }
    }
    await write(data.length);
    return done;
  }

  /** Cierra la última parte. Sin registros queda un archivo sólo con los encabezados. */
  async finish() {
    if (!this.sink && this.header && !this.number) await this._open();
    return this.sink ? [await this._close()] : [];
  }

  async cancel() {
    await this.sink?.abandon();
    this.sink = null;
  }
}

/** Descarga de los resultados de un job: la página pide los lotes a Salesforce y los cede aquí. */
export class SplitExport {
  constructor(id) {
    this.id = id;
    this.writer = null;
    this.format = null; // formato corto de las fechas
  }

  async start({ dates, ...options }) {
    await this.writer?.cancel();
    this.format = dateFormatter(dates);
    this.writer = new PartWriter(this.id, options);
  }

  /** CSV completo (resultados de un job de ingesta) con las fechas formateadas. */
  async formatDates({ buffer, dates }) {
    return { file: new Blob([formatCsvDates(new Uint8Array(buffer), dateFormatter(dates))]) };
  }

  _state(parts) {
    return { parts, rows: this.writer.rows, part: Math.max(1, this.writer.number) };
  }

  async add({ buffer }, { signal }) {
    if (signal?.aborted) throw new DOMException("Operación cancelada", "AbortError");
    return this._state(await this.writer.append(formatCsvDates(new Uint8Array(buffer), this.format), { header: true }));
  }

  async finish() {
    return this._state(await this.writer.finish());
  }

  cancel() {
    return this.writer?.cancel();
  }

  dispose() {
    return this.cancel();
  }
}
