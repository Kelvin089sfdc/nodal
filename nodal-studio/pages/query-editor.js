// Nodal Studio · Data Export (Query Editor)
// Vista única: consulta en curso persistida, editor con resaltado y autocompletado,
// precarga inteligente de SOQL (registro / List View / objeto), Saved Queries con
// tags, historial, Tooling API / Query All / Bulk API 2.0, progreso con Cancelar y
// resultados con ordenación, filtro, edición masiva, Copy IDs y exportación.
import { SalesforceAPI, soqlString } from "../lib/salesforce-api.js";
import { $, h, getParams, debounce, toast, setBadge, showError, hideError, flashDone, initTopbar, loadOrgInfo } from "../lib/ui.js";
import { fmtDuration } from "../lib/notify.js";
import { highlight, formatSoql, suggest, tokenContext, mainObject, isAggregate, bulkCheck, compoundFields } from "../lib/soql.js";
import { abortError, isAbort, persist } from "../lib/retry.js";
import { JobProgress } from "../lib/job-progress.js";
import * as Store from "../lib/query-store.js";
import { readValue, setValues } from "../lib/storage-safe.js";
import { ResultsTable } from "./query-results.js";
import { enhanceSelect } from "../lib/select-menu.js";
import { announceFinish } from "../lib/finish-alert.js";
import { prepareAudio } from "../lib/sound.js";
import { bindSoundButton } from "../lib/sound-panel.js";
import { bindPopover } from "../lib/popover.js";
import { createPageDates, datesPanel, describeDates } from "../lib/date-prefs.js";
import { claimNotice, rememberJob } from "../lib/job-store.js";
import { PartsList, pageRecords } from "../lib/split-download.js";

const Icons = globalThis.NodalIcons;
Icons.hydrate();

const TAB_KEY = "nodal.qe.tab"; // sessionStorage: consulta en curso de esta pestaña del navegador
const DRAFT_KEY = "nodal.qe.current"; // storage.local: última consulta en curso (la ve una pestaña nueva)
const HISTORY_SHOWN = 60;
const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

const params = getParams();
const host = params.get("host");

const editor = $("#editor");
const hl = $("#highlight");
const mirror = $("#mirror");
const scroller = $("#editorScroll");
const acBox = $("#ac");
const searchEl = $("#search");
const searchDd = $("#searchDd");
const saveNameEl = $("#saveName");
const tagsEl = $("#tags");
const toolingEl = $("#tooling");
const queryAllEl = $("#queryAll");
const bulkEl = $("#bulk");
const runBtn = $("#runBtn");
const stopBtn = $("#stopBtn");
const jobBtn = $("#jobBtn");
const statusEl = $("#status");
const errorEl = $("#error");

let sf = null;
const state = {
  tags: [],               // tags de la consulta actual
  autoTag: null,          // objeto del FROM añadido automáticamente
  dismissed: new Set(),   // objetos cuyo auto-tag quitó el usuario
  saved: [],
  history: [],
  ddItems: [],            // entradas visibles en el desplegable (para el teclado)
  ddActive: -1,
  expanded: new Set(),
  editing: null,          // { kind, id, name, tags }
  ac: { items: [], active: 0, replaceStart: 0, replaceEnd: 0, seq: 0, open: false },
  abort: null,
};

const progress = new JobProgress($("#job"));
const dates = createPageDates(); // el formato elegido aquí no cambia el de Options
const results = new ResultsTable({
  dates,
  host,
  progress,
  parts: new PartsList($("#parts")),
  getApi: () => sf,
  onRerun: () => run(),
  els: {
    grid: $("#grid"),
    wrap: $("#tableWrap"),
    empty: $("#empty"),
    filter: $("#filter"),
    summary: $("#summary"),
    status: statusEl,
    error: errorEl,
    editHint: $("#editHint"),
    saveBar: $("#saveBar"),
    saveCount: $("#saveCount"),
    saveProgress: $("#saveProgress"),
    commit: $("#commitBtn"),
    discard: $("#discardBtn"),
    copyExcel: $("#copyExcel"),
    copyCsv: $("#copyCsv"),
    copyJson: $("#copyJson"),
    copyIds: $("#copyIds"),
    idFormat: $("#idFormat"),
    idColumn: $("#idColumn"),
    dlCsv: $("#dlCsv"),
    dlJson: $("#dlJson"),
    dlParts: $("#dlParts"),
    deleteBtn: $("#deleteBtn"),
    dialog: $("#jsonDialog"),
    dialogTitle: $("#jsonDialogTitle"),
    dialogBody: $("#jsonDialogBody"),
    dialogCopy: $("#jsonDialogCopy"),
    dialogClose: $("#jsonDialogClose"),
  },
});
// Copy IDs: formato y columna como menús estilizados (el <select> nativo sigue mandando).
enhanceSelect($("#idFormat"));
enhanceSelect($("#idColumn"));

// ======================= Inicio =======================
async function init() {
  initTopbar(host, "query-editor");
  bindEditor();
  bindSearch();
  bindTags();
  bindActions();
  bindOffer();
  bindResultsHeight();

  const data = await Store.loadAll();
  state.saved = data.saved;
  state.history = data.history;
  Store.onStoreChange(refreshStore);

  // Al recargar la página se conserva lo que se estaba editando en esta pestaña.
  const tabDraft = loadTabDraft();
  const restored = tabDraft?.from === location.search;
  applyDraft(tabDraft?.draft || (await loadDraft()));
  if (!restored) openFromParams();
  onEditorChange();
  renderTags();

  if (!host) {
    setBadge(statusEl, "error", "Sin org");
    showError(errorEl, "Abre esta página desde el panel lateral de Nodal Studio dentro de Salesforce.");
    return;
  }
  if (!(await connect())) return;
  editor.focus();
  editor.setSelectionRange(editor.value.length, editor.value.length);
  if (restored) return;
  if (params.get("autorun") === "1" && params.get("query")) run();
  else prepareOffer();
}

/** Abre la conexión con la org. Si falla lo explica y devuelve false: Run lo vuelve a intentar. */
async function connect() {
  try {
    sf = await SalesforceAPI.connect(host);
  } catch (e) {
    setBadge(statusEl, "error", "Sin sesión");
    showError(errorEl, e.message);
    return false;
  }
  hideError(errorEl);
  setBadge(statusEl, "neutral", "Listo");
  loadOrgInfo(sf);
  sf.describeGlobal(toolingEl.checked).catch(() => {}); // sólo alimenta el autocompletado
  return true;
}

// ======================= Alto de la tabla de resultados =======================
/**
 * La tabla se desplaza por dentro. Su alto máximo deja la tarjeta de resultados a la
 * medida de la ventana: al bajar la página, la cabecera fija (acciones, filtro y
 * contador) queda arriba, la fila de columnas justo debajo y los cambios pendientes, al pie.
 */
function bindResultsHeight() {
  const main = document.querySelector("main");
  const card = $(".results-card");
  const wrap = $("#tableWrap");
  const fit = () => {
    const cs = getComputedStyle(main);
    const others = card.offsetHeight - wrap.offsetHeight; // cabecera, error, márgenes y bordes
    const free = main.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - others;
    wrap.style.maxHeight = `${Math.max(240, Math.floor(free))}px`;
  };
  const ro = new ResizeObserver(() => requestAnimationFrame(fit));
  [main, $("#resHead"), $("#saveBar"), errorEl].forEach((el) => ro.observe(el));
  fit();
}

// ======================= Consulta actual (persistida) =======================
const DEFAULT_SOQL = "SELECT Id, Name FROM Account ORDER BY CreatedDate DESC LIMIT 200";

/** Normaliza un borrador leído de storage (de esta versión o de las anteriores). */
function cleanDraft(d) {
  if (!d || typeof d !== "object" || typeof d.soql !== "string") return null;
  const tooling = !!d.tooling;
  return {
    soql: d.soql,
    tooling,
    all: !!d.all && !tooling,
    bulk: !!d.bulk && !tooling,
    saveName: String(d.saveName ?? d.name ?? "").slice(0, 80),
    tags: Array.isArray(d.tags) ? Store.uniqueTags(d.tags) : [],
    autoTag: typeof d.autoTag === "string" ? d.autoTag : null,
    dismissed: Array.isArray(d.dismissed) ? d.dismissed.map(String) : [],
  };
}

/** Borrador de esta pestaña: { draft, from } o null. from es la dirección con la que se guardó. */
function loadTabDraft() {
  try {
    const raw = JSON.parse(sessionStorage.getItem(TAB_KEY) || "null");
    const draft = cleanDraft(raw);
    return draft && { draft, from: raw.from };
  } catch {
    return null;
  }
}

/** Última consulta en curso (o la última del historial, o la de ejemplo la primera vez). */
async function loadDraft() {
  const current = cleanDraft(await readValue(DRAFT_KEY).catch(() => null)); // sin storage: se sigue en memoria
  return current || cleanDraft(state.history[0]) || cleanDraft({ soql: DEFAULT_SOQL });
}

function applyDraft(d) {
  editor.value = d.soql;
  toolingEl.checked = d.tooling;
  queryAllEl.checked = d.all && !d.tooling;
  bulkEl.checked = d.bulk && !d.tooling;
  saveNameEl.value = d.saveName;
  state.tags = [...d.tags];
  state.autoTag = d.autoTag;
  state.dismissed = new Set(d.dismissed);
}

let draftDirty = false;
let draftErrorShown = false;

/** Guarda la consulta en curso en esta pestaña y, además, como la última usada. */
function flushDraft() {
  if (!draftDirty) return;
  draftDirty = false;
  const draft = {
    soql: editor.value,
    tooling: toolingEl.checked,
    all: queryAllEl.checked,
    bulk: bulkEl.checked,
    saveName: saveNameEl.value,
    tags: state.tags,
    autoTag: state.autoTag,
    dismissed: [...state.dismissed],
  };
  try {
    sessionStorage.setItem(TAB_KEY, JSON.stringify({ ...draft, from: location.search }));
  } catch {
    /* sessionStorage lleno: queda la copia de storage.local */
  }
  setValues({ [DRAFT_KEY]: draft }).catch((e) => {
    if (draftErrorShown) return;
    draftErrorShown = true;
    toast(`La consulta en curso no se está guardando. ${e.message}`, "error", 6000);
  });
}
const flushSoon = debounce(flushDraft, 350);
function saveDraft() {
  draftDirty = true;
  flushSoon();
}
window.addEventListener("pagehide", flushDraft);

/** ?query=… (desde Show All Data o Schema) sustituye la consulta en curso. */
function openFromParams() {
  const q = params.get("query");
  if (!q) return;
  editor.value = q;
  toolingEl.checked = params.get("tooling") === "1";
  queryAllEl.checked = params.get("all") === "1" && !toolingEl.checked;
  bulkEl.checked = false;
  saveNameEl.value = "";
  state.tags = [];
  state.autoTag = null;
  state.dismissed = new Set();
}

// ======================= Precarga inteligente de SOQL =======================
const offer = { soql: null, tooling: false, label: "" };

const COMMON_FIELDS = [
  "Name", "Subject", "CaseNumber", "Title", "FirstName", "LastName", "Email", "Phone", "Status", "StageName",
  "Amount", "CloseDate", "Type", "Industry", "Priority", "IsActive", "DeveloperName", "MasterLabel",
  "NamespacePrefix", "ApiVersion", "OwnerId", "RecordTypeId", "CreatedDate", "LastModifiedDate",
];

/** SELECT con Id, campo nombre y campos habituales existentes en el objeto. */
async function buildObjectSoql(object, tooling) {
  const d = await sf.describe(object, tooling);
  const names = new Map(d.fields.map((f) => [f.name.toLowerCase(), f.name]));
  const pick = ["Id"];
  const nameField = d.fields.find((f) => f.nameField)?.name;
  if (nameField) pick.push(nameField);
  for (const f of COMMON_FIELDS) {
    const real = names.get(f.toLowerCase());
    if (real && !pick.includes(real) && pick.length < 10) pick.push(real);
  }
  return { fields: pick, name: d.name, label: d.label, sortable: names.has("lastmodifieddate") };
}

async function listViewSoql(object, filter) {
  if (!filter || /^(recent|__recent)$/i.test(filter)) return null;
  let id = /^00B[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/.test(filter) ? filter : null;
  if (!id) {
    const res = await sf.queryPage(`SELECT Id FROM ListView WHERE SobjectType = ${soqlString(object)} AND DeveloperName = ${soqlString(filter)} LIMIT 1`);
    id = res.records?.[0]?.Id || null;
  }
  if (!id) return null;
  const d = await sf.request(`/sobjects/${encodeURIComponent(object)}/listviews/${id}/describe`);
  return d?.query ? { soql: d.query, label: d.label || filter } : null;
}

/** Al abrir desde un registro, una List View o un objeto, ofrece (o aplica con preload=1) su SOQL. */
async function prepareOffer() {
  const object = params.get("object");
  if (!object || params.get("query")) return;
  const tooling = params.get("tooling") === "1";
  const recordId = params.get("recordId");
  const listView = params.get("listView");
  try {
    const base = await buildObjectSoql(object, tooling);
    let soql;
    let label;
    if (recordId) {
      soql = `SELECT ${base.fields.join(", ")} FROM ${base.name} WHERE Id = ${soqlString(recordId)}`;
      label = `${base.label} · registro ${recordId}`;
    } else {
      let lv = null;
      if (listView != null && !tooling) lv = await listViewSoql(base.name, listView).catch(() => null);
      if (lv) {
        soql = lv.soql;
        label = `${base.label} · List View "${lv.label}"`;
      } else {
        soql = `SELECT ${base.fields.join(", ")} FROM ${base.name}${base.sortable ? " ORDER BY LastModifiedDate DESC" : ""} LIMIT 200`;
        label = base.label;
      }
    }
    // Una cláusula por línea (más legible que un campo por línea para una precarga).
    soql = soql.replace(/\s+(FROM|WHERE|GROUP BY|ORDER BY|LIMIT|OFFSET|USING SCOPE)\s+/gi, (m, kw) => `\n${kw.toUpperCase()} `).trim();
    Object.assign(offer, { soql, tooling, label });
    if (editor.value.trim() === soql && toolingEl.checked === tooling) return; // ya cargada
    if (params.get("preload") === "1" || !editor.value.trim()) {
      usePreload();
      return;
    }
    $("#offerText").replaceChildren("Precargar SOQL para ", h("b", {}, label), "?");
    $("#offerBar").hidden = false;
  } catch (e) {
    toast(`No se pudo preparar la SOQL de ${object}: ${e.message}`, "error");
  }
}

/** Sustituye la consulta en curso por la precargada (Ctrl+Z la recupera). */
function usePreload() {
  if (!offer.soql) return;
  if (results.hasEdits() && !confirm("Hay cambios sin guardar en los resultados. ¿Cargar otra consulta igualmente?")) return;
  replaceRange(offer.soql, 0, editor.value.length);
  toolingEl.checked = offer.tooling;
  queryAllEl.checked = false;
  bulkEl.checked = false;
  saveNameEl.value = "";
  state.tags = [];
  state.autoTag = null;
  state.dismissed = new Set();
  onEditorChange();
  renderTags();
  sf?.describeGlobal(toolingEl.checked).catch(() => {});
  $("#offerBar").hidden = true;
  toast(`SOQL de ${offer.label} cargada · ${IS_MAC ? "Cmd" : "Ctrl"}+Z deshace · ${IS_MAC ? "Cmd" : "Ctrl"}+Enter ejecuta`, "info", 2600);
}

function bindOffer() {
  $("#offerLoad").addEventListener("click", usePreload);
  $("#offerClose").addEventListener("click", () => ($("#offerBar").hidden = true));
}
async function refreshStore() {
  const data = await Store.loadAll();
  state.saved = data.saved;
  state.history = data.history;
  if (!searchDd.hidden && !state.editing) renderDropdown();
}

// ======================= Editor =======================
function onEditorChange() {
  $("#bulkBar").hidden = true;
  hl.innerHTML = highlight(editor.value);
  syncAutoTag();
  const obj = mainObject(editor.value);
  document.title = `${obj ? obj + " · " : ""}Data Export · Nodal Studio`;
  saveDraft();
}

function bindEditor() {
  editor.addEventListener("input", () => {
    onEditorChange();
    if (!suppressSuggest) scheduleSuggest(false);
  });
  editor.addEventListener("keydown", onEditorKey);
  editor.addEventListener("click", closeAc);
  editor.addEventListener("blur", () => setTimeout(() => {
    if (document.activeElement !== editor) closeAc();
  }, 120));
  scroller.addEventListener("scroll", () => state.ac.open && positionAc());

  for (const el of [toolingEl, bulkEl]) el.addEventListener("change", () => ($("#bulkBar").hidden = true));
  $("#bulkClose").addEventListener("click", () => ($("#bulkBar").hidden = true));
  toolingEl.addEventListener("change", () => {
    if (toolingEl.checked) queryAllEl.checked = bulkEl.checked = false;
    sf?.describeGlobal(toolingEl.checked).catch(() => {});
    saveDraft();
  });
  queryAllEl.addEventListener("change", () => {
    if (queryAllEl.checked) toolingEl.checked = false;
    saveDraft();
  });
  bulkEl.addEventListener("change", () => {
    if (bulkEl.checked) toolingEl.checked = false;
    saveDraft();
  });
}

function onEditorKey(e) {
  const ac = state.ac;
  if (ac.open && editor.value !== ac.text) closeAc();
  const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
  if (ac.open) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = ac.items.length;
      ac.active = (ac.active + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      renderAc();
      return;
    }
    if ((e.key === "Enter" || e.key === "Tab") && plain) {
      e.preventDefault();
      acceptAc(ac.items[ac.active]);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeAc();
      return;
    }
    if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      ac.active = Math.max(0, Math.min(ac.items.length - 1, ac.active + (e.key === "PageDown" ? 8 : -8)));
      renderAc();
      return;
    }
  }
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    run();
  } else if (e.ctrlKey && (e.code === "Space" || e.key === " ")) {
    e.preventDefault();
    scheduleSuggest(true);
  } else if (e.ctrlKey && e.shiftKey && e.code === "KeyF") {
    e.preventDefault();
    formatEditor();
  } else if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    replaceRange("  ", editor.selectionStart, editor.selectionEnd);
  } else if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") {
    closeAc();
  }
}

/** Sustituye texto conservando el historial de deshacer (Ctrl+Z). */
let suppressSuggest = false;
function replaceRange(text, start, end) {
  closeAc();
  editor.focus();
  editor.setSelectionRange(start, end);
  suppressSuggest = true;
  const ok = document.execCommand("insertText", false, text);
  suppressSuggest = false;
  if (!ok) {
    editor.setRangeText(text, start, end, "end");
    onEditorChange();
  }
}

function formatEditor() {
  const src = editor.value;
  if (!src.trim()) return;
  const out = formatSoql(src);
  if (out === src) return;
  replaceRange(out, 0, src.length);
  editor.setSelectionRange(out.length, out.length);
  toast("Consulta formateada", "info", 1400);
}

// ======================= Autocompletado =======================
let suggestTimer;
function scheduleSuggest(force) {
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(() => updateSuggest(force), force ? 0 : 90);
}

async function updateSuggest(force) {
  if (!sf) return;
  const pos = editor.selectionStart;
  if (pos !== editor.selectionEnd) return closeAc();
  const text = editor.value;
  const ctx = tokenContext(text, pos);
  const afterDot = ctx.token.endsWith(".");
  const lastPart = ctx.token.split(".").pop();
  if (!force && !afterDot && !lastPart && ctx.prevWord !== "FROM") return closeAc();

  const seq = ++state.ac.seq;
  let res;
  try {
    res = await suggest(text, pos, sf, { tooling: toolingEl.checked });
  } catch {
    return closeAc();
  }
  if (seq !== state.ac.seq || editor.value !== text || editor.selectionStart !== pos) return;
  if (!res.items.length) return closeAc();
  Object.assign(state.ac, { text, items: res.items, title: res.title, active: 0, replaceStart: res.replaceStart, replaceEnd: res.replaceEnd, open: true });
  renderAc();
  positionAc();
}

const KIND_LABEL = { object: "OBJ", child: "REL", field: "F", rel: "→", fn: "ƒ", kw: "KW" };

function renderAc() {
  const ac = state.ac;
  acBox.replaceChildren(
    h("div", { class: "qe-ac-title" }, ac.title, h("span", {}, `${ac.items.length}`)),
    ...ac.items.map((it, i) =>
      h("div", {
        class: `qe-ac-item${i === ac.active ? " active" : ""}`,
        role: "option",
        "aria-selected": i === ac.active ? "true" : "false",
        onmousedown: (e) => e.preventDefault(),
        onclick: () => acceptAc(it),
      },
      h("span", { class: `qe-ac-kind k-${it.kind}` }, KIND_LABEL[it.kind] || ""),
      h("span", { class: "qe-ac-value" }, it.value),
      h("span", { class: "qe-ac-detail" }, it.detail || ""))
    )
  );
  acBox.hidden = false;
  acBox.querySelector(".qe-ac-item.active")?.scrollIntoView({ block: "nearest" });
}

/** Coloca la lista de sugerencias bajo el cursor usando una capa espejo. */
function positionAc() {
  const pos = editor.selectionStart;
  mirror.textContent = editor.value.slice(0, pos);
  const mark = h("span", {}, "​");
  mirror.append(mark);
  const lineH = parseFloat(getComputedStyle(editor).lineHeight) || 20;
  const top = mark.offsetTop - scroller.scrollTop + lineH + 4;
  const wrapW = $("#editorWrap").clientWidth;
  const left = Math.max(0, Math.min(mark.offsetLeft - scroller.scrollLeft, wrapW - 420));
  acBox.style.top = `${top}px`;
  acBox.style.left = `${left}px`;
}

function acceptAc(item) {
  if (!item || editor.value !== state.ac.text) return closeAc();
  const { replaceStart, replaceEnd } = state.ac;
  closeAc();
  replaceRange(item.insert, replaceStart, replaceEnd);
  if (item.caretBack) {
    const p = editor.selectionStart - item.caretBack;
    editor.setSelectionRange(p, p);
  }
  if (item.reopen) scheduleSuggest(true);
}

function closeAc() {
  clearTimeout(suggestTimer);
  state.ac.open = false;
  state.ac.seq++;
  acBox.hidden = true;
}

// ======================= Tags de la consulta actual =======================
function syncAutoTag() {
  const obj = mainObject(editor.value);
  if ((obj || null)?.toLowerCase() === state.autoTag?.toLowerCase()) return;
  if (state.autoTag) state.tags = state.tags.filter((t) => t.toLowerCase() !== state.autoTag.toLowerCase());
  state.autoTag = obj;
  if (obj && !state.dismissed.has(obj.toLowerCase()) && !state.tags.some((t) => t.toLowerCase() === obj.toLowerCase())) {
    state.tags = [obj, ...state.tags];
  }
  renderTags();
}

/** Pills de tags: rojo para el objeto del FROM, azul para el resto. */
function tagPill(tag, { onRemove, onClick, object } = {}) {
  return h("span", {
    class: `tag${object ? " tag-object" : ""}${onClick ? " clickable" : ""}`,
    title: object ? `Objeto del FROM: ${tag}` : `Tag: ${tag}`,
    onclick: onClick ? (e) => { e.stopPropagation(); onClick(tag); } : null,
  },
  h("span", {}, tag),
  onRemove ? h("button", {
    class: "tag-x",
    type: "button",
    "aria-label": `Quitar tag ${tag}`,
    onclick: (e) => { e.stopPropagation(); onRemove(tag); },
  }, "×") : null);
}

function tagInput(onAdd, onBackspace) {
  const input = h("input", { class: "tag-input", type: "text", placeholder: "Add tag…", maxlength: 40, "aria-label": "Añadir tag" });
  const commit = () => {
    const parts = input.value.split(",").map(Store.cleanTag).filter(Boolean);
    input.value = "";
    if (parts.length) onAdd(parts);
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commit();
    } else if (e.key === "Backspace" && !input.value && onBackspace) {
      onBackspace();
    } else if (e.key === "Escape") {
      input.value = "";
      input.blur();
    }
  });
  input.addEventListener("blur", commit);
  input.addEventListener("click", (e) => e.stopPropagation());
  return input;
}

function renderTags(focusInput = false) {
  const obj = mainObject(editor.value)?.toLowerCase();
  const remove = (tag) => {
    if (tag.toLowerCase() === obj) state.dismissed.add(obj);
    state.tags = state.tags.filter((t) => t !== tag);
    renderTags();
    saveDraft();
  };
  const input = tagInput(
    (parts) => {
      parts.forEach((p) => p.toLowerCase() === obj && state.dismissed.delete(obj));
      state.tags = Store.uniqueTags([...state.tags, ...parts]);
      renderTags(true);
      saveDraft();
    },
    () => state.tags.length && remove(state.tags[state.tags.length - 1])
  );
  tagsEl.replaceChildren(
    h("span", { class: "qe-tags-label", "data-icon": "tag" }),
    ...state.tags.map((t) => tagPill(t, { onRemove: remove, object: t.toLowerCase() === obj })),
    input
  );
  Icons.hydrate(tagsEl);
  if (focusInput) input.focus();
}

function bindTags() {
  tagsEl.addEventListener("click", (e) => {
    if (e.target === tagsEl) tagsEl.querySelector(".tag-input")?.focus();
  });
}

// ======================= Buscar guardadas / historial =======================
function bindSearch() {
  searchEl.addEventListener("focus", openDropdown);
  searchEl.addEventListener("click", openDropdown);
  searchEl.addEventListener("input", () => {
    state.ddActive = -1;
    openDropdown();
  });
  searchEl.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openDropdown();
      const n = state.ddItems.length;
      if (!n) return;
      state.ddActive = (state.ddActive + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      highlightDd();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const entry = state.ddItems[state.ddActive] || (state.ddItems.length === 1 ? state.ddItems[0] : null);
      if (entry) loadEntry(entry);
    } else if (e.key === "Escape") {
      if (searchEl.value) searchEl.value = "";
      closeDropdown();
      editor.focus();
    }
  });
  document.addEventListener("mousedown", (e) => {
    if (!searchDd.hidden && !e.target.closest(".qe-search")) closeDropdown();
  });
}

function openDropdown() {
  if (searchDd.hidden) {
    searchDd.hidden = false;
    searchEl.setAttribute("aria-expanded", "true");
  }
  renderDropdown();
}

function closeDropdown() {
  state.editing = null;
  searchDd.hidden = true;
  searchEl.setAttribute("aria-expanded", "false");
}

function highlightDd() {
  searchDd.querySelectorAll(".dd-item").forEach((el, i) => el.classList.toggle("active", i === state.ddActive));
  searchDd.querySelectorAll(".dd-item")[state.ddActive]?.scrollIntoView({ block: "nearest" });
}

function renderDropdown() {
  const q = searchEl.value;
  const saved = Store.searchEntries(state.saved, q);
  const history = Store.searchEntries(state.history, q).slice(0, HISTORY_SHOWN);
  state.ddItems = [...saved.map((x) => ({ kind: "saved", entry: x })), ...history.map((x) => ({ kind: "history", entry: x }))];

  /** Cabecera de sección: ícono, título, contador ("3" o "3 de 10") y acción opcional. */
  const sectionHead = (icon, title, shown, total, action) =>
    h("div", { class: "dd-section qe-dd-head" },
      h("span", { class: "qe-dd-head-icon", "data-icon": icon }),
      h("span", {}, title),
      h("span", { class: "qe-dd-count" }, shown === total ? String(total) : `${shown} de ${total}`),
      h("span", { class: "spacer" }),
      action);

  const savedGroup = h("div", { class: "qe-dd-group", role: "group", "aria-label": "Guardadas" },
    sectionHead("save", "Guardadas", saved.length, state.saved.length),
    saved.length
      ? saved.map((x) => ddItem("saved", x))
      : h("div", { class: "dd-empty" }, state.saved.length ? "Ninguna guardada coincide." : "Aún no hay consultas guardadas. Escribe un nombre arriba a la derecha y pulsa el disquete."));

  const historyGroup = h("div", { class: "qe-dd-group", role: "group", "aria-label": "Historial" },
    sectionHead("clock", "Historial", history.length, state.history.length,
      state.history.length ? h("button", {
        class: "btn btn-ghost btn-sm danger qe-dd-clear",
        type: "button",
        "data-icon": "trash",
        onclick: async () => {
          if (!confirm("¿Borrar todo el historial de consultas? Las consultas guardadas no se tocan.")) return;
          await Store.clearHistory();
          state.history = [];
          renderDropdown();
          toast("Historial borrado");
        },
      }, "Borrar historial") : null),
    history.length
      ? history.map((x) => ddItem("history", x))
      : h("div", { class: "dd-empty" }, state.history.length ? "Nada en el historial coincide." : "El historial se llena al ejecutar consultas."));

  searchDd.replaceChildren(
    savedGroup,
    historyGroup,
    h("div", { class: "qe-dd-help" },
      h("span", {}, "Clic para cargar"),
      h("span", {}, h("b", {}, "#Account"), " filtra por tag"),
      h("span", {}, h("kbd", { class: "kbd" }, "↑↓"), " ", h("kbd", { class: "kbd" }, "Enter"), " navegar"))
  );
  Icons.hydrate(searchDd);
  if (state.ddActive >= 0) highlightDd();
}

function iconBtn(icon, label, onclick, extra = "") {
  return h("button", {
    class: `btn btn-ghost btn-icon btn-sm ${extra}`,
    type: "button",
    title: label,
    "aria-label": label,
    "data-icon": icon,
    onclick: (e) => {
      e.stopPropagation();
      onclick(e);
    },
  });
}

function ddItem(kind, x) {
  const key = `${kind}:${x.id}`;
  const editing = state.editing && state.editing.key === key ? state.editing : null;
  const expanded = state.expanded.has(key);
  const obj = mainObject(x.soql)?.toLowerCase();

  const titleEl = editing
    ? h("input", {
        class: "qe-dd-name",
        type: "text",
        value: editing.name,
        maxlength: 80,
        placeholder: kind === "history" ? "Nombre para guardarla…" : "Nombre",
        oninput: (e) => (editing.name = e.target.value),
        onclick: (e) => e.stopPropagation(),
        onkeydown: (e) => {
          e.stopPropagation();
          if (e.key === "Enter") commitEdit();
          if (e.key === "Escape") cancelEdit();
        },
      })
    : kind === "saved"
      ? h("span", { class: "dd-title", title: x.name }, x.name)
      : h("span", { class: "dd-title soql code", title: x.soql });
  if (!editing && kind === "history") titleEl.innerHTML = highlight(x.soql.replace(/\s+/g, " ").trim());

  // Segunda línea: la SOQL (guardadas) o cuándo se ejecutó (historial).
  const sub = editing ? null
    : kind === "saved"
      ? h("span", { class: "qe-q-sub", title: x.soql }, x.soql.replace(/\s+/g, " ").trim())
      : h("span", { class: "qe-q-sub" }, relTime(x.ts));
  const flag = (text, title) => h("span", { class: "qe-q-flag", title }, text);
  const flags = x.tooling
    ? [flag("Tooling", "Consulta de Tooling API")]
    : [
        x.all ? flag("Query All", "Incluye registros eliminados y archivados") : null,
        x.bulk ? flag("Bulk", "Consulta con Bulk API 2.0") : null,
      ];

  const actions = editing
    ? h("div", { class: "dd-actions", style: "opacity:1" },
        iconBtn("check", kind === "history" ? "Guardar" : "Aplicar cambios", commitEdit),
        iconBtn("x", "Cancelar", cancelEdit))
    : h("div", { class: "dd-actions" },
        iconBtn("edit", kind === "saved" ? "Renombrar y editar tags" : "Guardar con nombre / editar tags", () => startEdit(kind, x)),
        iconBtn(expanded ? "chevronUp" : "chevronDown", expanded ? "Contraer" : "Ver la consulta completa", () => {
          expanded ? state.expanded.delete(key) : state.expanded.add(key);
          renderDropdown();
        }),
        iconBtn("trash", kind === "saved" ? "Eliminar consulta guardada" : "Quitar del historial", async () => {
          if (kind === "saved" && !confirm(`¿Eliminar la consulta guardada "${x.name}"?`)) return;
          await Store.removeEntry(kind, x.id);
          if (kind === "saved") state.saved = state.saved.filter((y) => y.id !== x.id);
          else state.history = state.history.filter((y) => y.id !== x.id);
          renderDropdown();
          toast(kind === "saved" ? "Consulta eliminada" : "Quitada del historial");
        }, "danger"));

  const tags = editing ? editing.tags : x.tags || [];
  // En lectura los tags van en línea, a la derecha (máx. 2 + "+N"); al editar, en su propia fila.
  const INLINE_TAGS = 2;
  const ordered = editing ? tags : [...tags].sort((a, b) => (b.toLowerCase() === obj) - (a.toLowerCase() === obj));
  const extra = editing ? [] : ordered.slice(INLINE_TAGS);
  const tagRow = h("div", { class: editing ? "tags qe-q-tagedit" : "tags qe-q-tags" },
    (editing ? ordered : ordered.slice(0, INLINE_TAGS)).map((t) => tagPill(t, {
      object: t.toLowerCase() === obj,
      onRemove: editing ? (tag) => {
        editing.tags = editing.tags.filter((y) => y !== tag);
        renderDropdown();
      } : null,
      onClick: editing ? null : (tag) => {
        searchEl.value = `#${tag}`;
        state.ddActive = -1;
        renderDropdown();
      },
    })),
    editing ? tagInput((parts) => {
      editing.tags = Store.uniqueTags([...editing.tags, ...parts]);
      renderDropdown();
      searchDd.querySelector(`[data-key="${CSS.escape(key)}"] .tag-input`)?.focus();
    }) : null,
    extra.length ? h("span", {
      class: "tag qe-q-more",
      title: extra.join(", "),
      onclick: (e) => e.stopPropagation(),
    }, `+${extra.length}`) : null);

  const item = h("div", {
    class: `dd-item qe-q qe-q-${kind}${editing ? " editing" : ""}`,
    role: "option",
    "data-key": key,
    onclick: () => !editing && loadEntry({ kind, entry: x }),
  },
  h("div", { class: "dd-row" },
    h("span", { class: "qe-q-icon", "data-icon": kind === "saved" ? "save" : "clock" }),
    h("div", { class: "qe-q-main" }, titleEl, sub),
    !editing && tags.length ? tagRow : null,
    flags,
    actions),
  editing ? tagRow : null,
  expanded ? h("pre", { class: "dd-preview code" }) : null);
  if (expanded) item.querySelector(".dd-preview").innerHTML = highlight(formatSoql(x.soql));
  if (editing) queueMicrotask(() => item.querySelector(".qe-dd-name")?.focus());
  return item;
}

function startEdit(kind, x) {
  state.editing = { key: `${kind}:${x.id}`, kind, id: x.id, name: kind === "saved" ? x.name : "", tags: [...(x.tags || [])], soql: x.soql, tooling: x.tooling, all: x.all, bulk: x.bulk };
  renderDropdown();
}

function cancelEdit() {
  state.editing = null;
  renderDropdown();
  searchEl.focus();
}

async function commitEdit() {
  const ed = state.editing;
  if (!ed) return;
  const name = ed.name.trim();
  if (ed.kind === "saved") {
    if (!name) return toast("El nombre no puede estar vacío", "error");
    const clash = state.saved.find((x) => x.id !== ed.id && x.name.toLowerCase() === name.toLowerCase());
    if (clash) return toast(`Ya existe una consulta llamada "${clash.name}"`, "error");
    await Store.updateEntry("saved", ed.id, { name, tags: ed.tags });
    toast("Consulta actualizada");
  } else if (name) {
    const { replaced } = await Store.saveQuery({ name, soql: ed.soql, tooling: ed.tooling, all: ed.all, bulk: ed.bulk, tags: ed.tags });
    await Store.updateEntry("history", ed.id, { tags: ed.tags });
    toast(replaced ? `"${name}" sobrescrita` : `Guardada como "${name}"`);
  } else {
    await Store.updateEntry("history", ed.id, { tags: ed.tags });
    toast("Tags actualizados");
  }
  state.editing = null;
  await refreshStore();
  renderDropdown();
}

function loadEntry({ kind, entry }) {
  if (results.hasEdits() && !confirm("Hay cambios sin guardar en los resultados. ¿Cargar otra consulta igualmente?")) return;
  replaceRange(entry.soql, 0, editor.value.length);
  toolingEl.checked = !!entry.tooling;
  queryAllEl.checked = !!entry.all && !entry.tooling;
  bulkEl.checked = !!entry.bulk && !entry.tooling;
  saveNameEl.value = kind === "saved" ? entry.name : "";
  const obj = mainObject(entry.soql);
  state.autoTag = obj;
  state.tags = Store.uniqueTags(entry.tags || []);
  state.dismissed = new Set(obj && !state.tags.some((t) => t.toLowerCase() === obj.toLowerCase()) ? [obj.toLowerCase()] : []);
  renderTags();
  onEditorChange();
  closeDropdown();
  searchEl.value = "";
  editor.focus();
  sf?.describeGlobal(toolingEl.checked).catch(() => {});
  toast(kind === "saved" ? `Cargada: ${entry.name}` : "Consulta del historial cargada", "info", 1500);
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
function relTime(ts) {
  const s = (ts - Date.now()) / 1000;
  const units = [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]];
  for (const [u, sec] of units) if (Math.abs(s) >= sec) return rtf.format(Math.round(s / sec), u);
  return rtf.format(0, "minute");
}

// ======================= Guardar / ejecutar =======================
async function saveCurrent() {
  const soql = editor.value.trim();
  if (!soql) return toast("La consulta está vacía", "error");
  const name = saveNameEl.value.trim();
  if (!name) {
    saveNameEl.focus();
    return toast("Escribe un nombre para guardar la consulta", "error");
  }
  const { replaced } = await Store.saveQuery({ name, soql, tooling: toolingEl.checked, all: queryAllEl.checked, bulk: bulkEl.checked, tags: state.tags });
  await refreshStore();
  flashDone($("#saveBtn"), "Guardada");
  toast(replaced ? `"${name}" actualizada` : `"${name}" guardada`);
  saveDraft();
}

function bindActions() {
  runBtn.addEventListener("click", run);
  jobBtn.addEventListener("click", sendToJobs);
  stopBtn.addEventListener("click", cancelRun);
  $("#formatBtn").addEventListener("click", formatEditor);
  $("#saveBtn").addEventListener("click", saveCurrent);
  saveNameEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      saveCurrent();
    }
  });
  saveNameEl.addEventListener("input", saveDraft);
  const help = $("#helpDialog");
  document.querySelectorAll("[data-mod]").forEach((el) => (el.textContent = IS_MAC ? "Cmd" : "Ctrl"));
  $("#helpBtn").addEventListener("click", () => help.showModal());
  $("#helpClose").addEventListener("click", () => help.close());
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyS") {
      e.preventDefault();
      saveCurrent();
    } else if (e.key === "Escape" && state.abort && !document.querySelector("dialog[open]")) cancelRun();
  });
  window.addEventListener("beforeunload", (e) => {
    if (results.hasEdits() || results.deleting || results.saving || state.bulkJob) e.preventDefault();
  });
}

let connecting = false;

/** Detiene la consulta en curso; en Bulk API 2.0 también se aborta el job en Salesforce. */
function cancelRun() {
  if (!state.abort || state.abort.signal.aborted) return;
  stopBtn.disabled = true;
  progress.cancelling(state.bulkJob ? "Abortando el job en Salesforce…" : "Cancelando…");
  state.abort.abort();
}

const SUGGEST_BULK_FROM = 200_000; // desde aquí se sugiere Bulk en lugar de REST

/** Consulta con Bulk API 2.0: crea el job, espera a que termine y descarga los resultados por lotes. */
async function runBulk(soql, { all, columns, signal }) {
  progress.update({ step: "Creando el job de Bulk API 2.0…" });
  const { id } = await sf.bulkQueryCreate(soql, { all }); // sin signal: hay que conocer el Id para poder abortarlo
  state.bulkJob = id;
  keepJob({ id, soql, all, columns }); // si se cierra la pestaña, se puede retomar en Jobs
  const onRetry = (e) => progress.update({ note: `Job ${id} · sin respuesta de Salesforce, reintentando… (${e.message.split("\n")[0]})` });
  const note = `Job ${id}`;
  let running = true;
  try {
    if (signal.aborted) throw abortError();
    progress.update({ step: "En cola en Salesforce…", note });
    const info = await sf.bulkQueryWait(id, {
      signal,
      onRetry,
      onInfo: (i) => progress.update({ step: i.state === "InProgress" ? "Salesforce está procesando la consulta…" : "En cola en Salesforce…", done: Number(i.numberRecordsProcessed) || 0, note }),
    });
    running = false;
    claimNotice(id).catch(() => {}); // el aviso lo da esta página
    if (info.state !== "JobComplete") throw new Error(`${info.errorMessage || "Salesforce detuvo la consulta."}\n\nJob ${id} · ${info.state}`);
    const total = Number(info.numberRecordsProcessed) || 0;
    const maxRecords = pageRecords(columns);
    const batches = Math.max(1, Math.ceil(total / maxRecords));
    let locator = null;
    let batch = 0;
    let received = 0;
    let saving = Promise.resolve();
    progress.update({ step: "Descargando los resultados…", done: 0, total, batch: 0, batches });
    do {
      const page = await persist(() => sf.bulkQueryResults(id, { locator, maxRecords, signal }), { signal, onRetry });
      await saving; // un lote guardándose mientras se descarga el siguiente, nunca más
      received += page.records;
      saving = results.appendCsv(page.buffer, total);
      saving.catch(() => {}); // el fallo se recoge en el siguiente await
      locator = page.locator;
      progress.update({ done: received, batch: ++batch, note });
      setBadge(statusEl, "info", `Cargados ${received.toLocaleString()} de ${total.toLocaleString()}…`);
    } while (locator);
    await saving;
    if (results.count !== total) {
      showError(errorEl, `Salesforce informó de ${total.toLocaleString()} registros y se recibieron ${results.count.toLocaleString()}. Vuelve a ejecutar la consulta antes de dar el resultado por completo. Job ${id}.`);
    }
  } catch (e) {
    if (running && isAbort(e)) {
      await sf.bulkQueryAbort(id).then(
        () => toast(`Job ${id} abortado en Salesforce`, "info"),
        (err) => toast(`No se pudo abortar el job ${id}: ${err.message}`, "error", 6000)
      );
    } else if (e.unknown) {
      e.message = `Se perdió el contacto con el job ${id}, que puede seguir en Salesforce: míralo en Jobs.\n${e.message}`;
    }
    throw e;
  } finally {
    state.bulkJob = null;
  }
}

/** Guarda el job para poder retomarlo desde Jobs. */
const keepJob = ({ id, soql, all, columns }) =>
  rememberJob({ id, orgId: sf.orgId, object: mainObject(soql), operation: all ? "queryAll" : "query", soql, columns })
    .catch((e) => toast(`El job ${id} se creó, pero no se pudo guardar en Jobs. ${e.message}`, "error", 6000));

/**
 * Bulk API 2.0 no admite direcciones, geolocalizaciones ni FIELDS(). Si la consulta los pide, lo
 * explica antes de crear el job, ofrece cambiarlos por sus campos y devuelve true.
 * again: qué hacer con la consulta ya cambiada.
 */
async function warnCompound(soql, label, again) {
  $("#bulkBar").hidden = true;
  const found = await compoundFields(soql, (name) => sf.describe(name));
  if (!found) return false;
  const { names } = found;
  const list = names.length > 4 ? `${names.slice(0, 4).join(", ")} y ${names.length - 4} más` : names.join(", ");
  if (!found.soql) {
    showError(errorEl, `Bulk API 2.0 no admite ${list}. Escribe en su lugar los campos uno a uno, o desactiva Bulk API 2.0 y pulsa Run.`);
    return true;
  }
  if (editor.value.trim() !== soql) return true; // se cambió la consulta mientras se comprobaba
  $("#bulkText").textContent = `Bulk API 2.0 no admite ${list}. Se pueden pedir sus campos por separado.`;
  const fix = $("#bulkFix");
  fix.textContent = label;
  fix.title = found.soql;
  fix.onclick = () => {
    replaceRange(found.soql, 0, editor.value.length);
    again();
  };
  $("#bulkBar").hidden = false;
  return true;
}

let sending = false;
const END_TEXT = { JobComplete: "completado, listo para descargar", Failed: "falló", Aborted: "abortado" };

/**
 * Lanza la consulta como query job de Bulk API 2.0 y no espera por él: se sigue y se descarga
 * desde Jobs, aunque se cierre esta pestaña. Mientras siga abierta, también avisa al terminar.
 */
async function sendToJobs() {
  if (sending || !host) return;
  const soql = editor.value.trim();
  if (!soql) return toast("La consulta está vacía", "error");
  const { problem, columns } = toolingEl.checked ? { problem: "Bulk API 2.0 no admite la Tooling API. Desactiva Tooling para enviar la consulta a Jobs." } : bulkCheck(soql);
  hideError(errorEl);
  if (problem) return showError(errorEl, problem);
  sending = jobBtn.disabled = true;
  prepareAudio();
  try {
    const all = queryAllEl.checked;
    if (!sf && !(await connect())) return;
    if (await warnCompound(soql, "Cambiar y enviar", sendToJobs)) return;
    const { id } = await sf.bulkQueryCreate(soql, { all });
    await keepJob({ id, soql, all, columns });
    Store.addHistory({ soql, tooling: false, all, bulk: true }).then(refreshStore).catch((e) => toast(`La consulta no se guardó en el historial. ${e.message}`, "error"));
    showJobNote(id, soql);
    followJob(id, soql);
  } catch (e) {
    showError(errorEl, e.message);
  } finally {
    sending = jobBtn.disabled = false;
  }
}

function showJobNote(id, soql) {
  const note = $("#jobNote");
  note.dataset.job = id;
  note.replaceChildren(
    h("span", { "data-icon": "layers" }),
    h("span", { class: "notice-text" }, `Job ${id} (${mainObject(soql) || "SOQL"}) en marcha en Salesforce. Puedes cerrar esta pestaña.`),
    h("span", { class: "spacer" }),
    h("a", { class: "btn btn-sm btn-primary", href: `jobs.html?host=${encodeURIComponent(host)}&job=${id}`, target: "_blank" }, "Ver en Jobs"),
    h("button", { class: "btn btn-sm btn-ghost btn-icon", type: "button", "aria-label": "Descartar", "data-icon": "x", onclick: () => (note.hidden = true) })
  );
  Icons.hydrate(note);
  note.hidden = false;
}

/** Avisa cuando termina un job enviado a Jobs, salvo que ya lo haya hecho otra pestaña. */
async function followJob(id, soql) {
  const t0 = performance.now();
  try {
    const info = await sf.bulkQueryWait(id);
    const note = $("#jobNote");
    if (note.dataset.job === id) note.querySelector(".notice-text").textContent = `Job ${id} (${mainObject(soql) || "SOQL"}): ${END_TEXT[info.state] || info.state}.`;
    if (info.state === "Aborted" || !(await claimNotice(id))) return;
    const ok = info.state === "JobComplete";
    const count = Number(info.numberRecordsProcessed) || 0;
    const shown = await notifyFinish({ ok, count, ms: performance.now() - t0, soql, error: info.errorMessage, job: id });
    if (!shown) toast(ok ? `Job ${id} completado: ${count.toLocaleString()} registros listos en Jobs` : `El job ${id} falló: ${info.errorMessage || info.state}`, ok ? "success" : "error", 6000);
  } catch (e) {
    toast(`Se perdió el contacto con el job ${id}: síguelo en Jobs. ${e.message}`, "error", 6000);
  }
}

/** Consulta con REST o Tooling, siguiendo nextRecordsUrl. */
async function runRest(soql, { tooling, all, signal }) {
  let res = await sf.queryPage(soql, { tooling, all, signal });
  const size = res.records.length;
  const batches = size ? Math.ceil(res.totalSize / size) : 1;
  if (!res.done) progress.start("Descargando los resultados…", cancelRun);
  const tip = !tooling && res.totalSize >= SUGGEST_BULK_FROM && !bulkCheck(soql).problem ? "Con Bulk API 2.0 esta consulta gastaría muchas menos llamadas." : "";
  if (tip) progress.update({ note: tip });
  for (let batch = 1; ; batch++) {
    await results.append(res.records, res.totalSize, { signal });
    if (res.done || !res.nextRecordsUrl) return;
    progress.update({ done: results.count, total: res.totalSize, batch, batches });
    setBadge(statusEl, "info", `Cargados ${results.count.toLocaleString()} de ${res.totalSize.toLocaleString()}…`);
    const next = res.nextRecordsUrl;
    res = await persist(() => sf.queryMore(next, { signal }), {
      signal,
      giveUpMs: 5 * 60_000,
      onRetry: (e) => progress.update({ note: `Sin respuesta de Salesforce, reintentando… (${e.message.split("\n")[0]})` }),
    });
    progress.update({ note: tip });
  }
}

async function run() {
  if (state.abort || connecting || !host) return;
  if (results.saving || results.deleting) return toast("Espera a que termine la operación en curso con los registros", "info");
  const soql = editor.value.trim();
  if (!soql) return toast("La consulta está vacía", "error");
  if (!sf) {
    connecting = true;
    setBadge(statusEl, "info", "Conectando…");
    const ok = await connect();
    connecting = false;
    if (!ok) return;
  }
  closeAc();
  $("#offerBar").hidden = true;
  const tooling = toolingEl.checked;
  const all = queryAllEl.checked && !tooling;
  const bulk = bulkEl.checked && !tooling;
  const check = bulk ? bulkCheck(soql) : null;

  hideError(errorEl);
  if (check?.problem) {
    setBadge(statusEl, "error", "Error");
    return showError(errorEl, check.problem);
  }
  if (bulk) {
    connecting = true;
    try {
      if (await warnCompound(soql, "Cambiar y ejecutar", run)) return setBadge(statusEl, "neutral", "Consulta sin ejecutar");
    } finally {
      connecting = false;
    }
  }
  if (results.hasEdits() && !confirm("Hay cambios sin guardar en los resultados. ¿Ejecutar de nuevo y descartarlos?")) return;
  state.abort = new AbortController();
  const { signal } = state.abort;
  runBtn.disabled = true;
  stopBtn.hidden = false;
  stopBtn.disabled = false;
  setBadge(statusEl, "info", "Ejecutando…");
  Store.addHistory({ soql, tooling, all, bulk }).then(refreshStore).catch((e) => toast(`La consulta no se guardó en el historial. ${e.message}`, "error"));

  results.reset({ soql, tooling, bulk, sobject: mainObject(soql), aggregate: isAggregate(soql) });
  prepareAudio();
  const t0 = performance.now();
  try {
    if (bulk) {
      progress.start("Creando el job de Bulk API 2.0…", cancelRun);
      await runBulk(soql, { all, columns: check.columns, signal });
    } else await runRest(soql, { tooling, all, signal });
    results.finish(performance.now() - t0);
    notifyFinish({ ok: true, count: results.count, ms: performance.now() - t0, soql });
  } catch (e) {
    results.finish(performance.now() - t0, e.name === "AbortError" ? "aborted" : "error");
    if (e.name === "AbortError") {
      setBadge(statusEl, "neutral", `Detenido · ${results.count.toLocaleString()} filas`);
      toast("Consulta detenida", "info");
    } else {
      setBadge(statusEl, "error", "Error");
      showError(errorEl, e.message);
      notifyFinish({ ok: false, count: results.count, ms: performance.now() - t0, soql, error: e.message });
    }
  } finally {
    progress.stop();
    state.abort = null;
    runBtn.disabled = false;
    stopBtn.hidden = true;
  }
}

// ======================= Aviso al terminar =======================
/** Tarjeta, sonido y notificación del sistema (ver lib/finish-alert.js). job: Id si se envió a Jobs. */
function notifyFinish({ ok, count, ms, soql, error, job }) {
  return announceFinish({
    event: "export",
    ok,
    ms,
    title: job ? (ok ? "Job completado" : "El job falló") : ok ? "Consulta completada" : "La consulta falló",
    message: `${mainObject(soql) || "SOQL"} · ${ok
      ? `${count.toLocaleString()} registro${count === 1 ? "" : "s"}${job ? " para descargar en Jobs" : ""} en ${fmtDuration(ms)}`
      : `${String(error || "Error").split("\n")[0]} (tras ${fmtDuration(ms)})`}`,
    context: [job, sf?.apiHost].filter(Boolean).join(" · "),
    tabTitle: ok ? `(${count.toLocaleString()}) Query lista` : "Error en la query",
  });
}

// ======================= Fechas cortas =======================
/** Botón que activa el formato corto y menú para elegirlo, solo en esta página. La tabla lo sigue por su cuenta. */
function bindDates() {
  const btn = $("#datesBtn");
  const render = (p) => {
    btn.classList.toggle("active", p.short);
    btn.setAttribute("aria-pressed", String(p.short));
    btn.title = p.short ? `Fechas en ${describeDates(p)}. Clic para volver al ISO original.` : `Mostrar, copiar y descargar las fechas en ${describeDates({ ...p, short: true })}`;
  };
  btn.addEventListener("click", () => dates.set({ short: btn.getAttribute("aria-pressed") !== "true" }));
  bindPopover($("#datesMenu"), "Formato de las fechas", datesPanel(dates, "Solo cambia esta página: al volver a abrirla se usa el formato de Options."));
  dates.onChange(render);
  dates.get().then(render);
}

bindDates();
bindSoundButton($("#soundBtn"), host);
init();
