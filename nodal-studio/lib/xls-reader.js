// Nodal Studio · Lector de libros .xls (Excel 95 a 2003): contenedor OLE2 con registros BIFF5 o BIFF8.
// Una hoja .xls tiene como máximo 65.536 filas, así que el archivo se lee entero.
import { cellFormat, cellValue, denseRow } from "./spreadsheet.js";
import { abortError } from "./retry.js";

const damaged = (cause) => new Error("El archivo .xls está dañado o incompleto. Ábrelo en Excel, guárdalo como .xlsx y vuelve a cargarlo.", { cause });
const locked = () => new Error("El archivo está protegido con contraseña: quítala en Excel y vuelve a cargarlo.");

const END_OF_CHAIN = 0xfffffffe;
const ERRORS = { 0x00: "#NULL!", 0x07: "#DIV/0!", 0x0f: "#VALUE!", 0x17: "#REF!", 0x1d: "#NAME?", 0x24: "#NUM!", 0x2a: "#N/A" };
const CODEPAGES = { 932: "shift_jis", 936: "gbk", 949: "euc-kr", 950: "big5", 1200: "utf-16le", 10000: "macintosh" };
const REC = {
  FORMULA: 0x06, EOF: 0x0a, DATEMODE: 0x22, FILEPASS: 0x2f, CONTINUE: 0x3c, CODEPAGE: 0x42, BOUNDSHEET: 0x85, MULRK: 0xbd, RSTRING: 0xd6,
  XF: 0xe0, SST: 0xfc, LABELSST: 0xfd, NUMBER: 0x203, LABEL: 0x204, BOOLERR: 0x205, STRING: 0x207, RK: 0x27e, FORMAT: 0x41e, BOF: 0x809,
};

// ======================= Contenedor OLE2 =======================
/** Flujos del contenedor por nombre: { nombre: () => Uint8Array }. */
function readContainer(buffer) {
  const v = new DataView(buffer);
  const size = 1 << v.getUint16(30, true);
  const miniSize = 1 << v.getUint16(32, true);
  const sectors = Math.ceil(buffer.byteLength / size);
  const offset = (s) => (s + 1) * size;
  const perSector = size / 4;

  const chain = (start, next, max) => {
    const out = [];
    for (let s = start; s < END_OF_CHAIN - 1; s = next(s)) {
      if (s === undefined || out.push(s) > max) throw damaged();
    }
    return out;
  };

  // Tabla de sectores: 109 entradas en la cabecera y el resto encadenadas.
  const fatSectors = [];
  for (let i = 0; i < 109; i++) {
    const s = v.getUint32(76 + i * 4, true);
    if (s < END_OF_CHAIN - 1) fatSectors.push(s);
  }
  for (let s = v.getUint32(68, true), n = 0; s < END_OF_CHAIN - 1; n++) {
    if (n > sectors) throw damaged();
    for (let i = 0; i < perSector - 1; i++) {
      const f = v.getUint32(offset(s) + i * 4, true);
      if (f < END_OF_CHAIN - 1) fatSectors.push(f);
    }
    s = v.getUint32(offset(s) + (perSector - 1) * 4, true);
  }
  const nextSector = (s) => {
    const table = fatSectors[Math.floor(s / perSector)];
    return table === undefined ? undefined : v.getUint32(offset(table) + (s % perSector) * 4, true);
  };
  const readChain = (start, length) => {
    const list = chain(start, nextSector, sectors);
    const out = new Uint8Array(list.length * size);
    list.forEach((s, i) => {
      const from = offset(s);
      out.set(new Uint8Array(buffer, from, Math.min(size, Math.max(0, buffer.byteLength - from))), i * size);
    });
    return length === undefined ? out : out.subarray(0, length);
  };

  const dir = readChain(v.getUint32(48, true));
  const dv = new DataView(dir.buffer);
  const entries = [];
  for (let p = 0; p + 128 <= dir.length; p += 128) {
    const type = dir[p + 66];
    const nameLen = Math.max(0, dv.getUint16(p + 64, true) - 2);
    if (type) entries.push({ type, name: new TextDecoder("utf-16le").decode(dir.subarray(p, p + nameLen)), start: dv.getUint32(p + 116, true), size: dv.getUint32(p + 120, true) });
  }
  const cutoff = v.getUint32(56, true);
  let mini = null;
  const readMini = (start, length) => {
    if (!mini) {
      const root = entries.find((e) => e.type === 5);
      const table = readChain(v.getUint32(60, true));
      mini = { data: readChain(root.start, root.size), table: new DataView(table.buffer) };
    }
    const list = chain(start, (s) => mini.table.getUint32(s * 4, true), Math.ceil(mini.data.length / miniSize));
    const out = new Uint8Array(list.length * miniSize);
    list.forEach((s, i) => out.set(mini.data.subarray(s * miniSize, (s + 1) * miniSize), i * miniSize));
    return out.subarray(0, length);
  };
  return Object.fromEntries(entries.filter((e) => e.type === 2).map((e) => [e.name, () => (e.size < cutoff ? readMini(e.start, e.size) : readChain(e.start, e.size))]));
}

// ======================= Registros =======================
/** Lee un registro y los CONTINUE que lo siguen como una sola secuencia. */
class Pieces {
  constructor(parts) {
    this.parts = parts;
    this.k = 0;
    this.p = 0;
  }

  get part() {
    return this.parts[this.k];
  }

  /** Salta a la parte siguiente si la actual se ha terminado. Devuelve true si ha cambiado. */
  _advance() {
    if (this.p < this.part.length) return false;
    this.k++;
    this.p = 0;
    if (!this.part) throw damaged();
    return true;
  }

  u8() {
    this._advance();
    return this.part[this.p++];
  }

  u16() {
    return this.u8() | (this.u8() << 8);
  }

  u32() {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }

  skip(n) {
    while (n > 0) {
      this._advance();
      const step = Math.min(n, this.part.length - this.p);
      this.p += step;
      n -= step;
    }
  }

  /** Texto de BIFF8. Si se parte entre registros, cada parte empieza indicando su codificación. */
  text(length) {
    const flags = this.u8();
    let wide = flags & 1;
    const runs = flags & 8 ? this.u16() : 0;
    const extra = flags & 4 ? this.u32() : 0;
    let out = "";
    for (let left = length; left > 0; ) {
      if (this._advance()) wide = this.u8() & 1;
      const width = wide ? 2 : 1;
      const n = Math.min(left, Math.floor((this.part.length - this.p) / width));
      if (!n) throw damaged();
      const codes = new Array(n);
      for (let i = 0; i < n; i++) codes[i] = wide ? this.part[this.p + i * 2] | (this.part[this.p + i * 2 + 1] << 8) : this.part[this.p + i];
      for (let i = 0; i < n; i += 8192) out += String.fromCharCode(...codes.slice(i, i + 8192));
      this.p += n * width;
      left -= n;
    }
    this.skip(runs * 4 + extra);
    return out;
  }
}

/** Número comprimido en 30 bits. */
function rkValue(view, p) {
  const rk = view.getInt32(p, true);
  let n;
  if (rk & 2) n = rk >> 2;
  else {
    const d = new DataView(new ArrayBuffer(8));
    d.setInt32(4, rk & ~3, true);
    n = d.getFloat64(0, true);
  }
  return rk & 1 ? n / 100 : n;
}

export async function openXls(blob) {
  try {
    return readBook(await blob.arrayBuffer());
  } catch (e) {
    if (e instanceof RangeError || e instanceof TypeError) throw damaged(e);
    throw e;
  }
}

function readBook(buffer) {
  const streams = readContainer(buffer);
  if (streams.EncryptedPackage) throw locked();
  const open = streams.Workbook || streams.WORKBOOK || streams.Book || streams.BOOK;
  if (!open) throw new Error("El archivo no contiene ninguna hoja de Excel (puede ser un documento de Word u otro programa).");
  const bytes = open();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  /** Recorre los registros desde una posición hasta que fn devuelva false o se acabe el flujo. */
  const walk = (from, fn) => {
    for (let p = from; p + 4 <= bytes.length; ) {
      const type = view.getUint16(p, true);
      const len = view.getUint16(p + 2, true);
      if (p + 4 + len > bytes.length) throw damaged();
      if (fn(type, p + 4, len) === false) return;
      p += 4 + len;
    }
  };
  const pieces = (at, len) => {
    const parts = [bytes.subarray(at, at + len)];
    for (let p = at + len; p + 4 <= bytes.length && view.getUint16(p, true) === REC.CONTINUE; ) {
      const n = view.getUint16(p + 2, true);
      parts.push(bytes.subarray(p + 4, p + 4 + n));
      p += 4 + n;
    }
    return new Pieces(parts);
  };

  let biff8 = true;
  let date1904 = false;
  let decoder = new TextDecoder("windows-1252");
  let shared = [];
  const codes = new Map();
  const xf = [];
  const sheets = [];
  const narrow = (at, len) => decoder.decode(bytes.subarray(at, at + len)); // texto de BIFF5

  walk(0, (type, at, len) => {
    switch (type) {
      case REC.BOF:
        biff8 = view.getUint16(at, true) >= 0x600;
        break;
      case REC.FILEPASS:
        throw locked();
      case REC.CODEPAGE: {
        const cp = view.getUint16(at, true);
        try {
          decoder = new TextDecoder(CODEPAGES[cp] || `windows-${cp}`);
        } catch {
          /* página de códigos de MS-DOS: se conserva windows-1252 */
        }
        break;
      }
      case REC.DATEMODE:
        date1904 = view.getUint16(at, true) === 1;
        break;
      case REC.FORMAT:
        codes.set(view.getUint16(at, true), biff8 ? new Pieces([bytes.subarray(at + 4, at + len)]).text(view.getUint16(at + 2, true)) : narrow(at + 3, bytes[at + 2]));
        break;
      case REC.XF:
        xf.push(view.getUint16(at + 2, true));
        break;
      case REC.BOUNDSHEET: {
        const n = bytes[at + 6];
        const name = biff8 ? new Pieces([bytes.subarray(at + 7, at + len)]).text(n) : narrow(at + 7, n);
        if (bytes[at + 5] === 0) sheets.push({ name, hidden: (bytes[at + 4] & 3) !== 0, at: view.getUint32(at, true) }); // ni gráficos ni macros
        break;
      }
      case REC.SST: {
        const src = pieces(at, len);
        src.skip(4);
        const total = src.u32();
        shared = new Array(total);
        for (let i = 0; i < total; i++) shared[i] = src.text(src.u16());
        break;
      }
      case REC.EOF:
        return false;
    }
  });
  const formats = xf.map((id) => cellFormat(id, codes.get(id)));

  function readSheet(k) {
    const rows = [];
    let errors = 0;
    let depth = 0;        // los gráficos incrustados llevan su propio BOF … EOF dentro de la hoja
    let waiting = null;   // celda de una fórmula cuyo texto llega en el registro siguiente
    const put = (r, c, v) => {
      if (v !== "") (rows[r] ||= [])[c] = v;
    };
    const number = (r, c, style, n) => put(r, c, cellValue(n, formats[style] || cellFormat(0), date1904));
    const boolOrError = (value, isError) => {
      if (!isError) return value ? "true" : "false";
      errors++;
      return ERRORS[value] || "#ERROR";
    };
    walk(sheets[k].at, (type, at, len) => {
      if (type === REC.BOF) depth++;
      else if (type === REC.EOF) return --depth > 0;
      if (depth !== 1) return true;
      const r = len >= 6 ? view.getUint16(at, true) : 0;
      const c = len >= 6 ? view.getUint16(at + 2, true) : 0;
      const style = len >= 6 ? view.getUint16(at + 4, true) : 0;
      switch (type) {
        case REC.LABELSST:
          put(r, c, shared[view.getUint32(at + 6, true)] ?? "");
          break;
        case REC.LABEL:
        case REC.RSTRING: {
          const n = view.getUint16(at + 6, true);
          put(r, c, biff8 ? pieces(at + 8, len - 8).text(n) : narrow(at + 8, n));
          break;
        }
        case REC.NUMBER:
          number(r, c, style, view.getFloat64(at + 6, true));
          break;
        case REC.RK:
          number(r, c, style, rkValue(view, at + 6));
          break;
        case REC.MULRK:
          for (let p = at + 4, col = c; p + 6 <= at + len - 2; p += 6, col++) number(r, col, view.getUint16(p, true), rkValue(view, p + 2));
          break;
        case REC.BOOLERR:
          put(r, c, boolOrError(bytes[at + 6], bytes[at + 7] === 1));
          break;
        case REC.FORMULA:
          waiting = null;
          if (view.getUint16(at + 12, true) !== 0xffff) number(r, c, style, view.getFloat64(at + 6, true));
          else if (bytes[at + 6] === 0) waiting = [r, c];
          else if (bytes[at + 6] < 3) put(r, c, boolOrError(bytes[at + 8], bytes[at + 6] === 2));
          break;
        case REC.STRING:
          if (waiting) {
            const n = view.getUint16(at, true);
            put(waiting[0], waiting[1], biff8 ? pieces(at + 2, len - 2).text(n) : narrow(at + 2, n));
            waiting = null;
          }
          break;
      }
      return true;
    });
    return { rows, errors };
  }

  return {
    sheets: sheets.map(({ name, hidden }) => ({ name, hidden })),
    async read(k, onRow, { signal, progress, flush }) {
      let data;
      try {
        data = readSheet(k);
      } catch (e) {
        if (e instanceof RangeError || e instanceof TypeError) throw damaged(e);
        throw e;
      }
      for (let r = 0; r < data.rows.length; r++) {
        const row = data.rows[r] && denseRow(data.rows[r]);
        data.rows[r] = undefined;
        if (row) onRow(row);
        if (r % 500) continue;
        if (signal?.aborted) throw abortError();
        await flush();
        progress({ read: (r / data.rows.length) * bytes.length, size: bytes.length });
      }
      return data.errors;
    },
  };
}
