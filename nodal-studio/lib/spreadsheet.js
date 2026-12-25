// Nodal Studio · Hojas de cálculo de Data Import: reconoce el tipo de archivo y convierte el valor de
// cada celda. Lectura local, sin librerías externas ni código dinámico (compatible con la CSP de MV3).
//
// Cada celda llega como la vería el usuario, pero sin ambigüedades:
//   · número                      → number (no depende de Fechas ni de Decimales)
//   · número con formato "00000"  → texto con sus ceros a la izquierda
//   · porcentaje                  → number ya multiplicado por 100 (15 % → 15)
//   · fecha, fecha y hora, hora   → "AAAA-MM-DD", "AAAA-MM-DD HH:MM:SS", "HH:MM:SS"
//   · texto                       → tal cual, con ceros a la izquierda
//   · verdadero / falso           → "true" / "false"
//
// Un libro es { sheets: [{ name, hidden }], read(k, onRow, { signal, progress, flush }) } y
// read() devuelve cuántas celdas tienen un error de Excel (#N/A, #REF!…).

const pad = (n, w = 2) => String(n).padStart(w, "0");
const DAY = 86400;
const EPOCH_1900 = Date.UTC(1899, 11, 30) / 1000;
const EPOCH_1904 = Date.UTC(1904, 0, 1) / 1000;

const NUMBER = { kind: "number" };
const PERCENT = { kind: "percent" };
const DATE = { kind: "date" };
const DATETIME = { kind: "datetime" };
const TIME = { kind: "time" };
const ELAPSED = { kind: "time", elapsed: true }; // [h]:mm: horas acumuladas, puede pasar de 24

/** Formatos integrados de Excel: el archivo sólo guarda su número. */
const BUILTIN = new Map([[9, PERCENT], [10, PERCENT], [22, DATETIME]]);
for (const [from, to, kind] of [[14, 17, DATE], [18, 21, TIME], [27, 31, DATE], [32, 33, TIME], [34, 36, DATE], [45, 47, TIME], [50, 58, DATE]]) {
  for (let id = from; id <= to; id++) BUILTIN.set(id, kind);
}
BUILTIN.set(46, ELAPSED);

/** Formato formado sólo por ceros y literales ("00000", "000-00-0000"): piezas "0" o texto fijo. */
function padPattern(code) {
  const parts = [];
  let zeros = 0;
  for (const m of code.matchAll(/"([^"]*)"|\\(.)|(0)|([-/() ])|[^]/g)) {
    if (m[3]) {
      zeros++;
      parts.push(null);
    } else {
      const text = m[1] ?? m[2] ?? m[4];
      if (text === undefined) return null; // decimales, millares, #…: es un número normal
      parts.push(text);
    }
  }
  return zeros >= 2 ? { kind: "pad", parts, zeros } : null;
}

/** Tipo de valor que muestra un formato de celda. code: el del archivo, o vacío si es integrado. */
export function cellFormat(id, code) {
  if (!code) return BUILTIN.get(id) || NUMBER;
  if (/^general$/i.test(code)) return NUMBER;
  const section = code.replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, ""); // colores, condiciones e idioma
  const first = section.match(/^(?:"[^"]*"|\\.|[^;])*/)[0];
  const bare = first.replace(/"[^"]*"|\\.|_.|\*./g, "").toLowerCase();
  if (bare.includes("%")) return PERCENT;
  if (!/[0#?]/.test(bare.replace(/s[.,]0+/g, ""))) {
    const time = /[hs]|\[m+\]|am\/pm|a\/p/.test(bare);
    const date = /[yd]/.test(bare) || (bare.includes("m") && !time);
    if (date) return time ? DATETIME : DATE;
    if (/\[[hms]+\]/.test(bare)) return ELAPSED;
    if (time) return TIME;
  }
  return padPattern(first.replace(/_./g, "").replace(/\*./g, "")) || NUMBER;
}

function clock(seconds) {
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

/** Valor de una celda numérica según su formato. */
export function cellValue(n, format, date1904) {
  if (!Number.isFinite(n)) return "";
  if ((format.kind === "date" || format.kind === "datetime") && n >= 0 && n < 2958466) {
    // Excel cree que 1900 fue bisiesto: hasta el 28/02/1900 sus números van un día por detrás.
    const seconds = Math.round((date1904 || n >= 60 ? n : n + 1) * DAY);
    const day = format.kind === "date" ? Math.floor(seconds / DAY) * DAY : seconds;
    const iso = new Date(((date1904 ? EPOCH_1904 : EPOCH_1900) + day) * 1000).toISOString();
    return format.kind === "date" ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
  }
  if (format.kind === "time" && n >= 0) return clock(format.elapsed ? Math.round(n * DAY) : Math.round((n % 1) * DAY) % DAY);
  // Excel guarda 17 cifras y muestra 15: así 0,1 + 0,2 vuelve a ser 0,3.
  const value = Number(n.toPrecision(15)) || 0;
  if (format.kind === "percent") return Number((n * 100).toPrecision(15)) || 0;
  if (format.kind === "pad" && Number.isInteger(value) && value >= 0) {
    const digits = pad(value, format.zeros);
    let next = digits.length - format.zeros;
    let started = false;
    return format.parts.map((p) => {
      if (p !== null) return p;
      if (started) return digits[next++];
      started = true;
      return digits.slice(0, ++next); // las cifras de más van delante
    }).join("");
  }
  return value;
}

/** Fecha en formato ISO (celdas de tipo "d") con la forma que usan las demás. */
export function isoCell(s) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}(?::\d{2})?))?/.exec(s);
  if (!m) return s;
  return m[2] ? `${m[1]} ${m[2].length === 5 ? `${m[2]}:00` : m[2]}` : m[1];
}

/** Completa los huecos de una fila dispersa. Devuelve null si no tiene ningún valor. */
export function denseRow(cells) {
  let filled = false;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === undefined) cells[i] = "";
    else if (typeof cells[i] !== "string" || cells[i].trim()) filled = true;
  }
  return filled ? cells : null;
}

const hasBytes = (bytes, ...expected) => expected.every((b, i) => bytes[i] === b);

/**
 * Abre un archivo como libro, o devuelve null si es texto (.csv, .tsv). Decide el contenido,
 * no la extensión: muchos ".xls" son en realidad una tabla HTML (los informes de Salesforce).
 */
export async function openWorkbook(blob, ctx) {
  const start = new Uint8Array(await blob.slice(0, 1024).arrayBuffer());
  if (hasBytes(start, 0x50, 0x4b, 3, 4)) return (await import("./xlsx-reader.js")).openXlsx(blob, ctx);
  if (hasBytes(start, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return (await import("./xls-reader.js")).openXls(blob);
  if (start[0] === 9 && [0, 2, 4].includes(start[1]) && [4, 6].includes(start[2])) {
    throw new Error("El archivo es de Excel 4 o anterior. Ábrelo en Excel y guárdalo como .xlsx.");
  }
  const intro = new TextDecoder("windows-1252").decode(start).replace(/^(?:ï»¿|\s)+/, "").toLowerCase();
  if (!intro.startsWith("<")) return null;
  if (/<(?:html|table|meta|head|body)\b/.test(intro)) return (await import("./html-table.js")).openHtml(blob);
  if (/<(?:\w+:)?workbook\b/.test(intro) || intro.includes("excel.sheet")) {
    throw new Error('El archivo es una "Hoja de cálculo XML 2003". Ábrelo en Excel y guárdalo como .xlsx.');
  }
  return null;
}
