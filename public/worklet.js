// Captura PCM16 a 16 kHz en chunks de 30 ms (480 muestras) con puerta de ruido,
// umbral ajustable, mute sin cortar la sesión y telemetría opcional de nivel (vúmetro).
const CHUNK_SAMPLES = 480; // 30 ms a 16 kHz
const HANGOVER_CHUNKS = 14; // ~420 ms de cola tras detectar voz

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(CHUNK_SAMPLES);
    this.offset = 0;
    this.gateEnabled = true;
    this.gateThreshold = 140;
    this.muted = false;
    this.emitLevel = false;
    this.hangover = 0;

    this.port.onmessage = (e) => {
      const cfg = e.data;
      if (!cfg || typeof cfg !== "object") return;
      if (typeof cfg.gate === "boolean") this.gateEnabled = cfg.gate;
      if (typeof cfg.threshold === "number" && cfg.threshold >= 0) this.gateThreshold = cfg.threshold;
      if (typeof cfg.muted === "boolean") this.muted = cfg.muted;
      if (typeof cfg.level === "boolean") this.emitLevel = cfg.level;
    };
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;

    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.offset++] = s < 0 ? s * 32768 : s * 32767;

      if (this.offset === CHUNK_SAMPLES) {
        const out = this.buf;
        let ss = 0;
        for (let j = 0; j < CHUNK_SAMPLES; j++) ss += out[j] * out[j];
        const rms = Math.sqrt(ss / CHUNK_SAMPLES);

        let gated = false;
        if (this.muted) {
          out.fill(0);
          gated = true;
        } else if (this.gateEnabled) {
          if (rms >= this.gateThreshold) {
            this.hangover = HANGOVER_CHUNKS;
          } else if (this.hangover > 0) {
            this.hangover--;
          } else {
            out.fill(0);
            gated = true;
          }
        }

        this.port.postMessage(out.buffer, [out.buffer]);
        if (this.emitLevel) {
          this.port.postMessage({ t: "level", rms: Math.round(rms), gated });
        }
        this.buf = new Int16Array(CHUNK_SAMPLES);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("p", CaptureProcessor);
