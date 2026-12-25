// Nodal Studio · Visor JSON con resaltado y nodos colapsables (sin innerHTML).

/**
 * @param {*} value valor a mostrar
 * @param {{expandDepth?: number}} options niveles abiertos inicialmente
 * @returns {HTMLElement}
 */
export function renderJson(value, { expandDepth = 2 } = {}) {
  const root = document.createElement("div");
  root.className = "json-viewer";
  root.append(renderNode(value, null, 0, true, expandDepth));
  return root;
}

/** Expande o colapsa todos los nodos de un visor. */
export function setAllExpanded(viewer, expanded) {
  viewer.querySelectorAll(".json-node").forEach((n) => setExpanded(n, expanded));
}

function span(cls, text) {
  const s = document.createElement("span");
  s.className = cls;
  s.textContent = text;
  return s;
}

function keyPart(key) {
  if (key == null) return [];
  return [span("json-key", JSON.stringify(String(key))), span("json-punct", ": ")];
}

function primitive(v) {
  if (v === null) return span("json-null", "null");
  if (typeof v === "string") return span("json-str", JSON.stringify(v));
  if (typeof v === "number") return span("json-num", String(v));
  if (typeof v === "boolean") return span("json-bool", String(v));
  return span("json-str", JSON.stringify(String(v)));
}

function setExpanded(node, expanded) {
  node.classList.toggle("collapsed", !expanded);
  const t = node.querySelector(":scope > .json-line > .json-toggle");
  if (t) {
    t.textContent = expanded ? "▾" : "▸";
    t.setAttribute("aria-expanded", String(expanded));
  }
}

function renderNode(value, key, depth, last, expandDepth) {
  const comma = last ? "" : ",";
  const isArr = Array.isArray(value);
  if (value === null || typeof value !== "object") {
    const line = document.createElement("div");
    line.className = "json-line";
    line.append(span("json-toggle-space", ""), ...keyPart(key), primitive(value), span("json-punct", comma));
    return line;
  }

  const entries = isArr ? value.map((v, i) => [i, v]) : Object.entries(value);
  const [open, close] = isArr ? ["[", "]"] : ["{", "}"];
  const node = document.createElement("div");
  node.className = "json-node";

  const head = document.createElement("div");
  head.className = "json-line";
  const toggle = span("json-toggle", "▾");
  toggle.setAttribute("role", "button");
  toggle.tabIndex = 0;
  const summary = span("json-summary", ` ${entries.length} ${isArr ? (entries.length === 1 ? "elemento" : "elementos") : entries.length === 1 ? "clave" : "claves"} ${close}${comma}`);
  head.append(toggle, ...keyPart(key), span("json-punct", open), summary);

  if (!entries.length) {
    toggle.textContent = "";
    toggle.className = "json-toggle-space";
    summary.textContent = `${close}${comma}`;
    summary.className = "json-punct";
    node.append(head);
    return node;
  }

  const children = document.createElement("div");
  children.className = "json-children";
  entries.forEach(([k, v], i) => children.append(renderNode(v, isArr ? null : k, depth + 1, i === entries.length - 1, expandDepth)));

  const tail = document.createElement("div");
  tail.className = "json-line json-tail";
  tail.append(span("json-toggle-space", ""), span("json-punct", close + comma));

  node.append(head, children, tail);
  const flip = () => setExpanded(node, node.classList.contains("collapsed"));
  toggle.addEventListener("click", flip);
  toggle.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      flip();
    }
  });
  setExpanded(node, depth < expandDepth);
  return node;
}
