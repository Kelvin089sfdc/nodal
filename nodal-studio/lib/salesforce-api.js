// Núcleo de acceso a Salesforce: REST API, Tooling API, Composite y SOAP (Apex anónimo).
// Lo usan las páginas de la extensión y el service worker.
import { getSession, toLightningHost } from "./session.js";
import { fetchText, sleep, abortError, persist } from "./retry.js";
import { isRecordId, toId18 } from "./record-id.js";
import { DEFAULT_API_VERSION, apiVersionFor } from "./settings.js";

/** Versión predeterminada; cada conexión usa la configurada en Options / pestaña Org. */
export const API_VERSION = DEFAULT_API_VERSION;
export const EXT_VERSION = globalThis.NodalCompat.api?.runtime?.getManifest?.().version || "";

export { isRecordId, toId18 };

/** Escapa un literal para SOQL ('O\'Brien'). */
export const soqlString = (s) => `'${String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

const DESCRIBE_TTL = 30 * 60 * 1000;
const SLIM_GLOBAL_KEYS = [
  "name", "label", "labelPlural", "keyPrefix", "custom", "customSetting", "queryable", "createable",
  "updateable", "deletable", "retrieveable", "searchable", "triggerable", "layoutable",
];

export class SFError extends Error {
  constructor(status, body, url = "", { write = false } = {}) {
    // Escritura cortada por un proxy o por tiempo: Salesforce pudo llegar a aplicarla.
    const unknown = write && (status === 502 || status === 504);
    super(formatError(status, body, url) + (unknown ? "\n\nNo se sabe si la operación llegó a aplicarse: compruébalo antes de repetirla." : ""));
    this.name = "SFError";
    this.status = status;
    this.unknown = unknown;
    this.body = body;
    this.url = url;
    /** Errores normalizados: [{ errorCode, message, fields }] */
    this.errors = Array.isArray(body)
      ? body.map((e) => ({ errorCode: e.errorCode || e.statusCode || "", message: e.message || "", fields: e.fields || [] }))
      : [];
  }

  hasCode(code) {
    return this.errors.some((e) => e.errorCode === code);
  }
}

/** Errores tras los que no tiene sentido seguir enviando lotes: sesión caducada o límite de API agotado. */
export const isFatalApiError = (e) => e?.status === 401 || !!e?.hasCode?.("REQUEST_LIMIT_EXCEEDED");

/** ¿Se puede repetir sin efectos? executeAnonymous y Apex REST pueden modificar datos aunque se llamen con GET. */
const isRead = (method, path) =>
  (method === "GET" || method === "HEAD") && !/\/tooling\/executeAnonymous|\/services\/apexrest\//i.test(path);

const isHtml = (s) => typeof s === "string" && /^\s*<(!doctype|html|head|body|script)/i.test(s);

/** API Access Control: la org sólo admite apps aprobadas, así que la sesión del navegador no sirve para la API. */
const API_RESTRICTED_RE = /not valid for use with the (REST )?API/i;

function tooLongMessage(url) {
  if (/\/tooling\/query\//.test(url)) return "La consulta es demasiado larga para la Tooling API. Reduce los campos o divide la lista de valores del filtro.";
  if (/\/query(All)?\/\?/.test(url)) {
    return "La consulta es demasiado larga para la REST API (el límite es de unos 16.000 caracteres).\n\nEn Data Export, activa Bulk API 2.0, que admite consultas más largas. También puedes reducir los campos o dividir la lista de valores del filtro.";
  }
  return "La petición es demasiado larga para la REST API.";
}

function formatError(status, body, url) {
  let msg;
  if (status === 414 || status === 431) return tooLongMessage(url);
  if (isHtml(body)) {
    msg = `Salesforce respondió con una página web en lugar de datos (HTTP ${status}). Suele indicar mantenimiento, una restricción de IP o una sesión sin acceso a la API.`;
  } else if (Array.isArray(body) && body.length) {
    msg = body
      .map((e) => {
        const code = e.errorCode || e.statusCode;
        const fields = e.fields?.length ? ` [${e.fields.join(", ")}]` : "";
        return `${code ? code + ": " : ""}${e.message || JSON.stringify(e)}${fields}`;
      })
      .join("\n");
  } else if (body && typeof body === "object" && (body.message || body.error_description)) {
    msg = body.message || body.error_description;
  } else if (typeof body === "string" && body.trim()) {
    msg = body.trim().slice(0, 800);
  } else {
    msg = `HTTP ${status}`;
  }
  if (API_RESTRICTED_RE.test(msg)) {
    msg += "\n\nEsta org restringe el uso de la API a las apps aprobadas (API Access Control). Volver a iniciar sesión no lo resuelve: consulta con el administrador de la org.";
  } else if (status === 401) {
    msg += "\n\nLa sesión expiró o no es válida. Inicia sesión en Salesforce en otra pestaña y repite la acción: no hace falta recargar esta página." +
      "\n\nSi ya has iniciado sesión y el error continúa, la org puede tener restringido el uso de la API (API Access Control): consulta con su administrador.";
  }
  return msg;
}

const xmlEscape = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

export class SalesforceAPI {
  /**
   * Crea una conexión a partir de cualquier host visible de la org.
   * storeId: almacén de cookies de la pestaña de origen; en las páginas se deduce de la propia pestaña.
   */
  static async connect(uiHost, { storeId, session: known } = {}) {
    if (storeId === undefined) storeId = await globalThis.NodalCompat.currentStoreId();
    const session = known || (await getSession(uiHost, { storeId }));
    let version = API_VERSION;
    try {
      version = await apiVersionFor(session.orgId);
    } catch {
      /* sin acceso a storage: versión predeterminada */
    }
    const api = new SalesforceAPI(uiHost, session, version);
    api.storeId = storeId;
    return api;
  }

  constructor(uiHost, session, apiVersion = API_VERSION) {
    this.uiHost = uiHost;
    this.apiHost = session.apiHost;
    this.lightningHost = toLightningHost(session.apiHost);
    this.sid = session.sid;
    this.orgId = session.orgId;
    this.apiVersion = apiVersion;
    this._global = {};
    this._describe = {};
    this._user = null;
    this._userLookup = null;
    this.storeId = undefined;
    this._renewing = null;
  }

  // ======================= Sesión =======================

  /**
   * Tras un 401 busca una sesión más reciente de la misma org. Salesforce rechazó la petición
   * sin ejecutarla, así que repetirla es seguro. Devuelve false si no hay sesión nueva.
   */
  _renew(usedSid) {
    if (this.sid !== usedSid) return Promise.resolve(true); // ya la renovó otra petición
    this._renewing ||= this._doRenew().finally(() => (this._renewing = null));
    return this._renewing;
  }

  async _doRenew() {
    let next;
    try {
      next = await getSession(this.uiHost, { storeId: this.storeId });
    } catch {
      return false;
    }
    if (next.sid === this.sid || next.apiHost !== this.apiHost || next.orgId !== this.orgId) return false;
    if (this._user?.userId) {
      const now = await this._fetchUser(next.sid).catch(() => null);
      if (!now) return false;
      if (now.userId.slice(0, 15) !== this._user.userId.slice(0, 15)) {
        throw new SFError(403, [{ errorCode: "NODAL_USER_CHANGED", message: `Ahora hay iniciada sesión como ${now.name || "otro usuario"}. Recarga esta página para trabajar con ese usuario.` }]);
      }
    }
    this.sid = next.sid;
    return true;
  }

  /** Ejecuta run() y, si la sesión había caducado, la renueva y lo repite una vez. */
  async _withSession(run, isExpired) {
    const used = this.sid;
    const out = await run();
    if (!isExpired(out) || !(await this._renew(used))) return out;
    return run();
  }

  // ======================= Transporte =======================

  /** Rutas relativas ("/sobjects/...", "/tooling/...") se resuelven contra /services/data/vXX.X */
  url(path) {
    if (/^https:\/\//.test(path)) {
      const u = new URL(path);
      if (u.hostname !== this.apiHost) throw new Error(`Host no permitido: ${u.hostname}`);
      return u.href;
    }
    if (path.startsWith("/services/")) return `https://${this.apiHost}${path}`;
    return `https://${this.apiHost}/services/data/v${this.apiVersion}${path.startsWith("/") ? path : "/" + path}`;
  }

  /**
   * Petición con renovación de sesión y reintentos. idempotent: por defecto sólo las lecturas.
   * @returns {Promise<{res: Response, text: string}>}
   */
  async _exec(path, { method = "GET", body, headers = {}, signal, accept = "application/json", rawBody = false, idempotent, timeoutMs, binary } = {}) {
    const url = this.url(path);
    const h = { Accept: accept, ...headers };
    let payload;
    if (body !== undefined && body !== null) {
      if (rawBody || typeof body === "string" || body instanceof Blob) payload = body;
      else payload = JSON.stringify(body);
      if (!Object.keys(h).some((k) => k.toLowerCase() === "content-type")) h["Content-Type"] = "application/json";
    }
    const safe = idempotent ?? isRead(method, url);
    return this._withSession(
      () =>
        fetchText(
          url,
          { method, headers: { ...h, Authorization: `Bearer ${this.sid}` }, body: payload, credentials: "omit", cache: "no-store" },
          // Una escritura puede tardar hasta 10 min en Salesforce: cortarla antes dejaría el resultado en duda.
          { idempotent: safe, signal, binary, timeoutMs: timeoutMs ?? (safe ? 180_000 : 630_000) }
        ),
      ({ res }) => res.status === 401
    );
  }

  static _parse(res, text) {
    if (res.status === 204 || !text) return null;
    const type = res.headers.get("content-type") || "";
    if (type.includes("json") || /^[\s]*[[{]/.test(text)) {
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    }
    return text;
  }

  /** Petición que lanza SFError si la respuesta no es 2xx. Devuelve JSON o texto. */
  async request(path, opts = {}) {
    const { res, text } = await this._exec(path, opts);
    const data = SalesforceAPI._parse(res, text);
    const write = !isRead(opts.method || "GET", path);
    if (!res.ok) throw new SFError(res.status, data, path, { write });
    if (!opts.accept && isHtml(data)) throw new SFError(res.status, data, path, { write });
    return data;
  }

  /**
   * Petición "cruda" para la REST Console: nunca lanza por códigos HTTP.
   * @returns {{ok, status, statusText, headers, data, text, durationMs, size, url}}
   */
  async send(method, path, body, { signal, headers } = {}) {
    const t0 = performance.now();
    const url = this.url(path);
    const { res, text } = await this._exec(path, { method, body, signal, headers });
    const durationMs = performance.now() - t0;
    let data = text;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        /* respuesta no JSON */
      }
    } else data = null;
    const hdrs = {};
    res.headers.forEach((v, k) => (hdrs[k] = v));
    return { ok: res.ok, status: res.status, statusText: res.statusText, headers: hdrs, data, text, durationMs, size: text.length, url };
  }

  // ======================= Consultas =======================

  queryPath(soql, { tooling = false, all = false } = {}) {
    const op = all && !tooling ? "queryAll" : "query";
    return `${tooling ? "/tooling" : ""}/${op}/?q=${encodeURIComponent(soql)}`;
  }

  /** Primera página de resultados (para interfaces progresivas). */
  queryPage(soql, opts = {}) {
    return this.request(this.queryPath(soql, opts), { signal: opts.signal });
  }

  /** Página siguiente a partir de nextRecordsUrl. */
  queryMore(nextRecordsUrl, { signal } = {}) {
    return this.request(nextRecordsUrl, { signal });
  }

  /**
   * Consulta completa siguiendo nextRecordsUrl.
   * onPage({ records, fetched, totalSize }) se invoca tras cada página.
   */
  async query(soql, { tooling = false, all = false, signal, onPage } = {}) {
    let res = await this.queryPage(soql, { tooling, all, signal });
    const records = [...res.records];
    onPage?.({ records: res.records, fetched: records.length, totalSize: res.totalSize });
    while (!res.done && res.nextRecordsUrl) {
      res = await this.queryMore(res.nextRecordsUrl, { signal });
      records.push(...res.records);
      onPage?.({ records: res.records, fetched: records.length, totalSize: res.totalSize });
    }
    return { records, totalSize: res.totalSize ?? records.length, done: true };
  }

  // ======================= Describe =======================

  async describeGlobal(tooling = false) {
    const key = tooling ? "tooling" : "data";
    if (!this._global[key]) {
      this._global[key] = this._describeGlobalCached(tooling).catch((e) => {
        delete this._global[key];
        throw e;
      });
    }
    return this._global[key];
  }

  async _describeGlobalCached(tooling) {
    // La lista depende de los permisos: se guarda por usuario ("Login As" no debe ver la de otro).
    const userId = await this.userInfo().then((u) => u.userId, () => null);
    const storeKey = `dg:${this.orgId}:${userId}:${this.apiVersion}:${tooling ? "t" : "d"}`;
    const store = userId ? globalThis.NodalCompat.api?.storage?.session : null;
    if (store) {
      try {
        const cached = (await store.get(storeKey))[storeKey];
        if (cached && Date.now() - cached.at < DESCRIBE_TTL) return cached.value;
      } catch {
        /* caché no disponible */
      }
    }
    const raw = await this.request(`${tooling ? "/tooling" : ""}/sobjects/`);
    const value = {
      sobjects: raw.sobjects.map((s) => Object.fromEntries(SLIM_GLOBAL_KEYS.map((k) => [k, s[k]]))),
    };
    if (store) store.set({ [storeKey]: { at: Date.now(), value } }).catch(() => {});
    return value;
  }

  describe(sobject, tooling = false) {
    const key = `${tooling ? "t" : "d"}:${sobject.toLowerCase()}`;
    if (!this._describe[key]) {
      this._describe[key] = this.request(
        `${tooling ? "/tooling" : ""}/sobjects/${encodeURIComponent(sobject)}/describe/`
      ).catch((e) => {
        delete this._describe[key];
        throw e;
      });
    }
    return this._describe[key];
  }

  /** Busca el sObject al que pertenece un Id por su prefijo de 3 caracteres. */
  async sobjectForId(id) {
    const prefix = String(id).slice(0, 3);
    const g = await this.describeGlobal(false);
    let s = g.sobjects.find((x) => x.keyPrefix === prefix);
    if (s) return { ...s, tooling: false };
    try {
      const t = await this.describeGlobal(true);
      s = t.sobjects.find((x) => x.keyPrefix === prefix);
      if (s) return { ...s, tooling: true };
    } catch {
      /* Tooling API no disponible para este usuario */
    }
    return null;
  }

  // ======================= Registros =======================

  getRecord(sobject, id, { fields, tooling = false } = {}) {
    const qs = fields?.length ? `?fields=${fields.map(encodeURIComponent).join(",")}` : "";
    return this.request(`${tooling ? "/tooling" : ""}/sobjects/${encodeURIComponent(sobject)}/${id}${qs}`);
  }

  createRecord(sobject, data, { tooling = false } = {}) {
    return this.request(`${tooling ? "/tooling" : ""}/sobjects/${encodeURIComponent(sobject)}/`, { method: "POST", body: data });
  }

  updateRecord(sobject, id, data, { tooling = false } = {}) {
    return this.request(`${tooling ? "/tooling" : ""}/sobjects/${encodeURIComponent(sobject)}/${id}`, { method: "PATCH", body: data });
  }

  deleteRecord(sobject, id, { tooling = false } = {}) {
    return this.request(`${tooling ? "/tooling" : ""}/sobjects/${encodeURIComponent(sobject)}/${id}`, { method: "DELETE" });
  }

  /**
   * Un lote de sObject Collections (máx. 200).
   * action: insert | update | upsert | delete
   * items: registros ({ attributes:{type}, ...campos }) o Ids para delete.
   * Devuelve un array alineado con items: { success, id, created, errors }
   */
  collectionBatch(action, sobject, items, { externalIdField, allOrNone = false, signal, headers } = {}) {
    if (items.length > 200) throw new Error("sObject Collections admite un máximo de 200 registros por lote.");
    const withType = (recs) => recs.map((r) => (r.attributes ? r : { attributes: { type: sobject }, ...r }));
    switch (action) {
      case "insert":
        return this.request("/composite/sobjects", { method: "POST", body: { allOrNone, records: withType(items) }, signal, headers });
      case "update":
        return this.request("/composite/sobjects", { method: "PATCH", body: { allOrNone, records: withType(items) }, signal, headers });
      case "upsert":
        if (!externalIdField) throw new Error("Upsert requiere un campo External Id.");
        return this.request(`/composite/sobjects/${encodeURIComponent(sobject)}/${encodeURIComponent(externalIdField)}`, {
          method: "PATCH", body: { allOrNone, records: withType(items) }, signal, headers,
        });
      case "delete":
        return this.request(`/composite/sobjects?ids=${items.map(encodeURIComponent).join(",")}&allOrNone=${allOrNone}`, {
          method: "DELETE", signal, headers,
        });
      default:
        throw new Error(`Acción desconocida: ${action}`);
    }
  }

  /**
   * Recorre items en lotes de batchSize, informando progreso con onBatch.
   * Si un lote falla, el error lleva partial (resultados de los lotes ya aplicados, alineados con
   * items) y failedCount (filas del lote que falló), para no dar por perdido lo que sí se guardó.
   */
  async collection(action, sobject, items, { batchSize = 200, onBatch, signal, ...opts } = {}) {
    const size = Math.min(200, Math.max(1, batchSize));
    const results = [];
    for (let i = 0; i < items.length; i += size) {
      const batch = items.slice(i, i + size);
      let res;
      try {
        if (signal?.aborted) throw abortError();
        res = await this.collectionBatch(action, sobject, batch, { ...opts, signal });
      } catch (e) {
        e.partial = results;
        e.failedCount = batch.length;
        throw e;
      }
      results.push(...res);
      onBatch?.({ done: Math.min(items.length, i + size), total: items.length, results: res, offset: i });
    }
    return results;
  }

  // ======================= Bulk API 2.0 (jobs de la org) =======================

  /**
   * Jobs de Bulk API 2.0 de la org. kind: "query" | "ingest". Salesforce los devuelve sin orden y en
   * páginas de 1.000, así que se leen todas (hasta maxPages) y se ordenan aquí del más reciente al más antiguo.
   * @returns {{records: object[], truncated: boolean}}
   */
  async bulkJobs(kind, { signal, maxPages = 20 } = {}) {
    const type = kind === "query" ? "V2Query" : "V2Ingest";
    let path = `/jobs/${kind}?jobType=${type}`;
    const records = new Map();
    for (let page = 0; path && page < maxPages; page++) {
      const res = await this.request(path, { signal });
      for (const r of res?.records || []) if (!r.jobType || r.jobType === type) records.set(r.id, r);
      path = res?.done === false ? res.nextRecordsUrl : null;
    }
    return { records: [...records.values()].sort((a, b) => String(b.createdDate).localeCompare(String(a.createdDate))), truncated: !!path };
  }

  // ======================= Bulk API 2.0 (consultas) =======================

  /** Crea un job de consulta. Repetirlo no tiene efectos: sólo lee datos. */
  bulkQueryCreate(soql, { all = false } = {}) {
    return this.request("/jobs/query", {
      method: "POST",
      body: { operation: all ? "queryAll" : "query", query: soql, contentType: "CSV", lineEnding: "LF", columnDelimiter: "COMMA" },
      idempotent: true,
    });
  }

  bulkQueryJob(jobId, { signal } = {}) {
    return this.request(`/jobs/query/${jobId}`, { signal });
  }

  bulkQueryAbort(jobId) {
    return this.request(`/jobs/query/${jobId}`, { method: "PATCH", body: { state: "Aborted" }, idempotent: true });
  }

  /** Espera a que termine un job de consulta (JobComplete | Failed | Aborted). */
  bulkQueryWait(jobId, opts) {
    return this._waitJob(jobId, (o) => this.bulkQueryJob(jobId, o), opts);
  }

  /**
   * Un lote de resultados. locator: el de la cabecera Sforce-Locator del lote anterior.
   * @returns {{buffer: ArrayBuffer, locator: string|null, records: number}} locator null = último lote
   */
  async bulkQueryResults(jobId, { locator, maxRecords, signal } = {}) {
    const qs = new URLSearchParams();
    if (maxRecords) qs.set("maxRecords", String(maxRecords));
    if (locator) qs.set("locator", locator);
    const path = `/jobs/query/${jobId}/results${qs.size ? `?${qs}` : ""}`;
    const { res, text, buffer } = await this._exec(path, { accept: "text/csv", signal, binary: true, timeoutMs: 0 });
    if (!res.ok) throw new SFError(res.status, SalesforceAPI._parse(res, text), path);
    const next = res.headers.get("sforce-locator");
    return { buffer, locator: next && next !== "null" ? next : null, records: Number(res.headers.get("sforce-numberofrecords")) || 0 };
  }

  // ======================= Bulk API 2.0 (ingesta) =======================

  /**
   * Crea un job de ingesta. operation: insert | update | upsert | delete.
   * @returns {{id, state, ...}}
   */
  bulkCreateJob({ object, operation, externalIdFieldName, headers, signal }) {
    const body = { object, operation, contentType: "CSV", lineEnding: "LF", columnDelimiter: "COMMA" };
    if (operation === "upsert") body.externalIdFieldName = externalIdFieldName;
    // Un job abierto sin datos no hace nada: repetir la creación tras un corte es seguro.
    return this.request("/jobs/ingest/", { method: "POST", body, headers, signal, idempotent: true });
  }

  /** Sube el CSV del job: texto o Blob (Salesforce admite 150 MB en base64, unos 100 MB de texto). */
  bulkUpload(jobId, csv, { headers, signal } = {}) {
    return this.request(`/jobs/ingest/${jobId}/batches/`, {
      method: "PUT",
      body: csv,
      headers: { ...headers, "Content-Type": "text/csv" },
      signal,
      timeoutMs: 0, // la duración depende del tamaño y de la conexión: se corta con signal
    });
  }

  /** Cambia el estado del job: UploadComplete (procesar, ver bulkStart) o Aborted (cancelar). */
  bulkSetState(jobId, state, { signal } = {}) {
    return this.request(`/jobs/ingest/${jobId}/`, { method: "PATCH", body: { state }, signal, idempotent: true });
  }

  /**
   * Pide a Salesforce que procese el job (UploadComplete). Un 4xx no prueba que no empezara: si un
   * intento anterior llegó sin respuesta, repetirlo también falla. Por eso se consulta su estado.
   * El error lleva notStarted = true sólo si el job sigue abierto, es decir, si no procesó nada.
   */
  async bulkStart(jobId) {
    try {
      await this.bulkSetState(jobId, "UploadComplete");
    } catch (e) {
      if (!(e.status >= 400 && e.status < 500)) throw e;
      const info = await this.bulkJob(jobId).catch(() => null);
      if (info && info.state !== "Open") return;
      e.notStarted = info?.state === "Open";
      throw e;
    }
  }

  bulkJob(jobId, { signal } = {}) {
    return this.request(`/jobs/ingest/${jobId}/`, { signal });
  }

  /**
   * Espera a que termine el job. Los cortes de red y las sesiones caducadas no detienen el
   * seguimiento (el job sigue en Salesforce): se avisa con onRetry(error) y se reintenta
   * durante giveUpMs. Si aun así no hay respuesta, el error lleva jobId y unknown = true.
   * @returns {Promise<object>} información final (JobComplete | Failed | Aborted)
   */
  bulkWait(jobId, opts) {
    return this._waitJob(jobId, (o) => this.bulkJob(jobId, o), opts);
  }

  async _waitJob(jobId, read, { signal, onInfo, onRetry, giveUpMs } = {}) {
    for (let wait = 1000; ; wait = Math.min(10_000, wait * 1.3)) {
      await sleep(wait, signal);
      let info;
      try {
        info = await persist(() => read({ signal }), { signal, onRetry, giveUpMs });
      } catch (e) {
        throw e.name === "AbortError" ? e : Object.assign(e, { jobId, unknown: true });
      }
      onInfo?.(info);
      if (["JobComplete", "Failed", "Aborted"].includes(info.state)) return info;
    }
  }

  /** Resultados del job en CSV: kind = successfulResults | failedResults | unprocessedrecords */
  async bulkResults(jobId, kind, { signal } = {}) {
    const text = await this.request(`/jobs/ingest/${jobId}/${kind}/`, { accept: "text/csv", signal, timeoutMs: 0 });
    return typeof text === "string" ? text : "";
  }

  /** Igual que bulkResults, sin convertirlos en texto: se ceden tal cual al worker de datos. */
  async bulkResultsBuffer(jobId, kind, { signal } = {}) {
    const path = `/jobs/ingest/${jobId}/${kind}/`;
    const { res, text, buffer } = await this._exec(path, { accept: "text/csv", signal, binary: true, timeoutMs: 0 });
    if (!res.ok) throw new SFError(res.status, SalesforceAPI._parse(res, text), path);
    return buffer;
  }

  // ======================= Org y usuario =======================

  /** Usuario actual: { userId, orgId, name, username, email } */
  userInfo() {
    if (this._user) return Promise.resolve(this._user);
    this._userLookup ||= this._withSession(() => this._fetchUser(this.sid).catch((e) => e), (r) => r?.status === 401)
      .then((u) => {
        if (u instanceof Error) throw u;
        return (this._user = u);
      })
      .finally(() => (this._userLookup = null));
    return this._userLookup;
  }

  /** Identidad de una sesión concreta (también se usa para comprobar que no cambió el usuario). */
  async _fetchUser(sid) {
    const get = async (path) => {
      const { res, text } = await fetchText(
        this.url(path),
        { headers: { Accept: "application/json", Authorization: `Bearer ${sid}` }, credentials: "omit", cache: "no-store" },
        { idempotent: true, timeoutMs: 60_000 }
      );
      const data = SalesforceAPI._parse(res, text);
      if (!res.ok || !data || typeof data !== "object") throw new SFError(res.status, data, path);
      return data;
    };
    try {
      const u = await get("/services/oauth2/userinfo");
      if (!u.user_id) throw new Error("Respuesta de userinfo sin usuario.");
      return { userId: u.user_id, orgId: u.organization_id, name: u.name, username: u.preferred_username, email: u.email };
    } catch {
      const u = await get("/chatter/users/me");
      return { userId: u.id, orgId: this.orgId, name: u.name, username: u.username, email: u.email };
    }
  }

  /** Org actual: { Id, Name, IsSandbox, OrganizationType, InstanceName } */
  async orgInfo() {
    const res = await this.queryPage("SELECT Id, Name, IsSandbox, OrganizationType, InstanceName FROM Organization LIMIT 1");
    return res.records[0];
  }

  /** Límites de la org (/limits): { DailyApiRequests: { Max, Remaining }, ... } */
  limits() {
    return this.request("/limits/");
  }

  /** Versiones de API disponibles en la org. */
  versions() {
    return this.request("/services/data/");
  }

  // ======================= Apex anónimo (SOAP) =======================

  /**
   * Ejecuta Apex anónimo con la Apex SOAP API para obtener a la vez el resultado
   * de compilación y el log de depuración (sin necesidad de Trace Flag).
   * @returns {{compiled, success, compileProblem, exceptionMessage, exceptionStackTrace, line, column, log}}
   */
  async executeAnonymous(apexCode, { logLevel = "Finest", signal } = {}) {
    const cats = [
      ["Apex_code", logLevel],
      ["Apex_profiling", "Info"],
      ["Db", "Info"],
      ["System", "Debug"],
      ["Callout", "Info"],
      ["Validation", "Info"],
      ["Workflow", "Info"],
    ];
    const envelope = () =>
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/" xmlns:apex="http://soap.sforce.com/2006/08/apex">` +
      `<env:Header>` +
      `<apex:DebuggingHeader>` +
      cats.map(([c, l]) => `<apex:categories><apex:category>${c}</apex:category><apex:level>${l}</apex:level></apex:categories>`).join("") +
      `<apex:debugLevel>Detail</apex:debugLevel>` +
      `</apex:DebuggingHeader>` +
      `<apex:SessionHeader><apex:sessionId>${xmlEscape(this.sid)}</apex:sessionId></apex:SessionHeader>` +
      `</env:Header>` +
      `<env:Body><apex:executeAnonymous><apex:String>${xmlEscape(apexCode)}</apex:String></apex:executeAnonymous></env:Body>` +
      `</env:Envelope>`;

    if (typeof DOMParser === "undefined") throw new Error("executeAnonymous requiere un contexto con DOM.");
    // SOAP responde a una sesión caducada con HTTP 500 e INVALID_SESSION_ID, sin ejecutar el código.
    const { res, text: xml } = await this._withSession(
      () =>
        fetchText(
          `https://${this.apiHost}/services/Soap/s/${this.apiVersion}`,
          {
            method: "POST",
            headers: { "Content-Type": "text/xml; charset=UTF-8", SOAPAction: '""' },
            body: envelope(),
            credentials: "omit",
            cache: "no-store",
          },
          { idempotent: false, signal, timeoutMs: 630_000 }
        ),
      ({ res: r, text }) => !r.ok && /INVALID_SESSION_ID/.test(text)
    );
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const pick = (name) => doc.getElementsByTagNameNS("*", name)[0]?.textContent ?? "";
    const fault = doc.getElementsByTagNameNS("*", "Fault")[0];
    if (!res.ok || fault) {
      const code = fault ? pick("faultcode").split(":").pop() : "";
      throw new SFError(
        code === "INVALID_SESSION_ID" ? 401 : res.status,
        fault ? [{ errorCode: code, message: pick("faultstring") }] : xml,
        "",
        { write: true }
      );
    }
    return {
      compiled: pick("compiled") === "true",
      success: pick("success") === "true",
      compileProblem: pick("compileProblem"),
      exceptionMessage: pick("exceptionMessage"),
      exceptionStackTrace: pick("exceptionStackTrace"),
      line: Number(pick("line")) || -1,
      column: Number(pick("column")) || -1,
      log: pick("debugLog"),
    };
  }

  // ======================= Debug Logs y Trace Flags =======================

  async apexLogs({ limit = 50, userId } = {}) {
    const where = userId ? ` WHERE LogUserId = ${soqlString(userId)}` : "";
    const res = await this.queryPage(
      "SELECT Id, LogUserId, LogUser.Name, Operation, Request, Application, Status, LogLength, " +
        `DurationMilliseconds, StartTime, Location FROM ApexLog${where} ORDER BY StartTime DESC LIMIT ${Math.min(2000, limit)}`,
      { tooling: true }
    );
    return res.records;
  }

  /** Cuerpo (texto plano) de un ApexLog. */
  apexLogBody(id) {
    return this.request(`/tooling/sobjects/ApexLog/${id}/Body/`, { accept: "*/*" });
  }

  /** Elimina ApexLogs en lotes de 200. Devuelve los resultados alineados. */
  deleteApexLogs(ids, opts = {}) {
    return this.collection("delete", "ApexLog", ids, opts);
  }

  /**
   * Activa (o renueva) un Trace Flag USER_DEBUG para el usuario indicado
   * (por defecto el actual) durante `minutes` minutos (máx. 24 h).
   */
  async enableTraceFlag({ userId, minutes = 30, debugLevelName = "Nodal" } = {}) {
    // DebugLevel propio de la extensión (se crea en la org la primera vez).
    userId = userId || (await this.userInfo()).userId;
    const mins = Math.min(24 * 60, Math.max(1, minutes));

    let level = (
      await this.queryPage(`SELECT Id FROM DebugLevel WHERE DeveloperName = ${soqlString(debugLevelName)}`, { tooling: true })
    ).records[0];
    let levelId = level?.Id;
    if (!levelId) {
      const created = await this.createRecord(
        "DebugLevel",
        {
          DeveloperName: debugLevelName,
          MasterLabel: debugLevelName,
          ApexCode: "FINEST",
          ApexProfiling: "INFO",
          Callout: "INFO",
          Database: "INFO",
          System: "DEBUG",
          Validation: "INFO",
          Visualforce: "INFO",
          Workflow: "INFO",
        },
        { tooling: true }
      );
      levelId = created.id;
    }

    const start = new Date(Date.now() - 60 * 1000);
    const end = new Date(Date.now() + mins * 60 * 1000);
    const existing = (
      await this.queryPage(
        `SELECT Id FROM TraceFlag WHERE TracedEntityId = ${soqlString(userId)} AND LogType = 'USER_DEBUG'`,
        { tooling: true }
      )
    ).records[0];
    const body = { DebugLevelId: levelId, StartDate: start.toISOString(), ExpirationDate: end.toISOString() };
    if (existing) {
      await this.updateRecord("TraceFlag", existing.Id, body, { tooling: true });
      return { id: existing.Id, expiresAt: end, renewed: true };
    }
    const created = await this.createRecord("TraceFlag", { ...body, TracedEntityId: userId, LogType: "USER_DEBUG" }, { tooling: true });
    return { id: created.id, expiresAt: end, renewed: false };
  }

  // ======================= URLs de la interfaz =======================

  /** Abre un registro en Salesforce. */
  recordUrl(id) {
    return `https://${this.lightningHost}/lightning/r/${id}/view`;
  }

  /** Nuevo registro de un objeto. */
  newRecordUrl(sobject) {
    return `https://${this.lightningHost}/lightning/o/${encodeURIComponent(sobject)}/new`;
  }

  /** Rutas de Setup (Lightning). path p.ej. "SetupOneHome/home" */
  setupUrl(path = "SetupOneHome/home") {
    return `https://${this.lightningHost}/lightning/setup/${path}`;
  }

  /** Enlaces del Object Manager para un objeto. */
  objectSetupUrls(sobject) {
    const base = `ObjectManager/${encodeURIComponent(sobject)}`;
    return {
      details: this.setupUrl(`${base}/Details/view`),
      fields: this.setupUrl(`${base}/FieldsAndRelationships/view`),
      recordTypes: this.setupUrl(`${base}/RecordTypes/view`),
      layouts: this.setupUrl(`${base}/PageLayouts/view`),
      objectList: this.setupUrl("ObjectManager/home"),
    };
  }
}
