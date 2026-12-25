// Nodal Studio · Show API Names
// Inyecta el API Name junto a la etiqueta de cada campo en Lightning Experience
// y Classic. Clic en un API Name lo copia. Se desactiva sin recargar la página.
//
// Estrategias (en orden):
//  1. Lightning: atributo data-target-selection-name="sfdc:RecordField.<Objeto>.<Campo>"
//     → el API Name exacto, sin depender de las etiquetas.
//  2. Etiquetas visibles (Lightning y Classic) emparejadas con el describe del objeto
//     actual, incluidas variantes de UI ("Account Owner" ↔ OwnerId).
// Recorre también shadow roots abiertos y observa cambios del DOM (SPA). Tras la primera
// pasada sólo revisa los nodos que cambian; un repaso completo cada 10 s cubre los componentes
// que crean su shadow root después de insertarse.
(() => {
  if (globalThis.NodalApiNames) return;

  const BADGE = "nodal-api-name";
  const DONE = "data-nodal-api";
  const EXACT_SEL = '[data-target-selection-name^="sfdc:RecordField."]';
  const FULL_SCAN_MS = 10_000;
  const MAX_QUEUE = 200; // con más nodos pendientes sale más barato un repaso completo
  const STYLE_ID = "nodal-api-names-style";
  const LABEL_SEL = ".test-id__field-label, .slds-form-element__label, td.labelCol, th.labelCol";
  const SKIP_SEL = `.${BADGE}, abbr, .assistiveText, .slds-assistive-text, lightning-helptext, .helpButton, .helpOrb, img, svg, script, style`;
  // La etiqueta vive dentro de la página de Salesforce: reset local (all: initial) y todo con
  // !important para que ni Lightning ni Classic cambien su aspecto.
  const CSS = `
    .${BADGE} {
      all: initial;
      display: inline-block; box-sizing: border-box; height: 16px; margin: 0 0 0 6px; padding: 0 4px;
      border: 1px solid #dddbda; border-radius: 4px; background: #ffffff; color: #0176d3;
      font: 600 10.5px/14px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      vertical-align: middle; white-space: nowrap; cursor: copy; user-select: none;
    }
    .${BADGE}:hover { background: #0176d3; color: #ffffff; border-color: #0176d3; }
    .${BADGE}.copied { background: #ebf7e6; border-color: #2e844a; color: #2e844a; }
    .${BADGE}.copied::before { content: "✓ "; }
  `.replace(/;/g, " !important;");

  let active = false;
  let opts = null;
  let observer = null;
  let timer = null;
  let interval = null;
  let running = false;
  let pending = false;
  let needFull = true;
  let lastIndex = null;
  let lastError = null;
  const queue = new Set();
  // Débiles: no retienen los componentes que Salesforce ya quitó de la página.
  let styledRoots = new WeakSet();
  let observedRoots = new WeakSet();

  // ---------- Utilidades ----------
  function* walkRoots(root) {
    yield root;
    if (root.shadowRoot) yield* walkRoots(root.shadowRoot);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node;
    while ((node = walker.nextNode())) if (node.shadowRoot) yield* walkRoots(node.shadowRoot);
  }

  function ensureStyle(root) {
    const target = root === document || root.nodeType === Node.DOCUMENT_NODE ? document.head || document.documentElement : root;
    if (styledRoots.has(target)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    target.append(style);
    styledRoots.add(target);
  }

  function labelText(el) {
    let text = "";
    for (const n of el.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) text += n.textContent;
      else if (n.nodeType === Node.ELEMENT_NODE && !n.matches(SKIP_SEL)) text += n.textContent;
    }
    return text.replace(/\s+/g, " ").replace(/^\*\s*/, "").replace(/\s*:$/, "").trim();
  }

  /** querySelectorAll que incluye al propio nodo. */
  function all(root, sel) {
    const out = [...root.querySelectorAll(sel)];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches(sel)) out.unshift(root);
    return out;
  }

  function swallow(e) {
    e.preventDefault();
    e.stopPropagation();
  }

  async function onBadgeClick(e) {
    swallow(e);
    const badge = e.currentTarget;
    const name = badge.dataset.api;
    if (await globalThis.NodalCompat.writeClipboard(name)) {
      badge.classList.add("copied");
      setTimeout(() => badge.classList.remove("copied"), 1200);
      opts?.notify?.(`API Name copiado: ${name}`, "success");
    } else {
      opts?.notify?.("No se pudo copiar al portapapeles", "error");
    }
  }

  function removeBadges(label) {
    label.querySelectorAll(`:scope > .${BADGE}`).forEach((b) => b.remove());
    label.removeAttribute(DONE);
  }

  function addBadges(label, names) {
    const value = names.join(",");
    if (label.getAttribute(DONE) === value && label.querySelector(`:scope > .${BADGE}`)) return;
    removeBadges(label);
    label.setAttribute(DONE, value);
    ensureStyle(label.getRootNode());
    for (const name of names) {
      const b = document.createElement("span");
      b.className = BADGE;
      b.dataset.api = name;
      b.textContent = name;
      b.title = `Copiar ${name}`;
      b.addEventListener("click", onBadgeClick, true);
      b.addEventListener("mousedown", swallow, true);
      label.append(b);
    }
  }

  /** Índice etiqueta (minúsculas) → API Names, con variantes que usa la interfaz. */
  function buildIndex(describe) {
    const map = new Map();
    const add = (label, name) => {
      if (!label) return;
      const k = label.trim().toLowerCase();
      const list = map.get(k) || [];
      if (!list.includes(name)) list.push(name);
      map.set(k, list);
    };
    for (const f of describe.fields) {
      add(f.label, f.name);
      if (f.type === "reference") {
        const base = f.label.replace(/\s+ID$/i, "");
        add(base, f.name);
        add(`${describe.label} ${base}`, f.name);
      }
    }
    return map;
  }

  let indexCache = { key: null, map: null };
  async function currentIndex() {
    try {
      const d = await opts.getFields();
      lastError = null;
      if (!d) return null;
      if (indexCache.key !== d.name) indexCache = { key: d.name, map: buildIndex(d) };
      return indexCache.map;
    } catch (e) {
      // Un solo aviso por error distinto: el repaso periódico lo volverá a intentar.
      if (lastError !== e.message) {
        lastError = e.message;
        opts?.notify?.(`API Names: ${e.message}`, "error");
      }
      return null;
    }
  }

  // ---------- Anotación ----------
  /** API Name exacto de Lightning para una etiqueta (null si no está en un campo de registro). */
  const exactName = (el) => el.getAttribute("data-target-selection-name").split(".").slice(2).join(".");

  function annotateExact(root) {
    for (const el of all(root, EXACT_SEL)) {
      const name = exactName(el);
      const label = el.querySelector(".test-id__field-label, .slds-form-element__label");
      if (name && label) addBadges(label, [name]);
    }
  }

  /** Etiquetas emparejadas con el describe. Se reevalúan siempre: Lightning reutiliza los nodos. */
  function annotateByLabel(root, index) {
    for (const label of all(root, LABEL_SEL)) {
      if (label.closest(EXACT_SEL) || label.parentElement?.closest(`[${DONE}]`)) continue;
      const names = index.get(labelText(label).toLowerCase());
      if (names) addBadges(label, names);
      else if (label.hasAttribute(DONE)) removeBadges(label);
    }
  }

  function observeRoot(root) {
    const isRoot = root === document || root instanceof ShadowRoot;
    if (!isRoot || observedRoots.has(root)) return;
    observedRoots.add(root);
    observer.observe(root === document ? document.documentElement : root, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["data-target-selection-name"],
    });
  }

  async function annotate() {
    timer = null;
    if (!active) return;
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      const full = needFull || queue.size > MAX_QUEUE;
      const start = full ? [document] : [...queue].filter((n) => n.isConnected);
      queue.clear();
      needFull = false;

      let roots = start.flatMap((n) => [...walkRoots(n)]);
      roots.forEach(observeRoot);
      roots.forEach(annotateExact);

      const index = await currentIndex();
      if (!active || !index) return;
      if (index !== lastIndex) {
        // Otro objeto: las etiquetas ya marcadas pueden corresponder a otros campos.
        if (lastIndex && !full) roots = [...walkRoots(document)];
        lastIndex = index;
      }
      roots.forEach((r) => annotateByLabel(r, index));
    } finally {
      running = false;
      if (pending && active) {
        pending = false;
        schedule();
      }
    }
  }

  /** Agrupa cambios en ventanas de 250 ms. No reinicia la espera: una página muy activa no la bloquea. */
  function schedule() {
    timer ??= setTimeout(annotate, 250);
  }

  function fullScan() {
    if (document.hidden) return;
    needFull = true;
    schedule();
  }

  const isOwnNode = (n) => n.nodeType === Node.ELEMENT_NODE && (n.classList.contains(BADGE) || n.id === STYLE_ID);

  function enqueue(node) {
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el || isOwnNode(el)) return false;
    // Un cambio dentro de un campo o de una etiqueta obliga a revisar el campo entero.
    queue.add(el.closest(EXACT_SEL) || el.closest(LABEL_SEL) || el);
    return true;
  }

  function onMutations(records) {
    let relevant = false;
    for (const r of records) {
      if (r.type === "childList") {
        for (const n of r.addedNodes) if (!isOwnNode(n)) relevant = enqueue(n) || relevant;
      } else relevant = enqueue(r.target) || relevant;
    }
    if (relevant) schedule();
  }
  // ---------- API pública ----------
  function enable(options) {
    if (active) return;
    active = true;
    opts = options;
    needFull = true;
    observer = new MutationObserver(onMutations);
    interval = setInterval(fullScan, FULL_SCAN_MS);
    annotate();
  }

  function disable() {
    if (!active) return;
    active = false;
    observer?.disconnect();
    observer = null;
    clearInterval(interval);
    clearTimeout(timer);
    timer = null;
    queue.clear();
    for (const root of walkRoots(document)) {
      root.querySelectorAll(`.${BADGE}`).forEach((b) => b.remove());
      root.querySelectorAll(`[${DONE}]`).forEach((el) => el.removeAttribute(DONE));
      root.querySelector(`#${STYLE_ID}`)?.remove();
    }
    styledRoots = new WeakSet();
    observedRoots = new WeakSet();
    lastIndex = null;
    lastError = null;
    indexCache = { key: null, map: null };
    opts = null;
  }

  globalThis.NodalApiNames = Object.freeze({ enable, disable, isActive: () => active, refresh: fullScan });
})();
