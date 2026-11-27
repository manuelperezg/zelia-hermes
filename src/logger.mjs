import fs from "node:fs";

const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** Crea un logger asíncrono con rotación simple al superar 5 MB al arranque. */
export function createFileLogger(logPath) {
  try {
    if (fs.existsSync(logPath) && fs.statSync(logPath).size > MAX_LOG_BYTES) {
      fs.renameSync(logPath, `${logPath}.1`);
    }
  } catch {
    // Ignorar error de rotación si el archivo está en uso
  }

  const stream = fs.createWriteStream(logPath, { flags: "a" });
  stream.on("error", () => {});

  function log(sessionId, message) {
    const ts = new Date().toLocaleString("sv-SE", { timeZone: "America/Mexico_City" });
    stream.write(`${ts} [${sessionId}] ${message}\n`);
  }

  function close() {
    try { stream.end(); } catch {}
  }

  return { log, close };
}
