const CUOTA_RE = /quota|resource_exhausted|rate[\s_-]?limit|too many requests|\b429\b/i;

export const WS_CLOSE_QUOTA_EXCEEDED = 4029;

/** Detecta si un error HTTP, cierre WebSocket o payload JSON corresponde a cuota excedida en Gemini Live. */
export function esErrorCuotaGemini({ code, reason, statusCode, status, message } = {}) {
  if (statusCode === 429 || code === 429) return true;
  if (String(status || "").toUpperCase() === "RESOURCE_EXHAUSTED") return true;
  if (reason && CUOTA_RE.test(String(reason))) return true;
  if (message && CUOTA_RE.test(String(message))) return true;
  return false;
}

export function buildQuotaPayload(detalle, retryAfterSec = null) {
  const extra = retryAfterSec ? ` Reintenta en ~${retryAfterSec}s.` : "";
  return {
    t: "cuota",
    msg: `Cuota de Gemini Live excedida.${extra} Revisa tu plan o límites en Google AI Studio.`,
    detalle: String(detalle || "").slice(0, 200),
    retryAfterSec,
  };
}
