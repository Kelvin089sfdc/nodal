// Nodal Studio · Jobs de Bulk API 2.0 lanzados desde esta extensión (chrome.storage.local).
//
//   nodal.jobs.recent   → [{ id, orgId, object, operation, soql, columns, createdAt }] (los más recientes primero)
//   nodal.jobs.notified → Ids de los jobs cuyo final ya se avisó, para no repetirlo en cada pestaña
//   nodal.jobs.split    → última división elegida al descargar: { split, bom }
//
// Permite cerrar la pestaña y retomar el seguimiento o la descarga en Jobs. No se guardan
// resultados ni datos de la sesión.
import { readValue, updateValue } from "./storage-safe.js";
import { orgKey } from "./settings.js";

const RECENT_KEY = "nodal.jobs.recent";
const NOTIFIED_KEY = "nodal.jobs.notified";
const SPLIT_KEY = "nodal.jobs.split";
const MAX_RECENT = 100;
const MAX_NOTIFIED = 300;
const KEEP_MS = 8 * 24 * 60 * 60 * 1000; // Salesforce conserva los jobs y sus resultados 7 días

const JOB_ID = /^750[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
export const isJobId = (id) => JOB_ID.test(String(id || ""));

const opts = { valid: Array.isArray };
const fresh = (list) => list.filter((j) => isJobId(j?.id) && Date.now() - (j.createdAt || 0) < KEEP_MS);

/** Guarda un job recién creado. */
export function rememberJob({ id, orgId, object, operation, soql, columns }) {
  const job = { id, orgId: orgKey(orgId), object: object || "", operation, soql, columns, createdAt: Date.now() };
  return updateValue(RECENT_KEY, (list = []) => [job, ...fresh(list).filter((j) => j.id !== id)].slice(0, MAX_RECENT), opts);
}

/** Jobs guardados de una org. */
export async function recentJobs(orgId) {
  const list = await readValue(RECENT_KEY);
  return Array.isArray(list) ? fresh(list).filter((j) => j.orgId === orgKey(orgId)) : [];
}

/** Olvida jobs que ya no existen en Salesforce. */
export function forgetJobs(ids) {
  return updateValue(RECENT_KEY, (list = []) => list.filter((j) => !ids.includes(j.id)), opts);
}

/** true para la primera pestaña que pide avisar del final de un job; false para las demás. */
export async function claimNotice(id) {
  let first = false;
  await updateValue(NOTIFIED_KEY, (list = []) => {
    first = !list.includes(id);
    return first ? [id, ...list].slice(0, MAX_NOTIFIED) : undefined;
  }, opts);
  return first;
}

/** Opciones de división de un CSV. rows / bytes: límite de cada parte. */
export const SPLITS = [
  { id: "none", label: "Sin dividir (un único archivo)" },
  { id: "r100000", label: "Cada 100.000 filas", rows: 100_000 },
  { id: "r250000", label: "Cada 250.000 filas", rows: 250_000 },
  { id: "r500000", label: "Cada 500.000 filas", rows: 500_000 },
  { id: "r1000000", label: "Cada 1.000.000 de filas", rows: 1_000_000 },
  { id: "m25", label: "Partes de 25 MB", bytes: 25 * 1024 * 1024 },
  { id: "m50", label: "Partes de 50 MB", bytes: 50 * 1024 * 1024 },
  { id: "m100", label: "Partes de 100 MB", bytes: 100 * 1024 * 1024 },
];

export async function getSplit() {
  const v = await readValue(SPLIT_KEY);
  return { split: SPLITS.some((s) => s.id === v?.split) ? v.split : "none", bom: v?.bom !== false };
}

export const saveSplit = ({ split, bom }) => updateValue(SPLIT_KEY, () => ({ split, bom }));
