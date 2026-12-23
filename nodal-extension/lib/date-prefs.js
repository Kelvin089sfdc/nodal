// Nodal · Preferencia de fechas cortas (lado de la página): lectura, cambios en vivo y panel de
// ajustes. El mismo panel se usa en Options y en el menú de la barra de resultados de Data Export.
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

/** "DD/MM/YYYY HH:mm · hora local", para los tooltips y avisos. */
export function describeDates({ short, format, zone }) {
  if (!short) return "ISO original";
  return `${DATE_FORMATS.find((f) => f.id === format).label} · ${zone === "utc" ? "UTC" : "hora local"}`;
}

/** Formulario con el formato, la zona horaria y un ejemplo. */
export function datesPanel() {
  const format = h("select", {}, h("option", { value: "iso" }, "ISO original de Salesforce"), DATE_FORMATS.map((f) => h("option", { value: f.id }, f.label)));
  const zone = h("select", {}, DATE_ZONES.map((z) => h("option", { value: z.id }, z.label)));
  const sample = h("code", { class: "dt-sample" });
  const render = (p) => {
    format.value = p.short ? p.format : "iso";
    zone.value = p.zone;
    zone.disabled = !p.short;
    sample.textContent = p.short ? dateFormatter(p)(SAMPLE) : SAMPLE;
  };
  const save = (patch) => saveDates(patch).then(render, (e) => toast(e.message, "error"));
  format.addEventListener("change", () => save(format.value === "iso" ? { short: false } : { short: true, format: format.value }));
  zone.addEventListener("change", () => save({ zone: zone.value }));
  onDatesChange(render);
  getDates().then(render);
  return h("div", { class: "form-stack" },
    h("label", { class: "op-field" }, h("span", {}, "Formato de fecha y hora"), format),
    h("label", { class: "op-field" }, h("span", {}, "Zona horaria"), zone),
    h("div", { class: "op-field" }, h("span", {}, "Ejemplo"), sample),
    h("small", { class: "muted" }, "Se aplica a la tabla, a lo que copias y a lo que descargas. El orden y la edición usan siempre el valor original."));
}
