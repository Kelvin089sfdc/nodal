// Nodal Studio · Options
// Pestaña predeterminada del panel, botones visibles de la barra, API Version
// predeterminada, color de favicon / etiqueta / versión por org y copia de
// seguridad (exportar / importar JSON con configuración, orgs y Saved Queries).
// Fechas cortas de Data Export. Notificaciones: sonido y tarjeta al terminar, escritorio por
// evento / pestaña inactiva / silencio y toasts por posición, duración y filtro, con botones de prueba.
import {
  SETTINGS_KEY, DEFAULT_API_VERSION, POPUP_TABS, TOOLBAR_ITEMS, FAVICON_PRESETS,
  getSettings, saveSettings, getOrgs, updateOrg, removeOrg, normalizeSettings, isColor, isApiVersion, onSettingsChange,
} from "../lib/settings.js";
import * as Store from "../lib/query-store.js";
import * as Scripts from "../lib/apex-store.js";
import {
  NOTIFY_KEY, TOAST_POSITIONS, TOAST_DURATIONS, MIN_SECONDS, DESKTOP_EVENTS,
  getNotifyPrefs, saveNotifyPrefs, normalizeNotify, notifyDesktop,
} from "../lib/notify.js";
import { $, h, getParams, toast, showError, hideError, copyText, download, timestamp, initTopbar } from "../lib/ui.js";
import { readBackup, readValue, restoreBackup, updateValue } from "../lib/storage-safe.js";
import { getSound, saveSound, normalizeSound } from "../lib/sound.js";
import { soundPanel } from "../lib/sound-panel.js";
import { normalizeDates } from "../lib/date-format.js";
import { datesPanel, getDates, saveDates, savedDates } from "../lib/date-prefs.js";

const Compat = globalThis.NodalCompat;
const Icons = globalThis.NodalIcons;
const { THEMES, EDITOR_FONTS, SCALE } = globalThis.NodalAppearance;
Icons.hydrate();

const DRAFT_KEY = "nodal.qe.current"; // consulta en curso de Data Export
const BACKUP_VERSION = 1;
const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const host = getParams().get("host");
const errorEl = $("#error");

/** Versiones ofrecidas sin conexión (la más reciente primero). */
const VERSIONS = Array.from({ length: 68 - 45 + 1 }, (_, i) => `${68 - i}.0`);

const TOOL_ICONS = { export: "exportData", import: "importData", apex: "apex", logs: "logs", limits: "gauge", options: "options", rest: "code", schema: "schema", jobs: "layers" };

let settings = null;
let orgs = {};
let notify = null;

init();

async function init() {
  initTopbar(host, "options");
  if (!host) $("#orgHost").textContent = "Configuración";
  renderShortcuts();
  bindBackup();
  bindAutoBackup();
  bindNotify();
  $("#datesPanel").append(datesPanel(savedDates, "Es el formato con el que se abre Data Export."));
  $("#soundPanel").append(soundPanel());
  Icons.hydrate($("#soundPanel"));
  if (location.hash === "#avisos") $("#avisos").scrollIntoView();
  $("#orgSearch").addEventListener("input", renderOrgs);
  await reload();
  onSettingsChange(reload);
}

async function reload() {
  [settings, orgs, notify] = await Promise.all([getSettings(), getOrgs(), getNotifyPrefs()]);
  renderGeneral();
  renderOrgs();
  renderNotify();
}

// ======================= General =======================
function versionOptions(select, current, { withDefault } = {}) {
  const list = [...VERSIONS];
  if (current && !list.includes(current)) list.push(current);
  list.sort((a, b) => parseFloat(b) - parseFloat(a));
  const options = list.map((v) => h("option", { value: v }, `v${v}${v === DEFAULT_API_VERSION ? " · predeterminada de Nodal Studio" : ""}`));
  if (withDefault) options.unshift(h("option", { value: "" }, `Predeterminada (${settings.apiVersion})`));
  select.replaceChildren(...options);
  select.value = current || "";
}

function renderGeneral() {
  const tab = $("#popupTab");
  if (!tab.options.length) {
    tab.replaceChildren(...POPUP_TABS.map((t, i) => h("option", { value: t.id }, `${t.label}  (Alt+${i + 1})`)));
    tab.addEventListener("change", () => persist({ popupTab: tab.value }, `El panel se abrirá en ${tab.selectedOptions[0].textContent.split(" ")[0]}`));
  }
  tab.value = settings.popupTab;

  const ver = $("#apiVersion");
  versionOptions(ver, settings.apiVersion);
  ver.onchange = () => persist({ apiVersion: ver.value }, `API Version predeterminada: v${ver.value}`);

  const theme = $("#theme");
  if (!theme.options.length) {
    const group = (label, dark) => h("optgroup", { label }, ...THEMES.filter((t) => t.dark === dark).map((t) => h("option", { value: t.id }, t.label)));
    theme.replaceChildren(h("option", { value: "auto" }, "Automático (Tokyo Night o Tokyo Light según el sistema)"), group("Oscuros", true), group("Claros", false));
    theme.addEventListener("change", () => persist({ theme: theme.value }, `Tema: ${theme.selectedOptions[0].textContent}`));
  }
  theme.value = settings.theme;

  const font = $("#editorFont");
  if (!font.options.length) {
    font.replaceChildren(...EDITOR_FONTS.map((f) => h("option", { value: f.id }, f.label)));
    font.addEventListener("change", () => persist({ editorFont: font.value }, `Fuente del editor (Query / Apex): ${font.selectedOptions[0].textContent}`));
  }
  font.value = settings.editorFont;
  renderScale();

  const box = $("#toolbarItems");
  box.replaceChildren(
    ...TOOLBAR_ITEMS.map((t) => {
      const input = h("input", { type: "checkbox", disabled: t.id === "options" });
      input.checked = settings.toolbar[t.id];
      input.addEventListener("change", () =>
        persist({ toolbar: { [t.id]: input.checked } }, `${t.label} ${input.checked ? "visible" : "oculto"} en la barra`));
      return h("label", { class: `op-tool${input.checked ? " on" : ""}`, title: t.id === "options" ? "Options siempre está disponible en el panel" : t.tip },
        input,
        h("span", { class: "op-tool-icon", "data-icon": TOOL_ICONS[t.id] }),
        h("span", { class: "op-tool-text" }, h("b", {}, t.label), h("small", {}, t.tip + (t.default ? "" : " · desactivado por defecto"))));
    })
  );
  Icons.hydrate(box);
}

/** La escala se aplica al soltar el control: hacerlo mientras se arrastra lo movería bajo el cursor. */
function renderScale() {
  const range = $("#scale");
  const reset = $("#scaleReset");
  if (!range.max || range.max !== String(SCALE.max)) {
    Object.assign(range, { min: SCALE.min, max: SCALE.max, step: SCALE.step });
    reset.textContent = `Restablecer (${SCALE.default} %)`;
    const save = (scale) => persist({ scale }, `Escala de la interfaz: ${scale} %`);
    range.addEventListener("input", () => ($("#scaleValue").textContent = `${range.value} %`));
    range.addEventListener("change", () => save(Number(range.value)));
    reset.addEventListener("click", () => save(SCALE.default));
  }
  range.value = settings.scale;
  $("#scaleValue").textContent = `${settings.scale} %`;
  reset.disabled = settings.scale === SCALE.default;
}

async function persist(patch, message) {
  try {
    settings = await saveSettings(patch);
    renderGeneral();
    if (patch.apiVersion) renderOrgs();
    toast(message, "success", 1600);
  } catch (e) {
    toast(e.message, "error");
  }
}

// ======================= Orgs =======================
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Mismo dibujo que usa el content script para el favicon de la org. */
function faviconFor(color, label) {
  const ink = luminance(color) > 0.45 ? "#0F172A" : "#FFFFFF";
  const text = String(label || "").replace(/[^\p{L}\p{N}]/gu, "").slice(0, 3).toUpperCase();
  const fit = { 1: { size: 22, y: 24, len: 0 }, 2: { size: 18, y: 22.5, len: 25 }, 3: { size: 15, y: 21.5, len: 27 } }[text.length];
  const glyph = text
    ? `<text x="16" y="${fit.y}" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="700" font-size="${fit.size}"${fit.len ? ` textLength="${fit.len}" lengthAdjust="spacingAndGlyphs"` : ""} fill="${ink}">${text}</text>`
    : `<path d="M18 4 8 18h6v10l10-14h-6z" fill="${ink}"/>`;
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="8" fill="${color}"/>${glyph}</svg>`)}`;
}

const ENV_LABEL = { production: "Producción", sandbox: "Sandbox", dev: "Developer", scratch: "Scratch" };
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
function relTime(ts) {
  if (!ts) return "—";
  const s = (ts - Date.now()) / 1000;
  for (const [u, sec] of [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]]) {
    if (Math.abs(s) >= sec) return rtf.format(Math.round(s / sec), u);
  }
  return rtf.format(0, "minute");
}

async function patchOrg(id, patch, message) {
  try {
    orgs[id] = await updateOrg(id, patch);
    renderOrgs();
    if (message) toast(message, "success", 1500);
  } catch (e) {
    toast(e.message, "error");
  }
}

function renderOrgs() {
  const q = $("#orgSearch").value.trim().toLowerCase();
  const all = Object.entries(orgs).sort((a, b) => (b[1].lastSeen || 0) - (a[1].lastSeen || 0));
  const list = all.filter(([id, o]) => !q || [id, o.name, o.apiHost, o.label, ENV_LABEL[o.environment]].some((s) => String(s || "").toLowerCase().includes(q)));
  $("#orgCount").textContent = all.length ? `${list.length === all.length ? all.length : `${list.length} de ${all.length}`} org${all.length === 1 ? "" : "s"}` : "";
  $("#orgEmpty").hidden = all.length > 0;
  const table = $("#orgTable");
  table.hidden = !all.length;
  if (!all.length) return;

  table.replaceChildren(
    h("thead", {}, h("tr", {}, ...["Favicon", "Etiqueta", "Org", "Entorno", "API Version", "Última visita", ""].map((t) => h("th", {}, t)))),
    h("tbody", {}, ...list.map(([id, o]) => orgRow(id, o)))
  );
  Icons.hydrate(table);
}

function orgRow(id, o) {
  const name = o.name || o.apiHost || id;
  const color = o.color || null;

  const swatches = h("div", { class: "nd-swatches op-swatches", role: "group", "aria-label": `Color de favicon de ${name}` },
    h("button", { class: "op-swatch none", type: "button", title: "Sin color (favicon original)", "aria-pressed": String(!color), onclick: () => patchOrg(id, { color: null }, "Favicon original restaurado") }),
    ...FAVICON_PRESETS.map((p) =>
      h("button", {
        class: "op-swatch",
        type: "button",
        style: `background:${p.color}`,
        title: `${p.name} · ${p.color}`,
        "aria-label": `${p.name} ${p.color}`,
        "aria-pressed": String(color === p.color),
        onclick: () => patchOrg(id, { color: p.color }, `Color ${p.name} aplicado a ${name}`),
      })),
    (() => {
      const input = h("input", { type: "color", "aria-label": "Otro color" });
      input.value = (color || "#0176D3").toLowerCase();
      input.addEventListener("change", () => isColor(input.value) && patchOrg(id, { color: input.value.toUpperCase() }, `Color ${input.value.toUpperCase()} aplicado`));
      return h("label", { class: "op-swatch custom", title: "Otro color…", "aria-pressed": String(!!color && !FAVICON_PRESETS.some((p) => p.color === color)) }, input);
    })());

  const label = h("input", { class: "op-label", type: "text", maxlength: 3, value: o.label || "", placeholder: "PRD", "aria-label": `Etiqueta del favicon de ${name}` });
  label.addEventListener("change", () => patchOrg(id, { label: label.value.trim().toUpperCase() || null }, "Etiqueta actualizada"));
  label.addEventListener("keydown", (e) => e.key === "Enter" && label.blur());

  const ver = h("select", { class: "qe-select op-ver", "aria-label": `API Version de ${name}` });
  versionOptions(ver, o.apiVersion || "", { withDefault: true });
  ver.addEventListener("change", () => patchOrg(id, { apiVersion: isApiVersion(ver.value) ? ver.value : null }, `API Version de ${name}: ${ver.value ? `v${ver.value}` : "predeterminada"}`));

  const openUrl = o.lightningHost ? `https://${o.lightningHost}/lightning/page/home` : o.apiHost ? `https://${o.apiHost}/` : null;
  return h("tr", {},
    h("td", {}, h("div", { class: "op-fav" },
      color ? h("img", { src: faviconFor(color, o.label), width: 24, height: 24, alt: "" }) : h("span", { class: "op-fav-none", title: "Sin color: favicon de Salesforce" }, "—"),
      swatches)),
    h("td", {}, label),
    h("td", {}, h("div", { class: "op-org" },
      h("b", {}, name),
      h("small", {}, `${id}${o.apiHost ? ` · ${o.apiHost}` : ""}`))),
    h("td", {}, o.environment ? h("span", { class: `nd-env ${o.environment}` }, ENV_LABEL[o.environment] || o.environment) : "—"),
    h("td", {}, ver),
    h("td", { class: "muted", title: o.lastSeen ? new Date(o.lastSeen).toLocaleString() : "" }, relTime(o.lastSeen)),
    h("td", { class: "op-row-actions" },
      openUrl ? h("a", { class: "btn btn-sm btn-ghost btn-icon", href: openUrl, target: "_blank", rel: "noopener", title: `Abrir ${name}`, "aria-label": `Abrir ${name}`, "data-icon": "external" }) : null,
      h("button", {
        class: "btn btn-sm btn-ghost btn-icon danger",
        type: "button",
        title: "Olvidar esta org (color, etiqueta y versión)",
        "aria-label": `Olvidar ${name}`,
        "data-icon": "trash",
        onclick: async () => {
          if (!confirm(`¿Olvidar "${name}"? Se borran su color de favicon, etiqueta y API Version. Volverá a aparecer al abrir el panel en esa org.`)) return;
          await removeOrg(id);
          delete orgs[id];
          renderOrgs();
          toast("Org eliminada de la lista");
        },
      })));
}

// ======================= Notificaciones =======================
function renderNotify() {
  const d = notify.desktop;
  const t = notify.toast;
  $("#nDesktop").checked = d.enabled;
  $("#nDesktopOpts").disabled = !d.enabled;
  $("#nOnlyHidden").checked = d.onlyHidden;
  $("#nSilent").checked = d.silent;
  for (const e of DESKTOP_EVENTS) $(`#nEv-${e.id}`).checked = d.events[e.id];
  const min = $("#nMinSeconds");
  if (![...min.options].some((o) => Number(o.value) === d.minSeconds)) min.append(h("option", { value: String(d.minSeconds) }, `${d.minSeconds} s`));
  min.value = String(d.minSeconds);
  const dur = $("#nDuration");
  if (![...dur.options].some((o) => Number(o.value) === t.duration)) dur.append(h("option", { value: String(t.duration) }, `${t.duration} s`));
  dur.value = String(t.duration);
  $("#nCard").checked = notify.finish.card;
  $("#nHideRoutine").checked = t.hideRoutine;
  for (const input of document.querySelectorAll('input[name="nPos"]')) input.checked = input.value === t.position;
}

async function patchNotify(patch, message) {
  try {
    notify = await saveNotifyPrefs(patch);
    renderNotify();
    if (message) toast(message, "success", 1600, { force: true });
  } catch (e) {
    toast(e.message, "error");
  }
}

function bindNotify() {
  $("#nEvents").replaceChildren(
    ...DESKTOP_EVENTS.map((e) => {
      const input = h("input", { type: "checkbox", id: `nEv-${e.id}` });
      input.addEventListener("change", () =>
        patchNotify({ desktop: { events: { [e.id]: input.checked } } }, `${e.label}: ${input.checked ? "con aviso" : "sin aviso"}`));
      return h("label", { class: "op-check" }, input, e.label);
    })
  );
  if (Compat.isFirefox) {
    // Firefox no deja elegir el sonido por notificación: lo decide el sistema operativo.
    $("#nSilent").disabled = true;
    $("#nSilent").parentElement.title = "Firefox no permite silenciar sus notificaciones desde una extensión: usa el modo No molestar del sistema.";
  }
  $("#nMinSeconds").replaceChildren(...MIN_SECONDS.map((s) => h("option", { value: String(s) }, s === 0 ? "0 s · siempre, también en consultas rápidas" : `${s} s o más`)));
  $("#nDuration").replaceChildren(...TOAST_DURATIONS.map((d) => h("option", { value: String(d.value) }, d.label)));
  // Orden visual de la miniatura: arriba izquierda/derecha, abajo izquierda/derecha.
  const order = ["top-left", "top-right", "bottom-left", "bottom-right"];
  $("#nPosition").replaceChildren(
    ...order.map((id) => {
      const p = TOAST_POSITIONS.find((x) => x.id === id);
      const input = h("input", { type: "radio", name: "nPos", value: id, "aria-label": p.label });
      input.addEventListener("change", () => input.checked && patchNotify({ toast: { position: id } }, `Toasts: ${p.label.toLowerCase()}`));
      const dot = h("span", { class: "op-pos-dot", "aria-hidden": "true" });
      return h("label", { class: "op-pos-opt" }, input,
        h("span", { class: "op-pos-face" }, id.endsWith("left") ? dot : null, p.label, id.endsWith("right") ? dot : null));
    })
  );

  $("#nDesktop").addEventListener("change", (e) =>
    patchNotify({ desktop: { enabled: e.target.checked } }, e.target.checked ? "Notificaciones de escritorio activadas" : "Notificaciones de escritorio desactivadas"));
  $("#nOnlyHidden").addEventListener("change", (e) =>
    patchNotify({ desktop: { onlyHidden: e.target.checked } }, e.target.checked ? "Sólo se avisará con la pestaña en segundo plano" : "Se avisará también con la pestaña activa"));
  $("#nSilent").addEventListener("change", (e) =>
    patchNotify({ desktop: { silent: e.target.checked } }, e.target.checked ? "Notificaciones en modo silencioso" : "Notificaciones con sonido del sistema"));
  $("#nMinSeconds").addEventListener("change", (e) => {
    const s = Number(e.target.value);
    patchNotify({ desktop: { minSeconds: s } }, s ? `Aviso para operaciones de ${s} s o más` : "Aviso al terminar cualquier operación");
  });
  $("#nCard").addEventListener("change", (e) =>
    patchNotify({ finish: { card: e.target.checked } }, e.target.checked ? "Se mostrará la tarjeta al terminar" : "Tarjeta al terminar desactivada"));
  $("#nDuration").addEventListener("change", (e) => patchNotify({ toast: { duration: Number(e.target.value) } }, `Duración de los toasts: ${String(e.target.value).replace(".", ",")} s`));
  $("#nHideRoutine").addEventListener("change", (e) =>
    patchNotify({ toast: { hideRoutine: e.target.checked } }, e.target.checked ? "Avisos rutinarios ocultos (los errores se siguen mostrando)" : "Se muestran todos los avisos"));

  // Cambios desde otra pestaña de Options o por una importación.
  Compat.api.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[NOTIFY_KEY] || !notify) return;
    notify = normalizeNotify(changes[NOTIFY_KEY].newValue);
    renderNotify();
  });

  $("#testToast").addEventListener("click", () => {
    const p = TOAST_POSITIONS.find((x) => x.id === notify.toast.position);
    toast(`Así se verán los avisos de Nodal Studio · ${p.label.toLowerCase()} · ${String(notify.toast.duration).replace(".", ",")} s`, "success", undefined, { force: true });
    if (notify.toast.hideRoutine) toast("Con \"Ocultar avisos rutinarios\" sólo verás avisos como este: los de error", "error", undefined, { force: true });
  });

  $("#testDesktop").addEventListener("click", async () => {
    const level = await Compat.notificationPermission();
    if (level === "denied") {
      $("#nPermission").textContent = `${Compat.browserName} tiene bloqueadas las notificaciones de Nodal Studio: actívalas en ${Compat.settingsHint.notifications}.`;
      toast(`Las notificaciones de escritorio están bloqueadas en ${Compat.browserName}`, "error", undefined, { force: true });
      return;
    }
    const sent = await notifyDesktop({
      force: true,
      title: "✓ Notificación de prueba de Nodal Studio",
      message: notify.desktop.enabled
        ? `Así avisará Nodal Studio al terminar operaciones de ${notify.desktop.minSeconds} s o más${notify.desktop.onlyHidden ? " con la pestaña en segundo plano" : ""}.`
        : "Las notificaciones de escritorio están desactivadas: esta prueba se envía igualmente.",
      context: notify.desktop.silent && !Compat.isFirefox ? "Modo silencioso" : "Con sonido del sistema",
    });
    $("#nPermission").textContent = sent
      ? `Enviada. Si no aparece, revisa que el sistema operativo permita las notificaciones de ${Compat.browserName} (Windows: Configuración › Sistema › Notificaciones; macOS: Ajustes › Notificaciones).`
      : "No se pudo enviar la notificación de prueba.";
    toast(sent ? "Notificación de escritorio enviada" : "No se pudo enviar la notificación de escritorio", sent ? "success" : "error", undefined, { force: true });
  });
}

// ======================= Copia de seguridad =======================
/** Copia que hace Nodal Studio antes de un cambio de formato o de una restauración. */
async function bindAutoBackup() {
  const box = $("#autoBackup");
  const backup = await readBackup();
  box.hidden = !backup;
  if (!backup) return;
  const when = new Date(backup.at).toLocaleString();
  $("#autoBackupInfo").textContent = `Copia automática del ${when}.`;
  $("#restoreBackup").onclick = async () => {
    if (!confirm(`¿Restaurar la copia automática del ${when}?\n\nReemplaza tu configuración, orgs, consultas y scripts actuales. Lo que tienes ahora pasará a ser la copia automática, por si quieres volver atrás.`)) return;
    try {
      await restoreBackup();
      await reload();
      await bindAutoBackup();
      toast("Copia automática restaurada");
    } catch (e) {
      showError(errorEl, `No se pudo restaurar la copia: ${e.message}`);
    }
  };
}

async function buildBackup() {
  const out = {
    app: "nodal",
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    settings: await getSettings(),
    orgs: await getOrgs(),
    notifications: await getNotifyPrefs(),
    sound: await getSound(),
    dates: await getDates(),
  };
  if ($("#incScripts").checked) {
    out.apexScripts = (await Scripts.loadScripts()).map(({ name, label, code, created, updated }) => ({ name, label, code, created, updated }));
  }
  if ($("#incSaved").checked) {
    out.savedQueries = (await Store.loadAll()).saved.map(({ name, soql, tooling, all, bulk, tags }) => ({ name, soql, tooling: !!tooling, all: !!all, bulk: !!bulk, tags: tags || [] }));
  }
  if ($("#incDraft").checked) {
    const draft = await readValue(DRAFT_KEY);
    if (typeof draft?.soql === "string" && draft.soql.trim()) out.queryDraft = draft;
  }
  return out;
}

function bindBackup() {
  $("#exportBtn").addEventListener("click", async () => {
    const data = await buildBackup();
    const name = `nodal-studio-config-${timestamp()}.json`;
    download(name, JSON.stringify(data, null, 2), "application/json");
    toast(`${name} descargado`);
  });
  $("#copyBtn").addEventListener("click", async () => {
    await copyText(JSON.stringify(await buildBackup(), null, 2));
    toast("Configuración copiada al portapapeles");
  });
  const file = $("#importFile");
  file.addEventListener("change", () => {
    if (file.files[0]) importFile(file.files[0]);
    file.value = "";
  });
  const zone = $("#dropZone");
  zone.addEventListener("dragover", (e) => {
    e.preventDefault();
    zone.classList.add("over");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("over");
    const f = e.dataTransfer.files[0];
    if (f) importFile(f);
  });
}

async function importFile(f) {
  hideError(errorEl);
  let data;
  try {
    if (f.size > 5 * 1024 * 1024) throw new Error("El archivo supera 5 MB: no parece una copia de Nodal Studio.");
    data = JSON.parse(await f.text());
  } catch (e) {
    showError(errorEl, `No se pudo leer ${f.name}: ${e.message}`);
    return;
  }
  if (!data || data.app !== "nodal" || typeof data.version !== "number") {
    showError(errorEl, `${f.name} no es una copia de seguridad de Nodal Studio (falta "app": "nodal").`);
    return;
  }
  if (data.version > BACKUP_VERSION) {
    showError(errorEl, `La copia es de una versión más nueva de Nodal Studio (formato ${data.version}). Actualiza la extensión para importarla.`);
    return;
  }

  const orgEntries = data.orgs && typeof data.orgs === "object" ? Object.entries(data.orgs).filter(([id]) => /^00D\w{12}$/.test(id)) : [];
  const saved = Array.isArray(data.savedQueries)
    ? data.savedQueries.filter((q) => q && typeof q.name === "string" && q.name.trim() && typeof q.soql === "string" && q.soql.trim())
    : [];
  // Copias de la 1.1.0 traían Query Tabs: se toma la pestaña activa como consulta en curso.
  const legacyTab = Array.isArray(data.queryTabs?.tabs)
    ? data.queryTabs.tabs.find((x) => x?.id === data.queryTabs.active) || data.queryTabs.tabs[0]
    : null;
  const rawDraft = data.queryDraft || legacyTab;
  const draft = typeof rawDraft?.soql === "string" && rawDraft.soql.trim()
    ? {
        soql: rawDraft.soql,
        tooling: !!rawDraft.tooling,
        all: !!rawDraft.all && !rawDraft.tooling,
        bulk: !!rawDraft.bulk && !rawDraft.tooling,
        saveName: String(rawDraft.saveName || "").slice(0, 80),
        tags: Array.isArray(rawDraft.tags) ? rawDraft.tags.map(String) : [],
        autoTag: typeof rawDraft.autoTag === "string" ? rawDraft.autoTag : null,
        dismissed: Array.isArray(rawDraft.dismissed) ? rawDraft.dismissed.map(String) : [],
      }
    : null;
  const scripts = Array.isArray(data.apexScripts) ? data.apexScripts.map(Scripts.normalizeScript).filter(Boolean) : [];
  const summary = [
    data.settings ? "· Configuración general (pestaña del panel, barra, API Version, tema, escala y fuente del editor)" : null,
    data.notifications || data.sound ? "· Preferencias de notificaciones (sonido, escritorio y toasts)" : null,
    data.dates ? "· Formato de las fechas en Data Export" : null,
    orgEntries.length ? `· ${orgEntries.length} org${orgEntries.length === 1 ? "" : "s"} (color, etiqueta y versión; se combinan con las actuales)` : null,
    saved.length ? `· ${saved.length} Saved Quer${saved.length === 1 ? "y" : "ies"} (las de igual nombre se sobrescriben)` : null,
    draft ? "· La consulta en curso de Data Export (reemplaza la actual)" : null,
    scripts.length ? `· ${scripts.length} Saved Script${scripts.length === 1 ? "" : "s"} de Anonymous Apex (los de igual nombre se actualizan)` : null,
  ].filter(Boolean);
  if (!summary.length) {
    showError(errorEl, "La copia no contiene nada que importar.");
    return;
  }
  if (!confirm(`Importar desde ${f.name}:\n\n${summary.join("\n")}\n\n¿Continuar?`)) return;

  try {
    if (data.settings) await updateValue(SETTINGS_KEY, () => normalizeSettings(data.settings));
    if (data.notifications) await updateValue(NOTIFY_KEY, () => normalizeNotify(data.notifications));
    if (data.sound) await saveSound(normalizeSound(data.sound));
    if (data.dates) await saveDates(normalizeDates(data.dates));
    for (const [id, o] of orgEntries) {
      const patch = {};
      for (const k of ["apiHost", "lightningHost", "name", "instance", "environment", "color", "label", "apiVersion", "lastSeen"]) if (o?.[k] != null) patch[k] = o[k];
      await updateOrg(id, patch);
    }
    for (const q of saved) await Store.saveQuery({ name: q.name, soql: q.soql, tooling: !!q.tooling, all: !!q.all, bulk: !!q.bulk, tags: Array.isArray(q.tags) ? q.tags : [] });
    if (draft) await updateValue(DRAFT_KEY, () => draft);
    const imported = scripts.length ? await Scripts.importScripts(scripts) : null;
    await reload();
    toast(imported ? `Configuración importada · Saved Scripts: ${imported.added} nuevos, ${imported.updated} actualizados` : "Configuración importada");
  } catch (e) {
    showError(errorEl, `La importación se detuvo: ${e.message}`);
  }
}

// ======================= Atajos =======================
function renderShortcuts() {
  const mod = IS_MAC ? "Cmd" : "Ctrl";
  const panel = IS_MAC ? "Ctrl+Option+I" : "Ctrl+Alt+I";
  const rows = [
    [panel, `Mostrar u ocultar el panel en Salesforce (puedes añadir otro atajo en ${Compat.settingsHint.shortcuts})`],
    ["Alt+1 … Alt+4", "Pestañas del panel: Objects, Users, Shortcuts, Org"],
    ["A · P · N", "Show All Data · Show API Names · New record (pestaña Objects)"],
    ["Alt+↑ / Alt+↓", "Mover la pestaña lateral con el teclado (también se arrastra con el ratón)"],
    [`${mod}+Enter`, "Ejecutar la consulta en Data Export, el script en Anonymous Apex o la petición en REST Console"],
    ["Ctrl+Espacio", "Data Export: sugerencias de objetos, campos y funciones"],
    [`${mod}+Shift+F`, "Data Export: dar formato a la SOQL"],
    [`${mod}+Enter (editando una celda)`, "Data Export: aplicar el valor a todas las filas visibles"],
    [`${mod}+S · ${mod}+Shift+S`, "Data Export y Anonymous Apex: guardar · Anonymous Apex: guardar como copia nueva"],
    [`${mod}+O · Tab`, "Anonymous Apex: abrir Saved Scripts y recientes · indentar"],
    ["Esc", "Detener la consulta en curso"],
    ["/", "Enfocar el filtro de Show All Data"],
  ];
  $("#shortcuts").replaceChildren(...rows.flatMap(([k, v]) => [h("dt", {}, h("span", { class: "kbd" }, k)), h("dd", {}, v)]));
}
