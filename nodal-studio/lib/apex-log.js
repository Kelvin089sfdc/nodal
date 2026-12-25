// Nodal Studio · Apex: resaltado de código y análisis/visualización de Debug Logs.

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const APEX_KEYWORDS = new Set(
  ("abstract break catch class continue do else enum extends final finally for global if implements " +
   "instanceof interface new null override private protected public return static super switch this throw " +
   "transient try virtual void when while with without sharing inherited insert update upsert delete undelete " +
   "merge true false select from where and or not limit order by asc desc group having in like offset " +
   "integer string boolean decimal double long id date datetime time list set map object sobject blob").split(" ")
);

const APEX_RULES = [
  ["ws", /\s+/y],
  ["comment", /\/\/[^\n]*/y],
  ["comment", /\/\*[\s\S]*?(?:\*\/|$)/y],
  ["str", /'(?:\\.|[^'\\\n])*'?/y],
  ["num", /\d+(?:\.\d+)?[lLdD]?/y],
  ["ident", /[A-Za-z_]\w*/y],
  ["punct", /[\s\S]/y],
];

/** HTML resaltado (escapado) de código Apex. */
export function highlightApex(code) {
  let i = 0;
  let html = "";
  while (i < code.length) {
    for (const [type, re] of APEX_RULES) {
      re.lastIndex = i;
      const m = re.exec(code);
      if (!m || !m[0].length) continue;
      const v = m[0];
      i += v.length;
      if (type === "comment") html += `<span class="tok-comment">${escapeHtml(v)}</span>`;
      else if (type === "str") html += `<span class="tok-str">${escapeHtml(v)}</span>`;
      else if (type === "num") html += `<span class="tok-num">${escapeHtml(v)}</span>`;
      else if (type === "ident") {
        const low = v.toLowerCase();
        if (APEX_KEYWORDS.has(low)) html += `<span class="tok-kw">${v}</span>`;
        else if (code[i] === "(") html += `<span class="tok-fn">${v}</span>`;
        else html += v;
      } else html += escapeHtml(v);
      break;
    }
  }
  return html + (code.endsWith("\n") || !code ? " " : "");
}

// ======================= Debug Logs =======================
const LINE_RE = /^(\d{2}:\d{2}:\d{2}\.\d+)\s+\((\d+)\)\|([A-Z_]+)(?:\|(.*))?$/;
const ERROR_EVENTS = new Set(["EXCEPTION_THROWN", "FATAL_ERROR", "VALIDATION_FAIL", "FLOW_ELEMENT_ERROR", "CALLOUT_ERROR"]);
const SOQL_EVENTS = new Set(["SOQL_EXECUTE_BEGIN", "SOQL_EXECUTE_END", "SOSL_EXECUTE_BEGIN", "SOSL_EXECUTE_END"]);
const DML_EVENTS = new Set(["DML_BEGIN", "DML_END"]);

export const LOG_FILTERS = {
  all: { label: "Todo", test: () => true },
  debug: { label: "USER_DEBUG", test: (e) => e.event === "USER_DEBUG" },
  exception: { label: "EXCEPTION", test: (e) => e.event === "EXCEPTION_THROWN" },
  fatal: { label: "FATAL_ERROR", test: (e) => e.event === "FATAL_ERROR" },
  errors: { label: "Errores", test: (e) => e.error },
  soql: { label: "SOQL", test: (e) => SOQL_EVENTS.has(e.event) },
  dml: { label: "DML", test: (e) => DML_EVENTS.has(e.event) },
};

/**
 * Analiza el texto de un Debug Log.
 * @returns {{ header: string[], entries: Array, debugs: Array, errors: Array, limits: Array<{name, used, max}> }}
 */
export function parseLog(text) {
  const lines = String(text || "").split(/\r?\n/);
  const header = [];
  const entries = [];
  let cur = null;
  for (const line of lines) {
    const m = LINE_RE.exec(line);
    if (m) {
      const [, time, nanos, event, rest = ""] = m;
      cur = { time, nanos: Number(nanos), event, rest, extra: [] };
      cur.error = ERROR_EVENTS.has(event) || (event === "USER_DEBUG" && /\|ERROR\|/.test(`|${rest}`));
      entries.push(cur);
    } else if (cur) {
      cur.extra.push(line); // continuación de un mensaje multilínea
    } else if (line.trim()) {
      header.push(line);
    }
  }
  for (const e of entries) {
    e.message = [e.rest, ...e.extra].join("\n").replace(/\n+$/, "");
    if (e.event === "USER_DEBUG") {
      // [línea]|NIVEL|mensaje
      const d = /^\[(\d+)\]\|([A-Z]+)\|([\s\S]*)$/.exec(e.message);
      if (d) {
        e.debug = { line: Number(d[1]), level: d[2], message: d[3] };
        e.error = d[2] === "ERROR";
      }
    } else {
      // Otros eventos con número de línea: [12]|resto
      const l = /^\[(\d+)\]\|?([\s\S]*)$/.exec(e.message);
      if (l) {
        e.line = Number(l[1]);
        e.text = l[2];
      }
    }
  }
  return {
    header,
    entries,
    debugs: entries.filter((e) => e.debug),
    errors: entries.filter((e) => e.error),
    limits: parseLimits(entries),
  };
}

/** Uso de límites del namespace por defecto (último bloque LIMIT_USAGE_FOR_NS). */
function parseLimits(entries) {
  const blocks = entries.filter((e) => e.event === "LIMIT_USAGE_FOR_NS" && /\(default\)/.test(e.rest));
  const last = blocks[blocks.length - 1];
  if (!last) return [];
  const out = [];
  for (const raw of last.extra) {
    const m = /^\s*(.+?):\s*(\d+)\s+out of\s+(\d+)/i.exec(raw);
    if (m) out.push({ name: m[1].trim(), used: Number(m[2]), max: Number(m[3]) });
  }
  return out;
}

const KEY_LIMITS = [
  [/^Number of SOQL queries$/i, "Consultas SOQL"],
  [/^Number of DML statements$/i, "Sentencias DML"],
  [/^Maximum CPU time$/i, "Tiempo de CPU (ms)"],
  [/^Maximum heap size$/i, "Heap (bytes)"],
  [/^Number of query rows$/i, "Filas consultadas"],
  [/^Number of DML rows$/i, "Filas DML"],
  [/^Number of callouts$/i, "Callouts"],
];

/** Límites ordenados: primero SOQL, DML y CPU con etiqueta en español; luego los demás usados. */
function summarizeLimits(limits) {
  const key = [];
  for (const [re, label] of KEY_LIMITS) {
    const l = limits.find((x) => re.test(x.name));
    if (l) key.push({ ...l, label });
  }
  const others = limits.filter((l) => l.used > 0 && !key.some((k) => k.name === l.name)).map((l) => ({ ...l, label: l.name }));
  return [...key, ...others];
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Barras de uso de límites. */
export function renderLimitMeters(container, limits) {
  container.replaceChildren(
    ...summarizeLimits(limits).map((l) => {
      const pct = l.max ? Math.min(100, (l.used / l.max) * 100) : 0;
      const m = el("div", "meter");
      const head = el("div", "meter-head");
      head.append(el("span", null, l.label), el("b", null, `${l.used.toLocaleString()} / ${l.max.toLocaleString()}`));
      const track = el("div", "meter-track");
      const fill = el("div", `meter-fill${pct >= 90 ? " crit" : pct >= 70 ? " warn" : ""}`);
      fill.style.width = `${Math.max(pct, l.used ? 2 : 0)}%`;
      track.append(fill);
      m.append(head, track);
      m.title = l.name;
      return m;
    })
  );
}

function markText(parent, text, q) {
  if (!q) {
    parent.append(text);
    return;
  }
  const low = text.toLowerCase();
  let i = 0;
  let j;
  while ((j = low.indexOf(q, i)) >= 0) {
    parent.append(text.slice(i, j), el("mark", null, text.slice(j, j + q.length)));
    i = j + q.length;
  }
  parent.append(text.slice(i));
}

/**
 * Pinta las entradas del log que cumplen el filtro y la búsqueda.
 * @returns {number} entradas mostradas
 */
export function renderLogEntries(container, parsed, { filter = "all", query = "", max = 5000 } = {}) {
  const test = LOG_FILTERS[filter]?.test || LOG_FILTERS.all.test;
  const q = query.trim().toLowerCase();
  const list = parsed.entries.filter((e) => test(e) && (!q || `${e.event}|${e.message}`.toLowerCase().includes(q)));
  const frag = document.createDocumentFragment();
  for (const e of list.slice(0, max)) {
    const row = el("div", `log-line${e.error ? " error" : e.event === "USER_DEBUG" ? " debug" : e.event.startsWith("LIMIT") || e.event.startsWith("CUMULATIVE") ? " limit" : ""}`);
    row.append(el("span", "log-time", e.time), el("span", "log-event", e.event));
    const msg = el("span", "log-msg");
    if (e.debug) {
      row.append(el("span", "log-ln", `L${e.debug.line}`), el("span", `log-level lv-${e.debug.level.toLowerCase()}`, e.debug.level));
      markText(msg, e.debug.message, q);
    } else if (e.line) {
      row.append(el("span", "log-ln", `L${e.line}`));
      markText(msg, e.text, q);
    } else markText(msg, e.message, q);
    row.append(msg);
    frag.append(row);
  }
  if (list.length > max) frag.append(el("div", "cap-note", `Mostrando ${max.toLocaleString()} de ${list.length.toLocaleString()} líneas. Usa la búsqueda o descarga el log.`));
  if (!list.length) frag.append(el("div", "empty-state", parsed.entries.length ? "Ninguna línea coincide con el filtro." : "El log está vacío."));
  container.replaceChildren(frag);
  return list.length;
}
