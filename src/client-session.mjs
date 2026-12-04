import { WebSocket } from "ws";
import { AudioLevelTracker } from "./audio-metrics.mjs";
import { WS_CLOSE_QUOTA_EXCEEDED } from "./gemini-errors.mjs";
import { GeminiSession } from "./gemini-session.mjs";
import { SessionTranscript } from "./session-transcript.mjs";
import { executeMemoryTool } from "./memory-tool.mjs";
import { redactarSensibles } from "./memory-sanitizer.mjs";
import { normalizeMode, getModeInstruction } from "./conversation-modes.mjs";
import { esAccionSensible } from "./action-guard.mjs";

/**
 * Orquesta una conexión individual de navegador:
 * Browser WS <-> GeminiSession <-> hermesAsk (con cancelación y métricas).
 */
export class ClientSession {
  constructor({
    id,
    browser,
    sesionHermes,
    modo = "normal",
    confirmacionVisual = true,
    geminiUrl,
    setupFn,
    modelo,
    maxWsBuffer,
    maxColaCtrl,
    hermesAsk,
    memoryStore,
    metrics,
    logFn,
    onActivity,
    onSessionEnd,
  }) {
    this.id = id;
    this.browser = browser;
    this.sesionHermes = sesionHermes;
    this.modo = normalizeMode(modo);
    this.confirmacionVisual = confirmacionVisual;
    this.modelo = modelo;
    this.maxWsBuffer = maxWsBuffer;
    this.hermesAsk = hermesAsk;
    this.memoryStore = memoryStore;
    this.metrics = metrics;
    this.logFn = logFn;
    this.onActivity = onActivity;
    this.onSessionEnd = onSessionEnd;

    this.startedAt = Date.now();
    this.audioInCount = 0;
    this.firstAudioOutSent = false;
    this.activityEndAt = 0;
    this.levelTracker = new AudioLevelTracker(3000);
    this.activeTools = new Map(); // fc.id -> AbortController
    this.pendingConfirmations = new Map(); // fc.id -> (approved: boolean) => void
    this.transcript = new SessionTranscript();

    this.gemini = new GeminiSession({
      geminiUrl,
      setupFn,
      maxWsBuffer,
      maxColaCtrl,
      log: (msg) => this.#log(msg),
      handlers: {
        onReady: ({ resumed }) => this.#sendJson({ t: "listo", modelo: this.modelo, reanudada: resumed }),
        onStatus: (msg) => this.#sendJson({ t: "estado", msg }),
        onError: (msg) => this.#sendJson({ t: "error", msg }),
        onReconnect: () => this.metrics?.recordReconnect(),
        onFatalClose: (motivo) => {
          this.#sendJson({ t: "cerrado", msg: `Gemini cerró (${motivo})` });
          this.browser.close();
        },
        onQuotaExceeded: (payload) => {
          this.metrics?.recordQuotaError();
          this.#cancelAllTools();
          this.#sendJson(payload);
          if (this.browser.readyState === WebSocket.OPEN) {
            try { this.browser.close(WS_CLOSE_QUOTA_EXCEEDED, "gemini-quota-exceeded"); } catch {}
          }
        },
        onMessage: (msg) => this.#handleGeminiMessage(msg),
      },
    });
  }

  start() {
    this.browser.isAlive = true;
    this.browser.on("pong", () => { this.browser.isAlive = true; });
    this.browser.on("message", (raw, isBinary) => this.#handleBrowserMessage(raw, isBinary));
    this.browser.on("close", () => this.#handleBrowserClose());

    this.metrics?.clientConnected();
    this.#log(`navegador conectado (sesión Hermes: ${this.sesionHermes})`);
    this.onActivity?.();
    this.gemini.connect();
  }

  #elapsed() {
    return `${((Date.now() - this.startedAt) / 1000).toFixed(1)}s`;
  }

  #log(msg) {
    this.logFn(this.id, `${msg} @${this.#elapsed()}`);
  }

  #sendJson(obj) {
    if (this.browser.readyState === WebSocket.OPEN) {
      this.browser.send(JSON.stringify(obj));
    }
  }

  #sendBinary(buf) {
    if (this.browser.readyState === WebSocket.OPEN && this.browser.bufferedAmount < this.maxWsBuffer) {
      this.browser.send(buf, { binary: true });
    }
  }

  #cancelAllTools() {
    for (const resolveConfirm of this.pendingConfirmations.values()) resolveConfirm(false);
    this.pendingConfirmations.clear();
    for (const ac of this.activeTools.values()) ac.abort();
    this.activeTools.clear();
  }

  #requestVisualConfirmation(id, peticion, signal, timeoutMs = 60000) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (approved) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.pendingConfirmations.delete(id);
        resolve(Boolean(approved));
      };
      const onAbort = () => done(false);
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => done(false), timeoutMs);

      this.pendingConfirmations.set(id, done);
      this.#sendJson({ t: "confirmar_accion", id, peticion });
    });
  }

  #handleBrowserMessage(raw, isBinary) {
    this.onActivity?.();
    if (isBinary) {
      const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      this.#forwardAudioToGemini(buf);
      return;
    }

    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.t === "audio" && msg.d) {
      this.#forwardAudioToGemini(Buffer.from(msg.d, "base64"));
    } else if (msg.t === "audio_stream_end") {
      this.gemini.sendAudioStreamEnd();
      this.#log("audioStreamEnd (pausa de micrófono)");
    } else if (msg.t === "texto" && msg.txt) {
      this.transcript.addUser(msg.txt);
      this.gemini.sendText(msg.txt);
    } else if (msg.t === "cancelar_hermes") {
      if (msg.id) {
        const ac = this.activeTools.get(msg.id);
        if (ac) {
          this.#log(`hermes_ask cancelado desde UI (${msg.id})`);
          ac.abort();
          this.activeTools.delete(msg.id);
        }
      } else {
        this.#log("todos los hermes_ask cancelados desde UI");
        this.#cancelAllTools();
      }
    } else if (msg.t === "respuesta_confirmacion" && msg.id) {
      const resolver = this.pendingConfirmations.get(msg.id);
      if (resolver) resolver(Boolean(msg.aprobado));
    } else if (msg.t === "modo" && msg.modo) {
      this.modo = normalizeMode(msg.modo);
      this.#log(`modo cambiado a ${this.modo}`);
      const inst = getModeInstruction(this.modo);
      this.gemini.sendText(inst || "[Cambio de modo: vuelve a modo normal conversacional de Zelia]");
      this.#sendJson({ t: "modo_activo", modo: this.modo });
    }
  }

  #forwardAudioToGemini(buf) {
    if (++this.audioInCount === 1) {
      this.#log("1er audio del micrófono");
    }
    const summary = this.levelTracker.recordChunk(buf);
    if (summary) this.#log(summary);

    const sent = this.gemini.sendAudioPcm(buf);
    if (!sent && this.gemini.ready) {
      this.levelTracker.recordDrop();
      this.metrics?.recordAudioDrop();
    }
  }

  async #handleGeminiMessage(msg) {
    if (msg.voiceActivity) {
      const tipo = msg.voiceActivity.type;
      if (tipo === "ACTIVITY_END") this.activityEndAt = Date.now();
      this.#log(tipo);
      this.#sendJson({ t: "vad", tipo });
    }

    if (msg.serverContent) {
      this.#handleServerContent(msg.serverContent);
    }

    if (msg.toolCallCancellation?.ids?.length) {
      for (const callId of msg.toolCallCancellation.ids) {
        const ac = this.activeTools.get(callId);
        if (ac) {
          this.#log(`toolCall cancelado por usuario (${callId})`);
          ac.abort();
          this.activeTools.delete(callId);
        }
      }
    }

    if (msg.toolCall) {
      await this.#handleToolCall(msg.toolCall.functionCalls ?? []);
    }
  }

  #handleServerContent(sc) {
    for (const part of sc.modelTurn?.parts ?? []) {
      if (!part.inlineData?.data) continue;
      if (!this.firstAudioOutSent) {
        this.firstAudioOutSent = true;
        const ttfaMs = this.activityEndAt ? Date.now() - this.activityEndAt : null;
        if (ttfaMs !== null) this.metrics?.recordTtfa(ttfaMs);
        const ttfa = ttfaMs !== null ? ` (TTFA ${ttfaMs}ms)` : "";
        this.activityEndAt = 0;
        this.#log(`1er audio de Zelia${ttfa}`);
      }
      this.#sendBinary(Buffer.from(part.inlineData.data, "base64"));
    }

    if (sc.turnComplete) this.firstAudioOutSent = false;
    if (sc.interrupted) {
      this.firstAudioOutSent = false;
      this.transcript.markInterrupted();
      this.#sendJson({ t: "interrumpido" });
    }
    if (sc.inputTranscription?.text) {
      this.transcript.addUser(sc.inputTranscription.text);
      this.#sendJson({ t: "tu", txt: sc.inputTranscription.text });
    }
    if (sc.outputTranscription?.text) {
      this.transcript.addZelia(sc.outputTranscription.text);
      this.#sendJson({ t: "zelia", txt: sc.outputTranscription.text });
    }
    if (sc.turnComplete) {
      this.transcript.endTurn();
      this.#sendJson({ t: "turno" });
    }
  }

  async #handleToolCall(functionCalls) {
    const responses = await Promise.all(functionCalls.map(async (fc) => {
      if (fc.name === "zelia_memory") {
        const { result, changed } = executeMemoryTool(this.memoryStore, fc.args);
        this.#log(`zelia_memory (${fc.args?.accion || "?"}) -> ${changed ? "actualizado" : "sin cambios"}`);
        if (changed) this.#sendJson({ t: "memoria_actualizada" });
        return { id: fc.id, name: fc.name, response: { result } };
      }

      if (fc.name !== "hermes_ask") {
        return { id: fc.id, name: fc.name, response: { error: "función desconocida" } };
      }

      const peticion = String(fc.args?.peticion ?? "");
      const ac = new AbortController();
      this.activeTools.set(fc.id, ac);

      if (this.confirmacionVisual && esAccionSensible(peticion)) {
        this.#log(`esperando confirmación visual para hermes_ask (${fc.id})`);
        const aprobado = await this.#requestVisualConfirmation(fc.id, peticion, ac.signal);
        if (!aprobado) {
          this.activeTools.delete(fc.id);
          this.#log(`acción sensible rechazada/cancelada (${fc.id})`);
          return { id: fc.id, name: fc.name, response: { result: "Acción cancelada por Pepe en pantalla." } };
        }
      }

      const t0 = Date.now();
      this.#sendJson({ t: "hermes", id: fc.id, estado: "trabajando", txt: peticion });
      const result = await this.hermesAsk(peticion, this.sesionHermes, ac.signal);
      this.activeTools.delete(fc.id);

      const durMs = Date.now() - t0;
      const aborted = ac.signal.aborted;
      const { texto: safeForGemini, redactado } = redactarSensibles(result);
      this.metrics?.recordHermes({ durMs, cancelled: aborted });
      this.transcript.addHermesCall({ peticion, durMs, ok: !aborted, cancelado: aborted });
      this.#log(`hermes_ask ${aborted ? "cancelado" : "ok"} en ${durMs}ms${redactado ? " (datos sensibles redactados)" : ""}`);
      if (aborted) {
        this.#sendJson({ t: "hermes", id: fc.id, estado: "cancelado", txt: result, ms: durMs });
      } else {
        this.#sendJson({ t: "hermes", id: fc.id, estado: "listo", txt: result, ms: durMs, redactado });
      }
      const responseForGemini = redactado
        ? `${safeForGemini}\n[Nota: algunos datos sensibles fueron redactados; indícale a Pepe que los consulte en pantalla.]`
        : safeForGemini;
      return { id: fc.id, name: fc.name, response: { result: responseForGemini } };
    }));

    this.gemini.sendToolResponses(responses);
  }

  #handleBrowserClose() {
    this.onActivity?.();
    this.metrics?.clientDisconnected();
    this.#cancelAllTools();
    this.gemini.close();
    this.#log("navegador desconectado");
    this.onSessionEnd?.(this.transcript);
  }
}
