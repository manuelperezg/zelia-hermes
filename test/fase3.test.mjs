import test from "node:test";
import assert from "node:assert/strict";
import {
  CONVERSATION_MODES,
  normalizeMode,
  getModeInstruction,
} from "../src/conversation-modes.mjs";
import { esAccionSensible } from "../src/action-guard.mjs";

test("conversation-modes: normaliza modos válidos y genera instrucciones específicas", () => {
  assert.ok(CONVERSATION_MODES.includes("normal"));
  assert.ok(CONVERSATION_MODES.includes("incidente"));
  assert.ok(CONVERSATION_MODES.includes("arquitectura"));
  assert.ok(CONVERSATION_MODES.includes("silencioso"));

  assert.equal(normalizeMode("INCIDENTE"), "incidente");
  assert.equal(normalizeMode("desconocido"), "normal");
  assert.equal(normalizeMode(null), "normal");

  assert.equal(getModeInstruction("normal"), "");
  assert.match(getModeInstruction("incidente"), /severidad|impacto|concis/i);
  assert.match(getModeInstruction("arquitectura"), /trade-off|técnic|arquitectura/i);
  assert.match(getModeInstruction("silencioso"), /pantalla|breve|silencioso/i);
});

test("action-guard: detecta acciones destructivas/externas y permite consultas de solo lectura", () => {
  // Acciones sensibles que SÍ requieren confirmación visual
  assert.equal(esAccionSensible("Borra el archivo temporal de prod"), true);
  assert.equal(esAccionSensible("Despliega la rama main a producción"), true);
  assert.equal(esAccionSensible("Envía un correo al equipo de pagos"), true);
  assert.equal(esAccionSensible("Ejecuta git push --force en origin"), true);
  assert.equal(esAccionSensible("Elimina el ticket DOT-123 de Jira"), true);
  assert.equal(esAccionSensible("Haz rollback del servicio checkout"), true);

  // Consultas de solo lectura que NO deben bloquearse
  assert.equal(esAccionSensible("Revisa los logs de errores 500 en producción"), false);
  assert.equal(esAccionSensible("Consulta los monitores de Datadog"), false);
  assert.equal(esAccionSensible("Lista los PRs abiertos en GitHub"), false);
  assert.equal(esAccionSensible("Qué correos nuevos tengo de hoy"), false);
});
