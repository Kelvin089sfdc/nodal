// Nodal Studio · Anonymous Apex
// Ejecuta Apex anónimo (SOAP con DebuggingHeader: devuelve el log sin Trace Flag),
// muestra el resultado de compilación/ejecución, la salida USER_DEBUG y los límites.
// Saved Scripts (guardar / guardar como / renombrar / duplicar / eliminar, búsqueda por
// nombre, etiqueta o código) y ejecuciones recientes en un panel lateral.
import { SalesforceAPI, SFError, soqlString } from "../lib/salesforce-api.js";
import { $, h, getParams, debounce, toast, setBadge, showError, hideError, copyText, download, timestamp, initTopbar, loadOrgInfo, confirmInProduction } from "../lib/ui.js";
import { highlightApex, parseLog, renderLogEntries, renderLimitMeters, LOG_FILTERS } from "../lib/apex-log.js";
import { notifyDesktop, fmtDuration } from "../lib/notify.js";
import * as Scripts from "../lib/apex-store.js";

const Icons = globalThis.NodalIcons;
const Compat = globalThis.NodalCompat;
Icons.hydrate();

const DEFAULT_CODE = "System.debug('Hola desde Nodal Studio');\nSystem.debug([SELECT Id, Name FROM Account ORDER BY CreatedDate DESC LIMIT 5]);";
const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? "Cmd" : "Ctrl";

const params = getParams();
const host = params.get("host");

const editor = $("#editor");
const hl = $("#highlight");
const runBtn = $("#runBtn");
const errorEl = $("#error");
const drawer = $("#scriptsDrawer");
const listEl = $("#scriptList");
const searchEl = $("#scriptSearch");
const saveDialog = $("#saveDialog");

let sf = null;
const state = {
  history: [],
  scripts: [],
  scriptId: null,     // Saved Script cargado en el editor (null = sin guardar)
  tab: "saved",       // pestaña del panel: saved | recent
  armed: null,        // id pendiente de confirmar borrado
  armTimer: null,
  dialog: null,       // { mode: new | copy | rename | recent, id?, code? }
  log: "",
  parsed: null,
  filter: "debug",
  running: false,
};

// ======================= Inicio =======================
async function init() {
  initTopbar(host, "apex");
  $("#logsLink").href = `logs.html?host=${encodeURIComponent(host || "")}`;
  bindEvents();
  bindScripts();
  const [history, scripts, current] = await Promise.all([
    Scripts.loadHistory(),
    Scripts.loadScripts(),
    Scripts.loadCurrent().catch(() => null),
  ]);
  state.history = history;
  state.scripts = scripts;
  editor.value = current?.code ?? history[0]?.code ?? DEFAULT_CODE;
  state.scriptId = current?.scriptId && scripts.some((s) => s.id === current.scriptId) ? current.scriptId : null;
  $("#logLevel").value = current?.level || "Debug";
  onEditorChange();
  renderFilters();

  if (!host) {
    setBadge($("#compileBadge"), "error", "Sin org");
    return showError(errorEl, "Abre esta página desde el panel lateral de Nodal Studio dentro de Salesforce.");
  }
  if (await connect()) editor.focus();
}

/** Abre la conexión con la org. Si falla lo explica y devuelve false: Ejecutar lo vuelve a intentar. */
async function connect() {
  try {
    sf = await SalesforceAPI.connect(host);
  } catch (e) {
    setBadge($("#compileBadge"), "error", "Sin sesión");
    showError(errorEl, e.message);
    return false;
  }
  hideError(errorEl);
  setBadge($("#compileBadge"), "neutral", "Sin ejecutar");
  loadOrgInfo(sf);
  return true;
}

let draftDirty = false;
let draftErrorShown = false;

/** Guarda el editor de esta pestaña y, además, como el último usado. */
function flushDraft() {
  if (!draftDirty) return;
  draftDirty = false;
  Scripts.saveCurrent({ code: editor.value, scriptId: state.scriptId, level: $("#logLevel").value }).catch((e) => {
    if (draftErrorShown) return;
    draftErrorShown = true;
    toast(`El código en curso no se está guardando. ${e.message}`, "error", 6000);
  });
}
const flushSoon = debounce(flushDraft, 300);
function saveDraft() {
  draftDirty = true;
  flushSoon();
}
window.addEventListener("pagehide", flushDraft);

function onEditorChange() {
  hl.innerHTML = highlightApex(editor.value);
  renderScriptState();
  saveDraft();
}

function bindEvents() {
  editor.addEventListener("input", onEditorChange);
  editor.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      run();
    } else if (e.key === "Tab" && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      if (e.shiftKey) outdent();
      else document.execCommand("insertText", false, "    ");
    }
  });
  const updatePos = () => {
    const before = editor.value.slice(0, editor.selectionStart);
    $("#lineCol").textContent = `Línea ${before.split("\n").length}, col ${before.length - before.lastIndexOf("\n")}`;
  };
  ["keyup", "click", "input", "select"].forEach((ev) => editor.addEventListener(ev, updatePos));
  runBtn.addEventListener("click", run);
  $("#logLevel").addEventListener("change", saveDraft);
  $("#logSearch").addEventListener("input", debounce(renderLog, 150));
  $("#copyLog").addEventListener("click", async () => {
    await copyText(state.log);
    toast("Log copiado");
  });
  $("#dlLog").addEventListener("click", () => download(`apex-anonimo-${timestamp()}.log`, state.log, "text/plain"));
}

function outdent() {
  const { selectionStart: s, value } = editor;
  const lineStart = value.lastIndexOf("\n", s - 1) + 1;
  const m = /^( {1,4}|\t)/.exec(value.slice(lineStart));
  if (!m) return;
  editor.setSelectionRange(lineStart, lineStart + m[0].length);
  document.execCommand("delete");
}

// ======================= Saved Scripts =======================
const currentScript = () => state.scripts.find((s) => s.id === state.scriptId) || null;
const isModified = () => {
  const s = currentScript();
  return !!s && s.code !== editor.value;
};

/** Chip con el script abierto (y si tiene cambios) + estado de los botones de guardar. */
function renderScriptState() {
  const s = currentScript();
  const box = $("#scriptState");
  const saveBtn = $("#saveBtn");
  if (!s) {
    box.replaceChildren(h("span", { class: "ap-state-name muted" }, "Script sin guardar"));
    saveBtn.disabled = false;
    saveBtn.title = `Guardar como Saved Script (${MOD}+S)`;
    return;
  }
  const modified = s.code !== editor.value;
  box.replaceChildren(
    h("span", { class: "ap-state-name", title: s.name }, s.name),
    ...(s.label ? [h("span", { class: "tag" }, s.label)] : []),
    modified
      ? h("span", { class: "ap-state-flag modified", title: "El código difiere de la versión guardada" }, "● Modificado")
      : h("span", { class: "ap-state-flag" }, "Guardado"));
  saveBtn.disabled = !modified;
  saveBtn.title = modified ? `Actualizar "${s.name}" (${MOD}+S)` : "Sin cambios respecto a la versión guardada";
}

/** change(lista) recibe los scripts guardados en ese momento, incluidos los de otras pestañas. */
async function persistScripts(change, message) {
  try {
    state.scripts = await Scripts.updateScripts(change);
    renderScriptState();
    if (drawer.open) renderDrawer();
    saveDraft();
    if (message) toast(message, "success", 1800);
    return true;
  } catch (e) {
    toast(`No se pudieron guardar los scripts: ${e.message}`, "error");
    return false;
  }
}

/** Guardar: actualiza el script abierto en 1 clic o pide nombre si es nuevo. */
async function save() {
  const s = currentScript();
  if (!editor.value.trim()) return toast("El editor está vacío", "error");
  if (!s) return openSaveDialog({ mode: "new" });
  if (s.code === editor.value) return toast(`"${s.name}" no tiene cambios`, "info", 1600);
  const code = editor.value;
  await persistScripts((list) => {
    const next = { ...(list.find((x) => x.id === s.id) || s), code, updated: Date.now() };
    return [next, ...list.filter((x) => x.id !== s.id)];
  }, `"${s.name}" actualizado`);
}

function saveAs() {
  if (!editor.value.trim()) return toast("El editor está vacío", "error");
  openSaveDialog({ mode: "copy" });
}

const DIALOG_TEXT = {
  new: ["Guardar script", "Guardar"],
  copy: ["Guardar como script nuevo", "Guardar copia"],
  rename: ["Renombrar script", "Renombrar"],
  recent: ["Guardar ejecución reciente", "Guardar"],
};

function openSaveDialog(opts) {
  state.dialog = opts;
  const src = opts.id ? state.scripts.find((s) => s.id === opts.id) : currentScript();
  const [title, ok] = DIALOG_TEXT[opts.mode];
  $("#saveDialogTitle").textContent = title;
  $("#saveDialogOk").textContent = ok;
  $("#scriptNameInput").value =
    opts.mode === "rename" ? src?.name || "" :
    opts.mode === "copy" && src ? Scripts.copyName(state.scripts, src.name) : "";
  $("#scriptLabelInput").value = opts.mode === "rename" || (opts.mode === "copy" && src) ? src?.label || "" : "";
  $("#saveDialogError").hidden = true;
  if (drawer.open && opts.mode !== "rename" && opts.mode !== "recent") drawer.close();
  saveDialog.showModal();
  $("#scriptNameInput").select();
}

async function submitSaveDialog() {
  const d = state.dialog;
  if (!d) return;
  const name = $("#scriptNameInput").value.trim();
  const label = $("#scriptLabelInput").value.trim();
  const errEl = $("#saveDialogError");
  const fail = (msg) => {
    errEl.textContent = msg;
    errEl.hidden = false;
    $("#scriptNameInput").focus();
  };
  if (!name) return fail("El nombre es obligatorio.");
  if (Scripts.findByName(state.scripts, name, d.mode === "rename" ? d.id : null)) return fail(`Ya existe un script llamado "${name}". Elige otro nombre.`);
  if (state.scripts.length >= Scripts.MAX_SCRIPTS && d.mode !== "rename") return fail(`Se alcanzó el máximo de ${Scripts.MAX_SCRIPTS} scripts guardados.`);

  const now = Date.now();
  let ok;
  if (d.mode === "rename") {
    ok = await persistScripts((list) => list.map((s) => (s.id === d.id ? { ...s, name, label, updated: now } : s)), `Renombrado a "${name}"`);
  } else {
    const code = d.mode === "recent" ? d.code : editor.value;
    const script = { id: Scripts.newScriptId(), name, label, code, created: now, updated: now };
    ok = await persistScripts((list) => {
      if (Scripts.findByName(list, name)) throw new Error(`ya existe un script llamado "${name}".`);
      return [script, ...list];
    },`"${name}" guardado en Saved Scripts`);
    if (ok && d.mode !== "recent") {
      state.scriptId = script.id;
      renderScriptState();
      saveDraft();
    }
  }
  if (ok) {
    state.dialog = null;
    saveDialog.close();
  }
}

/** Carga un código en el editor (Ctrl+Z recupera el anterior). */
function loadIntoEditor(code, scriptId, label) {
  editor.focus();
  editor.select();
  if (code) document.execCommand("insertText", false, code);
  else document.execCommand("delete");
  state.scriptId = scriptId;
  onEditorChange();
  editor.setSelectionRange(0, 0);
  editor.scrollTop = 0;
  $("#editorScroll").scrollTop = 0;
  if (drawer.open) drawer.close();
  toast(`${label} cargado · ${MOD}+Z recupera el código anterior`, "info", 2200);
}

function duplicate(id) {
  const s = state.scripts.find((x) => x.id === id);
  if (!s) return;
  const now = Date.now();
  const copy = { ...s, id: Scripts.newScriptId(), name: Scripts.copyName(state.scripts, s.name), created: now, updated: now };
  persistScripts((list) => [copy, ...list],`Duplicado como "${copy.name}"`);
}

/** Eliminar con confirmación breve: el primer clic arma el botón, el segundo borra. */
function remove(id, btn) {
  const s = state.scripts.find((x) => x.id === id);
  if (!s) return;
  if (state.armed !== id) {
    state.armed = id;
    clearTimeout(state.armTimer);
    state.armTimer = setTimeout(() => {
      state.armed = null;
      if (drawer.open) renderDrawer();
    }, 3000);
    renderDrawer();
    listEl.querySelector(`[data-act="delete"][data-id="${id}"]`)?.focus();
    return;
  }
  clearTimeout(state.armTimer);
  state.armed = null;
  if (state.scriptId === id) state.scriptId = null;
  persistScripts((list) => list.filter((x) => x.id !== id),`"${s.name}" eliminado`);
  btn?.blur();
}

// ---------- Panel lateral ----------
function openDrawer(tab) {
  if (tab) state.tab = tab;
  state.armed = null;
  renderDrawer();
  if (!drawer.open) drawer.showModal();
  searchEl.focus();
  searchEl.select();
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
function relTime(ts) {
  const s = (ts - Date.now()) / 1000;
  for (const [u, sec] of [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]]) {
    if (Math.abs(s) >= sec) return rtf.format(Math.round(s / sec), u);
  }
  return "ahora mismo";
}

function preview(code) {
  const line = code.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("//")) || code.trim();
  return line.length > 90 ? line.slice(0, 90) + "…" : line;
}

const lines = (code) => code.split("\n").length;

function actBtn(act, id, icon, label, extra = {}) {
  return h("button", { class: "btn btn-sm btn-ghost btn-icon", type: "button", "data-act": act, "data-id": id, title: label, "aria-label": label, "data-icon": icon, ...extra });
}

function renderDrawer() {
  const q = searchEl.value.trim().toLowerCase();
  const saved = state.tab === "saved";
  $("#tabSaved").setAttribute("aria-selected", String(saved));
  $("#tabRecent").setAttribute("aria-selected", String(!saved));
  $("#savedCount").textContent = state.scripts.length;
  $("#recentCount").textContent = state.history.length;
  searchEl.placeholder = saved ? "Buscar por nombre, etiqueta o código…" : "Buscar en el código ejecutado…";

  let items;
  if (saved) {
    const list = q
      ? state.scripts.filter((s) => s.name.toLowerCase().includes(q) || s.label.toLowerCase().includes(q) || s.code.toLowerCase().includes(q))
      : state.scripts;
    items = list.map((s) => {
      const armed = state.armed === s.id;
      return h("div", { class: `ap-item${s.id === state.scriptId ? " current" : ""}`, role: "listitem" },
        h("button", { class: "ap-item-main", type: "button", "data-act": "load", "data-id": s.id, title: "Cargar en el editor" },
          h("span", { class: "ap-item-title" },
            h("b", {}, s.name),
            s.label ? h("span", { class: "tag" }, s.label) : null,
            s.id === state.scriptId ? h("span", { class: "ap-item-open" }, isModified() ? "abierto · modificado" : "abierto") : null),
          h("span", { class: "ap-item-meta" }, `Actualizado ${relTime(s.updated)} · ${lines(s.code)} línea${lines(s.code) === 1 ? "" : "s"}`),
          h("code", { class: "ap-item-code" }, preview(s.code))),
        h("span", { class: "ap-item-acts" },
          actBtn("rename", s.id, "edit", "Renombrar"),
          actBtn("duplicate", s.id, "clone", "Duplicar"),
          armed
            ? h("button", { class: "btn btn-sm btn-destructive", type: "button", "data-act": "delete", "data-id": s.id }, "¿Eliminar?")
            : actBtn("delete", s.id, "trash", "Eliminar", { class: "btn btn-sm btn-ghost btn-icon danger" })));
    });
    $("#drawerFoot").replaceChildren(h("span", { class: "muted" }, `${MOD}+S guarda · ${MOD}+Shift+S guarda como · ${MOD}+O abre este panel`));
  } else {
    const list = state.history.map((x, i) => ({ ...x, i })).filter((x) => !q || x.code.toLowerCase().includes(q));
    items = list.map((x) =>
      h("div", { class: "ap-item", role: "listitem" },
        h("button", { class: "ap-item-main", type: "button", "data-act": "loadRecent", "data-id": String(x.i), title: "Cargar en el editor" },
          h("span", { class: "ap-item-meta" }, `Ejecutado ${relTime(x.ts)} · ${new Date(x.ts).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })} · ${lines(x.code)} línea${lines(x.code) === 1 ? "" : "s"}`),
          h("code", { class: "ap-item-code" }, preview(x.code))),
        h("span", { class: "ap-item-acts" }, actBtn("saveRecent", String(x.i), "save", "Guardar como Saved Script"))));
    $("#drawerFoot").replaceChildren(
      h("span", { class: "muted" }, `Últimas ${Scripts.MAX_HISTORY} ejecuciones, sin duplicados.`),
      h("span", { class: "spacer" }),
      ...(state.history.length ? [h("button", { class: "btn btn-sm", type: "button", "data-act": "clearRecent" }, "Borrar recientes")] : []));
  }

  if (!items.length) {
    items = [h("div", { class: "empty-state ap-empty" },
      q ? `Nada coincide con "${searchEl.value.trim()}".` :
      saved ? `Todavía no hay scripts guardados. Escribe código y pulsa Guardar (${MOD}+S).` :
      "Aún no has ejecutado ningún script.")];
  }
  listEl.replaceChildren(...items);
  Icons.hydrate(listEl);
  Icons.hydrate($("#drawerFoot"));
}

function bindScripts() {
  $("#scriptsBtn").addEventListener("click", () => openDrawer());
  $("#saveBtn").addEventListener("click", save);
  $("#saveAsBtn").addEventListener("click", saveAs);
  $("#drawerClose").addEventListener("click", () => drawer.close());
  drawer.addEventListener("click", (e) => e.target === drawer && drawer.close());
  drawer.addEventListener("close", () => {
    state.armed = null;
    clearTimeout(state.armTimer);
  });
  $("#tabSaved").addEventListener("click", () => {
    state.tab = "saved";
    renderDrawer();
  });
  $("#tabRecent").addEventListener("click", () => {
    state.tab = "recent";
    renderDrawer();
  });
  searchEl.addEventListener("input", debounce(renderDrawer, 80));
  searchEl.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      listEl.querySelector(".ap-item-main")?.focus();
    } else if (e.key === "Enter") {
      e.preventDefault();
      listEl.querySelector(".ap-item-main")?.click();
    }
  });
  listEl.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const mains = [...listEl.querySelectorAll(".ap-item-main")];
    const i = mains.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === "ArrowUp" && i === 0) searchEl.focus();
    else mains[Math.min(mains.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))].focus();
  });

  const onAct = (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const { act, id } = btn.dataset;
    if (act === "load") {
      const s = state.scripts.find((x) => x.id === id);
      if (s) loadIntoEditor(s.code, s.id, `"${s.name}"`);
    } else if (act === "rename") openSaveDialog({ mode: "rename", id });
    else if (act === "duplicate") duplicate(id);
    else if (act === "delete") remove(id, btn);
    else if (act === "loadRecent") {
      const x = state.history[Number(id)];
      if (x) loadIntoEditor(x.code, null, "Script reciente");
    } else if (act === "saveRecent") {
      const x = state.history[Number(id)];
      if (x) openSaveDialog({ mode: "recent", code: x.code });
    } else if (act === "clearRecent") {
      if (!confirm("¿Borrar la lista de ejecuciones recientes? Los Saved Scripts no se tocan.")) return;
      Scripts.clearHistory().then(() => {
        state.history = [];
        renderDrawer();
        toast("Recientes borrados", "info", 1600);
      });
    }
  };
  listEl.addEventListener("click", onAct);
  $("#drawerFoot").addEventListener("click", onAct);

  $("#saveForm").addEventListener("submit", (e) => {
    e.preventDefault();
    submitSaveDialog();
  });
  $("#saveDialogCancel").addEventListener("click", () => saveDialog.close());
  $("#saveDialogClose").addEventListener("click", () => saveDialog.close());
  saveDialog.addEventListener("close", () => {
    state.dialog = null;
    if (drawer.open) searchEl.focus();
    else editor.focus();
  });

  // Ctrl/Cmd+S guardar · Ctrl/Cmd+Shift+S guardar como · Ctrl/Cmd+O panel de scripts.
  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "s") {
      e.preventDefault(); // evita el diálogo "Guardar página" del navegador
      if (saveDialog.open) return;
      if (e.shiftKey) saveAs();
      else save();
    } else if (key === "o" && !e.shiftKey) {
      e.preventDefault();
      if (!saveDialog.open) openDrawer();
    }
  });

  // Cambios desde otra pestaña de Apex o desde Options (importación).
  Compat.api.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "local") return;
    if (changes[Scripts.SCRIPTS_KEY]) {
      state.scripts = await Scripts.loadScripts();
      renderScriptState();
      if (drawer.open) renderDrawer();
    }
    if (changes[Scripts.HISTORY_KEY]) {
      state.history = await Scripts.loadHistory();
      if (drawer.open) renderDrawer();
    }
  });
}

// ======================= Ejecución =======================
async function remember(code) {
  try {
    state.history = await Scripts.addHistory(code);
    if (drawer.open) renderDrawer();
  } catch (e) {
    toast(`La ejecución no se guardó en recientes. ${e.message}`, "error");
  }
}

// Fallos de la API SOAP que garantizan que el código NO llegó a ejecutarse.
const SOAP_REJECTED = ["API_DISABLED", "API_DISABLED_FOR_ORG", "API_CURRENTLY_DISABLED", "FUNCTIONALITY_NOT_ENABLED", "UNSUPPORTED_API_VERSION", "INSUFFICIENT_ACCESS"];
const notExecuted = (e) =>
  e instanceof SFError && !e.unknown && (SOAP_REJECTED.some((c) => e.hasCode(c)) || [403, 404, 405].includes(e.status));

/** Retira el resultado anterior: si esta ejecución falla, su log no debe parecer el actual. */
function clearResult() {
  hideError(errorEl);
  $("#execBadge").hidden = true;
  $("#meta").textContent = "";
  $("#limits").hidden = true;
  $("#log").replaceChildren();
  state.log = "";
  state.parsed = null;
  renderFilters();
  renderLog();
}

async function run() {
  if (state.running || !host) return;
  const code = editor.value;
  if (!code.trim()) return toast("Escribe código Apex", "error");
  state.running = true;
  runBtn.disabled = true;
  const release = () => {
    state.running = false;
    runBtn.disabled = false;
  };
  if (!sf) {
    clearResult();
    setBadge($("#compileBadge"), "info", "Conectando…");
    if (!(await connect())) return release();
  }
  if (!(await confirmInProduction(`Vas a ejecutar Apex anónimo en ${sf.apiHost}. El código puede crear, modificar o borrar datos.`))) {
    toast("Ejecución cancelada", "info");
    return release();
  }
  clearResult();
  setBadge($("#compileBadge"), "info", "Ejecutando…");
  remember(code);

  const t0 = performance.now();
  let result;
  let note = "";
  try {
    result = await sf.executeAnonymous(code, { logLevel: $("#logLevel").value });
  } catch (e) {
    // Alternativa: Tooling REST (sin log en la respuesta) + último log del usuario si hay Trace Flag.
    // Sólo si SOAP rechazó la petición sin ejecutarla: repetirla tras un corte ejecutaría el código dos veces.
    try {
      if (!notExecuted(e)) throw e;
      result = await executeViaTooling(code);
      note = result.log
        ? "Log obtenido de ApexLog (la API SOAP no estaba disponible)."
        : "La API SOAP no está disponible: sin log. Activa un Trace Flag en Debug Logs para capturarlo.";
    } catch (e2) {
      state.running = false;
      runBtn.disabled = false;
      setBadge($("#compileBadge"), "error", "Error");
      const message = e2 === e ? e.message : `${e.message}\n${e2.message}`;
      showError(errorEl, message);
      notifyDesktop({ event: "apex", ok: false, ms: performance.now() - t0, title: "✕ Apex anónimo: fallo de la API", message: message.split("\n")[0], context: sf.apiHost });
      return;
    }
  }
  const ms = performance.now() - t0;
  state.running = false;
  runBtn.disabled = false;
  showResult(result, ms, note);
  notifyApex(result, ms);
}

/** Aviso de escritorio al terminar (según Options › Notificaciones). */
function notifyApex(r, ms) {
  const ok = r.compiled && r.success;
  const n = state.parsed?.debugs.length || 0;
  notifyDesktop({
    event: "apex",
    ok,
    ms,
    title: ok ? "✓ Apex anónimo ejecutado" : r.compiled ? "✕ Apex anónimo: excepción" : "✕ Apex anónimo: error de compilación",
    message: ok
      ? `${n ? `${n} línea${n === 1 ? "" : "s"} USER_DEBUG` : "Sin salida USER_DEBUG"} · ${fmtDuration(ms)}`
      : (r.compiled ? r.exceptionMessage : `Línea ${r.line}: ${r.compileProblem}`).split("\n")[0],
    context: sf.apiHost,
  });
}

async function executeViaTooling(code) {
  const started = new Date(Date.now() - 2000).toISOString();
  const r = await sf.request(`/tooling/executeAnonymous/?anonymousBody=${encodeURIComponent(code)}`);
  let log = "";
  if (r.compiled) {
    try {
      const me = await sf.userInfo();
      const res = await sf.queryPage(
        `SELECT Id FROM ApexLog WHERE LogUserId = ${soqlString(me.userId)} AND StartTime >= ${started.replace(/\.\d+Z$/, "Z")} ORDER BY StartTime DESC LIMIT 1`,
        { tooling: true }
      );
      if (res.records[0]) log = await sf.apexLogBody(res.records[0].Id);
    } catch {
      /* sin acceso a ApexLog */
    }
  }
  return {
    compiled: r.compiled,
    success: r.success,
    compileProblem: r.compileProblem || "",
    exceptionMessage: r.exceptionMessage || "",
    exceptionStackTrace: r.exceptionStackTrace || "",
    line: r.line ?? -1,
    column: r.column ?? -1,
    log: typeof log === "string" ? log : "",
  };
}

function showResult(r, ms, note) {
  $("#meta").textContent = `${(ms / 1000).toFixed(2)} s${note ? " · " + note : ""}`;
  if (!r.compiled) {
    setBadge($("#compileBadge"), "error", "Error de compilación");
    $("#execBadge").hidden = true;
    showError(errorEl, `Línea ${r.line}, columna ${r.column}: ${r.compileProblem}`);
    goToLine(r.line, r.column);
  } else {
    setBadge($("#compileBadge"), "success", "Compilado");
    $("#execBadge").hidden = false;
    if (r.success) {
      setBadge($("#execBadge"), "success", "Ejecutado");
    } else {
      setBadge($("#execBadge"), "error", "Excepción");
      showError(errorEl, [r.exceptionMessage, r.exceptionStackTrace].filter(Boolean).join("\n\n"));
      const m = /line (\d+), column (\d+)/.exec(r.exceptionStackTrace || "");
      if (m) goToLine(Number(m[1]), Number(m[2]));
    }
  }
  state.log = r.log || "";
  state.parsed = parseLog(state.log);
  state.filter = state.parsed.debugs.length ? "debug" : state.parsed.errors.length ? "errors" : "all";
  renderFilters();
  renderLog();
  const lim = $("#limits");
  lim.hidden = !state.parsed.limits.length;
  if (state.parsed.limits.length) renderLimitMeters(lim, state.parsed.limits);
  const n = state.parsed.debugs.length;
  if (r.compiled && r.success) toast(n ? `${n} línea${n === 1 ? "" : "s"} USER_DEBUG` : "Ejecutado sin salida USER_DEBUG", "success", 1800);
}

function goToLine(line, column) {
  if (!(line > 0)) return;
  const all = editor.value.split("\n");
  const start = all.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
  const end = start + (all[line - 1]?.length ?? 0);
  editor.focus();
  editor.setSelectionRange(Math.min(end, start + Math.max(0, column - 1)), end);
  editor.dispatchEvent(new Event("select"));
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
  $("#logBar").hidden = !p || !state.log;
  $("#empty").hidden = !!p;
  if (!p) return;
  if (!state.log) {
    $("#log").replaceChildren(h("div", { class: "empty-state" }, "No se recibió log de depuración."));
    return;
  }
  const n = renderLogEntries($("#log"), p, { filter: state.filter, query: $("#logSearch").value });
  $("#logCount").textContent = `${n.toLocaleString()} de ${p.entries.length.toLocaleString()} líneas`;
}

init();
