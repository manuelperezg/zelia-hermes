import crypto from "node:crypto";

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Valida un token opcional (ZELIA_AUTH_TOKEN) en peticiones HTTP o handshake WebSocket.
 * Acepta: Authorization: Bearer <token>, x-zelia-token: <token>, o ?token=<token>.
 */
export function isRequestAuthorized(req, expectedToken) {
  if (!expectedToken) return true;

  const authHeader = req?.headers?.authorization || "";
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch && safeEqual(bearerMatch[1].trim(), expectedToken)) {
    return true;
  }

  const customHeader = req?.headers?.["x-zelia-token"];
  if (customHeader && safeEqual(String(customHeader).trim(), expectedToken)) {
    return true;
  }

  try {
    const urlObj = new URL(req?.url || "/", "http://127.0.0.1");
    const queryToken = urlObj.searchParams.get("token");
    if (queryToken && safeEqual(queryToken, expectedToken)) {
      return true;
    }
  } catch {
    // URL inválida
  }

  return false;
}
