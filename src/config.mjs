import fs from "node:fs";
import path from "node:path";

/** Carga pares CLAVE=VALOR de un archivo .env sin sobrescribir variables existentes. */
export function loadEnvFile(filePath) {
  try {
    const content = fs.readFileSync(filePath, "utf8");
    for (const line of content.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
      if (match && !process.env[match[1]]) {
        process.env[match[1]] = match[2].replace(/^["']|["']$/g, "");
      }
    }
  } catch {
    // .env es opcional si las variables ya vienen del entorno
  }
}

export function loadConfig(baseDir) {
  loadEnvFile(path.join(baseDir, ".env"));

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("Falta GEMINI_API_KEY (ponla en bridge/.env)");
  }

  return {
    apiKey,
    port: Number(process.env.PORT || 8787),
    host: process.env.ZELIA_HOST || "127.0.0.1",
    authToken: process.env.ZELIA_AUTH_TOKEN || "",
    sesionDefault: process.env.ZELIA_HERMES_SESION || "zelia-voz",
    hermesUrl: process.env.ZELIA_HERMES_URL || "",
    hermesTimeoutMs: Number(process.env.HERMES_TIMEOUT_MS || 180000),
    maxClientes: Number(process.env.ZELIA_MAX_CLIENTES || 10),
    maxHermesConcurrentes: Number(process.env.ZELIA_MAX_HERMES || 2),
    maxWsBuffer: Number(process.env.ZELIA_MAX_WS_BUFFER || 65536),
    idleMinutes: Number(process.env.ZELIA_IDLE_MIN ?? 20),
    noAbrirNavegador: process.env.ZELIA_NO_ABRIR === "1",
    memoriaActiva: process.env.ZELIA_MEMORIA !== "0",
    memoriaModelo: process.env.ZELIA_MEMORIA_MODELO || "gemini-2.5-flash",
    geminiUrl: `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`,
  };
}
