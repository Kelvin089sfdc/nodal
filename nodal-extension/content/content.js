// Nodal · Panel compacto dentro de Salesforce (Lightning y Classic).
// Vive en un Shadow DOM cerrado que carga lib/theme.css, así no hereda ni altera
// los estilos de Salesforce. Depende de lib/browser-compat.js, lib/icons.js y content/api-names.js,
// que se cargan antes en el mismo content script.
//
//  · Disparador: pestaña discreta en el borde derecho, arrastrable en vertical.
//  · Panel: 4 pestañas (Objects, Users, Shortcuts, Org) + barra de herramientas.
//  · Favicon de color por org (Producción / UAT / QA / Dev de un vistazo).
(() => {
  if (window.top !== window || window.__nodalLoaded) return;
  window.__nodalLoaded = true;

  const HOST = location.hostname;
  const Compat = globalThis.NodalCompat;
  const { api: ext, send, alive } = Compat;
  const ICON_URL = ext.runtime.getURL("icons/nodal-icon.svg");
  const THEME_URL = ext.runtime.getURL("lib/theme.css");
  const EXT_VERSION = ext.runtime.getManifest().version.split(".").slice(0, 2).join(".");
  const Icons = globalThis.NodalIcons;
  const ApiNames = globalThis.NodalApiNames;

  const IS_MAC = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  // En macOS no se usa Cmd+Option+I: abre las herramientas de desarrollo del navegador.
  const SHORTCUT = IS_MAC ? "Ctrl+Option+I" : "Ctrl+Alt+I";

  // Claves de chrome.storage.local (las mismas que lib/settings.js).
  const TRIGGER_KEY = "nodal.trigger.top";
  const SETTINGS_KEY = "nodal.settings";
  const ORGS_KEY = "nodal.orgs";
  const NOTIFY_KEY = "nodal.notifications"; // Options › Notificaciones (ver lib/notify.js)
  const DEFAULT_API_VERSION = "62.0";

  // ======================= Arranque =======================
  // Sin sesión no se muestra nada (puede ser una página pública de Salesforce), pero se vuelve a
  // intentar al regresar a la pestaña y, si el usuario pulsa el icono, se explica el motivo.
  let togglePanel = null; // lo define mount()
  let starting = null;
  let startError = null;
  let lastTry = 0;

  function start() {
    if (togglePanel) return Promise.resolve(true);
    lastTry = Date.now();
    starting ||= send({ type: "getSession" })
      .then((session) => {
        if (!togglePanel) mount(session);
        return true;
      })
      .catch((e) => {
        startError = e;
        return false;
      })
      .finally(() => (starting = null));
    return starting;
  }

  function onVisible() {
    if (togglePanel || !alive()) return document.removeEventListener("visibilitychange", onVisible);
    if (!document.hidden && Date.now() - lastTry > 5000) start();
  }
  document.addEventListener("visibilitychange", onVisible);

  ext.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg?.type !== "toggle") return;
    respond?.({ ok: true });
    if (togglePanel) togglePanel();
    else start().then((ok) => (ok ? togglePanel() : notice(startError?.message || "No se pudo iniciar Nodal.")));
  });

  /** Aviso suelto cuando el panel todavía no existe. */
  function notice(message) {
    document.getElementById("nodal-notice")?.remove();
    const host = document.createElement("div");
    host.id = "nodal-notice";
    const box = document.createElement("div");
    box.setAttribute("role", "alert");
    box.style.cssText =
      "all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;max-width:340px;padding:12px 14px;box-sizing:border-box;" +
      "border:1px solid #b91c1c;border-radius:6px;background:#fff;color:#111827;font:13px/1.45 system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;";
    box.textContent = `Nodal: ${message}`;
    host.attachShadow({ mode: "closed" }).append(box);
    document.documentElement.append(host);
    setTimeout(() => host.remove(), 8000);
  }

  start();
  // ======================= Contexto de la URL =======================
  const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
  const isId = (s) => !!s && ID_RE.test(s) && /\d/.test(s);
  /** decodeURIComponent que no falla con un "%" suelto: devuelve el texto tal cual. */
  const decode = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };

  /** Objeto, Id de registro, prefijo o List View detectados en la URL actual. */
  function parseLocation() {
    const url = new URL(location.href);
    const path = url.pathname;
    let m;
    // Lightning: /lightning/r/Contact/003.../view  ·  /lightning/r/003.../view
    if ((m = path.match(/^\/lightning\/r\/(?:([A-Za-z]\w*)\/)?([a-zA-Z0-9]{15,18})(?:\/|$)/)) && isId(m[2])) {
      return { sobject: m[1] || null, recordId: m[2] };
    }
    // Lightning: /lightning/o/Contact/list?filterName=...|home|new
    if ((m = path.match(/^\/lightning\/o\/([A-Za-z]\w*)(?:\/(\w+))?/))) {
      const listView = m[2] === "list" ? url.searchParams.get("filterName") || "" : null;
      return listView != null ? { sobject: m[1], listView } : { sobject: m[1] };
    }
    // Setup: /lightning/setup/ObjectManager/Contact/...
    if ((m = path.match(/^\/lightning\/setup\/ObjectManager\/([A-Za-z]\w*)\//)) && !/^01I/.test(m[1])) {
      return { sobject: m[1] };
    }
    // Classic: /003/o (pestaña de objeto)
    if ((m = path.match(/^\/([a-zA-Z0-9]{3})\/[oe]$/))) return { keyPrefix: m[1] };
    // Genérico: ?id=, address=, segmentos de ruta o hash
    for (const key of ["id", "recordId", "Id"]) {
      const v = url.searchParams.get(key);
      if (isId(v)) return { recordId: v };
    }
    const address = url.searchParams.get("address");
    if (address) {
      const am = decode(address).match(/\/([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)(?=[/?#]|$)/);
      if (am && isId(am[1])) return { recordId: am[1] };
    }
    const segs = path.split("/").filter(Boolean);
    for (let i = segs.length - 1; i >= 0; i--) if (isId(segs[i])) return { recordId: segs[i] };
    for (const s of decode(url.hash).split(/[/?&=#]/)) if (isId(s)) return { recordId: s };
    return {};
  }

  const locKey = (loc) => [loc.recordId || loc.sobject || loc.keyPrefix || "", loc.listView ?? ""].join("|");

  // ======================= Catálogos =======================
  /** Barra inferior (misma definición que lib/settings.js TOOLBAR_ITEMS). */
  const TOOLBAR = [
    { id: "export", icon: "exportData", label: "Export", tip: "Data Export / SOQL", page: "query-editor", def: true },
    { id: "import", icon: "importData", label: "Import", tip: "Data Import", page: "data-import", def: true },
    { id: "apex", icon: "apex", label: "Apex", tip: "Execute Anonymous", page: "apex", def: true },
    { id: "logs", icon: "logs", label: "Logs", tip: "Debug Logs", page: "logs", def: true },
    { id: "limits", icon: "gauge", label: "Limits", tip: "Org Limits", page: "limits", def: true },
    { id: "options", icon: "options", label: "Options", tip: "Configuración", page: "options", def: true },
    { id: "rest", icon: "code", label: "REST", tip: "REST Explorer", page: "rest-console", def: false },
    { id: "schema", icon: "schema", label: "Schema", tip: "Schema / Object Explorer", page: "schema", def: false },
    { id: "jobs", icon: "layers", label: "Jobs", tip: "Bulk Jobs", page: "jobs", def: false },
  ];

  const TABS = [
    { id: "objects", label: "Objects", icon: "cube" },
    { id: "users", label: "Users", icon: "users" },
    { id: "shortcuts", label: "Shortcuts", icon: "bolt" },
    { id: "org", label: "Org", icon: "building" },
  ];

  /** Páginas de Setup (Lightning). k: palabras clave adicionales para el buscador. */
  const SHORTCUTS = [
    { label: "Flows", path: "Flows/home", k: "flow builder automation process" },
    { label: "Apex Classes", path: "ApexClasses/home", k: "clases code" },
    { label: "Apex Triggers", path: "ApexTriggers/home", k: "disparadores" },
    { label: "Debug Logs", path: "ApexDebugLogs/home", k: "logs trace flags depuración" },
    { label: "Profiles", path: "EnhancedProfiles/home", k: "perfiles" },
    { label: "Permission Sets", path: "PermSets/home", k: "permisos ps" },
    { label: "Permission Set Groups", path: "PermSetGroups/home", k: "psg grupos permisos" },
    { label: "Users", path: "ManageUsers/home", k: "usuarios" },
    { label: "Custom Metadata Types", path: "CustomMetadata/home", k: "mdt metadata" },
    { label: "Custom Labels", path: "ExternalStrings/home", k: "etiquetas traducciones" },
    { label: "Custom Settings", path: "CustomSettings/home", k: "configuración personalizada" },
    { label: "Scheduled Jobs", path: "ScheduledJobs/home", k: "cron programados" },
    { label: "Apex Jobs", path: "AsyncApexJobs/home", k: "batch queueable async trabajos" },
    { label: "Deployment Status", path: "DeployStatus/home", k: "deploy despliegues change sets" },
    { label: "Object Manager", path: "ObjectManager/home", k: "objetos campos fields" },
    { label: "Named Credentials", path: "NamedCredential/home", k: "credenciales callout external" },
    { label: "Remote Site Settings", path: "SecurityRemoteProxy/home", k: "remote site callout" },
    { label: "Company Information", path: "CompanyProfileInfo/home", k: "empresa org id licencias" },
    { label: "Sandboxes", path: "DataManagementCreateTestInstance/home", k: "sandbox refresh" },
    { label: "Installed Packages", path: "ImportedPackage/home", k: "paquetes managed" },
    { label: "Static Resources", path: "StaticResources/home", k: "recursos estáticos" },
    { label: "Lightning Components", path: "LightningComponentBundles/home", k: "lwc aura" },
    { label: "Email Deliverability", path: "OrgEmailSettings/home", k: "correo email" },
    { label: "Setup Audit Trail", path: "SecurityEventLog/home", k: "auditoría cambios" },
    { label: "Session Settings", path: "SecuritySession/home", k: "sesión seguridad" },
    { label: "Setup Home", path: "SetupOneHome/home", k: "inicio configuración" },
  ];

  const FAVICON_PRESETS = [
    { color: "#BA0517", name: "Producción" },
    { color: "#DD7A01", name: "UAT" },
    { color: "#9050E9", name: "QA" },
    { color: "#06A59A", name: "Dev" },
    { color: "#0176D3", name: "Azul" },
    { color: "#00A1E0", name: "Cloud" },
    { color: "#2E844A", name: "Verde" },
    { color: "#5C5C5C", name: "Gris" },
  ];

  const CSS = `
    /* Aislamiento: Salesforce sólo puede alcanzar el contenedor. Lo que se hereda de él y lo que
       rompería la posición fija (transform, filter…) queda bloqueado con !important, que dentro
       del Shadow DOM gana a cualquier regla de la página. */
    :host {
      all: initial;
      display: block !important; position: static !important; float: none !important; visibility: visible !important; opacity: 1 !important;
      transform: none !important; filter: none !important; perspective: none !important; contain: none !important; will-change: auto !important;
      zoom: 1 !important; pointer-events: auto !important; user-select: auto !important; direction: ltr !important;
      font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif !important;
      letter-spacing: normal !important; word-spacing: normal !important; text-transform: none !important; text-align: left !important;
      text-indent: 0 !important; text-shadow: none !important; white-space: normal !important; cursor: auto !important;
    }
    /* Respaldo mínimo por si theme.css no llega a cargar: nunca mostrar los paneles ocultos apilados. */
    [hidden] { display: none !important; }
    /* Disparador: pestaña discreta pegada al borde derecho, arrastrable en vertical */
    .tab {
      position: fixed; right: 0; top: 42%; z-index: 2147483000;
      width: 18px; height: 48px; padding: 0; margin: -24px 0 0; cursor: pointer;
      border: 1px solid var(--border-strong); border-right: 0;
      border-radius: var(--radius-sm) 0 0 var(--radius-sm);
      background: var(--surface); color: var(--primary);
      display: grid; place-items: center; touch-action: none; user-select: none;
    }
    .tab:hover, .tab.on, .tab:focus-visible { width: 22px; border-color: var(--primary); background: var(--primary-weak); }
    .tab:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
    .tab.dragging { cursor: grabbing; width: 22px; border-color: var(--primary); }
    .tab svg { width: 12px; height: 12px; }
    .tab.on svg { transform: rotate(180deg); }
    .tab-tip {
      position: fixed; right: 30px; z-index: 2147483000; margin-top: -12px; box-sizing: border-box;
      height: 24px; padding: 0 8px; border-radius: var(--radius-sm); background: var(--tip-bg); color: var(--tip-text);
      font: 500 11.5px/24px var(--font); white-space: nowrap; pointer-events: none;
      visibility: hidden;
    }
    .tab:hover + .tab-tip:not(.off), .tab:focus-visible + .tab-tip:not(.off) { visibility: visible; }
    .tab.on + .tab-tip { display: none; }

    /* Panel */
    .panel {
      /* Centrado vertical sin transform (evita subpíxeles y texto/íconos borrosos). */
      position: fixed; right: 34px; top: 12px; bottom: 12px; margin: auto 0; height: fit-content; z-index: 2147483001;
      width: 372px; max-height: calc(100vh - 24px); display: flex; flex-direction: column;
      background: var(--surface, #fff); color: var(--text, #111827); border: 1px solid var(--border-strong, #8b929e);
      border-radius: var(--radius); box-shadow: var(--shadow); font: 13px/1.4 var(--font, system-ui, sans-serif);
      scrollbar-color: var(--border-strong) transparent;
    }
    .nd-head { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 12px; }
    .nd-head img { width: 20px; height: 20px; flex: none; }
    .nd-title { font-weight: 700; font-size: 14.5px; letter-spacing: -.2px; color: var(--text); }
    .nd-org { flex: 1; min-width: 0; display: flex; align-items: center; justify-content: flex-end; gap: 6px; color: var(--muted); font-size: 11.5px; }
    .nd-org span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .nd-dot { width: 11px; height: 11px; border: 1px solid var(--border-strong); border-radius: 50%; flex: none; }
    .nd-close { width: 26px; height: 26px; display: grid; place-items: center; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--muted); cursor: pointer; padding: 0; flex: none; }
    .nd-close:hover { background: var(--surface-2); color: var(--text); }
    .nd-close:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
    .nd-close .icon { width: 16px; height: 16px; }

    /* Pestañas clásicas: la activa se une al contenido y lleva una línea de acento. */
    .nd-tabs { display: flex; padding: 0 8px; border-bottom: 1px solid var(--border); }
    .nd-tab {
      flex: 1; position: relative; display: flex; align-items: center; justify-content: center; gap: 5px;
      height: 32px; margin-bottom: -1px; padding: 0 4px; border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent;
      color: var(--muted); font: 600 12px var(--font); cursor: pointer;
    }
    .nd-tab .icon { width: 15px; height: 15px; }
    .nd-tab:hover { color: var(--text); background: var(--surface-2); }
    .nd-tab[aria-selected="true"] { color: var(--primary); border-bottom-color: var(--primary); }
    .nd-tab:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }

    .nd-body { display: flex; flex-direction: column; gap: 8px; padding: 10px; overflow-y: auto; min-height: 0; }
    .nd-pane { display: flex; flex-direction: column; gap: 8px; }
    .nd-search { position: relative; }
    .nd-search .icon { position: absolute; left: 9px; top: 7px; width: 16px; height: 16px; color: var(--muted); pointer-events: none; }
    .nd-search input { width: 100%; height: 30px; padding: 0 8px 0 31px; border: 1px solid var(--border-strong); border-radius: var(--radius-sm); background: var(--field); font: 13px var(--font); color: var(--text); }
    .nd-search input::placeholder { color: var(--subtle); }
    .nd-search input:focus { border-color: var(--primary); outline: 2px solid var(--focus); outline-offset: -1px; }

    .nd-list { display: flex; flex-direction: column; gap: 6px; }
    .nd-item { border: 1px solid var(--border); border-radius: var(--radius); padding: 8px 10px; background: var(--surface); }
    .nd-item.active { border-color: var(--primary-border); background: var(--primary-weak); }
    .nd-item-head { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
    .nd-item-title { font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .nd-item-sub { font: 11.5px var(--mono); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .nd-item-meta { color: var(--muted); font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .nd-pill { flex: none; padding: 0 6px; border-radius: var(--radius-sm); border: 1px solid var(--border); background: var(--surface-2); color: var(--text-2); font: 600 10.5px/16px var(--mono); }
    .nd-pill.off { color: var(--error); border-color: var(--error-border); background: var(--error-weak); font-family: var(--font); }
    .nd-actions { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 7px; }
    .nd-chip {
      display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px;
      border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface-2); color: var(--text-2);
      font: 500 11.5px var(--font); cursor: pointer; text-decoration: none; white-space: nowrap;
    }
    .nd-chip .icon { width: 13px; height: 13px; }
    .nd-chip:hover:not(:disabled) { background: var(--primary-weak); border-color: var(--primary-border); color: var(--primary); text-decoration: none; }
    .nd-chip:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
    .nd-chip:disabled { opacity: .45; cursor: not-allowed; }
    .nd-chip[aria-expanded="true"] { background: var(--teal-weak); border-color: var(--teal-border); color: var(--teal-text); }
    .nd-sub { margin-top: 7px; padding-top: 7px; border-top: 1px dashed var(--border-strong); display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
    .nd-sub a { color: var(--primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .nd-sub b { color: var(--muted); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .3px; }
    .nd-shortcut { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); color: var(--text); text-decoration: none; font-weight: 500; }
    .nd-shortcut:hover, .nd-shortcut.active { border-color: var(--primary-border); background: var(--primary-weak); color: var(--primary); text-decoration: none; }
    .nd-shortcut:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
    .nd-shortcut .icon { width: 14px; height: 14px; color: var(--muted); }

    .nd-ctx { padding: 10px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface-2); }
    .nd-ctx .kv dd.mono { font-family: var(--mono); font-size: 11.5px; }
    .nd-ctx .sep { grid-column: 1 / -1; border-top: 1px dashed var(--border-strong); margin: 4px 0; }
    .nd-note { color: var(--muted); font-size: 12px; }
    .nd-note.err { color: var(--error); }
    .nd-skel { height: 10px; margin: 6px 0; border-radius: 4px; background: var(--border); }
    .nd-section { font: 600 11px var(--font); color: var(--muted); text-transform: uppercase; letter-spacing: .4px; }

    .nd-org-card .kv { grid-template-columns: 92px 1fr; }
    .nd-org-card .kv dd { display: flex; align-items: center; gap: 6px; }
    .nd-copy { border: 0; background: transparent; padding: 2px; border-radius: 4px; color: var(--muted); cursor: pointer; display: grid; place-items: center; }
    .nd-copy:hover { color: var(--primary); background: var(--primary-weak); }
    .nd-copy:focus-visible { outline: 2px solid var(--focus); }
    .nd-copy .icon { width: 13px; height: 13px; }
    .nd-env { padding: 1px 7px; border-radius: 4px; font: 700 10.5px var(--font); text-transform: uppercase; letter-spacing: .4px; }
    .nd-env.production { background: var(--error-weak); color: var(--error); }
    .nd-env.sandbox { background: var(--primary-weak); color: var(--primary); }
    .nd-env.dev { background: var(--teal-weak); color: var(--teal-text); }
    .nd-env.scratch { background: var(--purple-weak); color: var(--purple); }
    .nd-field { display: flex; flex-direction: column; gap: 5px; }
    .nd-field > label, .nd-field > span { font-weight: 600; font-size: 12px; color: var(--text-2); }
    .nd-field select, .nd-field input[type="text"] { height: 30px; padding: 0 8px; border: 1px solid var(--border-strong); border-radius: var(--radius-sm); background-color: var(--field); font: 12.5px var(--font); color: var(--text); }
    /* La CSP de la página puede bloquear la flecha dibujada: aquí se usa la nativa. */
    .nd-field select { -webkit-appearance: auto; appearance: auto; background-image: none; }
    .nd-field select:focus, .nd-field input:focus { border-color: var(--primary); outline: 2px solid var(--focus); outline-offset: -1px; }
    .nd-swatches { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .nd-swatch { display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 1px solid var(--border-strong); border-radius: 3px; color: var(--text); font: 700 14px/1 var(--font); cursor: pointer; }
    .nd-swatch:hover { border-color: var(--text); }
    .nd-swatch[aria-pressed="true"] { outline: 2px solid var(--primary); outline-offset: 1px; }
    .nd-swatch:focus-visible, .nd-swatch:focus-within { outline: 2px solid var(--text); outline-offset: 1px; }
    .nd-swatch.none, .nd-swatch.custom { background: var(--surface); }
    .nd-swatch.none::before { content: "\\00D7"; color: var(--error); }
    .nd-swatch.custom::before { content: "+"; }
    .nd-swatch.custom { position: relative; overflow: hidden; }
    .nd-swatch.custom input { position: absolute; top: 0; right: 0; bottom: 0; left: 0; opacity: 0; cursor: pointer; }
    .nd-row { display: flex; align-items: center; gap: 8px; }
    .nd-swatches + .nd-row { margin-top: 8px; }
    .nd-row input[type="text"] { width: 90px; text-transform: uppercase; }

    .nd-tools { padding: 8px 10px 10px; border-top: 1px solid var(--border); }
    .nd-foot { display: flex; justify-content: space-between; padding: 5px 12px; border-top: 1px solid var(--border); background: var(--surface-2); border-radius: 0 0 var(--radius) var(--radius); font: 11px var(--mono); color: var(--muted); }
    .nd-toast {
      position: fixed; left: 0; right: 0; margin: 0 auto; width: fit-content; bottom: 24px; z-index: 2147483002;
      display: flex; align-items: center; gap: 8px; padding: 8px 14px 8px 10px; border-radius: var(--radius);
      background: var(--surface); border: 1px solid var(--border-strong);
      box-shadow: var(--shadow); font: 13px var(--font); color: var(--text);
    }
    .nd-toast .dot { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; background: var(--success-weak); color: var(--success-text); font-weight: 800; font-size: 11px; }
    .nd-toast .dot .icon { width: 13px; height: 13px; stroke-width: 2.25; }
    .nd-toast.err .dot { background: var(--error-weak); color: var(--error); }
  `;

  // ======================= Utilidades DOM =======================
  function el(tag, attrs, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k === "text") e.textContent = v;
      else if (k === "html") e.innerHTML = v; // sólo con marcado propio (íconos)
      else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
    return e;
  }
  const icon = (name) => {
    const t = document.createElement("template");
    t.innerHTML = Icons.svg(name);
    return t.content.firstChild;
  };
  const fmtDate = (iso) => {
    if (!iso) return "";
    const d = new Date(String(iso).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    return isNaN(d) ? iso : d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  };
  const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

  // ======================= Favicon por org =======================
  const FAV_ORIG = "data-nodal-href";
  const FAV_TYPE = "data-nodal-type";
  let faviconUrl = null;
  let faviconObserver = null;

  function luminance(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  /** Favicon SVG: cuadrado redondeado del color de la org con su etiqueta (o el nodo de Nodal). */
  function faviconFor(color, label) {
    const ink = luminance(color) > 0.45 ? "#0F172A" : "#FFFFFF";
    const text = String(label || "").replace(/[^\p{L}\p{N}]/gu, "").slice(0, 3).toUpperCase();
    // Texto ajustado al ancho (textLength) para que se lea también a 16 px.
    const fit = { 1: { size: 22, y: 24, len: 0 }, 2: { size: 18, y: 22.5, len: 25 }, 3: { size: 15, y: 21.5, len: 27 } }[text.length];
    const glyph = text
      ? `<text x="16" y="${fit.y}" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="700" font-size="${fit.size}"${fit.len ? ` textLength="${fit.len}" lengthAdjust="spacingAndGlyphs"` : ""} fill="${ink}">${text.replace(/[<&]/g, "")}</text>`
      : `<rect x="11" y="11" width="10" height="10" rx="2.5" transform="rotate(45 16 16)" fill="${ink}"/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="8" fill="${color}"/>${glyph}</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  function applyFavicon() {
    const links = [...document.querySelectorAll('link[rel~="icon" i]')];
    if (!faviconUrl) {
      for (const l of links) {
        if (!l.hasAttribute(FAV_ORIG)) continue;
        l.setAttribute("href", l.getAttribute(FAV_ORIG));
        if (l.getAttribute(FAV_TYPE)) l.setAttribute("type", l.getAttribute(FAV_TYPE));
        l.removeAttribute(FAV_ORIG);
        l.removeAttribute(FAV_TYPE);
      }
      document.getElementById("nodal-favicon")?.remove();
      return;
    }
    if (!links.length) {
      const l = document.createElement("link");
      l.id = "nodal-favicon";
      l.rel = "icon";
      (document.head || document.documentElement).append(l);
      links.push(l);
    }
    for (const l of links) {
      if (l.getAttribute("href") === faviconUrl) continue;
      if (!l.hasAttribute(FAV_ORIG) && l.id !== "nodal-favicon") {
        l.setAttribute(FAV_ORIG, l.getAttribute("href") || "");
        l.setAttribute(FAV_TYPE, l.getAttribute("type") || "");
      }
      l.setAttribute("type", "image/svg+xml");
      l.setAttribute("href", faviconUrl);
    }
  }

  function setFavicon(pref) {
    faviconUrl = pref?.color ? faviconFor(pref.color, pref.label) : null;
    applyFavicon();
    if (faviconUrl && !faviconObserver) {
      // Salesforce cambia el favicon al navegar: se vuelve a aplicar.
      let queued = false;
      faviconObserver = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => {
          queued = false;
          if (faviconUrl) applyFavicon();
        });
      });
      faviconObserver.observe(document.head || document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["href", "rel"] });
    } else if (!faviconUrl && faviconObserver) {
      faviconObserver.disconnect();
      faviconObserver = null;
    }
  }

  // ======================= Panel =======================
  function mount(session) {
    const life = new AbortController(); // al retirar el panel se quitan todos sus listeners
    const orgId = String(session.orgId || "").slice(0, 15);
    const lightningHost = session.lightningHost || HOST;
    let settings = { popupTab: "objects", apiVersion: DEFAULT_API_VERSION, toolbar: Object.fromEntries(TOOLBAR.map((t) => [t.id, t.def])) };
    let orgPref = {};

    const root = document.createElement("div");
    root.id = "nodal-root";
    const shadow = root.attachShadow({ mode: "closed" });
    shadow.innerHTML = `
      <link rel="stylesheet" href="${THEME_URL}">
      <style>${CSS}</style>
      <button class="tab" type="button" aria-label="Abrir Nodal (${SHORTCUT}) · arrastra para moverla" aria-expanded="false" aria-controls="nd-panel"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button>
      <div class="tab-tip" aria-hidden="true">Nodal [${SHORTCUT}]</div>
      <section class="panel" id="nd-panel" role="dialog" aria-label="Nodal" hidden>
        <header class="nd-head">
          <img src="${ICON_URL}" alt="">
          <span class="nd-title">Nodal</span>
          <span class="nd-org"><span class="nd-dot" hidden></span><span class="nd-host"></span></span>
          <button class="nd-close" type="button" aria-label="Cerrar (Esc)">${Icons.svg("x")}</button>
        </header>
        <nav class="nd-tabs" role="tablist" aria-label="Secciones"></nav>
        <div class="nd-body">
          <div class="nd-pane" data-pane="objects" role="tabpanel">
            <div class="nd-search">${Icons.svg("search")}<input type="search" data-search="objects" autocomplete="off" spellcheck="false" placeholder="Objeto, API Name, prefijo (001) o Record Id" aria-label="Buscar objeto o registro"></div>
            <div class="nd-list" data-list="objects"></div>
            <div class="nd-ctx"></div>
            <div class="stack-btns">
              <button class="stack-btn" type="button" data-act="show-all">Show&nbsp;<u>a</u>ll data</button>
              <button class="stack-btn" type="button" data-act="api-names" aria-pressed="false">Show A<u>P</u>I Names</button>
              <button class="stack-btn" type="button" data-act="new"><u>N</u>ew&nbsp;<span class="new-label">record</span></button>
            </div>
          </div>
          <div class="nd-pane" data-pane="users" role="tabpanel" hidden>
            <div class="nd-search">${Icons.svg("search")}<input type="search" data-search="users" autocomplete="off" spellcheck="false" placeholder="Nombre, username o email" aria-label="Buscar usuarios"></div>
            <div class="nd-list" data-list="users"></div>
          </div>
          <div class="nd-pane" data-pane="shortcuts" role="tabpanel" hidden>
            <div class="nd-search">${Icons.svg("search")}<input type="search" data-search="shortcuts" autocomplete="off" spellcheck="false" placeholder="Buscar en Setup: flows, profiles, labels…" aria-label="Buscar páginas de Setup"></div>
            <div class="nd-list" data-list="shortcuts"></div>
          </div>
          <div class="nd-pane" data-pane="org" role="tabpanel" hidden></div>
        </div>
        <div class="nd-tools"><div class="icon-grid" role="toolbar" aria-label="Herramientas"></div></div>
        <footer class="nd-foot"><span class="nd-ver">v${EXT_VERSION}</span><span>[${SHORTCUT}]</span></footer>
      </section>`;
    (document.body || document.documentElement).append(root);

    const $ = (s) => shadow.querySelector(s);
    const tab = $(".tab");
    const tip = $(".tab-tip");
    const panel = $(".panel");
    const tabsEl = $(".nd-tabs");
    const ctxEl = $(".nd-ctx");
    const grid = $(".icon-grid");
    const btnShowAll = $('[data-act="show-all"]');
    const btnApi = $('[data-act="api-names"]');
    const btnNew = $('[data-act="new"]');
    const search = (k) => $(`[data-search="${k}"]`);
    const list = (k) => $(`[data-list="${k}"]`);
    $(".nd-host").textContent = session.apiHost;
    $(".nd-host").title = session.apiHost;

    let loc = {};
    let ctx = null; // respuesta de "context"
    let ctxKey = null;
    let ctxPromise = null;
    let currentTab = null;
    let available = new Set(TOOLBAR.map((t) => t.page).concat("show-all"));

    // ---------- Preferencias (storage) ----------
    function normalizeSettings(raw) {
      const s = raw && typeof raw === "object" ? raw : {};
      const toolbar = Object.fromEntries(TOOLBAR.map((t) => [t.id, typeof s.toolbar?.[t.id] === "boolean" ? s.toolbar[t.id] : t.def]));
      toolbar.options = true;
      return {
        popupTab: TABS.some((t) => t.id === s.popupTab) ? s.popupTab : "objects",
        apiVersion: /^\d{2,3}\.0$/.test(s.apiVersion || "") ? s.apiVersion : DEFAULT_API_VERSION,
        theme: ["light", "dark"].includes(s.theme) ? s.theme : "auto",
        toolbar,
      };
    }
    /** Modo claro / oscuro del panel: "auto" deja que decida prefers-color-scheme (lib/theme.css). */
    function applyTheme() {
      if (settings.theme === "auto") root.removeAttribute("data-theme");
      else root.setAttribute("data-theme", settings.theme);
    }
    async function readPrefs() {
      try {
        const v = await ext.storage.local.get([SETTINGS_KEY, ORGS_KEY]);
        settings = normalizeSettings(v[SETTINGS_KEY]);
        orgPref = (v[ORGS_KEY] || {})[orgId] || {};
      } catch {
        /* storage no disponible: valores por defecto */
      }
      applyTheme();
      setFavicon(orgPref);
      renderOrgDot();
      renderGrid();
      updateVersion();
    }
    ext.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !(changes[SETTINGS_KEY] || changes[ORGS_KEY])) return;
      readPrefs().then(() => {
        if (currentTab === "org" && !panel.hidden) renderOrgPrefs();
      });
    });

    function renderOrgDot() {
      const dot = $(".nd-dot");
      dot.hidden = !orgPref.color;
      if (orgPref.color) {
        dot.style.background = orgPref.color;
        dot.title = `Favicon de esta org${orgPref.label ? ` · ${orgPref.label}` : ""}`;
      }
    }

    function updateVersion() {
      const v = orgPref.apiVersion || settings.apiVersion || ctx?.apiVersion;
      $(".nd-ver").textContent = `v${EXT_VERSION}${v ? ` / API ${v}` : ""}`;
    }

    // ---------- Pestañas ----------
    TABS.forEach((t, i) => {
      const b = el("button", {
        class: "nd-tab",
        type: "button",
        role: "tab",
        id: `nd-tab-${t.id}`,
        "aria-selected": "false",
        "aria-controls": `nd-pane-${t.id}`,
        title: `${t.label} (Alt+${i + 1})`,
        "data-tab": t.id,
        onclick: () => selectTab(t.id, true),
      }, icon(t.icon), el("span", { text: t.label }));
      tabsEl.append(b);
      const pane = $(`[data-pane="${t.id}"]`);
      pane.id = `nd-pane-${t.id}`;
      pane.setAttribute("aria-labelledby", `nd-tab-${t.id}`);
    });
    tabsEl.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      const i = TABS.findIndex((t) => t.id === currentTab);
      const next = TABS[(i + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length];
      selectTab(next.id, false);
      shadow.getElementById(`nd-tab-${next.id}`).focus();
    });

    function selectTab(id, focusSearch) {
      currentTab = id;
      shadow.querySelectorAll(".nd-tab").forEach((b) => {
        const on = b.dataset.tab === id;
        b.setAttribute("aria-selected", String(on));
        b.tabIndex = on ? 0 : -1;
      });
      shadow.querySelectorAll(".nd-pane").forEach((p) => (p.hidden = p.dataset.pane !== id));
      if (id === "objects") {
        loadContext(true);
        ensureObjects();
        renderObjects();
      } else if (id === "users") {
        if (!usersState.loaded) searchUsers();
      } else if (id === "shortcuts") {
        renderShortcuts();
      } else if (id === "org") {
        loadOrg();
      }
      if (focusSearch) search(id)?.focus();
    }

    // ---------- Barra de herramientas ----------
    function renderGrid() {
      const items = TOOLBAR.filter((t) => settings.toolbar[t.id]);
      grid.style.setProperty("--cols", String(items.length <= 7 ? items.length : 4));
      grid.replaceChildren(
        ...items.map((t) => {
          const enabled = available.has(t.page);
          return el("button", {
            class: "icon-btn",
            type: "button",
            disabled: !enabled,
            "data-tip": enabled ? t.tip : `${t.tip} · no disponible`,
            "aria-label": t.tip,
            onclick: () => runTool(t),
          }, icon(t.icon), el("span", { class: "icon-label", text: t.label }));
        })
      );
    }
    renderGrid();
    send({ type: "pages" })
      .then((pages) => {
        available = new Set(pages);
        renderGrid();
      })
      .catch(() => {});

    function openPage(page, params = {}) {
      send({ type: "open", page, params: { host: HOST, ...params } }).catch(showErr);
      toggle(false);
    }

    function runTool(t) {
      const params = {};
      const s = ctx?.sobject;
      if (t.page === "query-editor" && s) {
        // Data Export ofrece la precarga de SOQL del objeto / registro / List View actual.
        params.object = s.name;
        if (s.tooling) params.tooling = "1";
        if (ctx.record?.id) params.recordId = ctx.record.id;
        if (loc.listView != null) params.listView = loc.listView;
      }
      if (t.page === "data-import" && s && !s.tooling) params.object = s.name;
      if (t.page === "schema" && s) {
        params.object = s.name;
        if (s.tooling) params.tooling = "1";
      }
      if (t.page === "rest-console" && s) {
        params.object = s.name;
        if (ctx.record?.id) params.id = ctx.record.id;
      }
      openPage(t.page, params);
    }

    // ======================= Objects =======================
    let objectsPromise = null;
    let objects = [];
    let objectsError = null;
    const objState = { active: 0, items: [], recordLookup: null };

    function ensureObjects() {
      if (!objectsPromise) {
        objectsError = null;
        objectsPromise = send({ type: "objects" })
          .then((r) => {
            objects = r.sobjects;
            renderObjects();
            return objects;
          })
          .catch((e) => {
            objectsPromise = null;
            objectsError = e;
            renderObjects();
          });
      }
      return objectsPromise;
    }

    const objUrls = (name) => {
      const base = `https://${lightningHost}/lightning/setup/ObjectManager/${encodeURIComponent(name)}`;
      return {
        details: `${base}/Details/view`,
        fields: `${base}/FieldsAndRelationships/view`,
        recordTypes: `${base}/RecordTypes/view`,
        listView: `https://${lightningHost}/lightning/o/${encodeURIComponent(name)}/list`,
      };
    };

    function matchObjects(q) {
      const nq = norm(q);
      const scored = [];
      for (const o of objects) {
        let score = -1;
        const name = o.name.toLowerCase();
        const label = norm(o.label);
        const plural = norm(o.labelPlural);
        if (o.keyPrefix && o.keyPrefix.toLowerCase() === nq) score = 100;
        else if (name === nq || label === nq) score = 90;
        else if (name.startsWith(nq) || label.startsWith(nq) || plural.startsWith(nq)) score = 70;
        else if (name.replace(/__c$/, "").includes(nq) || label.includes(nq) || plural.includes(nq)) score = 40;
        if (score >= 0) scored.push([score - name.length / 1000, o]);
      }
      return scored.sort((a, b) => b[0] - a[0]).slice(0, 8).map(([, o]) => o);
    }

    const debounce = (fn, ms) => {
      let t;
      return (...a) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...a), ms);
      };
    };

    const onObjectsInput = debounce(() => {
      objState.active = 0;
      renderObjects();
    }, 110);

    function renderObjects() {
      const q = search("objects").value.trim();
      const box = list("objects");
      const showCtx = !q;
      ctxEl.hidden = !showCtx;
      $(".stack-btns").hidden = !showCtx;
      if (!q) {
        box.replaceChildren();
        objState.items = [];
        return;
      }
      if (isId(q)) {
        renderRecordLookup(q, box);
        return;
      }
      if (!objects.length && objectsError) {
        objState.items = [];
        box.replaceChildren(errorNote(objectsError.message, () => {
          ensureObjects();
          renderObjects();
        }));
        return;
      }
      if (!objects.length) {
        box.replaceChildren(el("div", { class: "nd-note", text: "Cargando objetos…" }));
        return;
      }
      const found = matchObjects(q);
      objState.items = found.map((o) => ({ kind: "object", o }));
      if (!found.length) {
        box.replaceChildren(el("div", { class: "nd-note", text: "Ningún objeto coincide. Prueba con el API Name, la etiqueta o el prefijo de 3 caracteres." }));
        return;
      }
      box.replaceChildren(...found.map((o, i) => objectItem(o, i === objState.active)));
    }

    /** Error con botón para volver a intentarlo. */
    const errorNote = (message, retry) =>
      el("div", { class: "nd-note err" }, el("div", { text: message }), el("div", { class: "nd-actions" }, chip("refresh", "Reintentar", { onclick: retry })));

    function chip(iconName, label, opts = {}) {
      const attrs = { class: "nd-chip", title: opts.title || label };
      if (opts.href) {
        return el("a", { ...attrs, href: opts.href, target: opts.newTab ? "_blank" : null, rel: opts.newTab ? "noopener" : null }, icon(iconName), label);
      }
      return el("button", { ...attrs, type: "button", disabled: !!opts.disabled, onclick: opts.onclick, "aria-expanded": opts.expanded }, icon(iconName), label);
    }

    function objectItem(o, active) {
      const u = objUrls(o.name);
      return el("div", { class: `nd-item${active ? " active" : ""}` },
        el("div", { class: "nd-item-head" },
          el("span", { class: "nd-item-title", text: o.label }),
          el("span", { class: "nd-item-sub", text: o.name }),
          o.keyPrefix ? el("span", { class: "nd-pill", text: o.keyPrefix, title: "Prefijo de Id" }) : null),
        el("div", { class: "nd-actions" },
          chip("eye", "Show All Data", { title: "Show All Data del último registro modificado", onclick: () => showAllLatest(o), disabled: !o.queryable }),
          chip("list", "Fields", { href: u.fields, title: "Fields & Relationships (Object Manager)" }),
          chip("gear", "Object Manager", { href: u.details }),
          o.layoutable ? chip("tag", "Record Types", { href: u.recordTypes }) : null,
          o.layoutable ? chip("table", "List View", { href: u.listView }) : null,
          chip("exportData", "Export SOQL", { onclick: () => openPage("query-editor", { object: o.name, preload: "1" }), disabled: !o.queryable })));
    }

    async function showAllLatest(o) {
      const run = (soql) => send({ type: "api", path: `/query/?q=${encodeURIComponent(soql)}` });
      try {
        let res;
        try {
          res = await run(`SELECT Id FROM ${o.name} ORDER BY LastModifiedDate DESC LIMIT 1`);
        } catch {
          res = await run(`SELECT Id FROM ${o.name} LIMIT 1`);
        }
        const id = res.records?.[0]?.Id;
        if (!id) return toast(`${o.label}: no hay registros accesibles`, "error");
        openPage("show-all", { id });
      } catch (e) {
        showErr(e);
      }
    }

    function renderRecordLookup(id, box) {
      const cached = objState.recordLookup;
      if (cached?.id === id && cached.data) {
        const c = cached.data;
        const s = c.sobject;
        if (!s) {
          box.replaceChildren(el("div", { class: "nd-note err", text: `No se reconoce el prefijo "${id.slice(0, 3)}" en esta org.` }));
          objState.items = [];
          return;
        }
        const u = objUrls(s.name);
        const recId = c.record?.id || id;
        objState.items = [{ kind: "record", id: recId }];
        box.replaceChildren(
          el("div", { class: "nd-item active" },
            el("div", { class: "nd-item-head" },
              el("span", { class: "nd-item-title", text: c.record?.name || recId }),
              el("span", { class: "nd-item-sub", text: s.name })),
            c.record?.error ? el("div", { class: "nd-note err", text: c.record.error }) : el("div", { class: "nd-item-meta", text: recId }),
            el("div", { class: "nd-actions" },
              chip("eye", "Show All Data", { onclick: () => openPage("show-all", { id: recId }) }),
              s.tooling ? null : chip("external", "Abrir", { href: `https://${lightningHost}/lightning/r/${recId}/view`, title: "Abrir el registro en Salesforce" }),
              s.tooling ? null : chip("list", "Fields", { href: u.fields }),
              chip("exportData", "Export SOQL", { onclick: () => openPage("query-editor", { object: s.name, recordId: recId, preload: "1", ...(s.tooling ? { tooling: "1" } : {}) }) }),
              chip("copy", "Copiar Id", { onclick: () => copy(recId, "Id copiado") })))
        );
        return;
      }
      if (cached?.id !== id) {
        objState.recordLookup = { id, data: null };
        box.replaceChildren(el("div", { class: "nd-skel", style: "width:70%" }), el("div", { class: "nd-skel", style: "width:45%" }));
        send({ type: "context", recordId: id })
          .then((data) => {
            if (objState.recordLookup?.id !== id) return;
            objState.recordLookup.data = data;
            if (search("objects").value.trim() === id) renderObjects();
          })
          .catch((e) => {
            if (objState.recordLookup?.id !== id) return;
            objState.recordLookup = null;
            box.replaceChildren(el("div", { class: "nd-note err", text: e.message }));
          });
      }
    }

    function activateObjectItem() {
      const it = objState.items[objState.active];
      if (!it) return;
      if (it.kind === "record") openPage("show-all", { id: it.id });
      else location.assign(objUrls(it.o.name).details);
    }

    // ---------- Contexto de la página ----------
    function kv(dl, key, value, cls) {
      const dd = el("dd", { class: cls });
      if (value instanceof Node) dd.append(value);
      else dd.textContent = value ?? "—";
      if (typeof value === "string") dd.title = value;
      dl.append(el("dt", { text: key }), dd);
      return dd;
    }
    const link = (text, href) => el("a", { href, target: "_blank", rel: "noopener", text });

    function renderContext() {
      ctxEl.replaceChildren();
      const s = ctx?.sobject;
      if (!ctx) {
        for (const w of [70, 90, 55, 80]) ctxEl.append(el("div", { class: "nd-skel", style: `width:${w}%` }));
        return;
      }
      if (ctx.error) {
        ctxEl.append(errorNote(ctx.error, () => loadContext(true)));
        return;
      }
      if (!s) {
        ctxEl.append(el("div", { class: "nd-note", text: locKey(loc) !== "|"
          ? "No se reconoce el objeto de esta página. Usa el buscador para ir a cualquier objeto."
          : "Abre un registro, una lista o un objeto en Setup para ver su contexto, o busca arriba." }));
        return;
      }
      const dl = el("dl", { class: "kv" });
      kv(dl, "Name:", link(s.name, s.urls.details));
      const links = el("span", { class: "links" });
      links.append(link("Fields", s.urls.fields), link("Record Types", s.urls.recordTypes), s.urls.listView ? link("List View", s.urls.listView) : link("Object List", s.urls.objectList));
      kv(dl, "Links:", links, "links");
      kv(dl, "Label:", s.label);
      const r = ctx.record;
      kv(dl, "Id:", `${s.keyPrefix || "—"} / ${r?.id || "—"}`, "mono");
      kv(dl, "Doc:", s.tooling ? "Tooling" : s.custom ? "Custom" : "Standard");
      if (loc.listView != null && !r) kv(dl, "List View:", loc.listView || "(predeterminada)");
      if (r) {
        dl.append(el("div", { class: "sep" }));
        if (r.error) kv(dl, "Record:", r.error);
        else {
          kv(dl, "Name:", r.name ?? "—");
          kv(dl, "Created:", [fmtDate(r.createdDate), r.createdBy].filter(Boolean).join(" · ") || "—");
          kv(dl, "Edited:", [fmtDate(r.modifiedDate), r.modifiedBy].filter(Boolean).join(" · ") || "—");
        }
      }
      ctxEl.append(dl);
    }

    function updateButtons() {
      const s = ctx?.sobject;
      btnShowAll.disabled = !loc.recordId;
      btnNew.disabled = !s?.urls?.newRecord || !s.createable;
      $(".new-label").textContent = s?.label || "record";
      const on = ApiNames.isActive();
      btnApi.classList.toggle("active", on);
      btnApi.setAttribute("aria-pressed", String(on));
    }

    /** Contexto de la URL actual (cacheado por Id/objeto). Los errores sólo se conservan 15 s. */
    let ctxFailedAt = 0;
    function loadContext(force = false) {
      const current = parseLocation();
      const key = locKey(current);
      const failed = ctxFailedAt && (force || Date.now() - ctxFailedAt > 15_000);
      if (ctxPromise && key === ctxKey && !failed) return ctxPromise;
      ctxFailedAt = 0;
      loc = current;
      ctxKey = key;
      ctx = null;
      const { listView, ...query } = current;
      ctxPromise = send({ type: "context", ...query })
        .catch((e) => ({ error: e.message }))
        .then((res) => {
          if (ctxKey === key) {
            ctx = res;
            if (res.error) ctxFailedAt = Date.now();
            updateVersion();
            renderContext();
            updateButtons();
          }
          return res;
        });
      renderContext();
      updateButtons();
      return ctxPromise;
    }

    // ---------- Show API Names ----------
    const fieldCache = new Map();
    async function fieldsForCurrentPage() {
      const c = await loadContext();
      if (c?.error) throw new Error(c.error);
      const s = c?.sobject;
      if (!s) return null;
      const key = `${s.tooling ? "t" : "d"}:${s.name}`;
      if (!fieldCache.has(key)) {
        fieldCache.set(key, send({ type: "fields", sobject: s.name, tooling: s.tooling }).catch((e) => {
          fieldCache.delete(key);
          throw e;
        }));
      }
      return fieldCache.get(key);
    }

    function toggleApiNames() {
      if (ApiNames.isActive()) {
        ApiNames.disable();
        toast("API Names ocultos");
      } else {
        ApiNames.enable({ getFields: fieldsForCurrentPage, notify: (msg, kind) => toast(msg, kind) });
        toast("API Names activados · clic en uno para copiarlo");
      }
      updateButtons();
    }

    function act(name) {
      if (name === "show-all") {
        if (loc.recordId) openPage("show-all", { id: loc.recordId });
      } else if (name === "api-names") {
        toggleApiNames();
      } else if (name === "new") {
        const url = ctx?.sobject?.urls?.newRecord;
        if (url && ctx.sobject.createable) location.assign(url);
      }
    }
    shadow.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => act(b.dataset.act)));

    // ======================= Users =======================
    const usersState = { loaded: false, seq: 0, data: null, active: 0, open: new Map(), access: new Map() };

    const searchUsers = debounce(async () => {
      const q = search("users").value.trim();
      const seq = ++usersState.seq;
      const box = list("users");
      if (!usersState.data) box.replaceChildren(el("div", { class: "nd-skel", style: "width:80%" }), el("div", { class: "nd-skel", style: "width:60%" }));
      try {
        const data = await send({ type: "users", query: q });
        if (seq !== usersState.seq) return;
        usersState.loaded = true;
        usersState.data = data;
        usersState.active = 0;
        renderUsers();
      } catch (e) {
        if (seq !== usersState.seq) return;
        box.replaceChildren(el("div", { class: "nd-note err", text: e.message }));
      }
    }, 220);

    function userUrls(d, u) {
      const lh = d.lightningHost;
      const setup = (page, address) => `https://${lh}/lightning/setup/${page}/page?address=${encodeURIComponent(address)}`;
      return {
        loginAs: `https://${d.apiHost}/servlet/servlet.su?oid=${encodeURIComponent(d.orgId)}&suorgadminid=${encodeURIComponent(u.id)}&retURL=${encodeURIComponent("/lightning/setup/ManageUsers/home")}&targetURL=${encodeURIComponent("/lightning/page/home")}`,
        detail: setup("ManageUsers", `/${u.id}?noredirect=1&isUserEntityOverride=1`),
        profile: u.profileId ? setup("EnhancedProfiles", `/${u.profileId}`) : null,
        permSet: (id) => setup("PermSets", `/${id}`),
        permSetGroup: (id) => setup("PermSetGroups", `/${id}`),
      };
    }

    function renderUsers() {
      const d = usersState.data;
      const box = list("users");
      if (!d) return;
      if (!d.users.length) {
        box.replaceChildren(el("div", { class: "nd-note", text: "Ningún usuario coincide." }));
        return;
      }
      const q = search("users").value.trim();
      const items = d.users.map((u, i) => userItem(d, u, i === usersState.active));
      if (!q) items.unshift(el("div", { class: "nd-section", text: "Usuarios activos recientes" }));
      box.replaceChildren(...items);
    }

    function userItem(d, u, active) {
      const urls = userUrls(d, u);
      const self = u.id === d.currentUserId;
      const open = usersState.open.get(u.id) || null; // "ps" | "psg" | null
      const item = el("div", { class: `nd-item${active ? " active" : ""}`, "data-user": u.id },
        el("div", { class: "nd-item-head" },
          el("span", { class: "nd-item-title", text: u.name }),
          u.active ? null : el("span", { class: "nd-pill off", text: "Inactivo" }),
          self ? el("span", { class: "nd-pill", text: "Tú" }) : null),
        el("div", { class: "nd-item-sub", text: u.username, title: u.email ? `${u.username} · ${u.email}` : u.username }),
        el("div", { class: "nd-item-meta", text: [u.profileName, u.email].filter(Boolean).join(" · ") }),
        el("div", { class: "nd-actions" },
          chip("login", "Login As", {
            href: self || !u.active ? null : urls.loginAs,
            disabled: self || !u.active,
            title: self ? "No puedes iniciar sesión como tú mismo" : !u.active ? "Usuario inactivo" : "Iniciar sesión como este usuario (requiere permiso de administrador)",
          }),
          chip("user", "Detail", { href: urls.detail, title: "Detalle del usuario en Setup" }),
          chip("shield", "Profile", { href: urls.profile, disabled: !urls.profile, title: u.profileName ? `Perfil: ${u.profileName}` : "Perfil" }),
          chip("layers", "Perm Sets", { onclick: () => toggleAccess(u.id, "ps"), expanded: String(open === "ps"), title: "Permission Sets asignados" }),
          chip("users", "PS Groups", { onclick: () => toggleAccess(u.id, "psg"), expanded: String(open === "psg"), title: "Permission Set Groups asignados" })));
      if (open) item.append(accessBlock(urls, u.id, open));
      return item;
    }

    function accessBlock(urls, userId, kind) {
      const box = el("div", { class: "nd-sub" });
      const data = usersState.access.get(userId);
      if (!data) {
        box.append(el("div", { class: "nd-skel", style: "width:60%" }));
        return box;
      }
      if (data.error) {
        box.append(el("div", { class: "nd-note err", text: data.error }));
        return box;
      }
      const items = kind === "ps" ? data.permissionSets : data.groups;
      box.append(el("b", { text: kind === "ps" ? `Permission Sets (${items.length})` : `Permission Set Groups (${items.length})` }));
      if (!items.length) box.append(el("span", { class: "nd-note", text: "Sin asignaciones." }));
      for (const it of items) {
        box.append(el("a", { href: kind === "ps" ? urls.permSet(it.id) : urls.permSetGroup(it.id), title: it.name || it.label, text: it.label }));
      }
      return box;
    }

    function toggleAccess(userId, kind) {
      const open = usersState.open.get(userId);
      if (open === kind) usersState.open.delete(userId);
      else usersState.open.set(userId, kind);
      renderUsers();
      if (usersState.access.get(userId)?.error) usersState.access.delete(userId); // un error se reintenta al reabrir
      if (usersState.open.get(userId) && !usersState.access.has(userId)) {
        send({ type: "userAccess", userId })
          .then((data) => usersState.access.set(userId, data))
          .catch((e) => usersState.access.set(userId, { error: e.message }))
          .then(renderUsers);
      }
    }

    // ======================= Shortcuts =======================
    const shortcutState = { active: 0, items: [] };
    function renderShortcuts() {
      const q = norm(search("shortcuts").value.trim());
      const words = q.split(/\s+/).filter(Boolean);
      const found = SHORTCUTS.filter((s) => {
        const hay = norm(`${s.label} ${s.k}`);
        return words.every((w) => hay.includes(w));
      }).sort((a, b) => (q && norm(b.label).startsWith(q)) - (q && norm(a.label).startsWith(q)));
      shortcutState.items = found;
      shortcutState.active = Math.min(shortcutState.active, Math.max(0, found.length - 1));
      const box = list("shortcuts");
      if (!found.length) {
        box.replaceChildren(el("div", { class: "nd-note", text: "Ninguna página de Setup coincide." }));
        return;
      }
      box.replaceChildren(
        ...found.map((s, i) =>
          el("a", { class: `nd-shortcut${i === shortcutState.active && q ? " active" : ""}`, href: `https://${lightningHost}/lightning/setup/${s.path}` },
            el("span", { text: s.label }), icon("chevronRight")))
      );
    }

    // ======================= Org =======================
    let orgData = null;
    let orgPromise = null;
    function loadOrg(force = false) {
      const pane = $('[data-pane="org"]');
      if (!orgData) pane.replaceChildren(...[80, 60, 70, 50].map((w) => el("div", { class: "nd-skel", style: `width:${w}%` })));
      if (!orgPromise || force) {
        orgPromise = send({ type: "orgInfo" })
          .then((d) => {
            orgData = d;
            renderOrg();
            return d;
          })
          .catch((e) => {
            orgPromise = null;
            pane.replaceChildren(errorNote(e.message, () => loadOrg(true)));
          });
      } else if (orgData) renderOrg();
      return orgPromise;
    }

    function copy(text, msg) {
      Compat.writeClipboard(text, shadow).then((ok) =>
        ok ? toast(msg || "Copiado") : toast("El navegador no permitió copiar al portapapeles", "error"));
    }

    function renderOrg() {
      const d = orgData;
      const pane = $('[data-pane="org"]');
      if (!d) return;
      const dl = el("dl", { class: "kv" });
      kv(dl, "Org:", d.name || "—");
      const idDd = kv(dl, "Org ID:", d.orgId, "mono");
      idDd.append(el("button", { class: "nd-copy", type: "button", title: "Copiar Org ID", "aria-label": "Copiar Org ID", onclick: () => copy(d.orgId, "Org ID copiado") }, icon("copy")));
      kv(dl, "Instancia:", d.instance || "—", "mono");
      kv(dl, "Entorno:", el("span", { class: `nd-env ${d.environment}`, text: d.environmentLabel, title: d.organizationType }));
      kv(dl, "Dominio:", d.apiHost, "mono");

      const versionSel = el("select", { "aria-label": "Versión de API para esta org" });
      versionSel.append(el("option", { value: "", text: `Predeterminada (${settings.apiVersion})` }));
      const versions = d.versions.length ? d.versions : [settings.apiVersion];
      for (const v of versions) versionSel.append(el("option", { value: v, text: `v${v}` }));
      if (orgPref.apiVersion && !versions.includes(orgPref.apiVersion)) versionSel.append(el("option", { value: orgPref.apiVersion, text: `v${orgPref.apiVersion}` }));
      versionSel.value = orgPref.apiVersion || "";
      versionSel.addEventListener("change", () => {
        send({ type: "setOrgPrefs", apiVersion: versionSel.value || null })
          .then(() => toast(`API Version de esta org: ${versionSel.value || `predeterminada (${settings.apiVersion})`}`))
          .catch(showErr);
      });

      pane.replaceChildren(
        el("div", { class: "nd-ctx nd-org-card" }, dl),
        el("div", { class: "nd-field" }, el("label", { text: "API Version" }), versionSel),
        el("div", { class: "nd-field" }, el("span", { text: "Color de favicon para esta org" }), el("div", { class: "nd-org-prefs" })),
        el("div", { class: "nd-actions" },
          chip("gauge", "Org Limits", { onclick: () => openPage("limits") }),
          chip("building", "Company Information", { href: `https://${d.lightningHost}/lightning/setup/CompanyProfileInfo/home` }),
          chip("options", "Options", { onclick: () => openPage("options") }))
      );
      renderOrgPrefs();
    }

    function renderOrgPrefs() {
      const box = $(".nd-org-prefs");
      if (!box) return;
      const current = orgPref.color ? orgPref.color.toUpperCase() : null;
      const save = (patch) => send({ type: "setOrgPrefs", ...patch }).catch(showErr);
      const swatches = el("div", { class: "nd-swatches", role: "group", "aria-label": "Color de favicon" },
        el("button", { class: "nd-swatch none", type: "button", title: "Sin color (favicon original)", "aria-label": "Sin color", "aria-pressed": String(!current), onclick: () => save({ color: null }) }),
        ...FAVICON_PRESETS.map((p) =>
          el("button", {
            class: "nd-swatch",
            type: "button",
            style: `background:${p.color}`,
            title: `${p.name} · ${p.color}`,
            "aria-label": `${p.name} ${p.color}`,
            "aria-pressed": String(current === p.color),
            onclick: () => save({ color: p.color, ...(orgPref.label ? {} : { label: suggestLabel(p.name) }) }),
          })),
        el("label", { class: "nd-swatch custom", title: "Otro color…", "aria-pressed": String(!!current && !FAVICON_PRESETS.some((p) => p.color === current)) },
          (() => {
            const input = el("input", { type: "color", "aria-label": "Otro color" });
            input.value = current || "#0176d3";
            input.addEventListener("change", () => save({ color: input.value.toUpperCase() }));
            return input;
          })()));
      const label = el("input", { type: "text", maxlength: "3", placeholder: "PRD", value: orgPref.label || "", "aria-label": "Etiqueta del favicon (1-3 caracteres)" });
      label.addEventListener("change", () => save({ label: label.value.trim().toUpperCase() || null }));
      label.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") label.blur();
      });
      box.replaceChildren(swatches, el("div", { class: "nd-row" }, el("span", { class: "nd-note", text: "Etiqueta:" }), label, el("span", { class: "nd-note", text: "aparece dentro del favicon" })));
    }

    const suggestLabel = (name) => ({ "Producción": "PRD", UAT: "UAT", QA: "QA", Dev: "DEV" })[name] || null;

    // ======================= Toasts =======================
    let toastEl = null;
    let toastTimer = null;
    // Duración y filtro de toasts rutinarios: mismas preferencias que las páginas de Nodal.
    const toastPrefs = { duration: 3.5, hideRoutine: false };
    const readToastPrefs = (raw) => {
      const t = raw?.toast || {};
      const d = Number(t.duration);
      toastPrefs.duration = Number.isFinite(d) && d >= 1 && d <= 30 ? d : 3.5;
      toastPrefs.hideRoutine = t.hideRoutine === true;
    };
    ext.storage.local.get(NOTIFY_KEY).then((v) => readToastPrefs(v[NOTIFY_KEY]), () => {});
    ext.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[NOTIFY_KEY]) readToastPrefs(changes[NOTIFY_KEY].newValue);
    });
    function toast(message, kind = "success") {
      if (toastPrefs.hideRoutine && kind !== "error") return;
      toastEl?.remove();
      clearTimeout(toastTimer);
      toastEl = el("div", { class: `nd-toast${kind === "error" ? " err" : ""}`, role: "status" }, el("span", { class: "dot" }, icon(kind === "error" ? "x" : "check")), el("span", { text: message }));
      shadow.append(toastEl);
      toastTimer = setTimeout(() => toastEl?.remove(), Math.round((2400 * toastPrefs.duration) / 3.5));
    }
    const showErr = (e) => toast(e?.message || String(e), "error");

    // ======================= Abrir / cerrar =======================

    /** Script huérfano: ya no puede cargar theme.css ni hablar con el service worker. Se retira
     *  el panel para no mostrarlo roto; al recargar la pestaña entra la versión nueva. */
    function retire() {
      life.abort();
      clearInterval(hrefTimer);
      clearTimeout(toastTimer);
      faviconObserver?.disconnect();
      faviconObserver = null;
      ApiNames.disable();
      root.remove();
      togglePanel = () => {};
    }

    function toggle(force) {
      if (!alive()) return retire();
      const show = force ?? panel.hidden;
      panel.hidden = !show;
      tab.classList.toggle("on", show);
      tab.setAttribute("aria-expanded", String(show));
      if (show) selectTab(currentTab || settings.popupTab, true);
    }

    // ---------- Disparador: clic vs. arrastre vertical ----------
    const DRAG_THRESHOLD = 4;
    let tabFraction = 0.42;
    const clampTop = (px) => Math.min(window.innerHeight - 30, Math.max(30, px));
    function placeTab(fraction) {
      tabFraction = Math.min(1, Math.max(0, fraction));
      const top = Math.round(clampTop(tabFraction * window.innerHeight));
      tab.style.top = tip.style.top = `${top}px`;
    }
    ext.storage.local
      .get(TRIGGER_KEY)
      .then((v) => placeTab(typeof v[TRIGGER_KEY] === "number" ? v[TRIGGER_KEY] : tabFraction))
      .catch(() => placeTab(tabFraction));
    window.addEventListener("resize", () => placeTab(tabFraction), { signal: life.signal });
    const saveTab = () => ext.storage.local.set({ [TRIGGER_KEY]: Number(tabFraction.toFixed(4)) }).catch(() => {});

    let drag = null;
    tab.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      drag = { id: e.pointerId, startY: e.clientY, startTop: tab.getBoundingClientRect().top + tab.offsetHeight / 2, moved: false };
      tab.setPointerCapture(e.pointerId);
    });
    tab.addEventListener("pointermove", (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dy = e.clientY - drag.startY;
      if (!drag.moved && Math.abs(dy) < DRAG_THRESHOLD) return;
      if (!drag.moved) {
        drag.moved = true;
        tab.classList.add("dragging");
        tip.classList.add("off");
      }
      const top = Math.round(clampTop(drag.startTop + dy));
      tab.style.top = tip.style.top = `${top}px`;
      tabFraction = top / window.innerHeight;
    });
    const endDrag = (e, cancelled) => {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      tab.classList.remove("dragging");
      tip.classList.remove("off");
      if (moved) saveTab();
      else if (!cancelled) toggle();
    };
    tab.addEventListener("pointerup", (e) => endDrag(e, false));
    tab.addEventListener("pointercancel", (e) => endDrag(e, true));
    tab.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle();
      } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        // Alt+↑/↓ mueve la pestaña con el teclado.
        e.preventDefault();
        placeTab(tabFraction + (e.key === "ArrowUp" ? -0.04 : 0.04));
        saveTab();
      }
    });

    $(".nd-close").addEventListener("click", () => toggle(false));
    document.addEventListener("mousedown", (e) => {
      if (!panel.hidden && !e.composedPath().includes(root)) toggle(false);
    }, { signal: life.signal });

    // Las teclas escritas en el panel no deben activar los atajos de Salesforce.
    for (const type of ["keydown", "keypress", "keyup"]) shadow.addEventListener(type, (e) => e.stopPropagation());

    // ---------- Buscadores: escritura y teclado ----------
    search("objects").addEventListener("input", onObjectsInput);
    search("users").addEventListener("input", () => searchUsers());
    search("shortcuts").addEventListener("input", () => {
      shortcutState.active = 0;
      renderShortcuts();
    });
    for (const k of ["objects", "users", "shortcuts"]) {
      search(k).addEventListener("keydown", (e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Enter") return;
        const st = k === "objects" ? objState : k === "users" ? usersState : shortcutState;
        const n = k === "objects" ? objState.items.length : k === "users" ? usersState.data?.users.length || 0 : shortcutState.items.length;
        if (!n) return;
        e.preventDefault();
        if (e.key === "Enter") {
          if (k === "objects") activateObjectItem();
          else if (k === "users") {
            const u = usersState.data.users[usersState.active];
            if (u) location.assign(userUrls(usersState.data, u).detail);
          } else {
            const s = shortcutState.items[shortcutState.active];
            if (s) location.assign(`https://${lightningHost}/lightning/setup/${s.path}`);
          }
          return;
        }
        st.active = (st.active + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
        if (k === "objects") renderObjects();
        else if (k === "users") renderUsers();
        else renderShortcuts();
        list(k).querySelector(".active")?.scrollIntoView({ block: "nearest" });
      });
    }

    /**
     * ¿Se está escribiendo en un campo? Con el Shadow DOM cerrado, un listener de document sólo
     * ve el contenedor del panel: el campo real se consulta en shadow.activeElement.
     */
    const isTyping = (e) => {
      const first = e.composedPath()[0];
      const t = first === root ? shadow.activeElement : first;
      return t instanceof Element && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
    };

    document.addEventListener(
      "keydown",
      (e) => {
        // Ctrl+Alt+I (Ctrl+Option+I en macOS) alterna el panel; los navegadores no permiten
        // registrar Ctrl+Alt como comando de la extensión, por eso se escucha aquí.
        const combo = e.ctrlKey && e.altKey && !e.shiftKey && !e.metaKey;
        if (combo && e.code === "KeyI") {
          e.preventDefault();
          e.stopPropagation();
          toggle();
          return;
        }
        if (panel.hidden) return;
        if (e.key === "Escape") {
          toggle(false);
          return;
        }
        // Alt+1..4 cambia de pestaña (también mientras se escribe en un buscador).
        if (e.altKey && !e.ctrlKey && !e.metaKey && /^Digit[1-4]$/.test(e.code)) {
          e.preventDefault();
          e.stopPropagation();
          selectTab(TABS[Number(e.code.slice(5)) - 1].id, true);
          return;
        }
        if (e.ctrlKey || e.altKey || e.metaKey || isTyping(e)) return;
        if (currentTab !== "objects") return;
        const map = { a: "show-all", p: "api-names", n: "new" };
        const key = e.key.toLowerCase();
        if (map[key]) {
          e.preventDefault();
          e.stopPropagation();
          act(map[key]);
        }
      },
      { capture: true, signal: life.signal }
    );

    // Lightning es una SPA: si cambia la URL con el panel abierto, refrescar el contexto.
    let lastHref = location.href;
    const hrefTimer = setInterval(() => {
      if (!alive()) return retire();
      if (location.href === lastHref) return;
      lastHref = location.href;
      if (!panel.hidden && currentTab === "objects") loadContext();
    }, 700);

    togglePanel = toggle;
    readPrefs();
  }
})();
