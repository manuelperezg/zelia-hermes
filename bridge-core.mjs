import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { setup as defaultSetup, MODELO } from "./persona.mjs";
import { createStaticHandler } from "./src/static-files.mjs";
import { createMemoryApiHandler } from "./src/memory-api.mjs";
import { createMetricsCollector } from "./src/metrics-collector.mjs";
import { normalizeMode, getModeInstruction } from "./src/conversation-modes.mjs";
import { isRequestAuthorized } from "./src/auth.mjs";
import { ClientSession } from "./src/client-session.mjs";
import { sanitizarSesion, createHermesRunner } from "./src/hermes-client.mjs";

export { calcularRmsPcm16, AudioLevelTracker } from "./src/audio-metrics.mjs";
export { createSemaphore } from "./src/semaphore.mjs";
export { sanitizarSesion, createHermesRunner } from "./src/hermes-client.mjs";
export { esErrorCuotaGemini, WS_CLOSE_QUOTA_EXCEEDED } from "./src/gemini-errors.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));

/** Crea el servidor HTTP + WebSocket del puente Zelia <-> Hermes. */
export function createBridgeServer({
  port = 8787,
  host = "127.0.0.1",
  geminiUrl,
  sesionDefault = "zelia-voz",
  maxClientes = 10,
  maxWsBuffer = 65536,
  maxColaCtrl = 20,
  pingIntervalMs = 25000,
  publicDir = path.join(DIR, "public"),
  setupFn = defaultSetup,
  modelo = MODELO,
  hermesAsk = createHermesRunner(),
  memoryStore = null,
  memoryConsolidator = null,
  confirmacionVisual = true,
  authToken = "",
  logFn = () => {},
} = {}) {
  const serveStatic = createStaticHandler(publicDir);
  let ultimaActividad = Date.now();
  let actualPort = port;
  let clientCounter = 0;

  const getAllowedOrigins = () => new Set([
    `http://127.0.0.1:${actualPort}`,
    `http://localhost:${actualPort}`,
  ]);
  const handleMemoryApi = createMemoryApiHandler(memoryStore, { getAllowedOrigins });
  const metrics = createMetricsCollector();

  const touch = () => { ultimaActividad = Date.now(); };

  const server = http.createServer((req, res) => {
    touch();
    const pathname = (req.url || "/").split("?")[0];
    if (pathname === "/api/metrics" || pathname === "/api/memory" || pathname === "/api/memory/import") {
      if (!isRequestAuthorized(req, authToken)) {
        res.writeHead(401, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "No autorizado" }));
        return;
      }
    }
    if (pathname === "/api/metrics" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(metrics.getSnapshot()));
      return;
    }
    if (pathname === "/api/memory" || pathname === "/api/memory/import") {
      handleMemoryApi(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500).end();
      });
      return;
    }
    serveStatic(req, res);
  });

  const wss = new WebSocketServer({
    server,
    path: "/ws",
    verifyClient: ({ req }) => {
      if (wss.clients.size >= maxClientes) return false;
      if (!isRequestAuthorized(req, authToken)) return false;
      const origin = req.headers.origin || "";
      if (authToken) return true; // En modo con token (p. ej. LAN/TLS), el token autentica el origen
      return origin === `http://127.0.0.1:${actualPort}` || origin === `http://localhost:${actualPort}`;
    },
  });
  wss.on("error", () => {});

  const pingTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      try { client.ping(); } catch {}
    }
  }, pingIntervalMs);
  pingTimer.unref?.();

  wss.on("connection", (browser, req) => {
    const urlObj = new URL(req.url || "/ws", `http://127.0.0.1:${actualPort}`);
    const sesionHermes = sanitizarSesion(urlObj.searchParams.get("sesion"), sesionDefault);
    const modo = normalizeMode(urlObj.searchParams.get("modo"));
    const voz = urlObj.searchParams.get("voz") || null;
    const learnedContext = memoryStore?.formatForPrompt?.() || "";
    const modeContext = getModeInstruction(modo);
    const extraContext = [learnedContext, modeContext].filter(Boolean).join("\n\n");

    const session = new ClientSession({
      id: ++clientCounter,
      browser,
      sesionHermes,
      modo,
      confirmacionVisual,
      geminiUrl,
      setupFn: (resumeHandle) => setupFn(resumeHandle, extraContext, voz, modo),
      modelo,
      maxWsBuffer,
      maxColaCtrl,
      hermesAsk,
      memoryStore,
      metrics,
      logFn,
      onActivity: touch,
      onSessionEnd: (transcript) => {
        memoryConsolidator?.consolidate?.(transcript)?.catch?.(() => {});
      },
    });
    session.start();
  });

  async function start() {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        actualPort = server.address().port;
        resolve();
      });
    });
    return actualPort;
  }

  async function stop() {
    clearInterval(pingTimer);
    for (const client of wss.clients) {
      try { client.terminate(); } catch {}
    }
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    wss,
    start,
    stop,
    getUltimaActividad: () => ultimaActividad,
  };
}
