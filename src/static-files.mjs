import fs from "node:fs";
import path from "node:path";

const ROUTES = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/styles.css": { file: "styles.css", type: "text/css; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/memory-panel.js": { file: "memory-panel.js", type: "text/javascript; charset=utf-8" },
  "/voice-controls.js": { file: "voice-controls.js", type: "text/javascript; charset=utf-8" },
  "/audio-devices.js": { file: "audio-devices.js", type: "text/javascript; charset=utf-8" },
  "/presence-orb.js": { file: "presence-orb.js", type: "text/javascript; charset=utf-8" },
  "/worklet.js": { file: "worklet.js", type: "text/javascript; charset=utf-8" },
  "/player-worklet.js": { file: "player-worklet.js", type: "text/javascript; charset=utf-8" },
  "/manifest.json": { file: "manifest.json", type: "application/manifest+json; charset=utf-8" },
  "/icon.svg": { file: "icon.svg", type: "image/svg+xml; charset=utf-8" },
  "/sw.js": { file: "sw.js", type: "text/javascript; charset=utf-8" },
};

/** Precarga archivos estáticos en memoria para evitar I/O síncrono por petición. */
export function createStaticHandler(publicDir) {
  const cache = new Map();
  for (const [route, meta] of Object.entries(ROUTES)) {
    const filePath = path.join(publicDir, meta.file);
    if (fs.existsSync(filePath)) {
      cache.set(route, { body: fs.readFileSync(filePath), type: meta.type });
    }
  }

  return function serveStatic(req, res) {
    const pathname = (req.url || "/").split("?")[0];
    const entry = cache.get(pathname);
    if (!entry) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": entry.type, "cache-control": "no-cache" });
    res.end(entry.body);
  };
}
