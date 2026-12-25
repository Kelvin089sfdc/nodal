// Detecta y reutiliza la sesión activa de Salesforce (cookie "sid").
//
// La cookie "sid" del dominio que ve el usuario (Lightning, Setup o Visualforce)
// sólo sirve para identificar la org: su prefijo antes de "!" es el Id de la org.
// La sesión válida para la REST/Tooling API vive en el dominio "My Domain"
// (*.my.salesforce.com) o en la instancia clásica (naXX.salesforce.com).
//
//   org.lightning.force.com                 → org.my.salesforce.com
//   org--dev.sandbox.lightning.force.com    → org--dev.sandbox.my.salesforce.com
//   org.develop.my.salesforce-setup.com     → org.develop.my.salesforce.com
//   org--c.vf.force.com / org--dev--c.sandbox.vf.force.com → org[--dev][.sandbox].my.salesforce.com
//
// Cada búsqueda se hace en el almacén de cookies de la pestaña de origen (storeId), para no
// mezclar la sesión de un contenedor de Firefox o de una ventana privada con otra.
import "./browser-compat.js";

const Compat = globalThis.NodalCompat;
const normalize = (domain) => String(domain || "").replace(/^\./, "").toLowerCase();

/** ¿Es un dominio donde vive una sesión válida para la API? */
function isApiDomain(domain) {
  const d = normalize(domain);
  if (/(^|\.)lightning\.force\.com$/.test(d)) return false;
  if (d.includes("salesforce-setup.com")) return false;
  if (d.includes("visualforce.com") || /(^|\.)vf\.force\.com$/.test(d)) return false;
  if (/^(help|login|test|trailhead|developer|www|appexchange)\./.test(d)) return false;
  return /\.(salesforce\.com|cloudforce\.com|salesforce\.mil|sfcrmproducts\.cn)$/.test(d);
}

/** Traduce el host visible al host "My Domain" esperado para la API. */
function guessApiHost(host) {
  let h = normalize(host);
  if (/\.vf\.force\.com$/.test(h)) {
    const [first, ...rest] = h.split(".");
    h = [first.replace(/--[a-z0-9_]+$/, ""), ...rest].join(".").replace(/\.vf\.force\.com$/, ".my.salesforce.com");
  }
  return h
    .replace(/\.lightning\.force\.com$/, ".my.salesforce.com")
    .replace(/\.my\.salesforce-setup\.com$/, ".my.salesforce.com");
}

/** Traduce el host de la API al host de Lightning (para enlaces de Setup y registros). */
export function toLightningHost(apiHost) {
  const h = normalize(apiHost);
  return h.endsWith(".my.salesforce.com") ? h.replace(/\.my\.salesforce\.com$/, ".lightning.force.com") : h;
}

/**
 * @param {string} host hostname de la pestaña de Salesforce (cualquier dominio de la org)
 * @param {{storeId?: string}} opts almacén de cookies de la pestaña de origen
 * @returns {Promise<{apiHost:string, sid:string, orgId:string}>}
 */
export async function getSession(host, { storeId } = {}) {
  if (!host) throw new Error("No se indicó el host de Salesforce.");
  host = normalize(host);

  const pageCookie = (await Compat.getCookies({ url: `https://${host}/`, name: "sid" }, storeId))[0] || null;
  if (pageCookie && isApiDomain(host)) {
    return { apiHost: host, sid: pageCookie.value, orgId: pageCookie.value.split("!")[0] };
  }

  const orgId = pageCookie ? pageCookie.value.split("!")[0] : null;
  const guess = guessApiHost(host);
  const all = await Compat.getCookies({ name: "sid", secure: true }, storeId);
  let candidates = all.filter((c) => isApiDomain(c.domain));
  candidates = orgId
    ? candidates.filter((c) => c.value.startsWith(orgId + "!"))
    : candidates.filter((c) => normalize(c.domain) === guess);

  if (!candidates.length) {
    if (!(await Compat.hasHostAccess(host))) {
      throw Object.assign(new Error(`Nodal Studio no tiene permiso para acceder a ${host}. Pulsa el icono de Nodal Studio en la barra del navegador para concederlo.`), { code: "NO_HOST_ACCESS" });
    }
    throw Object.assign(
      new Error(`No se encontró una sesión activa de Salesforce para ${host}. Inicia sesión en la org y vuelve a intentarlo.`),
      { code: "NO_SESSION" }
    );
  }

  const best =
    candidates.find((c) => normalize(c.domain) === guess) ||
    candidates.find((c) => normalize(c.domain).endsWith(".my.salesforce.com")) ||
    candidates[0];

  return { apiHost: normalize(best.domain), sid: best.value, orgId: best.value.split("!")[0] };
}
