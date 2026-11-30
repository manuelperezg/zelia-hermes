/** Perfil VAD conservador de Gemini Live para evitar falsos disparos con audio de Teams. */
export function getMeetingVadConfig() {
  return {
    startOfSpeechSensitivity: "START_SENSITIVITY_LOW",
    endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
    prefixPaddingMs: 80,
    silenceDurationMs: 550,
  };
}

/** Preset de aislamiento recomendado para reuniones de Microsoft Teams. */
export function getMeetingAudioPreset() {
  return {
    ptt: true,
    gate: true,
    threshold: 260,
    attackChunks: 2,
    adaptiveFloor: true,
    muteWhileSpeaking: true,
    silentOutput: true,
  };
}
