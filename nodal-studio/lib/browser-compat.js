// Nodal Studio · Capa de compatibilidad entre navegadores (Chrome, Edge, Brave, Opera y Firefox).
//
// Script clásico sin exports: sirve igual en el content script (manifest.json), en las
// páginas (<script src>) y en los módulos (import "./browser-compat.js"). Deja en
// globalThis.NodalCompat la API con promesas y las diferencias de cada navegador:
//
//   · api            browser.* o chrome.*, la que exista (ambas devuelven promesas en MV3)
//   · cookies        almacén de la pestaña (contenedores de Firefox) y First-Party Isolation
//   · notificaciones sólo las propiedades que admite cada navegador
//   · permisos       en Firefox el usuario puede retirar el acceso a los sitios
//   · portapapeles   Clipboard API con alternativa execCommand
//   · audio          AudioContext suspendido hasta que hay un gesto del usuario
//   · textos         nombre del navegador y direcciones de su configuración
(() => {
  const g = globalThis;
  if (g.NodalCompat) return;

  const usable = (a) => !!(a && typeof a === "object" && a.runtime);
  const api = usable(g.browser) ? g.browser : usable(g.chrome) ? g.chrome : null;

  // ---------- Navegador ----------
  const ua = String(g.navigator?.userAgent || "");
  function detect() {
    let url = "";
    try {
      url = api?.runtime?.getURL?.("") || "";
    } catch {
      /* contexto invalidado: decide el user agent */
    }
    if (url.startsWith("moz-extension:") || /\bFirefox\//.test(ua)) return "firefox";
    if (/\bEdg\//.test(ua)) return "edge";
    if (/\bOPR\//.test(ua)) return "opera";
    if (g.navigator?.brave) return "brave";
    return "chrome";
  }
  const browserId = detect();
  const isFirefox = browserId === "firefox";
  const browserName = { firefox: "Firefox", edge: "Edge", opera: "Opera", brave: "Brave", chrome: "Chrome" }[browserId];
  /** Dónde cambia el usuario los atajos y las notificaciones en su navegador. */
  const settingsHint = isFirefox
    ? { shortcuts: "about:addons › engranaje › Administrar atajos de extensiones", notifications: "la configuración de notificaciones del sistema operativo" }
    : { shortcuts: `${browserId}://extensions/shortcuts`, notifications: `${browserId}://settings/content/notifications` };

  // ---------- Mensajes ----------
  /** false si la extensión se recargó o desactivó con la página abierta (script huérfano). */
  function alive() {
    try {
      return !!api?.runtime?.id;
    } catch {
      return false;
    }
  }

  /** Envía un mensaje al proceso de fondo. Rechaza si responde { ok: false }. */
  async function send(msg) {
    if (!alive()) throw new Error("La extensión se actualizó. Recarga la página.");
    const res = await api.runtime.sendMessage(msg);
    if (!res?.ok) throw Object.assign(new Error(res?.error || "Nodal Studio no respondió. Recarga la página."), { status: res?.status || 0 });
    return res.data;
  }

  // ---------- Cookies ----------
  /** Contenedor o ventana privada de una pestaña de Firefox (undefined en Chromium). */
  const storeIdOf = (tab) => (typeof tab?.cookieStoreId === "string" ? tab.cookieStoreId : undefined);

  /**
   * Almacén de cookies de la página de Nodal Studio en la que se ejecuta. En Chromium es undefined:
   * con "incognito": "split" cada proceso ya ve sólo sus propias cookies.
   */
  async function currentStoreId() {
    if (!isFirefox || !api?.tabs?.getCurrent) return undefined;
    try {
      return storeIdOf(await api.tabs.getCurrent());
    } catch {
      return undefined;
    }
  }

  /** cookies.getAll en el almacén indicado; en Firefox incluye las aisladas por First-Party Isolation. */
  function getCookies(details, storeId) {
    const query = { ...details };
    if (storeId) query.storeId = storeId;
    if (isFirefox) query.firstPartyDomain = null;
    return api.cookies.getAll(query);
  }

  // ---------- Permisos de sitio ----------
  const origins = () => api?.runtime?.getManifest?.().host_permissions || [];

  async function hasHostAccess(host) {
    if (!api?.permissions?.contains) return true;
    try {
      return await api.permissions.contains({ origins: [`https://${host}/*`] });
    } catch {
      return true; // sin forma de saberlo: que lo decida la petición
    }
  }

  /**
   * Pide acceso a los sitios de Salesforce. Debe llamarse directamente desde un clic, sin
   * "await" antes. Si ya está concedido, el navegador no pregunta nada.
   */
  function requestHostAccess() {
    if (!api?.permissions?.request) return Promise.resolve(true);
    try {
      return Promise.resolve(api.permissions.request({ origins: origins() })).catch(() => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  // ---------- Pestañas ----------
  /** Abre una página de Nodal Studio junto a la pestaña de origen, en su mismo contenedor y ventana. */
  function openTab(url, from) {
    const opts = { url };
    if (from?.id != null) {
      opts.index = from.index + 1;
      opts.openerTabId = from.id;
      opts.windowId = from.windowId;
      const storeId = storeIdOf(from);
      if (storeId && storeId !== "firefox-default") opts.cookieStoreId = storeId;
    }
    return api.tabs.create(opts);
  }

  // ---------- Notificaciones ----------
  /** Firefox sólo admite type, title, message e iconUrl, y rechaza el resto de propiedades. */
  function createNotification(id, { title, message, context, silent, iconUrl }) {
    const base = { type: "basic", iconUrl, title };
    if (isFirefox) return api.notifications.create(id, { ...base, message: [message, context].filter(Boolean).join("\n") });
    const opts = { ...base, message, priority: 0, silent: silent === true };
    if (context) opts.contextMessage = context;
    return api.notifications.create(id, opts);
  }

  /** "granted" | "denied" (Firefox no ofrece la consulta: decide el sistema operativo). */
  async function notificationPermission() {
    if (isFirefox || typeof api?.notifications?.getPermissionLevel !== "function") return "granted";
    try {
      return (await api.notifications.getPermissionLevel()) || "granted";
    } catch {
      return "granted";
    }
  }

  // ---------- Portapapeles ----------
  /**
   * Copia texto. mount: nodo donde crear el campo temporal de la alternativa (el Shadow DOM
   * del panel o el body). Devuelve true sólo si el texto llegó al portapapeles.
   */
  async function writeClipboard(text, mount) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
      (mount || document.body).append(ta);
      const prev = document.activeElement;
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      ta.remove();
      prev?.focus?.({ preventScroll: true });
      return ok;
    }
  }

  // ---------- Audio ----------
  let audio = null;
  /** AudioContext compartido y activo, o null si el navegador bloquea el sonido sin un gesto previo. */
  async function audioContext() {
    const Ctx = g.AudioContext || g.webkitAudioContext;
    if (!Ctx) return null;
    try {
      audio = audio && audio.state !== "closed" ? audio : new Ctx();
      // resume() puede quedarse pendiente para siempre si falta el gesto: no se espera más de 300 ms.
      if (audio.state === "suspended") await Promise.race([audio.resume(), new Promise((r) => setTimeout(r, 300))]);
      return audio.state === "running" ? audio : null;
    } catch {
      return null;
    }
  }

  g.NodalCompat = Object.freeze({
    api, browserId, browserName, isFirefox, settingsHint,
    alive, send,
    storeIdOf, currentStoreId, getCookies,
    hasHostAccess, requestHostAccess,
    openTab, createNotification, notificationPermission,
    writeClipboard, audioContext,
  });
})();
