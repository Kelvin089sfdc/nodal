// Nodal · Aviso al terminar procesos largos: sonido y título de la pestaña. Lo comparten
// Data Export y Jobs (la notificación de escritorio está en lib/notify.js).
import { toast } from "./notify.js";
import { readValue, setValues } from "./storage-safe.js";

const Compat = globalThis.NodalCompat;
const SOUND_KEY = "nodal.sound";
let on = true;
let titleBefore = null;

/** Prepara el botón que activa o silencia el sonido. */
export async function bindSoundButton(btn) {
  const render = () => {
    btn.setAttribute("aria-pressed", String(on));
    btn.classList.toggle("is-muted", !on);
    btn.dataset.tip = `Sonido al terminar: ${on ? "activado" : "silenciado"}`;
    btn.dataset.icon = on ? "bell" : "bellOff";
    btn.querySelector("svg")?.remove();
    globalThis.NodalIcons.hydrate(btn.parentElement);
  };
  btn.addEventListener("click", () => {
    on = !on;
    setValues({ [SOUND_KEY]: on });
    render();
    if (on) playChime(true);
    toast(on ? "Sonido activado para procesos largos" : "Sonido silenciado", "info", 1600);
  });
  on = (await readValue(SOUND_KEY)) !== false;
  render();
}

/** Crea o reanuda el AudioContext durante el gesto del usuario (requisito de autoplay). */
export function prepareAudio() {
  if (on) Compat.audioContext();
}

/** Tono breve de dos notas: ascendente si terminó bien, descendente si falló. */
export async function playChime(ok) {
  const ctx = on ? await Compat.audioContext() : null;
  if (!ctx) return;
  const notes = ok ? [659.25, 987.77] : [587.33, 392.0];
  const t0 = ctx.currentTime + 0.03;
  notes.forEach((freq, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const start = t0 + i * 0.15;
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.16, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.34);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.36);
  });
}

/** Con la pestaña oculta, muestra el resultado en su título hasta que se vuelva a ella. */
export function alertTitle(text) {
  if (!document.hidden) return;
  titleBefore ??= document.title;
  document.title = text;
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden || titleBefore === null) return;
  document.title = titleBefore;
  titleBefore = null;
});
