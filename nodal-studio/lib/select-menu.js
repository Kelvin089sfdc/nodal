// Nodal Studio · Menú desplegable estilizado sobre un <select> nativo.
// El <select> queda oculto pero sigue siendo la fuente de verdad (value, disabled,
// hidden, opciones y evento "change"), así que la lógica que lo usa no cambia.
// La lista es un elemento fijo colgado del <body> (o del <dialog> que contenga el control),
// con posición calculada: no la recorta ningún contenedor y funciona en cualquier navegador.
import { pageZoom } from "./ui.js";

let seq = 0;

const icons = () => globalThis.NodalIcons;

/** Marca el último menú visible de un grupo: es el que lleva las esquinas derechas redondeadas. */
function markLast(group) {
  const triggers = [...(group?.children || [])].filter((el) => el.classList.contains("sm-trigger"));
  const last = triggers.filter((el) => !el.hidden).pop();
  for (const el of triggers) el.classList.toggle("is-last", el === last);
}

/** Sustituye visualmente `select` por un botón + lista. Devuelve { trigger, list, sync }. */
export function enhanceSelect(select) {
  if (select._menu) return select._menu;
  const id = `sm-list-${++seq}`;
  const name = select.getAttribute("aria-label") || "";

  const label = Object.assign(document.createElement("span"), { className: "sm-label" });
  const chev = Object.assign(document.createElement("span"), { className: "sm-chev" });
  chev.dataset.icon = "chevronDown";
  const trigger = Object.assign(document.createElement("button"), { type: "button", className: "sm-trigger" });
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", id);
  if (select.title || name) trigger.title = select.title || name;
  trigger.append(label, chev);

  const list = Object.assign(document.createElement("div"), { id, className: "sm-list" });
  list.setAttribute("role", "listbox");
  if (name) list.setAttribute("aria-label", name);
  list.hidden = true;

  select.classList.add("sm-native");
  select.tabIndex = -1;
  select.after(trigger);
  (select.closest("dialog") || document.body).append(list);
  icons()?.hydrate(trigger);

  const options = () => [...list.querySelectorAll(".sm-option")];
  const isOpen = () => !list.hidden;
  const onOutside = (e) => {
    if (!list.contains(e.target) && !trigger.contains(e.target)) close();
  };

  function open() {
    if (isOpen() || trigger.disabled) return;
    render();
    list.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    place();
    const opts = options();
    (opts.find((o) => o.getAttribute("aria-selected") === "true") || opts[0])?.focus({ preventScroll: true });
    addEventListener("scroll", onScroll, true);
    addEventListener("resize", onResize);
    addEventListener("blur", close);
    document.addEventListener("pointerdown", onOutside, true);
  }

  function close() {
    if (!isOpen()) return;
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    removeEventListener("scroll", onScroll, true);
    removeEventListener("resize", onResize);
    removeEventListener("blur", close);
    document.removeEventListener("pointerdown", onOutside, true);
  }

  function sync() {
    const opt = select.selectedOptions[0];
    label.textContent = opt ? opt.textContent : "";
    trigger.setAttribute("aria-label", name && opt ? `${name}: ${opt.textContent}` : name);
    trigger.disabled = select.disabled;
    trigger.hidden = select.hidden;
    if (trigger.disabled || trigger.hidden) close();
    markLast(trigger.parentElement);
  }

  function render() {
    list.replaceChildren(...[...select.options].map((o) => {
      const el = Object.assign(document.createElement("div"), { className: "sm-option", tabIndex: -1 });
      el.setAttribute("role", "option");
      el.setAttribute("aria-selected", String(o.selected));
      el.dataset.value = o.value;
      const check = Object.assign(document.createElement("span"), { className: "sm-check" });
      check.dataset.icon = "check";
      el.append(check, Object.assign(document.createElement("span"), { className: "sm-opt-text", textContent: o.textContent }));
      return el;
    }));
    icons()?.hydrate(list);
  }

  /** Bajo el botón (o encima si no cabe), alineado a su borde izquierdo y dentro de la ventana. */
  function place() {
    const zoom = pageZoom();
    const box = trigger.getBoundingClientRect();
    if (box.bottom < 0 || box.top > innerHeight) return close();
    const r = { left: box.left / zoom, right: box.right / zoom, top: box.top / zoom, bottom: box.bottom / zoom };
    list.style.minWidth = `${Math.round(r.right - r.left)}px`;
    const w = list.offsetWidth;
    const hgt = list.offsetHeight;
    let left = r.left;
    if (left + w > innerWidth / zoom - 8) left = Math.max(8, r.right - w);
    let top = r.bottom + 4;
    if (top + hgt > innerHeight / zoom - 8 && r.top - 4 - hgt > 8) top = r.top - 4 - hgt;
    list.style.left = `${Math.round(left)}px`;
    list.style.top = `${Math.round(top)}px`;
  }

  // Primero se cierra y se devuelve el foco; después se avisa del cambio (la copia que
  // lanza "change" necesita el documento con foco y puede usar un textarea temporal).
  function choose(value) {
    close();
    trigger.focus();
    if (select.value !== value) {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  const onScroll = (e) => { if (!list.contains(e.target)) place(); };
  const onResize = () => place();

  trigger.addEventListener("click", () => (isOpen() ? close() : open()));

  list.addEventListener("click", (e) => {
    const opt = e.target.closest(".sm-option");
    if (opt) choose(opt.dataset.value);
  });
  list.addEventListener("pointermove", (e) => {
    const opt = e.target.closest(".sm-option");
    if (opt && document.activeElement !== opt) opt.focus({ preventScroll: true });
  });
  list.addEventListener("keydown", (e) => {
    const opts = options();
    const i = opts.indexOf(document.activeElement);
    const go = (n) => opts[Math.max(0, Math.min(opts.length - 1, n))]?.focus();
    switch (e.key) {
      case "ArrowDown": go(i + 1); break;
      case "ArrowUp": go(i - 1); break;
      case "Home": go(0); break;
      case "End": go(opts.length - 1); break;
      case "Enter":
      case " ":
        if (i >= 0) choose(opts[i].dataset.value);
        break;
      case "Escape":
      case "Tab":
        close();
        trigger.focus();
        break;
      default: return;
    }
    e.preventDefault();
  });
  trigger.addEventListener("keydown", (e) => {
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !trigger.disabled && !isOpen()) {
      e.preventDefault();
      open();
    }
  });

  // Cambios hechos por código sobre el <select>: atributos, opciones y value.
  new MutationObserver(sync).observe(select, { attributes: true, attributeFilter: ["disabled", "hidden"], childList: true, subtree: true });
  const valueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  Object.defineProperty(select, "value", {
    configurable: true,
    get() { return valueDesc.get.call(this); },
    set(v) { valueDesc.set.call(this, v); sync(); },
  });
  select.addEventListener("change", sync);

  sync();
  select._menu = { trigger, list, sync };
  return select._menu;
}
