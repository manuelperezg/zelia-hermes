import test from "node:test";
import assert from "node:assert/strict";
import { setup, MODELO, VOZ, PROMPT, DECLARACION } from "../persona.mjs";

test("persona: exporta constantes base y declaraciones hermes_ask y zelia_memory válidas", () => {
  assert.equal(typeof MODELO, "string");
  assert.ok(MODELO.length > 0);
  assert.equal(typeof VOZ, "string");
  assert.ok(PROMPT.includes("Zelia"));
  const names = DECLARACION.functionDeclarations.map((f) => f.name);
  assert.deepEqual(names, ["hermes_ask", "zelia_memory"]);
  assert.deepEqual(DECLARACION.functionDeclarations[0].parameters.required, ["peticion"]);
  assert.deepEqual(DECLARACION.functionDeclarations[1].parameters.required, ["accion"]);
});

test("persona.setup(): incluye configuración de audio, VAD, resumption y compresión por defecto", () => {
  const prev = { ...process.env };
  delete process.env.ZELIA_AFECTIVO;
  delete process.env.ZELIA_VAD_RAPIDO;
  delete process.env.ZELIA_RESUMPTION;
  delete process.env.ZELIA_COMPRESION;
  try {
    const res = setup();
    assert.equal(res.setup.model, `models/${MODELO}`);
    assert.deepEqual(res.setup.generationConfig.responseModalities, ["AUDIO"]);
    assert.equal(res.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, VOZ);
    assert.equal(res.setup.generationConfig.enableAffectiveDialog, undefined);
    assert.deepEqual(res.setup.sessionResumption, {});
    assert.deepEqual(res.setup.contextWindowCompression, { slidingWindow: {} });
    assert.equal(
      res.setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs,
      450,
    );
  } finally {
    process.env = prev;
  }
});

test("persona.setup(handle): inyecta handle en sessionResumption para reanudar sesión", () => {
  const prev = process.env.ZELIA_RESUMPTION;
  delete process.env.ZELIA_RESUMPTION;
  try {
    const res = setup("handle-xyz-999");
    assert.deepEqual(res.setup.sessionResumption, { handle: "handle-xyz-999" });
  } finally {
    if (prev === undefined) delete process.env.ZELIA_RESUMPTION;
    else process.env.ZELIA_RESUMPTION = prev;
  }
});

test("persona.setup(handle, extraContext, voiceName): permite seleccionar voz válida y cae al default si no es válida", () => {
  assert.equal(VOZ, process.env.ZELIA_VOZ || "Sulafat");
  const custom = setup(null, "", "Aoede");
  assert.equal(custom.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, "Aoede");

  const fallback = setup(null, "", "VozInvalida");
  assert.equal(fallback.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, VOZ);
});

test("persona.setup(): respeta flags de entorno (AFECTIVO, VAD_RAPIDO, RESUMPTION, COMPRESION)", () => {
  const prev = { ...process.env };
  process.env.ZELIA_AFECTIVO = "1";
  process.env.ZELIA_VAD_RAPIDO = "0";
  process.env.ZELIA_RESUMPTION = "0";
  process.env.ZELIA_COMPRESION = "0";
  try {
    const res = setup("handle-ignorado");
    assert.equal(res.setup.generationConfig.enableAffectiveDialog, true);
    assert.equal(res.setup.realtimeInputConfig, undefined);
    assert.equal(res.setup.sessionResumption, undefined);
    assert.equal(res.setup.contextWindowCompression, undefined);
  } finally {
    process.env = prev;
  }
});
