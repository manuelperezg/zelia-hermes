import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import {
  sanitizarSesion,
  calcularRmsPcm16,
  createSemaphore,
  esErrorCuotaGemini,
  createBridgeServer,
} from "../bridge-core.mjs";
import { createMemoryStore } from "../src/memory-store.mjs";

// --- Pruebas de utilidades puras ---

test("sanitizarSesion: limpia caracteres peligrosos, limita longitud y aplica default", () => {
  assert.equal(sanitizarSesion("", "zelia-voz"), "zelia-voz");
  assert.equal(sanitizarSesion(null, "zelia-voz"), "zelia-voz");
  assert.equal(sanitizarSesion("mi_sesion-01", "zelia-voz"), "mi_sesion-01");
  assert.equal(sanitizarSesion("../etc/passwd; rm -rf", "zelia-voz"), "etcpasswdrm-rf");
  assert.equal(sanitizarSesion("!!!", "zelia-voz"), "zelia-voz");
  assert.equal(sanitizarSesion("a".repeat(80), "zelia-voz").length, 48);
});

test("calcularRmsPcm16: calcula RMS exacto sobre buffer PCM16 LE", () => {
  assert.equal(calcularRmsPcm16(Buffer.alloc(0)), 0);
  assert.equal(calcularRmsPcm16(Buffer.alloc(64)), 0);

  const buf = Buffer.alloc(8); // 4 muestras = 1000
  for (let i = 0; i < 4; i++) buf.writeInt16LE(1000, i * 2);
  assert.equal(calcularRmsPcm16(buf), 1000);
});

test("createSemaphore: limita concurrencia y soporta cancelación con AbortSignal sin fugas", async () => {
  const sem = createSemaphore(2);
  await sem.acquire();
  await sem.acquire();
  assert.equal(sem.inUse(), 2);

  // Tercer turno queda en cola y lo cancelamos
  const ac = new AbortController();
  const pCancelado = sem.acquire(ac.signal);
  ac.abort();
  await assert.rejects(pCancelado, /cancelado/);

  // Cuarto turno entra en cola y debe avanzar al liberar uno
  let cuartoEntro = false;
  const pCuarto = sem.acquire().then(() => { cuartoEntro = true; });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(cuartoEntro, false);

  sem.release();
  await pCuarto;
  assert.equal(cuartoEntro, true);
  assert.equal(sem.inUse(), 2);

  sem.release();
  sem.release();
  assert.equal(sem.inUse(), 0);
});

// --- Helper: mock de Gemini Live WebSocket Server ---

async function createMockGemini() {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => wss.once("listening", r));
  const { port } = wss.address();
  const connections = [];
  const received = [];

  wss.on("connection", (ws) => {
    const conn = { ws, messages: [] };
    connections.push(conn);
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      conn.messages.push(msg);
      received.push(msg);
      if (msg.setup) {
        ws.send(JSON.stringify({ setupComplete: {} }));
      }
    });
  });

  return {
    url: `ws://127.0.0.1:${port}`,
    connections,
    received,
    close: () => new Promise((r) => wss.close(r)),
  };
}

function waitForMsg(ws, predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout esperando mensaje WS")), timeoutMs);
    const handler = (raw, isBinary) => {
      const val = isBinary ? raw : JSON.parse(raw.toString());
      if (predicate(val, isBinary)) {
        clearTimeout(t);
        ws.off("message", handler);
        resolve(val);
      }
    };
    ws.on("message", handler);
  });
}

// --- Pruebas de integración del puente (con Gemini y Hermes mockeados) ---

test("bridge: sirve archivos estáticos, rechaza 404 y bloquea Origin no autorizado", async () => {
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    hermesAsk: async () => "ok",
    logFn: () => {},
  });
  const port = await bridge.start();
  try {
    for (const p of ["/", "/styles.css", "/app.js", "/worklet.js", "/player-worklet.js"]) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(res.status, 200);
    }
    const notFound = await fetch(`http://127.0.0.1:${port}/no-existe`);
    assert.equal(notFound.status, 404);

    // WebSocket con origin malicioso debe ser rechazado (401)
    await assert.rejects(
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: "https://evil.example" });
        ws.on("open", () => { ws.close(); resolve(); });
        ws.on("error", reject);
      }),
    );
  } finally {
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: retransmite audio binario en ambos sentidos (Browser <-> Gemini)", async () => {
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    hermesAsk: async () => "ok",
    logFn: () => {},
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });
  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");

    // 1. Browser envía PCM16 binario -> Gemini recibe realtimeInput.audio en base64
    const samplePcm = Buffer.from([1, 2, 3, 4, 5, 6]);
    browser.send(samplePcm);
    await new Promise((r) => setTimeout(r, 80));

    const audioMsg = gemini.received.find((m) => m.realtimeInput?.audio);
    assert.ok(audioMsg, "Gemini debe recibir el audio");
    assert.equal(audioMsg.realtimeInput.audio.mimeType, "audio/pcm;rate=16000");
    assert.equal(audioMsg.realtimeInput.audio.data, samplePcm.toString("base64"));

    // 2. Gemini envía audio base64 -> Browser recibe frame binario exacto
    const outPcm = Buffer.from([10, 20, 30, 40]);
    const pBin = waitForMsg(browser, (_m, bin) => bin === true);
    gemini.connections[0].ws.send(JSON.stringify({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { data: outPcm.toString("base64") } }] },
      },
    }));
    const receivedBin = await pBin;
    assert.deepEqual(Buffer.from(receivedBin), outPcm);
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: ejecuta toolCalls en paralelo, aísla ?sesion y soporta toolCallCancellation", async () => {
  const gemini = await createMockGemini();
  const llamadas = [];
  let cancelada = false;

  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    logFn: () => {},
    hermesAsk: async (peticion, sesion, signal) => {
      llamadas.push({ peticion, sesion });
      if (peticion === "lenta") {
        return new Promise((resolve) => {
          const t = setTimeout(() => resolve("tarde"), 5000);
          signal.addEventListener("abort", () => {
            clearTimeout(t);
            cancelada = true;
            resolve("Petición cancelada por el usuario.");
          }, { once: true });
        });
      }
      await new Promise((r) => setTimeout(r, 40));
      return `resp:${peticion}`;
    },
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws?sesion=pepe_tab2`, {
    origin: `http://127.0.0.1:${port}`,
  });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");
    const gSock = gemini.connections[0].ws;

    // 1. Dos llamadas en paralelo + 1 desconocida
    const t0 = Date.now();
    gSock.send(JSON.stringify({
      toolCall: {
        functionCalls: [
          { id: "c1", name: "hermes_ask", args: { peticion: "uno" } },
          { id: "c2", name: "hermes_ask", args: { peticion: "dos" } },
          { id: "c3", name: "inexistente", args: {} },
        ],
      },
    }));

    await new Promise((r) => setTimeout(r, 120));
    const toolResp = gemini.received.find((m) => m.toolResponse);
    assert.ok(toolResp, "Debe devolver toolResponse");
    assert.equal(toolResp.toolResponse.functionResponses.length, 3);
    assert.equal(toolResp.toolResponse.functionResponses[0].response.result, "resp:uno");
    assert.equal(toolResp.toolResponse.functionResponses[1].response.result, "resp:dos");
    assert.equal(toolResp.toolResponse.functionResponses[2].response.error, "función desconocida");
    assert.equal(llamadas[0].sesion, "pepe_tab2");
    assert.ok(Date.now() - t0 < 500, "Debe ejecutarse en paralelo");

    // 2. Cancelación en vuelo (toolCallCancellation)
    gSock.send(JSON.stringify({
      toolCall: {
        functionCalls: [{ id: "c_slow", name: "hermes_ask", args: { peticion: "lenta" } }],
      },
    }));
    await new Promise((r) => setTimeout(r, 30));
    gSock.send(JSON.stringify({ toolCallCancellation: { ids: ["c_slow"] } }));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(cancelada, true, "Debe abortar el AbortSignal del proceso en curso");
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: reanuda sesión transparentemente en goAway sin desconectar al navegador", async () => {
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    hermesAsk: async () => "ok",
    logFn: () => {},
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });
  let browserClosed = false;
  browser.on("close", () => { browserClosed = true; });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");
    const g1 = gemini.connections[0].ws;

    // Gemini envía handle reanudable y luego goAway
    const pReanudada = waitForMsg(browser, (m, bin) => !bin && m.t === "listo" && m.reanudada === true);
    g1.send(JSON.stringify({
      sessionResumptionUpdate: { resumable: true, newHandle: "handle-abc-123" },
    }));
    g1.send(JSON.stringify({ goAway: { timeLeft: "5s" } }));

    await pReanudada;
    assert.equal(browserClosed, false, "El navegador NO debe desconectarse en goAway");
    assert.equal(gemini.connections.length, 2, "Debe abrir una 2da conexión a Gemini");
    assert.deepEqual(
      gemini.connections[1].messages[0].setup.sessionResumption,
      { handle: "handle-abc-123" },
    );
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: respeta límite maxClientes rechazando conexiones excedentes", async () => {
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    maxClientes: 1,
    hermesAsk: async () => "ok",
    logFn: () => {},
  });
  const port = await bridge.start();
  const c1 = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });

  try {
    await waitForMsg(c1, (m, bin) => !bin && m.t === "listo");
    await assert.rejects(
      new Promise((resolve, reject) => {
        const c2 = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });
        c2.on("open", () => { c2.close(); resolve(); });
        c2.on("error", reject);
      }),
    );
  } finally {
    c1.close();
    await bridge.stop();
    await gemini.close();
  }
});

// --- Pruebas de manejo de cuota excedida de Gemini Live ---

test("esErrorCuotaGemini: detecta 429, RESOURCE_EXHAUSTED, quota y rate limit sin falsos positivos", () => {
  assert.equal(esErrorCuotaGemini({ statusCode: 429 }), true);
  assert.equal(esErrorCuotaGemini({ reason: "Quota exceeded for quota metric" }), true);
  assert.equal(esErrorCuotaGemini({ reason: "RESOURCE_EXHAUSTED: rate limit" }), true);
  assert.equal(esErrorCuotaGemini({ message: "Unexpected server response: 429" }), true);
  assert.equal(esErrorCuotaGemini({ code: 429, status: "RESOURCE_EXHAUSTED" }), true);

  // Casos normales o errores transitorios NO son cuota
  assert.equal(esErrorCuotaGemini({ code: 1000, reason: "" }), false);
  assert.equal(esErrorCuotaGemini({ code: 1006, reason: "connection reset" }), false);
  assert.equal(esErrorCuotaGemini({ statusCode: 503, message: "Service Unavailable" }), false);
});

test("bridge: al cerrar Gemini por cuota excedida notifica {t:'cuota'}, cierra con 4029 y NO reintenta", async () => {
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    hermesAsk: async () => "ok",
    logFn: () => {},
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");
    const pCuota = waitForMsg(browser, (m, bin) => !bin && m.t === "cuota");
    const pClose = new Promise((resolve) => browser.once("close", (code) => resolve(code)));

    // Gemini cierra indicando cuota agotada
    gemini.connections[0].ws.close(1011, "You exceeded your current quota (RESOURCE_EXHAUSTED)");

    const msg = await pCuota;
    const closeCode = await pClose;
    assert.equal(msg.t, "cuota");
    assert.match(msg.msg, /cuota/i);
    assert.equal(closeCode, 4029);

    // Esperar brevemente para confirmar que NO intentó reconectar a Gemini
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(gemini.connections.length, 1, "No debe reintentar conexión cuando la cuota está excedida");
  } finally {
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: al recibir HTTP 429 en el handshake de Gemini notifica {t:'cuota'} y NO reintenta", async () => {
  let intentosHandshake = 0;
  const server429 = http.createServer((_req, res) => {
    res.writeHead(429, { "retry-after": "60" });
    res.end("Too Many Requests");
  });
  server429.on("upgrade", (_req, socket) => {
    intentosHandshake++;
    socket.write("HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\nConnection: close\r\n\r\n");
    socket.destroy();
  });
  await new Promise((r) => server429.listen(0, "127.0.0.1", r));
  const port429 = server429.address().port;

  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: `ws://127.0.0.1:${port429}`,
    hermesAsk: async () => "ok",
    logFn: () => {},
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });

  try {
    const pCuota = waitForMsg(browser, (m, bin) => !bin && m.t === "cuota");
    const pClose = new Promise((resolve) => browser.once("close", (code) => resolve(code)));

    const msg = await pCuota;
    const closeCode = await pClose;
    assert.equal(msg.t, "cuota");
    assert.equal(msg.retryAfterSec, 60);
    assert.equal(closeCode, 4029);

    await new Promise((r) => setTimeout(r, 150));
    assert.equal(intentosHandshake, 1, "No debe reintentar handshake tras HTTP 429");
  } finally {
    await bridge.stop();
    await new Promise((r) => server429.close(r));
  }
});

test("bridge: inyecta contexto aprendido en setup y dispara consolidación al cerrar sesión", async () => {
  const gemini = await createMockGemini();
  let consolidatedTranscript = null;

  const mockMemoryStore = {
    formatForPrompt: () => "## CONTEXTO APRENDIDO\n- Prefiere respuestas cortas.",
  };
  const mockConsolidator = {
    consolidate: async (transcript) => {
      consolidatedTranscript = transcript.buildSummary();
      return { ok: true };
    },
  };

  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    hermesAsk: async () => "ok",
    memoryStore: mockMemoryStore,
    memoryConsolidator: mockConsolidator,
    logFn: () => {},
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");

    // Verificar que el setup enviado a Gemini incluye el bloque aprendido
    const sysText = gemini.connections[0].messages[0].setup.systemInstruction.parts[0].text;
    assert.match(sysText, /CONTEXTO APRENDIDO/);
    assert.match(sysText, /Prefiere respuestas cortas/);

    // Simular conversación con interrupción
    const gSock = gemini.connections[0].ws;
    gSock.send(JSON.stringify({ serverContent: { inputTranscription: { text: "Hola Zelia" } } }));
    gSock.send(JSON.stringify({ serverContent: { outputTranscription: { text: "Hola Pepe, te cuento..." }, interrupted: true } }));
    gSock.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    await new Promise((r) => setTimeout(r, 40));

    // Cerrar navegador -> debe disparar consolidación con la transcripción capturada
    browser.close();
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(consolidatedTranscript, "Debe invocar consolidación al cerrar sesión");
    assert.equal(consolidatedTranscript.estadisticas.interrupciones, 1);
    assert.equal(consolidatedTranscript.turnos[0].texto, "Hola Zelia");
  } finally {
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: soporta toolCall zelia_memory en vivo y API REST /api/memory (GET/POST/DELETE)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zelia-api-"));
  const memoryStore = createMemoryStore(dir);
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    hermesAsk: async () => "ok",
    memoryStore,
    logFn: () => {},
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");

    // 1. Gemini invoca zelia_memory para recordar -> notifica al navegador {t:'memoria_actualizada'}
    const pMemUpdate = waitForMsg(browser, (m, bin) => !bin && m.t === "memoria_actualizada");
    gemini.connections[0].ws.send(JSON.stringify({
      toolCall: {
        functionCalls: [{
          id: "m1",
          name: "zelia_memory",
          args: { accion: "recordar", categoria: "glosario", clave: "doters", valor: "Doters es el programa de lealtad" },
        }],
      },
    }));
    await pMemUpdate;
    await new Promise((r) => setTimeout(r, 40));
    const toolResp = gemini.received.find((m) => m.toolResponse);
    assert.equal(toolResp.toolResponse.functionResponses[0].name, "zelia_memory");

    // 2. GET /api/memory devuelve lo guardado
    const getRes = await fetch(`http://127.0.0.1:${port}/api/memory`);
    assert.equal(getRes.status, 200);
    const body1 = await getRes.json();
    assert.equal(body1.profile.glosario.length, 1);
    assert.equal(body1.profile.glosario[0].clave, "doters");

    // 3. POST /api/memory agrega item válido y rechaza secreto con 400
    const postOk = await fetch(`http://127.0.0.1:${port}/api/memory`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoria: "preferencias", clave: "tono", valor: "Directo y breve" }),
    });
    assert.equal(postOk.status, 200);

    const postBad = await fetch(`http://127.0.0.1:${port}/api/memory`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoria: "preferencias", clave: "bad", valor: "AIzaSyD1234567890abcdefghijklmnopqrstuv" }),
    });
    assert.equal(postBad.status, 400);

    // 4. DELETE /api/memory elimina la entrada
    const delRes = await fetch(`http://127.0.0.1:${port}/api/memory?categoria=preferencias&clave=tono`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);
    const body2 = await delRes.json();
    assert.equal(body2.profile.preferencias.length, 0);

    // 5. Sirve /memory-panel.js y /voice-controls.js
    const jsRes = await fetch(`http://127.0.0.1:${port}/memory-panel.js`);
    assert.equal(jsRes.status, 200);
    const vcRes = await fetch(`http://127.0.0.1:${port}/voice-controls.js`);
    assert.equal(vcRes.status, 200);

    // 6. Bloquea Origin malicioso en POST/DELETE /api/memory (anti-CSRF -> 403)
    const csrfPost = await fetch(`http://127.0.0.1:${port}/api/memory`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ categoria: "preferencias", clave: "x", valor: "hack" }),
    });
    assert.equal(csrfPost.status, 403);

    const csrfDel = await fetch(`http://127.0.0.1:${port}/api/memory?categoria=glosario&clave=doters`, {
      method: "DELETE",
      headers: { origin: "https://evil.example" },
    });
    assert.equal(csrfDel.status, 403);
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bridge: permite cancelar un hermes_ask activo desde el navegador ({t:'cancelar_hermes'})", async () => {
  const gemini = await createMockGemini();
  let abortedByBrowser = false;

  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    logFn: () => {},
    hermesAsk: async (_peticion, _sesion, signal) => new Promise((resolve) => {
      const t = setTimeout(() => resolve("tarde"), 5000);
      signal.addEventListener("abort", () => {
        clearTimeout(t);
        abortedByBrowser = true;
        resolve("Petición cancelada por el usuario.");
      }, { once: true });
    }),
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");
    const pTrabajando = waitForMsg(browser, (m, bin) => !bin && m.t === "hermes" && m.estado === "trabajando");

    gemini.connections[0].ws.send(JSON.stringify({
      toolCall: {
        functionCalls: [{ id: "h_cancel_1", name: "hermes_ask", args: { peticion: "consulta larga" } }],
      },
    }));

    const workingMsg = await pTrabajando;
    assert.equal(workingMsg.id, "h_cancel_1");

    const pCancelado = waitForMsg(browser, (m, bin) => !bin && m.t === "hermes" && m.estado === "cancelado");
    browser.send(JSON.stringify({ t: "cancelar_hermes", id: "h_cancel_1" }));

    const cancelledMsg = await pCancelado;
    assert.equal(cancelledMsg.id, "h_cancel_1");
    assert.equal(abortedByBrowser, true);
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: expone /api/metrics en vivo, /api/memory/import (con anti-CSRF) y /audio-devices.js", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zelia-f2-"));
  const memoryStore = createMemoryStore(dir);
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    hermesAsk: async () => "ok",
    memoryStore,
    logFn: () => {},
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");

    // Simular ACTIVITY_END -> primer audio para registrar TTFA
    const gSock = gemini.connections[0].ws;
    gSock.send(JSON.stringify({ voiceActivity: { type: "ACTIVITY_END" } }));
    await new Promise((r) => setTimeout(r, 25));
    const pAudio = waitForMsg(browser, (_m, bin) => bin === true);
    gSock.send(JSON.stringify({
      serverContent: { modelTurn: { parts: [{ inlineData: { data: Buffer.from([1, 2]).toString("base64") } }] } },
    }));
    await pAudio;

    // 1. GET /api/metrics refleja cliente activo y TTFA registrado
    const metRes = await fetch(`http://127.0.0.1:${port}/api/metrics`);
    assert.equal(metRes.status, 200);
    const metrics = await metRes.json();
    assert.equal(metrics.activeClients, 1);
    assert.equal(metrics.ttfa.count, 1);
    assert.ok(metrics.ttfa.lastMs >= 10);

    // 2. POST /api/memory/import funciona desde origen local y bloquea origen externo (403)
    const impBad = await fetch(`http://127.0.0.1:${port}/api/memory/import`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example" },
      body: JSON.stringify({ profile: { preferencias: [] }, episodes: [] }),
    });
    assert.equal(impBad.status, 403);

    const impOk = await fetch(`http://127.0.0.1:${port}/api/memory/import`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({
        profile: { preferencias: [{ clave: "imp1", valor: "Preferencia importada" }] },
        episodes: [{ fecha: "2026-11-27", resumen: "Resumen importado" }],
      }),
    });
    assert.equal(impOk.status, 200);
    const impData = await impOk.json();
    assert.equal(impData.profile.preferencias[0].clave, "imp1");
    assert.equal(impData.episodes.length, 1);

    // 3. Sirve /audio-devices.js
    const devJs = await fetch(`http://127.0.0.1:${port}/audio-devices.js`);
    assert.equal(devJs.status, 200);
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bridge: aplica ?modo=incidente en setup y exige confirmación visual en acciones sensibles", async () => {
  const gemini = await createMockGemini();
  const ejecutadas = [];

  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    confirmacionVisual: true,
    logFn: () => {},
    hermesAsk: async (peticion) => {
      ejecutadas.push(peticion);
      return `hecho:${peticion}`;
    },
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws?modo=incidente`, {
    origin: `http://127.0.0.1:${port}`,
  });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");

    // 1. Setup incluye instrucción de modo incidente
    const sysText = gemini.connections[0].messages[0].setup.systemInstruction.parts[0].text;
    assert.match(sysText, /MODO ACTIVO: INCIDENTE/i);

    const gSock = gemini.connections[0].ws;

    // 2. Acción sensible rechazada por el usuario en pantalla -> NO ejecuta hermesAsk
    const pConfirm1 = waitForMsg(browser, (m, bin) => !bin && m.t === "confirmar_accion");
    gSock.send(JSON.stringify({
      toolCall: {
        functionCalls: [{ id: "act_reject", name: "hermes_ask", args: { peticion: "Borra la tabla temporal" } }],
      },
    }));
    const req1 = await pConfirm1;
    assert.equal(req1.id, "act_reject");
    browser.send(JSON.stringify({ t: "respuesta_confirmacion", id: "act_reject", aprobado: false }));

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(ejecutadas.length, 0, "No debe ejecutar hermesAsk si el usuario rechaza");

    // 3. Acción sensible aprobada por el usuario -> SÍ ejecuta hermesAsk
    const pConfirm2 = waitForMsg(browser, (m, bin) => !bin && m.t === "confirmar_accion");
    gSock.send(JSON.stringify({
      toolCall: {
        functionCalls: [{ id: "act_ok", name: "hermes_ask", args: { peticion: "Despliega hotfix a producción" } }],
      },
    }));
    await pConfirm2;
    browser.send(JSON.stringify({ t: "respuesta_confirmacion", id: "act_ok", aprobado: true }));

    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(ejecutadas, ["Despliega hotfix a producción"]);
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: protege /api/* y /ws con authToken opcional y sirve activos PWA", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zelia-f4-"));
  const memoryStore = createMemoryStore(dir);
  const gemini = await createMockGemini();
  const token = "tok-secreto-123";
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    authToken: token,
    memoryStore,
    hermesAsk: async () => "ok",
    logFn: () => {},
  });
  const port = await bridge.start();

  try {
    // 1. Activos PWA y PresenceOrb disponibles
    for (const p of ["/manifest.json", "/icon.svg", "/sw.js", "/presence-orb.js"]) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(res.status, 200, `${p} debe responder 200`);
    }

    // 2. /api/metrics y /api/memory bloquean sin token (401) y aceptan con Bearer
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/metrics`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/memory`)).status, 401);

    const okMetrics = await fetch(`http://127.0.0.1:${port}/api/metrics`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(okMetrics.status, 200);

    // 3. /ws rechaza sin token y acepta con ?token=
    await assert.rejects(
      new Promise((resolve, reject) => {
        const wsBad = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });
        wsBad.on("open", () => { wsBad.close(); resolve(); });
        wsBad.on("error", reject);
      }),
    );

    const wsOk = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`, {
      origin: `http://127.0.0.1:${port}`,
    });
    await waitForMsg(wsOk, (m, bin) => !bin && m.t === "listo");
    wsOk.close();
  } finally {
    await bridge.stop();
    await gemini.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("bridge: ?modo=reunion inyecta instrucciones de Teams y VAD START_SENSITIVITY_LOW", async () => {
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    hermesAsk: async () => "ok",
    logFn: () => {},
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws?modo=reunion`, {
    origin: `http://127.0.0.1:${port}`,
  });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");
    const setupPayload = gemini.connections[0].messages[0].setup;
    assert.match(setupPayload.systemInstruction.parts[0].text, /MODO ACTIVO: REUNI[OÓ]N TEAMS/i);
    assert.equal(
      setupPayload.realtimeInputConfig.automaticActivityDetection.startOfSpeechSensitivity,
      "START_SENSITIVITY_LOW",
    );
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: reenvía {t:'audio_stream_end'} como realtimeInput.audioStreamEnd: true a Gemini", async () => {
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    hermesAsk: async () => "ok",
    logFn: () => {},
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");
    browser.send(JSON.stringify({ t: "audio_stream_end" }));
    await new Promise((r) => setTimeout(r, 60));

    const endMsg = gemini.received.find((m) => m.realtimeInput?.audioStreamEnd === true);
    assert.ok(endMsg, "Gemini debe recibir realtimeInput.audioStreamEnd: true");
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
  }
});

test("bridge: redacta secretos y PII de hermes_ask antes de enviarlos a Gemini en toolResponse", async () => {
  const gemini = await createMockGemini();
  const bridge = createBridgeServer({
    port: 0,
    geminiUrl: gemini.url,
    logFn: () => {},
    hermesAsk: async () => "Ticket de juan@doters.com con llave AIzaSyD1234567890abcdefghijklmnopqrstuv",
  });
  const port = await bridge.start();
  const browser = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: `http://127.0.0.1:${port}` });

  try {
    await waitForMsg(browser, (m, bin) => !bin && m.t === "listo");
    const pHermesUi = waitForMsg(browser, (m, bin) => !bin && m.t === "hermes" && m.estado === "listo");

    gemini.connections[0].ws.send(JSON.stringify({
      toolCall: {
        functionCalls: [{ id: "sec_1", name: "hermes_ask", args: { peticion: "consulta ticket" } }],
      },
    }));

    const uiMsg = await pHermesUi;
    assert.equal(uiMsg.redactado, true);

    await new Promise((r) => setTimeout(r, 40));
    const toolResp = gemini.received.find((m) => m.toolResponse);
    const sentToGemini = toolResp.toolResponse.functionResponses[0].response.result;
    assert.doesNotMatch(sentToGemini, /juan@doters\.com/);
    assert.doesNotMatch(sentToGemini, /AIzaSyD123/);
    assert.match(sentToGemini, /\[DATO_SENSIBLE_REDACTADO\]/);
  } finally {
    browser.close();
    await bridge.stop();
    await gemini.close();
  }
});
