// Nodal · Servicio único de notificaciones (toasts en pantalla y avisos de escritorio).
//
// Preferencias en chrome.storage.local → "nodal.notifications":
//   desktop: { enabled, events: { export, import, apex, errors }, onlyHidden, minSeconds, silent }
//   toast:   { position, duration, hideRoutine }
//
// Todas las páginas lo usan a través de toast() (reexportado por lib/ui.js) y de
// notifyDesktop(); el content script del panel lee la misma clave para sus toasts.

import { updateValue } from "./storage-safe.js";

const Compat = globalThis.NodalCompat;
export const NOTIFY_KEY = "nodal.notifications";

export const TOAST_POSITIONS = [
  { id: "top-right", label: "Superior derecha" },
  { id: "top-left", label: "Superior izquierda" },
  { id: "bottom-right", label: "Inferior derecha" },
  { id: "bottom-left", label: "Inferior izquierda" },
];
export const TOAST_DURATIONS = [
  { value: 2, label: "Corta · 2 s" },
  { value: 3.5, label: "Normal · 3,5 s" },
  { value: 5, label: "Larga · 5 s" },
  { value: 8, label: "Muy larga · 8 s" },
];
export const MIN_SECONDS = [0, 3, 5, 10, 30];
export const DESKTOP_EVENTS = [
  { id: "export", label: "Consultas de Data Export y query jobs terminados" },
  { id: "import", label: "Procesos de Data Import e ingest jobs terminados" },
  { id: "apex", label: "Ejecuciones de Anonymous Apex terminadas" },
  { id: "errors", label: "Errores críticos y fallos de API" },
];

/** Duración de referencia: las duraciones explícitas de cada mensaje se escalan respecto a ella. */
const BASE_DURATION = 3.5;

const DEFAULT_NOTIFY = Object.freeze({
  desktop: Object.freeze({
    enabled: true,
    events: Object.freeze({ export: true, import: true, apex: true, errors: true }),
    onlyHidden: true,
    minSeconds: 3,
    silent: false,
  }),
  toast: Object.freeze({ position: "bottom-right", duration: BASE_DURATION, hideRoutine: false }),
});

const bool = (v, d) => (typeof v === "boolean" ? v : d);

/** Mezcla lo guardado con los valores por defecto (tolera datos parciales o de otra versión). */
export function normalizeNotify(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const d = r.desktop && typeof r.desktop === "object" ? r.desktop : {};
  const t = r.toast && typeof r.toast === "object" ? r.toast : {};
  const D = DEFAULT_NOTIFY;
  const minSeconds = Number(d.minSeconds);
  const duration = Number(t.duration);
  return {
    desktop: {
      enabled: bool(d.enabled, D.desktop.enabled),
      events: Object.fromEntries(DESKTOP_EVENTS.map((e) => [e.id, bool(d.events?.[e.id], D.desktop.events[e.id])])),
      onlyHidden: bool(d.onlyHidden, D.desktop.onlyHidden),
      minSeconds: Number.isFinite(minSeconds) && minSeconds >= 0 && minSeconds <= 3600 ? minSeconds : D.desktop.minSeconds,
      silent: bool(d.silent, D.desktop.silent),
    },
    toast: {
      position: TOAST_POSITIONS.some((p) => p.id === t.position) ? t.position : D.toast.position,
      duration: Number.isFinite(duration) && duration >= 1 && duration <= 30 ? duration : D.toast.duration,
      hideRoutine: bool(t.hideRoutine, D.toast.hideRoutine),
    },
  };
}

// ---------- Preferencias en memoria (se actualizan al cambiar en Options) ----------
let prefs = normalizeNotify(null);
const hasStorage = !!Compat.api?.storage?.local;
const ready = hasStorage
  ? Compat.api.storage.local.get(NOTIFY_KEY).then((v) => (prefs = normalizeNotify(v[NOTIFY_KEY])), () => prefs)
  : Promise.resolve(prefs);
if (hasStorage) {
  Compat.api.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[NOTIFY_KEY]) return;
    prefs = normalizeNotify(changes[NOTIFY_KEY].newValue);
    if (toastHost) toastHost.className = hostClass();
  });
}

export async function getNotifyPrefs() {
  await ready;
  return prefs;
}

export async function saveNotifyPrefs(patch) {
  const next = await updateValue(NOTIFY_KEY, (raw) => {
    const cur = normalizeNotify(raw);
    return normalizeNotify({
      desktop: { ...cur.desktop, ...(patch.desktop || {}), events: { ...cur.desktop.events, ...(patch.desktop?.events || {}) } },
      toast: { ...cur.toast, ...(patch.toast || {}) },
    });
  });
  prefs = next;
  if (toastHost) toastHost.className = hostClass();
  return next;
}

// ---------- Toasts ----------
let toastHost = null;
const hostClass = () => `toast-host pos-${prefs.toast.position}`;

/** Duración efectiva: la preferencia del usuario o la del mensaje escalada en proporción. */
function toastDuration(ms, p = prefs) {
  const base = p.toast.duration * 1000;
  return ms == null ? base : Math.max(1200, Math.round((ms * p.toast.duration) / BASE_DURATION));
}

/**
 * Muestra un toast. kind: success | info | error. Los de éxito e información son
 * "rutinarios" y se omiten si el usuario lo pidió; los errores se muestran siempre.
 * opts.force: ignora el filtro (botón "Probar notificación" de Options).
 */
export function toast(message, kind = "success", ms, opts = {}) {
  if (typeof document === "undefined") return;
  if (!opts.force && prefs.toast.hideRoutine && kind !== "error") return;
  if (!toastHost?.isConnected) {
    toastHost = document.createElement("div");
    toastHost.setAttribute("role", "status");
    toastHost.setAttribute("aria-live", "polite");
    document.body.append(toastHost);
  }
  toastHost.className = hostClass();
  const t = document.createElement("div");
  t.className = `toast toast-${kind}`;
  const icon = document.createElement("span");
  icon.className = "toast-icon";
  const glyph = globalThis.NodalIcons?.svg(kind === "success" ? "check" : kind === "error" ? "x" : "info");
  if (glyph) icon.innerHTML = glyph; // marcado propio (lib/icons.js)
  else icon.textContent = kind === "success" ? "✓" : kind === "error" ? "!" : "i";
  const text = document.createElement("span");
  text.textContent = message;
  t.append(icon, text);
  toastHost.append(t);
  setTimeout(() => {
    t.classList.add("toast-out");
    setTimeout(() => t.remove(), 250);
  }, toastDuration(ms));
}

// ---------- Escritorio ----------
/** La pestaña no está a la vista: oculta, minimizada o con otra ventana delante. */
const isAway = () => typeof document !== "undefined" && (document.hidden || !document.hasFocus());

/**
 * Notificación de escritorio según las preferencias.
 *   event: export | import | apex | errors   ok: false = fallo (usa la categoría "errors")
 *   ms: duración de la operación (umbral mínimo; los fallos no esperan al umbral)
 *   force: la envía siempre (prueba desde Options)
 * Devuelve true si se envió.
 */
export async function notifyDesktop({ event, ok = true, title, message, context = "", ms = 0, force = false }) {
  const p = (await getNotifyPrefs()).desktop;
  if (!force) {
    if (!p.enabled) return false;
    const failed = ok === false;
    if (failed ? !p.events.errors : !p.events[event]) return false;
    if (!failed && ms < p.minSeconds * 1000) return false;
    if (p.onlyHidden && !isAway()) return false;
  }
  try {
    await Compat.send({
      type: "notify",
      title: String(title || "Nodal"),
      message: String(message || ""),
      context: String(context || ""),
      silent: p.silent,
    });
    return true;
  } catch {
    return false;
  }
}

/** Duración legible para los mensajes (1,8 s · 2 min 05 s). */
export function fmtDuration(ms) {
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, "0")} s`;
}
