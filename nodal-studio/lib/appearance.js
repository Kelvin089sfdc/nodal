// Nodal Studio · Apariencia: temas, escala de la interfaz y fuente del editor.
// Script clásico que comparten las páginas, el panel (content script) y los módulos
// (import "./appearance.js"). Deja en globalThis.NodalAppearance la lista de temas, la
// validación de lo guardado en nodal.settings y su aplicación a un elemento.
//
//   theme: "auto" (sigue al sistema: Tokyo Night / Tokyo Light) o el id de un tema de lib/themes.css.
//          "light" y "dark" son los valores de la versión 1.6: se leen como su tema equivalente.
//   scale: tamaño de la interfaz en %, de 75 a 150 (110 de forma predeterminada).
//   editorFont: id de EDITOR_FONTS. Solo se ve en los editores de Query y Apex (lib/editor-font.css).
(() => {
  const THEMES = Object.freeze([
    { id: "tokyo-night", label: "Tokyo Night", dark: true },
    { id: "dracula", label: "Dracula", dark: true },
    { id: "one-dark-pro", label: "One Dark Pro", dark: true },
    { id: "catppuccin-mocha", label: "Catppuccin Mocha", dark: true },
    { id: "github-dark", label: "GitHub Dark", dark: true },
    { id: "monokai-pro", label: "Monokai Pro", dark: true },
    { id: "tokyo-light", label: "Tokyo Light", dark: false },
    { id: "github-light", label: "GitHub Light", dark: false },
    { id: "catppuccin-latte", label: "Catppuccin Latte", dark: false },
  ]);
  const LEGACY = { light: "tokyo-light", dark: "tokyo-night" };
  const EDITOR_FONTS = Object.freeze([
    { id: "jetbrains-mono", label: "JetBrains Mono" },
    { id: "fira-code", label: "Fira Code" },
    { id: "cascadia-code", label: "Cascadia Code" },
    { id: "system", label: "Monoespaciada del sistema" },
  ]);
  const SCALE = Object.freeze({ min: 75, max: 150, step: 5, default: 110 });

  function normalizeTheme(value) {
    const id = Object.hasOwn(LEGACY, value) ? LEGACY[value] : value;
    return THEMES.some((t) => t.id === id) ? id : "auto";
  }

  function normalizeScale(value) {
    const n = typeof value === "number" && Number.isFinite(value) ? value : SCALE.default;
    return Math.min(SCALE.max, Math.max(SCALE.min, Math.round(n / SCALE.step) * SCALE.step));
  }

  const normalizeEditorFont = (value) => (EDITOR_FONTS.some((f) => f.id === value) ? value : EDITOR_FONTS[0].id);

  const systemDark = globalThis.matchMedia?.("(prefers-color-scheme: dark)");

  /** Tema que se ve: "auto" se resuelve con la preferencia del sistema. */
  const resolveTheme = (theme) => (theme === "auto" ? LEGACY[systemDark?.matches ? "dark" : "light"] : theme);

  /** Fija el tema y la escala en <html> o en el host del Shadow DOM (los leen themes.css y theme.css). */
  function apply(el, { theme, scale }) {
    el.setAttribute("data-theme", resolveTheme(normalizeTheme(theme)));
    el.style.setProperty("--zoom", String(normalizeScale(scale) / 100));
  }

  /** Avisa cuando el sistema pasa de claro a oscuro o al revés. */
  const onSystemChange = (cb, options) => systemDark?.addEventListener("change", cb, options);

  globalThis.NodalAppearance = Object.freeze({ THEMES, EDITOR_FONTS, SCALE, normalizeTheme, normalizeEditorFont, normalizeScale, apply, onSystemChange });
})();
