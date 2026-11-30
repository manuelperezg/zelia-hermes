import test from "node:test";
import assert from "node:assert/strict";
import { CONVERSATION_MODES, normalizeMode, getModeInstruction } from "../src/conversation-modes.mjs";
import { getMeetingVadConfig, getMeetingAudioPreset } from "../src/meeting-guard.mjs";
import { setup } from "../persona.mjs";

test("meeting-mode: registra modo 'reunion' con instrucciones de aislamiento de Teams", () => {
  assert.ok(CONVERSATION_MODES.includes("reunion"));
  assert.equal(normalizeMode("REUNION"), "reunion");
  const inst = getModeInstruction("reunion");
  assert.match(inst, /REUNI[OÓ]N TEAMS/i);
  assert.match(inst, /terceros|ignora/i);
});

test("meeting-guard: provee perfil VAD conservador y preset PTT + solo texto", () => {
  const vad = getMeetingVadConfig();
  assert.equal(vad.startOfSpeechSensitivity, "START_SENSITIVITY_LOW");
  assert.equal(vad.silenceDurationMs, 550);

  const preset = getMeetingAudioPreset();
  assert.equal(preset.ptt, true);
  assert.equal(preset.silentOutput, true);
  assert.ok(preset.threshold >= 240);
  assert.ok(preset.attackChunks >= 2);
});

test("persona.setup(): aplica START_SENSITIVITY_LOW cuando el modo es 'reunion'", () => {
  const normalSetup = setup(null, "", null, "normal");
  assert.equal(
    normalSetup.setup.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity,
    "START_SENSITIVITY_HIGH",
  );

  const meetingSetup = setup(null, "", null, "reunion");
  assert.equal(
    meetingSetup.setup.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity,
    "START_SENSITIVITY_LOW",
  );
  assert.equal(
    meetingSetup.setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs,
    550,
  );
});
