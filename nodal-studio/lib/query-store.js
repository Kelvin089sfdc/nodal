// Nodal Studio · Consultas guardadas e historial (chrome.storage.local).
// Cada consulta lleva tags; el objeto del FROM se añade como tag automático.
import { mainObject } from "./soql.js";
import { readValue, updateValue } from "./storage-safe.js";

const SAVED_KEY = "nodal.qe.saved";
const HISTORY_KEY = "nodal.qe.history";
const HISTORY_MAX = 100;
/** Tope del historial en caracteres: una lista IN enorme no debe desplazar al resto de los datos. */
const HISTORY_MAX_CHARS = 2_000_000;

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const normalize = (soql) => String(soql || "").replace(/\s+/g, " ").trim();

export function cleanTag(tag) {
  return String(tag || "").trim().replace(/^#/, "").replace(/\s+/g, "_").slice(0, 40);
}

export function uniqueTags(tags) {
  const seen = new Set();
  const out = [];
  for (const t of tags.map(cleanTag)) {
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out;
}

/** Tags automáticos de una consulta: el objeto principal del FROM. */
function autoTags(soql) {
  const obj = mainObject(soql);
  return obj ? [obj] : [];
}

/** Entrada válida de guardadas o historial, o null (tolera datos dañados o de otra versión). */
function normalizeEntry(x, saved) {
  if (!x || typeof x !== "object" || typeof x.soql !== "string" || !x.soql.trim()) return null;
  const out = { ...x, id: typeof x.id === "string" && x.id ? x.id : newId(), tooling: !!x.tooling, tags: uniqueTags(Array.isArray(x.tags) ? x.tags : []) };
  if (saved) out.name = String(x.name || "").trim() || normalize(x.soql).slice(0, 60);
  return out;
}

const parseList = (raw, saved) => (Array.isArray(raw) ? raw : []).map((x) => normalizeEntry(x, saved)).filter(Boolean);
const updateList = (key, fn) => updateValue(key, (raw) => fn(parseList(raw, key === SAVED_KEY)), { valid: Array.isArray });

function trimHistory(list) {
  let chars = 0;
  return list.slice(0, HISTORY_MAX).filter((x, i) => (chars += x.soql.length) <= HISTORY_MAX_CHARS || i === 0);
}

/** Carga guardadas e historial. */
export async function loadAll() {
  const [saved, history] = await Promise.all([readValue(SAVED_KEY), readValue(HISTORY_KEY)]);
  return { saved: parseList(saved, true), history: parseList(history, false) };
}

/** Añade al historial (o lo sube arriba si ya existe la misma consulta). */
export async function addHistory({ soql, tooling = false, all = false, bulk = false }) {
  const key = normalize(soql);
  let entry;
  await updateList(HISTORY_KEY, (list) => {
    const prev = list.find((x) => normalize(x.soql) === key && x.tooling === !!tooling);
    entry = {
      id: prev?.id || newId(),
      soql,
      tooling: !!tooling,
      all: !!all,
      bulk: !!bulk,
      ts: Date.now(),
      runs: (prev?.runs || 0) + 1,
      tags: prev?.tags?.length ? prev.tags : autoTags(soql),
    };
    return trimHistory([entry, ...list.filter((x) => x !== prev)]);
  });
  return entry;
}

/**
 * Guarda una consulta. Si existe otra con el mismo nombre (sin distinguir mayúsculas)
 * o el mismo id, se sobrescribe.
 */
export async function saveQuery({ id, name, soql, tooling = false, all = false, bulk = false, tags = [] }) {
  const title = String(name || "").trim();
  let entry;
  let existing;
  await updateList(SAVED_KEY, (list) => {
    existing = list.find((x) => (id && x.id === id) || (title && x.name.toLowerCase() === title.toLowerCase()));
    const now = Date.now();
    entry = {
      id: existing?.id || newId(),
      name: title || normalize(soql).slice(0, 60),
      soql,
      tooling: !!tooling,
      all: !!all && !tooling,
      bulk: !!bulk && !tooling,
      tags: uniqueTags(tags),
      created: existing?.created || now,
      updated: now,
    };
    return existing ? list.map((x) => (x === existing ? entry : x)) : [entry, ...list];
  });
  return { entry, replaced: !!existing };
}

/** Actualiza campos de una entrada (kind: "saved" | "history"). */
export async function updateEntry(kind, id, patch) {
  const key = kind === "saved" ? SAVED_KEY : HISTORY_KEY;
  const next = await updateList(key, (list) =>
    list.map((x) => (x.id === id ? { ...x, ...patch, tags: uniqueTags(patch.tags ?? x.tags ?? []), updated: Date.now() } : x)));
  return next.find((x) => x.id === id) || null;
}

export async function removeEntry(kind, id) {
  const key = kind === "saved" ? SAVED_KEY : HISTORY_KEY;
  await updateList(key, (list) => list.filter((x) => x.id !== id));
}

export async function clearHistory() {
  await updateList(HISTORY_KEY, () => []);
}

/** Avisa cuando otra pestaña modifica las consultas. */
export function onStoreChange(cb) {
  globalThis.NodalCompat.api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes[SAVED_KEY] || changes[HISTORY_KEY])) cb();
  });
}

/**
 * Filtra entradas. Sintaxis:
 *   texto        → nombre, SOQL o tags
 *   #Account     → sólo las que tengan ese tag (también "tag:Account")
 * Se pueden combinar: "#Account owner".
 */
export function searchEntries(list, query) {
  const words = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((x) => {
    const tags = (x.tags || []).map((t) => t.toLowerCase());
    const hay = `${x.name || ""}\n${x.soql}\n${tags.join(" ")}`.toLowerCase();
    return words.every((w) => {
      const tag = w.startsWith("#") ? w.slice(1) : w.startsWith("tag:") ? w.slice(4) : null;
      if (tag != null) return tag === "" || tags.some((t) => t.startsWith(tag));
      return hay.includes(w);
    });
  });
}
