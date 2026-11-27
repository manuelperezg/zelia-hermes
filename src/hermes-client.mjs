import { spawn } from "node:child_process";
import { createSemaphore } from "./semaphore.mjs";

const VOICE_PREFIX = "[Petición por voz vía Zelia; responde breve, apto para leerse en voz alta, sin markdown]\n";

/** Sanitiza un nombre de sesión para pasarlo de forma segura al CLI de Hermes. */
export function sanitizarSesion(valor, defaultSesion = "zelia-voz") {
  if (!valor) return defaultSesion;
  const limpio = String(valor).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  return limpio || defaultSesion;
}

async function askViaHttp({ endpointUrl, texto, sesion, timeoutMs, signal, fetchFn }) {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchFn(endpointUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: `${VOICE_PREFIX}${texto}`, session: sesion }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const out = String(data?.response ?? data?.result ?? data?.text ?? "").trim();
    return out || "Hermes devolvió una respuesta vacía.";
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

function askViaCli({ texto, sesion, timeoutMs, signal }) {
  return new Promise((resolve) => {
    const args = [
      "chat", "-Q", "--oneshot", "--continue", sesion, "--create-if-missing", "-q",
      `${VOICE_PREFIX}${texto}`,
    ];
    const proc = spawn("hermes", args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    let finished = false;

    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const onAbort = () => {
      try { proc.kill(); } catch {}
      finish("Petición cancelada por el usuario.");
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      finish("Hermes tardó demasiado y cancelé la espera.");
    }, timeoutMs);

    proc.stdout.on("data", (chunk) => { stdout += chunk; });
    proc.stderr.on("data", (chunk) => { stderr += chunk; });
    proc.on("close", (code) => {
      const cleaned = stdout.replace(/\r/g, "").replace(/\n?session_id:.*$/im, "").trim();
      finish(cleaned || `Hermes no devolvió respuesta (código ${code}). ${stderr.slice(-300)}`);
    });
    proc.on("error", (err) => finish(`No pude ejecutar Hermes: ${err.message}`));
  });
}

/**
 * Crea un ejecutor concurrentemente acotado y cancelable para Hermes.
 * Si se configura `endpointUrl`, consulta el daemon HTTP local (sin cold-start)
 * y opcionalmente hace fallback al CLI si el daemon no responde.
 */
export function createHermesRunner({
  timeoutMs = 180000,
  maxConcurrent = 2,
  endpointUrl = "",
  fallbackToCli = true,
  fetchFn = globalThis.fetch,
} = {}) {
  const semaphore = createSemaphore(maxConcurrent);

  return async function hermesAsk(texto, sesion, signal) {
    try {
      await semaphore.acquire(signal);
    } catch {
      return "Petición cancelada por el usuario.";
    }

    try {
      if (signal?.aborted) {
        return "Petición cancelada por el usuario.";
      }

      if (endpointUrl) {
        try {
          return await askViaHttp({ endpointUrl, texto, sesion, timeoutMs, signal, fetchFn });
        } catch (err) {
          if (signal?.aborted) return "Petición cancelada por el usuario.";
          if (!fallbackToCli) return `Error consultando daemon Hermes: ${err.message}`;
        }
      }

      return await askViaCli({ texto, sesion, timeoutMs, signal });
    } finally {
      semaphore.release();
    }
  };
}
