// Nodal Studio · Configuración persistente (chrome.storage.local).
//
//   nodal.settings → preferencias generales
//     { popupTab, apiVersion, theme, scale, editorFont (ver lib/appearance.js), toolbar: { export, import, apex, logs, limits, options, rest, schema, jobs } }
//   nodal.orgs     → datos por org (clave: Id de org de 15 caracteres)
//     { [orgId]: { apiHost, lightningHost, name, color, label, apiVersion, lastSeen } }
//
// El content script (script clásico) lee las mismas claves directamente; si cambias
// los nombres aquí, cámbialos también en content/content.js.

import "./appearance.js";
import { updateValue } from "./storage-safe.js";

export const SETTINGS_KEY = "nodal.settings";
export const ORGS_KEY = "nodal.orgs";
export const DEFAULT_API_VERSION = "62.0";

export const POPUP_TABS = [
  { id: "objects", label: "Objects" },
  { id: "users", label: "Users" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "org", label: "Org" },
];

/** Botones de la barra inferior del panel (orden de presentación). */
export const TOOLBAR_ITEMS = [
  { id: "export", label: "Export", tip: "Data Export / SOQL", page: "query-editor", default: true },
  { id: "import", label: "Import", tip: "Data Import", page: "data-import", default: true },
  { id: "apex", label: "Apex", tip: "Execute Anonymous", page: "apex", default: true },
  { id: "logs", label: "Logs", tip: "Debug Logs", page: "logs", default: true },
  { id: "limits", label: "Limits", tip: "Org Limits", page: "limits", default: true },
  { id: "options", label: "Options", tip: "Configuración", page: "options", default: true },
  { id: "rest", label: "REST", tip: "REST Explorer", page: "rest-console", default: false },
  { id: "schema", label: "Schema", tip: "Schema / Object Explorer", page: "schema", default: false },
  { id: "jobs", label: "Jobs", tip: "Bulk Jobs", page: "jobs", default: false },
];

/** Colores de favicon sugeridos (también se admite cualquier #RRGGBB). */
export const FAVICON_PRESETS = [
  { color: "#BA0517", name: "Producción" },
  { color: "#DD7A01", name: "UAT" },
  { color: "#9050E9", name: "QA" },
  { color: "#06A59A", name: "Dev" },
  { color: "#0176D3", name: "Azul" },
  { color: "#00A1E0", name: "Cloud" },
  { color: "#2E844A", name: "Verde" },
  { color: "#5C5C5C", name: "Gris" },
];

const { SCALE, EDITOR_FONTS, normalizeTheme, normalizeScale, normalizeEditorFont } = globalThis.NodalAppearance;

const DEFAULT_SETTINGS = Object.freeze({
  popupTab: "objects",
  apiVersion: DEFAULT_API_VERSION,
  theme: "auto",
  scale: SCALE.default,
  editorFont: EDITOR_FONTS[0].id,
  toolbar: Object.freeze(Object.fromEntries(TOOLBAR_ITEMS.map((t) => [t.id, t.default]))),
});

const store = () => globalThis.NodalCompat.api.storage.local;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const VERSION_RE = /^\d{2,3}\.0$/;

export const orgKey = (orgId) => String(orgId || "").slice(0, 15);
export const isColor = (c) => COLOR_RE.test(String(c || ""));
export const isApiVersion = (v) => VERSION_RE.test(String(v || ""));

/** Mezcla lo guardado con los valores por defecto (tolera datos parciales o antiguos). */
export function normalizeSettings(raw) {
  const s = raw && typeof raw === "object" ? raw : {};
  const toolbar = { ...DEFAULT_SETTINGS.toolbar };
  for (const t of TOOLBAR_ITEMS) if (typeof s.toolbar?.[t.id] === "boolean") toolbar[t.id] = s.toolbar[t.id];
  toolbar.options = true; // Options siempre accesible desde el panel
  return {
    popupTab: POPUP_TABS.some((t) => t.id === s.popupTab) ? s.popupTab : DEFAULT_SETTINGS.popupTab,
    apiVersion: isApiVersion(s.apiVersion) ? s.apiVersion : DEFAULT_API_VERSION,
    theme: normalizeTheme(s.theme),
    scale: normalizeScale(s.scale),
    editorFont: normalizeEditorFont(s.editorFont),
    toolbar,
  };
}

function normalizeOrg(o) {
  const out = {};
  if (!o || typeof o !== "object") return out;
  for (const k of ["apiHost", "lightningHost", "name", "instance", "environment"]) if (typeof o[k] === "string") out[k] = o[k].slice(0, 200);
  if (isColor(o.color)) out.color = o.color.toUpperCase();
  if (typeof o.label === "string") out.label = o.label.trim().slice(0, 12);
  if (isApiVersion(o.apiVersion)) out.apiVersion = o.apiVersion;
  if (Number.isFinite(o.lastSeen)) out.lastSeen = o.lastSeen;
  return out;
}

export async function getSettings() {
  return normalizeSettings((await store().get(SETTINGS_KEY))[SETTINGS_KEY]);
}

export async function saveSettings(patch) {
  return updateValue(SETTINGS_KEY, (raw) => {
    const current = normalizeSettings(raw);
    return normalizeSettings({ ...current, ...patch, toolbar: { ...current.toolbar, ...(patch.toolbar || {}) } });
  });
}

function parseOrgs(raw) {
  const out = {};
  if (raw && typeof raw === "object") for (const [id, o] of Object.entries(raw)) if (/^00D\w{12}$/.test(id)) out[id] = normalizeOrg(o);
  return out;
}

export async function getOrgs() {
  return parseOrgs((await store().get(ORGS_KEY))[ORGS_KEY]);
}

/** Actualiza (o crea) los datos de una org. Valores null eliminan la propiedad. */
export async function updateOrg(orgId, patch) {
  const id = orgKey(orgId);
  if (!/^00D\w{12}$/.test(id)) throw new Error("Id de org no válido.");
  const orgs = await updateValue(ORGS_KEY, (raw) => {
    const all = parseOrgs(raw);
    const merged = { ...(all[id] || {}), ...patch };
    for (const [k, v] of Object.entries(patch)) if (v == null || v === "") delete merged[k];
    all[id] = normalizeOrg(merged);
    return all;
  });
  return orgs[id];
}

export async function removeOrg(orgId) {
  await updateValue(ORGS_KEY, (raw) => {
    const all = parseOrgs(raw);
    delete all[orgKey(orgId)];
    return all;
  });
}

/** Versión de API efectiva para una org: la propia de la org o la predeterminada. */
export async function apiVersionFor(orgId) {
  const [settings, orgs] = await Promise.all([getSettings(), getOrgs()]);
  return orgs[orgKey(orgId)]?.apiVersion || settings.apiVersion;
}

/** Avisa cuando cambian la configuración o los datos de las orgs. */
export function onSettingsChange(cb) {
  globalThis.NodalCompat.api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes[SETTINGS_KEY] || changes[ORGS_KEY])) cb(changes);
  });
}
