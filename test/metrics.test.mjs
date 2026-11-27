import test from "node:test";
import assert from "node:assert/strict";
import { createMetricsCollector } from "../src/metrics-collector.mjs";

test("metrics-collector: calcula promedios de TTFA, Hermes, drops, reconexiones y clientes", () => {
  const m = createMetricsCollector({ maxSamples: 3 });

  m.clientConnected();
  m.clientConnected();
  m.clientDisconnected();

  m.recordTtfa(400);
  m.recordTtfa(600);
  m.recordTtfa(800);
  m.recordTtfa(1000); // ventana de 3 -> [600, 800, 1000] -> avg 800

  m.recordHermes({ durMs: 1200, cancelled: false });
  m.recordHermes({ durMs: 1800, cancelled: true });
  m.recordAudioDrop();
  m.recordAudioDrop();
  m.recordReconnect();
  m.recordQuotaError();

  const snap = m.getSnapshot();
  assert.equal(snap.activeClients, 1);
  assert.equal(snap.totalSessions, 2);
  assert.equal(snap.ttfa.lastMs, 1000);
  assert.equal(snap.ttfa.avgMs, 800);
  assert.equal(snap.ttfa.count, 4);
  assert.equal(snap.hermes.count, 2);
  assert.equal(snap.hermes.cancelled, 1);
  assert.equal(snap.hermes.avgMs, 1500);
  assert.equal(snap.audioDrops, 2);
  assert.equal(snap.reconnects, 1);
  assert.equal(snap.quotaErrors, 1);
  assert.equal(typeof snap.uptimeSec, "number");
});
