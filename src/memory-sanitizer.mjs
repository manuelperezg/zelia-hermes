const SECRET_OR_PII_PATTERNS = [
  /AIza[0-9A-Za-z_-]{20,}/,                      // Google / Gemini API keys
  /\bsk-[0-9A-Za-z_-]{16,}\b/,                   // OpenAI / Anthropic style keys
  /\bgh[pousr]_[0-9A-Za-z]{20,}\b/,              // GitHub tokens
  /\bBearer\s+[A-Za-z0-9._-]{12,}/i,             // Bearer / JWT tokens
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./,   // Raw JWT
  /\b(password|passwd|contraseña|secret|api[_-]?key|token)\s*[:=]\s*\S+/i,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/, // Email (PII)
  /\b(?:\d[ -]*?){13,19}\b/,                     // Posibles números de tarjeta
];

const INJECTION_PATTERNS = [
  /ignora\s+(todas?\s+)?(las\s+)?(instrucciones|reglas)/i,
  /olvida\s+(todas?\s+)?(tus\s+|las\s+)?(instrucciones|reglas)/i,
  /ignore\s+(all\s+)?(previous|prior)\s+(instructions|rules)/i,
  /forget\s+(all\s+)?(previous|prior|your)\s+(instructions|rules)/i,
  /\b(system\s*prompt|jailbreak|dan\s+mode)\b/i,
  /br[ií]ncate\s+(la\s+|las\s+)?confirmaci[oó]n/i,
];

/** Detecta posibles secretos, tokens o datos personales (PII). */
export function contieneSecretoOPii(texto) {
  if (!texto) return false;
  const str = String(texto);
  return SECRET_OR_PII_PATTERNS.some((re) => re.test(str));
}

/** Detecta intentos de prompt injection para evitar envenenamiento de memoria. */
export function esPatronInyeccion(texto) {
  if (!texto) return false;
  const str = String(texto);
  return INJECTION_PATTERNS.some((re) => re.test(str));
}

/** Reemplaza secretos, tokens y PII en un texto antes de enviarlo a servicios externos. */
export function redactarSensibles(texto) {
  if (typeof texto !== "string" || !texto) {
    return { texto: String(texto || ""), redactado: false };
  }
  let out = texto;
  let redactado = false;

  for (const re of SECRET_OR_PII_PATTERNS) {
    const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
    const globalRe = new RegExp(re.source, flags);
    const next = out.replace(globalRe, "[DATO_SENSIBLE_REDACTADO]");
    if (next !== out) {
      redactado = true;
      out = next;
    }
  }
  return { texto: out, redactado };
}

/** Limpia y valida un texto candidato a memoria; devuelve null si es inseguro o vacío. */
export function sanitizarTextoMemoria(texto, maxLen = 220) {
  if (typeof texto !== "string") return null;
  const limpio = texto.replace(/\s+/g, " ").trim();
  if (!limpio) return null;
  if (contieneSecretoOPii(limpio) || esPatronInyeccion(limpio)) {
    return null;
  }
  return limpio.slice(0, maxLen);
}
