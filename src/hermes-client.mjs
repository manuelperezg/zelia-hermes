import { spawn } from "node:child_process";
import { createSemaphore } from "./semaphore.mjs";

/** Sanitiza un nombre de sesión para pasarlo de forma segura al CLI de Hermes. */
export function sanitizarSesion(valor, defaultSesion = "zelia-voz") {
  if (!valor) return defaultSesion;
  const limpio = String(valor).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  return limpio || defaultSesion;
}

/** Crea un ejecutor concurrentemente acotado y cancelable para `hermes chat`. */
export function createHermesRunner({ timeoutMs = 180000, maxConcurrent = 2 } = {}) {
  const semaphore = createSemaphore(maxConcurrent);

  return async function hermesAsk(texto, sesion, signal) {
    try {
      await semaphore.acquire(signal);
    } catch {
      return "Petición cancelada por el usuario.";
    }

    if (signal?.aborted) {
      semaphore.release();
      return "Petición cancelada por el usuario.";
    }

    return new Promise((resolve) => {
      const args = [
        "chat", "-Q", "--oneshot", "--continue", sesion, "--create-if-missing", "-q",
        `[Petición por voz vía Zelia; responde breve, apto para leerse en voz alta, sin markdown]\n${texto}`,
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
        semaphore.release();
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
  };
}
