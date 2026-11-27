import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { setup as defaultSetup, MODELO } from "./persona.mjs";
import { createStaticHandler } from "./src/static-files.mjs";
import { createMemoryApiHandler } from "./src/memory-api.mjs";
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
  logFn = () => {},
} = {}) {
  const serveStatic = createStaticHandler(publicDir);
  const handleMemoryApi = createMemoryApiHandler(memoryStore);
  let ultimaActividad = Date.now();
  let actualPort = port;
  let clientCounter = 0;

  const touch = () => { ultimaActividad = Date.now(); };

  const server = http.createServer((req, res) => {
    touch();
    const pathname = (req.url || "/").split("?")[0];
    if (pathname === "/api/memory") {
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
      const origin = req.headers.origin || "";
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
    const learnedContext = memoryStore?.formatForPrompt?.() || "";

    const session = new ClientSession({
      id: ++clientCounter,
      browser,
      sesionHermes,
      geminiUrl,
      setupFn: (resumeHandle) => setupFn(resumeHandle, learnedContext),
      modelo,
      maxWsBuffer,
      maxColaCtrl,
      hermesAsk,
      memoryStore,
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
