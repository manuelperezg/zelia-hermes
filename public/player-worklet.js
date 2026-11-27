// Reproductor PCM16 24 kHz en AudioWorklet con ring buffer y corte instantáneo (barge-in).
const CAPACITY = 24000 * 30; // hasta 30 s en buffer circular
const JITTER_SAMPLES = 480;  // 20 ms de colchón inicial para evitar clicks

class PlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Float32Array(CAPACITY);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.available = 0;
    this.primed = false;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (msg === "clear") {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.available = 0;
        this.primed = false;
        return;
      }
      if (msg instanceof ArrayBuffer) {
        const pcm = new Int16Array(msg);
        for (let i = 0; i < pcm.length; i++) {
          if (this.available >= CAPACITY) {
            // Si el buffer se llena, descartamos la muestra más vieja
            this.readIdx = (this.readIdx + 1) % CAPACITY;
            this.available--;
          }
          this.ring[this.writeIdx] = pcm[i] / 32768;
          this.writeIdx = (this.writeIdx + 1) % CAPACITY;
          this.available++;
        }
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;

    if (!this.primed) {
      if (this.available < JITTER_SAMPLES) {
        out.fill(0);
        return true;
      }
      this.primed = true;
    }

    for (let i = 0; i < out.length; i++) {
      if (this.available > 0) {
        out[i] = this.ring[this.readIdx];
        this.readIdx = (this.readIdx + 1) % CAPACITY;
        this.available--;
      } else {
        out[i] = 0;
        this.primed = false;
      }
    }
    return true;
  }
}

registerProcessor("player", PlayerProcessor);
