// Nodal Studio · Descarga de CSV en partes (lado de la página): elección de la división, descarga
// paginada de un query job y lista de los archivos generados. La usan Jobs y Data Export.
import { h } from "./ui.js";
import { Dataset } from "./dataset.js";
import { describeDates, getDates } from "./date-prefs.js";
import { abortError, persist } from "./retry.js";
import { SPLITS, getSplit, saveSplit } from "./job-store.js";

const PAGE_RECORDS = 25_000;         // registros por petición si no se sabe cuántas columnas hay
const KEEP_URL_MS = 15 * 60_000;     // un archivo grande tarda en guardarse

export const fmtMB = (bytes) =>
  bytes < 100 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;

/** Registros por petición: menos cuanto más anchas sean las filas. */
export const pageRecords = (columns) => (!columns ? PAGE_RECORDS : columns <= 10 ? 50_000 : columns <= 30 ? 25_000 : 10_000);

/** Límites de la división elegida, tal como los espera el worker. */
export function splitLimits({ split, bom }) {
  const s = SPLITS.find((x) => x.id === split);
  return { rows: s?.rows || 0, bytes: s?.bytes || 0, bom };
}

const stamp = () => {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
};

/** Account_20261222_part01.csv, o Account_20261222.csv si no hay más partes. */
export const partName = (object, number, single) =>
  `${String(object || "query").replace(/[^\w-]+/g, "_")}_${stamp()}${single ? "" : `_part${String(number).padStart(2, "0")}`}.csv`;

/** Pregunta cómo dividir el archivo. dates: formato de la página, si no es el de Options. Devuelve { split, bom } o null si se cancela. */
export async function askSplit({ title, detail, dates: own }) {
  const [saved, dates] = await Promise.all([getSplit(), own || getDates()]);
  const select = h("select", { id: "splitMode" }, SPLITS.map((s) => h("option", { value: s.id }, s.label)));
  select.value = saved.split;
  const bom = h("input", { type: "checkbox", id: "splitBom" });
  bom.checked = saved.bom;
  const go = h("button", { class: "btn btn-primary", type: "submit", value: "ok", "data-icon": "download" }, "\u00a0Descargar");
  const dialog = h("dialog", { class: "qe-dialog sp-dialog", "aria-labelledby": "splitTitle" },
    h("form", { method: "dialog", class: "sp-form" },
      h("b", { id: "splitTitle" }, title),
      detail ? h("p", { class: "muted" }, detail) : null,
      h("label", { class: "field" }, h("span", {}, "División del archivo"), select),
      h("label", { class: "switch" }, bom, h("span", { class: "slider" }), "UTF-8 con BOM (acentos correctos al abrirlo en Excel)"),
      dates.short ? h("p", { class: "muted sp-note" }, `Fechas en formato corto: ${describeDates(dates)}. Se cambia en ${own ? "el botón del calendario" : "Options"}.`) : null,
      h("p", { class: "muted sp-note" }, "Cada parte repite la fila de encabezados. Con varias partes, el navegador puede pedir permiso para descargar varios archivos."),
      h("div", { class: "dialog-foot" }, h("button", { class: "btn", type: "submit", value: "" }, "Cancelar"), go)));
  document.body.append(dialog);
  globalThis.NodalIcons.hydrate(dialog);
  // Se espera a "close" y no a "submit": quitar el formulario antes de que el navegador termine
  // de enviarlo deja el aviso "Form submission canceled because the form is not connected".
  const answer = await new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok" ? { split: select.value, bom: bom.checked } : null));
    dialog.showModal();
    go.focus();
  });
  dialog.remove();
  if (answer) saveSplit(answer).catch(() => {}); // sólo es la preferencia para la próxima vez
  return answer;
}

/**
 * Archivos generados: cada uno se descarga al llegar y queda en la lista para guardarlo otra vez
 * (el navegador puede haber bloqueado las descargas múltiples).
 */
export class PartsList {
  constructor(root) {
    this.root = root;
    this.urls = [];
    this.data = null;
    root.hidden = true;
    root.classList.add("sp-parts");
  }

  /** Quita los archivos anteriores. data: Dataset que mantiene vivos los nuevos (puede ser null). */
  reset(data = null) {
    const { urls } = this;
    if (urls.length) setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), KEEP_URL_MS);
    this.data?.dispose();
    this.data = data;
    this.urls = [];
    this.root.hidden = true;
    this.items = h("ul", {});
    this.summary = h("b", {});
    this.root.replaceChildren(
      h("div", { class: "sp-parts-head" }, this.summary, h("span", { class: "muted" }, "¿Falta alguno en Descargas? Pulsa su nombre para guardarlo otra vez."), h("span", { class: "spacer" }),
        h("button", { class: "btn btn-sm btn-icon", type: "button", "aria-label": "Quitar la lista de archivos", "data-icon": "x", onclick: () => this.reset() })),
      this.items);
    globalThis.NodalIcons.hydrate(this.root);
  }

  get count() {
    return this.urls.length;
  }

  add(name, { file, rows, bytes }) {
    const url = URL.createObjectURL(file);
    this.urls.push(url);
    const link = h("a", { href: url, download: name }, name);
    this.items.append(h("li", {}, link, h("span", { class: "muted" }, ` · ${rows.toLocaleString()} filas · ${fmtMB(bytes)}`)));
    this.summary.textContent = `${this.count} ${this.count === 1 ? "archivo" : "archivos"}`;
    this.root.hidden = false;
    link.click();
  }
}

/** CSV de los resultados de un job de ingesta con las fechas en el formato elegido. */
export async function withDates(buffer) {
  const dates = await getDates();
  if (!dates.short) return buffer;
  const data = new Dataset("split");
  try {
    return (await data.call("formatDates", { buffer, dates }, { transfer: [buffer] })).file;
  } finally {
    data.dispose();
  }
}

/**
 * Descarga los resultados de un query job por lotes (Sforce-Locator y maxRecords) y los reparte
 * en archivos. En memoria nunca hay más de dos lotes: el que se escribe y el que llega.
 * job: { id, object, columns, total } · choice: { split, bom } · onProgress({ rows, bytes, part, note })
 * Devuelve { rows, bytes, files, complete }. Al cancelar conserva las partes ya terminadas.
 */
export async function downloadJobResults(sf, job, choice, { signal, parts, onProgress }) {
  let crash = null;
  const data = new Dataset("split", { onCrash: (e) => (crash = e) });
  parts.reset(data);
  const maxRecords = pageRecords(job.columns);
  let bytes = 0;
  let writing = null;
  let last = { rows: 0, part: 1 };
  const receive = (state, final = false) => {
    last = state;
    for (const p of state.parts) parts.add(partName(job.object, p.number, final && p.number === 1), p);
  };
  const onRetry = (e) => onProgress({ note: `Sin respuesta de Salesforce, reintentando… (${e.message.split("\n")[0]})` });
  try {
    await data.call("start", { ...splitLimits(choice), dates: await getDates() });
    let locator = null;
    let received = 0;
    do {
      const page = await persist(() => sf.bulkQueryResults(job.id, { locator, maxRecords, signal }), { signal, onRetry });
      if (writing) receive(await writing);
      received += page.records;
      bytes += page.buffer.byteLength;
      writing = data.call("add", { buffer: page.buffer }, { signal, transfer: [page.buffer] });
      writing.catch(() => {}); // el fallo se recoge en el siguiente await
      locator = page.locator;
      onProgress({ rows: received, bytes, part: last.part, note: "" });
    } while (locator);
    receive(await writing);
    if (signal.aborted) throw abortError();
    receive(await data.call("finish"), true);
    if (!parts.count) throw new Error("Salesforce no devolvió ningún resultado para este job.");
    return { rows: last.rows, bytes, files: parts.count, complete: job.total == null || last.rows === job.total };
  } catch (e) {
    await writing?.catch(() => {}); // que termine de escribir antes de descartar la parte a medias
    await data.call("cancel").catch(() => {});
    if (!parts.count) parts.reset();
    throw crash || e;
  }
}
