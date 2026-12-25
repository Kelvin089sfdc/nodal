// Nodal Studio · Web Worker de datos. Recibe { id, method, args }, ejecuta el método del conjunto de
// datos y responde { id, result } o { id, error }. { id, abort: true } cancela esa llamada.
// No tiene acceso a la sesión de Salesforce: las peticiones las hace siempre la página.
import { claimId } from "./block-store.js";
import { ImportJob } from "./import-job.js";
import { QueryTable } from "./query-table.js";
import { SplitExport } from "./split-export.js";

const KINDS = { import: ImportJob, query: QueryTable, split: SplitExport };
const METHODS = {
  import: new Set(["load", "clear", "summary", "rows", "check", "begin", "settle", "nextBatch", "setResults", "nextChunk", "setChunk", "applyBulk", "closeChunk", "export", "okIds", "dispose"]),
  query: new Set(["appendRows", "appendCsv", "setView", "rows", "export", "exportParts", "ids", "applyDeletion", "dispose"]),
  split: new Set(["start", "add", "finish", "cancel", "formatDates", "dispose"]),
};
const PROGRESS_MS = 100;

const kind = new URL(self.location.href).searchParams.get("kind");
const target = claimId().then((id) => new KINDS[kind](id));
const running = new Map(); // id de la llamada → AbortController

async function call({ id, method, args }) {
  const ctl = new AbortController();
  running.set(id, ctl);
  let last = 0;
  const progress = (p) => {
    const now = performance.now();
    if (now - last < PROGRESS_MS) return;
    last = now;
    self.postMessage({ id, progress: p });
  };
  try {
    if (!METHODS[kind].has(method)) throw new Error(`Método desconocido: ${method}`);
    const obj = await target;
    self.postMessage({ id, result: await obj[method](args || {}, { signal: ctl.signal, progress }) });
  } catch (e) {
    self.postMessage({ id, error: { name: e?.name || "Error", message: e?.message || String(e) } });
  } finally {
    running.delete(id);
  }
}

self.onmessage = ({ data }) => {
  if (data.abort) running.get(data.id)?.abort();
  else call(data);
};
