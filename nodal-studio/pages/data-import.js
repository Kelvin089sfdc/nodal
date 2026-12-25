// Nodal Studio · Data Import
// Insert / Update / Upsert (External Id) / Delete con REST (sObject Collections en paralelo),
// Tooling API (un registro por llamada) o Bulk API 2.0 (cargas sucesivas). El objeto se detecta
// con los datos (columna _ / attributes.type o prefijo del Id) y cada columna se mapea contra el
// describe. Las filas, pegadas o de un archivo, viven en un worker (lib/import-job.js): aquí
// sólo están las que se ven.
import { SalesforceAPI, isFatalApiError, isRecordId } from "../lib/salesforce-api.js";
import {
  $, h, getParams, debounce, toast, setBadge, showError, hideError, copyText, download,
  timestamp, initTopbar, loadOrgInfo, isProductionOrUnknown, productionWarning,
} from "../lib/ui.js";
import { fmtDuration } from "../lib/notify.js";
import { announceFinish } from "../lib/finish-alert.js";
import { prepareAudio } from "../lib/sound.js";
import { isAbort, persist, sleep } from "../lib/retry.js";
import { Dataset, RowPages } from "../lib/dataset.js";
import { VirtualTable } from "../lib/virtual-table.js";
import { JobProgress } from "../lib/job-progress.js";
import { STATUS } from "../lib/import-job.js";
import { NUMBER_TYPES, dateOrderOf, decimalOf } from "../lib/import-values.js";
import { readValue, setValues } from "../lib/storage-safe.js";
import { claimNotice } from "../lib/job-store.js";

const Icons = globalThis.NodalIcons;
Icons.hydrate();

// Salesforce admite unos 100 MB de texto por job: las cargas se quedan muy por debajo.
const BULK_CHUNK_BYTES = 50 * 1024 * 1024;
const BULK_CHUNK_ROWS = 200_000;
const UPLOAD_ATTEMPTS = 3;
const RESULTS_GIVE_UP_MS = 3 * 60_000;
const SUGGEST_BULK_FROM = 20_000;
const PASTE_MAX = 2_000_000;       // caracteres: un pegado mayor se trata como un archivo
const COPY_MAX = 100_000;
const COPY_IDS_MAX = 250_000;
const COPY_OPTS_KEY = "nodal.import.copyOptions";
const ACTION_LABEL = { insert: "Insert", update: "Update", upsert: "Upsert", delete: "Delete" };
// unk: se envió y no se sabe el resultado. Cuenta como Failed, pero Retry Failed no la reenvía sin preguntar.
const STATUS_LABEL = { pending: "Pendiente", queued: "Queued", processing: "Processing", ok: "Succeeded", err: "Failed", unk: "Sin confirmar" };
const META_COLS = new Set(["_", "attributes.type", "attributes"]);
const HEADER_SUGGESTIONS = [
  { value: "Sforce-Auto-Assign: TRUE", detail: "Aplica la regla de asignación activa (Leads y Cases)" },
  { value: "Sforce-Auto-Assign: FALSE", detail: "No aplica reglas de asignación" },
  { value: "Sforce-Duplicate-Rule-Header: allowSave=true", detail: "Guarda aunque una regla de duplicados avise" },
  { value: "Sforce-Duplicate-Rule-Header: allowSave=true, includeRecordDetails=true, runAsCurrentUser=true", detail: "Igual, con detalle de los duplicados y la visibilidad del usuario" },
  { value: "Sforce-Mru: updateMru=true", detail: "Añade los registros a los elementos recientes" },
  { value: "Sforce-Call-Options: client=NodalStudio", detail: "Identifica las llamadas en el uso de la API" },
];
const FORBIDDEN_HEADERS = /^(authorization|cookie|host|content-length|content-type|accept|origin|referer)$/i;

const params = getParams();
const host = params.get("host");

const apiTypeEl = $("#apiType");
const actionEl = $("#action");
const objectEl = $("#object");
const objectDd = $("#objectDd");
const objectMsg = $("#objectMsg");
const extIdWrap = $("#extIdWrap");
const extIdEl = $("#extId");
const dataEl = $("#data");
const batchEl = $("#batchSize");
const threadsEl = $("#threads");
const dateFmtEl = $("#dateFormat");
const numFmtEl = $("#numberFormat");
const emptyNullEl = $("#emptyNull");
const headersEl = $("#headers");
const headersDd = $("#headersDd");
const headersMsg = $("#headersMsg");
const mappingEl = $("#mapping");
const validationEl = $("#validation");
const runBtn = $("#runBtn");
const cancelBtn = $("#cancelBtn");
const retryBtn = $("#retryBtn");
const skipBtn = $("#skipUnknown");
const statusEl = $("#status");
const errorEl = $("#error");
const grid = $("#grid");
const emptyEl = $("#empty");
const tableWrap = $("#tableWrap");
const dataBox = $("#dataBox");
const fileInput = $("#fileInput");
const fileCard = $("#fileCard");
const sheetEl = $("#fileSheet");

const progress = new JobProgress($("#job"));
const data = new Dataset("import", { onCrash: (e) => showError(errorEl, e.message) });
const pages = new RowPages(data, (from, to) => table.loaded(from, to));
const table = new VirtualTable({
  wrap: tableWrap,
  grid,
  peek: (i) => pages.peek(i),
  ensure: (from, to, n) => pages.ensure(from, to, n),
  renderRow: (r) => rowEl(r),
});

let sf = null;
const state = {
  sobjects: null,        // describe global del tipo de API actual
  desc: null,            // describe del objeto elegido
  descTooling: false,
  objSeq: 0,
  globalSeq: 0,
  detectSeq: 0,
  source: "",            // texto del cuadro Data ya leído
  file: null,            // archivo cargado (sustituye al texto)
  loading: null,         // AbortController mientras se leen los datos
  loadId: 0,
  refDescs: new Map(),   // objeto referenciado → describe (columnas Relacion.Campo)
  overrides: new Map(),  // índice de columna → campo elegido a mano ("" = ignorar)
  header: [],
  count: 0,              // filas de datos
  head: [],              // primeras filas, para detectar el objeto
  hints: [],             // por columna: valor de ejemplo y pistas de formato
  counts: [0, 0, 0, 0, 0, 0], // filas por estado (índices de STATUS)
  visible: 0,            // filas con los filtros actuales
  mapping: [],
  run: null,             // ejecución en curso
  blocking: true,
  filters: new Set(["queued", "processing", "ok", "err"]),
  copyOpts: { status: true, data: true, visible: true },
  pasted: false,
  autoDate: { order: "dmy", guessed: false }, // guessed: ninguna fecha confirma el orden
  autoDecimal: { sep: null, ambiguous: null }, // separador deducido y ejemplo de valor dudoso
  dd: { el: null, items: [], active: -1, pick: null },
};

// ======================= Inicio =======================
async function init() {
  initTopbar(host, "data-import");
  bindEvents();
  state.copyOpts = { ...state.copyOpts, ...((await readValue(COPY_OPTS_KEY)) || {}) };
  document.querySelectorAll("[data-opt]").forEach((cb) => (cb.checked = !!state.copyOpts[cb.dataset.opt]));
  updateActionUi();
  refresh();
  if (!host) {
    setConn("error", "Sin org: abre Data Import desde el panel de Nodal Studio");
    return showError(errorEl, "Abre esta página desde el panel lateral de Nodal Studio dentro de Salesforce.");
  }
  if (params.get("object")) objectEl.value = params.get("object");
  await connect();
}

let connecting = false;

/** Abre la conexión con la org. Si falla, el botón de conexión la vuelve a intentar. */
async function connect() {
  if (connecting || sf) return;
  connecting = true;
  setConn("wait", "Conectando…");
  try {
    sf = await SalesforceAPI.connect(host);
    hideError(errorEl);
    setBadge(statusEl, "neutral", "Listo");
    setConn("ok", `Conectado · ${sf.apiHost}`);
    loadOrgInfo(sf).then((org) => org && setConn("ok", `Conectado a ${org.Name} · ${sf.apiHost}`));
    await loadGlobal();
    await validateObject();
    if (state.header.length && !state.desc) await autoDetect();
  } catch (e) {
    setConn("error", `${e.message} · Pulsa para reintentar`);
    setBadge(statusEl, "error", "Sin sesión");
    showError(errorEl, e.message);
  } finally {
    connecting = false;
  }
  if (!state.run) refresh();
}

function setConn(kind, text) {
  const btn = $("#connBtn");
  btn.className = `tb-icon tb-${kind}`;
  btn.dataset.tip = text;
  btn.dataset.icon = kind === "ok" ? "checkCircle" : kind === "error" ? "alert" : "refresh";
  btn.querySelector("svg")?.remove();
  Icons.hydrate(btn.parentElement);
}

function bindEvents() {
  $("#helpBtn").addEventListener("click", () => $("#helpDialog").showModal());
  $("#helpClose").addEventListener("click", () => $("#helpDialog").close());
  $("#connBtn").addEventListener("click", () => {
    if (!sf && host) return connect();
    toast($("#connBtn").dataset.tip, $("#connBtn").classList.contains("tb-error") ? "error" : "info", 4000);
  });

  apiTypeEl.addEventListener("change", async () => {
    updateActionUi();
    // El describe de la API anterior no vale para validar contra la nueva.
    if (state.descTooling !== (apiTypeEl.value === "tooling")) state.desc = null;
    refresh();
    if (!sf) return;
    await loadGlobal();
    await validateObject();
  });
  actionEl.addEventListener("change", () => {
    updateActionUi();
    refresh();
  });
  extIdEl.addEventListener("change", refresh);
  dateFmtEl.addEventListener("change", refresh);
  numFmtEl.addEventListener("change", refresh);
  emptyNullEl.addEventListener("change", refresh);
  [batchEl, threadsEl].forEach((el) => el.addEventListener("change", () => clampNumber(el)));

  // ---- Objeto: validación en vivo y búsqueda rápida ----
  objectEl.addEventListener("input", () => {
    state.detectSeq++; // lo que escribe el usuario manda sobre una detección en curso
    state.overrides.clear();
    openObjectDd(false);
    validateObjectSoon();
  });
  objectEl.addEventListener("keydown", (e) => ddKeydown(e, () => openObjectDd(true)));
  objectEl.addEventListener("blur", () => setTimeout(() => closeDd(objectDd), 120));
  $("#objectSearch").addEventListener("click", () => {
    if (!objectDd.hidden) return closeDd(objectDd);
    objectEl.focus();
    openObjectDd(true);
  });

  // ---- Datos: pegar, escribir, elegir un archivo o soltarlo ----
  dataEl.addEventListener("paste", (e) => {
    state.pasted = true;
    const text = e.clipboardData?.getData("text/plain") || "";
    if (text.length <= PASTE_MAX) return;
    e.preventDefault(); // un cuadro de texto con tantas filas bloquearía la página
    loadFile(new File([text], "Texto pegado", { type: "text/plain" }));
  });
  dataEl.addEventListener("input", debounce(() => loadText(), 200));
  $("#fileBtn").addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const f = fileInput.files[0];
    fileInput.value = ""; // permite volver a elegir el mismo archivo
    if (f) loadFile(f);
  });
  $("#fileRemove").addEventListener("click", removeFile);
  sheetEl.addEventListener("change", loadSheet);
  // Se acepta en toda la página: soltarlo fuera del cuadro haría que el navegador abriera el archivo.
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  window.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dataBox.classList.toggle("dragging", !state.run);
  });
  window.addEventListener("dragleave", (e) => !e.relatedTarget && dataBox.classList.remove("dragging"));
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dataBox.classList.remove("dragging");
    if (state.run) return toast("Espera a que termine la importación en curso", "info");
    if (e.dataTransfer.files.length > 1) toast("Se carga sólo el primer archivo", "info");
    const f = e.dataTransfer.files[0];
    if (f) loadFile(f);
  });

  // ---- Custom Headers con sugerencias (↓) ----
  headersEl.addEventListener("input", () => {
    if (!headersDd.hidden) openHeadersDd();
    checkHeaders();
    refreshRunState();
  });
  headersEl.addEventListener("keydown", (e) => {
    if (headersDd.hidden && e.key === "ArrowDown") {
      e.preventDefault();
      return openHeadersDd();
    }
    ddKeydown(e, openHeadersDd);
  });
  headersEl.addEventListener("blur", () => setTimeout(() => closeDd(headersDd), 120));

  // ---- Acciones ----
  runBtn.addEventListener("click", () => run());
  retryBtn.addEventListener("click", () => run({ onlyFailed: true }));
  cancelBtn.addEventListener("click", cancelRun);
  skipBtn.addEventListener("click", () => {
    let n = 0;
    state.mapping.forEach((m, i) => {
      if (m.status === "bad") {
        state.overrides.set(i, "");
        n++;
      }
    });
    refresh();
    toast(`${n} columna${n === 1 ? "" : "s"} desconocida${n === 1 ? "" : "s"} ignorada${n === 1 ? "" : "s"}`);
  });
  document.querySelectorAll("[data-status]").forEach((cb) =>
    cb.addEventListener("change", () => {
      cb.checked ? state.filters.add(cb.dataset.status) : state.filters.delete(cb.dataset.status);
      updateRows();
    })
  );
  $("#copyExcel").addEventListener("click", () => copyResults("\t"));
  $("#copyCsv").addEventListener("click", () => copyResults(","));

  // ---- Copy Options ----
  const optsBtn = $("#copyOptsBtn");
  const opts = $("#copyOpts");
  optsBtn.addEventListener("click", () => {
    opts.hidden = !opts.hidden;
    optsBtn.setAttribute("aria-expanded", String(!opts.hidden));
  });
  document.addEventListener("click", (e) => {
    if (!opts.hidden && !e.target.closest(".di-copyopts")) {
      opts.hidden = true;
      optsBtn.setAttribute("aria-expanded", "false");
    }
  });
  document.querySelectorAll("[data-opt]").forEach((cb) =>
    cb.addEventListener("change", () => {
      state.copyOpts[cb.dataset.opt] = cb.checked;
      setValues({ [COPY_OPTS_KEY]: state.copyOpts });
    })
  );
  $("#copyIds").addEventListener("click", copyOkIds);
  $("#dlCsv").addEventListener("click", downloadResults);

  window.addEventListener("beforeunload", (e) => {
    if (state.run) e.preventDefault();
  });
}

function clampNumber(el) {
  const v = Math.round(Number(el.value));
  el.value = Math.min(Number(el.max), Math.max(Number(el.min), Number.isFinite(v) ? v : Number(el.defaultValue)));
}

function updateActionUi() {
  const api = apiTypeEl.value;
  const upsertOpt = actionEl.querySelector('option[value="upsert"]');
  upsertOpt.disabled = api === "tooling";
  if (api === "tooling" && actionEl.value === "upsert") actionEl.value = "update";
  const action = actionEl.value;
  extIdWrap.hidden = action !== "upsert";
  runBtn.lastChild.textContent = ` Run ${ACTION_LABEL[action]}`;
  runBtn.classList.toggle("btn-primary", action !== "delete");
  runBtn.classList.toggle("btn-destructive", action === "delete");
  batchEl.disabled = api !== "rest";
  threadsEl.disabled = api === "bulk";
  batchEl.title = api === "rest" ? "" : api === "tooling" ? "Tooling API: un registro por llamada" : "Bulk API 2.0: cargas de hasta 200.000 filas o 50 MB";
  threadsEl.title = api === "bulk" ? "Bulk API 2.0: Salesforce procesa el job en paralelo" : "";
}

// ======================= Objeto =======================
async function loadGlobal() {
  const seq = ++state.globalSeq; // si se cambia de API mientras carga, sólo cuenta la última
  state.sobjects = null;
  try {
    const { sobjects } = await sf.describeGlobal(apiTypeEl.value === "tooling");
    if (seq === state.globalSeq) state.sobjects = sobjects;
  } catch (e) {
    if (seq === state.globalSeq) setObjMsg("error", `No se pudo leer la lista de objetos: ${e.message}`);
  }
}

function findSobject(name) {
  const n = String(name || "").trim().toLowerCase();
  return state.sobjects?.find((s) => s.name.toLowerCase() === n) || null;
}

function setObjMsg(kind, text) {
  objectMsg.className = `di-msg ${kind === "error" ? "di-msg-error" : kind === "ok" ? "di-msg-ok" : "muted"}`;
  objectMsg.textContent = text;
  objectEl.classList.toggle("invalid", kind === "error");
}

const validateObjectSoon = debounce(() => validateObject(), 250);

async function validateObject() {
  if (state.run) return;
  const seq = ++state.objSeq;
  const text = objectEl.value.trim();
  const tooling = apiTypeEl.value === "tooling";
  if (!state.sobjects) return refresh();
  if (!text) {
    state.desc = null;
    setObjMsg("", "");
    return refresh();
  }
  const s = findSobject(text);
  if (!s) {
    state.desc = null;
    setObjMsg("error", "Unknown object");
    return refresh();
  }
  if (state.desc?.name === s.name && state.descTooling === tooling) {
    setObjMsg("ok", objectSummary(state.desc));
    return refresh();
  }
  setObjMsg("", "Cargando campos…");
  try {
    const d = await sf.describe(s.name, tooling);
    if (seq !== state.objSeq || state.run) return;
    if (state.desc?.name !== d.name) state.overrides.clear();
    state.desc = d;
    state.descTooling = tooling;
    objectEl.value = d.name;
    setObjMsg("ok", objectSummary(d));
    fillExtIds(d);
  } catch (e) {
    if (seq !== state.objSeq || state.run) return;
    state.desc = null;
    setObjMsg("error", e.message);
  }
  refresh();
}

const objectSummary = (d) => `${d.label} · prefijo ${d.keyPrefix || "—"} · ${d.fields.length} campos`;

function fillExtIds(d) {
  const prev = extIdEl.value;
  const ext = d.fields.filter((f) => f.externalId || (f.idLookup && f.name !== "Id"));
  extIdEl.replaceChildren(
    h("option", { value: "Id" }, "Id"),
    ...ext.map((f) => h("option", { value: f.name }, `${f.name} (${f.label})`))
  );
  if (ext.some((f) => f.name === prev)) extIdEl.value = prev;
  else {
    const first = ext.find((f) => f.externalId);
    if (first) extIdEl.value = first.name;
  }
}

// ---- Desplegables con teclado (objetos y cabeceras) ----
function openObjectDd(showAll) {
  if (!state.sobjects) return;
  const q = objectEl.value.trim().toLowerCase();
  const exact = findSobject(q);
  if (!showAll && (!q || exact)) return closeDd(objectDd);
  const list = state.sobjects
    .filter((s) => !q || showAll && exact || s.name.toLowerCase().includes(q) || (s.label || "").toLowerCase().includes(q) || s.keyPrefix === q)
    .sort((a, b) => rank(a, q) - rank(b, q) || a.name.localeCompare(b.name))
    .slice(0, 60);
  openDd(objectDd, list.map((s) => ({
    node: [h("span", { class: "dd-title soql" }, s.name), h("span", { class: "dd-meta" }, `${s.label}${s.keyPrefix ? " · " + s.keyPrefix : ""}`)],
    pick: () => {
      objectEl.value = s.name;
      state.overrides.clear();
      closeDd(objectDd);
      validateObject();
    },
  })), list.length ? null : "Ningún objeto coincide");
}

const rank = (s, q) => (!q ? 0 : s.name.toLowerCase().startsWith(q) ? 0 : (s.label || "").toLowerCase().startsWith(q) ? 1 : 2);

function currentHeaderLine() {
  const v = headersEl.value;
  const pos = headersEl.selectionStart;
  const start = v.lastIndexOf("\n", pos - 1) + 1;
  const endIdx = v.indexOf("\n", pos);
  const end = endIdx < 0 ? v.length : endIdx;
  return { start, end, text: v.slice(start, end) };
}

function openHeadersDd() {
  const line = currentHeaderLine().text.trim().toLowerCase();
  const list = HEADER_SUGGESTIONS.filter((s) => !line || s.value.toLowerCase().includes(line) || line.includes(s.value.split(":")[0].toLowerCase()));
  openDd(headersDd, (list.length ? list : HEADER_SUGGESTIONS).map((s) => ({
    node: [h("span", { class: "dd-title soql" }, s.value), h("span", { class: "dd-meta" }, s.detail)],
    pick: () => {
      const { start, end } = currentHeaderLine();
      const v = headersEl.value;
      headersEl.value = v.slice(0, start) + s.value + v.slice(end);
      const caret = start + s.value.length;
      headersEl.setSelectionRange(caret, caret);
      headersEl.rows = Math.min(6, Math.max(1, headersEl.value.split("\n").length));
      closeDd(headersDd);
      checkHeaders();
      refreshRunState();
    },
  })));
}

function openDd(dd, items, emptyText) {
  state.dd = { el: dd, items, active: items.length ? 0 : -1 };
  dd.replaceChildren(
    ...items.map((it, i) =>
      h("div", {
        class: `dd-item dd-row${i === 0 ? " active" : ""}`,
        role: "option",
        onmousedown: (e) => {
          e.preventDefault();
          it.pick();
        },
      }, it.node)
    ),
    ...(items.length ? [] : [h("div", { class: "dd-empty" }, emptyText || "Sin sugerencias")])
  );
  dd.hidden = false;
  (dd === objectDd ? objectEl : headersEl).setAttribute("aria-expanded", "true");
}

function closeDd(dd) {
  dd.hidden = true;
  (dd === objectDd ? objectEl : headersEl).setAttribute("aria-expanded", "false");
  if (state.dd.el === dd) state.dd = { el: null, items: [], active: -1 };
}

function ddKeydown(e, open) {
  const dd = state.dd;
  const isOpen = dd.el && !dd.el.hidden && (e.target === objectEl ? dd.el === objectDd : dd.el === headersDd);
  if (!isOpen) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      open();
    } else if (e.key === "Enter" && e.target === objectEl) {
      e.preventDefault();
      validateObject();
    }
    return;
  }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!dd.items.length) return;
    dd.active = (dd.active + (e.key === "ArrowDown" ? 1 : -1) + dd.items.length) % dd.items.length;
    [...dd.el.children].forEach((c, i) => c.classList.toggle("active", i === dd.active));
    dd.el.children[dd.active]?.scrollIntoView({ block: "nearest" });
  } else if ((e.key === "Enter" || e.key === "Tab") && dd.active >= 0) {
    e.preventDefault();
    dd.items[dd.active].pick();
  } else if (e.key === "Escape") {
    e.preventDefault();
    closeDd(dd.el);
  }
}

// ======================= Datos y detección del objeto =======================
const fmtBytes = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024)).toLocaleString()} KB` : `${(n / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`);

/** Carga un archivo .csv, .tsv o de Excel. Lo lee el worker, sin bloquear la página. */
async function loadFile(file) {
  if (state.run) return toast("Hay una importación en curso: el archivo no se ha cargado", "error");
  state.file = file;
  state.source = dataEl.value = "";
  showFile();
  const res = await load({ source: file }, { force: true, size: file.size });
  if (!res || state.file !== file) return;
  const { encoding } = res;
  if (encoding === "Excel") toast(`${file.name} cargado${res.sheets.length > 1 ? ` · hoja "${res.sheets[res.sheet].name}"` : ""}`);
  else toast(`${file.name} cargado${encoding === "UTF-8" ? "" : ` (codificación ${encoding}: revisa los acentos)`}`);
}

/** Cambia de hoja en el libro de Excel cargado. */
async function loadSheet() {
  const { file } = state;
  if (state.run || !file) return;
  const res = await load({ sheet: Number(sheetEl.value) }, { force: true, size: file.size });
  if (!res || state.file !== file) return;
  const { name } = res.sheets[res.sheet];
  if (res.columns.length) toast(`Hoja "${name}" cargada`);
  else $("#dataInfo").textContent = `La hoja "${name}" está vacía`;
}

/** Lee el texto pegado o escrito en Data. */
async function loadText() {
  if (state.run || state.file) return;
  state.source = dataEl.value;
  const force = state.pasted;
  state.pasted = false;
  await load({ source: state.source }, { force });
}

async function removeFile() {
  if (state.run) return;
  state.file = null;
  showFile();
  await load({ source: "" });
  dataEl.focus();
}

/** Con un archivo cargado, su ficha ocupa el sitio del cuadro de texto. */
function showFile() {
  fileCard.hidden = !state.file;
  dataEl.hidden = !!state.file;
  if (!state.file) return;
  $("#fileName").textContent = $("#fileName").title = state.file.name;
  $("#fileSize").textContent = fmtBytes(state.file.size);
}

/** Selector de hoja: sólo aparece si el libro tiene varias. */
function showSheets({ sheets, sheet } = {}) {
  $("#sheetWrap").hidden = !(sheets?.length > 1);
  if (!sheets) return;
  sheetEl.replaceChildren(...sheets.map((s, i) => h("option", { value: i }, s.hidden ? `${s.name} (oculta)` : s.name)));
  sheetEl.value = String(sheet);
}

let reading = Promise.resolve();

/**
 * Lee los datos en el worker y actualiza la página. Una lectura nueva cancela la anterior.
 * request: { source } (texto o archivo) o { sheet } (otra hoja del libro cargado).
 * force: vuelve a detectar el objeto. Devuelve lo leído, o null si se canceló o falló.
 */
async function load(request, { force = false, size = 0 } = {}) {
  state.loading?.abort();
  const ctl = (state.loading = new AbortController());
  const previous = reading;
  let finished;
  reading = new Promise((r) => (finished = r));
  await previous;
  // Lo que se lee al instante no muestra la barra.
  const timer = setTimeout(() => progress.start(size ? `Leyendo ${state.file?.name || "los datos"}…` : "Leyendo los datos…", () => ctl.abort()), 250);
  let res = null;
  let failure = null;
  try {
    if (ctl.signal.aborted) return null;
    state.blocking = true;
    if (size) $("#dataInfo").textContent = "Leyendo…";
    refreshRunState();
    res = await data.call("load", request, {
      signal: ctl.signal,
      onProgress: (p) => progress.active && progress.update({ done: p.rows, unit: "filas", note: size ? `${fmtBytes(p.read)} de ${fmtBytes(p.size)}` : "", percent: (p.read / p.size) * 100 }),
    });
  } catch (e) {
    if (!isAbort(e)) failure = e;
    if (state.loading === ctl) await data.call("clear").catch(() => {});
  } finally {
    clearTimeout(timer);
    progress.stop();
    finished();
  }
  if (state.loading !== ctl) return null; // ya hay otra lectura en marcha
  state.loading = null;
  if (!res && state.file) {
    state.file = null;
    showFile();
  }
  showSheets(res || {});
  await setData(res || { columns: [], count: 0, hints: [], head: [] });
  if (res?.errors) $("#dataInfo").textContent += ` · ${plural(res.errors, "celda", "celdas")} con error de Excel: revísala${res.errors === 1 ? "" : "s"} (#N/A borra el valor)`;
  if (failure) showError(errorEl, `No se pudieron leer los datos: ${failure.message}`);
  if (sf && res && state.header.length && (force || !state.desc)) await autoDetect();
  return res;
}

async function setData({ columns, count, hints, head }) {
  // El mapeo hecho a mano sólo se descarta si cambian las columnas.
  if (columns.join("\u0001") !== state.header.join("\u0001")) state.overrides.clear();
  Object.assign(state, { header: columns, count, hints, head, loadId: state.loadId + 1 });
  hideError(errorEl);
  $("#dataInfo").textContent = columns.length ? `${plural(count, "fila", "filas")} · ${plural(columns.length, "columna", "columnas")}` : "";
  $("#detectNote").hidden = true;
  setBadge(statusEl, sf ? "neutral" : "error", sf ? "Listo" : "Sin sesión");
  buildMapping(); // la cabecera de la tabla indica a qué campo va cada columna
  await updateRows({ reset: true });
  refresh();
}

/** Busca el objeto en los datos: columna _ / attributes.type o prefijo de los Ids. */
function detectFromData() {
  const hdr = state.header.map((c) => c.toLowerCase());
  const metaIdx = hdr.findIndex((c) => META_COLS.has(c));
  if (metaIdx >= 0) {
    for (const r of state.head.slice(0, 200)) {
      const v = (r[metaIdx] || "").trim();
      let name = (/^\[?\s*([A-Za-z]\w*)\s*\]?$/.exec(v) || [])[1];
      if (!name && v.startsWith("{")) {
        try {
          name = JSON.parse(v).type;
        } catch {
          name = (/"type"\s*:\s*"(\w+)"/.exec(v) || [])[1];
        }
      }
      if (name) return { name, how: `columna "${state.header[metaIdx]}"` };
    }
  }
  // Columna Id (o "Account ID" de un informe) y, si no hay, cualquier columna sólo con Ids que no sea un lookup
  const isIdHeader = (c) => c === "id" || / id$/.test(c);
  const isLookupHeader = (c) => /[a-z]id$/.test(c) || c.endsWith("__c");
  const order = [...hdr.keys()].sort((a, b) => Number(isIdHeader(hdr[b])) - Number(isIdHeader(hdr[a])));
  for (const i of order) {
    if (!isIdHeader(hdr[i]) && isLookupHeader(hdr[i])) continue;
    const values = state.head.map((r) => (r[i] || "").trim()).filter(Boolean);
    if (!values.length || !values.every(isRecordId)) continue;
    const counts = new Map();
    values.forEach((v) => counts.set(v.slice(0, 3), (counts.get(v.slice(0, 3)) || 0) + 1));
    const [prefix] = [...counts].sort((a, b) => b[1] - a[1])[0];
    return { prefix, how: `prefijo ${prefix} de la columna "${state.header[i]}"` };
  }
  return null;
}

async function autoDetect() {
  const det = detectFromData();
  if (!det) return;
  const seq = ++state.detectSeq;
  const stale = () => seq !== state.detectSeq || !!state.run;
  const order = apiTypeEl.value === "tooling" ? [true, false] : [false, true];
  for (const tooling of order) {
    if (tooling && apiTypeEl.value === "bulk") continue;
    let list;
    try {
      list = (await sf.describeGlobal(tooling)).sobjects;
    } catch {
      if (stale()) return;
      continue;
    }
    if (stale()) return;
    const s = det.name ? list.find((x) => x.name.toLowerCase() === det.name.toLowerCase()) : list.find((x) => x.keyPrefix === det.prefix);
    if (!s) continue;
    const switchApi = tooling !== (apiTypeEl.value === "tooling");
    if (switchApi) {
      apiTypeEl.value = tooling ? "tooling" : "rest";
      updateActionUi();
      await loadGlobal();
      if (stale()) return;
    }
    const changed = state.desc?.name !== s.name || switchApi;
    objectEl.value = s.name;
    await validateObject();
    if (stale()) return;
    const note = $("#detectNote");
    note.replaceChildren(
      h("span", { "data-icon": "checkCircle" }),
      h("span", {}, "Objeto detectado: ", h("b", {}, s.name), ` (${det.how}${switchApi ? `; API Type cambiado a ${tooling ? "Tooling" : "REST"}` : ""})`)
    );
    Icons.hydrate(note);
    note.hidden = false;
    if (changed) toast(`Objeto detectado: ${s.name}`);
    return;
  }
  const note = $("#detectNote");
  note.textContent = det.name ? `La columna indica "${det.name}", pero no existe en la org.` : `Ningún objeto de la org usa el prefijo ${det.prefix}.`;
  note.hidden = false;
}

// ======================= Mapeo de columnas =======================
function findField(desc, name) {
  const low = name.toLowerCase();
  return desc.fields.find((x) => x.name.toLowerCase() === low) || desc.fields.find((x) => x.label.toLowerCase() === low);
}

function resolveRelationship(spec) {
  const [rel, ext] = spec.split(".");
  const d = state.desc;
  const rf = d.fields.find((f) => f.type === "reference" && f.relationshipName && f.relationshipName.toLowerCase() === rel.toLowerCase());
  if (!rf) return { error: `"${rel}" no es una relación de ${d.name}` };
  const target = rf.referenceTo.length > 1 && rf.referenceTo.includes("User") ? "User" : rf.referenceTo[0];
  const td = state.refDescs.get(target);
  if (!td) {
    loadRefDescribe(target);
    return { loading: true };
  }
  if (td === "error") return { error: `Sin acceso a ${target}` };
  const ef = td.fields.find((f) => f.name.toLowerCase() === (ext || "").toLowerCase());
  if (!ef) return { error: `${target} no tiene ${ext}` };
  if (!ef.externalId && !ef.idLookup) return { error: `${target}.${ef.name} no es External Id` };
  return { rf, target, ef, polymorphic: rf.referenceTo.length > 1 };
}

const pendingRefs = new Set();
async function loadRefDescribe(obj) {
  if (pendingRefs.has(obj)) return;
  pendingRefs.add(obj);
  try {
    state.refDescs.set(obj, await sf.describe(obj));
  } catch {
    state.refDescs.set(obj, "error");
  }
  pendingRefs.delete(obj);
  if (!state.run) refresh();
}

function buildMapping() {
  const action = actionEl.value;
  const api = apiTypeEl.value;
  const d = state.desc;
  const extId = extIdEl.value;
  const seen = new Set();
  state.mapping = state.header.map((col, i) => {
    const target = state.overrides.has(i) ? state.overrides.get(i) : col;
    const base = { col, target };
    if (!d) return { ...base, status: "pending", note: "sin objeto", use: false };
    if (target === "") return { ...base, status: "ignored", note: "Ignorada", use: false };
    if (!state.overrides.has(i) && META_COLS.has(col.toLowerCase())) return { ...base, status: "ignored", note: "Metadatos", use: false };

    if (target.includes(".")) {
      if (action === "delete") return { ...base, status: "ignored", note: "Ignorada", use: false };
      if (api === "tooling") return { ...base, status: "bad", note: "Tooling no admite lookups por External Id", use: false };
      const r = resolveRelationship(target);
      if (r.loading) return { ...base, status: "pending", note: "Comprobando…", use: false };
      if (r.error) return { ...base, status: "bad", note: r.error, use: false };
      if (seen.has(r.rf.name)) return { ...base, status: "bad", note: "Duplicada", use: false };
      seen.add(r.rf.name);
      const ok = action === "insert" ? r.rf.createable : action === "update" ? r.rf.updateable : r.rf.createable || r.rf.updateable;
      if (!ok) return { ...base, status: "bad", note: "No editable", use: false };
      return { ...base, ref: r, label: `${r.rf.relationshipName}.${r.ef.name}`, status: "lookup", note: `Lookup → ${r.target}.${r.ef.name}`, use: true };
    }

    const f = findField(d, target);
    if (!f) return { ...base, status: "bad", note: "Desconocido", use: false };
    if (seen.has(f.name)) return { ...base, field: f, status: "bad", note: "Duplicada", use: false };
    seen.add(f.name);
    if (action === "delete") {
      return f.name === "Id" ? { ...base, field: f, status: "key", note: "Clave · Id", use: true } : { ...base, field: f, status: "ignored", note: "Ignorada", use: false };
    }
    if (f.name === "Id") {
      if (action === "update" || (action === "upsert" && extId === "Id")) return { ...base, field: f, status: "key", note: "Clave · Id", use: true };
      return { ...base, field: f, status: "ignored", note: "Ignorada en Insert", use: false };
    }
    if (action === "upsert" && f.name === extId) return { ...base, field: f, status: "key", note: "Clave · External Id", use: true };
    const ok = action === "insert" ? f.createable : action === "update" ? f.updateable : f.createable || f.updateable;
    if (!ok) return { ...base, field: f, status: "bad", note: "No editable", use: false };
    return { ...base, field: f, status: f.type === "reference" ? "lookup" : "ok", note: f.type === "reference" ? `Lookup → ${f.referenceTo.join(", ")}` : f.type, use: true };
  });
}

function renderMapping() {
  const d = state.desc;
  if (!state.header.length || !d) {
    mappingEl.replaceChildren(h("div", { class: "di-map-empty" },
      !state.header.length
        ? ["Pega datos o carga un archivo en ", h("b", {}, "Data"), ": el objeto se detecta solo (columna ", h("code", {}, "_"), " / ", h("code", {}, "attributes.type"), " o prefijo del ", h("code", {}, "Id"), ") y cada columna se empareja con un campo."]
        : ["Elige un objeto válido para emparejar las ", h("b", {}, String(state.header.length)), " columnas."]));
    $("#mapSummary").replaceChildren();
    return;
  }
  const options = [...d.fields].sort((a, b) => a.label.localeCompare(b.label)).map((f) => [f.name, `${f.label} · ${f.name}`]);
  mappingEl.replaceChildren(
    ...state.mapping.map((m, i) => {
      const sample = state.hints[i]?.sample || "";
      const sel = h("select", { class: "di-map-select", "aria-label": `Campo de destino para la columna ${m.col}` },
        h("option", { value: "" }, "— Ignorar columna —"),
        m.target && m.target.includes(".") ? h("option", { value: m.target }, `${m.target} (lookup por External Id)`) : null,
        options.map(([v, t]) => h("option", { value: v }, t)));
      sel.value = m.target === "" ? "" : m.field?.name || m.target || "";
      if (sel.value === "" && m.target) sel.selectedIndex = -1;
      sel.addEventListener("change", () => {
        state.overrides.set(i, sel.value);
        refresh();
      });
      sel.disabled = !!state.run;
      return h("div", { class: `di-map-row map-${m.status}` },
        h("div", { class: "di-map-col" }, h("b", { title: m.col }, m.col || `(columna ${i + 1})`), h("span", { class: "muted", title: sample }, sample || "vacía")),
        h("span", { class: "di-map-arrow", "aria-hidden": "true" }, "→"),
        sel,
        h("span", { class: "di-map-badge", title: m.note || "" }, m.note || ""));
    })
  );
  const count = (s) => state.mapping.filter((m) => m.status === s).length;
  const bits = [
    [count("ok"), "válidas", "ok"],
    [count("key") + count("lookup"), "clave / lookup", "key"],
    [count("bad"), "desconocidas", "bad"],
    [count("ignored"), "ignoradas", "ignored"],
  ].filter(([n]) => n);
  $("#mapSummary").replaceChildren(...bits.map(([n, t, k]) => h("span", { class: `di-sum di-sum-${k}` }, `${n} ${t}`)));
}

function colIndex(fieldName) {
  return state.mapping.findIndex((m) => m.field?.name === fieldName && m.use);
}

// ======================= Validación =======================
function parseHeaders() {
  const headers = {};
  const bad = [];
  headersEl.value.split(/\r?\n/).forEach((line, n) => {
    const t = line.trim();
    if (!t) return;
    const m = /^([A-Za-z0-9-]+)\s*:\s*(.+)$/.exec(t);
    if (!m || FORBIDDEN_HEADERS.test(m[1])) bad.push(n + 1);
    else headers[m[1]] = m[2].trim();
  });
  return { headers, bad };
}

function checkHeaders() {
  const { headers, bad } = parseHeaders();
  const n = Object.keys(headers).length;
  headersEl.classList.toggle("invalid", bad.length > 0);
  headersMsg.className = `di-msg ${bad.length ? "di-msg-error" : "muted"}`;
  headersMsg.textContent = bad.length
    ? `Línea ${bad.join(", ")} no válida: usa "Nombre: valor" (no se permiten Authorization, Cookie, Host ni Content-Type).`
    : n ? `${n} cabecera${n === 1 ? "" : "s"} se enviará${n === 1 ? "" : "n"} con cada llamada.` : "";
  return bad.length === 0;
}

function validate() {
  const action = actionEl.value;
  const errors = [];
  const warnings = [];
  if (state.header.length) {
    if (!state.count) errors.push("No hay filas de datos debajo de la cabecera.");
    if (!state.desc) errors.push(objectEl.value.trim() ? `El objeto "${objectEl.value.trim()}" no existe.` : "Elige el objeto (o pega datos con Id para detectarlo).");
  }
  if (state.desc && state.header.length) {
    if ((action === "update" || action === "delete") && colIndex("Id") < 0) errors.push(`${ACTION_LABEL[action]} necesita una columna "Id".`);
    if (action === "upsert" && colIndex(extIdEl.value) < 0) errors.push(`Upsert necesita la columna del External Id "${extIdEl.value}".`);
    if (action !== "delete" && !state.mapping.some((m) => m.use && m.status !== "key")) errors.push("No hay columnas de campos válidas para enviar.");
    if (state.mapping.some((m) => m.note === "Comprobando…")) errors.push("Comprobando columnas de lookup…");
    const bad = state.mapping.filter((m) => m.status === "bad").length;
    if (bad) warnings.push(`${bad} columna${bad === 1 ? "" : "s"} en rojo no se enviará${bad === 1 ? "" : "n"}.`);
    if (numFmtEl.value === "auto" && state.autoDecimal.ambiguous) {
      errors.push(`"${state.autoDecimal.ambiguous}" puede ser un millar o un decimal: elige el formato en "Decimales".`);
    }
    if (dateFmtEl.value === "auto" && state.autoDate.guessed) {
      warnings.push(`Las fechas se leerán como ${state.autoDate.order === "mdy" ? "MM/DD" : "DD/MM"}, pero ninguna lo confirma: revisa "Fechas".`);
    }
    if (apiTypeEl.value === "rest" && state.count >= SUGGEST_BULK_FROM) {
      warnings.push(`Con ${state.count.toLocaleString()} filas conviene Bulk API 2.0: REST haría ${Math.ceil(state.count / (Number(batchEl.value) || 200)).toLocaleString()} llamadas.`);
    }
    if (action === "insert" || action === "upsert") {
      const mapped = new Set(state.mapping.filter((m) => m.use).map((m) => (m.ref ? m.ref.rf.name : m.field?.name)));
      const required = state.desc.fields.filter((f) => f.createable && !f.nillable && !f.defaultedOnCreate && f.type !== "boolean" && !mapped.has(f.name));
      if (required.length) warnings.push(`Campos obligatorios sin columna: ${required.map((f) => f.name).join(", ")}.`);
    }
  }
  state.blocking = errors.length > 0 || !state.header.length || !state.count || !!state.loading;
  validationEl.hidden = !errors.length && !warnings.length;
  validationEl.textContent = [...errors, ...warnings].join("  ·  ");
}

function refreshRunState() {
  const running = !!state.run;
  const hasErr = state.counts[STATUS.err] + state.counts[STATUS.unk] > 0;
  runBtn.disabled = running || state.blocking || !sf || !checkHeaders();
  retryBtn.disabled = running || !hasErr || state.blocking;
  cancelBtn.disabled = !running || state.run.cancelled;
  skipBtn.disabled = running || !state.mapping.some((m) => m.status === "bad");
  const hasRows = state.count > 0 && !state.loading;
  $("#copyExcel").disabled = $("#copyCsv").disabled = $("#dlCsv").disabled = !hasRows;
  [apiTypeEl, actionEl, objectEl, extIdEl, dataEl, dateFmtEl, numFmtEl, emptyNullEl, headersEl, $("#objectSearch"), $("#fileBtn"), $("#fileRemove"), sheetEl].forEach((el) => (el.disabled = running));
  if (!running) updateActionUi();
  else [batchEl, threadsEl].forEach((el) => (el.disabled = true));
}

/** Recalcula mapeo, validación, contadores y cabecera de la tabla. */
function refresh() {
  buildMapping();
  state.autoDate = dateOrderOf(hintsOf("date", "datetime"));
  dateFmtEl.options[0].textContent = `Auto (${state.autoDate.order === "mdy" ? "MM/DD" : "DD/MM"})`;
  state.autoDecimal = decimalOf(hintsOf(...NUMBER_TYPES));
  numFmtEl.options[0].textContent = state.autoDecimal.sep ? `Auto (${state.autoDecimal.sep === "," ? "1.234,56" : "1,234.56"})` : "Auto";
  renderMapping();
  validate();
  refreshRunState();
  renderCounters();
  renderHead();
}

/** Pistas de formato de las columnas que se envían a campos de los tipos indicados. */
const hintsOf = (...types) => state.mapping.map((m, i) => (m.use && types.includes(m.field?.type) ? state.hints[i] : null)).filter(Boolean);

/** Lo que el worker necesita para convertir y enviar cada fila (ver lib/import-values.js). */
function buildPlan() {
  const action = actionEl.value;
  return {
    action,
    object: state.desc.name,
    extId: extIdEl.value,
    keyCol: action === "insert" ? -1 : colIndex(action === "upsert" ? extIdEl.value : "Id"),
    opts: {
      emptyNull: emptyNullEl.checked,
      decimal: numFmtEl.value === "auto" ? state.autoDecimal.sep : numFmtEl.value,
      dateOrder: dateFmtEl.value === "auto" ? state.autoDate.order : dateFmtEl.value,
    },
    cols: state.mapping
      .map((m, i) => ({ m, i }))
      .filter(({ m }) => m.use && (action !== "delete" || m.field?.name === "Id"))
      .map(({ m, i }) => ({
        i,
        col: m.col,
        field: m.ref ? null : {
          name: m.field.name,
          type: m.field.type,
          values: m.field.type === "multipicklist" ? (m.field.picklistValues || []).flatMap((p) => [p.value, String(p.label || "")]) : null,
        },
        ref: m.ref ? { field: m.ref.rf.name, relationship: m.ref.rf.relationshipName, target: m.ref.target, ext: m.ref.ef.name, polymorphic: m.ref.polymorphic } : null,
      })),
  };
}

// ======================= Ejecución =======================
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Pregunta qué filas enviar si parte ya se envió. Devuelve { scope, retryUnknown }. */
function askScope(onlyFailed) {
  const pending = state.counts[STATUS.pending];
  const unconfirmed = state.counts[STATUS.unk];
  const sent = state.counts[STATUS.ok] + state.counts[STATUS.err] + unconfirmed;
  if (onlyFailed) {
    const retryUnknown = unconfirmed > 0 && confirm(
      `${plural(unconfirmed, "fila se envió", "filas se enviaron")} sin recibir respuesta: Salesforce pudo haberla${unconfirmed === 1 ? "" : "s"} procesado. ` +
      `Compruébalo en la org para no duplicar registros.\n\nAceptar: reenviar también esas filas.\nCancelar: reintentar sólo las que fallaron.`
    );
    return { scope: "failed", retryUnknown };
  }
  if (sent && pending && confirm(
    `La importación anterior quedó a medias: ${plural(sent, "fila ya tiene", "filas ya tienen")} resultado y ${plural(pending, "queda pendiente", "quedan pendientes")}.\n\n` +
    `Aceptar: enviar sólo las pendientes.\nCancelar: enviar otra vez todas las filas.`
  )) return { scope: "pending" };
  return { scope: "all" };
}

/** Resumen de lo que se va a hacer. Devuelve true si el usuario lo confirma. */
function confirmRun(ctx, checked) {
  const { action, api, obj } = ctx;
  const already = ctx.scope === "all" ? state.counts[STATUS.ok] + state.counts[STATUS.unk] : 0;
  const env = $("#envBadge").hidden ? "" : $("#envBadge").textContent;
  const notes = [
    isProductionOrUnknown() && productionWarning(),
    already && `⚠ ${plural(already, "fila ya se envió antes y se volverá", "filas ya se enviaron antes y se volverán")} a enviar.`,
    checked.invalid && `⚠ ${plural(checked.invalid, "fila no se enviará porque tiene", "filas no se enviarán porque tienen")} valores no válidos (${checked.example}).`,
    checked.noKey && `⚠ ${plural(checked.noKey, "fila no se enviará porque no tiene", "filas no se enviarán porque no tienen")} ${action === "upsert" ? "External Id" : "Id"}.`,
    action === "delete" && "⚠ Los registros eliminados irán a la papelera de reciclaje.",
  ].filter(Boolean);
  const apiName = { rest: "REST", tooling: "Tooling API", bulk: "Bulk API 2.0" }[api];
  const extra = { failed: " (reintento de fallidos)", pending: " (sólo las pendientes)" }[ctx.scope] || "";
  const msg = `Vas a ejecutar ${ACTION_LABEL[action].toUpperCase()} de ${plural(checked.total - checked.invalid - checked.noKey, "registro", "registros")} de ${obj} con ${apiName}${extra}\nOrg: ${sf.apiHost}${env ? ` [${env}]` : ""}${notes.length ? `\n\n${notes.join("\n")}` : ""}`;
  if (action === "delete" && isProductionOrUnknown()) {
    const typed = prompt(`${msg}\n\nEscribe ${obj} para confirmar:`);
    if (typed?.trim() === obj) return true;
    toast("Borrado cancelado", "info");
    return false;
  }
  return confirm(`${msg}\n\n¿Continuar?`);
}

async function run({ onlyFailed = false } = {}) {
  if (state.run || state.loading) return;
  prepareAudio();
  if (!state.file && dataEl.value !== state.source) {
    await loadText(); // se pulsó Run antes de procesar lo último que se escribió
    if (state.blocking) return toast("Revisa los datos antes de ejecutar", "error");
  }
  if (state.blocking || state.run || !sf || !checkHeaders()) return;
  const plan = buildPlan();
  const ctx = {
    plan,
    api: apiTypeEl.value,
    action: plan.action,
    obj: plan.object,
    headers: parseHeaders().headers,
    ...askScope(onlyFailed),
    abort: new AbortController(), // corta la revisión y la subida de los CSV de Bulk API 2.0
    checking: true,
    processing: false,            // Bulk: el job ya está en manos de Salesforce
    fatal: null,                  // error que detiene el envío (sesión, límite de API o red)
    cancelled: false,
    jobId: null,
  };
  state.run = ctx;
  hideError(errorEl);
  refreshRunState();
  renderMapping();
  progress.start("Revisando los datos…", cancelRun);
  try {
    const checked = await data.call("check", { plan, scope: ctx.scope, retryUnknown: ctx.retryUnknown }, {
      signal: ctx.abort.signal,
      onProgress: (p) => progress.update({ done: p.rows, total: p.size, unit: "filas" }),
    });
    ctx.checking = false;
    if (!checked.total || ctx.cancelled || !confirmRun(ctx, checked)) return;
    await execute(ctx);
  } catch (e) {
    if (!isAbort(e)) {
      setBadge(statusEl, "error", "Error");
      showError(errorEl, e.message);
    }
  } finally {
    state.run = null;
    progress.stop();
    await updateRows();
    refreshRunState();
    renderMapping();
  }
}

/** Envía las filas ya revisadas y muestra el resultado. */
async function execute(ctx) {
  const { queued, rejected } = await data.call("begin");
  Object.assign(ctx, { queued, rejected });
  setBadge(statusEl, "info", "Procesando…");
  progress.start("Enviando…", cancelRun);
  await updateRows();
  const pendingBefore = state.counts[STATUS.pending];
  try {
    if (ctx.api === "bulk") await runBulk(ctx);
    else await runPool(ctx);
  } catch (e) {
    if (!isAbort(e)) ctx.fatal = e;
  }
  const { fatal } = ctx;
  if (fatal) showError(errorEl, `Se detuvo el envío: ${fatal.message}`);
  // Las filas que seguían en cola no se enviaron: vuelven a quedar pendientes y Run puede continuar con ellas.
  await data.call("settle", {
    queued: { status: "pending", message: fatal ? "No enviada: el envío se detuvo" : "Cancelada antes de enviarse" },
    processing: { status: "unk", message: fatal?.message || "No llegó el resultado de esta fila" },
  });
  const elapsed = progress.elapsed;
  await updateRows();
  report(ctx, elapsed, state.counts[STATUS.pending] - pendingBefore);
}

async function report(ctx, elapsed, unsent) {
  const ok = state.counts[STATUS.ok];
  const err = state.counts[STATUS.err];
  const unk = state.counts[STATUS.unk];
  const secs = `${(elapsed / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} s`;
  const what = `${ACTION_LABEL[ctx.action]} de ${ctx.obj}`;
  const parts = [`${ok.toLocaleString()} correctas`, err && `${err.toLocaleString()} con error`, unk && `${unk.toLocaleString()} sin confirmar`, unsent > 0 && `${unsent.toLocaleString()} sin enviar`].filter(Boolean).join(" · ");
  if (ctx.cancelled) {
    setBadge(statusEl, "neutral", `Cancelado · ${parts}`);
    toast(unsent > 0 ? "Importación cancelada · Run puede continuar con las filas pendientes" : "Importación cancelada", "info", 5000);
  } else if (ctx.fatal || unk) {
    setBadge(statusEl, "error", `${ctx.fatal ? "Detenido" : "Terminado con dudas"} · ${parts}`);
    const tip = unk ? "Hay filas sin confirmar: comprueba en la org si se procesaron antes de reenviarlas" : "El envío se detuvo: revisa el mensaje de error";
    const shown = await announceFinish({ event: "import", ok: false, ms: elapsed, title: `${what}: ${ctx.fatal ? "envío detenido" : "resultado sin confirmar"}`, message: `${parts}. ${tip}`, context: sf.apiHost });
    if (!shown) toast(tip, "error", 6000);
  } else if (!err) {
    setBadge(statusEl, "success", `Completado en ${secs}`);
    const done = plural(ok, "registro procesado", "registros procesados");
    const shown = await announceFinish({ event: "import", ok: true, ms: elapsed, title: `${what} completado`, message: `${done} en ${fmtDuration(elapsed)}`, context: sf.apiHost });
    if (!shown) toast(`${done} correctamente`);
  } else {
    setBadge(statusEl, "error", `Completado con ${plural(err, "error", "errores")} (${secs})`);
    const shown = await announceFinish({
      event: "import",
      ok: false,
      ms: elapsed,
      title: `${what}: ${plural(err, "fila", "filas")} con error`,
      message: `${plural(ok, "correcto", "correctos")} · ${err.toLocaleString()} con error (${fmtDuration(elapsed)}). Retry Failed las reenvía`,
      context: sf.apiHost,
    });
    if (!shown) toast(`${plural(err, "fila", "filas")} con error · Retry Failed las reenvía`, "error", 5000);
  }
}

/** Detiene la importación: lo que ya está en Salesforce termina o se aborta; el resto no se envía. */
function cancelRun() {
  const ctx = state.run;
  if (!ctx || ctx.cancelled) return;
  ctx.cancelled = true;
  cancelBtn.disabled = true;
  if (ctx.checking) {
    progress.cancelling();
    ctx.abort.abort();
  } else if (ctx.api === "bulk") {
    progress.cancelling(ctx.jobId ? "Abortando el job en Salesforce…" : "Cancelando…");
    if (ctx.processing) abortBulk(ctx);
    else ctx.abort.abort(); // sendChunk cierra el job que ya esté creado
  } else {
    // Los lotes ya enviados se esperan: cortarlos dejaría sus filas sin confirmar.
    progress.cancelling("Esperando la respuesta de los lotes ya enviados…");
    data.call("settle", { queued: { status: "pending", message: "Cancelada antes de enviarse" } }).then(updateSoon, () => {});
  }
}

const abortBulk = (ctx) =>
  sf.bulkSetState(ctx.jobId, "Aborted").catch((e) => toast(`No se pudo abortar el job ${ctx.jobId}: ${e.message}`, "error", 6000));

// ---- REST y Tooling ----
const sfMessage = (e) =>
  e.errors?.length ? e.errors.map((x) => `${x.errorCode}: ${x.message}${x.fields?.length ? ` [${x.fields.join(", ")}]` : ""}`).join("; ") : e.message;

function toResult(r, action) {
  if (r.success) {
    return { status: "ok", id: r.id || "", message: action === "upsert" ? (r.created ? "Creado" : "Actualizado") : { insert: "Creado", update: "Actualizado", delete: "Eliminado" }[action] };
  }
  const message = (r.errors || []).map((e) => `${e.statusCode}: ${e.message}${e.fields?.length ? ` [${e.fields.join(", ")}]` : ""}`).join("; ");
  return { status: "err", id: r.id || "", message: message || "Error desconocido" };
}

/** REST (lotes de sObject Collections) o Tooling (un registro por llamada) con N hilos. */
async function runPool(ctx) {
  const size = ctx.api === "tooling" ? 1 : Math.min(200, Math.max(1, Number(batchEl.value) || 200));
  const threads = Math.min(10, Math.max(1, Number(threadsEl.value) || 6));
  const batches = Math.ceil(ctx.queued / size);
  let batch = 0;
  let done = ctx.rejected;
  let failed = ctx.rejected;
  const show = () => progress.update({ done, total: ctx.queued + ctx.rejected, failed, batch, batches, batchName: size === 1 ? "llamada" : "lote" });
  show();

  const worker = async () => {
    while (!ctx.cancelled && !ctx.fatal) {
      const b = await data.call("nextBatch", { size });
      if (!b) return;
      if (ctx.cancelled || ctx.fatal) {
        const message = ctx.fatal ? "No enviada: el envío se detuvo" : "Cancelada antes de enviarse";
        return void (await data.call("setResults", { idx: b.idx, results: b.idx.map(() => ({ status: "pending", id: "", message })) }));
      }
      updateSoon();
      let results;
      try {
        results = ctx.api === "tooling" ? [await toolingCall(ctx, b)] : await restBatch(ctx, b);
      } catch (e) {
        // Con la sesión caducada, sin llamadas de API o sin red, los demás lotes fallarían igual.
        if (isFatalApiError(e) || !e.status) ctx.fatal ||= e;
        results = b.idx.map(() => ({ status: e.unknown ? "unk" : "err", id: "", message: sfMessage(e) }));
      }
      await data.call("setResults", { idx: b.idx, results });
      done += b.idx.length;
      batch++;
      failed += results.filter((r) => r.status !== "ok").length;
      show();
      updateSoon();
    }
  };
  await Promise.all(Array.from({ length: Math.min(threads, batches) }, worker));
}

async function restBatch(ctx, { idx, keys, records }) {
  const res = await sf.collectionBatch(ctx.action, ctx.obj, records || keys, { externalIdField: ctx.plan.extId, allOrNone: false, headers: ctx.headers });
  return idx.map((_, k) => (res?.[k] ? toResult(res[k], ctx.action) : { status: "unk", id: "", message: "Salesforce no devolvió el resultado de esta fila" }));
}

async function toolingCall(ctx, { keys, records }) {
  const base = `/tooling/sobjects/${encodeURIComponent(ctx.obj)}`;
  const { attributes, Id, ...body } = records?.[0] || {};
  if (ctx.action === "insert") {
    const r = await sf.request(`${base}/`, { method: "POST", body, headers: ctx.headers });
    return { status: "ok", id: r?.id || "", message: "Creado" };
  }
  const id = keys[0];
  if (ctx.action === "update") {
    await sf.request(`${base}/${encodeURIComponent(id)}`, { method: "PATCH", body, headers: ctx.headers });
    return { status: "ok", id, message: "Actualizado" };
  }
  await sf.request(`${base}/${encodeURIComponent(id)}`, { method: "DELETE", headers: ctx.headers });
  return { status: "ok", id, message: "Eliminado" };
}

// ---- Bulk API 2.0 ----
/** Divide las filas en cargas y procesa un job por carga, uno detrás de otro. */
async function runBulk(ctx) {
  const total = ctx.queued + ctx.rejected;
  let done = ctx.rejected; // filas de las cargas ya terminadas
  for (let part = 1; !ctx.cancelled && !ctx.fatal; part++) {
    progress.update({ step: `Preparando la carga ${part}…`, done, total, failed: state.counts[STATUS.err], batchName: "carga", batch: part, note: "" });
    const chunk = await data.call("nextChunk", { maxBytes: BULK_CHUNK_BYTES, maxRows: BULK_CHUNK_ROWS }, { signal: ctx.abort.signal });
    if (!chunk) return;
    progress.update({ batches: part - 1 + Math.ceil((total - done) / chunk.rows) });
    await sendChunk(ctx, chunk, { part, done, total });
    done += chunk.rows;
    await updateRows();
  }
}

/** Crea un job y sube la carga. Si la subida se corta, aborta ese job y repite la carga con otro. */
async function uploadChunk(ctx, chunk, part) {
  for (let attempt = 1; ; attempt++) {
    // Sin signal: hay que conocer el Id del job para poder abortarlo.
    const job = await sf.bulkCreateJob({ object: ctx.obj, operation: ctx.action, externalIdFieldName: ctx.plan.extId, headers: ctx.headers });
    ctx.jobId = job.id;
    claimNotice(job.id).catch(() => {}); // el aviso lo da esta página al final, no Jobs por cada carga
    if (!ctx.cancelled) {
      progress.update({ step: `Subiendo la carga ${part} (${plural(chunk.rows, "fila", "filas")}, ${fmtBytes(chunk.bytes)})…`, note: `Job ${job.id}` });
      try {
        await sf.bulkUpload(job.id, chunk.blob, { headers: ctx.headers, signal: ctx.abort.signal });
        if (!ctx.cancelled) return true;
      } catch (e) {
        if (!isAbort(e)) {
          // Sin UploadComplete Salesforce no procesa nada: repetir la carga con otro job no duplica registros.
          await abortBulk(ctx);
          ctx.jobId = null;
          if (attempt >= UPLOAD_ATTEMPTS || (e.status >= 400 && e.status < 500)) throw new Error(`No se pudo subir la carga ${part}: ${e.message.split(".")[0]}. No se procesó ninguna de sus filas.`);
          progress.update({ note: `La subida se cortó: intento ${attempt + 1} de ${UPLOAD_ATTEMPTS}…` });
          await sleep(3000 * attempt, ctx.abort.signal);
          continue;
        }
      }
    }
    await abortBulk(ctx); // se canceló: se cierra el job para no dejarlo abierto
    return false;
  }
}

async function sendChunk(ctx, chunk, { part, done, total }) {
  if (!(await uploadChunk(ctx, chunk, part))) return;
  const id = ctx.jobId;
  const note = `Job ${id}`;

  // Desde aquí el job puede estar procesándose aunque no llegue la respuesta.
  ctx.processing = true;
  await data.call("setChunk", { status: "processing" });
  updateSoon();
  try {
    await sf.bulkStart(id);
  } catch (e) {
    if (e.notStarted) {
      await abortBulk(ctx);
      await data.call("setChunk", { status: "err", message: sfMessage(e) });
    }
    throw new Error(`No se pudo confirmar el inicio del job ${id}. Compruébalo en Setup › Bulk Data Load Jobs.\n${e.message}`);
  }
  if (ctx.cancelled) await abortBulk(ctx); // se canceló mientras se confirmaba
  const onRetry = (e) => progress.update({ note: `${note} · sin respuesta de Salesforce, reintentando… (${e.message.split("\n")[0]})` });
  const failedBefore = state.counts[STATUS.err];
  if (!ctx.cancelled) progress.update({ step: `Carga ${part} en cola en Salesforce…`, note });
  let info;
  try {
    info = await sf.bulkWait(id, {
      onRetry,
      onInfo(i) {
        const step = i.state === "InProgress" ? `Salesforce está procesando la carga ${part}…` : `Carga ${part} en cola en Salesforce…`;
        progress.update({ ...(ctx.cancelled ? {} : { step }), done: done + (Number(i.numberRecordsProcessed) || 0), total, failed: failedBefore + (Number(i.numberRecordsFailed) || 0), note });
      },
    });
  } catch (e) {
    throw new Error(`Se perdió el contacto con el job ${id}, que puede seguir procesándose. Compruébalo en Setup › Bulk Data Load Jobs antes de reenviar.\n${e.message}`);
  }
  ctx.processing = false;

  progress.update({ step: `Descargando los resultados de la carga ${part}…`, note });
  let missing = "";
  for (const kind of ["successfulResults", "failedResults", "unprocessedrecords"]) {
    try {
      const buffer = await persist(() => sf.bulkResultsBuffer(id, kind), { onRetry, giveUpMs: RESULTS_GIVE_UP_MS });
      await data.call("applyBulk", { kind, buffer, state: info.state }, { transfer: [buffer] });
    } catch (e) {
      missing ||= e.message;
    }
  }
  const { counts } = await data.call("closeChunk", { state: info.state, errorMessage: info.errorMessage, missing });
  if (missing) showError(errorEl, `No se pudieron descargar todos los resultados del job ${id}: ${missing}`);
  // Si Salesforce no completó el job, no se envían las cargas que faltan.
  if (info.state !== "JobComplete" && !ctx.cancelled && counts[STATUS.queued]) {
    ctx.fatal = new Error(`el job ${id} terminó como ${info.state}${info.errorMessage ? `: ${info.errorMessage}` : ""}`);
  }
}

// ======================= Contadores y tabla =======================
function renderCounters() {
  const c = state.counts;
  $("#nQueued").textContent = c[STATUS.queued].toLocaleString();
  $("#nProcessing").textContent = c[STATUS.processing].toLocaleString();
  $("#nOk").textContent = c[STATUS.ok].toLocaleString();
  $("#nErr").textContent = (c[STATUS.err] + c[STATUS.unk]).toLocaleString();
  const has = state.count > 0;
  $("#rowsInfo").textContent = has ? `${state.visible.toLocaleString()} de ${plural(state.count, "fila visible", "filas visibles")}` : "";
}

/** Estados que ocultan los filtros. Las filas pendientes se ven siempre. */
function hiddenStatuses() {
  const hidden = ["queued", "processing", "ok", "err"].filter((s) => !state.filters.has(s)).map((s) => STATUS[s]);
  if (!state.filters.has("err")) hidden.push(STATUS.unk);
  return hidden;
}

/** Pide al worker los contadores y las filas visibles y repinta. reset: los datos son otros. */
async function updateRows({ reset = false } = {}) {
  const { counts, visible } = await data.call("summary", { hidden: hiddenStatuses() });
  state.counts = counts;
  state.visible = visible;
  renderCounters();
  pages.invalidate({ keep: !reset });
  if (reset) table.scrollToTop();
  renderHead();
  if (state.count) table.setCount(visible);
}

let updateTimer = null;
/** Repinta como mucho cuatro veces por segundo durante una importación. */
function updateSoon() {
  updateTimer ??= setTimeout(async () => {
    try {
      await updateRows();
      refreshRunState();
    } catch {
      /* el worker se detuvo: el error ya está en pantalla */
    } finally {
      updateTimer = null;
    }
  }, 250);
}

let headKey = "";
let headState = "";

/** Cabecera de la tabla; sólo se vuelven a medir las columnas si son otras. */
function renderHead() {
  const has = state.header.length > 0 && state.count > 0;
  emptyEl.hidden = has;
  grid.hidden = !has;
  if (!has) {
    table.clear();
    headKey = "";
    return;
  }
  const cols = state.header.map((c, i) => {
    const m = state.mapping[i];
    const dest = m?.use ? m.label || m.field?.name : null;
    return { text: c, cls: m?.use ? null : "null", title: dest ? `→ ${dest}` : m?.note || null };
  });
  const key = JSON.stringify([state.loadId, state.header]);
  const now = JSON.stringify(cols);
  if (key === headKey && now === headState) return;
  const row = h("tr", {},
    h("th", { class: "rownum" }, "#"), h("th", { class: "di-c-status" }, "Estado"), h("th", { class: "di-c-id" }, "Id"), h("th", { class: "di-c-msg" }, "Mensaje"),
    cols.map((c) => h("th", { class: c.cls, title: c.title }, c.text)));
  if (key === headKey) table.replaceHeader(row);
  else {
    table.setHeader(row);
    table.setCount(state.visible);
  }
  headKey = key;
  headState = now;
}

const STATUS_NAME = Object.fromEntries(Object.entries(STATUS).map(([name, code]) => [code, name]));

function rowEl({ i, cells, status, id, message }) {
  const s = STATUS_NAME[status];
  const bad = s === "err" || s === "unk";
  return h("tr", { class: bad ? "row-error" : s === "ok" ? "row-ok" : null },
    h("td", { class: "rownum" }, (i + 1).toLocaleString()),
    h("td", { class: `st st-${s === "unk" ? "err" : s}` }, STATUS_LABEL[s]),
    h("td", {}, id),
    h("td", { class: bad ? "err-msg" : "muted", title: message || null }, message),
    state.header.map((_, c) => h("td", {}, String(cells[c] ?? "").slice(0, 500))));
}

// ======================= Copiar / descargar =======================
/** Exporta en el worker lo que indican las Copy Options. to: "text" | "file". */
async function exportRows(sep, to) {
  const o = state.copyOpts;
  if (!o.status && !o.data) {
    toast("Copy Options: elige columnas de resultado, datos originales o ambos", "error");
    return null;
  }
  const n = o.visible ? state.visible : state.count;
  if (to === "text" && n > COPY_MAX) {
    toast(`El portapapeles admite hasta ${COPY_MAX.toLocaleString()} filas y hay ${n.toLocaleString()}: usa Copy Options › Descargar CSV`, "error", 6000);
    return null;
  }
  const ctl = new AbortController();
  const mine = !state.run && !progress.active; // durante una importación la barra ya está en uso
  const timer = mine && setTimeout(() => progress.start(to === "file" ? "Generando el archivo…" : "Preparando la copia…", () => ctl.abort()), 250);
  try {
    return await data.call("export", { sep, to, withStatus: o.status, withData: o.data, visible: o.visible }, {
      signal: ctl.signal,
      onProgress: (p) => mine && progress.active && progress.update({ done: p.rows, total: p.size, unit: "filas" }),
    });
  } catch (e) {
    if (!isAbort(e)) throw e;
    return null;
  } finally {
    clearTimeout(timer);
    if (mine && !state.run) progress.stop();
  }
}

async function copyResults(sep) {
  const res = await exportRows(sep, "text");
  if (!res) return;
  await copyText(res.text);
  toast(`${res.rows.toLocaleString()} filas copiadas (${sep === "\t" ? "formato Excel" : "CSV"})`);
}

async function downloadResults() {
  const res = await exportRows(",", "file");
  if (!res) return;
  download(`${state.desc?.name || "import"}-${actionEl.value}-${timestamp()}.csv`, res.file);
  toast(`${res.rows.toLocaleString()} filas descargadas`);
}

async function copyOkIds() {
  const ids = await data.call("okIds");
  if (!ids.length) return toast("Todavía no hay Ids correctos", "error");
  if (ids.length > COPY_IDS_MAX) return toast(`Hay ${ids.length.toLocaleString()} Ids y el portapapeles admite ${COPY_IDS_MAX.toLocaleString()}: usa Descargar CSV`, "error", 6000);
  await copyText(`(${ids.map((id) => `'${id}'`).join(",")})`);
  toast(`${ids.length.toLocaleString()} Ids copiados como lista IN`);
}

init();
