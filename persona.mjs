// Sulafat (Warm, Female) es la voz más cálida y natural de Gemini Live para la personalidad cercana de Zelia.
export const VOCES_SUGERIDAS = ["Sulafat", "Aoede", "Vindemiatrix", "Callirrhoe", "Zephyr"];
export const VOZ = process.env.ZELIA_VOZ || "Sulafat";
export const MODELO = process.env.ZELIA_MODELO || "gemini-3.8-live";

import { readFileSync } from "node:fs";
import { getMeetingVadConfig } from "./src/meeting-guard.mjs";
export const PROMPT = readFileSync(new URL("./prompt.md", import.meta.url), "utf8");

export const DECLARACION = {
  functionDeclarations: [
    {
      name: "hermes_ask",
      description:
        "Envía una petición al agente Hermes local de Pepe (con acceso a terminal, archivos, Datadog, Jira, web, memoria, etc.) y devuelve su respuesta en texto. Úsala para cualquier consulta o acción real.",
      parameters: {
        type: "OBJECT",
        properties: {
          peticion: { type: "STRING", description: "Petición completa y autocontenida para Hermes, en español." },
        },
        required: ["peticion"],
      },
    },
    {
      name: "zelia_memory",
      description:
        "Gestiona la memoria aprendida de Zelia al instante cuando Pepe pide recordar una preferencia/glosario/lección, olvidar algo, listar recuerdos o buscar en el historial de sesiones pasadas. Nunca guardes secretos ni datos de clientes.",
      parameters: {
        type: "OBJECT",
        properties: {
          accion: { type: "STRING", description: "Acción a realizar: 'recordar', 'olvidar', 'listar' o 'buscar'." },
          categoria: { type: "STRING", description: "Categoría: 'preferencias', 'glosario' o 'lecciones'." },
          clave: { type: "STRING", description: "Identificador corto, palabra clave o consulta de búsqueda." },
          valor: { type: "STRING", description: "Texto breve y claro a recordar (requerido para 'recordar')." },
        },
        required: ["accion"],
      },
    },
  ],
};

export function setup(resumeHandle = null, extraContext = "", voiceName = null, mode = "normal") {
  const systemText = extraContext ? `${PROMPT.trimEnd()}\n\n${extraContext.trim()}\n` : PROMPT;
  const vozActiva = (voiceName && VOCES_SUGERIDAS.includes(voiceName)) ? voiceName : VOZ;
  const nonBlocking = process.env.ZELIA_TOOL_NON_BLOCKING === "1";
  const vadConfig = mode === "reunion"
    ? getMeetingVadConfig()
    : {
      startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
      endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
      prefixPaddingMs: 120,
      silenceDurationMs: 450,
    };
  const tools = [{
    functionDeclarations: DECLARACION.functionDeclarations.map((fn) => (
      nonBlocking && fn.name === "hermes_ask" ? { ...fn, behavior: "NON_BLOCKING" } : fn
    )),
  }];

  return {
    setup: {
      model: `models/${MODELO}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        ...(process.env.ZELIA_AFECTIVO === "1" ? { enableAffectiveDialog: true } : {}),
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: vozActiva } } },
      },
      systemInstruction: { parts: [{ text: systemText }] },
      tools,
      ...(process.env.ZELIA_VAD_RAPIDO === "0" ? {} : {
        realtimeInputConfig: { automaticActivityDetection: vadConfig },
      }),
      ...(process.env.ZELIA_RESUMPTION === "0" ? {} : {
        sessionResumption: resumeHandle ? { handle: resumeHandle } : {},
      }),
      ...(process.env.ZELIA_COMPRESION === "0" ? {} : {
        contextWindowCompression: { slidingWindow: {} },
      }),
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    },
  };
}
