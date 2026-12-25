// Nodal Studio · Conversión de los valores de Data Import al formato de Salesforce.
// Sin DOM: el worker de datos la aplica a cada fila y la página usa las pistas de formato.

export const NUMBER_TYPES = new Set(["int", "double", "currency", "percent", "long"]);

/**
 * Texto de una celda. Todas son texto salvo las numéricas de Excel, que llegan como number:
 * su valor es exacto y no depende del formato elegido en Decimales.
 */
export const cellText = (v) => (v == null ? "" : String(v));

const pad = (n) => String(n).padStart(2, "0");
const DATE_RE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:[ T].*)?$/;
const cleanNumber = (s) => s.replace(/[\s$€£%]/g, "");

/** Separador decimal que revela un número: "," o "."; "?" si admite dos lecturas; null si no tiene. */
function decimalHint(t) {
  const seps = t.match(/[.,]/g);
  if (!seps || /e/i.test(t)) return null;
  if (seps.includes(",") && seps.includes(".")) return seps[seps.length - 1];
  if (seps.length > 1) return seps[0] === "," ? "." : ","; // repetido: es el de los millares
  return /^[+-]?[1-9]\d{0,2}[.,]\d{3}$/.test(t) ? "?" : seps[0];
}

/**
 * Pistas de formato de cada columna, reunidas mientras se leen los datos (sin saber aún a qué
 * campo irá cada una): { sample, dateSeen, dateOrder, comma, dot, ambiguous }.
 */
export class ColumnHints {
  constructor(columns) {
    this.cols = Array.from({ length: columns }, () => ({ sample: "", dateSeen: false, dateOrder: null, comma: false, dot: false, ambiguous: null }));
  }

  add(row) {
    const n = Math.min(row.length, this.cols.length);
    for (let i = 0; i < n; i++) {
      const v = row[i];
      if (v == null || v === "") continue;
      const c = this.cols[i];
      if (typeof v === "number") {
        c.sample ||= String(v);
        continue;
      }
      if (!c.sample) c.sample = v.trim().slice(0, 200);
      if (v.length > 40) continue;
      const t = v.trim();
      const code = t.charCodeAt(0);
      // Sólo interesan los valores que empiezan por dígito, signo, separador o moneda.
      if (!((code >= 48 && code <= 57) || code === 43 || code === 45 || code === 44 || code === 46 || code === 36 || code === 8364 || code === 163)) continue;
      if (!c.dateOrder) {
        const m = DATE_RE.exec(t);
        if (m) {
          c.dateSeen = true;
          if (Number(m[1]) > 12) c.dateOrder = "dmy";
          else if (Number(m[2]) > 12) c.dateOrder = "mdy";
        }
      }
      if (t.includes(",") || t.includes(".")) {
        const hint = decimalHint(cleanNumber(t));
        if (hint === "?") c.ambiguous ??= t;
        else if (hint === ",") c.comma = true;
        else if (hint === ".") c.dot = true;
      }
    }
  }
}

/** Orden de las fechas según las columnas indicadas. guessed: ninguna lo confirma. */
export function dateOrderOf(hints) {
  const sure = hints.find((c) => c.dateOrder);
  if (sure) return { order: sure.dateOrder, guessed: false };
  return { order: /^en-US/i.test(navigator.language) ? "mdy" : "dmy", guessed: hints.some((c) => c.dateSeen) };
}

/** Separador decimal según las columnas indicadas: basta un valor inequívoco si ninguno lo contradice. */
export function decimalOf(hints) {
  const comma = hints.some((c) => c.comma);
  const dot = hints.some((c) => c.dot);
  if (comma !== dot) return { sep: comma ? "," : ".", ambiguous: null };
  return { sep: null, ambiguous: hints.find((c) => c.ambiguous)?.ambiguous ?? null };
}

const NUMBER_RE = {
  ",": /^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)?(?:,\d+)?$/,
  ".": /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?$/,
};

/** Número según el formato elegido (o deducido), o NaN si no lo cumple. */
function parseNumber(s, decimal) {
  const t = cleanNumber(s);
  if (/^[+-]?\d+(?:[.,]\d+)?e[+-]?\d+$/i.test(t)) return Number(t.replace(",", "."));
  const sep = decimal || decimalHint(t) || ".";
  if (!/\d/.test(t) || !NUMBER_RE[sep]?.test(t)) return NaN;
  return Number(sep === "," ? t.replace(/\./g, "").replace(",", ".") : t.replace(/,/g, ""));
}

/** AAAA-MM-DD si la fecha existe en el calendario; si no, error. */
function isoDate(y, mo, d, original) {
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) throw new Error(`la fecha "${original}" no existe`);
  return `${String(y).padStart(4, "0")}-${pad(mo)}-${pad(d)}`;
}

function convertDate(s, order) {
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:T.*| \d{1,2}:\d{2}(?::\d{2})?)?$/.exec(s);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]), s);
  if (/^\d{5}$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Number(s) * 86400000).toISOString().slice(0, 10);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s);
  if (!m) throw new Error(`"${s}" no es una fecha reconocida`);
  let [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 100) y += y < 70 ? 2000 : 1900;
  return order === "mdy" ? isoDate(y, a, b, s) : isoDate(y, b, a, s);
}

function convertDateTime(s, order) {
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    convertDate(s, order); // comprueba que el día existe
    if (Number.isNaN(Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")))) throw new Error(`"${s}" no es una fecha y hora válida`);
    return s;
  }
  const m = /^(\S+) +(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*([ap])\.?\s?m\.?)?$/i.exec(s);
  const [y, mo, d] = convertDate(m ? m[1] : s, order).split("-").map(Number);
  let hour = m ? Number(m[2]) : 0;
  const min = m ? Number(m[3]) : 0;
  const sec = Number(m?.[4] || 0);
  if (m?.[5]) {
    if (hour < 1 || hour > 12) throw new Error(`la hora de "${s}" no es válida`);
    hour = (hour % 12) + (m[5].toLowerCase() === "p" ? 12 : 0);
  }
  if (hour > 23 || min > 59 || sec > 59) throw new Error(`la hora de "${s}" no es válida`);
  return new Date(y, mo - 1, d, hour, min, sec).toISOString();
}

/** Hora en el formato de Salesforce; lo que no sea HH:MM o HH:MM:SS se envía tal cual. */
function convertTime(s) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (!m) return s;
  if (Number(m[1]) > 23 || Number(m[2]) > 59 || Number(m[3] || 0) > 59) throw new Error(`"${s}" no es una hora válida`);
  return `${pad(Number(m[1]))}:${m[2]}:${m[3] || "00"}.000Z`;
}

/** Valores separados por ";". Las comas sólo separan si cada parte es un valor de la lista. */
function convertMultipicklist(f, s) {
  if (!s.includes(";") && s.includes(",")) {
    const known = new Set((f.values || []).map((v) => v.toLowerCase()));
    const parts = s.split(",").map((x) => x.trim()).filter(Boolean);
    if (known.has(s.toLowerCase()) || !parts.every((p) => known.has(p.toLowerCase()))) return s;
    return parts.join(";");
  }
  return s.split(";").map((x) => x.trim()).filter(Boolean).join(";");
}

/**
 * Valor tipado para JSON. undefined = no enviar el campo; null = borrar el valor.
 * Lanza un error si el valor no se entiende: la fila no se envía en lugar de guardar otra cosa.
 * opts: { emptyNull, decimal, dateOrder }
 */
function convert(f, raw, opts) {
  if (typeof raw === "number" && NUMBER_TYPES.has(f.type)) return raw;
  const s = cellText(raw).trim();
  if (s === "") return opts.emptyNull ? null : undefined;
  if (s.toUpperCase() === "#N/A") return null;
  if (f.type === "boolean") {
    if (/^(true|1|yes|y|si|sí|verdadero|x)$/i.test(s)) return true;
    if (/^(false|0|no|n|falso)$/i.test(s)) return false;
    throw new Error(`"${s}" no es sí ni no`);
  }
  if (NUMBER_TYPES.has(f.type)) {
    const n = parseNumber(s, opts.decimal);
    if (!Number.isFinite(n)) throw new Error(`"${s}" no es un número con el formato elegido`);
    return n;
  }
  if (f.type === "date") return convertDate(s, opts.dateOrder);
  if (f.type === "datetime") return convertDateTime(s, opts.dateOrder);
  if (f.type === "time") return convertTime(s);
  if (f.type === "multipicklist") return convertMultipicklist(f, s);
  if (f.type === "complexvalue" && /^[[{]/.test(s)) {
    try {
      return JSON.parse(s);
    } catch {
      return s;
    }
  }
  return s;
}

/**
 * plan: { action, object, extId, keyCol, opts, cols: [{ i, col, field: {name, type, values}, ref }] }
 * con las columnas que se envían. ref: { field, relationship, target, ext, polymorphic }.
 */

/** Motivo por el que una fila no se puede enviar ("" si todo se entiende). */
export function rowProblem(plan, row) {
  let out = "";
  for (const c of plan.cols) {
    if (!c.field) continue;
    try {
      convert(c.field, row[c.i], plan.opts);
    } catch (e) {
      out += `${out ? "; " : ""}${c.col}: ${e.message}`;
    }
  }
  return out;
}

/** Registro para sObject Collections o Tooling. */
export function buildRecord(plan, row) {
  const rec = { attributes: { type: plan.object } };
  for (const c of plan.cols) {
    if (c.ref) {
      const v = cellText(row[c.i]).trim();
      if (v) rec[c.ref.relationship] = { attributes: { type: c.ref.target }, [c.ref.ext]: v };
      else if (plan.opts.emptyNull) rec[c.ref.field] = null;
      continue;
    }
    const v = convert(c.field, row[c.i], plan.opts);
    if (v !== undefined) rec[c.field.name] = v;
  }
  return rec;
}

/** Nombre de una columna en el CSV de Bulk API 2.0. */
export const bulkName = (c) => (c.ref ? `${c.ref.polymorphic ? c.ref.target + ":" : ""}${c.ref.relationship}.${c.ref.ext}` : c.field.name);

/** Valor de una columna en el CSV de Bulk API 2.0. */
export function bulkValue(plan, c, row) {
  if (c.ref) return cellText(row[c.i]).trim();
  const v = convert(c.field, row[c.i], plan.opts);
  if (v === undefined) return "";
  if (v === null) return "#N/A";
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}
