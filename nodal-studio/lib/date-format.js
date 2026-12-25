// Nodal Studio · Formato corto de las fechas con hora de Salesforce (2026-12-22T16:14:38.000+0000).
// Sin DOM: lo usan la tabla de Data Export y el worker de datos. El valor original nunca se
// modifica; sólo cambia lo que se muestra, se copia o se descarga.
//
//   nodal.dates → { short, format, zone }   short: false = ISO original

export const DATES_KEY = "nodal.dates";

/** Formatos cortos. "ISO original" equivale a short: false. */
export const DATE_FORMATS = [
  { id: "dmy-hm", label: "DD/MM/YYYY HH:mm" },
  { id: "ymd-hms", label: "YYYY-MM-DD HH:mm:ss" },
  { id: "dmy", label: "DD/MM/YYYY (solo fecha)" },
  { id: "ymd", label: "YYYY-MM-DD (solo fecha)" },
];
export const DATE_ZONES = [
  { id: "local", label: "Hora local del navegador" },
  { id: "utc", label: "UTC" },
];

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;
const MIN_LENGTH = 20; // 2026-12-22T16:14:38Z
const MAX_LENGTH = 40;

/** Mezcla lo guardado con los valores por defecto. */
export function normalizeDates(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    short: r.short === true,
    format: DATE_FORMATS.some((f) => f.id === r.format) ? r.format : DATE_FORMATS[0].id,
    zone: DATE_ZONES.some((z) => z.id === r.zone) ? r.zone : DATE_ZONES[0].id,
  };
}

/** Milisegundos de una fecha con hora ISO, o NaN si el valor no lo es. */
export function isoTime(v) {
  // Las dos comparaciones descartan casi todos los textos sin llegar a la expresión regular.
  if (typeof v !== "string" || v.length < MIN_LENGTH || v.length > MAX_LENGTH || v[4] !== "-" || v[10] !== "T" || !ISO.test(v)) return NaN;
  return Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
}

const two = (n) => (n < 10 ? `0${n}` : `${n}`);
const year = (n) => String(n).padStart(4, "0");

const WRITE = {
  "dmy-hm": (y, m, d, h, i) => `${two(d)}/${two(m)}/${year(y)} ${two(h)}:${two(i)}`,
  "ymd-hms": (y, m, d, h, i, s) => `${year(y)}-${two(m)}-${two(d)} ${two(h)}:${two(i)}:${two(s)}`,
  dmy: (y, m, d) => `${two(d)}/${two(m)}/${year(y)}`,
  ymd: (y, m, d) => `${year(y)}-${two(m)}-${two(d)}`,
};

/** Función texto → texto según las preferencias, o null si hay que dejar el ISO original. */
export function dateFormatter(prefs) {
  const { short, format, zone } = normalizeDates(prefs);
  if (!short) return null;
  const write = WRITE[format];
  const utc = zone === "utc";
  return (v) => {
    const time = isoTime(v);
    if (Number.isNaN(time)) return v;
    const t = new Date(time);
    return utc
      ? write(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds())
      : write(t.getFullYear(), t.getMonth() + 1, t.getDate(), t.getHours(), t.getMinutes(), t.getSeconds());
  };
}

/** Copia de un valor (también objetos y listas, como las subconsultas) con sus fechas formateadas. */
export function formatDates(v, format) {
  if (!format || v == null) return v;
  if (typeof v === "string") return format(v);
  if (Array.isArray(v)) return v.map((x) => formatDates(x, format));
  if (typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, formatDates(x, format)]));
}

const QUOTE = 34;
const COMMA = 44;
const DASH = 45;
const LETTER_T = 84;
const LF = 10;
const CR = 13;

/**
 * Formatea las celdas de fecha de un CSV en UTF-8 con registros completos, sin convertirlo en
 * filas. Trabaja sobre los mismos bytes: el texto corto siempre ocupa menos que el original.
 * Sólo cambia celdas enteras; una fecha dentro de un texto más largo se queda como está.
 */
export function formatCsvDates(data, format) {
  if (!format) return data;
  const n = data.length;
  let written = 0;
  let run = 0; // principio de lo que falta por copiar
  const copy = (to) => {
    if (written !== run) data.copyWithin(written, run, to);
    written += to - run;
    run = to;
  };
  for (let i = 0; i < n; ) {
    const quoted = data[i] === QUOTE;
    const from = quoted ? i + 1 : i;
    let end = from;
    if (quoted) {
      for (;;) {
        end = data.indexOf(QUOTE, end);
        if (end < 0) end = n;
        if (data[end + 1] !== QUOTE) break;
        end += 2; // comilla escapada
      }
    } else while (end < n && data[end] !== COMMA && data[end] !== LF && data[end] !== CR) end++;
    const size = end - from;
    if (size >= MIN_LENGTH && size <= MAX_LENGTH && data[from + 4] === DASH && data[from + 10] === LETTER_T) {
      const text = String.fromCharCode(...data.subarray(from, end));
      const out = format(text);
      if (out !== text && out.length <= size) {
        copy(from);
        for (let k = 0; k < out.length; k++) data[written++] = out.charCodeAt(k);
        run = end;
      }
    }
    i = quoted ? end + 1 : end;
    while (i < n && data[i] !== COMMA && data[i] !== LF && data[i] !== CR) i++;
    i++;
  }
  copy(n);
  return data.subarray(0, written);
}
