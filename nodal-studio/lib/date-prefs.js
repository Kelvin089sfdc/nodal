// Nodal Studio · Preferencia de fechas cortas (lado de la página): lectura, cambios en vivo y panel de
// ajustes. Options guarda el formato predeterminado (savedDates); en Data Export se puede cambiar solo
// para la página abierta (createPageDates), sin tocar lo guardado.
import { DATES_KEY, DATE_FORMATS, DATE_ZONES, dateFormatter, normalizeDates } from "./date-format.js";
import { updateValue, readValue } from "./storage-safe.js";
import { h, toast } from "./ui.js";

const SAMPLE = "2026-12-22T16:14:38.000+0000";

export const getDates = async () => normalizeDates(await readValue(DATES_KEY));

export const saveDates = (patch) => updateValue(DATES_KEY, (raw) => normalizeDates({ ...normalizeDates(raw), ...patch }));

/** Avisa cuando la preferencia cambia aquí o en otra pestaña. */
export function onDatesChange(cb) {
  globalThis.NodalCompat.api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[DATES_KEY]) cb(normalizeDates(changes[DATES_KEY].newValue));
  });
}

/** Formato predeterminado: lo que se cambia queda guardado para todas las páginas. */
export const savedDates = Object.freeze({ get: getDates, set: saveDates, onChange: onDatesChange });

/**
 * Formato de una página: empieza con el predeterminado y sus cambios se olvidan al cerrarla o
 * recargarla. Mientras no se cambie aquí, sigue lo que se elija en Options.
 */
export function createPageDates() {
  const listeners = new Set();
  let own = null;
  let saved = getDates();
  const get = async () => own || saved;
  const emit = (p) => listeners.forEach((cb) => cb(p));
  onDatesChange((p) => {
    saved = p;
    if (!own) emit(p);
  });
  return {
    get,
    async set(patch) {
      const next = normalizeDates({ ...(await get()), ...patch });
      const base = await saved;
      own = ["short", "format", "zone"].every((k) => next[k] === base[k]) ? null : next;
      emit(next);
      return next;
    },
    onChange: (cb) => listeners.add(cb),
  };
}

/** "DD/MM/YYYY HH:mm · hora local", para los tooltips y avisos. */
export function describeDates({ short, format, zone }) {
  if (!short) return "ISO original";
  return `${DATE_FORMATS.find((f) => f.id === format).label} · ${zone === "utc" ? "UTC" : "hora local"}`;
}

/** Formulario con el formato, la zona horaria y un ejemplo. source: savedDates o createPageDates(). */
export function datesPanel(source, note) {
  const format = h("select", {}, h("option", { value: "iso" }, "ISO original de Salesforce"), DATE_FORMATS.map((f) => h("option", { value: f.id }, f.label)));
  const zone = h("select", {}, DATE_ZONES.map((z) => h("option", { value: z.id }, z.label)));
  const sample = h("code", { class: "dt-sample" });
  const render = (p) => {
    format.value = p.short ? p.format : "iso";
    zone.value = p.zone;
    zone.disabled = !p.short;
    sample.textContent = p.short ? dateFormatter(p)(SAMPLE) : SAMPLE;
  };
  const save = (patch) => source.set(patch).then(render, (e) => toast(e.message, "error"));
  format.addEventListener("change", () => save(format.value === "iso" ? { short: false } : { short: true, format: format.value }));
  zone.addEventListener("change", () => save({ zone: zone.value }));
  source.onChange(render);
  source.get().then(render);
  return h("div", { class: "form-stack" },
    h("label", { class: "op-field" }, h("span", {}, "Formato de fecha y hora"), format),
    h("label", { class: "op-field" }, h("span", {}, "Zona horaria"), zone),
    h("div", { class: "op-field" }, h("span", {}, "Ejemplo"), sample),
    h("small", { class: "muted" }, note, " Se aplica a la tabla, a lo que copias y a lo que descargas. El orden y la edición usan siempre el valor original."));
}
