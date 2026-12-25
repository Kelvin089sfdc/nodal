// Nodal Studio · Saved Scripts y ejecuciones recientes de Anonymous Apex (chrome.storage.local).
//
//   nodal.apex.scripts  → [{ id, name, label, code, created, updated }]  (Saved Scripts)
//   nodal.apex.current  → { code, scriptId, level }                      (editor en curso)
//   nodal.apex.history  → [{ code, ts }]                                 (últimas ejecuciones)
//
// El editor en curso es propio de cada pestaña del navegador (sessionStorage TAB_KEY);
// nodal.apex.current guarda el último usado, que es lo que ve una pestaña nueva.
import { readValue, setValues, updateValue } from "./storage-safe.js";

export const SCRIPTS_KEY = "nodal.apex.scripts";
const CURRENT_KEY = "nodal.apex.current";
const TAB_KEY = "nodal.apex.tab";
export const HISTORY_KEY = "nodal.apex.history";
export const MAX_HISTORY = 20;
export const MAX_SCRIPTS = 500;
const LOG_LEVELS = ["Finest", "Finer", "Fine", "Debug", "Info", "Warn", "Error"];

const MAX_CODE = 1_000_000;
const MAX_HISTORY_CHARS = 2_000_000;

export const newScriptId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const sameName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Valida y recorta un script (de storage o de una copia de seguridad). null si no es válido. */
export function normalizeScript(s) {
  if (!s || typeof s !== "object" || typeof s.name !== "string" || !s.name.trim() || typeof s.code !== "string") return null;
  const now = Date.now();
  return {
    id: typeof s.id === "string" && /^[\w-]{1,40}$/.test(s.id) ? s.id : newScriptId(),
    name: s.name.trim().slice(0, 80),
    label: typeof s.label === "string" ? s.label.trim().slice(0, 24) : "",
    code: s.code.slice(0, MAX_CODE),
    created: Number.isFinite(s.created) ? s.created : now,
    updated: Number.isFinite(s.updated) ? s.updated : now,
  };
}

const byUpdated = (a, b) => b.updated - a.updated;

function parseScripts(raw) {
  const seen = new Set();
  const out = [];
  for (const s of Array.isArray(raw) ? raw : []) {
    const n = normalizeScript(s);
    if (!n) continue;
    if (seen.has(n.id)) n.id = newScriptId();
    seen.add(n.id);
    out.push(n);
  }
  return out.sort(byUpdated);
}

export async function loadScripts() {
  return parseScripts(await readValue(SCRIPTS_KEY));
}

/** Aplica fn a la lista guardada en ese momento (no a una copia en memoria) y devuelve la nueva. */
export function updateScripts(fn) {
  return updateValue(
    SCRIPTS_KEY,
    (raw) => fn(parseScripts(raw)).map(normalizeScript).filter(Boolean).sort(byUpdated).slice(0, MAX_SCRIPTS),
    { valid: Array.isArray }
  );
}

/** Script con ese nombre (sin distinguir mayúsculas), excluyendo opcionalmente un id. */
export const findByName = (list, name, exceptId = null) => list.find((s) => s.id !== exceptId && sameName(s.name, name)) || null;

/** Nombre libre para una copia: "Nombre (copia)", "Nombre (copia 2)"… */
export function copyName(list, name) {
  const base = name.replace(/ \(copia(?: \d+)?\)$/, "");
  for (let i = 1; i < 1000; i++) {
    const candidate = `${base} (copia${i === 1 ? "" : ` ${i}`})`.slice(0, 80);
    if (!findByName(list, candidate)) return candidate;
  }
  return `${base} (${Date.now()})`.slice(0, 80);
}

/** Importa scripts de una copia de seguridad: los de igual nombre se actualizan. */
export async function importScripts(items) {
  let added = 0;
  let updated = 0;
  await updateScripts((list) => {
    for (const raw of Array.isArray(items) ? items : []) {
      const s = normalizeScript(raw);
      if (!s) continue;
      const existing = findByName(list, s.name);
      if (existing) {
        Object.assign(existing, { code: s.code, label: s.label, updated: Math.max(existing.updated, s.updated) });
        updated++;
      } else {
        if (list.some((x) => x.id === s.id)) s.id = newScriptId();
        list.push(s);
        added++;
      }
    }
    return list;
  });
  return { added, updated };
}

export async function loadHistory() {
  return parseHistory(await readValue(HISTORY_KEY));
}

function parseHistory(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((x) => x && typeof x.code === "string" && x.code.trim())
    .map((x) => ({ code: x.code, ts: Number.isFinite(x.ts) ? x.ts : Date.now() }))
    .slice(0, MAX_HISTORY);
}

/** Añade una ejecución al principio (si el mismo código ya estaba, sube arriba sin duplicarse). */
export async function addHistory(code) {
  return updateValue(HISTORY_KEY, (raw) => {
    let chars = 0;
    return [{ code, ts: Date.now() }, ...parseHistory(raw).filter((x) => x.code !== code)]
      .slice(0, MAX_HISTORY)
      .filter((x, i) => (chars += x.code.length) <= MAX_HISTORY_CHARS || i === 0);
  }, { valid: Array.isArray });
}

export async function clearHistory() {
  await updateValue(HISTORY_KEY, () => []);
}

/** Estado del editor: el de esta pestaña o, si es nueva, el último usado. null si no hay ninguno. */
export async function loadCurrent() {
  let raw = null;
  try {
    raw = JSON.parse(sessionStorage.getItem(TAB_KEY) || "null");
  } catch {
    raw = null;
  }
  if (typeof raw?.code !== "string") raw = await readValue(CURRENT_KEY);
  if (typeof raw?.code !== "string") return null;
  return {
    code: raw.code,
    scriptId: typeof raw.scriptId === "string" ? raw.scriptId : null,
    level: LOG_LEVELS.includes(raw.level) ? raw.level : "Debug",
  };
}

/** Guarda el editor de esta pestaña. Es síncrono: también sirve al cerrar la página. */
function saveTabCurrent(current) {
  try {
    sessionStorage.setItem(TAB_KEY, JSON.stringify(current));
  } catch {
    /* sessionStorage lleno: queda la copia de saveCurrent */
  }
}

export async function saveCurrent(current) {
  saveTabCurrent(current);
  await setValues({ [CURRENT_KEY]: current });
}
