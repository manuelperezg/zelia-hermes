// Punto de entrada del puente local: navegador <-> Gemini Live (Zelia) <-> Hermes.
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MODELO } from "./persona.mjs";
import { loadConfig } from "./src/config.mjs";
import { createFileLogger } from "./src/logger.mjs";
import { createMemoryStore } from "./src/memory-store.mjs";
import { createMemoryConsolidator } from "./src/memory-consolidator.mjs";
import { createBridgeServer, createHermesRunner } from "./bridge-core.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));

let config;
try {
  config = loadConfig(DIR);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const logger = createFileLogger(path.join(DIR, "sesiones.log"));
const memoryStore = config.memoriaActiva ? createMemoryStore(path.join(DIR, "memory")) : null;
const memoryConsolidator = memoryStore
  ? createMemoryConsolidator({
    store: memoryStore,
    apiKey: config.apiKey,
    model: config.memoriaModelo,
    log: logger.log,
  })
  : null;

const bridge = createBridgeServer({
  port: config.port,
  host: config.host,
  geminiUrl: config.geminiUrl,
  authToken: config.authToken,
  sesionDefault: config.sesionDefault,
  maxClientes: config.maxClientes,
  maxWsBuffer: config.maxWsBuffer,
  hermesAsk: createHermesRunner({
    timeoutMs: config.hermesTimeoutMs,
    maxConcurrent: config.maxHermesConcurrentes,
    endpointUrl: config.hermesUrl,
  }),
  memoryStore,
  memoryConsolidator,
  logFn: logger.log,
});

const appUrl = `http://${config.host}:${config.port}`;

function openBrowser() {
  if (config.noAbrirNavegador) return;
  const [cmd, args] = process.platform === "win32"
    ? ["cmd", ["/c", "start", "", appUrl]]
    : process.platform === "darwin"
      ? ["open", [appUrl]]
      : ["xdg-open", [appUrl]];
  spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

async function shutdown() {
  logger.close();
  await bridge.stop();
  process.exit(0);
}

bridge.start()
  .then(() => {
    console.log(`Zelia <-> Hermes en ${appUrl}  (modelo ${MODELO})`);
    openBrowser();
  })
  .catch((err) => {
    if (err.code === "EADDRINUSE") {
      console.log(`Zelia ya está corriendo en ${appUrl}; abriendo la página.`);
      openBrowser();
      setTimeout(() => process.exit(0), 300);
    } else {
      throw err;
    }
  });

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGBREAK", shutdown);

if (config.idleMinutes > 0) {
  setInterval(() => {
    const idleMs = Date.now() - bridge.getUltimaActividad();
    if (bridge.wss.clients.size === 0 && idleMs > config.idleMinutes * 60000) {
      console.log(`Sin uso por ${config.idleMinutes} min: apagando.`);
      shutdown();
    }
  }, 30000).unref?.();
}
