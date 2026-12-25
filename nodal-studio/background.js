// Proceso de fondo de Nodal Studio: service worker en Chromium y event page en Firefox.
//  · Resuelve la sesión ("sid") para el content script sin exponer nunca el token.
//  · Atiende al panel lateral con consultas (contexto del registro, campos, objetos,
//    usuarios, permisos y datos de la org), porque el content script no puede llamar
//    a *.my.salesforce.com desde *.lightning.force.com por CORS.
//  · Guarda las preferencias por org (color de favicon, etiqueta, versión de API).
//  · Abre las páginas de la extensión y alterna el panel (icono y atajo).
//  · Muestra notificaciones de escritorio (consultas y jobs terminados) y,
//    al hacer clic, enfoca la pestaña que la generó.
import "./lib/browser-compat.js";
import { getSession, toLightningHost } from "./lib/session.js";
import { SalesforceAPI, isRecordId, toId18, soqlString } from "./lib/salesforce-api.js";
import { getOrgs, updateOrg, orgKey, isColor, isApiVersion, onSettingsChange } from "./lib/settings.js";
import { prepareStorage, withLock } from "./lib/storage-safe.js";
import { cleanOrphans } from "./lib/block-store.js";

const Compat = globalThis.NodalCompat;
const { api: ext } = Compat;

// Páginas que el panel puede abrir.
const PAGES = new Set(["query-editor", "data-import", "jobs", "show-all", "rest-console", "apex", "logs", "schema", "limits", "options"]);

const SF_HOST_RE = /\.(salesforce\.com|force\.com|cloudforce\.com|salesforce-setup\.com|salesforce\.mil|sfcrmproducts\.cn)$/i;
const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

const ORG_SEEN_REFRESH = 60 * 60 * 1000;

function senderHost(sender) {
  try {
    const host = new URL(sender.tab?.url || sender.url || "").hostname;
    return SF_HOST_RE.test(host) ? host : null;
  } catch {
    return null;
  }
}

// Conexiones reutilizadas (conservan las cachés de describe), una por host y almacén de cookies.
const connections = new Map();

/**
 * La cookie se vuelve a leer en cada petición: si cambió el usuario (p. ej. "Login As") o la
 * sesión, se crea una conexión nueva en lugar de seguir actuando con la anterior.
 */
async function connectionFor(host, storeId) {
  const session = await getSession(host, { storeId });
  const key = `${storeId || ""}|${host}`;
  const cached = connections.get(key);
  if (cached && cached.sid === session.sid && cached.apiHost === session.apiHost) return cached.promise;
  const promise = SalesforceAPI.connect(host, { storeId: storeId ?? null, session });
  connections.set(key, { sid: session.sid, apiHost: session.apiHost, promise });
  promise.catch(() => connections.delete(key));
  return promise;
}

// Si cambia la versión de API (Options o pestaña Org) se descartan las conexiones.
onSettingsChange((changes) => {
  const before = changes["nodal.orgs"]?.oldValue || {};
  const after = changes["nodal.orgs"]?.newValue || {};
  const versionChanged =
    !!changes["nodal.settings"] ||
    Object.keys({ ...before, ...after }).some((id) => before[id]?.apiVersion !== after[id]?.apiVersion);
  if (versionChanged) connections.clear();
});

/** Ejecuta fn(api) con la sesión de la pestaña que envía el mensaje. */
async function withApi(sender, fn) {
  const host = senderHost(sender);
  if (!host) throw new Error("Origen no permitido.");
  return fn(await connectionFor(host, Compat.storeIdOf(sender.tab)));
}

/** Literal LIKE escapado: '%texto%' con %, _ , comillas y barras protegidos. */
function likeLiteral(text) {
  const s = String(text).replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/[%_]/g, "\\$&");
  return `'%${s}%'`;
}

/** Tipo de entorno a partir de Organization y del dominio. */
function environmentOf(org, apiHost) {
  const scratch = /\.scratch\./i.test(apiHost) || (org.IsSandbox && !!org.TrialExpirationDate);
  if (scratch) return { environment: "scratch", environmentLabel: "Scratch" };
  if (org.IsSandbox) return { environment: "sandbox", environmentLabel: "Sandbox" };
  if (/developer/i.test(org.OrganizationType || "")) return { environment: "dev", environmentLabel: "Developer Edition" };
  return { environment: "production", environmentLabel: org.TrialExpirationDate ? "Production (Trial)" : "Production" };
}

/** Registra la org vista (hosts y fecha) para listarla en Options. */
async function rememberOrg(orgId, apiHost) {
  try {
    const id = orgKey(orgId);
    const prev = (await getOrgs())[id];
    if (prev && prev.apiHost === apiHost && Date.now() - (prev.lastSeen || 0) < ORG_SEEN_REFRESH) return;
    await updateOrg(id, { apiHost, lightningHost: toLightningHost(apiHost), lastSeen: Date.now() });
  } catch {
    /* almacenamiento no disponible: no es crítico */
  }
}

const handlers = {
  async getSession(msg, sender) {
    const host = senderHost(sender);
    if (!host) throw new Error("Origen no permitido.");
    const s = await getSession(host, { storeId: Compat.storeIdOf(sender.tab) });
    rememberOrg(s.orgId, s.apiHost);
    return { apiHost: s.apiHost, lightningHost: toLightningHost(s.apiHost), orgId: s.orgId };
  },

  async pages() {
    return [...PAGES];
  },

  // Consulta SOQL (sólo lectura): lo único que el panel pide directamente a la API.
  async api(msg, sender) {
    const path = String(msg.path || "");
    if (!/^\/query\/\?q=[^&#]+$/.test(path)) throw new Error("Ruta de API no permitida.");
    return withApi(sender, (api) => api.request(path));
  },

  /**
   * Contexto del panel: objeto (por Id, nombre API o prefijo) y, si hay registro,
   * su nombre y auditoría (creado / modificado por).
   */
  async context(msg, sender) {
    const recordId = isRecordId(msg.recordId) ? msg.recordId : null;
    const sobjectName = NAME_RE.test(msg.sobject || "") ? msg.sobject : null;
    const keyPrefix = /^[a-zA-Z0-9]{3}$/.test(msg.keyPrefix || "") ? msg.keyPrefix : null;

    return withApi(sender, async (api) => {
      const out = {
        apiHost: api.apiHost,
        lightningHost: api.lightningHost,
        apiVersion: api.apiVersion,
        sobject: null,
        record: null,
      };

      let s = null;
      if (recordId) s = await api.sobjectForId(recordId);
      if (!s && (sobjectName || keyPrefix)) {
        const g = await api.describeGlobal(false);
        s = sobjectName
          ? g.sobjects.find((x) => x.name.toLowerCase() === sobjectName.toLowerCase())
          : g.sobjects.find((x) => x.keyPrefix === keyPrefix);
        if (s) s = { ...s, tooling: false };
      }
      if (!s) return out;

      out.sobject = {
        name: s.name,
        label: s.label,
        keyPrefix: s.keyPrefix,
        custom: !!s.custom,
        createable: !!s.createable,
        queryable: s.queryable !== false,
        tooling: !!s.tooling,
        urls: {
          ...api.objectSetupUrls(s.name),
          listView: s.tooling ? null : `https://${api.lightningHost}/lightning/o/${encodeURIComponent(s.name)}/list`,
          newRecord: s.tooling ? null : api.newRecordUrl(s.name),
        },
      };

      if (recordId) {
        out.record = { id: toId18(recordId) };
        try {
          const desc = await api.describe(s.name, s.tooling);
          const has = (n) => desc.fields.some((f) => f.name === n);
          const nameField = desc.fields.find((f) => f.nameField)?.name;
          const fields = [
            "Id",
            nameField,
            has("CreatedDate") && "CreatedDate",
            has("CreatedById") && "CreatedBy.Name",
            has("LastModifiedDate") && "LastModifiedDate",
            has("LastModifiedById") && "LastModifiedBy.Name",
          ].filter(Boolean);
          const soql = `SELECT ${[...new Set(fields)].join(", ")} FROM ${s.name} WHERE Id = ${soqlString(recordId)}`;
          const r = (await api.queryPage(soql, { tooling: s.tooling })).records[0];
          if (r) {
            out.record = {
              id: r.Id || toId18(recordId),
              name: nameField ? r[nameField] ?? null : null,
              createdDate: r.CreatedDate || null,
              createdBy: r.CreatedBy?.Name || null,
              modifiedDate: r.LastModifiedDate || null,
              modifiedBy: r.LastModifiedBy?.Name || null,
            };
          } else {
            out.record.error = "Registro no encontrado o sin acceso.";
          }
        } catch (e) {
          out.record.error = e.message;
        }
      }
      return out;
    });
  },

  /** Lista reducida de objetos (describeGlobal) para el buscador de la pestaña Objects. */
  async objects(msg, sender) {
    return withApi(sender, async (api) => {
      const g = await api.describeGlobal(false);
      return {
        lightningHost: api.lightningHost,
        sobjects: g.sobjects.map((s) => ({
          name: s.name,
          label: s.label,
          labelPlural: s.labelPlural,
          keyPrefix: s.keyPrefix || null,
          custom: !!s.custom,
          customSetting: !!s.customSetting,
          createable: !!s.createable,
          queryable: s.queryable !== false,
          layoutable: s.layoutable !== false,
        })),
      };
    });
  },

  /** Búsqueda de usuarios por nombre, username, email o Id. */
  async users(msg, sender) {
    const q = String(msg.query || "").trim().slice(0, 80);
    return withApi(sender, async (api) => {
      let where = "";
      if (isRecordId(q) && q.startsWith("005")) where = `WHERE Id = ${soqlString(q)}`;
      else if (q) {
        const like = likeLiteral(q);
        where = `WHERE (Name LIKE ${like} OR Username LIKE ${like} OR Email LIKE ${like})`;
      } else where = "WHERE IsActive = true";
      const soql =
        "SELECT Id, Name, Username, Email, IsActive, ProfileId, Profile.Name, UserType, LastLoginDate " +
        `FROM User ${where} ORDER BY IsActive DESC, LastLoginDate DESC NULLS LAST LIMIT 15`;
      const res = await api.queryPage(soql);
      const me = await api.userInfo().catch(() => null);
      return {
        apiHost: api.apiHost,
        lightningHost: api.lightningHost,
        orgId: me?.orgId || api.orgId,
        currentUserId: me?.userId || null,
        users: res.records.map((u) => ({
          id: u.Id,
          name: u.Name,
          username: u.Username,
          email: u.Email,
          active: !!u.IsActive,
          profileId: u.ProfileId,
          profileName: u.Profile?.Name || null,
          userType: u.UserType,
          lastLogin: u.LastLoginDate || null,
        })),
      };
    });
  },

  /** Permission Sets y Permission Set Groups asignados a un usuario. */
  async userAccess(msg, sender) {
    if (!isRecordId(msg.userId) || !String(msg.userId).startsWith("005")) throw new Error("Id de usuario no válido.");
    return withApi(sender, async (api) => {
      const res = await api.query(
        "SELECT PermissionSetId, PermissionSet.Name, PermissionSet.Label, PermissionSet.IsOwnedByProfile, " +
          "PermissionSetGroupId, PermissionSetGroup.MasterLabel, PermissionSetGroup.DeveloperName " +
          `FROM PermissionSetAssignment WHERE AssigneeId = ${soqlString(msg.userId)}`
      );
      const permissionSets = [];
      const groups = new Map();
      for (const a of res.records) {
        if (a.PermissionSetGroupId) {
          groups.set(a.PermissionSetGroupId, {
            id: a.PermissionSetGroupId,
            label: a.PermissionSetGroup?.MasterLabel || a.PermissionSetGroup?.DeveloperName || a.PermissionSetGroupId,
          });
        } else if (!a.PermissionSet?.IsOwnedByProfile) {
          permissionSets.push({ id: a.PermissionSetId, label: a.PermissionSet?.Label || a.PermissionSet?.Name, name: a.PermissionSet?.Name });
        }
      }
      const byLabel = (a, b) => String(a.label).localeCompare(String(b.label));
      return { permissionSets: permissionSets.sort(byLabel), groups: [...groups.values()].sort(byLabel) };
    });
  },

  /** Datos de la org para la pestaña Org (y se guardan nombre, instancia y entorno). */
  async orgInfo(msg, sender) {
    return withApi(sender, async (api) => {
      const base = "SELECT Id, Name, IsSandbox, OrganizationType, InstanceName";
      const [orgRes, versions] = await Promise.all([
        api
          .queryPage(`${base}, TrialExpirationDate FROM Organization LIMIT 1`)
          .catch(() => api.queryPage(`${base} FROM Organization LIMIT 1`)),
        api.versions().catch(() => []),
      ]);
      const org = orgRes.records[0] || {};
      const env = environmentOf(org, api.apiHost);
      const prefs = (await getOrgs())[orgKey(api.orgId)] || {};
      updateOrg(api.orgId, { name: org.Name, instance: org.InstanceName, environment: env.environment }).catch(() => {});
      return {
        orgId: org.Id || api.orgId,
        name: org.Name || "",
        instance: org.InstanceName || "",
        organizationType: org.OrganizationType || "",
        ...env,
        apiHost: api.apiHost,
        lightningHost: api.lightningHost,
        apiVersion: api.apiVersion,
        versions: (Array.isArray(versions) ? versions : [])
          .map((v) => v.version)
          .filter(isApiVersion)
          .sort((a, b) => parseFloat(b) - parseFloat(a)),
        prefs: { color: prefs.color || null, label: prefs.label || "", apiVersion: prefs.apiVersion || null },
      };
    });
  },

  /** Preferencias de la org de la pestaña que envía el mensaje (color, etiqueta, versión). */
  async setOrgPrefs(msg, sender) {
    const host = senderHost(sender);
    if (!host) throw new Error("Origen no permitido.");
    const s = await getSession(host, { storeId: Compat.storeIdOf(sender.tab) });
    const patch = {};
    if ("color" in msg) {
      if (msg.color != null && !isColor(msg.color)) throw new Error("Color no válido (usa #RRGGBB).");
      patch.color = msg.color;
    }
    if ("label" in msg) patch.label = msg.label == null ? null : String(msg.label).trim().slice(0, 12);
    if ("apiVersion" in msg) {
      if (msg.apiVersion != null && !isApiVersion(msg.apiVersion)) throw new Error("Versión de API no válida.");
      patch.apiVersion = msg.apiVersion;
    }
    return updateOrg(s.orgId, { ...patch, apiHost: s.apiHost, lightningHost: toLightningHost(s.apiHost) });
  },

  /** Campos de un objeto (versión reducida) para Show API Names. */
  async fields(msg, sender) {
    if (!NAME_RE.test(msg.sobject || "")) throw new Error("Objeto no válido.");
    return withApi(sender, async (api) => {
      const d = await api.describe(msg.sobject, !!msg.tooling);
      return {
        name: d.name,
        label: d.label,
        fields: d.fields.map((f) => ({ name: f.name, label: f.label, type: f.type, relationshipName: f.relationshipName })),
      };
    });
  },

  async open(msg, sender) {
    if (!PAGES.has(msg.page)) throw new Error(`Página desconocida: ${msg.page}`);
    const qs = new URLSearchParams(msg.params || {}).toString();
    // Se abre en el mismo contenedor o ventana privada: la página usa la sesión de esa pestaña.
    await Compat.openTab(ext.runtime.getURL(`pages/${msg.page}.html${qs ? "?" + qs : ""}`), sender.tab);
    return true;
  },

  /**
   * Notificación de escritorio desde una página de la extensión (p. ej. consulta terminada).
   * Al hacer clic se enfoca la pestaña y la ventana de origen.
   */
  async notify(msg, sender) {
    if (!sender.url?.startsWith(ext.runtime.getURL("pages/")) || sender.tab?.id == null) {
      throw new Error("Origen no permitido.");
    }
    const id = `nodal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await updateTargets((targets) => {
      targets[id] = { tabId: sender.tab.id, windowId: sender.tab.windowId };
      return Object.fromEntries(Object.entries(targets).slice(-20)); // sólo las 20 más recientes
    });
    await Compat.createNotification(id, {
      iconUrl: ext.runtime.getURL("icons/icon128.png"),
      title: String(msg.title || "Nodal Studio").slice(0, 120),
      message: String(msg.message || "").slice(0, 300),
      context: msg.context ? String(msg.context).slice(0, 120) : "",
      silent: msg.silent === true, // Options › Notificaciones › modo silencioso
    });
    return id;
  },

  /** Se cerró una página con datos temporales: se borran en cuanto su worker termina. */
  async dataClosed() {
    await new Promise((r) => setTimeout(r, 1500));
    return cleanOrphans();
  },
};

const NOTIFY_KEY = "nodal.notifyTargets"; // storage.session

/** Destinos de las notificaciones, modificados en exclusiva (pueden llegar varias a la vez). */
function updateTargets(fn) {
  return withLock(NOTIFY_KEY, async () => {
    const targets = (await ext.storage.session.get(NOTIFY_KEY))[NOTIFY_KEY] || {};
    await ext.storage.session.set({ [NOTIFY_KEY]: fn(targets) });
  });
}

ext.notifications.onClicked.addListener(async (id) => {
  ext.notifications.clear(id);
  let t = null;
  try {
    await updateTargets((targets) => {
      t = targets[id] || null;
      delete targets[id];
      return targets;
    });
    if (!t) return;
    // La pestaña puede haber cambiado de ventana desde que se creó el aviso.
    const tab = await ext.tabs.update(t.tabId, { active: true });
    await ext.windows.update(tab?.windowId ?? t.windowId, { focused: true });
  } catch {
    /* la pestaña ya se cerró */
  }
});

ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Sólo mensajes de la propia extensión (content scripts y páginas).
  if (sender.id !== ext.runtime.id) return false;
  const handler = handlers[msg?.type];
  if (!handler) return false;
  handler(msg, sender)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => sendResponse({ ok: false, error: e?.message || String(e), status: e?.status || 0 }));
  return true; // respuesta asíncrona
});

/**
 * Alterna el panel de la pestaña. Con el icono (fromClick) se pide antes el acceso a los sitios:
 * en Firefox el usuario puede haberlo retirado y sin él el panel no llega a cargarse. La petición
 * va antes de cualquier "await" porque el navegador exige que salga del propio clic.
 */
async function togglePanel(tab, fromClick = false) {
  if (tab?.id == null) return;
  const access = fromClick ? Compat.requestHostAccess() : Promise.resolve(true);
  try {
    await ext.tabs.sendMessage(tab.id, { type: "toggle" });
  } catch {
    if (!fromClick) return;
    const granted = await access;
    await Compat.createNotification("nodal-help", {
      iconUrl: ext.runtime.getURL("icons/icon128.png"),
      title: "Nodal Studio",
      message: granted
        ? "El panel funciona en las pestañas de Salesforce. Si ya estás en una, recárgala y vuelve a pulsar el icono."
        : "Nodal Studio necesita acceso a los sitios de Salesforce para mostrar el panel. Pulsa el icono otra vez y acéptalo.",
    });
  }
}

ext.action.onClicked.addListener((tab) => {
  togglePanel(tab, true).catch(() => {});
});

ext.commands.onCommand.addListener((command, tab) => {
  if (command === "toggle-panel") togglePanel(tab).catch(() => {});
});

// Datos temporales de consultas o importaciones que quedaron si el navegador se cerró de golpe.
ext.runtime.onStartup.addListener(() => {
  cleanOrphans().catch(() => {});
});

// Copia los datos del usuario antes de usar un formato nuevo.
ext.runtime.onInstalled.addListener(() => {
  prepareStorage().catch((e) => console.error("Nodal Studio: no se pudo preparar el almacenamiento.", e));
});
