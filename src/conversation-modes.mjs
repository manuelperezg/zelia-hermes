export const CONVERSATION_MODES = ["normal", "incidente", "arquitectura", "silencioso"];

const MODE_INSTRUCTIONS = {
  normal: "",
  incidente: [
    "## MODO ACTIVO: INCIDENTE",
    "- Respuestas ultra-concisas y directas: primero severidad, impacto y acción de mitigación.",
    "- Cero bromas ni rodeos hasta que el incidente esté contenido.",
  ].join("\n"),
  arquitectura: [
    "## MODO ACTIVO: ARQUITECTURA",
    "- Profundiza en decisiones técnicas, trade-offs, riesgos y escalabilidad.",
    "- Mantén claridad hablada, pero ofrece análisis estructurado y criterio técnico.",
  ].join("\n"),
  silencioso: [
    "## MODO ACTIVO: SILENCIOSO",
    "- Pepe está en modo silencioso leyendo tus respuestas en pantalla (sin audio).",
    "- Sé muy breve, clara y fácil de escanear visualmente.",
  ].join("\n"),
};

export function normalizeMode(mode) {
  const clean = String(mode || "").trim().toLowerCase();
  return CONVERSATION_MODES.includes(clean) ? clean : "normal";
}

export function getModeInstruction(mode) {
  return MODE_INSTRUCTIONS[normalizeMode(mode)] || "";
}
