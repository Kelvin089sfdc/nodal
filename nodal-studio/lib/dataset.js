// Nodal Studio · Conjunto de datos en un Web Worker (lado de la página).
import { abortError } from "./retry.js";
import { cleanOrphans } from "./block-store.js";

// Restos de una página que se cerró sin limpiar: se borran al abrir cualquier página que use datos.
cleanOrphans().catch(() => {});

let open = 0; // conjuntos de esta página
window.addEventListener("pagehide", () => {
  if (open) globalThis.NodalCompat?.send({ type: "dataClosed" }).catch(() => {});
});

export class Dataset {
  /** kind: "query" (Data Export), "import" (Data Import) o "split" (descarga de un job en partes). onCrash(error) si el worker deja de funcionar. */
  constructor(kind, { onCrash } = {}) {
    this.calls = new Map();
    this.seq = 0;
    this.dead = null;
    const url = new URL("./data-worker.js", import.meta.url);
    url.searchParams.set("kind", kind);
    this.worker = new Worker(url, { type: "module" });
    open++;
    this.worker.onmessage = ({ data }) => this._receive(data);
    this.worker.onerror = (e) => {
      e.preventDefault();
      this._fail(new Error(`El proceso de datos se detuvo${e.message ? `: ${e.message}` : " (puede faltar memoria)"}. Recarga la página.`));
      onCrash?.(this.dead);
    };
  }

  _receive({ id, result, error, progress }) {
    const c = this.calls.get(id);
    if (!c) return;
    if (progress) return void c.onProgress?.(progress);
    this.calls.delete(id);
    c.cleanup();
    if (!error) return c.resolve(result);
    c.reject(error.name === "AbortError" ? abortError() : Object.assign(new Error(error.message), { name: error.name }));
  }

  _fail(err) {
    this.dead = err;
    for (const c of this.calls.values()) {
      c.cleanup();
      c.reject(err);
    }
    this.calls.clear();
  }

  /** Llama a un método del worker. transfer: ArrayBuffers que se ceden sin copiar. */
  call(method, args, { signal, onProgress, transfer = [] } = {}) {
    if (this.dead) return Promise.reject(this.dead);
    if (signal?.aborted) return Promise.reject(abortError());
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const stop = () => this.worker.postMessage({ id, abort: true });
      signal?.addEventListener("abort", stop, { once: true });
      this.calls.set(id, { resolve, reject, onProgress, cleanup: () => signal?.removeEventListener("abort", stop) });
      this.worker.postMessage({ id, method, args }, transfer);
    });
  }

  /** Borra los datos temporales y termina el worker. */
  async dispose() {
    if (this.dead) return this.worker.terminate();
    await this.call("dispose").catch(() => {});
    open--;
    this._fail(new Error("Los datos ya no están disponibles."));
    this.worker.terminate();
  }
}

const PAGE_ROWS = 100;
const CACHE_PAGES = 60;

/**
 * Filas de un Dataset para la tabla virtual: peek(i) devuelve la fila si ya está en memoria y
 * ensure(desde, hasta) pide las que falten (sólo la última zona pedida, para no acumular
 * lecturas mientras se arrastra la barra de desplazamiento).
 */
export class RowPages {
  /** onLoad(desde, hasta) al llegar filas · map: convierte cada fila recibida. */
  constructor(dataset, onLoad, map = (r) => r) {
    this.dataset = dataset;
    this.onLoad = onLoad;
    this.map = map;
    this.pages = new Map();
    this.version = 0;
    this.count = 0;
    this.stale = null;
    this.busy = false;
    this.wanted = null;
  }

  peek(i) {
    return this.pages.get(Math.floor(i / PAGE_ROWS))?.[i % PAGE_ROWS];
  }

  /** Los datos o la vista cambiaron. keep: se siguen mostrando los anteriores hasta que lleguen los nuevos. */
  invalidate({ keep = false } = {}) {
    this.version++;
    if (!keep) this.pages.clear();
    else this.stale = new Set(this.pages.keys());
  }

  /** ¿Está la página p completa y al día? (la última crece mientras se cargan datos) */
  _ready(p) {
    const rows = this.pages.get(p);
    return !!rows && !this.stale?.has(p) && rows.length >= Math.min(PAGE_ROWS, this.count - p * PAGE_ROWS);
  }

  ensure(from, to, count) {
    this.count = count;
    this.wanted = [from, to];
    if (!this.busy) this._load();
  }

  async _load() {
    this.busy = true;
    try {
      while (this.wanted) {
        const [from, to] = this.wanted;
        this.wanted = null;
        const { version } = this;
        for (let p = Math.floor(from / PAGE_ROWS); p <= Math.floor(Math.max(from, to - 1) / PAGE_ROWS); p++) {
          if (this._ready(p)) continue;
          const rows = await this.dataset.call("rows", { from: p * PAGE_ROWS, to: (p + 1) * PAGE_ROWS });
          if (version !== this.version) {
            this.wanted ||= [from, to];
            break;
          }
          this.stale?.delete(p);
          this.pages.delete(p);
          this.pages.set(p, rows.map(this.map));
          if (this.pages.size > CACHE_PAGES) this.pages.delete(this.pages.keys().next().value);
          this.onLoad(p * PAGE_ROWS, (p + 1) * PAGE_ROWS);
        }
      }
    } catch (e) {
      this.wanted = null;
      if (!this.dataset.dead) throw e;
    } finally {
      this.busy = false;
    }
  }
}
