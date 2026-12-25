// Nodal Studio · Ajustes del sonido de los avisos. En Options se guardan como predeterminados; en la
// campana de Data Export y Jobs valen solo para la página abierta.
import { h, toast } from "./ui.js";
import { bindPopover } from "./popover.js";
import { previewFinish } from "./finish-alert.js";
import { CUSTOM_TONE, MAX_SECONDS, SAME_TONE, TONES, customName, getSound, onSoundChange, playSound, removeCustomSound, saveSound, setCustomSound, setPageSound } from "./sound.js";

/** page: los cambios son solo de esta página. El audio propio se comparte, así que se carga en Options. */
export function soundPanel({ page = false } = {}) {
  const enabled = h("input", { type: "checkbox" });
  const tone = h("select", { "aria-label": "Tono al terminar bien" });
  const errorTone = h("select", { "aria-label": "Tono de error" });
  const volume = h("input", { type: "range", min: "0", max: "100", step: "5", "aria-label": "Volumen" });
  const level = h("output", { class: "muted" });
  const file = h("input", { type: "file", accept: ".mp3,.wav,.ogg,audio/mpeg,audio/wav,audio/ogg", hidden: true });
  const load = h("button", { class: "btn", type: "button", "data-icon": "upload" }, "\u00a0Cargar audio…");
  const remove = h("button", { class: "btn btn-icon", type: "button", "aria-label": "Quitar el audio propio", title: "Quitar el audio propio", "data-icon": "trash", hidden: true });
  const test = (ok) => async () => {
    globalThis.NodalCompat.audioContext(); // resume() dentro del propio clic: evita el bloqueo de autoplay
    const played = await previewFinish(ok);
    if (!played) toast((await getSound()).volume ? "El navegador bloqueó el sonido: haz clic en la página y vuelve a probar" : "El volumen está a 0", "info");
  };

  const render = async () => {
    const [p, name] = [await getSound(), await customName()];
    enabled.checked = p.enabled;
    const options = () => [...TONES.map((t) => h("option", { value: t.id }, t.label)), ...(name ? [h("option", { value: CUSTOM_TONE }, `Propio · ${name}`)] : [])];
    tone.replaceChildren(...options());
    tone.value = p.tone === CUSTOM_TONE && !name ? TONES[0].id : p.tone;
    errorTone.replaceChildren(h("option", { value: SAME_TONE }, "El mismo, en versión de error"), ...options());
    errorTone.value = p.errorTone === CUSTOM_TONE && !name ? SAME_TONE : p.errorTone;
    volume.value = p.volume;
    level.textContent = `${p.volume} %`;
    remove.hidden = !name;
  };
  /** Aplica el cambio, y al elegir tono o volumen lo hace sonar. ok: false para el tono de error. */
  const save = async (patch, play, ok = true) => {
    try {
      await (page ? setPageSound : saveSound)(patch);
      if (play) playSound(ok, { force: true });
    } catch (e) {
      toast(e.message, "error");
    }
    render();
  };
  enabled.addEventListener("change", () => save({ enabled: enabled.checked }, enabled.checked));
  tone.addEventListener("change", () => save({ tone: tone.value }, true));
  errorTone.addEventListener("change", () => save({ errorTone: errorTone.value }, true, false));
  volume.addEventListener("input", () => (level.textContent = `${volume.value} %`));
  volume.addEventListener("change", () => save({ volume: Number(volume.value) }, true));
  load.addEventListener("click", () => file.click());
  file.addEventListener("change", async () => {
    const [f] = file.files;
    file.value = "";
    if (!f) return;
    try {
      const seconds = await setCustomSound(f);
      playSound(true, { force: true });
      toast(seconds > MAX_SECONDS ? `${f.name} guardado: sonarán los primeros ${MAX_SECONDS} s` : `${f.name} guardado como sonido de aviso`);
    } catch (e) {
      toast(e.message, "error", 6000);
    }
    render();
  });
  remove.addEventListener("click", async () => {
    try {
      await removeCustomSound();
      toast("Audio propio eliminado: vuelven los tonos integrados", "info");
    } catch (e) {
      toast(e.message, "error");
    }
    render();
  });
  onSoundChange(render);
  render();

  const toneRow = (label, select, ok) => h("div", { class: "op-field" }, h("span", {}, label),
    h("div", { class: "form-row" }, select, h("button", { class: "btn", type: "button", "aria-label": `Probar: ${label}`, "data-icon": "play", onclick: test(ok) }, "\u00a0Probar")));
  return h("div", { class: "snd" },
    h("div", { class: "form-stack" },
      h("label", { class: "switch" }, enabled, h("span", { class: "slider" }), "Sonido al terminar consultas y jobs"),
      toneRow("Tono al terminar bien", tone, true),
      toneRow("Tono de error", errorTone, false)),
    h("div", { class: "form-stack" },
      h("label", { class: "op-field" }, h("span", {}, "Volumen"), h("span", { class: "range-row" }, volume, level)),
      page
        ? h("small", { class: "muted" }, "Solo cambia esta página: al volver a abrirla se usan los ajustes de Options, donde también se carga el audio propio.")
        : h("div", { class: "op-field" }, h("span", {}, "Audio personalizado"), h("div", { class: "form-row" }, load, remove, file),
          h("small", { class: "muted" }, "MP3, WAV u OGG de hasta 500 KB. Se guarda solo en este navegador."))));
}

/** Botón de la campana: abre los ajustes y muestra si el sonido está activo. */
export function bindSoundButton(btn, host) {
  const render = async () => {
    const { enabled } = await getSound();
    btn.classList.toggle("is-muted", !enabled);
    btn.dataset.tip = `Avisos al terminar: sonido ${enabled ? "activado" : "silenciado"}`;
    btn.dataset.icon = enabled ? "bell" : "bellOff";
    btn.querySelector("svg")?.remove();
    globalThis.NodalIcons.hydrate(btn.parentElement);
  };
  const panel = soundPanel({ page: true });
  panel.append(h("a", { href: `options.html${host ? `?host=${encodeURIComponent(host)}` : ""}#avisos`, target: "_blank" }, "Más ajustes de avisos en Options"));
  bindPopover(btn, "Avisos al terminar", panel);
  onSoundChange(render);
  render();
}
