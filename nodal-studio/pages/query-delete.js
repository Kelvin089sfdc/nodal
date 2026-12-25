// Nodal Studio · Data Export · Eliminar los registros de los resultados
// Confirmación obligatoria (objeto, número exacto y Papelera de reciclaje), borrado en
// lotes con sObject Collections (200 por llamada) o Bulk API 2.0 para volúmenes grandes
// (Tooling API: registro a registro), progreso en vivo con Detener y resumen final con
// el Id y el mensaje de Salesforce de cada registro que falló.
import { isFatalApiError } from "../lib/salesforce-api.js";
import { claimNotice } from "../lib/job-store.js";
import { h, copyText, toast, parseDelimited, toDelimited, isProductionOrUnknown, productionWarning } from "../lib/ui.js";

const Icons = globalThis.NodalIcons;
const BULK_FROM = 2000;  // desde aquí se propone Bulk API 2.0 (recomendación de Salesforce)
const TYPE_FROM = 10;           // desde aquí hay que escribir el objeto para confirmar (en Producción, siempre)
const BATCH = 200;              // máximo de sObject Collections
const JOB_IDS = 250_000;        // Ids por job de Bulk API 2.0
const FAIL_ROWS = 500;          // errores que se pintan en el resumen (el resto, con Copiar)

const fmt = (n) => Number(n || 0).toLocaleString();
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;
const errText = (errors, fallback = "Error desconocido") =>
  (errors || []).map((x) => `${x.statusCode || x.errorCode || "ERROR"}${x.fields?.length ? ` [${x.fields.join(", ")}]` : ""}: ${x.message}`).join("\n") || fallback;

/**
 * Abre el diálogo de borrado de `ids` (únicos) del objeto `sobject`.
 * onApplied({ deleted:Set<Id>, errors:Map<Id,mensaje> }) se llama al terminar (también si se detiene).
 * Devuelve una promesa que se resuelve al cerrar el diálogo.
 */
export function openDeleteDialog({ sf, sobject, tooling = false, ids, totalRows, filtered, onApplied, onRerun }) {
  return new Promise((resolve) => {
    const n = ids.length;
    let stage = "confirm";
    let method = tooling ? "tooling" : n > BULK_FROM ? "bulk" : "rest";
    let stopRequested = false;

    const titleId = `qeDelTitle${Date.now()}`;
    const title = h("b", { id: titleId }, "Eliminar registros");
    const closeBtn = h("button", { class: "btn btn-sm btn-ghost btn-icon", type: "button", "aria-label": "Cerrar", "data-icon": "x" });
    const body = h("div", { class: "qe-del-body" });
    const actions = h("div", { class: "dialog-foot" });
    const dialog = h("dialog", { class: "qe-dialog qe-del-dialog", "aria-labelledby": titleId },
      h("div", { class: "json-bar" }, h("span", { class: "qe-del-head-icon", "data-icon": "trash" }), title, h("span", { class: "spacer" }), closeBtn),
      body,
      actions);
    document.body.append(dialog);

    /** Sustituye el contenido y los botones del diálogo (con íconos hidratados). */
    const show = (nodes, buttons) => {
      body.replaceChildren(...nodes.filter(Boolean));
      actions.replaceChildren(...buttons.filter(Boolean));
      Icons?.hydrate(dialog);
    };
    // Se desmonta en el acto al cerrar con un botón (el evento "close" llega después)
    // y también al cerrar con Esc fuera del borrado.
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      dialog.remove();
      resolve();
    };
    const finish = () => {
      if (dialog.open) dialog.close();
      settle();
    };
    closeBtn.addEventListener("click", () => stage !== "running" && finish());
    dialog.addEventListener("cancel", (e) => stage === "running" && e.preventDefault());
    dialog.addEventListener("close", () => {
      if (stage === "running" && !settled) return dialog.showModal(); // no se cierra a mitad del borrado
      settle();
    });

    // ======================= 1. Confirmación =======================
    function renderConfirm() {
      const objTag = h("code", { class: "qe-del-obj" }, sobject);
      const scope = filtered
        ? `Filas visibles con el filtro actual (de ${plural(totalRows, "resultado", "resultados")}).`
        : `Todas las filas de los resultados.`;
      const warn = tooling
        ? "Tooling API: los registros se eliminan uno a uno y no pasan por la Papelera de reciclaje. El borrado es definitivo."
        : "Los registros se envían a la Papelera de reciclaje de Salesforce, donde se pueden restaurar durante 15 días. Los registros que dependan de ellos en una relación principal-detalle también se eliminan.";

      const methods = tooling ? null : h("fieldset", { class: "qe-del-methods" },
        h("legend", {}, "Método"),
        methodCard("rest", "REST · sObject Collections", `${plural(Math.ceil(n / BATCH), "llamada", "llamadas")} de hasta ${BATCH} · progreso por lote`),
        methodCard("bulk", "Bulk API 2.0", `${n > JOB_IDS ? plural(Math.ceil(n / JOB_IDS), "job asíncrono", "jobs asíncronos") : "Un job asíncrono"} · recomendado desde ${fmt(BULK_FROM)} registros`));

      const inProduction = isProductionOrUnknown();
      const needType = inProduction || n > TYPE_FROM;
      const input = needType ? h("input", { type: "text", class: "qe-del-input", autocomplete: "off", spellcheck: "false", placeholder: sobject, "aria-label": `Escribe ${sobject} para confirmar` }) : null;
      const confirmBtn = h("button", { class: "btn btn-destructive", type: "button", "data-icon": "trash", disabled: needType }, "\u00a0Confirmar eliminación");
      const cancelBtn = h("button", { class: "btn", type: "button" }, "Cancelar");
      const ready = () => !needType || input.value.trim().toLowerCase() === sobject.toLowerCase();
      input?.addEventListener("input", () => {
        confirmBtn.disabled = !ready();
        input.classList.toggle("ok", ready());
      });
      input?.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && ready()) {
          e.preventDefault();
          run();
        }
      });
      cancelBtn.addEventListener("click", finish);
      confirmBtn.addEventListener("click", () => ready() && run());

      show([
        h("div", { class: "qe-del-hero" },
          h("span", { class: "qe-del-count" }, fmt(n)),
          h("span", {}, n === 1 ? "registro de " : "registros de ", objTag, " se eliminarán")),
        h("p", { class: "qe-del-sub" }, scope),
        inProduction ? h("div", { class: "qe-del-warn", role: "alert" }, h("b", {}, `${productionWarning()} Org: ${sf.apiHost}`)) : null,
        h("div", { class: "qe-del-warn", role: "note" }, h("span", { "data-icon": "alert" }), h("span", {}, warn)),
        methods,
        needType ? h("label", { class: "qe-del-type" }, h("span", {}, "Escribe ", h("b", {}, sobject), " para confirmar"), input) : null,
      ], [cancelBtn, confirmBtn]);
      (input || cancelBtn).focus();
    }

    function methodCard(value, name, desc) {
      const radio = h("input", { type: "radio", name: "qeDelMethod", value, checked: method === value });
      radio.addEventListener("change", () => (method = value));
      return h("label", { class: "qe-del-method" }, radio, h("span", { class: "qe-del-method-face" }, h("b", {}, name), h("small", {}, desc)));
    }

    // ======================= 2. Ejecución =======================
    const deleted = new Set();
    const errors = new Map();
    const unknown = new Set(); // enviados sin respuesta: pueden estar eliminados o no
    let abortJob = null;       // Bulk: aborta el job en curso
    let processed = 0;
    let live = null; // Bulk: contadores del job mientras se procesa { ok, err }
    let fatal = null;
    let jobNote = "";
    const bar = h("div");
    const progress = h("div", { class: "progress qe-del-progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(n), "aria-label": "Progreso del borrado" }, bar);
    const statusLine = h("p", { class: "qe-del-sub", "aria-live": "polite" });
    const counts = h("div", { class: "qe-del-stats" });

    function update(text) {
      bar.style.width = `${n ? Math.min(100, (processed / n) * 100) : 0}%`;
      progress.setAttribute("aria-valuenow", String(processed));
      counts.replaceChildren(
        h("span", { class: "qe-del-stat" }, h("b", {}, `${fmt(processed)} / ${fmt(n)}`), " procesados"),
        h("span", { class: "qe-del-stat ok" }, h("i"), `${fmt(live ? live.ok : deleted.size)} eliminados`),
        h("span", { class: "qe-del-stat err" }, h("i"), `${fmt(live ? live.err : errors.size)} con error`));
      if (text != null) statusLine.textContent = text;
    }

    async function run() {
      stage = "running";
      title.textContent = `Eliminando registros de ${sobject}…`;
      const stopBtn = h("button", { class: "btn", type: "button", "data-icon": "stop" }, "\u00a0Detener");
      stopBtn.addEventListener("click", () => {
        stopRequested = true;
        stopBtn.disabled = true;
        stopBtn.lastChild.textContent = "\u00a0Deteniendo…";
        update(method === "bulk" ? "Abortando el job de Bulk API 2.0…" : "Se detendrá al terminar el lote en curso…");
        abortJob?.();
      });
      closeBtn.disabled = true;
      show([counts, progress, statusLine], [stopBtn]);
      stopBtn.focus();
      update(method === "bulk" ? "Creando el job de Bulk API 2.0…" : "Enviando el primer lote…");
      try {
        if (method === "bulk") await runBulk();
        else if (method === "tooling") await runTooling();
        else await runRest();
      } catch (err) {
        fatal = err.message || String(err);
      }
      stage = "done";
      closeBtn.disabled = false;
      onApplied?.({ deleted, errors });
      renderSummary();
    }

    async function runRest() {
      for (let i = 0; i < n; i += BATCH) {
        if (stopRequested) break;
        const batch = ids.slice(i, i + BATCH);
        update(`Lote ${fmt(i / BATCH + 1)} de ${fmt(Math.ceil(n / BATCH))} · sObject Collections`);
        const res = await sf.collectionBatch("delete", sobject, batch, { allOrNone: false }).catch((err) => {
          if (err.unknown) batch.forEach((id) => unknown.add(id));
          throw err;
        });
        batch.forEach((id, k) => {
          const r = res?.[k];
          if (r?.success) deleted.add(id);
          else errors.set(id, errText(r?.errors));
        });
        processed += batch.length;
        update();
      }
    }

    async function runTooling() {
      for (const id of ids) {
        if (stopRequested) break;
        try {
          await sf.deleteRecord(sobject, id, { tooling: true });
          deleted.add(id);
        } catch (err) {
          if (err.unknown) unknown.add(id);
          if (err.unknown || !err.status || isFatalApiError(err)) throw err;
          errors.set(id, errText(err.errors, err.message));
        }
        processed++;
        update(`Tooling API · registro ${fmt(processed)} de ${fmt(n)}`);
      }
    }

    /** Bulk API 2.0: un job por cada JOB_IDS registros, uno detrás de otro. */
    async function runBulk() {
      for (let i = 0; i < n && !stopRequested && !fatal; i += JOB_IDS) await runJob(ids.slice(i, i + JOB_IDS));
    }

    async function runJob(part) {
      const before = deleted.size + errors.size; // registros de los jobs anteriores
      const okBefore = deleted.size;
      const errBefore = errors.size;
      const job = await sf.bulkCreateJob({ object: sobject, operation: "delete" });
      jobNote = `Job ${job.id}`;
      claimNotice(job.id).catch(() => {}); // el resultado se muestra aquí, no hace falta que avise Jobs
      const abort = () => sf.bulkSetState(job.id, "Aborted").catch((err) => {
        update(`No se pudo abortar el job ${job.id} (${err.message}). Se sigue comprobando su estado…`);
      });
      if (stopRequested) return abort();
      update(`Subiendo ${plural(part.length, "Id", "Ids")} al job ${job.id}…`);
      try {
        await sf.bulkUpload(job.id, `Id\n${part.join("\n")}\n`);
      } catch (err) {
        await abort(); // sin UploadComplete no se procesa nada: se cierra para no dejarlo abierto
        throw err;
      }
      if (stopRequested) return abort();

      let info;
      try {
        await sf.bulkStart(job.id);
        update(`Job ${job.id} · en cola de procesamiento en Salesforce…`);
        abortJob = abort;
        if (stopRequested) await abort();
        info = await sf.bulkWait(job.id, {
          onInfo(i) {
            const now = Math.min(part.length, Number(i.numberRecordsProcessed) || 0);
            const failedNow = Number(i.numberRecordsFailed) || 0;
            processed = before + now;
            live = { ok: okBefore + Math.max(0, now - failedNow), err: errBefore + failedNow };
            update(`Job ${job.id} · ${i.state}`);
          },
          onRetry: (err) => update(`Job ${job.id} · sin respuesta de Salesforce, reintentando… (${err.message})`),
        });
      } catch (err) {
        live = null;
        if (err.notStarted) {
          await abort(); // para no dejarlo abierto en Salesforce
          throw new Error(`Salesforce no aceptó iniciar el job ${job.id}: no eliminó ninguno de sus registros.\n${err.message}`);
        }
        part.forEach((id) => unknown.add(id));
        throw new Error(`Se perdió el contacto con el job ${job.id}, que puede seguir eliminando registros. Compruébalo en Setup › Bulk Data Load Jobs.\n${err.message}`);
      } finally {
        abortJob = null;
      }

      jobNote = `Job ${job.id} · ${info.state}`;
      if (info.state === "Failed") fatal = info.errorMessage || "El job de Bulk API 2.0 falló.";
      update("Descargando los resultados del job…");
      const missing = [];
      const read = async (kind, fn) => {
        let text;
        try {
          text = await sf.bulkResults(job.id, kind);
        } catch (err) {
          missing.push(err.message);
          return;
        }
        const { rows } = parseDelimited(text);
        if (rows.length < 2) return;
        const head = rows[0];
        const idCol = head.indexOf("Id") >= 0 ? head.indexOf("Id") : head.indexOf("sf__Id");
        const errCol = head.indexOf("sf__Error");
        for (const r of rows.slice(1)) if (r[idCol]) fn(r[idCol], r[errCol]);
      };
      await read("successfulResults", (id) => deleted.add(id));
      await read("failedResults", (id, msg) => errors.set(id, msg || "Error sin detalle"));
      if (missing.length) {
        for (const id of part) if (!deleted.has(id) && !errors.has(id)) unknown.add(id);
        fatal = [fatal, `El job terminó (${fmt(live?.ok)} eliminados y ${fmt(live?.err)} con error según Salesforce), pero no se pudo descargar todo el detalle: ${missing[0]}`].filter(Boolean).join("\n");
      }
      live = null;
      processed = Math.min(n, deleted.size + errors.size);
      update("");
    }

    // ======================= 3. Resumen =======================
    function renderSummary() {
      const ok = deleted.size;
      const bad = errors.size;
      const lost = unknown.size;
      const skipped = Math.max(0, n - ok - bad - lost);
      const clean = !bad && !lost && !skipped && !fatal;
      title.textContent = clean ? "Registros eliminados" : "Eliminación terminada con incidencias";

      const fails = [...errors];
      const failTable = bad ? h("div", { class: "qe-del-fails" },
        h("table", {},
          h("thead", {}, h("tr", {}, h("th", {}, "Id"), h("th", {}, "Error de Salesforce"))),
          h("tbody", {}, fails.slice(0, FAIL_ROWS).map(([id, msg]) => h("tr", {}, h("td", { class: "id" }, id), h("td", {}, msg))))),
        bad > FAIL_ROWS ? h("p", { class: "qe-del-sub qe-del-more" }, `y ${plural(bad - FAIL_ROWS, "error más", "errores más")}: usa Copiar errores para verlos todos.`) : null) : null;

      const resultNodes = [
        h("div", { class: `qe-del-result ${clean ? "ok" : "warn"}` },
          h("span", { class: "qe-del-result-icon", "data-icon": clean ? "check" : "alert" }),
          h("div", {},
            h("div", { class: "qe-del-result-title" }, `${plural(ok, "registro eliminado", "registros eliminados")} de ${sobject}`),
            h("div", { class: "qe-del-sub" }, [
              bad ? plural(bad, "con error", "con error") : null,
              lost ? `${fmt(lost)} sin confirmar: vuelve a ejecutar la consulta para ver cuáles quedan` : null,
              skipped ? `${fmt(skipped)} sin procesar${stopRequested ? " (detenido)" : ""}` : null,
              ok && !tooling ? "en la Papelera de reciclaje" : null,
              jobNote || null,
            ].filter(Boolean).join(" · ")))),
        fatal ? h("pre", { class: "alert-error qe-del-fatal" }, fatal) : null,
        failTable,
      ];

      const closeAction = h("button", { class: "btn", type: "button" }, "Cerrar");
      closeAction.addEventListener("click", finish);
      const rerun = onRerun ? h("button", { class: "btn btn-primary", type: "button", "data-icon": "refresh" }, "\u00a0Volver a ejecutar la consulta") : null;
      rerun?.addEventListener("click", () => {
        finish();
        onRerun();
      });
      const copyErrors = bad ? h("button", { class: "btn btn-ghost", type: "button", "data-icon": "copy" }, "\u00a0Copiar errores") : null;
      copyErrors?.addEventListener("click", async () => {
        await copyText(toDelimited([["Id", "Error"], ...fails], "\t"));
        toast(`${plural(bad, "error copiado", "errores copiados")} (Id y mensaje, para Excel)`);
      });
      show(resultNodes, [copyErrors, h("span", { class: "spacer" }), closeAction, rerun]);
      (rerun || closeAction).focus();
    }

    dialog.showModal(); // antes de pintar: showModal mueve el foco al primer botón
    renderConfirm();
  });
}
