// Captura PCM16 a 16 kHz en chunks de 30 ms (480 muestras) con puerta de ruido,
// debounce de ataque, piso adaptativo, mute, DTX (0 cuota en silencio/mute) y telemetría.
const CHUNK_SAMPLES = 480; // 30 ms a 16 kHz
const HANGOVER_CHUNKS = 14; // ~420 ms de cola tras detectar voz
const SILENT_TAIL_CHUNKS = 18; // ~540 ms de silencio para cerrar VAD antes de pausar stream

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(CHUNK_SAMPLES);
    this.offset = 0;
    this.gateEnabled = true;
    this.gateThreshold = 140;
    this.attackChunks = 1;
    this.adaptiveFloor = false;
    this.noiseFloor = 0;
    this.muted = false;
    this.dtx = false;
    this.streaming = false;
    this.silentTailLeft = 0;
    this.emitLevel = false;
    this.hangover = 0;
    this.attackCount = 0;

    this.port.onmessage = (e) => {
      const cfg = e.data;
      if (!cfg || typeof cfg !== "object") return;
      if (typeof cfg.gate === "boolean") this.gateEnabled = cfg.gate;
      if (typeof cfg.threshold === "number" && cfg.threshold >= 0) this.gateThreshold = cfg.threshold;
      if (typeof cfg.attackChunks === "number" && cfg.attackChunks >= 1) this.attackChunks = Math.floor(cfg.attackChunks);
      if (typeof cfg.adaptiveFloor === "boolean") {
        this.adaptiveFloor = cfg.adaptiveFloor;
        if (!cfg.adaptiveFloor) this.noiseFloor = 0;
      }
      if (typeof cfg.muted === "boolean") this.muted = cfg.muted;
      if (typeof cfg.dtx === "boolean") this.dtx = cfg.dtx;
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
        this.#handleChunk(this.buf);
        this.buf = new Int16Array(CHUNK_SAMPLES);
        this.offset = 0;
      }
    }
    return true;
  }

  #handleChunk(out) {
    let ss = 0;
    for (let j = 0; j < CHUNK_SAMPLES; j++) ss += out[j] * out[j];
    const rms = Math.sqrt(ss / CHUNK_SAMPLES);

    const effectiveThreshold = this.adaptiveFloor
      ? Math.max(this.gateThreshold, this.noiseFloor * 1.8)
      : this.gateThreshold;

    let gated = false;
    if (this.muted) {
      out.fill(0);
      this.attackCount = 0;
      this.hangover = 0;
      gated = true;
    } else if (this.gateEnabled) {
      if (rms >= effectiveThreshold) {
        this.attackCount++;
        if (this.hangover > 0 || this.attackCount >= this.attackChunks) {
          this.hangover = HANGOVER_CHUNKS;
        } else {
          out.fill(0);
          gated = true;
        }
      } else if (this.hangover > 0) {
        this.hangover--;
        this.attackCount = 0;
      } else {
        this.attackCount = 0;
        if (this.adaptiveFloor) {
          this.noiseFloor = this.noiseFloor ? this.noiseFloor * 0.92 + rms * 0.08 : rms;
        }
        out.fill(0);
        gated = true;
      }
    }

    if (this.dtx) {
      if (this.muted) {
        if (this.streaming) {
          this.streaming = false;
          this.silentTailLeft = 0;
          this.port.postMessage({ t: "stream_end" });
        }
        if (this.emitLevel) this.port.postMessage({ t: "level", rms: 0, gated: true });
        return;
      }

      if (!gated || !this.gateEnabled) {
        this.streaming = true;
        this.silentTailLeft = SILENT_TAIL_CHUNKS;
        this.port.postMessage(out.buffer, [out.buffer]);
      } else if (this.streaming) {
        if (this.silentTailLeft > 0) {
          this.silentTailLeft--;
          this.port.postMessage(out.buffer, [out.buffer]);
        } else {
          this.streaming = false;
          this.port.postMessage({ t: "stream_end" });
        }
      }
      if (this.emitLevel) this.port.postMessage({ t: "level", rms: Math.round(rms), gated });
      return;
    }

    this.port.postMessage(out.buffer, [out.buffer]);
    if (this.emitLevel) {
      this.port.postMessage({ t: "level", rms: Math.round(rms), gated });
    }
  }
}

registerProcessor("p", CaptureProcessor);
