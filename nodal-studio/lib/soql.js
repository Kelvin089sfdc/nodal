// Nodal Studio · Utilidades SOQL: tokenizador, resaltado, formateo, objeto principal
// y motor de autocompletado contextual basado en la Describe API.

const KEYWORDS = new Set([
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "INCLUDES", "EXCLUDES", "LIKE", "LIMIT", "OFFSET",
  "ORDER", "GROUP", "BY", "HAVING", "ASC", "DESC", "NULLS", "FIRST", "LAST", "NULL", "TRUE", "FALSE",
  "WITH", "SECURITY_ENFORCED", "USER_MODE", "SYSTEM_MODE", "FOR", "VIEW", "REFERENCE", "UPDATE", "TRACKING",
  "VIEWSTAT", "USING", "SCOPE", "TYPEOF", "WHEN", "THEN", "ELSE", "END", "ROLLUP", "CUBE", "ALL", "ROWS",
  "DATA", "CATEGORY", "AT", "ABOVE", "BELOW", "ABOVE_OR_BELOW",
]);

const FUNCTIONS = [
  ["COUNT", "Cuenta filas: COUNT() o COUNT(campo)"],
  ["COUNT_DISTINCT", "Valores distintos de un campo"],
  ["SUM", "Suma de un campo numérico"],
  ["AVG", "Media de un campo numérico"],
  ["MIN", "Valor mínimo"],
  ["MAX", "Valor máximo"],
  ["CALENDAR_YEAR", "Año de una fecha"],
  ["CALENDAR_QUARTER", "Trimestre de una fecha"],
  ["CALENDAR_MONTH", "Mes de una fecha"],
  ["DAY_ONLY", "Fecha de un datetime"],
  ["DAY_IN_WEEK", "Día de la semana"],
  ["DAY_IN_MONTH", "Día del mes"],
  ["HOUR_IN_DAY", "Hora del día"],
  ["WEEK_IN_YEAR", "Semana del año"],
  ["FISCAL_YEAR", "Año fiscal"],
  ["FISCAL_QUARTER", "Trimestre fiscal"],
  ["FORMAT", "Valor formateado según el locale"],
  ["toLabel", "Etiqueta traducida del picklist"],
  ["convertCurrency", "Importe en la divisa del usuario"],
  ["FIELDS", "FIELDS(ALL | STANDARD | CUSTOM)"],
  ["GROUPING", "Indica subtotales en ROLLUP/CUBE"],
];
const FUNCTION_NAMES = new Map(FUNCTIONS.map(([n]) => [n.toUpperCase(), n]));

const CLAUSES = ["WHERE", "GROUP BY", "HAVING", "ORDER BY", "LIMIT", "OFFSET", "WITH SECURITY_ENFORCED", "FOR VIEW", "FOR UPDATE", "ASC", "DESC", "NULLS FIRST", "NULLS LAST", "AND", "OR", "NOT", "IN", "LIKE", "INCLUDES", "EXCLUDES"];

const DATE_LITERAL_RE = /^(YESTERDAY|TODAY|TOMORROW|(LAST|THIS|NEXT)_(WEEK|MONTH|QUARTER|YEAR|FISCAL_QUARTER|FISCAL_YEAR)|LAST_90_DAYS|NEXT_90_DAYS|(LAST|NEXT)_N_\w+(:\d+)?|N_\w+_AGO(:\d+)?)$/i;

// ======================= Tokenizador =======================
const RULES = [
  ["ws", /\s+/y],
  ["str", /'(?:\\.|[^'\\])*'?/y],
  ["bind", /:[A-Za-z_]\w*(?:\.\w+)*/y],
  ["num", /\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?/y],
  ["num", /-?\d+(?:\.\d+)?/y],
  ["ident", /[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?::\d+)?/y],
  ["op", /!=|<>|<=|>=|=|<|>/y],
  ["punct", /[(),]/y],
  ["other", /[\s\S]/y],
];

/** Divide SOQL en tokens { type, value, start, end }. */
function tokenize(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    for (const [type, re] of RULES) {
      re.lastIndex = i;
      const m = re.exec(text);
      if (m && m[0].length) {
        out.push({ type, value: m[0], start: i, end: i + m[0].length });
        i += m[0].length;
        break;
      }
    }
  }
  return out;
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function classify(tokens, idx) {
  const t = tokens[idx];
  if (t.type === "str") return "tok-str";
  if (t.type === "num") return "tok-num";
  if (t.type === "bind") return "tok-bind";
  if (t.type !== "ident") return null;
  const up = t.value.toUpperCase();
  let n = idx + 1;
  while (tokens[n]?.type === "ws") n++;
  if (tokens[n]?.value === "(" && (FUNCTION_NAMES.has(up) || !KEYWORDS.has(up))) return "tok-fn";
  if (KEYWORDS.has(up)) return "tok-kw";
  if (DATE_LITERAL_RE.test(t.value)) return "tok-num";
  return null;
}

/** HTML resaltado (escapado) para la capa del editor. */
export function highlight(text) {
  const tokens = tokenize(text);
  let html = "";
  tokens.forEach((t, i) => {
    const cls = classify(tokens, i);
    html += cls ? `<span class="${cls}">${escapeHtml(t.value)}</span>` : escapeHtml(t.value);
  });
  // Una línea final vacía necesita contenido para que la capa mida igual que el textarea.
  return html + (text.endsWith("\n") || !text ? " " : "");
}

// ======================= Formateo =======================
const CLAUSE_START = new Set(["SELECT", "FROM", "WHERE", "GROUP", "HAVING", "ORDER", "LIMIT", "OFFSET", "WITH", "FOR", "USING"]);

/** Formatea SOQL: palabras clave en mayúsculas, una cláusula por línea, subconsultas indentadas. */
export function formatSoql(src) {
  const toks = tokenize(src).filter((t) => t.type !== "ws");
  const IND = "  ";
  let out = "";
  let lineIndent = 0;
  const stack = [{ kind: "query", indent: 0, clause: null, first: true, selectMulti: false, parentIndent: 0 }];
  const query = () => {
    for (let k = stack.length - 1; k >= 0; k--) if (stack[k].kind === "query") return stack[k];
    return stack[0];
  };
  const atQueryLevel = () => stack[stack.length - 1].kind === "query";
  const nl = (ind) => {
    out = out.replace(/[ ]+$/, "") + "\n" + IND.repeat(ind);
    lineIndent = ind;
  };
  const emit = (s, space = true) => {
    if (space && out && !/[\s(]$/.test(out)) out += " ";
    out += s;
  };
  const upper = (t) => (t.type === "ident" ? t.value.toUpperCase() : t.value);

  /** ¿La lista del SELECT es larga o tiene subconsultas? → una columna por línea. */
  function selectIsLong(from) {
    let depth = 0;
    let len = 0;
    for (let k = from + 1; k < toks.length; k++) {
      const t = toks[k];
      if (t.value === "(") {
        if (upper(toks[k + 1] || {}) === "SELECT") return true;
        depth++;
      } else if (t.value === ")") {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && upper(t) === "FROM") break;
      len += t.value.length + 1;
    }
    return len > 70;
  }

  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const up = upper(t);
    const next = toks[i + 1];
    const q = query();

    if (t.value === "(") {
      const prev = toks[i - 1];
      const fnCall = prev && prev.type === "ident" && !KEYWORDS.has(upper(prev));
      if (upper(next || {}) === "SELECT") {
        emit("(", !fnCall);
        stack.push({ kind: "query", indent: lineIndent + 1, parentIndent: lineIndent, clause: null, first: true, selectMulti: false });
      } else {
        emit("(", !fnCall);
        stack.push({ kind: "paren" });
      }
      continue;
    }
    if (t.value === ")") {
      const frame = stack.length > 1 ? stack.pop() : stack[0];
      if (frame.kind === "query") nl(frame.parentIndent);
      emit(")", false);
      continue;
    }
    if (t.value === ",") {
      emit(",", false);
      if (atQueryLevel() && q.clause === "SELECT" && q.selectMulti) nl(q.indent + 1);
      continue;
    }

    if (t.type === "ident" && atQueryLevel() && CLAUSE_START.has(up)) {
      const isBy = (up === "GROUP" || up === "ORDER") && upper(next || {}) === "BY";
      const isClause = isBy || ["SELECT", "FROM", "WHERE", "HAVING", "LIMIT", "OFFSET", "WITH", "FOR", "USING"].includes(up);
      if (isClause) {
        if (!q.first) nl(q.indent);
        else if (stack.length > 1) nl(q.indent);
        q.first = false;
        q.clause = up;
        if (isBy) {
          emit(`${up} BY`);
          i++;
        } else emit(up);
        if (up === "SELECT") {
          q.selectMulti = selectIsLong(i);
          if (q.selectMulti) nl(q.indent + 1);
        }
        continue;
      }
    }

    if (t.type === "ident" && atQueryLevel() && (up === "AND" || up === "OR") && (q.clause === "WHERE" || q.clause === "HAVING")) {
      nl(q.indent + 1);
      emit(up, false);
      continue;
    }

    if (t.type === "ident") {
      if (next?.value === "(" && FUNCTION_NAMES.has(up)) emit(FUNCTION_NAMES.get(up));
      else if (KEYWORDS.has(up)) emit(up);
      else if (DATE_LITERAL_RE.test(t.value)) emit(t.value.toUpperCase());
      else emit(t.value);
      continue;
    }
    emit(t.value);
  }
  return out.trim();
}

/** sObject principal (FROM de nivel superior) o null. */
export function mainObject(soql) {
  let depth = 0;
  const toks = tokenize(soql || "");
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.value === "(") depth++;
    else if (t.value === ")") depth--;
    else if (depth === 0 && t.type === "ident" && t.value.toUpperCase() === "FROM") {
      let n = i + 1;
      while (toks[n]?.type === "ws") n++;
      const obj = toks[n];
      return obj?.type === "ident" && !obj.value.includes(".") ? obj.value : null;
    }
  }
  return null;
}

/** Lo que Bulk API 2.0 no admite en la consulta ("" si se puede usar) y número de columnas pedidas. */
export function bulkCheck(soql) {
  let depth = 0;
  let from = false;
  let columns = 1;
  const found = new Set();
  const add = (what) => found.add(what);
  for (const t of tokenize(soql || "")) {
    const v = t.value.toUpperCase();
    if (v === "(") depth++;
    else if (v === ")") depth--;
    else if (v === "," && !from && depth === 0) columns++;
    else if (t.type !== "ident") continue;
    else if (v === "FROM" && depth === 0) from = true;
    else if (v === "SELECT" && !from && depth > 0) add("subconsultas de registros hijos");
    else if (v === "TYPEOF") add("TYPEOF");
    else if (v === "OFFSET" && from && depth === 0) add("OFFSET");
  }
  if (isAggregate(soql || "")) add("GROUP BY ni funciones de agregado como COUNT()");
  return { problem: found.size ? `Bulk API 2.0 no admite ${[...found].join(", ")}. Desactiva Bulk API 2.0 para ejecutar esta consulta con REST.` : "", columns };
}

const COMPOUND_TYPES = new Set(["address", "location"]);

/** Campos del SELECT principal (sin funciones ni subconsultas), FIELDS(…) incluido, y alias del objeto. */
function selectList(soql) {
  const toks = tokenize(soql).filter((t) => t.type !== "ws");
  const items = [];
  let depth = 0;
  let from = -1;
  for (let i = 0; i < toks.length && from < 0; i++) {
    const t = toks[i];
    if (t.value === "(") depth++;
    else if (t.value === ")") depth--;
    if (depth || t.type !== "ident") continue;
    const up = t.value.toUpperCase();
    if (up === "FROM") from = i;
    else if (toks[i + 1]?.value === "(") {
      if (up === "FIELDS" && toks[i + 3]?.value === ")") items.push({ start: t.start, end: toks[i + 3].end, name: `FIELDS(${toks[i + 2].value.toUpperCase()})`, group: toks[i + 2].value.toUpperCase() });
    } else if (up !== "SELECT") items.push({ start: t.start, end: t.end, name: t.value });
  }
  const next = from < 0 ? null : toks[from + 2];
  return { items, alias: next?.type === "ident" && !KEYWORDS.has(next.value.toUpperCase()) ? next.value : null };
}

/**
 * Campos compuestos (direcciones y geolocalizaciones) y FIELDS() del SELECT: Bulk API 2.0 no los admite.
 * describe(objeto): metadatos del objeto. Devuelve null si no hay ninguno o
 * { names, soql }: los encontrados y la misma consulta con sus componentes (null si no se puede escribir).
 */
export async function compoundFields(soql, describe) {
  const object = mainObject(soql);
  if (!object) return null;
  const { items, alias } = selectList(soql);
  const load = (name) => describe(name).catch(() => null); // sin metadatos decide Salesforce
  const main = await load(object);
  const same = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

  const found = [];
  for (const it of items) {
    if (it.group) {
      const wanted = main?.fields.filter((f) => f.type !== "base64" && !COMPOUND_TYPES.has(f.type) && (it.group === "ALL" || f.custom === (it.group === "CUSTOM")));
      found.push({ ...it, parts: wanted?.map((f) => f.name) });
      continue;
    }
    const path = it.name.split(".");
    if (path.length > 1 && (same(path[0], alias) || same(path[0], object))) path.shift();
    // Describir el objeto de cada relación cuesta una llamada: sólo si el nombre puede ser de un campo compuesto.
    if (path.length > 1 && !/(address|location|__c)$/i.test(path.at(-1))) continue;
    let desc = main;
    for (const rel of path.slice(0, -1)) {
      const ref = desc?.fields.find((f) => same(f.relationshipName, rel));
      desc = ref?.referenceTo?.length === 1 ? await load(ref.referenceTo[0]) : null;
    }
    const field = desc?.fields.find((f) => same(f.name, path.at(-1)));
    if (!field || !COMPOUND_TYPES.has(field.type)) continue;
    const prefix = it.name.slice(0, it.name.lastIndexOf(".") + 1);
    found.push({ ...it, parts: desc.fields.filter((f) => f.compoundFieldName === field.name && f.name !== field.name).map((f) => prefix + f.name) });
  }
  if (!found.length) return null;

  const names = [...new Set(found.map((f) => f.name))];
  if (found.some((f) => !f.parts?.length)) return { names, soql: null };
  // Un campo repetido hace fallar la consulta: cada componente se añade sólo si no estaba.
  const replaced = new Set(found.map((f) => f.start));
  const seen = new Set(items.filter((it) => !replaced.has(it.start)).map((it) => it.name.toLowerCase()));
  let out = "";
  let at = 0;
  for (const f of found) {
    const parts = f.parts.filter((p) => !seen.has(p.toLowerCase()) && seen.add(p.toLowerCase()));
    out += soql.slice(at, f.start);
    at = f.end;
    if (parts.length) out += parts.join(", ");
    // Sin nada que añadir, el campo se quita junto con una de sus comas.
    else if (/,\s*$/.test(out)) out = out.replace(/,\s*$/, "");
    else at += soql.slice(at).match(/^\s*,\s*/)?.[0].length || 0;
  }
  return { names, soql: out + soql.slice(at) };
}

/** ¿Es una consulta agregada (GROUP BY o funciones de agregado en el SELECT)? */
export function isAggregate(soql) {
  return /\bGROUP\s+BY\b/i.test(soql) || /\bSELECT\s+[^]*?\b(COUNT|COUNT_DISTINCT|SUM|AVG|MIN|MAX)\s*\(/i.test(soql.split(/\bFROM\b/i)[0] || "");
}

// ======================= Autocompletado =======================

/** Token bajo el cursor y su contexto. */
export function tokenContext(text, pos) {
  const token = text.slice(0, pos).match(/[\w.]*$/)[0];
  const start = pos - token.length;
  const end = pos + text.slice(pos).match(/^\w*/)[0].length;
  const before = text.slice(0, start);
  const prevWord = ((before.match(/(\w+)\s+$/) || [])[1] || "").toUpperCase();
  const prevChar = (before.match(/(\S)\s*$/) || [])[1] || "";
  return { token, start, end, prevWord, prevChar };
}

function enclosingGroup(text, pos) {
  let d = 0;
  let open = -1;
  for (let i = pos - 1; i >= 0; i--) {
    if (text[i] === ")") d++;
    else if (text[i] === "(") {
      if (d === 0) {
        open = i;
        break;
      }
      d--;
    }
  }
  if (open < 0) return { start: 0, end: text.length, depth: 0, open: -1 };
  d = 0;
  let close = text.length;
  for (let i = pos; i < text.length; i++) {
    if (text[i] === "(") d++;
    else if (text[i] === ")") {
      if (d === 0) {
        close = i;
        break;
      }
      d--;
    }
  }
  return { start: open + 1, end: close, depth: 1, open };
}

const isSemiJoin = (text, openIdx) => /\bIN\s*$/i.test(text.slice(0, openIdx));
const isFunctionParen = (text, openIdx) => /\b[A-Za-z_]\w*\s*$/.test(text.slice(0, openIdx)) && !/\b(IN|AND|OR|NOT|WHERE|INCLUDES|EXCLUDES|HAVING)\s*$/i.test(text.slice(0, openIdx));

function stripNested(s) {
  let prev;
  do {
    prev = s;
    s = s.replace(/\([^()]*\)/g, " ");
  } while (s !== prev);
  return s;
}

/** Resuelve el sObject del FROM aplicable a una posición (incluye subconsultas). */
async function resolveFromObject(text, pos, describer, tooling) {
  let group = enclosingGroup(text, pos);
  // Dentro de un paréntesis de función (COUNT(…)) el FROM es el de la consulta que lo contiene.
  while (group.depth > 0 && isFunctionParen(text, group.open) && !/\bSELECT\b/i.test(text.slice(group.start, group.end))) {
    group = enclosingGroup(text, group.open);
  }
  const m = stripNested(text.slice(group.start, group.end)).match(/\bFROM\s+(\w+)/i);
  if (!m) return null;
  if (group.depth === 0) return m[1];
  const g = await describer.describeGlobal(tooling);
  const direct = g.sobjects.find((s) => s.name.toLowerCase() === m[1].toLowerCase());
  if (isSemiJoin(text, group.open)) return direct?.name || null;
  const parent = await resolveFromObject(text, group.open, describer, tooling);
  if (parent) {
    const pd = await describer.describe(parent, tooling);
    const cr = pd.childRelationships.find((c) => c.relationshipName?.toLowerCase() === m[1].toLowerCase());
    if (cr) return cr.childSObject;
  }
  return direct?.name || null;
}

function rank(items, prefix, max = 80) {
  const p = prefix.toLowerCase();
  if (!p) return items.slice(0, max);
  const starts = [];
  const contains = [];
  for (const it of items) {
    const v = it.value.toLowerCase();
    if (v.startsWith(p)) starts.push(it);
    else if (v.includes(p) || ((it.kind === "field" || it.kind === "object") && (it.detail || "").toLowerCase().includes(p))) contains.push(it);
  }
  if (starts.length === 1 && !contains.length && starts[0].value.toLowerCase() === p) return [];
  return [...starts, ...contains].slice(0, max);
}

/**
 * Sugerencias para el cursor.
 * describer: { describeGlobal(tooling), describe(name, tooling) }
 * @returns {{ items: Array<{value, insert, caretBack, detail, kind}>, title, replaceStart, replaceEnd }}
 */
export async function suggest(text, pos, describer, { tooling = false } = {}) {
  const ctx = tokenContext(text, pos);
  const parts = ctx.token.split(".");
  const prefix = parts.pop();
  const replaceStart = ctx.start + (parts.length ? parts.join(".").length + 1 : 0);
  const base = { replaceStart, replaceEnd: ctx.end, items: [], title: "" };

  // Dentro de un literal de texto no se sugiere nada.
  const quotes = (text.slice(0, pos).match(/(?<!\\)'/g) || []).length;
  if (quotes % 2 === 1) return base;

  // Objetos: después de FROM
  if (ctx.prevWord === "FROM" && !parts.length) {
    const group = enclosingGroup(text, ctx.start);
    if (group.depth > 0 && !isSemiJoin(text, group.open)) {
      const parent = await resolveFromObject(text, group.open, describer, tooling);
      if (parent) {
        const d = await describer.describe(parent, tooling);
        const items = d.childRelationships
          .filter((c) => c.relationshipName)
          .map((c) => ({ value: c.relationshipName, insert: c.relationshipName, detail: `${c.childSObject}.${c.field}`, kind: "child" }));
        return { ...base, items: rank(items, prefix), title: `Relaciones hijas de ${parent}` };
      }
    }
    const g = await describer.describeGlobal(tooling);
    const items = g.sobjects
      .filter((s) => s.queryable !== false)
      .map((s) => ({ value: s.name, insert: s.name, detail: s.label, kind: "object" }));
    return { ...base, items: rank(items, prefix), title: tooling ? "Objetos (Tooling API)" : "Objetos" };
  }

  // Campos del objeto (y de relaciones padre con notación punto)
  const objName = await resolveFromObject(text, ctx.start, describer, tooling);
  const items = [];
  let title = "";
  if (objName) {
    let desc = await describer.describe(objName, tooling);
    for (const rel of parts) {
      const f = desc.fields.find((x) => x.relationshipName && x.relationshipName.toLowerCase() === rel.toLowerCase());
      const target = f && (f.referenceTo.length > 1 && f.referenceTo.includes("User") ? "User" : f.referenceTo[0]);
      if (!target) return base;
      desc = await describer.describe(target, tooling);
    }
    title = `Campos de ${desc.name}`;
    for (const f of desc.fields) {
      items.push({ value: f.name, insert: f.name, detail: `${f.label} · ${f.type}`, kind: "field" });
      if (f.relationshipName && f.referenceTo.length) {
        items.push({ value: `${f.relationshipName}.`, insert: `${f.relationshipName}.`, detail: `→ ${f.referenceTo.join(", ")}`, kind: "rel", reopen: true });
      }
    }
  }

  // Funciones de agregado y fecha, y palabras clave (sólo fuera de rutas con punto)
  if (!parts.length && prefix.length >= 1) {
    for (const [name, detail] of FUNCTIONS) {
      items.push({ value: `${name}()`, insert: `${name}()`, caretBack: 1, detail, kind: "fn" });
    }
    if (prefix.length >= 2) {
      for (const kw of CLAUSES) items.push({ value: kw, insert: kw, detail: "palabra clave", kind: "kw" });
    }
  }
  return { ...base, items: rank(items, prefix), title: title || "Sugerencias" };
}
