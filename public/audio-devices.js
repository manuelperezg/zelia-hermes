const STORAGE_MIC = "zelia.micId";
const STORAGE_SPK = "zelia.spkId";

/** Selector persistente de micrófono y salida de audio (setSinkId). */
export class AudioDeviceSelector {
  constructor({ onSpeakerChange } = {}) {
    this.onSpeakerChange = onSpeakerChange;
    this.micSelect = document.getElementById("mic-select");
    this.spkSelect = document.getElementById("spk-select");
    this.supportsSinkId = typeof AudioContext !== "undefined" && typeof AudioContext.prototype.setSinkId === "function";

    if (!this.supportsSinkId && this.spkSelect) {
      this.spkSelect.hidden = true;
    }

    this.#bindEvents();
    this.refresh();
  }

  getSelectedMicId() {
    return this.micSelect?.value || localStorage.getItem(STORAGE_MIC) || "";
  }

  getSelectedSpeakerId() {
    return this.spkSelect?.value || localStorage.getItem(STORAGE_SPK) || "";
  }

  async applySpeaker(audioCtx) {
    if (!this.supportsSinkId || !audioCtx?.setSinkId) return;
    const sinkId = this.getSelectedSpeakerId();
    if (!sinkId) return;
    try {
      await audioCtx.setSinkId(sinkId);
    } catch {
      // Ignorar si el dispositivo ya no existe
    }
  }

  async refresh() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      this.#populate(
        this.micSelect,
        devices.filter((d) => d.kind === "audioinput"),
        localStorage.getItem(STORAGE_MIC) || "",
        "Micrófono predeterminado",
      );
      if (this.supportsSinkId) {
        this.#populate(
          this.spkSelect,
          devices.filter((d) => d.kind === "audiooutput"),
          localStorage.getItem(STORAGE_SPK) || "",
          "Bocina predeterminada",
        );
      }
    } catch {
      // Sin permisos aún
    }
  }

  #populate(selectEl, list, savedId, defaultLabel) {
    if (!selectEl) return;
    selectEl.innerHTML = "";
    const defOpt = document.createElement("option");
    defOpt.value = "";
    defOpt.textContent = defaultLabel;
    selectEl.append(defOpt);

    list.forEach((dev, idx) => {
      if (!dev.deviceId || dev.deviceId === "default") return;
      const opt = document.createElement("option");
      opt.value = dev.deviceId;
      opt.textContent = dev.label || `Dispositivo ${idx + 1}`;
      selectEl.append(opt);
    });

    if ([...selectEl.options].some((o) => o.value === savedId)) {
      selectEl.value = savedId;
    }
  }

  #bindEvents() {
    this.micSelect?.addEventListener("change", () => {
      localStorage.setItem(STORAGE_MIC, this.micSelect.value);
    });

    this.spkSelect?.addEventListener("change", () => {
      localStorage.setItem(STORAGE_SPK, this.spkSelect.value);
      this.onSpeakerChange?.(this.spkSelect.value);
    });

    navigator.mediaDevices?.addEventListener?.("devicechange", () => this.refresh());
  }
}
