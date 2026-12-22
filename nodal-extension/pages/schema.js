// Nodal · Schema Explorer
// Por sObject: prefijo, campos, tipos, picklists, fórmulas, relaciones hijas y Record Types.
import { SalesforceAPI } from "../lib/salesforce-api.js";
import { $, h, getParams, debounce, toast, showError, hideError, copyText, toDelimited, initTopbar, loadOrgInfo } from "../lib/ui.js";

const Icons = globalThis.NodalIcons;
Icons.hydrate();

const params = getParams();
const host = params.get("host");
const errorEl = $("#error");
const PICKLIST_SHOWN = 8;

let sf = null;
const state = { objects: [], current: null, desc: null, section: "fields", seq: 0, rows: [] };

// ======================= Inicio =======================
async function init() {
  initTopbar(host, "schema");
  $("#tooling").checked = params.get("tooling") === "1";
  bindEvents();
  if (!host) return fail("Abre esta página desde el panel lateral de Nodal dentro de Salesforce.");
  try {
    sf = await SalesforceAPI.connect(host);
    loadOrgInfo(sf);
    await loadObjects();
    const wanted = params.get("object");
    if (wanted) await selectObject(wanted);
    else $("#objSearch").focus();
  } catch (e) {
    fail(e.message);
  }
}

function fail(msg) {
  $("#detailEmpty").hidden = true;
  $("#detail").hidden = false;
  showError(errorEl, msg);
}

function bindEvents() {
  $("#objSearch").addEventListener("input", debounce(renderObjects, 100));
  $("#objSearch").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const first = filteredObjects()[0];
      if (first) selectObject(first.name);
    }
  });
  $("#objKind").addEventListener("change", renderObjects);
  $("#tooling").addEventListener("change", async () => {
    state.current = null;
    state.seq++; // descarta un describe en curso de la otra API
    $("#detail").hidden = true;
    $("#detailEmpty").hidden = false;
    hideError(errorEl);
    updateUrl();
    try {
      sf ||= await SalesforceAPI.connect(host);
      await loadObjects();
    } catch (e) {
      fail(e.message);
    }
  });
  document.querySelectorAll("[data-section]").forEach((b) =>
    b.addEventListener("click", () => {
      state.section = b.dataset.section;
      document.querySelectorAll("[data-section]").forEach((x) => x.classList.toggle("active", x === b));
      $("#fieldType").hidden = $("#onlyCustom").parentElement.hidden = state.section !== "fields";
      renderTable();
    })
  );
  $("#fieldSearch").addEventListener("input", debounce(renderTable, 100));
  $("#fieldType").addEventListener("change", renderTable);
  $("#onlyCustom").addEventListener("change", renderTable);
  $("#copyTable").addEventListener("click", async () => {
    await copyText(toDelimited(state.rows, "\t"));
    toast(`${state.rows.length - 1} filas copiadas (formato Excel)`);
  });
}

const tooling = () => $("#tooling").checked;

function updateUrl() {
  const qs = new URLSearchParams({ host: host || "" });
  if (state.current) qs.set("object", state.current);
  if (tooling()) qs.set("tooling", "1");
  history.replaceState(null, "", `?${qs}`);
}

// ======================= Lista de objetos =======================
async function loadObjects() {
  const wanted = tooling();
  const g = await sf.describeGlobal(wanted);
  if (wanted !== tooling()) return; // se cambió de API mientras cargaba
  state.objects = [...g.sobjects].sort((a, b) => a.name.localeCompare(b.name));
  renderObjects();
}

function filteredObjects() {
  const q = $("#objSearch").value.trim().toLowerCase();
  const kind = $("#objKind").value;
  return state.objects.filter((o) => {
    if (kind === "standard" && o.custom) return false;
    if (kind === "custom" && (!o.custom || o.customSetting)) return false;
    if (kind === "setting" && !o.customSetting) return false;
    if (!q) return true;
    return o.name.toLowerCase().includes(q) || (o.label || "").toLowerCase().includes(q) || (o.keyPrefix || "").toLowerCase() === q;
  });
}

function renderObjects() {
  const list = filteredObjects();
  $("#objCount").textContent = `${list.length} de ${state.objects.length}`;
  $("#objList").replaceChildren(
    ...list.slice(0, 1500).map((o) =>
      h("button", {
        type: "button",
        class: `sc-obj${o.name === state.current ? " active" : ""}`,
        role: "option",
        "data-name": o.name,
        onclick: () => selectObject(o.name),
      },
      h("span", { class: "sc-obj-name" }, o.name),
      h("span", { class: "sc-obj-label" }, o.label),
      o.keyPrefix ? h("span", { class: "sc-obj-prefix" }, o.keyPrefix) : null)
    ),
    ...(list.length ? [] : [h("div", { class: "dd-empty" }, "Ningún objeto coincide.")])
  );
}

// ======================= Detalle =======================
async function selectObject(name) {
  const seq = ++state.seq;
  const entry = state.objects.find((o) => o.name.toLowerCase() === String(name).toLowerCase());
  if (!entry) return toast(`No se encontró el objeto ${name}`, "error");
  state.current = entry.name;
  updateUrl();
  renderObjects();
  $("#objList").querySelector(`[data-name="${CSS.escape(entry.name)}"]`)?.scrollIntoView({ block: "nearest" });
  $("#detailEmpty").hidden = true;
  $("#detail").hidden = false;
  hideError(errorEl);
  $("#objTitle").textContent = entry.label;
  $("#table").replaceChildren(h("tbody", {}, h("tr", {}, h("td", { class: "muted" }, "Cargando describe…"))));
  try {
    const d = await sf.describe(entry.name, tooling());
    if (seq !== state.seq) return;
    state.desc = d;
    document.title = `${d.name} · Schema Explorer · Nodal`;
    renderHeader(d);
    fillTypeFilter(d);
    renderTable();
  } catch (e) {
    if (seq === state.seq) {
      $("#table").replaceChildren();
      showError(errorEl, e.message);
    }
  }
}

function renderHeader(d) {
  $("#objTitle").textContent = `${d.label}${d.labelPlural && d.labelPlural !== d.label ? ` (${d.labelPlural})` : ""}`;
  $("#objApi").replaceChildren(h("span", {}, d.name));
  $("#objDoc").replaceChildren(h("span", {}, tooling() ? "Tooling" : d.customSetting ? "Custom Setting" : d.custom ? "Custom" : "Standard"));
  $("#objDoc").className = `tag${d.custom ? " tag-success" : ""}`;
  const flags = ["createable", "updateable", "deletable", "queryable", "searchable", "triggerable", "retrieveable"].filter((f) => d[f]);
  $("#objMeta").replaceChildren(
    h("span", {}, "Prefijo: ", h("b", { class: "mono" }, d.keyPrefix || "—")),
    h("span", {}, "Campos: ", h("b", {}, d.fields.length)),
    h("span", {}, "Relaciones hijas: ", h("b", {}, d.childRelationships.length)),
    h("span", {}, "Permisos: ", h("b", {}, flags.join(", ") || "ninguno"))
  );
  $("#nFields").textContent = `(${d.fields.length})`;
  $("#nChildren").textContent = `(${d.childRelationships.length})`;
  const rts = (d.recordTypeInfos || []).filter((r) => !r.master);
  $("#nRt").textContent = `(${rts.length})`;

  const fields = d.fields.filter((f) => f.type !== "base64" && f.type !== "address" && f.type !== "location").map((f) => f.name);
  const soql = `SELECT ${fields.join(", ")}\nFROM ${d.name}\nLIMIT 200`;
  const links = [];
  const btn = (href, label, icon) => h("a", { class: "btn btn-sm", href, target: "_blank", rel: "noopener", "data-icon": icon }, ` ${label}`);
  if (!tooling()) {
    const u = sf.objectSetupUrls(d.name);
    links.push(btn(u.fields, "Fields", "list"), btn(u.recordTypes, "Record Types", "tag"), btn(u.details, "Object Manager", "gear"));
  }
  if (d.queryable) {
    links.push(btn(`query-editor.html?host=${encodeURIComponent(host)}&query=${encodeURIComponent(soql)}${tooling() ? "&tooling=1" : ""}`, "Query Editor", "query"));
  }
  links.push(btn(`rest-console.html?host=${encodeURIComponent(host)}&method=GET&path=${encodeURIComponent(`${tooling() ? "/tooling" : ""}/sobjects/${d.name}/describe`)}&send=1`, "Describe en REST", "code"));
  if (!tooling() && d.createable) links.push(btn(`data-import.html?host=${encodeURIComponent(host)}&object=${encodeURIComponent(d.name)}`, "Data Import", "upload"));
  $("#objLinks").replaceChildren(...links);
  Icons.hydrate($("#objLinks"));
}

function fillTypeFilter(d) {
  const types = [...new Set(d.fields.map((f) => f.type))].sort();
  const prev = $("#fieldType").value;
  $("#fieldType").replaceChildren(h("option", { value: "" }, "Todos los tipos"), ...types.map((t) => h("option", { value: t }, t)));
  $("#fieldType").value = types.includes(prev) ? prev : "";
}

// ======================= Tablas =======================
function typeLabel(f) {
  if (["string", "textarea", "url", "email", "phone", "encryptedstring", "picklist", "multipicklist"].includes(f.type) && f.length) return `${f.type}(${f.length})`;
  if (["double", "currency", "percent"].includes(f.type)) return `${f.type}(${f.precision}, ${f.scale})`;
  if (f.type === "int") return `int(${f.digits || f.precision || ""})`;
  return f.type;
}

function flagsOf(f) {
  const out = [];
  if (!f.nillable && f.createable && !f.defaultedOnCreate && f.type !== "boolean") out.push(["obligatorio", "req"]);
  if (f.unique) out.push(["único", ""]);
  if (f.externalId) out.push(["External Id", "ext"]);
  if (f.calculated) out.push([f.calculatedFormula ? "fórmula" : "calculado", "calc"]);
  if (f.autoNumber) out.push(["autonumérico", ""]);
  if (f.encrypted) out.push(["cifrado", ""]);
  if (f.idLookup) out.push(["idLookup", ""]);
  if (!f.updateable && !f.calculated && f.name !== "Id") out.push(["sólo lectura", ""]);
  if (f.cascadeDelete) out.push(["cascade delete", ""]);
  return out;
}

const copyCell = (text, cls = "api") =>
  h("td", {
    class: `${cls} copyable`,
    title: "Clic para copiar",
    onclick: async () => {
      await copyText(text);
      toast(`Copiado: ${text}`);
    },
  }, text);

function objLink(name) {
  const exists = state.objects.some((o) => o.name === name);
  return exists ? h("button", { class: "link-btn", type: "button", onclick: () => selectObject(name) }, name) : h("span", {}, name);
}

function detailsCell(f) {
  const td = h("td", { class: "sc-details" });
  const flags = flagsOf(f);
  if (flags.length) td.append(h("div", { class: "tags" }, flags.map(([t, k]) => h("span", { class: `sc-flag ${k}` }, t))));
  if (f.inlineHelpText) td.append(h("div", { class: "sc-help" }, f.inlineHelpText));
  if (f.calculatedFormula) td.append(h("pre", { class: "sc-formula code" }, f.calculatedFormula));
  if (f.defaultValueFormula) td.append(h("div", { class: "muted" }, "Valor por defecto: ", h("code", {}, f.defaultValueFormula)));
  const pv = (f.picklistValues || []).filter((p) => p.active);
  if (pv.length) {
    const chip = (p) => h("span", { class: `sc-pick${p.defaultValue ? " default" : ""}`, title: p.label !== p.value ? p.label : null }, p.value);
    const wrap = h("div", { class: "sc-picks" }, pv.slice(0, PICKLIST_SHOWN).map(chip));
    if (pv.length > PICKLIST_SHOWN) {
      const more = h("button", { class: "link-btn", type: "button" }, `+${pv.length - PICKLIST_SHOWN} más`);
      more.addEventListener("click", () => {
        more.remove();
        wrap.append(...pv.slice(PICKLIST_SHOWN).map(chip));
      });
      wrap.append(more);
    }
    td.append(wrap);
    if (f.dependentPicklist && f.controllerName) td.append(h("div", { class: "muted" }, `Dependiente de ${f.controllerName}`));
  }
  return td;
}

function renderTable() {
  const d = state.desc;
  if (!d) return;
  const q = $("#fieldSearch").value.trim().toLowerCase();
  const match = (...vals) => !q || vals.some((v) => String(v ?? "").toLowerCase().includes(q));
  const table = $("#table");

  if (state.section === "fields") {
    const type = $("#fieldType").value;
    const onlyCustom = $("#onlyCustom").checked;
    const fields = d.fields.filter((f) =>
      (!type || f.type === type) && (!onlyCustom || f.custom) &&
      match(f.name, f.label, f.type, f.calculatedFormula, f.inlineHelpText, (f.referenceTo || []).join(" "), (f.picklistValues || []).map((p) => p.value).join(" "))
    );
    state.rows = [["Label", "API Name", "Tipo", "Referencia", "Detalles"], ...fields.map((f) => [
      f.label, f.name, typeLabel(f), (f.referenceTo || []).join(", "),
      [...flagsOf(f).map((x) => x[0]), f.calculatedFormula ? `= ${f.calculatedFormula}` : "", (f.picklistValues || []).filter((p) => p.active).map((p) => p.value).join(";")].filter(Boolean).join(" | "),
    ])];
    table.replaceChildren(
      h("thead", {}, h("tr", {}, h("th", {}, "Label"), h("th", {}, "API Name"), h("th", {}, "Tipo"), h("th", {}, "Detalles"))),
      h("tbody", {}, fields.map((f) => h("tr", {},
        h("td", {}, f.label),
        copyCell(f.name),
        h("td", { class: "type" }, typeLabel(f),
          f.referenceTo?.length ? h("div", { class: "sc-ref" }, "→ ", ...f.referenceTo.flatMap((r, i) => (i ? [", ", objLink(r)] : [objLink(r)]))) : null,
          f.relationshipName ? h("div", { class: "muted" }, `rel: ${f.relationshipName}`) : null),
        detailsCell(f))))
    );
  } else if (state.section === "children") {
    const rels = d.childRelationships.filter((c) => match(c.relationshipName, c.childSObject, c.field));
    state.rows = [["Relación", "Objeto hijo", "Campo", "Cascade delete", "Restricted delete"], ...rels.map((c) => [c.relationshipName || "", c.childSObject, c.field, c.cascadeDelete ? "sí" : "no", c.restrictedDelete ? "sí" : "no"])];
    table.replaceChildren(
      h("thead", {}, h("tr", {}, h("th", {}, "Relación (para subconsultas)"), h("th", {}, "Objeto hijo"), h("th", {}, "Campo"), h("th", {}, "Cascade delete"), h("th", {}, "Restricted delete"))),
      h("tbody", {}, rels.map((c) => h("tr", {},
        c.relationshipName ? copyCell(c.relationshipName) : h("td", { class: "null" }, "sin nombre"),
        h("td", {}, objLink(c.childSObject)),
        h("td", { class: "api" }, c.field),
        h("td", { class: c.cascadeDelete ? "st-ok" : "muted" }, c.cascadeDelete ? "sí" : "no"),
        h("td", { class: "muted" }, c.restrictedDelete ? "sí" : "no"))))
    );
  } else {
    const rts = (d.recordTypeInfos || []).filter((r) => match(r.name, r.developerName, r.recordTypeId));
    state.rows = [["Nombre", "DeveloperName", "Id", "Disponible", "Por defecto", "Master"], ...rts.map((r) => [r.name, r.developerName, r.recordTypeId, r.available, r.defaultRecordTypeMapping, r.master])];
    table.replaceChildren(
      h("thead", {}, h("tr", {}, h("th", {}, "Nombre"), h("th", {}, "DeveloperName"), h("th", {}, "Id"), h("th", {}, "Disponible"), h("th", {}, "Por defecto"), h("th", {}, "Master"))),
      h("tbody", {}, rts.length ? rts.map((r) => h("tr", {},
        h("td", {}, r.name),
        copyCell(r.developerName || ""),
        copyCell(r.recordTypeId, "mono"),
        h("td", { class: r.available ? "bool-true" : "bool-false" }, r.available ? "sí" : "no"),
        h("td", { class: r.defaultRecordTypeMapping ? "bool-true" : "bool-false" }, r.defaultRecordTypeMapping ? "sí" : "no"),
        h("td", { class: "muted" }, r.master ? "sí" : "no"))) : [])
    );
  }
  const tbody = table.tBodies[0];
  if (tbody && !tbody.rows.length) {
    const filtered = q || (state.section === "fields" && ($("#fieldType").value || $("#onlyCustom").checked));
    const empty = filtered ? "Nada coincide con el filtro." : { fields: "Sin campos.", children: "Este objeto no tiene relaciones hijas.", recordTypes: "Este objeto no tiene Record Types." }[state.section];
    tbody.append(h("tr", {}, h("td", { colspan: table.tHead.rows[0].cells.length, class: "muted" }, empty)));
  }
}

init();
