// Nodal Studio · Aviso al terminar una consulta de Data Export o un job: tarjeta en la esquina, sonido,
// notificación del sistema y título de la pestaña, todos con el mismo umbral de duración.
import { getNotifyPrefs, notifyDesktop, showCard } from "./notify.js";
import { playSound } from "./sound.js";

let titleBefore = null;

/**
 * event, ok, ms y context: como en notifyDesktop(). title: "Consulta completada".
 * tabTitle: texto para el título de la pestaña mientras esté oculta.
 * Los fallos no esperan al umbral. Devuelve true si se mostró la tarjeta.
 */
export async function announceFinish({ event, ok, ms, title, message, context = "", tabTitle = title }) {
  const { desktop, finish } = await getNotifyPrefs();
  if (ok && ms < desktop.minSeconds * 1000) return false;
  const mark = ok ? "✓" : "✕";
  if (finish.card) showCard({ ok, title, message, context });
  alertTitle(`${mark} ${tabTitle}`);
  // La notificación del sistema va sin su propio sonido si ya ha sonado el de Nodal Studio.
  const played = await playSound(ok);
  notifyDesktop({ event, ok, ms, title: `${mark} ${title}`, message, context, silent: played });
  return finish.card;
}

/** Botones "Probar": el sonido elegido y la tarjeta, aunque estén desactivados. Devuelve false si no pudo sonar. */
export function previewFinish(ok) {
  showCard(ok
    ? { ok, title: "Consulta completada", message: "Account · 1.250 registros en 4.2 s", context: "Aviso de prueba" }
    : { ok, title: "La consulta falló", message: "INVALID_FIELD: No such column 'Nombre__c'", context: "Aviso de prueba" });
  return playSound(ok, { force: true });
}

/** Con la pestaña oculta, muestra el resultado en su título hasta que se vuelva a ella. */
function alertTitle(text) {
  if (!document.hidden) return;
  titleBefore ??= document.title;
  document.title = text;
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden || titleBefore === null) return;
  document.title = titleBefore;
  titleBefore = null;
});
