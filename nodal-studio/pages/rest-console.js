// Nodal Studio · REST Console
// Una petición por pestaña: GET/POST/PUT/PATCH/DELETE sobre /services/data/vXX.X/…,
// /tooling/… y /services/apexrest/…, con sugerencias, validación de JSON y
// respuesta formateada y colapsable.
import { SalesforceAPI, API_VERSION, isRecordId } from "../lib/salesforce-api.js";
import { $, h, getParams, debounce, toast, setBadge, showError, hideError, copyText, download, timestamp, initTopbar, loadOrgInfo, isProductionOrUnknown, productionWarning } from "../lib/ui.js";
import { renderJson, setAllExpanded } from "../lib/json-view.js";
import { updateValue } from "../lib/storage-safe.js";

const Icons = globalThis.NodalIcons;
Icons.hydrate();

const HISTORY_KEY = "nodal.rest.history";
const DRAFT_KEY = "nodal.rest.draft";
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);

const params = getParams();
const host = params.get("host");
const ctxObject = /^[A-Za-z]\w*$/.test(params.get("object") || "") ? params.get("object") : "Account";
const ctxId = isRecordId(params.get("id") || "") ? params.get("id") : null;

const methodEl = $("#method");
const urlEl = $("#url");
const urlDd = $("#urlDd");
const bodyEl = $("#body");
const bodyWrap = $("#bodyWrap");
const jsonState = $("#jsonState");
const sendBtn = $("#sendBtn");
const statusEl = $("#status");
const errorEl = $("#error");

let sf = null;
let globalObjects = [];
const state = { last: null, view: "tree", abort: null, dd: [], ddActive: -1, history: [] };

const ID = ctxId || "{Id}";
const TEMPLATES = [
  ["GET", "/", "Recursos disponibles en esta versión"],
  ["GET", "/services/data/", "Versiones de API de la org"],
  ["GET", "/limits", "Límites de la org"],
  ["GET", "/sobjects", "Describe global"],
  ["GET", `/sobjects/${ctxObject}/describe`, `Describe de ${ctxObject}`],
  ["GET", `/sobjects/${ctxObject}/${ID}`, "Leer un registro"],
  ["POST", `/sobjects/${ctxObject}`, "Crear un registro"],
  ["PATCH", `/sobjects/${ctxObject}/${ID}`, "Actualizar un registro"],
  ["DELETE", `/sobjects/${ctxObject}/${ID}`, "Eliminar un registro"],
  ["GET", `/query?q=SELECT+Id,Name+FROM+${ctxObject}+LIMIT+10`, "Consulta SOQL"],
  ["GET", `/queryAll?q=SELECT+Id+FROM+${ctxObject}+WHERE+IsDeleted=true+LIMIT+10`, "Incluye eliminados"],
  ["GET", "/search?q=FIND+{Acme}+IN+NAME+FIELDS", "Búsqueda SOSL"],
  ["GET", `/limits/recordCount?sObjects=${ctxObject}`, "Número de registros"],
  ["GET", "/recent", "Vistos recientemente"],
  ["GET", `/ui-api/object-info/${ctxObject}`, "UI API: metadatos del objeto"],
  ["GET", `/ui-api/record-ui/${ID}`, "UI API: registro con layout"],
  ["POST", "/composite/sobjects", "Crear hasta 200 registros"],
  ["PATCH", "/composite/sobjects", "Actualizar hasta 200 registros"],
  ["GET", "/tooling/sobjects", "Tooling: describe global"],
  ["GET", "/tooling/query?q=SELECT+Id,Name,ApiVersion+FROM+ApexClass+ORDER+BY+Name+LIMIT+20", "Tooling: clases Apex"],
  ["GET", "/tooling/executeAnonymous?anonymousBody=System.debug('Nodal Studio');", "Tooling: Apex anónimo"],
  ["GET", "/services/oauth2/userinfo", "Usuario actual"],
  ["GET", "/chatter/users/me", "Usuario actual (Chatter)"],
  ["GET", "/analytics/reports", "Informes recientes"],
  ["GET", "/actions/standard", "Acciones estándar"],
  ["GET", "/services/apexrest/", "Servicios Apex REST propios"],
];

const BODY_TEMPLATES = {
  [`/sobjects/${ctxObject}`]: { Name: "Nuevo registro" },
  "/composite/sobjects": { allOrNone: false, records: [{ attributes: { type: ctxObject }, Name: "Uno" }] },
};

// ======================= Inicio =======================
async function init() {
  initTopbar(host, "rest-console");
  $("#basePath").textContent = `/services/data/v${API_VERSION}`;
  bindEvents();
  const restored = restoreDraft();
  updateMethodUi();
  validateBody();
  // Las versiones anteriores guardaban en disco el body de cada petición (datos de registros): se retira.
  state.history = await updateHistory((list) => list);

  if (!host) {
    setBadge(statusEl, "error", "Sin org");
    return showError(errorEl, "Abre esta página desde el panel lateral de Nodal Studio dentro de Salesforce.");
  }
  if (!(await connect())) return;
  urlEl.focus();
  // Al recargar la página no se repite el envío automático.
  if (!restored && params.get("send") === "1" && urlEl.value) send();
}

/** Abre la conexión con la org. Si falla lo explica y devuelve false: Enviar lo vuelve a intentar. */
async function connect() {
  try {
    sf = await SalesforceAPI.connect(host);
  } catch (e) {
    setBadge(statusEl, "error", "Sin sesión");
    showError(errorEl, e.message);
    return false;
  }
  hideError(errorEl);
  setBadge(statusEl, "neutral", "Sin enviar");
  $("#basePath").textContent = `/services/data/v${sf.apiVersion}`; // la versión configurada para esta org
  loadOrgInfo(sf);
  sf.describeGlobal().then((g) => (globalObjects = g.sobjects.map((s) => s.name))).catch(() => {}); // sólo sugerencias
  return true;
}

/** Recupera la petición en curso de esta pestaña. Devuelve true si es una recarga de la misma dirección. */
function restoreDraft() {
  let draft = null;
  try {
    draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null");
  } catch {
    draft = null;
  }
  const restored = draft?.from === location.search;
  if (params.get("path") && !restored) {
    urlEl.value = params.get("path");
    methodEl.value = (params.get("method") || "GET").toUpperCase();
  } else if (draft) {
    urlEl.value = draft.path || "";
    methodEl.value = draft.method || "GET";
    bodyEl.value = draft.body || "";
  } else {
    urlEl.value = ctxId ? `/sobjects/${ctxObject}/${ctxId}` : "/limits";
  }
  return restored;
}

function flushDraft() {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ method: methodEl.value, path: urlEl.value, body: bodyEl.value, from: location.search }));
  } catch {
    /* body demasiado grande para sessionStorage: sólo se pierde al recargar */
  }
}
const saveDraft = debounce(flushDraft, 300);
window.addEventListener("pagehide", flushDraft);

function bindEvents() {
  methodEl.addEventListener("change", () => {
    updateMethodUi();
    saveDraft();
  });
  sendBtn.addEventListener("click", send);
  urlEl.addEventListener("input", () => {
    state.ddActive = -1;
    openDd();
    saveDraft();
  });
  urlEl.addEventListener("focus", openDd);
  urlEl.addEventListener("keydown", onUrlKey);
  document.addEventListener("mousedown", (e) => {
    if (!urlDd.hidden && !e.target.closest(".rc-url")) closeDd();
  });
  bodyEl.addEventListener("input", () => {
    validateBody();
    saveDraft();
  });
  bodyEl.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      send();
    } else if (e.key === "Tab" && !e.shiftKey) {
      e.preventDefault();
      document.execCommand("insertText", false, "  ");
    }
  });
  $("#formatBody").addEventListener("click", () => {
    try {
      const v = JSON.parse(bodyEl.value);
      bodyEl.select();
      document.execCommand("insertText", false, JSON.stringify(v, null, 2));
      validateBody();
    } catch (e) {
      toast("El body no es JSON válido", "error");
    }
  });
  $("#viewTree").addEventListener("click", () => setView("tree"));
  $("#viewRaw").addEventListener("click", () => setView("raw"));
  $("#expandAll").addEventListener("click", () => setAllExpanded($("#respTree"), true));
  $("#collapseAll").addEventListener("click", () => setAllExpanded($("#respTree"), false));
  $("#copyResp").addEventListener("click", async () => {
    await copyText(rawText());
    toast("Respuesta copiada");
  });
  $("#dlResp").addEventListener("click", () => {
    const isJson = state.last && typeof state.last.data === "object" && state.last.data !== null;
    download(`rest-${state.last.status}-${timestamp()}.${isJson ? "json" : "txt"}`, rawText(), isJson ? "application/json" : "text/plain");
  });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && e.target !== bodyEl) {
      e.preventDefault();
      send();
    } else if (e.key === "Escape" && state.abort) state.abort.abort();
  });
}

function updateMethodUi() {
  const m = methodEl.value;
  bodyWrap.hidden = !BODY_METHODS.has(m);
  methodEl.className = `rc-method m-${m.toLowerCase()}`;
  sendBtn.className = `btn ${m === "DELETE" ? "btn-destructive" : "btn-primary"}`;
}

// ======================= Validación del body =======================
/** Devuelve el índice del primer carácter que rompe el JSON (o -1). El mensaje de JSON.parse no siempre trae la posición. */
function jsonErrorOffset(s) {
  let i = 0;
  const fail = () => {
    throw i;
  };
  const ws = () => {
    while (/\s/.test(s[i] || "")) i++;
  };
  const lit = (w) => (s.startsWith(w, i) ? (i += w.length) : fail());
  const str = () => {
    i++;
    while (i < s.length && s[i] !== '"') {
      if (s[i] === "\\") i++;
      else if (s[i] < " ") fail();
      i++;
    }
    if (s[i] !== '"') fail();
    i++;
  };
  const num = () => {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(s.slice(i));
    m ? (i += m[0].length) : fail();
  };
  const val = () => {
    ws();
    const c = s[i];
    if (c === "{") {
      i++;
      ws();
      if (s[i] === "}") return i++;
      for (;;) {
        ws();
        if (s[i] !== '"') fail();
        str();
        ws();
        if (s[i] !== ":") fail();
        i++;
        val();
        ws();
        if (s[i] === ",") i++;
        else if (s[i] === "}") return i++;
        else fail();
      }
    }
    if (c === "[") {
      i++;
      ws();
      if (s[i] === "]") return i++;
      for (;;) {
        val();
        ws();
        if (s[i] === ",") i++;
        else if (s[i] === "]") return i++;
        else fail();
      }
    }
    if (c === '"') return str();
    if (c === "t") return lit("true");
    if (c === "f") return lit("false");
    if (c === "n") return lit("null");
    return num();
  };
  try {
    val();
    ws();
    return i < s.length ? i : -1;
  } catch (pos) {
    return typeof pos === "number" ? Math.min(pos, s.length) : -1;
  }
}

function validateBody() {
  const txt = bodyEl.value.trim();
  if (!txt) {
    setBadge(jsonState, "neutral", "Vacío");
    return { ok: true, value: undefined };
  }
  try {
    const value = JSON.parse(txt);
    setBadge(jsonState, "success", "JSON válido");
    bodyEl.classList.remove("invalid");
    return { ok: true, value };
  } catch (e) {
    const pos = jsonErrorOffset(txt);
    let where = "";
    if (pos >= 0) {
      const before = txt.slice(0, pos);
      where = ` · línea ${before.split("\n").length}, columna ${pos - before.lastIndexOf("\n")}`;
    }
    setBadge(jsonState, "error", `JSON no válido${where}`);
    jsonState.title = e.message;
    bodyEl.classList.add("invalid");
    return { ok: false, error: e.message };
  }
}

// ======================= Sugerencias de endpoints =======================
function suggestions() {
  const q = urlEl.value.trim();
  const low = q.toLowerCase();
  const out = [];
  const obj = /^(\/tooling)?\/sobjects\/(\w*)$/i.exec(q);
  if (obj && globalObjects.length) {
    const p = obj[2].toLowerCase();
    globalObjects
      .filter((n) => n.toLowerCase().startsWith(p))
      .slice(0, 30)
      .forEach((n) => out.push({ section: "Objetos", method: "GET", path: `${obj[1] || ""}/sobjects/${n}/describe`, label: n }));
  }
  const recent = state.history.filter((x) => !low || x.path.toLowerCase().includes(low)).slice(0, 8);
  recent.forEach((x) => out.push({ section: "Recientes", method: x.method, path: x.path, label: "", body: sentBodies.get(`${x.method} ${x.path}`) }));
  TEMPLATES.filter(([m, p, d]) => !low || p.toLowerCase().includes(low) || d.toLowerCase().includes(low))
    .forEach(([method, path, label]) => out.push({ section: "Endpoints habituales", method, path, label }));
  return out;
}

function openDd() {
  state.dd = suggestions();
  if (!state.dd.length) return closeDd();
  let section = null;
  const nodes = [];
  state.dd.forEach((s, i) => {
    if (s.section !== section) {
      section = s.section;
      nodes.push(h("div", { class: "dd-section" }, section));
    }
    nodes.push(h("div", {
      class: `dd-item rc-dd-item${i === state.ddActive ? " active" : ""}`,
      role: "option",
      onmousedown: (e) => e.preventDefault(),
      onclick: () => pick(s),
    },
    h("div", { class: "dd-row" },
      h("span", { class: `rc-m m-${s.method.toLowerCase()}` }, s.method),
      h("span", { class: "dd-title soql" }, s.path),
      s.label ? h("span", { class: "dd-meta" }, s.label) : null)));
  });
  urlDd.replaceChildren(...nodes);
  urlDd.hidden = false;
  urlEl.setAttribute("aria-expanded", "true");
  urlDd.querySelector(".dd-item.active")?.scrollIntoView({ block: "nearest" });
}

function closeDd() {
  urlDd.hidden = true;
  urlEl.setAttribute("aria-expanded", "false");
}

function pick(s) {
  urlEl.value = s.path;
  methodEl.value = s.method;
  if (BODY_METHODS.has(s.method)) {
    if (s.body != null) bodyEl.value = s.body;
    else if (!bodyEl.value.trim() && BODY_TEMPLATES[s.path]) bodyEl.value = JSON.stringify(BODY_TEMPLATES[s.path], null, 2);
  }
  updateMethodUi();
  validateBody();
  saveDraft();
  closeDd();
  urlEl.focus();
  const ph = placeholder(s.path);
  const term = /\?q=FIND\+\{([^}]+)\}/.exec(s.path); // SOSL: las llaves se conservan y se cambia el texto
  if (ph) urlEl.setSelectionRange(...ph);
  else if (term) urlEl.setSelectionRange(s.path.indexOf("{") + 1, s.path.indexOf("}"));
}

/** Posición [inicio, fin] del primer valor por rellenar ("{Id}") o null. Tras "?" las llaves son del contenido (SOSL, Apex). */
function placeholder(path) {
  const m = /\{[^}]+\}/.exec(path.split("?")[0]);
  return m && [m.index, m.index + m[0].length];
}

/** Las llaves de los parámetros (SOSL, Apex) viajan codificadas: Salesforce puede rechazarlas sin codificar. */
const encodeBraces = (path) => path.replace(/\?.*$/s, (qs) => qs.replace(/\{/g, "%7B").replace(/\}/g, "%7D"));

function onUrlKey(e) {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (urlDd.hidden) openDd();
    const n = state.dd.length;
    if (!n) return;
    state.ddActive = (state.ddActive + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
    openDd();
  } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    if (!urlDd.hidden && state.ddActive >= 0) pick(state.dd[state.ddActive]);
    else {
      closeDd();
      send();
    }
  } else if (e.key === "Escape") closeDd();
}

// ======================= Envío =======================
let connecting = false;

async function send() {
  if (state.abort || connecting || !host) return;
  closeDd();
  if (!sf) {
    connecting = true;
    const ok = await connect();
    connecting = false;
    if (!ok) return;
  }
  const method = methodEl.value;
  let path = urlEl.value.trim();
  if (!path) return toast("Escribe un endpoint", "error");
  const ph = placeholder(urlEl.value);
  if (ph) {
    toast("Sustituye el texto entre llaves por un valor real", "error");
    urlEl.focus();
    urlEl.setSelectionRange(...ph);
    return;
  }
  if (!path.startsWith("/") && !/^https:\/\//.test(path)) path = "/" + path;

  let body;
  if (BODY_METHODS.has(method)) {
    const v = validateBody();
    if (!v.ok) return toast("Corrige el JSON del body antes de enviar", "error");
    body = v.value;
  }
  const isProd = isProductionOrUnknown();
  if (method === "DELETE" && !confirm(`¿Enviar DELETE ${path}?${isProd ? `\n\n${productionWarning()}` : ""}`)) return;
  if (isProd && method !== "GET" && method !== "DELETE" && !confirm(`Vas a enviar ${method} ${path}.\n\n${productionWarning()}\n\n¿Continuar?`)) return;

  hideError(errorEl);
  state.abort = new AbortController();
  sendBtn.disabled = true;
  setBadge(statusEl, "info", `${method}…`);
  try {
    const res = await sf.send(method, encodeBraces(path), body, { signal: state.abort.signal });
    state.last = res;
    renderResponse(res);
    rememberRequest(method, path, BODY_METHODS.has(method) ? bodyEl.value : null);
  } catch (e) {
    state.last = null;
    renderResponse(null);
    if (e.name === "AbortError") setBadge(statusEl, "neutral", "Cancelada");
    else {
      setBadge(statusEl, "error", "Error de red");
      showError(errorEl, e.message);
    }
  } finally {
    state.abort = null;
    sendBtn.disabled = false;
  }
}

/** Bodies enviados desde esta pestaña. Sólo en memoria: pueden contener datos de registros. */
const sentBodies = new Map();

/** Actualiza el historial guardado (método, ruta y fecha, nunca el body). */
function updateHistory(fn) {
  return updateValue(
    HISTORY_KEY,
    (raw) =>
      fn((raw || []).filter((x) => typeof x?.path === "string" && typeof x.method === "string"))
        .slice(0, 20)
        .map(({ method, path, ts }) => ({ method, path, ts })),
    { valid: Array.isArray }
  );
}

async function rememberRequest(method, path, body) {
  if (body != null) sentBodies.set(`${method} ${path}`, body);
  state.history = await updateHistory((list) => [{ method, path, ts: Date.now() }, ...list.filter((x) => !(x.method === method && x.path === path))]);
}

// ======================= Respuesta =======================
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);

function rawText() {
  const r = state.last;
  if (!r) return "";
  return r.data !== null && typeof r.data === "object" ? JSON.stringify(r.data, null, 2) : r.text || "";
}

function setView(view) {
  state.view = view;
  $("#viewTree").classList.toggle("active", view === "tree");
  $("#viewRaw").classList.toggle("active", view === "raw");
  renderBody();
}

function renderResponse(res) {
  const has = !!res;
  $("#copyResp").disabled = !has;
  $("#dlResp").disabled = !has;
  $("#headersBox").hidden = !has;
  if (!has) {
    $("#meta").textContent = "";
    $("#respTree").replaceChildren();
    $("#respRaw").textContent = "";
    $("#empty").hidden = false;
    return;
  }
  setBadge(statusEl, res.ok ? "success" : "error", `${res.status} ${res.statusText || ""}`.trim());
  $("#meta").textContent = [`${Math.round(res.durationMs)} ms`, fmtSize(res.size), res.headers["content-type"]?.split(";")[0]].filter(Boolean).join(" · ");
  $("#headersTable").replaceChildren(
    h("tbody", {}, Object.entries(res.headers).sort().map(([k, v]) => h("tr", {}, h("td", { class: "api" }, k), h("td", {}, v))))
  );
  renderBody();
}

function renderBody() {
  const r = state.last;
  const tree = $("#respTree");
  const raw = $("#respRaw");
  if (!r) return;
  const isJson = r.data !== null && typeof r.data === "object";
  const showTree = state.view === "tree" && isJson;
  $("#expandAll").disabled = $("#collapseAll").disabled = !showTree;
  $("#empty").hidden = true;
  tree.hidden = !showTree;
  raw.hidden = showTree;
  if (showTree) {
    tree.replaceChildren(renderJson(r.data, { expandDepth: 2 }));
    linkify(tree);
  } else {
    raw.textContent = rawText() || (r.status === 204 ? "204 No Content: la operación se completó sin cuerpo de respuesta." : "(respuesta vacía)");
  }
}

/** Convierte las rutas /services/data/… de la respuesta en enlaces que lanzan un GET. */
function linkify(root) {
  root.querySelectorAll(".json-str").forEach((s) => {
    const text = s.textContent.slice(1, -1);
    if (/^\/services\/(data|apexrest)\/[^\s"]*$/.test(text)) {
      s.classList.add("json-link");
      s.title = `GET ${text}`;
      s.tabIndex = 0;
      const go = () => {
        methodEl.value = "GET";
        urlEl.value = text;
        updateMethodUi();
        saveDraft();
        send();
      };
      s.addEventListener("click", go);
      s.addEventListener("keydown", (e) => e.key === "Enter" && go());
    }
  });
}

init();
