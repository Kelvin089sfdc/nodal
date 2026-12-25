// Utilidades de interfaz compartidas por las páginas de la extensión.
import { toast } from "./notify.js";
import { parseDelimited, toDelimited } from "./delimited.js";

/** Escala aplicada a la página: getBoundingClientRect y la ventana miden sin descontarla. */
export const pageZoom = () => document.documentElement.currentCSSZoom || 1;

export const $ = (sel, root = document) => root.querySelector(sel);

/** Crea elementos DOM de forma segura (sin innerHTML). */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

export const getParams = () => new URLSearchParams(location.search);

export function debounce(fn, ms = 150) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---------- Toasts ----------
// Servicio único: posición, duración y filtro según Options › Notificaciones.
export { toast };

// Red de seguridad: ningún fallo asíncrono de una página se queda sin avisar.
if (typeof window !== "undefined") {
  window.addEventListener("unhandledrejection", (e) => {
    const err = e.reason;
    if (err?.name === "AbortError") return e.preventDefault();
    if (!err?.shown) toast(err?.message || String(err), "error", 5000);
  });
}

// ---------- Estado / errores ----------
export function setBadge(el, kind, text) {
  el.className = `badge badge-${kind}`;
  el.textContent = text;
}

export function showError(el, message) {
  el.textContent = message;
  el.hidden = false;
}

export function hideError(el) {
  el.textContent = "";
  el.hidden = true;
}

// ---------- Tablas ----------
/** Flecha de orden de una cabecera. dir: 1 ascendente, -1 descendente, 0 sin orden (se ve al pasar el cursor). */
export function sortIndicator(dir) {
  const el = h("span", { class: `sort-ind${dir ? "" : " off"}` });
  el.innerHTML = globalThis.NodalIcons.svg(dir < 0 ? "arrowDown" : "arrowUp"); // marcado propio (lib/icons.js)
  return el;
}

// ---------- Confirmación visual en botones ----------
// Último elemento pulsado (ratón o Enter/Espacio) para saber qué botón lanzó una copia.
let lastPress = { el: null, at: 0 };
if (typeof document !== "undefined") {
  const mark = (el) => (lastPress = { el, at: performance.now() });
  document.addEventListener("pointerdown", (e) => mark(e.target), true);
  document.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && mark(document.activeElement), true);
}

/** Botón que el usuario acaba de pulsar (o null si la acción no vino de un botón). */
function pressedButton() {
  if (performance.now() - lastPress.at > 4000) return null;
  return lastPress.el?.closest?.("button, .btn") || null;
}

/** Cambia el botón a un ✓ verde durante un instante (copiado, guardado…). */
export function flashDone(btn, label = "Copiado") {
  if (!btn?.isConnected) return;
  btn.dataset.done = btn.offsetWidth >= 88 ? ` ${label}` : "";
  btn.classList.remove("is-done");
  void btn.offsetWidth; // reinicia la animación
  btn.classList.add("is-done");
  clearTimeout(btn._doneTimer);
  btn._doneTimer = setTimeout(() => btn.classList.remove("is-done"), 1300);
}

// ---------- Portapapeles y descargas ----------
/**
 * Copia texto y confirma en el botón que lanzó la acción. Si el navegador no lo permite,
 * avisa y lanza un error, para que quien llama no anuncie una copia que no se hizo.
 */
export async function copyText(text) {
  const btn = pressedButton();
  if (!(await globalThis.NodalCompat.writeClipboard(text, document.querySelector("dialog[open]")))) {
    toast("El navegador no permitió copiar al portapapeles: vuelve a intentarlo", "error");
    throw Object.assign(new Error("No se pudo copiar al portapapeles."), { shown: true });
  }
  flashDone(btn);
}

/** content: texto, o un Blob o File ya preparado (exportaciones grandes). */
export function download(filename, content, mime) {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type: mime }));
  const a = h("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  // Un archivo grande tarda en escribirse: revocar antes corta la descarga.
  setTimeout(() => URL.revokeObjectURL(url), 15 * 60_000);
}

export const timestamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");

// ---------- CSV / TSV ----------
export { parseDelimited, toDelimited };

// ---------- Barra superior ----------
const NAV = [
  ["query-editor", "Export"],
  ["data-import", "Import"],
  ["jobs", "Jobs"],
  ["rest-console", "REST"],
  ["apex", "Apex"],
  ["logs", "Logs"],
  ["schema", "Schema"],
  ["limits", "Limits"],
  ["options", "Options"],
];

export function initTopbar(host, current) {
  const pill = $("#orgHost");
  if (pill) pill.textContent = host || "Sin org";
  const nav = $("#nav");
  if (nav && host) {
    nav.replaceChildren(
      ...NAV.map(([page, label]) =>
        h(
          "a",
          {
            href: `${page}.html?host=${encodeURIComponent(host)}`,
            class: page === current ? "active" : null,
            target: page === current ? null : "_blank",
          },
          label
        )
      )
    );
  }
}

/**
 * Entorno de la org para las confirmaciones de seguridad: "prod" | "sandbox" | "dev" | "unknown".
 * Mientras no se sepa ("unknown") se trata como Producción.
 */
let orgKind = "unknown";
export const isProductionOrUnknown = () => orgKind === "prod" || orgKind === "unknown";
export const productionWarning = () =>
  orgKind === "prod" ? "⚠ Estás en PRODUCCIÓN." : "⚠ No se pudo comprobar el tipo de org: trátala como PRODUCCIÓN.";

let orgLookup = null;

/**
 * Pide confirmación antes de una acción que modifica datos en Producción (o si no se sabe qué org es).
 * En Sandbox, Developer y Scratch devuelve true sin preguntar.
 */
export async function confirmInProduction(message) {
  if (orgKind === "unknown" && orgLookup) await Promise.race([orgLookup, new Promise((r) => setTimeout(r, 5000))]);
  return !isProductionOrUnknown() || confirm(`${productionWarning()}\n\n${message}\n\n¿Continuar?`);
}

/** Muestra nombre de la org y tipo de entorno (Sandbox / Developer / Producción). */
export function loadOrgInfo(sf) {
  return (orgLookup = readOrgInfo(sf));
}

async function readOrgInfo(sf) {
  sf.userInfo().catch(() => {}); // identidad de la sesión: detecta un cambio de usuario al renovarla
  try {
    const org = await sf.orgInfo();
    const pill = $("#orgHost");
    if (pill) {
      pill.textContent = org.Name;
      pill.title = sf.apiHost;
    }
    const env = $("#envBadge");
    const isDev = /developer/i.test(org.OrganizationType || "");
    const kind = org.IsSandbox ? "sandbox" : isDev ? "dev" : "prod";
    orgKind = kind;
    if (env) {
      env.textContent = org.IsSandbox ? "Sandbox" : isDev ? "Developer" : "Producción";
      env.className = `env env-${kind}`;
      env.hidden = false;
    }
    return org;
  } catch {
    return null;
  }
}
