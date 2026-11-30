function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

/**
 * Controles de voz en vivo:
 * - Mute rápido (botón o tecla M)
 * - Push-to-Talk (mantener Espacio)
 * - Callar / interrumpir reproducción (botón o tecla Esc)
 * - Filtro de ruido + umbral ajustable + vúmetro en tiempo real
 */
export class VoiceControls {
  constructor({ onConfigChange, onSilence }) {
    this.onConfigChange = onConfigChange;
    this.onSilence = onSilence;

    this.muteBtn = document.getElementById("btn-mute");
    this.silenceBtn = document.getElementById("btn-silence");
    this.pttCheckbox = document.getElementById("ptt");
    this.gateCheckbox = document.getElementById("gate");
    this.thresholdInput = document.getElementById("gate-threshold");
    this.thresholdLabel = document.getElementById("gate-val");
    this.vuFill = document.getElementById("vu-fill");

    this.manualMuted = false;
    this.pttEnabled = false;
    this.pttPressed = false;
    this.sessionActive = false;
    this.attackChunks = 1;
    this.adaptiveFloor = false;

    this.#bindEvents();
    this.#syncUi();
  }

  setMeetingPreset(enabled) {
    if (enabled) {
      this.pttEnabled = true;
      this.pttPressed = false;
      this.attackChunks = 2;
      this.adaptiveFloor = true;
      if (this.pttCheckbox) this.pttCheckbox.checked = true;
      if (this.gateCheckbox) this.gateCheckbox.checked = true;
      if (this.thresholdInput) this.thresholdInput.value = "260";
    } else {
      this.pttEnabled = false;
      this.pttPressed = false;
      this.attackChunks = 1;
      this.adaptiveFloor = false;
      if (this.pttCheckbox) this.pttCheckbox.checked = false;
      if (this.thresholdInput) this.thresholdInput.value = "140";
    }
    this.#emitAndSync();
  }

  setSessionActive(active) {
    this.sessionActive = active;
    if (!active) {
      this.pttPressed = false;
      this.updateMeter(0, true);
    }
    this.#syncUi();
  }

  getAudioConfig() {
    const effectiveMuted = this.pttEnabled ? !this.pttPressed : this.manualMuted;
    return {
      gate: Boolean(this.gateCheckbox?.checked),
      threshold: Number(this.thresholdInput?.value || 140),
      attackChunks: this.attackChunks,
      adaptiveFloor: this.adaptiveFloor,
      muted: effectiveMuted,
      dtx: true,
      level: true,
    };
  }

  updateMeter(rms, gated) {
    if (!this.vuFill) return;
    // Escala logarítmica suave para visualización cómoda (RMS típico 0..4000)
    const pct = Math.min(100, Math.round((Math.min(rms, 3500) / 3500) * 100));
    this.vuFill.style.width = `${pct}%`;
    this.vuFill.classList.toggle("active", !gated && rms > 0);
  }

  toggleMute() {
    if (this.pttEnabled) return;
    this.manualMuted = !this.manualMuted;
    this.#emitAndSync();
  }

  #emitAndSync() {
    this.#syncUi();
    this.onConfigChange?.(this.getAudioConfig());
  }

  #syncUi() {
    const cfg = this.getAudioConfig();
    if (this.thresholdLabel) {
      this.thresholdLabel.textContent = String(cfg.threshold);
    }
    if (this.muteBtn) {
      this.muteBtn.disabled = !this.sessionActive || this.pttEnabled;
      this.muteBtn.classList.toggle("warn", cfg.muted && this.sessionActive);
      this.muteBtn.textContent = this.pttEnabled
        ? (this.pttPressed ? "Hablando (PTT)" : "Mantén Espacio")
        : (this.manualMuted ? "Silenciado (M)" : "Mute (M)");
    }
    if (this.silenceBtn) {
      this.silenceBtn.disabled = !this.sessionActive;
    }
  }

  #bindEvents() {
    this.muteBtn?.addEventListener("click", () => this.toggleMute());
    this.silenceBtn?.addEventListener("click", () => this.onSilence?.());

    this.pttCheckbox?.addEventListener("change", () => {
      this.pttEnabled = Boolean(this.pttCheckbox.checked);
      this.pttPressed = false;
      this.#emitAndSync();
    });

    this.gateCheckbox?.addEventListener("change", () => this.#emitAndSync());
    this.thresholdInput?.addEventListener("input", () => this.#emitAndSync());

    window.addEventListener("keydown", (ev) => {
      if (!this.sessionActive) return;
      if (ev.key === "Escape") {
        this.onSilence?.();
        return;
      }
      if (isTypingTarget(ev.target)) return;

      if ((ev.key === "m" || ev.key === "M") && !ev.repeat) {
        ev.preventDefault();
        this.toggleMute();
      } else if (ev.code === "Space" && this.pttEnabled && !ev.repeat) {
        ev.preventDefault();
        this.pttPressed = true;
        this.#emitAndSync();
      }
    });

    window.addEventListener("keyup", (ev) => {
      if (ev.code === "Space" && this.pttEnabled && this.pttPressed) {
        ev.preventDefault();
        this.pttPressed = false;
        this.#emitAndSync();
      }
    });

    window.addEventListener("blur", () => {
      if (this.pttPressed) {
        this.pttPressed = false;
        this.#emitAndSync();
      }
    });
  }
}
