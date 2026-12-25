// Nodal Studio · Filas guardadas por bloques, para no tener millones de objetos en memoria.
//
// Hasta MEMORY_ROWS filas viven en memoria. A partir de ahí los bloques pasan a una base de
// IndexedDB propia de cada conjunto de datos y en memoria sólo quedan los últimos usados.
// Los datos son temporales: se borran al cerrar o sustituir el conjunto y, si la página se
// cerró de golpe, la siguiente limpieza elimina las bases cuyo bloqueo ya nadie mantiene.
//
// También contiene el destino de las exportaciones grandes: el archivo se escribe por trozos
// en el almacenamiento privado del navegador (OPFS) o, si no lo admite, en trozos de Blob.

const BLOCK_ROWS = 1000;
const MEMORY_ROWS = 20_000;
const CACHE_BLOCKS = 60;
const SCAN_BLOCKS = 16;
const PREFIX = "nodal-data-";
const EXPORT_DIR = "nodal-exports";
const KEEP_EXPORT_MS = 30 * 60_000;
const STORE = "blocks";

const lockName = (id) => PREFIX + id;

const asPromise = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

function openDb(name) {
  const req = indexedDB.open(name, 1);
  req.onupgradeneeded = () => req.result.createObjectStore(STORE);
  return asPromise(req);
}

function deleteDb(name) {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}

const storageError = (e) =>
  e?.name === "QuotaExceededError"
    ? new Error("No queda espacio en el disco para guardar temporalmente los datos. Libera espacio o reduce el número de filas o columnas.")
    : new Error(`El navegador no permitió guardar los datos temporales: ${e?.message || e}`);

/** Reserva un identificador de conjunto mientras viva este contexto (worker). */
export function claimId() {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return new Promise((resolve) => {
    if (!navigator.locks) return resolve(id);
    navigator.locks.request(lockName(id), () => {
      resolve(id);
      return new Promise(() => {}); // se libera solo al terminar el worker
    });
  });
}

/** Borra los datos temporales que dejó una página cerrada. Devuelve cuántos conjuntos eliminó. */
export async function cleanOrphans() {
  if (!navigator.locks || !indexedDB.databases) return 0;
  let removed = 0;
  const ifFree = (id, fn) =>
    navigator.locks.request(lockName(id), { ifAvailable: true }, async (lock) => {
      if (!lock) return; // lo usa otra pestaña
      await fn();
      removed++;
    });
  const dbs = await indexedDB.databases().catch(() => []);
  for (const { name } of dbs) {
    if (name?.startsWith(PREFIX)) await ifFree(name.slice(PREFIX.length), () => deleteDb(name));
  }
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(EXPORT_DIR);
    const names = [];
    for await (const name of dir.keys()) names.push(name);
    for (const name of names) {
      const [id, at] = name.split(".");
      // El navegador puede seguir copiando una descarga reciente aunque la página ya no exista.
      if (Date.now() - parseInt(at, 36) > KEEP_EXPORT_MS) await ifFree(id, () => dir.removeEntry(name));
    }
  } catch {
    /* sin exportaciones guardadas o sin OPFS */
  }
  return removed;
}

export class BlockStore {
  constructor(id) {
    this.id = id;
    this.count = 0;       // filas en total
    this.blocks = 0;      // bloques completos
    this.tail = [];       // filas del bloque sin completar
    this.mem = [];        // bloques en memoria mientras no hay base de datos
    this.db = null;
    this.cache = new Map();
    this.loading = new Map();
  }

  static get blockRows() {
    return BLOCK_ROWS;
  }

  async append(rows) {
    const full = [];
    for (const r of rows) {
      this.tail.push(r);
      if (this.tail.length === BLOCK_ROWS) {
        full.push(this.tail);
        this.tail = [];
      }
    }
    // Los contadores cambian antes de escribir: una lectura a mitad de la carga ya ve los bloques nuevos.
    const first = this.blocks;
    this.blocks += full.length;
    this.count += rows.length;
    if (this.db) {
      full.forEach((block, i) => this._remember(first + i, block));
      return this._write(first, full);
    }
    this.mem.push(...full);
    if (this.count <= MEMORY_ROWS) return;
    try {
      this.db = await openDb(PREFIX + this.id);
    } catch (e) {
      throw storageError(e);
    }
    const mem = this.mem;
    this.mem = [];
    await this._write(0, mem); // las lecturas que lleguen ahora esperan a esta transacción
  }

  _remember(b, rows) {
    this.cache.set(b, rows);
    if (this.cache.size > CACHE_BLOCKS) this.cache.delete(this.cache.keys().next().value);
  }

  _write(first, blocks) {
    if (!blocks.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction(STORE, "readwrite", { durability: "relaxed" });
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(storageError(tx.error));
      const store = tx.objectStore(STORE);
      // Cada bloque es un texto JSON: ocupa menos y se lee más rápido que miles de arrays.
      blocks.forEach((rows, i) => store.put(JSON.stringify(rows), first + i));
    });
  }

  /** Filas del bloque b (con las últimas consultadas en memoria). */
  async block(b) {
    if (b === this.blocks) return this.tail;
    if (!this.db) return this.mem[b];
    const hit = this.cache.get(b);
    if (hit) {
      this.cache.delete(b); // al final: el más reciente
      this.cache.set(b, hit);
      return hit;
    }
    let pending = this.loading.get(b);
    if (!pending) {
      pending = asPromise(this.db.transaction(STORE).objectStore(STORE).get(b)).then((text) => {
        const rows = JSON.parse(text);
        this._remember(b, rows);
        return rows;
      }).finally(() => this.loading.delete(b));
      this.loading.set(b, pending);
    }
    return pending;
  }

  async row(i) {
    return (await this.block(Math.floor(i / BLOCK_ROWS)))[i % BLOCK_ROWS];
  }

  /** Varias filas por posición, leyendo a la vez los bloques que hagan falta. */
  async rows(positions) {
    const need = [...new Set(positions.map((i) => Math.floor(i / BLOCK_ROWS)))];
    const loaded = new Map(await Promise.all(need.map(async (b) => [b, await this.block(b)])));
    return positions.map((i) => loaded.get(Math.floor(i / BLOCK_ROWS))[i % BLOCK_ROWS]);
  }

  /**
   * Recorre todas las filas por orden: yield { start, rows() , text }.
   * text es el JSON del bloque (null si está en memoria): permite descartarlo sin analizarlo.
   */
  async *scan() {
    if (this.db) {
      for (let b = 0; b < this.blocks; b += SCAN_BLOCKS) {
        const last = Math.min(this.blocks, b + SCAN_BLOCKS) - 1;
        const texts = await asPromise(this.db.transaction(STORE).objectStore(STORE).getAll(IDBKeyRange.bound(b, last)));
        for (let k = 0; k < texts.length; k++) {
          const text = texts[k];
          yield { start: (b + k) * BLOCK_ROWS, text, rows: () => JSON.parse(text) };
        }
      }
    } else {
      for (let b = 0; b < this.blocks; b++) {
        const rows = this.mem[b];
        yield { start: b * BLOCK_ROWS, text: null, rows: () => rows };
      }
    }
    const tail = this.tail;
    if (tail.length) yield { start: this.blocks * BLOCK_ROWS, text: null, rows: () => tail };
  }

  async destroy() {
    this.cache.clear();
    this.mem = [];
    this.tail = [];
    this.count = this.blocks = 0;
    if (!this.db) return;
    this.db.close();
    this.db = null;
    await deleteDb(PREFIX + this.id);
  }
}

// ======================= Archivos de salida =======================
const SPILL_BYTES = 32 * 1024 * 1024; // desde aquí el archivo se escribe en disco
const CHUNK_CHARS = 1024 * 1024;

let sinks = 0;

/** Destino de una exportación: write(texto) o writeBytes(bytes) las veces que haga falta y close() → Blob o File. */
export class FileSink {
  constructor(id, type) {
    this.name = `${id}.${Date.now().toString(36)}.${++sinks}`; // cleanOrphans usa los dos primeros tramos
    this.type = type;
    this.buffer = "";
    this.parts = [];
    this.size = 0;
    this.pos = 0;
    this.handle = null;   // FileSystemSyncAccessHandle
    this.opfs = true;
    this.encoder = new TextEncoder();
  }

  async write(text) {
    this.buffer += text;
    if (this.buffer.length >= CHUNK_CHARS) await this._flush();
  }

  async _flush() {
    if (!this.buffer) return;
    const text = this.buffer;
    this.buffer = "";
    await this._store(this.encoder.encode(text));
  }

  async writeBytes(bytes) {
    await this._flush();
    await this._store(bytes);
  }

  async _store(bytes) {
    this.size += bytes.length;
    if (!this.handle && this.opfs && this.size > SPILL_BYTES) await this._spill();
    if (this.handle) this._put(bytes);
    else this.parts.push(new Blob([bytes])); // Blob copia los bytes: quien llama puede reutilizarlos
  }

  _put(bytes) {
    for (let off = 0; off < bytes.length; ) {
      const n = this.handle.write(off ? bytes.subarray(off) : bytes, { at: this.pos });
      if (!n) throw storageError({ name: "QuotaExceededError" });
      off += n;
      this.pos += n;
    }
  }

  /** Pasa lo acumulado a un archivo privado. Si el navegador no lo admite, se sigue con Blob. */
  async _spill() {
    try {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(EXPORT_DIR, { create: true });
      this.file = await dir.getFileHandle(this.name, { create: true });
      this.handle = await this.file.createSyncAccessHandle();
    } catch {
      this.opfs = false;
      this.handle = null;
      return;
    }
    for (const part of this.parts) this._put(new Uint8Array(await part.arrayBuffer()));
    this.parts = [];
  }

  async close() {
    await this._flush();
    if (!this.handle) return new Blob(this.parts, { type: this.type });
    this.handle.flush();
    this.handle.close();
    this.handle = null;
    return this.file.getFile();
  }

  /** Descarta un archivo a medias (exportación cancelada o fallida). */
  async abandon() {
    this.parts = [];
    this.buffer = "";
    if (!this.handle) return;
    this.handle.close();
    this.handle = null;
    try {
      await (await (await navigator.storage.getDirectory()).getDirectoryHandle(EXPORT_DIR)).removeEntry(this.name);
    } catch {
      /* lo borrará la limpieza de huérfanos */
    }
  }
}
