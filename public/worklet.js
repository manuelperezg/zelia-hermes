// Captura PCM16 a 16 kHz en chunks de 30 ms (480 muestras) con puerta de ruido opcional.
// Envía ArrayBuffer transferible (zero-copy) al hilo principal para transmisión binaria por WS.
const CHUNK_SAMPLES = 480; // 30 ms a 16 kHz (antes 100 ms)
const HANGOVER_CHUNKS = 14; // ~420 ms de cola tras detectar voz para no cortar finales de frase

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(CHUNK_SAMPLES);
    this.offset = 0;
    this.gateEnabled = true;
    this.gateThreshold = 140; // RMS en escala Int16 (silencio/ruido suave ~50-90, voz >300)
    this.hangover = 0;
    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.gate === "boolean") this.gateEnabled = e.data.gate;
    };
  }

  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;

    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.offset++] = s < 0 ? s * 32768 : s * 32767;

      if (this.offset === CHUNK_SAMPLES) {
        let out = this.buf;
        if (this.gateEnabled) {
          let ss = 0;
          for (let j = 0; j < CHUNK_SAMPLES; j++) ss += out[j] * out[j];
          const rms = Math.sqrt(ss / CHUNK_SAMPLES);
          if (rms >= this.gateThreshold) {
            this.hangover = HANGOVER_CHUNKS;
          } else if (this.hangover > 0) {
            this.hangover--;
          } else {
            // Silencio limpio para que el VAD de Gemini cierre el turno rápido y sin falsos positivos
            out.fill(0);
          }
        }
        this.port.postMessage(out.buffer, [out.buffer]);
        this.buf = new Int16Array(CHUNK_SAMPLES);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("p", CaptureProcessor);
