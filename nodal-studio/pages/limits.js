// Nodal Studio · Org Limits (/limits): barras de uso de los límites principales y tabla completa.
import { SalesforceAPI } from "../lib/salesforce-api.js";
import { $, h, getParams, debounce, toast, showError, hideError, copyText, toDelimited, initTopbar, loadOrgInfo } from "../lib/ui.js";

const Icons = globalThis.NodalIcons;
Icons.hydrate();

const params = getParams();
const host = params.get("host");
const errorEl = $("#error");

const KEY = [
  ["DailyApiRequests", "Daily API Requests", ""],
  ["DataStorageMB", "Data Storage", "MB"],
  ["FileStorageMB", "File Storage", "MB"],
  ["DailyAsyncApexExecutions", "Async Apex (24 h)", ""],
  ["DailyBulkV2QueryJobs", "Bulk API 2.0 Query Jobs", ""],
  ["DailyWorkflowEmails", "Workflow Emails", ""],
  ["SingleEmail", "Single Email", ""],
];

let sf = null;
let limits = {};
let rows = [];

async function init() {
  initTopbar(host, "limits");
  $("#refreshBtn").addEventListener("click", load);
  $("#search").addEventListener("input", debounce(renderTable, 100));
  $("#onlyUsed").addEventListener("change", renderTable);
  $("#copyBtn").addEventListener("click", async () => {
    await copyText(toDelimited([["Límite", "Usado", "Máximo", "Restante", "% uso"], ...rows.map((r) => [r.name, r.used, r.max, r.remaining, r.pct.toFixed(1)])], "\t"));
    toast(`${rows.length} límites copiados (formato Excel)`);
  });
  if (!host) return showError(errorEl, "Abre esta página desde el panel lateral de Nodal Studio dentro de Salesforce.");
  load();
}

async function connect() {
  sf = await SalesforceAPI.connect(host);
  loadOrgInfo(sf).then((org) => {
    if (org) $("#orgInfo").textContent = `${org.OrganizationType || ""}${org.InstanceName ? " · " + org.InstanceName : ""}`;
  });
}

async function load() {
  if (!host) return;
  $("#refreshBtn").disabled = true;
  hideError(errorEl);
  try {
    if (!sf) await connect(); // Actualizar también sirve para reintentar la conexión
    limits = await sf.limits();
    $("#updated").textContent = `Actualizado ${new Date().toLocaleTimeString()}`;
    renderKey();
    renderTable();
  } catch (e) {
    showError(errorEl, e.message);
  } finally {
    $("#refreshBtn").disabled = false;
  }
}

const level = (pct) => (pct >= 90 ? "crit" : pct >= 70 ? "warn" : "");
const fmt = (n, unit) => `${Number(n).toLocaleString()}${unit ? " " + unit : ""}`;

function meter(pct) {
  return h("div", { class: "meter-track" }, h("div", { class: `meter-fill ${level(pct)}`, style: `width:${Math.max(pct, pct > 0 ? 1.5 : 0)}%` }));
}

function renderKey() {
  const cards = KEY.filter(([k]) => limits[k]).map(([k, label, unit]) => {
    const { Max: max, Remaining: rem } = limits[k];
    const used = max - rem;
    const pct = max ? (used / max) * 100 : 0;
    return h("div", { class: `lm-card ${level(pct)}`, title: k },
      h("div", { class: "lm-card-head" }, h("span", {}, label), h("b", {}, `${pct.toFixed(1)} %`)),
      meter(pct),
      h("div", { class: "lm-card-foot" }, `${fmt(used, unit)} usados de ${fmt(max, unit)}`, h("span", {}, `${fmt(rem, unit)} libres`)));
  });
  $("#keyLimits").replaceChildren(...cards);
}

/** Aplana límites, incluidos los anidados por aplicación (p. ej. DailyApiRequests → "Salesforce CLI"). */
function flatten() {
  const out = [];
  for (const [name, v] of Object.entries(limits)) {
    if (!v || typeof v !== "object" || !("Max" in v)) continue;
    out.push(row(name, v));
    for (const [sub, sv] of Object.entries(v)) {
      if (sv && typeof sv === "object" && "Max" in sv) out.push(row(`${name} › ${sub}`, sv, true));
    }
  }
  return out;
}

function row(name, v, child = false) {
  const used = v.Max - v.Remaining;
  return { name, used, max: v.Max, remaining: v.Remaining, pct: v.Max ? (used / v.Max) * 100 : 0, child };
}

function renderTable() {
  const q = $("#search").value.trim().toLowerCase();
  const onlyUsed = $("#onlyUsed").checked;
  const keep = (r) => (!q || r.name.toLowerCase().includes(q)) && (!onlyUsed || r.used > 0);
  const all = flatten();
  const byPct = (a, b) => b.pct - a.pct || a.name.localeCompare(b.name);
  // Ordena por % de uso y deja cada sublímite (por aplicación) justo debajo de su límite.
  rows = all.filter((r) => !r.child).sort(byPct).flatMap((p) => {
    const kids = all.filter((r) => r.child && r.name.startsWith(`${p.name} › `) && keep(r)).sort(byPct);
    return keep(p) || kids.length ? [p, ...kids] : [];
  });
  $("#count").textContent = `${rows.length} límites`;
  $("#table").replaceChildren(
    h("thead", {}, h("tr", {}, h("th", {}, "Límite"), h("th", { class: "num" }, "Usado"), h("th", { class: "num" }, "Máximo"), h("th", { class: "num" }, "Restante"), h("th", { class: "lm-bar" }, "% uso"))),
    h("tbody", {}, rows.map((r) => h("tr", { class: r.child ? "lm-child" : null },
      h("td", { class: "api" }, r.name),
      h("td", { class: "num" }, r.used.toLocaleString()),
      h("td", { class: "num" }, r.max.toLocaleString()),
      h("td", { class: "num" }, r.remaining.toLocaleString()),
      h("td", { class: "lm-bar" }, h("div", { class: "lm-bar-cell" }, meter(r.pct), h("span", {}, `${r.pct.toFixed(1)} %`))))))
  );
}

init();
