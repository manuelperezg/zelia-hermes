const MAX_BODY_BYTES = 16384;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > MAX_BODY_BYTES) {
        reject(new Error("Payload demasiado grande"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("JSON inválido"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

/** Maneja GET / POST / DELETE sobre /api/memory para el panel lateral de la UI. */
export function createMemoryApiHandler(memoryStore, { getAllowedOrigins } = {}) {
  return async function handleMemoryApi(req, res) {
    if (!memoryStore) {
      return sendJson(res, 503, { error: "Memoria desactivada" });
    }

    if (req.method === "POST" || req.method === "DELETE") {
      const origin = req.headers?.origin;
      if (origin && getAllowedOrigins) {
        const allowed = getAllowedOrigins();
        if (!allowed.has(origin)) {
          return sendJson(res, 403, { error: "Origin no autorizado" });
        }
      }
    }

    const urlObj = new URL(req.url || "/api/memory", "http://127.0.0.1");

    if (req.method === "GET") {
      return sendJson(res, 200, memoryStore.getSnapshot());
    }

    if (req.method === "POST" && urlObj.pathname === "/api/memory/import") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      const stats = memoryStore.importSnapshot(body, { replace: Boolean(body?.replace) });
      return sendJson(res, 200, { stats, ...memoryStore.getSnapshot() });
    }

    if (req.method === "POST") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      const saved = memoryStore.rememberItem({
        categoria: body.categoria,
        clave: body.clave,
        valor: body.valor,
      });
      if (!saved.ok) {
        return sendJson(res, 400, { error: saved.reason });
      }
      return sendJson(res, 200, { saved, ...memoryStore.getSnapshot() });
    }

    if (req.method === "DELETE") {
      const ep = urlObj.searchParams.get("episodio");
      if (ep !== null) {
        memoryStore.deleteEpisode(Number(ep));
        return sendJson(res, 200, memoryStore.getSnapshot());
      }
      const categoria = urlObj.searchParams.get("categoria");
      const clave = urlObj.searchParams.get("clave");
      if (!clave) {
        return sendJson(res, 400, { error: "Falta parámetro clave" });
      }
      memoryStore.forgetItem({ categoria, clave });
      return sendJson(res, 200, memoryStore.getSnapshot());
    }

    return sendJson(res, 405, { error: "Método no permitido" });
  };
}
