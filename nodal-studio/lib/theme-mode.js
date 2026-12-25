// Nodal Studio · Tema, escala y fuente del editor en las páginas de la extensión.
// Script clásico que se carga en <head>, después de appearance.js y antes del primer pintado.
// Fija en <html>:
//   data-theme    tema elegido en Options › Apariencia (lib/themes.css)
//   --zoom        escala de la interfaz (lib/theme.css la aplica con la propiedad zoom)
//   data-editor-font  fuente de los editores de Query y Apex (lib/editor-font.css)
//   data-narrow   puntos de corte que ya no caben: @media mide la ventana sin contar la escala
// Las preferencias viven en chrome.storage.local (nodal.settings); se replican en localStorage
// para poder aplicarlas de forma síncrona, sin parpadeo, al abrir la página.
(() => {
  const SETTINGS_KEY = "nodal.settings";
  const THEME_CACHE = "nodal.theme";
  const SCALE_CACHE = "nodal.scale";
  const FONT_CACHE = "nodal.editorFont";
  const BREAKPOINTS = [760, 820, 900, 1000, 1100, 1365, 1420];
  const { apply, normalizeTheme, normalizeScale, normalizeEditorFont, onSystemChange } = globalThis.NodalAppearance;
  const root = document.documentElement;
  let current = {};

  function fit() {
    const width = (innerWidth * 100) / current.scale;
    root.setAttribute("data-narrow", BREAKPOINTS.filter((b) => width <= b).join(" "));
  }

  function use(settings) {
    current = { theme: normalizeTheme(settings?.theme), scale: normalizeScale(settings?.scale), editorFont: normalizeEditorFont(settings?.editorFont) };
    apply(root, current);
    root.setAttribute("data-editor-font", current.editorFont);
    fit();
  }

  function useStored(settings) {
    use(settings);
    try {
      localStorage.setItem(THEME_CACHE, current.theme);
      localStorage.setItem(SCALE_CACHE, String(current.scale));
      localStorage.setItem(FONT_CACHE, current.editorFont);
    } catch {
      /* almacenamiento local no disponible */
    }
  }

  try {
    use({
      theme: localStorage.getItem(THEME_CACHE),
      scale: Number(localStorage.getItem(SCALE_CACHE)) || undefined,
      editorFont: localStorage.getItem(FONT_CACHE),
    });
  } catch {
    use(); // sin caché: se corrige al leer chrome.storage
  }
  window.addEventListener("resize", fit);
  onSystemChange(() => use(current));

  // Va antes que browser-compat.js para no retrasar el primer pintado: elige aquí la API.
  const api = globalThis.browser?.storage?.local ? globalThis.browser : globalThis.chrome;
  if (!api?.storage?.local) return;
  api.storage.local.get(SETTINGS_KEY).then((v) => useStored(v[SETTINGS_KEY]), () => {});
  api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[SETTINGS_KEY]) useStored(changes[SETTINGS_KEY].newValue);
  });
})();
