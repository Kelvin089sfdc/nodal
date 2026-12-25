// Nodal Studio · Sonido de los avisos: tonos generados con Web Audio y, si se quiere, un archivo propio.
//
// Options guarda los ajustes predeterminados. La campana de Data Export y Jobs los cambia solo para la
// página abierta (setPageSound), sin tocar lo guardado.
//
//   nodal.sound      → { enabled, tone, errorTone, volume }   (hasta la 1.4.0 era sólo true o false)
//   nodal.sound.file → { name, data }              audio propio en base64, máximo 500 KB
import { readValue, setValues, updateValue } from "./storage-safe.js";

const Compat = globalThis.NodalCompat;
const SOUND_KEY = "nodal.sound";
const FILE_KEY = "nodal.sound.file";
export const CUSTOM_TONE = "custom";
export const SAME_TONE = "same"; // errorTone: el tono principal en su versión para errores
const MAX_FILE = 500 * 1024;
export const MAX_SECONDS = 10; // un archivo más largo se corta aquí
const PEAK = 0.4;

/** Nota: { f: Hz, to: Hz final, at: inicio, d: duración, type, g: volumen relativo }. */
const bell = (f, at) => [[1, 0.6, 1.3], [2.01, 0.3, 0.8], [3.02, 0.15, 0.5], [4.7, 0.07, 0.3]].map(([m, g, d]) => ({ f: f * m, at, d, g }));

/** Tonos integrados. Cada uno tiene una versión para el éxito y otra, más grave o descendente, para el error. */
export const TONES = [
  { id: "chime", label: "Chime suave", ok: [{ f: 659.25, d: 0.34 }, { f: 987.77, at: 0.15, d: 0.34 }], error: [{ f: 587.33, d: 0.34 }, { f: 392, at: 0.15, d: 0.34 }] },
  { id: "crystal", label: "Campana cristalina", ok: bell(1046.5, 0), error: [...bell(622.25, 0), ...bell(466.16, 0.22)] },
  { id: "double", label: "Doble pulso", ok: [{ f: 880, d: 0.12, type: "triangle" }, { f: 880, at: 0.17, d: 0.14, type: "triangle" }], error: [{ f: 311.13, d: 0.16, type: "triangle" }, { f: 311.13, at: 0.22, d: 0.2, type: "triangle" }] },
  { id: "pop", label: "Pop minimalista", ok: [{ f: 380, to: 920, d: 0.11 }], error: [{ f: 520, to: 190, d: 0.17 }] },
  { id: "chord", label: "Acorde sutil", ok: [{ f: 523.25, d: 0.8, g: 0.34 }, { f: 659.25, at: 0.03, d: 0.8, g: 0.3 }, { f: 783.99, at: 0.06, d: 0.8, g: 0.28 }], error: [{ f: 220, d: 0.8, g: 0.4 }, { f: 261.63, at: 0.03, d: 0.8, g: 0.3 }, { f: 311.13, at: 0.06, d: 0.8, g: 0.28 }] },
  { id: "drop", label: "Gota limpia", ok: [{ f: 600, to: 1500, d: 0.1 }, { f: 900, to: 1900, at: 0.12, d: 0.09, g: 0.55 }], error: [{ f: 900, to: 380, d: 0.16 }, { f: 600, to: 260, at: 0.18, d: 0.18, g: 0.7 }] },
  { id: "classic", label: "Notificación clásica", ok: [{ f: 523.25, d: 0.22, type: "triangle" }, { f: 659.25, at: 0.11, d: 0.22, type: "triangle" }, { f: 783.99, at: 0.22, d: 0.4, type: "triangle" }], error: [{ f: 392, d: 0.22, type: "triangle" }, { f: 311.13, at: 0.13, d: 0.22, type: "triangle" }, { f: 261.63, at: 0.26, d: 0.42, type: "triangle" }] },
];

/** Mezcla lo guardado con los valores por defecto. Admite el formato anterior (true o false). */
export function normalizeSound(raw) {
  const r = raw && typeof raw === "object" ? raw : { enabled: raw };
  const volume = Number(r.volume ?? NaN);
  const known = (id) => id === CUSTOM_TONE || TONES.some((t) => t.id === id);
  return {
    enabled: r.enabled !== false,
    tone: known(r.tone) ? r.tone : TONES[0].id,
    errorTone: known(r.errorTone) ? r.errorTone : SAME_TONE,
    volume: volume >= 0 && volume <= 100 ? Math.round(volume) : 60,
  };
}

let saved = normalizeSound(null); // lo elegido en Options
let own = null; // lo cambiado en esta página: se olvida al cerrarla o recargarla
const pageListeners = new Set();
let decoded = null; // promesa con el audio propio ya decodificado
const ready = readValue(SOUND_KEY).then((v) => (saved = normalizeSound(v)), () => saved);

/** Avisa cuando cambian el sonido (en Options o en esta página) o el archivo propio. */
export function onSoundChange(cb) {
  pageListeners.add(cb);
  Compat.api.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (changes[SOUND_KEY] || changes[FILE_KEY])) cb();
  });
}
Compat.api?.storage?.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[SOUND_KEY]) saved = normalizeSound(changes[SOUND_KEY].newValue);
  if (changes[FILE_KEY]) decoded = null;
});

/** Ajustes en uso: los de esta página o, si no se han cambiado en ella, los de Options. */
export async function getSound() {
  await ready;
  return own || saved;
}

/** Cambia los ajustes predeterminados (Options). */
export async function saveSound(patch) {
  await ready;
  return (saved = await updateValue(SOUND_KEY, (raw) => normalizeSound({ ...normalizeSound(raw), ...patch })));
}

/** Cambia los ajustes solo en esta página. Si quedan como en Options, vuelve a seguirlos. */
export async function setPageSound(patch) {
  await ready;
  const next = normalizeSound({ ...(own || saved), ...patch });
  own = Object.keys(next).every((k) => next[k] === saved[k]) ? null : next;
  pageListeners.forEach((cb) => cb());
  return next;
}

// ======================= Audio propio =======================
/** Nombre del archivo guardado, o null. */
export const customName = async () => (await readValue(FILE_KEY))?.name || null;

const toBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result.slice(r.result.indexOf(",") + 1));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

/** Decodificar no necesita un AudioContext activo: así también funciona antes del primer clic. */
const decode = (buffer) => new OfflineAudioContext(1, 1, 44_100).decodeAudioData(buffer);

/** Guarda un archivo de audio y lo elige como tono principal. Devuelve su duración en segundos. */
export async function setCustomSound(file) {
  if (file.size > MAX_FILE) throw new Error(`El audio ocupa ${Math.ceil(file.size / 1024)} KB y el máximo es de ${MAX_FILE / 1024} KB.`);
  let audio;
  try {
    audio = await decode(await file.arrayBuffer());
  } catch {
    throw new Error(`${Compat.browserName} no puede reproducir ${file.name}. Usa un archivo MP3, WAV u OGG.`);
  }
  await setValues({ [FILE_KEY]: { name: file.name.slice(0, 120), data: await toBase64(file) } });
  decoded = null;
  await saveSound({ tone: CUSTOM_TONE });
  return audio.duration;
}

export async function removeCustomSound() {
  await Compat.api.storage.local.remove(FILE_KEY);
  decoded = null;
  const patch = {};
  if (saved.tone === CUSTOM_TONE) patch.tone = TONES[0].id;
  if (saved.errorTone === CUSTOM_TONE) patch.errorTone = SAME_TONE;
  if (Object.keys(patch).length) await saveSound(patch);
}

async function customBuffer() {
  decoded ||= readValue(FILE_KEY).then((f) => (f?.data ? decode(Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0)).buffer) : null)).catch(() => null);
  return decoded;
}

// ======================= Reproducción =======================
/** Programa las notas de un tono en ctx (también sirve con un OfflineAudioContext). */
function scheduleTone(ctx, out, notes, start) {
  for (const { f, to, at = 0, d, type = "sine", g = 1 } of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t = start + at;
    osc.type = type;
    osc.frequency.setValueAtTime(f, t);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t + d * 0.7);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(g, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + d);
    osc.connect(gain).connect(out);
    osc.start(t);
    osc.stop(t + d + 0.02);
  }
}

let playing = null; // salida del último sonido: uno nuevo lo corta en vez de sumarse

/**
 * Reproduce el sonido elegido. force: aunque esté silenciado (botón Probar).
 * Devuelve true si ha sonado: el navegador lo bloquea hasta el primer clic en la página.
 */
export async function playSound(ok, { force = false } = {}) {
  const { enabled, volume, ...tones } = await getSound();
  if ((!enabled && !force) || !volume) return false;
  const tone = ok || tones.errorTone === SAME_TONE ? tones.tone : tones.errorTone;
  const buffer = tone === CUSTOM_TONE ? await customBuffer() : null;
  const ctx = await Compat.audioContext();
  if (!ctx) return false;
  playing?.disconnect();
  const out = (playing = ctx.createGain());
  // El oído percibe el volumen de forma aproximadamente cuadrática.
  const level = (volume / 100) ** 2;
  out.gain.value = level * (buffer ? 1 : PEAK);
  out.connect(ctx.destination);
  const start = ctx.currentTime + 0.03;
  if (buffer) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(out);
    source.start(start);
    if (buffer.duration > MAX_SECONDS) {
      out.gain.setValueAtTime(level, start + MAX_SECONDS - 0.5);
      out.gain.linearRampToValueAtTime(0, start + MAX_SECONDS);
      source.stop(start + MAX_SECONDS);
    }
  } else scheduleTone(ctx, out, (TONES.find((t) => t.id === tone) || TONES[0])[ok ? "ok" : "error"], start);
  return true;
}

/** Crea o reanuda el AudioContext durante el gesto del usuario (requisito de autoplay). */
export function prepareAudio() {
  if ((own || saved).enabled) Compat.audioContext();
}
