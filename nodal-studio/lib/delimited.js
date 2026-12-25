// Nodal Studio · CSV y TSV por trozos. Sin DOM: lo usan las páginas y el worker de datos.

/** Celda entrecomillada sólo si hace falta. */
export function quoteCell(v, sep) {
  const s = v == null ? "" : String(v);
  return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const count = (s, ch) => s.split(ch).length - 1;

/** Separador que usa la primera línea: tabulador (Excel), punto y coma o coma. */
export function detectSeparator(text) {
  const first = text.split(/\r?\n/, 1)[0] || "";
  return first.includes("\t") ? "\t" : count(first, ";") > count(first, ",") ? ";" : ",";
}

const QUOTE = 34;
const LF = 10;
const CR = 13;

// Estados del analizador
const START = 0;   // al principio de una celda
const PLAIN = 1;   // dentro de una celda sin comillas (o después de cerrarlas)
const QUOTED = 2;  // dentro de comillas
const MAYBE = 3;   // comilla dentro de comillas: cierra la celda o es una comilla escapada

/**
 * Analizador incremental: push(texto) tantas veces como trozos lleguen y end() al final.
 * El estado se conserva entre trozos, así que da igual por dónde se corte el archivo.
 * onRow(fila) recibe cada fila con algún valor (las filas en blanco se descartan).
 */
export class DelimitedParser {
  constructor(sep, onRow) {
    this.sep = sep.charCodeAt(0);
    this.onRow = onRow;
    this.row = [];
    this.cell = "";
    this.state = START;
    this.skipLf = false;
  }

  push(s) {
    const n = s.length;
    const sep = this.sep;
    let i = 0;
    let state = this.state;
    let cell = this.cell;
    while (i < n) {
      if (this.skipLf) {
        this.skipLf = false;
        if (s.charCodeAt(i) === LF) {
          i++;
          continue;
        }
      }
      if (state === QUOTED) {
        const q = s.indexOf('"', i);
        if (q < 0) {
          cell += s.slice(i);
          break;
        }
        cell += s.slice(i, q);
        i = q + 1;
        state = MAYBE;
        continue;
      }
      if (state === MAYBE) {
        if (s.charCodeAt(i) === QUOTE) {
          cell += '"';
          i++;
          state = QUOTED;
          continue;
        }
        state = PLAIN;
      } else if (state === START) {
        if (s.charCodeAt(i) === QUOTE) {
          i++;
          state = QUOTED;
          continue;
        }
        state = PLAIN;
      }
      let j = i;
      let c = 0;
      while (j < n && (c = s.charCodeAt(j)) !== sep && c !== LF && c !== CR) j++;
      cell += s.slice(i, j);
      i = j;
      if (j === n) break;
      this.row.push(cell);
      cell = "";
      state = START;
      i++;
      if (c !== sep) {
        this.skipLf = c === CR;
        this._emit();
      }
    }
    this.state = state;
    this.cell = cell;
  }

  end() {
    if (this.cell !== "" || this.row.length) {
      this.row.push(this.cell);
      this._emit();
    }
    this.cell = "";
    this.state = START;
  }

  _emit() {
    const row = this.row;
    this.row = [];
    for (let k = 0; k < row.length; k++) {
      if (row[k] !== "" && row[k].trim() !== "") {
        this.onRow(row);
        return;
      }
    }
  }
}

/** Texto completo → { sep, rows }. Para cantidades pequeñas. */
export function parseDelimited(text) {
  text = (text || "").replace(/^\uFEFF/, "");
  const sep = detectSeparator(text);
  const rows = [];
  const parser = new DelimitedParser(sep, (r) => rows.push(r));
  parser.push(text);
  parser.end();
  return { sep, rows };
}

/** rows: array de arrays. sep: "\t" (Excel) o "," (CSV). */
export const toDelimited = (rows, sep) => rows.map((r) => r.map((v) => quoteCell(v, sep)).join(sep)).join("\r\n");
