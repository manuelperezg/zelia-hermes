import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(DIR, "..", "public");

function loadWorkletClass(filename, processorName) {
  const code = fs.readFileSync(path.join(PUBLIC, filename), "utf8");
  const registry = new Map();

  class MockAudioWorkletProcessor {
    constructor() {
      this.posted = [];
      this.port = {
        onmessage: null,
        postMessage: (data) => {
          this.posted.push(data);
        },
      };
    }
  }

  const sandbox = {
    AudioWorkletProcessor: MockAudioWorkletProcessor,
    registerProcessor: (name, cls) => registry.set(name, cls),
    Int16Array,
    Float32Array,
    ArrayBuffer,
    Math,
  };
  vm.runInNewContext(code, sandbox, { filename });
  const Cls = registry.get(processorName);
  assert.ok(Cls, `Debe registrar el procesador '${processorName}'`);
  return Cls;
}

test("worklet.js (CaptureProcessor): acumula 480 muestras (30ms) y emite PCM16 binario", () => {
  const CaptureProcessor = loadWorkletClass("worklet.js", "p");
  const proc = new CaptureProcessor();
  proc.port.onmessage({ data: { gate: false } });

  // 3 bloques de 128 = 384 muestras -> aún no emite
  const block = new Float32Array(128).fill(0.5);
  for (let i = 0; i < 3; i++) proc.process([[block]]);
  assert.equal(proc.posted.length, 0);

  // 4to bloque llega a 512 muestras -> emite 1 chunk exacto de 480 muestras (960 bytes)
  proc.process([[block]]);
  assert.equal(proc.posted.length, 1);
  assert.ok(proc.posted[0] instanceof ArrayBuffer);
  const pcm = new Int16Array(proc.posted[0]);
  assert.equal(pcm.length, 480);
  assert.ok(pcm[0] > 16000 && pcm[0] < 16500);
});

test("worklet.js (CaptureProcessor): noise gate silencia ruido bajo y mantiene hangover tras voz", () => {
  const CaptureProcessor = loadWorkletClass("worklet.js", "p");
  const proc = new CaptureProcessor(); // gate activo por defecto

  // Ruido muy bajo (~0.001 -> RMS ~32 < 140) -> debe emitirse como silencio (ceros)
  const lowNoise = new Float32Array(480).fill(0.001);
  proc.process([[lowNoise]]);
  assert.equal(proc.posted.length, 1);
  const silentPcm = new Int16Array(proc.posted[0]);
  assert.equal(silentPcm.reduce((a, b) => a + Math.abs(b), 0), 0);

  // Voz clara (0.2 -> RMS ~6553 >= 140) -> pasa intacta y activa hangover
  const voice = new Float32Array(480).fill(0.2);
  proc.process([[voice]]);
  const voicePcm = new Int16Array(proc.posted[1]);
  assert.ok(voicePcm[0] > 6000);

  // Inmediatamente después, señal baja pasa gracias al hangover (no corta final de frase)
  proc.process([[lowNoise]]);
  const hangoverPcm = new Int16Array(proc.posted[2]);
  assert.ok(hangoverPcm[0] > 0);

  // Tras agotar los 14 chunks de hangover, vuelve a silenciar
  for (let i = 0; i < 15; i++) proc.process([[lowNoise]]);
  const afterHangover = new Int16Array(proc.posted.at(-1));
  assert.equal(afterHangover.reduce((a, b) => a + Math.abs(b), 0), 0);
});

test("worklet.js (CaptureProcessor): soporta mute, umbral dinámico y telemetría de nivel", () => {
  const CaptureProcessor = loadWorkletClass("worklet.js", "p");
  const proc = new CaptureProcessor();
  proc.port.onmessage({ data: { gate: true, threshold: 500, level: true } });

  // Señal media (0.01 -> RMS ~327 < 500) -> silenciada por umbral alto y reporta gated: true
  const med = new Float32Array(480).fill(0.01);
  proc.process([[med]]);
  const pcm1 = new Int16Array(proc.posted.find((x) => x instanceof ArrayBuffer));
  const lvl1 = proc.posted.find((x) => x && x.t === "level");
  assert.equal(pcm1.reduce((a, b) => a + Math.abs(b), 0), 0);
  assert.ok(lvl1 && lvl1.gated === true && lvl1.rms > 200);

  // Con mute activo, incluso voz fuerte se emite en silencio total
  proc.posted = [];
  proc.port.onmessage({ data: { muted: true } });
  const loud = new Float32Array(480).fill(0.5);
  proc.process([[loud]]);
  const pcmMuted = new Int16Array(proc.posted.find((x) => x instanceof ArrayBuffer));
  const lvlMuted = proc.posted.find((x) => x && x.t === "level");
  assert.equal(pcmMuted.reduce((a, b) => a + Math.abs(b), 0), 0);
  assert.equal(lvlMuted.gated, true);
});

test("player-worklet.js (PlayerProcessor): espera jitter buffer de 480 muestras, reproduce y corta con 'clear'", () => {
  const PlayerProcessor = loadWorkletClass("player-worklet.js", "player");
  const proc = new PlayerProcessor();

  // Con menos de 480 muestras aún no arranca (silencio por jitter buffer)
  const small = new Int16Array(200).fill(16384);
  proc.port.onmessage({ data: small.buffer });
  const out1 = new Float32Array(128);
  proc.process([], [[out1]]);
  assert.equal(out1[0], 0);

  // Completamos >= 480 muestras -> comienza a reproducir ~0.5
  const more = new Int16Array(400).fill(16384);
  proc.port.onmessage({ data: more.buffer });
  const out2 = new Float32Array(128);
  proc.process([], [[out2]]);
  assert.ok(Math.abs(out2[0] - 0.5) < 0.001);

  // Barge-in ('clear') vacía el buffer de inmediato y vuelve a emitir 0
  proc.port.onmessage({ data: "clear" });
  const out3 = new Float32Array(128);
  proc.process([], [[out3]]);
  assert.equal(out3.reduce((a, b) => a + Math.abs(b), 0), 0);
});
