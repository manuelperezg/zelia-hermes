/** Semáforo asíncrono con soporte de cancelación vía AbortSignal. */
export function createSemaphore(maxConcurrent = 2) {
  let enCurso = 0;
  const cola = [];

  function acquire(signal) {
    if (signal?.aborted) {
      return Promise.reject(new Error("cancelado"));
    }
    if (enCurso < maxConcurrent) {
      enCurso++;
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const entrada = { resolve, reject, cleanup: null };

      const onAbort = () => {
        const idx = cola.indexOf(entrada);
        if (idx !== -1) cola.splice(idx, 1);
        reject(new Error("cancelado"));
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      entrada.cleanup = () => signal?.removeEventListener("abort", onAbort);
      cola.push(entrada);
    });
  }

  function release() {
    enCurso = Math.max(0, enCurso - 1);
    while (enCurso < maxConcurrent && cola.length > 0) {
      const siguiente = cola.shift();
      siguiente.cleanup?.();
      enCurso++;
      siguiente.resolve();
    }
  }

  return {
    acquire,
    release,
    inUse: () => enCurso,
  };
}
