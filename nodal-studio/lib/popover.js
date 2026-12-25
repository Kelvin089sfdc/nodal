// Nodal Studio · Panel flotante anclado a un botón (Popover API: se cierra con Esc o al pulsar fuera).
import { h, pageZoom } from "./ui.js";

export function bindPopover(button, title, content) {
  const panel = h("div", { class: "pop", popover: "auto", role: "dialog", "aria-label": title }, h("b", { class: "pop-title" }, title), content);
  document.body.append(panel);
  globalThis.NodalIcons.hydrate(panel);
  button.popoverTargetElement = panel;
  panel.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open") return;
    const r = button.getBoundingClientRect();
    const zoom = pageZoom();
    panel.style.top = `${Math.round(r.bottom / zoom + 4)}px`;
    panel.style.right = `${Math.max(8, Math.round((visualViewport.width - r.right) / zoom))}px`;
    panel.style.maxHeight = `${Math.max(160, Math.round((innerHeight - r.bottom) / zoom - 12))}px`;
  });
  panel.addEventListener("toggle", (e) => {
    button.classList.toggle("is-open", e.newState === "open");
    if (e.newState === "open") panel.querySelector("input, select, button")?.focus();
  });
  // Esc cierra sólo el panel: no debe llegar a la página, donde detiene la consulta en curso.
  panel.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    panel.hidePopover();
    button.focus();
  });
  // El panel no sigue al botón al desplazar la página: se cierra.
  window.addEventListener("scroll", (e) => panel.matches(":popover-open") && !panel.contains(e.target) && panel.hidePopover(), { capture: true, passive: true });
  window.addEventListener("resize", () => panel.matches(":popover-open") && panel.hidePopover());
  return panel;
}
