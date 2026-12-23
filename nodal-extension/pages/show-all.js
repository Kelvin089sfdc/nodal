// Nodal · Show All Data
// Todos los campos del registro (estén o no en el Page Layout), enlaces a registros
// padre, buscador, filtros, vista JSON cruda, enlaces de Setup y edición inline
// real (PATCH) con errores de validación por campo, Clone Record y enlace a la
// definición de cada campo en Setup.
import { SalesforceAPI, isRecordId, toId18, soqlString } from "../lib/salesforce-api.js";
import { $, h, getParams, debounce, toast, setBadge, showError, hideError, copyText, initTopbar, loadOrgInfo, isProductionOrUnknown, productionWarning, confirmInProduction, sortIndicator } from "../lib/ui.js";
import { notifyDesktop } from "../lib/notify.js";
import { renderJson, setAllExpanded } from "../lib/json-view.js";

const Icons = globalThis.NodalIcons;
Icons.hydrate();

const params = getParams();
const host = params.get("host");
const recordId = (params.get("id") || "").trim();

const grid = $("#grid");
const statusEl = $("#status");
const errorEl = $("#error");
const searchEl = $("#search");
const hideEmptyEl = $("#hideEmpty");
const onlyEditableEl = $("#onlyEditable");
const saveBar = $("#saveBar");
const saveBtn = $("#saveBtn");

let sf = null;
const state = {
  obj: null,             // entrada de describeGlobal (+ tooling)
  desc: null,
  record: null,
  edits: {},             // { Campo: nuevoValor }
  fieldErrors: {},       // { Campo: mensaje }
  saved: new Set(),      // campos guardados recientemente (resaltado)
  parents: new Map(),    // Id padre → { name, sobject }
  fieldDefs: null,       // API Name (minúsculas) → segmento de URL del campo en Setup
  sortKey: "label",
  sortDir: 1,
  view: "table",
};

const NUMBER_TYPES = new Set(["int", "double", "currency", "percent", "long"]);
const NO_EDIT_TYPES = new Set(["address", "location", "base64", "anyType", "complexvalue", "json"]);
const isEditable = (f) => f.updateable && !NO_EDIT_TYPES.has(f.type);
const tooling = () => !!state.obj?.tooling;

init();

// ======================= Carga =======================
async function init() {
  initTopbar(host, "show-all");
  bindEvents();
  if (!host) return fail("Abre esta página desde el panel lateral de Nodal dentro de Salesforce.");
  if (!isRecordId(recordId)) {
    $("#recTitle").textContent = "Introduce un Id de registro";
    setBadge(statusEl, "neutral", "Sin registro");
    $("#gotoId").focus();
    if (recordId) fail(`"${recordId}" no es un Id de Salesforce válido (15 o 18 caracteres).`);
    return;
  }
  await open();
}

/** Conecta (si hace falta) y carga el registro. También lo usa Recargar tras un fallo de sesión. */
async function open() {
  try {
    if (!sf) {
      sf = await SalesforceAPI.connect(host);
      loadOrgInfo(sf);
    }
    await load();
  } catch (e) {
    fail(e.message);
  }
}

function fail(message) {
  setBadge(statusEl, "error", "Error");
  showError(errorEl, message);
  notifyDesktop({ event: "errors", ok: false, title: "✕ Show All Data: no se pudo cargar el registro", message: String(message).split("\n")[0], context: host || "" });
  if ($("#recTitle").textContent.startsWith("Cargando")) $("#recTitle").textContent = "No se pudo cargar el registro";
}

/** keepEdits: conserva los cambios sin guardar (los hechos mientras se guardaban otros). */
async function load({ keepEdits = false } = {}) {
  setBadge(statusEl, "info", "Cargando…");
  hideError(errorEl);
  state.obj = await sf.sobjectForId(recordId);
  if (!state.obj) throw new Error(`No se encontró un objeto accesible con el prefijo de Id "${recordId.slice(0, 3)}".`);
  state.desc = await sf.describe(state.obj.name, tooling());
  state.record = await fetchRecord();
  if (!keepEdits) state.edits = {};
  renderHeader();
  if (keepEdits) renderWhenIdle();
  else render();
  updateSaveBar();
  setBadge(statusEl, "success", "Cargado");
  loadParents();
  loadFieldDefinitions();
}

/** Ids de FieldDefinition para enlazar cada campo con su página en el Object Manager. */
async function loadFieldDefinitions() {
  if (tooling() || state.fieldDefs) return;
  try {
    const res = await sf.queryPage(
      `SELECT QualifiedApiName, DurableId FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = ${soqlString(state.desc.name)}`
    );
    let page = res;
    const map = new Map();
    for (;;) {
      for (const r of page.records) {
        const seg = String(r.DurableId || "").split(".").slice(1).join(".");
        if (seg) map.set(String(r.QualifiedApiName).toLowerCase(), seg);
      }
      if (page.done || !page.nextRecordsUrl) break;
      page = await sf.queryMore(page.nextRecordsUrl);
    }
    state.fieldDefs = map;
  } catch {
    state.fieldDefs = new Map(); // sin acceso a FieldDefinition: se enlaza la lista de campos
  }
  renderWhenIdle();
}

function fieldSetupUrl(f) {
  const base = `ObjectManager/${encodeURIComponent(state.desc.name)}/FieldsAndRelationships`;
  const seg = state.fieldDefs?.get(f.name.toLowerCase());
  return sf.setupUrl(seg ? `${base}/${encodeURIComponent(seg)}/view` : `${base}/view`);
}

/** Lee el registro por REST; si el objeto no lo admite, usa SOQL con todos los campos. */
async function fetchRecord() {
  try {
    return await sf.getRecord(state.obj.name, recordId, { tooling: tooling() });
  } catch (e) {
    if (e.status === 401 || e.status === 403) throw e;
    const fields = state.desc.fields.filter((f) => f.type !== "base64").map((f) => f.name);
    const res = await sf.queryPage(`SELECT ${fields.join(", ")} FROM ${state.obj.name} WHERE Id = ${soqlString(recordId)}`, { tooling: tooling() });
    if (!res.records.length) throw new Error("Registro no encontrado o sin acceso.");
    return res.records[0];
  }
}

/** Nombres de los registros padre (lookups), agrupados por objeto. */
async function loadParents() {
  const byPrefix = new Map();
  for (const f of state.desc.fields) {
    const v = state.record[f.name];
    if (f.type === "reference" && isRecordId(v) && !state.parents.has(v)) {
      const p = v.slice(0, 3);
      if (!byPrefix.has(p)) byPrefix.set(p, new Set());
      byPrefix.get(p).add(v);
    }
  }
  if (!byPrefix.size) return;

  await Promise.all(
    [...byPrefix.entries()].map(async ([, idSet]) => {
      const ids = [...idSet];
      try {
        const obj = await sf.sobjectForId(ids[0]);
        if (!obj || obj.queryable === false) return;
        const inList = ids.map(soqlString).join(", ");
        const run = (field) =>
          sf.queryPage(`SELECT Id, ${field} FROM ${obj.name} WHERE Id IN (${inList})`, { tooling: obj.tooling });
        let field = "Name";
        let res;
        try {
          res = await run(field);
        } catch {
          const d = await sf.describe(obj.name, obj.tooling);
          field = d.fields.find((x) => x.nameField)?.name;
          if (!field) return;
          res = await run(field);
        }
        for (const r of res.records) {
          state.parents.set(r.Id, { name: r[field], sobject: obj.name });
          state.parents.set(r.Id.slice(0, 15), { name: r[field], sobject: obj.name });
        }
      } catch {
        /* sin acceso al objeto padre: se muestra sólo el Id */
      }
    })
  );
  renderWhenIdle();
  renderHeader();
}

// ======================= Eventos =======================
function bindEvents() {
  searchEl.addEventListener("input", debounce(render, 120));
  $("#searchScope").addEventListener("change", () => {
    render();
    searchEl.focus();
  });
  document.addEventListener("keydown", (e) => {
    const t = e.target;
    if (e.key === "/" && !(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement)) {
      e.preventDefault();
      searchEl.focus();
    }
  });
  hideEmptyEl.addEventListener("change", render);
  onlyEditableEl.addEventListener("change", render);
  $("#gotoForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("#gotoId").value.trim();
    if (!isRecordId(v)) return toast("Id de registro no válido", "error");
    location.search = `?host=${encodeURIComponent(host)}&id=${v}`;
  });
  $("#discardBtn").addEventListener("click", () => {
    state.edits = {};
    state.fieldErrors = {};
    hideError(errorEl);
    render();
    updateSaveBar();
  });
  saveBtn.addEventListener("click", save);
  $("#reloadBtn").addEventListener("click", async () => {
    if (Object.keys(state.edits).length && !confirm("Hay cambios sin guardar. ¿Recargar y descartarlos?")) return;
    state.fieldErrors = {};
    if (host && isRecordId(recordId)) await open();
  });
  $("#viewTable").addEventListener("click", () => setView("table"));
  $("#viewJson").addEventListener("click", () => setView("json"));
  $("#jsonExpand").addEventListener("click", () => setAllExpanded($("#json"), true));
  $("#jsonCollapse").addEventListener("click", () => setAllExpanded($("#json"), false));
  $("#jsonCopy").addEventListener("click", async () => {
    await copyText(JSON.stringify(state.record, null, 2));
    toast("JSON copiado");
  });
  window.addEventListener("beforeunload", (e) => {
    if (Object.keys(state.edits).length) e.preventDefault();
  });
}

function setView(view) {
  state.view = view;
  $("#viewTable").classList.toggle("active", view === "table");
  $("#viewJson").classList.toggle("active", view === "json");
  $("#tableWrap").hidden = view !== "table";
  $("#jsonWrap").hidden = view !== "json";
  render();
}

// ======================= Cabecera =======================
const fmtDate = (iso) => {
  if (!iso) return "";
  const d = new Date(String(iso).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return isNaN(d) ? String(iso) : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

function renderHeader() {
  const d = state.desc;
  const rec = state.record;
  const nameField = d.fields.find((f) => f.nameField);
  const name = nameField ? rec[nameField.name] : null;
  const id18 = rec.Id ? toId18(rec.Id) : toId18(recordId);
  document.title = `${name || id18} · ${d.label} · Show All Data`;
  $("#recTitle").textContent = name || id18;

  const objTag = $("#objTag");
  objTag.replaceChildren(h("span", {}, d.name));
  objTag.hidden = false;
  const docTag = $("#docTag");
  docTag.replaceChildren(h("span", {}, state.obj.tooling ? "Tooling" : d.custom ? "Custom" : "Standard"));
  docTag.className = `tag${d.custom ? " tag-success" : ""}`;
  docTag.hidden = false;

  const who = (id) => state.parents.get(id)?.name;
  const audit = (date, byId) => [fmtDate(date), who(byId)].filter(Boolean).join(" · ");
  $("#recMeta").replaceChildren(...[
    h("span", {}, "Objeto: ", h("b", {}, d.label)),
    h("span", {}, "Id: ", h("b", { class: "mono" }, `${id18.slice(0, 3)} / ${id18}`)),
    rec.CreatedDate ? h("span", {}, "Creado: ", h("b", {}, audit(rec.CreatedDate, rec.CreatedById))) : null,
    rec.LastModifiedDate ? h("span", {}, "Editado: ", h("b", {}, audit(rec.LastModifiedDate, rec.LastModifiedById))) : null,
    h("span", {}, "Campos: ", h("b", {}, d.fields.length)),
  ].filter(Boolean));

  const urls = sf.objectSetupUrls(d.name);
  const ext = (href, label, icon = "external") =>
    h("a", { class: "btn btn-sm", href, target: "_blank", rel: "noopener", "data-icon": icon }, ` ${label}`);
  const queryFields = d.fields.filter((f) => f.type !== "base64").map((f) => f.name);
  const soql = `SELECT ${queryFields.join(", ")}\nFROM ${d.name}\nWHERE Id = '${id18}'`;
  const links = $("#recLinks");
  links.replaceChildren(...[
    state.obj.tooling ? null : ext(sf.recordUrl(id18), "Abrir en Salesforce"),
    ext(urls.fields, "Fields", "list"),
    ext(urls.recordTypes, "Record Types", "tag"),
    ext(urls.details, "Object Manager", "gear"),
    h("a", {
      class: "btn btn-sm",
      href: `query-editor.html?host=${encodeURIComponent(host)}&query=${encodeURIComponent(soql)}${state.obj.tooling ? "&tooling=1" : ""}&autorun=1`,
      target: "_blank",
      "data-icon": "query",
    }, " Data Export"),
    h("button", {
      class: "btn btn-sm",
      "data-icon": "copy",
      onclick: async () => {
        await copyText(id18);
        toast(`Id copiado: ${id18}`);
      },
    }, " Copiar Id"),
    state.obj.tooling || d.createable === false ? null : h("button", {
      class: "btn btn-sm",
      "data-icon": "clone",
      title: "Crea un registro nuevo copiando los valores creables de este",
      onclick: cloneRecord,
    }, " Clone Record"),
  ].filter(Boolean));
  Icons.hydrate(links);
}

// ======================= Tabla / JSON =======================
function typeText(f) {
  let t = f.type;
  if (f.type === "reference") t += ` → ${f.referenceTo.join(", ")}`;
  else if (["string", "textarea", "url", "email", "phone", "encryptedstring", "picklist", "multipicklist"].includes(f.type) && f.length) t += `(${f.length})`;
  else if (["double", "currency", "percent"].includes(f.type)) t += `(${f.precision}, ${f.scale})`;
  const flags = [];
  if (f.calculated) flags.push(f.calculatedFormula ? "fórmula" : "calculado");
  if (f.externalId) flags.push("ext id");
  if (f.unique) flags.push("único");
  if (!f.nillable && f.createable && f.type !== "boolean") flags.push("obligatorio");
  return flags.length ? `${t} · ${flags.join(" · ")}` : t;
}

function typeTitle(f) {
  const lines = [typeText(f)];
  if (f.inlineHelpText) lines.push(`Ayuda: ${f.inlineHelpText}`);
  if (f.calculatedFormula) lines.push(`Fórmula: ${f.calculatedFormula}`);
  if (f.picklistValues?.length) lines.push(`Valores: ${f.picklistValues.filter((p) => p.active).map((p) => p.value).join(", ")}`);
  if (f.relationshipName) lines.push(`Relación: ${f.relationshipName}`);
  return lines.join("\n");
}

function displayValue(v) {
  if (v == null) return "";
  if (typeof v === "object") {
    if ("street" in v || "city" in v) return [v.street, v.city, v.state, v.postalCode, v.country].filter(Boolean).join(", ");
    if ("latitude" in v) return `${v.latitude}, ${v.longitude}`;
    return JSON.stringify(v);
  }
  return String(v);
}

function currentValue(f) {
  return f.name in state.edits ? state.edits[f.name] : state.record[f.name];
}

function visibleFields() {
  const q = searchEl.value.trim().toLowerCase();
  const scope = $("#searchScope").value;
  let fields = state.desc.fields.filter((f) => {
    const v = currentValue(f);
    if (hideEmptyEl.checked && (v == null || v === "")) return false;
    if (onlyEditableEl.checked && !isEditable(f)) return false;
    if (!q) return true;
    const parent = f.type === "reference" ? state.parents.get(v)?.name || "" : "";
    const hay = scope === "label" ? [f.label]
      : scope === "api" ? [f.name]
      : scope === "value" ? [displayValue(v), parent]
      : [f.label, f.name, typeText(f), displayValue(v), parent];
    return hay.some((s) => String(s).toLowerCase().includes(q));
  });
  const get = {
    label: (f) => f.label.toLowerCase(),
    name: (f) => f.name.toLowerCase(),
    type: (f) => f.type,
    value: (f) => displayValue(state.record[f.name]).toLowerCase(),
  }[state.sortKey];
  return fields.sort((a, b) => (get(a) < get(b) ? -1 : get(a) > get(b) ? 1 : 0) * state.sortDir);
}

/** Repinta con datos que llegan en segundo plano, sin cortar una edición en curso. */
function renderWhenIdle() {
  if (state.view === "table" && grid.querySelector(".cell-input")) state.renderPending = true;
  else render();
}

function render() {
  state.renderPending = false;
  if (!state.desc || !state.record) return;
  if (state.view === "json") {
    $("#json").replaceChildren(renderJson(state.record, { expandDepth: 2 }));
    $("#count").textContent = `${Object.keys(state.record).filter((k) => k !== "attributes").length} campos en JSON`;
    return;
  }
  const fields = visibleFields();
  const th = (key, label) =>
    h("th", {
      class: "sortable",
      onclick: () => {
        state.sortDir = state.sortKey === key ? -state.sortDir : 1;
        state.sortKey = key;
        render();
      },
    }, label, sortIndicator(state.sortKey === key ? state.sortDir : 0));

  const tbody = document.createElement("tbody");
  for (const f of fields) {
    const valTd = h("td", { class: "val" });
    renderValueCell(valTd, f);
    const labelTd = h("td", {}, f.label);
    if (f.inlineHelpText) {
      const help = h("span", { class: "help-icon", title: f.inlineHelpText, "data-icon": "help" });
      labelTd.append(help);
    }
    if (!tooling()) {
      labelTd.append(h("a", {
        class: "field-def",
        href: fieldSetupUrl(f),
        target: "_blank",
        rel: "noopener",
        title: `Definición de ${f.name} en Setup`,
        "aria-label": `Abrir la definición de ${f.label} en Setup`,
        "data-icon": "external",
      }));
    }
    const apiTd = h("td", {
      class: "api copyable",
      title: "Clic para copiar el API Name",
      onclick: async () => {
        await copyText(f.name);
        toast(`API Name copiado: ${f.name}`);
      },
    }, f.name);
    const tr = h("tr", {
      class: [state.fieldErrors[f.name] ? "row-error" : "", state.saved.has(f.name) ? "row-saved" : ""].join(" ").trim() || null,
    }, labelTd, apiTd, h("td", { class: "type", title: typeTitle(f) }, typeText(f)), valTd);
    tbody.append(tr);
  }
  grid.replaceChildren(
    h("thead", {}, h("tr", {}, th("label", "Label"), th("name", "API Name"), th("type", "Type"), th("value", "Value"))),
    tbody
  );
  Icons.hydrate(grid);
  $("#count").textContent = `${fields.length} de ${state.desc.fields.length} campos`;
}

function renderValueCell(td, f) {
  const original = state.record[f.name];
  const changed = f.name in state.edits;
  const v = changed ? state.edits[f.name] : original;
  td.replaceChildren();
  td.className = "val";
  td.title = "";
  td.ondblclick = null;

  if (changed) {
    td.classList.add("changed");
    td.append(h("span", { class: "old" }, displayValue(original) || "null"));
  }

  if (v == null || v === "") {
    td.append(h("span", { class: "null" }, "null"));
  } else if (f.type === "reference" && isRecordId(String(v))) {
    const parent = state.parents.get(v);
    const href = `show-all.html?host=${encodeURIComponent(host)}&id=${v}`;
    td.append(
      h("a", { href, title: `Ver todos los datos de ${parent?.sobject || "este registro"}` }, parent?.name || String(v))
    );
    if (parent) td.append(h("span", { class: "ref-id" }, ` ${v}`));
  } else if (f.type === "url" && /^https?:\/\//i.test(String(v))) {
    td.append(h("a", { href: String(v), target: "_blank", rel: "noopener" }, String(v)));
  } else if (f.type === "boolean") {
    td.append(h("span", { class: v ? "bool-true" : "bool-false" }, v ? "✓ true" : "false"));
  } else if (f.type === "datetime" || f.type === "date") {
    td.append(String(v));
    td.title = fmtDate(v);
  } else {
    const s = displayValue(v);
    td.append(s);
    if (s.length > 80) td.title = s;
  }

  const err = state.fieldErrors[f.name];
  if (err) td.append(h("div", { class: "field-error" }, err));

  if (isEditable(f)) {
    td.classList.add("editable");
    const pencil = h("button", {
      class: "cell-edit",
      type: "button",
      title: "Editar",
      "aria-label": `Editar ${f.label}`,
      onclick: (e) => {
        e.stopPropagation();
        startEdit(td, f);
      },
    });
    pencil.innerHTML = Icons.svg("edit"); // marcado propio (lib/icons.js)
    td.append(pencil);
    td.ondblclick = () => startEdit(td, f);
  }
}

// ======================= Edición inline =======================
const pad = (n) => String(n).padStart(2, "0");

function toLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(String(iso).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (isNaN(d)) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function startEdit(td, f) {
  if (td.querySelector(".cell-input")) return;
  const current = currentValue(f);
  let input;

  if (f.type === "boolean") {
    input = h("input", { type: "checkbox" });
    input.checked = !!current;
  } else if (f.type === "picklist") {
    const values = f.picklistValues.filter((p) => p.active);
    input = h("select", {},
      h("option", { value: "" }, "-- Ninguno --"),
      values.map((p) => h("option", { value: p.value }, p.label === p.value ? p.value : `${p.label} (${p.value})`)));
    if (current && !values.some((p) => p.value === current)) input.append(h("option", { value: current }, current));
    input.value = current ?? "";
  } else if (f.type === "multipicklist") {
    const selected = new Set(String(current || "").split(";").filter(Boolean));
    const values = f.picklistValues.filter((p) => p.active);
    // Los valores inactivos que ya tiene el registro se muestran marcados: si no, se borrarían al editar.
    for (const v of selected) if (!values.some((p) => p.value === v)) values.push({ value: v, label: `${v} (inactivo)` });
    input = h("select", { multiple: true, size: Math.min(6, Math.max(3, values.length)) },
      values.map((p) => h("option", { value: p.value, selected: selected.has(p.value) }, p.label)));
  } else if (f.type === "textarea") {
    input = h("textarea", { rows: 4 });
    input.value = current ?? "";
  } else if (f.type === "date") {
    input = h("input", { type: "date" });
    input.value = current ?? "";
  } else if (f.type === "datetime") {
    input = h("input", { type: "datetime-local", step: "1" });
    input.value = toLocalInput(current);
  } else if (f.type === "time") {
    input = h("input", { type: "time", step: "1" });
    input.value = current ? String(current).slice(0, 8) : "";
  } else if (NUMBER_TYPES.has(f.type)) {
    input = h("input", { type: "number", step: "any" });
    input.value = current ?? "";
  } else {
    input = h("input", { type: "text", maxlength: f.length || null, placeholder: f.type === "reference" ? "Id de 15 o 18 caracteres" : "" });
    input.value = current ?? "";
  }
  input.classList.add("cell-input");

  let done = false;
  const finish = (commit) => {
    if (done) return;
    if (commit && input.validity?.badInput) {
      // El navegador entrega "" para un valor a medias: sin este aviso se guardaría como vacío.
      input.classList.add("invalid");
      toast(NUMBER_TYPES.has(f.type) ? "El número no es válido" : "La fecha u hora está incompleta o no es válida", "error");
      return;
    }
    if (commit && f.type === "reference" && input.value.trim() && !isRecordId(input.value.trim())) {
      input.classList.add("invalid");
      toast("Introduce un Id de 15 o 18 caracteres", "error");
      return;
    }
    done = true;
    if (commit) {
      const v = readInput(input, f);
      if (sameValue(v, state.record[f.name], f)) delete state.edits[f.name];
      else state.edits[f.name] = v;
      delete state.fieldErrors[f.name];
      updateSaveBar();
    }
    renderValueCell(td, f);
    // Con retardo: repintar ahora anularía el clic que ha terminado la edición.
    if (state.renderPending) setTimeout(renderWhenIdle, 200);
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    } else if (e.key === "Enter" && (input.tagName === "INPUT" || e.ctrlKey)) {
      e.preventDefault();
      finish(true);
    }
  });
  input.addEventListener("blur", () => finish(true));
  if (f.type === "boolean" || f.type === "picklist") input.addEventListener("change", () => finish(true));

  td.replaceChildren(input);
  td.classList.remove("changed");
  td.classList.add("editing");
  input.focus();
  if (input.type === "text") input.select();
}

function readInput(input, f) {
  if (f.type === "boolean") return input.checked;
  if (f.type === "multipicklist") {
    const v = [...input.selectedOptions].map((o) => o.value).join(";");
    return v || null;
  }
  const raw = input.value;
  if (raw === "") return null;
  if (NUMBER_TYPES.has(f.type)) return Number(raw);
  if (f.type === "datetime") return new Date(raw).toISOString();
  if (f.type === "time") return `${raw.length === 5 ? raw + ":00" : raw}.000Z`;
  if (f.type === "reference") return raw.trim();
  return raw;
}

function sameValue(a, b, f) {
  if ((a ?? null) === (b ?? null)) return true;
  if (a == null || b == null) return (a ?? "") === "" && (b ?? "") === "";
  if (f?.type === "datetime") {
    // Al segundo: el editor no muestra los milisegundos.
    const t = (x) => Math.floor(new Date(String(x).replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).getTime() / 1000);
    return t(a) === t(b);
  }
  if (f?.type === "multipicklist") {
    const set = (x) => String(x).split(";").filter(Boolean).sort().join(";");
    return set(a) === set(b);
  }
  if (f?.type === "reference") return toId18(String(a)) === toId18(String(b));
  return String(a) === String(b);
}

function updateSaveBar() {
  const n = Object.keys(state.edits).length;
  saveBar.hidden = n === 0;
  $("#saveCount").textContent = `${n} cambio${n === 1 ? "" : "s"} sin guardar`;
}

async function save() {
  if (!Object.keys(state.edits).length) return;
  saveBtn.disabled = true;
  const n = Object.keys(state.edits).length;
  if (!(await confirmInProduction(`Vas a guardar ${n} cambio${n === 1 ? "" : "s"} en este registro de ${state.desc.label} (${sf.apiHost}).`))) {
    saveBtn.disabled = false;
    return;
  }
  const body = { ...state.edits };
  const count = Object.keys(body).length;
  setBadge(statusEl, "info", "Guardando…");
  hideError(errorEl);
  try {
    await sf.updateRecord(state.obj.name, recordId, body, { tooling: tooling() });
    state.fieldErrors = {};
    state.saved = new Set(Object.keys(body));
    toast(`Registro actualizado (${count} campo${count === 1 ? "" : "s"})`);
  } catch (e) {
    saveBtn.disabled = false;
    return reportSaveError(e);
  }
  try {
    // Lo editado mientras se guardaba no iba en este envío: sigue pendiente.
    state.edits = Object.fromEntries(Object.entries(state.edits).filter(([k, v]) => !(k in body) || body[k] !== v));
    Object.assign(state.record, body);
    updateSaveBar();
    renderWhenIdle();
    await load({ keepEdits: true });
    setTimeout(() => {
      state.saved = new Set();
      renderWhenIdle();
    }, 2500);
  } catch (e) {
    fail(`Los cambios se guardaron, pero no se pudo recargar el registro: ${e.message}`);
  } finally {
    saveBtn.disabled = false;
  }
}

/** Reparte los errores de Salesforce entre los campos afectados y el aviso general. */
function reportSaveError(e) {
  const byLower = new Map(state.desc.fields.map((f) => [f.name.toLowerCase(), f.name]));
  const fieldErrors = {};
  const general = [];
  for (const err of e.errors || []) {
    const fields = (err.fields || []).map((x) => byLower.get(String(x).toLowerCase())).filter(Boolean);
    const msg = `${err.errorCode ? err.errorCode + ": " : ""}${err.message}`;
    if (fields.length) fields.forEach((fname) => (fieldErrors[fname] = fieldErrors[fname] ? `${fieldErrors[fname]}\n${msg}` : msg));
    else general.push(msg);
  }
  state.fieldErrors = fieldErrors;
  const nField = Object.keys(fieldErrors).length;
  if (general.length || !e.errors?.length) showError(errorEl, general.length ? general.join("\n") : e.message);
  setBadge(statusEl, "error", nField ? `${nField} campo${nField === 1 ? "" : "s"} con error` : "Error al guardar");
  toast(nField ? "Revisa los campos marcados en rojo" : "No se pudo guardar el registro", "error");
  notifyDesktop({
    event: "errors",
    ok: false,
    title: `✕ No se pudo guardar ${state.obj?.name || "el registro"}`,
    message: nField ? `${nField} campo${nField === 1 ? "" : "s"} con error de validación` : String(general[0] || e.message).split("\n")[0],
    context: sf?.apiHost || "",
  });
  if (nField) {
    // Asegura que los campos con error estén visibles.
    searchEl.value = "";
    hideEmptyEl.checked = false;
    onlyEditableEl.checked = false;
    setView("table");
    grid.querySelector("tr.row-error")?.scrollIntoView({ block: "center", behavior: "smooth" });
  } else render();
}

// ======================= Clone Record =======================
const CLONE_SKIP_TYPES = new Set(["id", "base64", "address", "location", "complexvalue", "anyType", "json"]);

/** Campos que se copian al clonar: creables, con valor, no calculados, no únicos ni autonuméricos. */
function cloneableFields() {
  return state.desc.fields.filter((f) => {
    const v = state.record[f.name];
    if (v == null || v === "") return false;
    return f.createable && !f.calculated && !f.autoNumber && !f.unique && !CLONE_SKIP_TYPES.has(f.type) && f.name !== "Id";
  });
}

async function cloneRecord(e) {
  if (Object.keys(state.edits).length && !confirm("Hay cambios sin guardar: el clon usará los valores guardados, no los editados. ¿Continuar?")) return;
  const fields = cloneableFields();
  const skipped = state.desc.fields.filter((f) => f.unique && f.createable && state.record[f.name] != null).map((f) => f.name);
  const msg = [
    isProductionOrUnknown() ? productionWarning() : "",
    `Se creará un registro nuevo de ${state.desc.label} (${state.desc.name}) copiando ${fields.length} campo${fields.length === 1 ? "" : "s"} con valor.`,
    skipped.length ? `No se copian los campos únicos: ${skipped.join(", ")}.` : "",
    "¿Crear el registro?",
  ].filter(Boolean).join("\n\n");
  if (!confirm(msg)) return;
  const btn = e.currentTarget;
  btn.disabled = true;
  setBadge(statusEl, "info", "Clonando…");
  hideError(errorEl);
  try {
    const body = Object.fromEntries(fields.map((f) => [f.name, state.record[f.name]]));
    const res = await sf.createRecord(state.desc.name, body, { tooling: tooling() });
    toast(`Clon creado: ${res.id}`);
    location.search = `?host=${encodeURIComponent(host)}&id=${res.id}`;
  } catch (err) {
    btn.disabled = false;
    setBadge(statusEl, "error", "Error al clonar");
    showError(errorEl, err.message);
    toast(err.unknown ? "Clonado sin confirmar" : "No se pudo clonar el registro", "error");
  }
}