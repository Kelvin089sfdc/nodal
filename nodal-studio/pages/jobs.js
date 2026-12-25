// Nodal Studio · Bulk Jobs: monitor de los jobs de Bulk API 2.0 de la org (consultas e ingesta).
// Lista, filtra, sigue los que están en curso, avisa al terminar, aborta y descarga resultados;
// los de consulta, repartidos en varios archivos si se pide.
import { SalesforceAPI } from "../lib/salesforce-api.js";
import { $, h, getParams, debounce, toast, setBadge, showError, hideError, copyText, download, initTopbar, loadOrgInfo } from "../lib/ui.js";
import { fmtDuration } from "../lib/notify.js";
import { isAbort } from "../lib/retry.js";
import { JobProgress } from "../lib/job-progress.js";
import { announceFinish } from "../lib/finish-alert.js";
import { bindSoundButton } from "../lib/sound-panel.js";
import { claimNotice, forgetJobs, getSplit, isJobId, recentJobs } from "../lib/job-store.js";
import { PartsList, askSplit, downloadJobResults, fmtMB, partName, withDates } from "../lib/split-download.js";

const Icons = globalThis.NodalIcons;
Icons.hydrate();

const PAGE_ROWS = 50;              // filas que se muestran (y cuyo detalle se consulta) cada vez
const DETAIL_THREADS = 5;
const POLL_MIN = 3000;
const POLL_MAX = 30_000;
const POLL_HIDDEN = 15_000;        // con la pestaña oculta se consulta menos
const LIST_EVERY = 60_000;         // mientras hay jobs en curso también se buscan jobs nuevos
const OPEN_MAX_AGE = 60 * 60_000;  // un job abierto hace más de una hora está abandonado: no se sigue
const RESULTS = [
  { kind: "successfulResults", label: "Correctos", tip: "Descargar successfulResults" },
  { kind: "failedResults", label: "Fallidos", tip: "Descargar failedResults, con el error de cada fila" },
  { kind: "unprocessedrecords", label: "Sin procesar", tip: "Descargar unprocessedRecords" },
];
const FINAL = new Set(["JobComplete", "Failed", "Aborted"]);
const BADGE = { JobComplete: "badge-success", Failed: "badge-error", Aborted: "badge-neutral", InProgress: "badge-info", UploadComplete: "badge-info", Open: "badge-neutral" };

const params = getParams();
const host = params.get("host");
const errorEl = $("#error");
const statusEl = $("#status");
const detailEl = $("#detail");

let sf = null;
const jobs = new Map(); // id → { id, kind, info, seen, mine, soql, columns }
const state = {
  kind: "",
  shown: PAGE_ROWS,
  download: null,       // AbortController de la descarga en curso
  detailId: null,
  truncated: false,
  listAt: 0,
  busy: false,
  timer: null,
  wait: POLL_MIN,
};
const progress = new JobProgress($("#job"));
const parts = new PartsList($("#parts"));

// ======================= Inicio =======================
async function init() {
  initTopbar(host, "jobs");
  bindSoundButton($("#soundBtn"), host);
  document.querySelectorAll("[data-kind]").forEach((b) => b.addEventListener("click", () => {
    state.kind = b.dataset.kind;
    document.querySelectorAll("[data-kind]").forEach((x) => {
      x.classList.toggle("active", x === b);
      x.setAttribute("aria-pressed", String(x === b));
    });
    filtersChanged();
  }));
  $("#stateFilter").addEventListener("change", filtersChanged);
  $("#onlyMine").addEventListener("change", filtersChanged);
  $("#search").addEventListener("input", debounce(filtersChanged, 120));
  $("#refreshBtn").addEventListener("click", () => refresh());
  $("#moreBtn").addEventListener("click", () => {
    state.shown += PAGE_ROWS;
    render();
    loadDetails();
  });
  $("#detailClose").addEventListener("click", () => detailEl.close());
  detailEl.addEventListener("close", () => (state.detailId = null));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && sf && Date.now() - state.listAt > LIST_EVERY) refresh();
  });
  window.addEventListener("beforeunload", (e) => {
    if (state.download) e.preventDefault();
  });
  setInterval(updateClocks, 1000);
  if (!host) {
    setBadge(statusEl, "error", "Sin org");
    $("#empty").textContent = "";
    return showError(errorEl, "Abre esta página desde el panel lateral de Nodal Studio dentro de Salesforce.");
  }
  await refresh();
  const wanted = params.get("job");
  if (jobs.has(wanted)) openDetail(jobs.get(wanted));
}

// ======================= Datos =======================
const isFinal = (j) => FINAL.has(j.info.state);
const startOf = (j) => Date.parse(String(j.info.createdDate || "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) || 0;
const endOf = (j) => (isFinal(j) && Date.parse(String(j.info.systemModstamp || "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"))) || 0;
const isRunning = (j) => !isFinal(j) && (j.info.state !== "Open" || Date.now() - startOf(j) < OPEN_MAX_AGE);
/** Hay que consultarlo: sigue en curso, o el listado dice que terminó y falta leer el resultado y avisar. */
const isPending = (j) => isRunning(j) || (!!j.watched && isFinal(j));
const elapsed = (j) => Math.max(0, (endOf(j) || Date.now()) - startOf(j));

function merge(kind, info, extra = {}) {
  const j = jobs.get(info.id) || { id: info.id, kind, info: {}, seen: null };
  Object.assign(j, extra);
  j.info = { ...j.info, ...info };
  if (isRunning(j)) j.watched = true; // visto en curso desde esta página: se avisará al terminar
  jobs.set(j.id, j);
  return j;
}

/** Lee los jobs de la org y los lanzados desde aquí, y pone en marcha el seguimiento. */
async function refresh() {
  if (state.busy || !host) return;
  state.busy = true;
  clearTimeout(state.timer);
  $("#refreshBtn").disabled = true;
  if (!jobs.size) setBadge(statusEl, "info", "Cargando…");
  try {
    if (!sf) {
      sf = await SalesforceAPI.connect(host); // Actualizar también sirve para reintentar la conexión
      loadOrgInfo(sf);
    }
    await loadList();
    render();
    const { failure } = await loadDetails();
    await noticeAway();
    if (failure) showError(errorEl, `No se pudo leer el detalle de algunos jobs: ${failure.message}`);
  } catch (e) {
    showError(errorEl, e.message);
    if (!jobs.size) $("#empty").textContent = "No se pudieron leer los jobs.";
  } finally {
    state.busy = false;
    $("#refreshBtn").disabled = false;
  }
  state.wait = POLL_MIN;
  schedule();
}

async function loadList() {
  const [mine, query, ingest] = await Promise.allSettled([recentJobs(sf.orgId), sf.bulkJobs("query"), sf.bulkJobs("ingest")]);
  state.listAt = Date.now();
  const failed = [query, ingest].filter((r) => r.status === "rejected");
  if (failed.length === 2) throw failed[0].reason;
  if (failed.length) showError(errorEl, `No se pudieron leer los jobs de tipo ${query.status === "rejected" ? "Query" : "Ingest"}: ${failed[0].reason.message}`);
  else hideError(errorEl);
  state.truncated = [query, ingest].some((r) => r.value?.truncated);
  for (const [kind, res] of [["query", query], ["ingest", ingest]]) for (const r of res.value?.records || []) merge(kind, r);
  for (const m of mine.value || []) {
    // Puede no estar en el listado: los permisos del usuario deciden qué jobs ve.
    const known = jobs.has(m.id);
    const info = known ? { id: m.id } : { id: m.id, object: m.object, operation: m.operation, state: "UploadComplete", createdDate: new Date(m.createdAt).toISOString() };
    const j = merge("query", info, { mine: true, soql: m.soql, columns: m.columns });
    if (!known) j.watched = false; // el estado real lo dirá su detalle
  }
  $("#updated").textContent = `Actualizado ${new Date().toLocaleTimeString()}`;
}

/** Registros, errores y tiempos: el listado no los incluye y hay que pedirlos job a job. */
async function loadDetails(list = visibleJobs().slice(0, state.shown).filter((j) => isPending(j) || j.seen !== j.info.state)) {
  const queue = [...list];
  const gone = [];
  let failure = null;
  let changed = false;
  const finished = [];
  const work = async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      try {
        const info = await (j.kind === "query" ? sf.bulkQueryJob(j.id) : sf.bulkJob(j.id));
        if (info.state !== j.info.state || info.numberRecordsProcessed !== j.info.numberRecordsProcessed) changed = true;
        merge(j.kind, info);
        j.seen = info.state;
        if (j.watched && isFinal(j)) {
          j.watched = false;
          finished.push(j);
        }
      } catch (e) {
        if (e.status === 404) gone.push(j.id);
        else failure = e;
      }
    }
  };
  await Promise.all(Array.from({ length: DETAIL_THREADS }, work));
  if (gone.length) {
    gone.forEach((id) => jobs.delete(id));
    await forgetJobs(gone);
  }
  render();
  for (const j of finished) await announce(j);
  return { changed, failure };
}

// ======================= Seguimiento =======================
function schedule() {
  clearTimeout(state.timer);
  const n = [...jobs.values()].filter(isPending).length;
  if (!sf) return setBadge(statusEl, "error", "Sin sesión");
  if (!n) return setBadge(statusEl, "neutral", "Ningún job en curso");
  setBadge(statusEl, "info", `${n} en curso`);
  state.timer = setTimeout(poll, document.hidden ? Math.max(POLL_HIDDEN, state.wait) : state.wait);
}

/** Consulta los jobs en curso: a menudo mientras avanzan y cada vez menos si no hay cambios. */
async function poll() {
  if (state.busy) return schedule();
  state.busy = true;
  try {
    if (Date.now() - state.listAt > LIST_EVERY) await loadList();
    const { changed, failure } = await loadDetails([...jobs.values()].filter(isPending));
    state.wait = changed ? POLL_MIN : Math.min(POLL_MAX, state.wait * 1.4);
    if (failure) throw failure;
    $("#updated").textContent = `Actualizado ${new Date().toLocaleTimeString()}`;
  } catch (e) {
    state.wait = POLL_MAX;
    $("#updated").textContent = `Sin respuesta de Salesforce, reintentando… (${e.message.split("\n")[0]})`;
  } finally {
    state.busy = false;
  }
  schedule();
}

const describe = (j) => `${j.kind === "query" ? "Query" : j.info.operation || "Ingest"} de ${j.info.object || "SOQL"}`;

/** Avisos al terminar un job que se estaba siguiendo (una sola pestaña avisa). */
async function announce(j) {
  if (j.info.state === "Aborted" || !(await claimNotice(j.id))) return;
  const ok = j.info.state === "JobComplete";
  const n = Number(j.info.numberRecordsProcessed) || 0;
  const failed = Number(j.info.numberRecordsFailed) || 0;
  const title = `${describe(j)}: ${ok ? "completado" : "falló"}`;
  const message = ok
    ? `${n.toLocaleString()} registros${failed ? `, ${failed.toLocaleString()} con error,` : ""} en ${fmtDuration(elapsed(j))}`
    : String(j.info.errorMessage || "Salesforce detuvo el job.").split("\n")[0];
  const shown = await announceFinish({ event: j.kind === "query" ? "export" : "import", ok, ms: elapsed(j), title, message, context: `${j.id} · ${sf.apiHost}` });
  if (!shown) toast(`${title} · ${message}`, ok ? "success" : "error", 5000); // por debajo del umbral o sin tarjeta
}

/** Jobs lanzados desde Data Export que terminaron sin ninguna página de Nodal Studio abierta. */
async function noticeAway() {
  const done = [];
  for (const j of jobs.values()) if (j.mine && isFinal(j) && j.info.state !== "Aborted" && (await claimNotice(j.id))) done.push(j);
  if (done.length === 1) toast(`El ${describe(done[0])} terminó: ${done[0].info.state}`, done[0].info.state === "Failed" ? "error" : "info", 5000);
  else if (done.length) toast(`${done.length} jobs lanzados desde Nodal Studio han terminado`, "info", 5000);
}

// ======================= Tabla =======================
function visibleJobs() {
  const q = $("#search").value.trim().toLowerCase();
  const want = $("#stateFilter").value;
  const mine = $("#onlyMine").checked;
  return [...jobs.values()]
    .filter((j) =>
      (!state.kind || j.kind === state.kind) && (!mine || j.mine) &&
      (!want || (want === "InProgress" ? !isFinal(j) : j.info.state === want)) &&
      (!q || j.id.toLowerCase().includes(q) || String(j.info.object || "").toLowerCase().includes(q)))
    .sort((a, b) => startOf(b) - startOf(a));
}

function filtersChanged() {
  state.shown = PAGE_ROWS;
  render();
  if (sf) loadDetails();
}

const rowCache = new Map(); // id → { key, tr }: sólo se vuelven a crear las filas que cambian

function render() {
  const list = visibleJobs();
  const shown = list.slice(0, state.shown);
  const rows = shown.map((j) => {
    const key = JSON.stringify([j.info, j.seen, j.mine, !!state.download]);
    const hit = rowCache.get(j.id);
    if (hit?.key === key) return hit.tr;
    const tr = rowEl(j);
    rowCache.set(j.id, { key, tr });
    return tr;
  });
  const body = $("#rows");
  if (rows.length !== body.children.length || rows.some((r, i) => body.children[i] !== r)) body.replaceChildren(...rows);
  $("#grid").hidden = !rows.length;
  const empty = $("#empty");
  empty.hidden = !!rows.length;
  if (!rows.length && state.listAt) empty.textContent = jobs.size ? "Ningún job coincide con los filtros." : "No hay jobs de Bulk API 2.0 recientes. Lanza uno desde Export con «Enviar a Jobs».";
  $("#count").textContent = list.length ? `${shown.length.toLocaleString()} de ${list.length.toLocaleString()} jobs${state.truncated ? " (la org tiene más: se muestran los primeros que devuelve Salesforce)" : ""}` : "";
  $("#moreBtn").hidden = list.length <= shown.length;
  updateClocks();
  const open = state.detailId && jobs.get(state.detailId);
  if (open) renderDetail(open);
}

const number = (v) => (v == null ? "—" : Number(v).toLocaleString());
const shortWhen = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—");
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—");

function button(label, icon, tip, onclick, cls = "") {
  return h("button", { class: `btn btn-sm ${cls}`, type: "button", title: tip, "aria-label": label ? null : tip, "data-icon": icon, onclick }, label && icon ? `\u00a0${label}` : label || null);
}

/** Acciones disponibles según el tipo y el estado del job. */
function actionsOf(j) {
  const out = [];
  if (!isFinal(j)) out.push(button("Abortar", "stop", "Abortar el job en Salesforce", () => abortJob(j), "btn-destructive-text"));
  else if (j.kind === "query") {
    if (j.info.state === "JobComplete") out.push(button("Descargar", "download", "Descargar los resultados en CSV, en uno o varios archivos", () => downloadQuery(j)));
  } else {
    out.push(h("div", { class: "btn-group", role: "group", "aria-label": "Descargar resultados" },
      RESULTS.map((r, i) => button(r.label, i ? null : "download", r.tip, () => downloadIngest(j, r)))));
  }
  if (state.download) out.flatMap((el) => (el.matches("button") ? [el] : [...el.children])).forEach((b) => (b.disabled = isFinal(j)));
  return out;
}

const badge = (j) => h("span", { class: `badge ${BADGE[j.info.state] || "badge-neutral"}`, title: j.info.errorMessage || null }, j.info.state || "—");

function rowEl(j) {
  const failed = Number(j.info.numberRecordsFailed) || 0;
  const tr = h("tr", { class: j.info.state === "Failed" ? "row-error" : null },
    h("td", {}, h("button", { class: "jb-id", type: "button", title: "Ver el detalle", onclick: () => openDetail(j) }, j.id), j.mine ? h("span", { class: "jb-mine", title: "Lanzado desde Nodal Studio" }, "Nodal Studio") : null),
    h("td", {}, j.kind === "query" ? "Query" : "Ingest"),
    h("td", {}, j.info.object || "—"),
    h("td", {}, j.info.operation || "—"),
    h("td", {}, badge(j)),
    h("td", { class: "num" }, number(j.info.numberRecordsProcessed)),
    h("td", { class: `num${failed ? " jb-bad" : ""}` }, j.kind === "query" ? "—" : number(j.info.numberRecordsFailed)),
    h("td", { title: when(startOf(j)) }, shortWhen(startOf(j))),
    h("td", { title: when(endOf(j)) }, shortWhen(endOf(j))),
    h("td", { class: "num", "data-clock": j.id }),
    h("td", {}, h("div", { class: "jb-actions" }, button("", "info", "Ver el detalle y el error", () => openDetail(j), "btn-icon"), actionsOf(j))));
  Icons.hydrate(tr);
  return tr;
}

/** El tiempo de los jobs en curso avanza sin volver a consultar nada. */
function updateClocks() {
  document.querySelectorAll("[data-clock]").forEach((el) => {
    const j = jobs.get(el.dataset.clock);
    const text = !j || (!isFinal(j) && !isRunning(j)) ? "—" : fmtDuration(elapsed(j));
    if (el.textContent !== text) el.textContent = text;
  });
}

// ======================= Detalle =======================
function openDetail(j) {
  state.detailId = j.id;
  renderDetail(j);
  if (!detailEl.open) detailEl.showModal();
  if (sf && j.seen !== j.info.state) loadDetails([j]);
}

function renderDetail(j) {
  const i = j.info;
  const ms = (v) => (v == null ? null : fmtDuration(Number(v)));
  $("#detailTitle").textContent = describe(j);
  const facts = [
    ["Job ID", h("button", { class: "jb-id", type: "button", title: "Copiar el Job ID", onclick: () => copyText(j.id).then(() => toast("Job ID copiado")) }, j.id)],
    ["Estado", badge(j)],
    ["Objeto", i.object],
    ["Operación", i.operation],
    ["External Id", i.externalIdFieldName],
    ["Registros procesados", number(i.numberRecordsProcessed)],
    ["Registros fallidos", j.kind === "ingest" ? number(i.numberRecordsFailed) : null],
    ["Inicio", when(startOf(j))],
    ["Fin", when(endOf(j))],
    ["Tiempo total", h("span", { "data-clock": j.id })],
    ["Procesamiento en Salesforce", ms(i.totalProcessingTime)],
    ["De ellos, en triggers y flujos", ms(i.apexProcessingTime)],
    ["Reintentos", i.retries ? number(i.retries) : null],
    ["Versión de API", i.apiVersion],
    ["Creado por", i.createdById],
  ].filter(([, v]) => v != null && v !== "");
  $("#detailBody").replaceChildren(
    i.errorMessage ? h("pre", { class: "alert-error" }, i.errorMessage) : "",
    h("dl", { class: "jb-facts" }, facts.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
    j.soql ? h("div", {}, h("b", {}, "Consulta"), h("pre", { class: "jb-soql" }, j.soql)) : "",
    h("div", { class: "jb-actions" }, actionsOf(j),
      h("a", { class: "btn btn-sm", href: sf ? sf.setupUrl(`AsyncApiJobStatus/page?address=%2F${j.id}`) : null, target: "_blank", rel: "noopener", "data-icon": "external" }, "\u00a0Abrir en Setup"))
  );
  Icons.hydrate($("#detailBody"));
  updateClocks();
}

// ======================= Acciones =======================
async function abortJob(j) {
  const extra = j.kind === "ingest" ? "\n\nLos registros que ya se han procesado no se deshacen." : "";
  if (!confirm(`¿Abortar en Salesforce el job ${j.id} (${describe(j)})?${extra}`)) return;
  try {
    const info = await (j.kind === "query" ? sf.bulkQueryAbort(j.id) : sf.bulkSetState(j.id, "Aborted"));
    merge(j.kind, { id: j.id, state: info?.state || "Aborted" });
    toast(`Job ${j.id} abortado`, "info");
  } catch (e) {
    toast(`No se pudo abortar el job ${j.id}: ${e.message}`, "error", 6000);
  }
  await loadDetails([j]);
  schedule();
}

/** Ejecuta una descarga con barra de progreso y Cancelar. Sólo hay una a la vez. */
async function withDownload(step, fn) {
  if (state.download) return;
  detailEl.close();
  const ctl = (state.download = new AbortController());
  hideError(errorEl);
  progress.start(step, () => {
    progress.cancelling();
    ctl.abort();
  });
  render();
  try {
    await fn(ctl.signal);
  } catch (e) {
    if (isAbort(e)) toast(`Descarga cancelada${parts.count ? `: quedan guardadas ${parts.count} partes completas` : ""}`, "info", 5000);
    else showError(errorEl, `No se pudo completar la descarga: ${e.message}${e.status === 404 || e.status === 400 ? "\nSalesforce conserva los resultados de un job durante 7 días." : ""}`);
  } finally {
    progress.stop();
    state.download = null;
    render();
  }
}

async function downloadQuery(j) {
  if (state.download) return;
  const total = j.info.numberRecordsProcessed == null ? null : Number(j.info.numberRecordsProcessed);
  const choice = await askSplit({ title: `Descargar ${j.info.object || "resultados"}`, detail: total == null ? `Job ${j.id}` : `${total.toLocaleString()} registros · Job ${j.id}` });
  if (!choice) return;
  await withDownload("Descargando los resultados…", async (signal) => {
    let bytes = 0;
    let note = "";
    const res = await downloadJobResults(sf, { id: j.id, object: j.info.object, columns: j.columns, total }, choice, {
      signal,
      parts,
      onProgress: (p) => {
        bytes = p.bytes ?? bytes;
        note = p.note ?? note;
        progress.update({ ...(p.rows != null && { done: p.rows }), total, batchName: "parte", ...(p.part && { batch: p.part }), note: [fmtMB(bytes), note].filter(Boolean).join(" · ") });
      },
    });
    toast(`${res.rows.toLocaleString()} filas descargadas en ${res.files} ${res.files === 1 ? "archivo" : "archivos"} (${fmtMB(res.bytes)})`, "success", 5000);
    if (!res.complete) showError(errorEl, `Salesforce informó de ${total.toLocaleString()} registros y se recibieron ${res.rows.toLocaleString()}. Repite la descarga antes de dar los archivos por completos. Job ${j.id}.`);
  });
}

async function downloadIngest(j, { kind, label }) {
  await withDownload(`Descargando: ${label.toLowerCase()}…`, async (signal) => {
    const buffer = await sf.bulkResultsBuffer(j.id, kind, { signal });
    const { bom } = await getSplit();
    // Sin registros, Salesforce devuelve sólo la fila de encabezados o nada.
    const bytes = new Uint8Array(buffer);
    const head = bytes.indexOf(10);
    if (head < 0 || head >= bytes.length - 1) return toast(`El job ${j.id} no tiene registros en «${label}»`, "info");
    const name = partName(`${j.info.object || "job"}_${j.info.operation || "ingest"}_${kind}`, 1, true);
    // Los fallidos y sin procesar se vuelven a importar: sus fechas quedan como las dio Salesforce.
    const body = kind === "successfulResults" ? await withDates(buffer) : buffer;
    const file = new Blob([bom ? "\uFEFF" : "", body], { type: "text/csv;charset=utf-8" });
    download(name, file);
    toast(`${name} descargado (${fmtMB(file.size)})`);
  });
}

if (params.get("job") && !isJobId(params.get("job"))) params.delete("job");
init();
