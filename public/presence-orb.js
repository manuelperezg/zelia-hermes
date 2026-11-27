const STATE_LABELS = {
  idle: "Lista para platicar",
  connecting: "Conectando con Zelia…",
  listening: "Escuchando…",
  thinking: "Consultando a Hermes…",
  speaking: "Zelia está hablando",
  muted: "Micrófono en silencio",
  error: "Atención requerida",
};

/** Devuelve un saludo cálido según la hora local del día. */
export function getGreeting(date = new Date()) {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "Buenos días, Pepe";
  if (hour >= 12 && hour < 19) return "Buenas tardes, Pepe";
  return "Buenas noches, Pepe";
}

/**
 * Orbe de presencia viva de Zelia:
 * Reacciona con física suave a la energía del micrófono (escuchando) y
 * de la voz de Zelia (hablando), y cambia de estado visual según el turno.
 */
export class PresenceOrb {
  constructor({ onToggleCall } = {}) {
    this.stage = document.getElementById("presence-stage");
    this.orbBtn = document.getElementById("zelia-orb");
    this.coreEl = document.getElementById("orb-core");
    this.ringEl = document.getElementById("orb-ring");
    this.greetingEl = document.getElementById("presence-greeting");
    this.subtitleEl = document.getElementById("presence-subtitle");
    this.statusDot = document.getElementById("status-dot");

    this.state = "idle";
    this.targetEnergy = 0;
    this.currentEnergy = 0;
    this.speakingDecayTimer = null;
    this.rafId = null;

    if (this.greetingEl) {
      this.greetingEl.textContent = getGreeting();
    }
    this.orbBtn?.addEventListener("click", () => onToggleCall?.());

    this.setState("idle");
    this.#startLoop();
  }

  setCompact(compact) {
    this.stage?.classList.toggle("compact", Boolean(compact));
  }

  setState(nextState, customSubtitle = null) {
    this.state = nextState;
    if (this.stage) this.stage.dataset.state = nextState;
    if (this.statusDot) this.statusDot.dataset.state = nextState;
    if (this.subtitleEl) {
      this.subtitleEl.textContent = customSubtitle || STATE_LABELS[nextState] || "";
    }
    if (nextState === "idle" || nextState === "muted" || nextState === "error") {
      this.targetEnergy = 0;
    }
  }

  setInputLevel(rms, gated) {
    if (this.state === "speaking" || this.state === "thinking" || this.state === "idle") return;
    if (gated) {
      this.targetEnergy = 0;
      return;
    }
    this.targetEnergy = Math.min(1, rms / 2200);
  }

  setOutputLevel(rms) {
    if (this.state !== "speaking") {
      this.setState("speaking");
    }
    this.targetEnergy = Math.min(1, Math.max(0.18, rms / 4500));
    clearTimeout(this.speakingDecayTimer);
    this.speakingDecayTimer = setTimeout(() => {
      if (this.state === "speaking") {
        this.targetEnergy = 0;
        this.setState("listening");
      }
    }, 450);
  }

  #startLoop() {
    const tick = () => {
      // Suavizado exponencial para un movimiento orgánico y fluido
      this.currentEnergy += (this.targetEnergy - this.currentEnergy) * 0.22;
      if (this.coreEl && this.ringEl) {
        const coreScale = 1 + this.currentEnergy * 0.22;
        const ringScale = 1 + this.currentEnergy * 0.45;
        this.coreEl.style.transform = `scale(${coreScale.toFixed(3)})`;
        this.ringEl.style.transform = `scale(${ringScale.toFixed(3)})`;
        this.ringEl.style.opacity = String((0.35 + this.currentEnergy * 0.55).toFixed(2));
      }
      this.rafId = requestAnimationFrame(tick);
    };
    if (typeof requestAnimationFrame === "function") {
      this.rafId = requestAnimationFrame(tick);
    }
  }
}
