// Nodal Studio · Escrituras seguras en storage.local.
//
//  · Bloqueo por clave (Web Locks) entre pestañas y proceso de fondo: leer, modificar y
//    guardar es una sola operación, así dos pestañas no se pisan los cambios.
//  · Un valor con formato inesperado no se sobrescribe: se aparta en "<clave>.recovered".
//  · Copia de los datos del usuario antes de cada cambio de formato ("nodal.backup").
//  · Las claves con el nombre anterior de la extensión se pasan a "nodal.*" la primera vez que se usa.
//  · Los errores de espacio llegan con un mensaje claro; ninguna escritura falla en silencio.
import "./browser-compat.js";
import { mainObject } from "./soql.js";

const local = () => globalThis.NodalCompat.api.storage.local;

const BACKUP_KEY = "nodal.backup";
const SCHEMA_KEY = "nodal.schema";
/** Súbelo cuando cambie el formato de alguna clave: fuerza una copia previa. */
const SCHEMA_VERSION = 3;

/** Claves con datos del usuario que entran en la copia automática. */
const USER_KEYS = [
  "nodal.qe.saved", "nodal.qe.history", "nodal.qe.current", "nodal.apex.scripts", "nodal.apex.history", "nodal.apex.current",
  "nodal.settings", "nodal.orgs", "nodal.notifications", "nodal.sound", "nodal.dates",
];

/** Claves hasta la 1.3.0 → clave actual. */
const RENAMED = {
  "orglens.savedQueries": "nodal.qe.saved",
  "orglens.queryHistory": "nodal.qe.history",
  "orglens.apexHistory": "nodal.apex.history",
  "orglens.restHistory": "nodal.rest.history",
  "orglens.import.copyOptions": "nodal.import.copyOptions",
  "orglens.qe.sound": "nodal.sound",
};
const FIRST_HISTORY_KEY = "sfil.queryHistory"; // primera versión: [{ query, tooling, ts }]
const TABS_KEY = "nodal.qe.tabs"; // 1.1.0: varias consultas por página; se conserva la activa

const tails = new Map();

/** Ejecuta fn en exclusiva para ese nombre. No anides dos bloqueos con el mismo nombre. */
export function withLock(name, fn) {
  const locks = globalThis.navigator?.locks;
  if (locks?.request) return locks.request(`nodal:${name}`, fn);
  // Sin Web Locks: cola dentro de este contexto.
  const run = (tails.get(name) || Promise.resolve()).then(fn);
  tails.set(name, run.catch(() => {}));
  return run;
}

let migration = null;

/** Todas las lecturas y escrituras de este módulo esperan a que las claves tengan su nombre actual. */
function ready() {
  migration ||= withLock("rename", renameKeys).catch((e) => {
    migration = null; // se vuelve a intentar en el próximo acceso
    throw e;
  });
  return migration;
}

async function renameKeys() {
  const old = await local().get([...Object.keys(RENAMED), FIRST_HISTORY_KEY, TABS_KEY]);
  const found = Object.keys(old);
  if (!found.length) return;
  const current = await local().get([...Object.values(RENAMED), "nodal.qe.current"]);
  const next = {};
  for (const [from, to] of Object.entries(RENAMED)) {
    if (old[from] === undefined) continue;
    if (current[to] === undefined) next[to] = old[from];
    else next[`${to}.recovered`] = { at: Date.now(), value: old[from] }; // ya hay datos nuevos: no se pisan
  }
  const first = old[FIRST_HISTORY_KEY];
  if (Array.isArray(first) && current["nodal.qe.history"] === undefined && next["nodal.qe.history"] === undefined) {
    next["nodal.qe.history"] = first.filter((x) => typeof x?.query === "string").map((x, i) => {
      const object = mainObject(x.query);
      return { id: `m${i}${Date.now().toString(36)}`, soql: x.query, tooling: !!x.tooling, ts: x.ts || Date.now(), tags: object ? [object] : [] };
    });
  }
  const tabs = Array.isArray(old[TABS_KEY]?.tabs) ? old[TABS_KEY].tabs : [];
  const active = tabs.find((t) => t?.id === old[TABS_KEY].active) || tabs[0];
  if (active && current["nodal.qe.current"] === undefined) next["nodal.qe.current"] = active;
  await local().set(next);
  await local().remove(found);
}

/** storage.local.set con un error comprensible si no queda espacio. */
export async function setValues(values) {
  await ready();
  try {
    await local().set(values);
  } catch (e) {
    const full = /quota|QUOTA_BYTES|space/i.test(e?.message || "");
    throw new Error(full
      ? "No queda espacio para guardar en el navegador. Borra historial o scripts antiguos e inténtalo de nuevo."
      : `No se pudo guardar en el navegador: ${e?.message || e}`);
  }
}

export async function readValue(key) {
  await ready();
  return (await local().get(key))[key];
}

/**
 * Lee, transforma y guarda una clave en exclusiva.
 * fn(actual) recibe undefined si no hay valor válido; si devuelve undefined no se escribe.
 */
export async function updateValue(key, fn, { valid = () => true } = {}) {
  await ready();
  return withLock(key, async () => {
    let current = await readValue(key);
    if (current !== undefined && !valid(current)) {
      await setValues({ [`${key}.recovered`]: { at: Date.now(), value: current } });
      current = undefined;
    }
    const next = await fn(current);
    if (next !== undefined) await setValues({ [key]: next });
    return next;
  });
}

/** Copia los datos del usuario una vez por versión del formato (al instalar o actualizar). */
export function prepareStorage() {
  return withLock(SCHEMA_KEY, async () => {
    const version = Number((await readValue(SCHEMA_KEY))?.version) || 1;
    if (version >= SCHEMA_VERSION) return false;
    const data = await local().get(USER_KEYS);
    if (Object.keys(data).length) await setValues({ [BACKUP_KEY]: { at: Date.now(), from: version, data } });
    await setValues({ [SCHEMA_KEY]: { version: SCHEMA_VERSION } });
    return true;
  });
}

/** Copia automática disponible: { at, data } o null. */
export async function readBackup() {
  const b = await readValue(BACKUP_KEY);
  return b && typeof b === "object" && b.data && typeof b.data === "object" ? b : null;
}

/** Restaura la copia automática. Lo que había pasa a ser la nueva copia: se puede volver atrás. */
export function restoreBackup() {
  return withLock(SCHEMA_KEY, async () => {
    const backup = await readBackup();
    if (!backup) throw new Error("No hay ninguna copia automática.");
    const data = Object.fromEntries(Object.entries(backup.data).map(([k, v]) => [RENAMED[k] || k, v]));
    const keys = Object.keys(data).filter((k) => USER_KEYS.includes(k));
    const current = await local().get(USER_KEYS);
    await setValues({ [BACKUP_KEY]: { at: Date.now(), from: "restore", data: current } });
    for (const k of keys) await updateValue(k, () => data[k]);
    return keys.length;
  });
}
