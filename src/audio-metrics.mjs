/** Calcula el valor RMS de un buffer de audio PCM16 little-endian. */
export function calcularRmsPcm16(buf) {
  const samples = buf.length >> 1;
  if (samples === 0) return 0;

  let sumSquares = 0;
  for (let i = 0; i < samples; i++) {
    const sample = buf.readInt16LE(i * 2);
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / samples);
}

/** Acumula estadísticas de nivel de micrófono y emite un resumen cada 3 segundos. */
export class AudioLevelTracker {
  constructor(windowMs = 3000) {
    this.windowMs = windowMs;
    this.reset();
  }

  reset() {
    this.windowStart = Date.now();
    this.count = 0;
    this.sum = 0;
    this.max = 0;
    this.aboveThreshold = 0;
    this.dropped = 0;
  }

  recordDrop() {
    this.dropped++;
  }

  recordChunk(buf) {
    const rms = calcularRmsPcm16(buf);
    this.count++;
    this.sum += rms;
    if (rms > this.max) this.max = rms;
    if (rms > 400) this.aboveThreshold++;

    if (Date.now() - this.windowStart < this.windowMs) {
      return null;
    }

    const avg = Math.round(this.sum / this.count);
    const peak = Math.round(this.max);
    const pct = Math.round((100 * this.aboveThreshold) / this.count);
    const drops = this.dropped ? `, ${this.dropped} drops` : "";
    this.reset();

    return `mic 3s: rms medio ${avg}, pico ${peak}, ${pct}% >400${drops}`;
  }
}
