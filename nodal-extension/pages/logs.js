// Nodal · Debug Logs
// Logs recientes (ApexLog), visor con filtros de un clic (USER_DEBUG / errores / SOQL / DML),
// métricas de límites, borrado rápido y Trace Flag temporal para el usuario actual.
import { SalesforceAPI, soqlString } from "../lib/salesforce-api.js";
import { $, h, getParams, debounce, toast, setBadge, showError, hideError, copyText, download, initTopbar, loadOrgInfo } from "../lib/ui.js";
import { notifyDesktop } from "../lib/notify.js";
import { parseLog, renderLogEntries, renderLimitMeters, LOG_FILTERS } from "../lib/apex-log.js";

const Icons = globalThis.NodalIcons;
Icons.hydrate();

const params = getParams();
const host = params.get("host");
const errorEl = $("#error");

let sf = null;
let me = null;
let autoTimer = null;
const state = { logs: [], selected: new Set(), current: null, body: "", parsed: null, filter: "debug", loading: false };

// ======================= Inicio =======================
async function init() {
  initTopbar(host, "logs");
  bindEvents();
  renderFilters();
  if (!host) {
    setBadge($("#traceBadge"), "error", "Sin org");
    return showError(errorEl, "Abre esta página desde el panel lateral de Nodal dentro de Salesforce.");
  }
  await refresh();
}

/** Conecta si hace falta. Devuelve false (y lo explica) si no hay sesión o no se puede leer el usuario. */
async function ensureConnected() {
  if (sf && me) return true;
  if (!host) return false;
  try {
    if (!sf) {
      sf = await SalesforceAPI.connect(host);
      loadOrgInfo(sf);
    }
    me = await sf.userInfo();
    hideError(errorEl);
    return true;
  } catch (e) {
    setBadge($("#traceBadge"), "error", sf ? "Usuario no disponible" : "Sin sesión");
    showError(errorEl, e.message);
    return false;
  }
}

async function refresh() {
  if (await ensureConnected()) await Promise.all([loadTraceFlag(), loadLogs()]);
}

function bindEvents() {
  $("#refreshBtn").addEventListener("click", refresh);
  $("#onlyMine").addEventListener("change", () => loadLogs());
  $("#listSearch").addEventListener("input", debounce(renderList, 120));
  $("#traceBtn").addEventListener("click", enableTrace);
  $("#autoRefresh").addEventListener("change", (e) => {
    clearInterval(autoTimer);
    if (e.target.checked) autoTimer = setInterval(() => !document.hidden && loadLogs({ quiet: true }), 10000);
  });
  $("#deleteSel").addEventListener("click", () => removeLogs([...state.selected]));
  $("#deleteAll").addEventListener("click", () => removeLogs(visibleLogs().map((l) => l.Id)));
  $("#logSearch").addEventListener("input", debounce(renderLog, 150));
  $("#copyLog").addEventListener("click", async () => {
    await copyText(state.body);
    toast("Log copiado");
  });
  $("#dlLog").addEventListener("click", () => download(`${state.current.Id}.log`, state.body, "text/plain"));
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input, textarea, select")) return;
    if (e.key === "j" || e.key === "k") {
      const list = visibleLogs();
      const i = list.findIndex((l) => l.Id === state.current?.Id);
      const next = list[Math.max(0, Math.min(list.length - 1, i + (e.key === "j" ? 1 : -1)))];
      if (next) openLog(next);
    }
  });
}

// ======================= Trace Flag =======================
async function loadTraceFlag() {
  try {
    const res = await sf.queryPage(
      `SELECT Id, ExpirationDate, DebugLevel.DeveloperName FROM TraceFlag WHERE TracedEntityId = ${soqlString(me.userId)} AND LogType = 'USER_DEBUG' ORDER BY ExpirationDate DESC LIMIT 1`,
      { tooling: true }
    );
    const tf = res.records[0];
    const exp = tf && new Date(String(tf.ExpirationDate).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    if (exp && exp > new Date()) {
      setBadge($("#traceBadge"), "success", `Trace Flag activo hasta ${exp.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} · ${tf.DebugLevel?.DeveloperName || ""}`);
      $("#traceBtn").lastChild.textContent = " Renovar";
    } else {
      setBadge($("#traceBadge"), "neutral", "Sin Trace Flag activo para tu usuario");
      $("#traceBtn").lastChild.textContent = " Activar Trace Flag";
    }
  } catch (e) {
    setBadge($("#traceBadge"), "error", "No se pudo leer el Trace Flag");
    $("#traceBadge").title = e.message;
  }
}

async function enableTrace() {
  if (!(await ensureConnected())) return;
  const minutes = Number($("#traceMinutes").value);
  $("#traceBtn").disabled = true;
  try {
    const r = await sf.enableTraceFlag({ userId: me.userId, minutes });
    toast(`${r.renewed ? "Trace Flag renovado" : "Trace Flag activado"} hasta las ${r.expiresAt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`);
    await loadTraceFlag();
  } catch (e) {
    showError(errorEl, `No se pudo activar el Trace Flag:\n${e.message}`);
  } finally {
    $("#traceBtn").disabled = false;
  }
}

// ======================= Lista =======================
let listSeq = 0;

/** quiet: autoactualización (se omite si ya hay una carga). Las demás cargas sustituyen a la anterior. */
async function loadLogs({ quiet = false } = {}) {
  if (!sf || !me || (quiet && state.loading)) return;
  const seq = ++listSeq;
  state.loading = true;
  if (!quiet) hideError(errorEl);
  try {
    const logs = await sf.apexLogs({ limit: 200, userId: $("#onlyMine").checked ? me.userId : null });
    if (seq !== listSeq) return;
    state.logs = logs;
    const ids = new Set(state.logs.map((l) => l.Id));
    state.selected = new Set([...state.selected].filter((id) => ids.has(id)));
    renderList();
    state.listFailed = false;
  } catch (e) {
    if (seq !== listSeq) return;
    if (!quiet) showError(errorEl, e.message);
    // Un solo aviso de escritorio por racha de fallos (la autoactualización reintenta cada 10 s).
    if (!state.listFailed) {
      state.listFailed = true;
      notifyDesktop({ event: "errors", ok: false, title: "✕ Debug Logs: no se pudo cargar la lista", message: String(e.message).split("\n")[0], context: sf.apiHost });
    }
  } finally {
    if (seq === listSeq) state.loading = false;
  }
}

function visibleLogs() {
  const q = $("#listSearch").value.trim().toLowerCase();
  if (!q) return state.logs;
  return state.logs.filter((l) =>
    [l.Operation, l.LogUser?.Name, l.Status, l.Request, l.Location, l.Application].some((v) => String(v || "").toLowerCase().includes(q))
  );
}

const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fmtTime = (iso) => {
  const d = new Date(String(iso).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  const today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString(undefined, today ? { timeStyle: "medium" } : { dateStyle: "short", timeStyle: "medium" });
};

function renderList() {
  const list = visibleLogs();
  $("#listCount").textContent = `${list.length} de ${state.logs.length}`;
  $("#listEmpty").hidden = list.length > 0;
  $("#listEmpty").textContent = state.logs.length ? "Ningún log coincide con el filtro." : "No hay logs. Activa un Trace Flag y ejecuta la operación que quieras depurar.";
  $("#deleteSel").disabled = !state.selected.size;
  $("#deleteSel").lastChild.textContent = ` Borrar selección${state.selected.size ? ` (${state.selected.size})` : ""}`;
  $("#deleteAll").disabled = !list.length;
  $("#deleteAll").textContent = `Borrar ${list.length === state.logs.length ? "todos" : "filtrados"}${list.length ? ` (${list.length})` : ""}`;

  const all = h("input", { type: "checkbox", "aria-label": "Seleccionar todos" });
  all.checked = list.length > 0 && list.every((l) => state.selected.has(l.Id));
  all.indeterminate = !all.checked && list.some((l) => state.selected.has(l.Id));
  all.addEventListener("change", () => {
    list.forEach((l) => (all.checked ? state.selected.add(l.Id) : state.selected.delete(l.Id)));
    renderList();
  });
  $("#list").replaceChildren(
    h("thead", {}, h("tr", {}, h("th", { class: "sel" }, all), h("th", {}, "Hora"), h("th", {}, "Operación"), h("th", {}, "Estado"), h("th", {}, "Tamaño"), h("th", {}, "ms"), h("th", {}, "Usuario"))),
    h("tbody", {}, list.map((l) => {
      const cb = h("input", { type: "checkbox", "aria-label": "Seleccionar log", onclick: (e) => e.stopPropagation() });
      cb.checked = state.selected.has(l.Id);
      cb.addEventListener("change", () => {
        cb.checked ? state.selected.add(l.Id) : state.selected.delete(l.Id);
        renderList();
      });
      const failed = l.Status && l.Status !== "Success";
      return h("tr", {
        class: [state.current?.Id === l.Id ? "selected" : "", failed ? "row-error" : ""].filter(Boolean).join(" ") || null,
        onclick: () => openLog(l),
        title: l.Request ? `${l.Request} · ${l.Location || ""}` : null,
      },
      h("td", { class: "sel" }, cb),
      h("td", { class: "mono" }, fmtTime(l.StartTime)),
      h("td", {}, l.Operation),
      h("td", { class: failed ? "st-err" : "muted" }, l.Status),
      h("td", { class: "mono" }, fmtSize(l.LogLength || 0)),
      h("td", { class: "mono" }, l.DurationMilliseconds),
      h("td", {}, l.LogUser?.Name || l.LogUserId));
    }))
  );
}

async function removeLogs(ids) {
  if (!ids.length) return;
  if (!confirm(`¿Borrar ${ids.length} log${ids.length === 1 ? "" : "s"}? No se puede deshacer.`)) return;
  try {
    const res = await sf.deleteApexLogs(ids);
    const failed = res.filter((r) => !r.success);
    ids.forEach((id) => state.selected.delete(id));
    if (state.current && ids.includes(state.current.Id) && !failed.some((f) => f.id === state.current.Id)) clearViewer();
    toast(failed.length ? `${ids.length - failed.length} borrados · ${failed.length} con error` : `${ids.length} log${ids.length === 1 ? "" : "s"} borrado${ids.length === 1 ? "" : "s"}`, failed.length ? "error" : "success");
    await loadLogs();
  } catch (e) {
    const done = (e.partial || []).filter((r) => r.success).length;
    await loadLogs(); // la lista muestra lo que queda de verdad
    showError(errorEl, `Se borraron ${done} de ${ids.length} logs antes del fallo:\n${e.message}`);
  }
}

// ======================= Visor =======================
function clearViewer() {
  state.current = null;
  state.body = "";
  state.parsed = null;
  $("#logTitle").textContent = "Selecciona un log";
  $("#logMeta").textContent = "";
  $("#openSf").hidden = true;
  $("#copyLog").disabled = $("#dlLog").disabled = true;
  $("#limits").hidden = true;
  $("#logBar").hidden = true;
  $("#log").replaceChildren();
  $("#logEmpty").hidden = false;
}

async function openLog(l) {
  state.current = l;
  // Hasta que llegue el nuevo log, Copiar y Descargar no deben entregar el anterior.
  state.body = "";
  $("#copyLog").disabled = $("#dlLog").disabled = true;
  hideError(errorEl);
  renderList();
  $("#logTitle").textContent = l.Operation;
  $("#logMeta").textContent = `${fmtTime(l.StartTime)} · ${l.LogUser?.Name || ""} · ${fmtSize(l.LogLength || 0)} · cargando…`;
  $("#logEmpty").hidden = true;
  try {
    const body = await sf.apexLogBody(l.Id);
    if (state.current?.Id !== l.Id) return;
    state.body = typeof body === "string" ? body : JSON.stringify(body);
  } catch (e) {
    if (state.current?.Id !== l.Id) return;
    state.body = "";
    showError(errorEl, e.message);
  }
  state.parsed = parseLog(state.body);
  const has = (k) => state.parsed.entries.some(LOG_FILTERS[k].test);
  state.filter = has("fatal") ? "fatal" : has("exception") ? "exception" : state.parsed.debugs.length ? "debug" : state.parsed.errors.length ? "errors" : "all";
  $("#logMeta").textContent = `${fmtTime(l.StartTime)} · ${l.LogUser?.Name || ""} · ${fmtSize(l.LogLength || 0)} · ${l.Status}`;
  $("#openSf").hidden = false;
  $("#openSf").href = sf.setupUrl(`ApexDebugLogs/page?address=${encodeURIComponent(`/p/setup/layout/ApexDebugLogDetailEdit/d?apex_log_id=${l.Id}`)}`);
  $("#copyLog").disabled = $("#dlLog").disabled = !state.body;
  const lim = $("#limits");
  lim.hidden = !state.parsed.limits.length;
  if (state.parsed.limits.length) renderLimitMeters(lim, state.parsed.limits);
  renderFilters();
  renderLog();
}

function renderFilters() {
  const p = state.parsed;
  const count = (k) => (p ? p.entries.filter(LOG_FILTERS[k].test).length : 0);
  $("#logFilters").replaceChildren(
    ...Object.entries(LOG_FILTERS).map(([k, f]) =>
      h("button", {
        class: `btn btn-sm${state.filter === k ? " active" : ""}`,
        type: "button",
        onclick: () => {
          state.filter = k;
          renderFilters();
          renderLog();
        },
      }, `${f.label}${p ? ` (${count(k)})` : ""}`)
    )
  );
}

function renderLog() {
  const p = state.parsed;
  $("#logBar").hidden = !p;
  if (!p) return;
  const n = renderLogEntries($("#log"), p, { filter: state.filter, query: $("#logSearch").value });
  $("#logCount").textContent = `${n.toLocaleString()} de ${p.entries.length.toLocaleString()} líneas`;
}

init();
