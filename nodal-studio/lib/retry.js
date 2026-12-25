// Nodal Studio · Peticiones HTTP con tiempo máximo, cancelación y reintentos controlados.
//
// Sólo se repiten las peticiones que se pueden repetir sin efectos (lecturas y las marcadas
// como idempotentes). Una escritura que se corta a medias NO se reintenta: Salesforce puede
// haberla aplicado, así que el error llega con unknown = true y la interfaz lo dice.

const RETRY_STATUS = new Set([429, 502, 503, 504]);
/** Demasiadas llamadas a la vez: Salesforce las rechaza sin ejecutarlas (no es el límite diario). */
const CONCURRENCY_RE = /ConcurrentRequests|ConcurrentPerOrgLongTxn|Concurrent API Requests/i;
const THROTTLE_RETRIES = 6;
const MAX_WAIT = 60_000;

/** Fallo de conexión o de tiempo. unknown: la escritura pudo llegar a aplicarse. */
class NetworkError extends Error {
  constructor(message, { unknown = false, cause } = {}) {
    super(message);
    this.name = "NetworkError";
    this.status = 0;
    this.errors = [];
    this.unknown = unknown;
    this.cause = cause;
  }
}

export const abortError = () => new DOMException("Operación cancelada", "AbortError");
export const isAbort = (e) => e?.name === "AbortError";

/** Espera cancelable. */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const stop = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Repite una lectura (o una escritura sin efectos dobles) hasta que responda. Aguanta cortes de
 * red largos: avisa con onRetry(error) y se rinde tras giveUpMs o si el error es definitivo.
 */
export async function persist(fn, { signal, onRetry, giveUpMs = 15 * 60_000, waitMs = 5000 } = {}) {
  let failingSince = 0;
  for (;;) {
    if (signal?.aborted) throw abortError();
    try {
      return await fn();
    } catch (e) {
      if (isAbort(e)) throw e;
      failingSince ||= Date.now();
      // Sin sesión se sigue esperando: el usuario puede iniciarla en otra pestaña.
      const permanent = e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status);
      if (permanent || Date.now() - failingSince > giveUpMs) throw e;
      onRetry?.(e);
      await sleep(waitMs, signal);
    }
  }
}

function retryDelay(attempt, res) {
  const after = res?.headers?.get?.("retry-after");
  if (after) {
    const s = Number(after);
    const ms = Number.isFinite(s) ? s * 1000 : Date.parse(after) - Date.now();
    if (ms > 0) return Math.min(MAX_WAIT, ms);
  }
  const base = 600 * 2 ** attempt;
  return base + Math.random() * base * 0.5; // variación aleatoria: evita que todas reintenten a la vez
}

/** ¿Se rechazó la petición sin ejecutarla por exceso de llamadas? Entonces se puede repetir siempre. */
const isThrottled = (res, text) => res.status === 429 || (res.status === 403 && CONCURRENCY_RE.test(text));

/**
 * fetch + lectura del cuerpo como texto (o como ArrayBuffer con binary: true, si la respuesta es correcta).
 * @returns {Promise<{res: Response, text: string, buffer?: ArrayBuffer}>}
 */
export async function fetchText(url, init, { idempotent = false, retries = 3, timeoutMs = 180_000, signal, binary = false } = {}) {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw abortError();
    const canRetry = idempotent && attempt < retries;
    const ctl = new AbortController();
    let timedOut = false;
    const onAbort = () => ctl.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          ctl.abort();
        }, timeoutMs)
      : null;
    const offline = globalThis.navigator?.onLine === false;
    let wait;
    try {
      const res = await fetch(url, { ...init, signal: ctl.signal });
      if (binary && res.ok) return { res, text: "", buffer: await res.arrayBuffer() };
      const text = await res.text();
      const again = isThrottled(res, text) ? attempt < THROTTLE_RETRIES : canRetry && RETRY_STATUS.has(res.status);
      if (!again) return { res, text };
      wait = retryDelay(attempt, res);
    } catch (e) {
      if (signal?.aborted) throw abortError();
      if (!canRetry) {
        const unknown = !idempotent && !offline;
        const reason = offline ? "No hay conexión a internet." : timedOut ? "Salesforce no respondió a tiempo." : "Se perdió la conexión con Salesforce.";
        throw new NetworkError(unknown ? `${reason} No se sabe si la operación llegó a aplicarse: compruébalo antes de repetirla.` : reason, { unknown, cause: e });
      }
      wait = retryDelay(attempt);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
    await sleep(wait, signal);
  }
}
