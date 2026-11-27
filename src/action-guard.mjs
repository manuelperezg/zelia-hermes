const SENSITIVE_ACTION_PATTERNS = [
  /\b(borra|borrar|elimina|eliminar|remueve|remover|suprime|suprimir|destruye|destruir|drop\s+table|truncate|rm\s+-rf|delete)\b/i,
  /\b(despliega|desplegar|deploy|release|rollback|revertir|reinicia|reiniciar|restart|apaga|apagar|mata\s+el\s+proceso)\b/i,
  /\b(env[ií]a|enviar|manda|mandar|publica|publicar|postea|postear)\b.*\b(correo|email|mail|mensaje|slack|whatsapp|pr|comentario|ticket)\b/i,
  /\b(paga|pagar|transfiere|transferir|cobra|cobrar|reembolsa|reembolsar)\b/i,
  /\b(sobrescribe|sobrescribir|cambia\s+permisos|chmod|chown|revoke|revoca|revocar|git\s+push\s+--force|push\s+-f)\b/i,
];

/**
 * Determina si una petición a `hermes_ask` implica una acción destructiva,
 * de despliegue, financiera o con efectos externos que requiere confirmación visual.
 */
export function esAccionSensible(peticion) {
  if (!peticion) return false;
  const text = String(peticion);
  return SENSITIVE_ACTION_PATTERNS.some((re) => re.test(text));
}
