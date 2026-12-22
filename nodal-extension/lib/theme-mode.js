// Nodal · Modo claro / oscuro de las páginas de la extensión.
// Script clásico que se carga en <head> (antes del primer pintado) para fijar
// <html data-theme="light|dark"> según Options › Panel › Apariencia.
//   "auto" (predeterminado): sin atributo → lo decide prefers-color-scheme en theme.css.
// La preferencia vive en chrome.storage.local (nodal.settings.theme); se replica en
// localStorage para poder aplicarla de forma síncrona sin parpadeo al abrir la página.
(() => {
  const SETTINGS_KEY = "nodal.settings";
  const CACHE_KEY = "nodal.theme";
  const MODES = ["auto", "light", "dark"];
  const root = document.documentElement;

  function apply(mode) {
    if (!MODES.includes(mode)) mode = "auto";
    if (mode === "auto") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", mode);
    try {
      localStorage.setItem(CACHE_KEY, mode);
    } catch {
      /* almacenamiento local no disponible */
    }
  }

  try {
    apply(localStorage.getItem(CACHE_KEY) || "auto");
  } catch {
    /* sin caché: se aplica al leer chrome.storage */
  }

  // Va antes que browser-compat.js para no retrasar el primer pintado: elige aquí la API.
  const api = globalThis.browser?.storage?.local ? globalThis.browser : globalThis.chrome;
  if (!api?.storage?.local) return;
  api.storage.local.get(SETTINGS_KEY).then((v) => apply(v[SETTINGS_KEY]?.theme), () => {});
  api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[SETTINGS_KEY]) apply(changes[SETTINGS_KEY].newValue?.theme);
  });
})();
