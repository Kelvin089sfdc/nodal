// Nodal Studio · Lector de XML y HTML por trozos, sin DOM (en un worker no hay DOMParser).
// Avisa de cada etiqueta y de cada texto según llegan: una hoja de cientos de MB no se
// guarda entera en memoria.

const TAG = /<([^\s/>"'<]+)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const LATIN = "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(" ");
LATIN.forEach((name, i) => (NAMED[name] ??= String.fromCharCode(160 + i)));

/** Sustituye las entidades (&amp;, &#241;, &#xF1;, &ntilde;…) por su carácter. */
export function decodeEntities(s) {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
    if (e[0] !== "#") return NAMED[e] ?? all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

const attrs = new Map();
/** Valor de un atributo (con o sin prefijo de espacio de nombres) o null. */
export function attr(raw, name) {
  let re = attrs.get(name);
  if (!re) attrs.set(name, (re = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)));
  const m = re.exec(raw);
  return m ? decodeEntities(m[1] ?? m[2]) : null;
}

/**
 * open(nombre, atributos) · close(nombre) · text(texto sin descodificar, esCDATA).
 * Los nombres llegan sin prefijo ("x:row" → "row"). Una etiqueta <a/> avisa de open y close.
 */
export class MarkupScanner {
  constructor({ open, close, text }) {
    Object.assign(this, { open, close, text });
    this.buf = "";
  }

  push(chunk) {
    const b = this.buf + chunk;
    let i = 0;
    for (;;) {
      const lt = b.indexOf("<", i);
      if (lt < 0 || lt + 1 >= b.length) break;
      if (lt > i) {
        this.text(b.slice(i, lt), false);
        i = lt;
      }
      const c = b[lt + 1];
      if (c === "/") {
        const gt = b.indexOf(">", lt);
        if (gt < 0) break;
        this.close(this._name(b.slice(lt + 2, gt).trim()));
        i = gt + 1;
      } else if (c === "!" || c === "?") {
        if (b.length < lt + 9 && !b.includes(">", lt)) break; // aún no se sabe qué es
        const cdata = b.startsWith("<![CDATA[", lt);
        const end = cdata ? "]]>" : b.startsWith("<!--", lt) ? "-->" : c === "?" ? "?>" : ">";
        const at = b.indexOf(end, lt + 2);
        if (at < 0) break;
        if (cdata) this.text(b.slice(lt + 9, at), true);
        i = at + end.length;
      } else if (!/[A-Za-z_]/.test(c)) {
        this.text("<", true); // un "<" suelto dentro de un texto HTML
        i = lt + 1;
      } else {
        TAG.lastIndex = lt;
        const m = TAG.exec(b);
        if (!m) break; // la etiqueta sigue en el próximo trozo
        const name = this._name(m[1]);
        this.open(name, m[2]);
        if (m[2].endsWith("/")) this.close(name);
        i = TAG.lastIndex;
      }
    }
    this.buf = b.slice(i);
  }

  _name(s) {
    const k = s.indexOf(":");
    return k < 0 ? s : s.slice(k + 1);
  }
}
