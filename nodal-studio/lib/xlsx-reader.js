// Nodal Studio · Lector de libros .xlsx y .xlsm (ZIP con XML). La hoja se descomprime y se analiza por
// trozos con las APIs del navegador (DecompressionStream): sólo los textos compartidos del libro
// quedan en memoria.
import { MarkupScanner, attr, decodeEntities } from "./markup.js";
import { cellFormat, cellValue, denseRow, isoCell } from "./spreadsheet.js";
import { abortError } from "./retry.js";

const damaged = (cause) => new Error("El archivo de Excel está dañado o incompleto. Ábrelo en Excel, guárdalo de nuevo y vuelve a cargarlo.", { cause });

// ======================= ZIP =======================
class Zip {
  static async open(blob) {
    const zip = new Zip();
    zip.blob = blob;
    zip.entries = new Map();
    const tailAt = Math.max(0, blob.size - 65557);
    const tail = await zip._view(tailAt, blob.size);
    let end = tail.byteLength - 22;
    while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw damaged();
    let count = tail.getUint16(end + 10, true);
    let size = tail.getUint32(end + 12, true);
    let at = tail.getUint32(end + 16, true);
    if ((count === 0xffff || at === 0xffffffff || size === 0xffffffff) && end >= 20 && tail.getUint32(end - 20, true) === 0x07064b50) {
      const where = Number(tail.getBigUint64(end - 12, true));
      const z = await zip._view(where, where + 56);
      count = Number(z.getBigUint64(32, true));
      size = Number(z.getBigUint64(40, true));
      at = Number(z.getBigUint64(48, true));
    }
    const dir = await zip._view(at, at + size);
    const names = new TextDecoder("utf-8");
    for (let p = 0, k = 0; k < count; k++) {
      if (dir.getUint32(p, true) !== 0x02014b50) throw damaged();
      const nameLen = dir.getUint16(p + 28, true);
      const extraLen = dir.getUint16(p + 30, true);
      const name = names.decode(new Uint8Array(dir.buffer, p + 46, nameLen)).replace(/\\/g, "/");
      const entry = {
        encrypted: (dir.getUint16(p + 8, true) & 1) === 1,
        method: dir.getUint16(p + 10, true),
        packed: dir.getUint32(p + 20, true),
        size: dir.getUint32(p + 24, true),
        at: dir.getUint32(p + 42, true),
      };
      // ZIP64: los valores que no caben en 32 bits están en el campo extra 1, en este orden.
      for (let x = p + 46 + nameLen, stop = x + extraLen; x + 4 <= stop; x += 4 + dir.getUint16(x + 2, true)) {
        if (dir.getUint16(x, true) !== 1) continue;
        let v = x + 4;
        for (const field of ["size", "packed", "at"]) {
          if (entry[field] !== 0xffffffff) continue;
          entry[field] = Number(dir.getBigUint64(v, true));
          v += 8;
        }
      }
      zip.entries.set(name.toLowerCase(), entry);
      p += 46 + nameLen + extraLen + dir.getUint16(p + 32, true);
    }
    return zip;
  }

  async _view(from, to) {
    return new DataView(await this.blob.slice(from, to).arrayBuffer());
  }

  find(path) {
    return this.entries.get(path.toLowerCase());
  }

  /** Contenido de una entrada como texto, por trozos: yield { text, done } (done: parte leída, de 0 a 1). */
  async *text(entry, signal) {
    if (entry.encrypted) throw new Error("El archivo está protegido con contraseña: quítala en Excel y vuelve a cargarlo.");
    if (entry.method !== 0 && entry.method !== 8) throw damaged();
    const local = await this._view(entry.at, entry.at + 30);
    if (local.getUint32(0, true) !== 0x04034b50) throw damaged();
    const from = entry.at + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    let stream = this.blob.slice(from, from + entry.packed).stream();
    if (entry.method === 8) stream = stream.pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const decoder = new TextDecoder("utf-8");
    let read = 0;
    try {
      for (;;) {
        if (signal?.aborted) throw abortError();
        const { done, value } = await reader.read();
        if (done) return;
        read += value.byteLength;
        yield { text: decoder.decode(value, { stream: true }), done: entry.size ? Math.min(1, read / entry.size) : 1 };
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  /** Recorre un XML pequeño avisando sólo de las etiquetas que se abren y se cierran. */
  async scan(path, { open, close = () => {} }, signal) {
    const entry = this.find(path);
    if (!entry) return false;
    const scanner = new MarkupScanner({ open, close, text() {} });
    for await (const { text } of this.text(entry, signal)) scanner.push(text);
    return true;
  }
}

// ======================= Libro =======================
/** Ruta de una relación respecto a la carpeta de su archivo. */
function resolvePath(base, target) {
  if (target.startsWith("/")) return target.slice(1);
  const out = base.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "..") out.pop();
    else if (part !== ".") out.push(part);
  }
  return out.join("/");
}

async function relations(zip, path, signal) {
  const slash = path.lastIndexOf("/") + 1;
  const out = [];
  await zip.scan(`${path.slice(0, slash)}_rels/${path.slice(slash)}.rels`, {
    open: (name, raw) => {
      if (name === "Relationship" && attr(raw, "TargetMode") !== "External") {
        out.push({ id: attr(raw, "Id"), type: (attr(raw, "Type") || "").split("/").pop(), path: resolvePath(path, attr(raw, "Target") || "") });
      }
    },
  }, signal);
  return out;
}

/** Saltos de línea de XML y caracteres de control, que Excel guarda como _x000D_. */
const unescapeText = (s) => (s.includes("\r") ? s.replace(/\r\n?/g, "\n") : s).replace(/_x([0-9A-Fa-f]{4})_/g, (_, x) => String.fromCharCode(parseInt(x, 16)));

/** Índice de columna de una referencia: "A1" → 0, "AB7" → 27. */
function columnOf(ref) {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i) & 0xdf;
    if (c < 65 || c > 90) break;
    n = n * 26 + c - 64;
  }
  return n - 1;
}

async function readStyles(zip, path, signal) {
  const codes = new Map();
  const formats = [];
  let inCells = false;
  await zip.scan(path, {
    open(name, raw) {
      if (name === "numFmt") codes.set(Number(attr(raw, "numFmtId")), attr(raw, "formatCode") || "");
      else if (name === "cellXfs") inCells = true;
      else if (name === "xf" && inCells) {
        const id = Number(attr(raw, "numFmtId")) || 0;
        formats.push(cellFormat(id, codes.get(id)));
      }
    },
    close(name) {
      if (name === "cellXfs") inCells = false;
    },
  }, signal);
  return formats;
}

/** Los datos comprimidos no válidos llegan como TypeError y las posiciones imposibles, como RangeError. */
async function explain(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof TypeError || e instanceof RangeError) throw damaged(e);
    throw e;
  }
}

export const openXlsx = (blob, { signal } = {}) => explain(() => openBook(blob, signal));

async function openBook(blob, signal) {
  const zip = await Zip.open(blob);
  const root = (await relations(zip, "", signal)).find((r) => r.type === "officeDocument")?.path || "xl/workbook.xml";
  if (root.endsWith(".bin")) throw new Error("Los libros binarios .xlsb no se pueden leer. Guárdalo como .xlsx en Excel y vuelve a cargarlo.");
  if (!zip.find(root)) {
    throw new Error(zip.find("content.xml") ? "Es una hoja de OpenDocument (.ods). Guárdala como .xlsx y vuelve a cargarla." : "El archivo es un .zip, no un libro de Excel.");
  }
  const rels = await relations(zip, root, signal);
  const byId = new Map(rels.map((r) => [r.id, r]));
  const sheets = [];
  let date1904 = false;
  await zip.scan(root, {
    open(name, raw) {
      if (name === "workbookPr") date1904 ||= /^(1|true)$/.test(attr(raw, "date1904") || ""); // Excel repite la etiqueta en sus extensiones
      else if (name === "sheet") {
        const rel = byId.get(attr(raw, "id"));
        if (rel?.type === "worksheet" && zip.find(rel.path)) sheets.push({ name: attr(raw, "name") || `Hoja ${sheets.length + 1}`, hidden: /hidden/i.test(attr(raw, "state") || ""), path: rel.path });
      }
    },
  }, signal);
  const strings = zip.find(rels.find((r) => r.type === "sharedStrings")?.path || "");
  const formats = await readStyles(zip, rels.find((r) => r.type === "styles")?.path || "", signal);
  let shared = null; // se leen al abrir la primera hoja y sirven para las demás

  async function loadShared(ctx, onPart) {
    const list = [];
    let value = null;
    let capture = false;
    let phonetic = false;
    const scanner = new MarkupScanner({
      open(name) {
        if (name === "si") value = "";
        else if (name === "rPh") phonetic = true; // guía de pronunciación: no es parte del texto
        else if (name === "t") capture = value !== null && !phonetic;
      },
      close(name) {
        if (name === "t") capture = false;
        else if (name === "rPh") phonetic = false;
        else if (name === "si") {
          list.push(unescapeText(value));
          value = null;
        }
      },
      text(s, plain) {
        if (capture) value += plain ? s : decodeEntities(s);
      },
    });
    for await (const { text, done } of zip.text(strings, ctx.signal)) {
      scanner.push(text);
      onPart(done);
    }
    return list;
  }

  async function read(k, onRow, { signal: stop, progress, flush }) {
    const entry = zip.find(sheets[k].path);
    const ctx = { signal: stop };
    const before = strings && !shared ? strings.packed : 0;
    const size = before + entry.packed;
    if (before) shared = await loadShared(ctx, (done) => progress({ read: done * before, size }));
    let cells = null;
    let col = -1;
    let type = "n";
    let style = 0;
    let value = "";
    let capture = false;
    let inline = false;
    let phonetic = false;
    let finished = false;
    let errors = 0;

    const cellText = () => {
      switch (type) {
        case "s": return shared?.[Number(value)] ?? "";
        case "b": return value === "" ? "" : value === "1" || value === "true" ? "true" : "false";
        case "e": errors++; return value;
        case "d": return isoCell(value);
        case "n": {
          if (value === "") return "";
          const n = Number(value);
          return Number.isNaN(n) ? value : cellValue(n, formats[style] || cellFormat(0), date1904);
        }
        default: return unescapeText(value); // str, inlineStr
      }
    };

    const scanner = new MarkupScanner({
      open(name, raw) {
        if (finished) return;
        switch (name) {
          case "row":
            cells = [];
            col = -1;
            break;
          case "c": {
            if (!cells) return;
            const ref = attr(raw, "r");
            col = ref ? columnOf(ref) : col + 1;
            type = attr(raw, "t") || "n";
            style = Number(attr(raw, "s")) || 0;
            value = "";
            break;
          }
          case "v": capture = !!cells; break;
          case "is": inline = true; break;
          case "rPh": phonetic = true; break;
          case "t": capture = inline && !phonetic; break;
        }
      },
      close(name) {
        switch (name) {
          case "v":
          case "t": capture = false; break;
          case "is": inline = false; break;
          case "rPh": phonetic = false; break;
          case "c":
            if (cells && col >= 0) {
              const v = cellText();
              if (v !== "") cells[col] = v;
            }
            break;
          case "row": {
            const row = cells?.length ? denseRow(cells) : null;
            if (row) onRow(row);
            cells = null;
            break;
          }
          case "sheetData": finished = true; break;
        }
      },
      text(s, plain) {
        if (capture) value += plain ? s : decodeEntities(s);
      },
    });
    for await (const { text, done } of zip.text(entry, stop)) {
      scanner.push(text);
      await flush();
      progress({ read: before + done * entry.packed, size });
      if (finished) break;
    }
    if (!finished) throw damaged();
    return errors;
  }

  return {
    sheets: sheets.map(({ name, hidden }) => ({ name, hidden })),
    read: (k, onRow, ctx) => explain(() => read(k, onRow, ctx)),
  };
}
