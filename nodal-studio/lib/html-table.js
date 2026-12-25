// Nodal Studio · Archivos ".xls" que son una tabla HTML: es lo que descarga Salesforce al exportar un
// informe como Excel. Cada tabla con datos es una hoja; todos los valores son texto, así que
// siguen las opciones Fechas y Decimales de Data Import.
import { MarkupScanner, decodeEntities } from "./markup.js";
import { denseRow } from "./spreadsheet.js";

async function readText(blob) {
  const bytes = await blob.arrayBuffer();
  const intro = new TextDecoder("windows-1252").decode(bytes.slice(0, 4096));
  const declared = /charset\s*=\s*["']?([\w-]+)/i.exec(intro)?.[1];
  for (const encoding of [declared, "utf-8"]) {
    if (!encoding) continue;
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      /* codificación desconocida o que no corresponde al contenido: se prueba la siguiente */
    }
  }
  return new TextDecoder("windows-1252").decode(bytes);
}

export async function openHtml(blob) {
  const tables = [];
  let rows = null;
  let row = null;
  let cell = null;
  let span = 1;
  const endCell = () => {
    if (cell === null) return;
    row.push(cell.replace(/[ \t\r\n\u00a0]+/g, " ").replace(/ ?\u0001 ?/g, "\n").trim());
    for (let k = 1; k < span; k++) row.push("");
    cell = null;
  };
  const endRow = () => {
    endCell();
    const dense = row && denseRow(row);
    if (dense) rows.push(dense);
    row = null;
  };
  const scanner = new MarkupScanner({
    open(tag, raw) {
      const name = tag.toLowerCase();
      if (name === "table") {
        if (rows) endRow();
        tables.push((rows = []));
      } else if (!rows) return;
      else if (name === "tr") {
        endRow();
        row = [];
      } else if (name === "td" || name === "th") {
        endCell();
        row ||= [];
        cell = "";
        span = Math.min(100, Math.max(1, Number(/colspan\s*=\s*["']?(\d+)/i.exec(raw)?.[1]) || 1));
      } else if (name === "br" && cell !== null) cell += "\u0001";
    },
    close(tag) {
      const name = tag.toLowerCase();
      if (!rows) return;
      if (name === "td" || name === "th") endCell();
      else if (name === "tr") endRow();
      else if (name === "table") {
        endRow();
        rows = null;
      }
    },
    text(s, plain) {
      if (cell !== null) cell += plain ? s : decodeEntities(s);
    },
  });
  scanner.push(await readText(blob));
  if (rows) endRow();
  const found = tables.filter((t) => t.length);
  return {
    sheets: found.map((_, i) => ({ name: `Tabla ${i + 1}`, hidden: false })),
    async read(k, onRow) {
      found[k].forEach((r) => onRow([...r]));
      return 0;
    },
  };
}
