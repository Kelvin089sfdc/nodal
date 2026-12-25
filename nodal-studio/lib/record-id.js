// Nodal Studio · Ids de registro de Salesforce (sin dependencias: también lo usan los workers).

export const ID_RE = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
export const isRecordId = (v) => typeof v === "string" && ID_RE.test(v) && /\d/.test(v);

/** Convierte un Id de 15 caracteres a su forma de 18 (sensible a mayúsculas → insensible). */
export function toId18(id) {
  if (typeof id !== "string" || id.length !== 15) return id;
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
  let suffix = "";
  for (let block = 0; block < 3; block++) {
    let flags = 0;
    for (let i = 0; i < 5; i++) {
      const c = id.charAt(block * 5 + i);
      if (c >= "A" && c <= "Z") flags += 1 << i;
    }
    suffix += chars.charAt(flags);
  }
  return id + suffix;
}
