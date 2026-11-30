import { WebSocket } from "ws";
import { esErrorCuotaGemini, buildQuotaPayload } from "./gemini-errors.mjs";

const MAX_REINTENTOS = 5;

/**
 * Administra la conexión WebSocket con Gemini Live:
 * - Reanudación transparente (sessionResumptionUpdate + goAway)
 * - Reconexión con backoff exponencial + jitter
 * - Detección inmediata de cuota excedida sin bucles de reintento
 * - Control de backpressure para audio en tiempo real
 */
export class GeminiSession {
  constructor({
    geminiUrl,
    setupFn,
    maxWsBuffer = 65536,
    maxColaCtrl = 20,
    log = () => {},
    handlers = {},
  }) {
    this.geminiUrl = geminiUrl;
    this.setupFn = setupFn;
    this.maxWsBuffer = maxWsBuffer;
    this.maxColaCtrl = maxColaCtrl;
    this.log = log;
    this.handlers = handlers;

    this.socket = null;
    this.ready = false;
    this.closed = false;
    this.quotaExceeded = false;
    this.resumeHandle = null;
    this.retries = 0;
    this.reconnectTimer = null;
    this.controlQueue = [];
  }

  connect(isGoAwaySwap = false) {
    if (this.closed || this.quotaExceeded) return;

    const previousSocket = this.socket;
    const sock = new WebSocket(this.geminiUrl);
    if (!isGoAwaySwap) {
      this.socket = sock;
      this.ready = false;
    }

    sock.on("open", () => {
      this.log(`Gemini abierto (resumption=${this.resumeHandle ? "sí" : "no"}, goAway=${isGoAwaySwap})`);
      sock.send(JSON.stringify(this.setupFn(this.resumeHandle)));
    });

    sock.on("unexpected-response", (_req, res) => this.#onUnexpectedResponse(sock, res));
    sock.on("error", (err) => this.#onSocketError(sock, err));
    sock.on("close", (code, reasonBuf) => this.#onSocketClose(sock, code, reasonBuf));
    sock.on("message", (raw) => this.#onSocketMessage(sock, previousSocket, isGoAwaySwap, raw));
  }

  sendAudioPcm(buf) {
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    if (this.socket.bufferedAmount > this.maxWsBuffer) {
      return false;
    }
    this.socket.send(JSON.stringify({
      realtimeInput: { audio: { data: buf.toString("base64"), mimeType: "audio/pcm;rate=16000" } },
    }));
    return true;
  }

  sendAudioStreamEnd() {
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.socket.send(JSON.stringify({
      realtimeInput: { audioStreamEnd: true },
    }));
    return true;
  }

  sendText(text) {
    const payload = JSON.stringify({ realtimeInput: { text } });
    if (this.ready && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(payload);
    } else if (this.controlQueue.length < this.maxColaCtrl) {
      this.controlQueue.push(payload);
    }
  }

  sendToolResponses(functionResponses) {
    if (this.closed || this.quotaExceeded) return;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ toolResponse: { functionResponses } }));
    }
  }

  close() {
    this.closed = true;
    this.ready = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) {
      try { this.socket.close(1000, "client-closed"); } catch {}
    }
    this.socket = null;
  }

  #onUnexpectedResponse(sock, res) {
    const statusCode = res.statusCode;
    const retryHdr = Number(res.headers?.["retry-after"]);
    const retryAfterSec = Number.isFinite(retryHdr) && retryHdr > 0 ? retryHdr : null;
    res.resume();

    if (esErrorCuotaGemini({ statusCode, message: res.statusMessage })) {
      this.#triggerQuotaExceeded(`HTTP ${statusCode} ${res.statusMessage || ""}`.trim(), retryAfterSec);
      return;
    }

    this.log(`Gemini HTTP inesperado ${statusCode}`);
    if (sock === this.socket) {
      this.ready = false;
      this.socket = null;
      this.#scheduleReconnect(`HTTP ${statusCode}`);
    }
  }

  #onSocketError(sock, err) {
    this.log(`Gemini error: ${err.message}`);
    if (esErrorCuotaGemini({ message: err.message })) {
      this.#triggerQuotaExceeded(err.message);
      return;
    }
    if (sock === this.socket && !this.quotaExceeded) {
      this.handlers.onError?.(err.message);
    }
  }

  #onSocketClose(sock, code, reasonBuf) {
    const reason = String(reasonBuf).slice(0, 120);
    this.log(`Gemini cerró ${code} ${reason}`);
    if (this.quotaExceeded) return;

    if (esErrorCuotaGemini({ code, reason })) {
      this.#triggerQuotaExceeded(`${code} ${reason}`.trim());
      return;
    }
    if (sock !== this.socket) return;

    this.ready = false;
    this.socket = null;
    if (!this.closed) {
      this.#scheduleReconnect(`${code} ${reason}`.trim());
    }
  }

  #onSocketMessage(sock, previousSocket, isGoAwaySwap, raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.error && esErrorCuotaGemini({
      code: msg.error.code,
      status: msg.error.status,
      message: msg.error.message,
    })) {
      this.#triggerQuotaExceeded(msg.error.message || msg.error.status || "RESOURCE_EXHAUSTED");
      return;
    }

    if (msg.sessionResumptionUpdate?.resumable && msg.sessionResumptionUpdate?.newHandle) {
      this.resumeHandle = msg.sessionResumptionUpdate.newHandle;
    }

    if (msg.goAway) {
      this.log(`Gemini goAway recibido (timeLeft=${msg.goAway.timeLeft || "?"})`);
      if (this.resumeHandle && sock === this.socket) {
        this.handlers.onReconnect?.();
        this.connect(true);
      }
      return;
    }

    if (msg.setupComplete) {
      this.log("setupComplete");
      if (isGoAwaySwap && previousSocket && previousSocket !== sock) {
        this.socket = sock;
        try { previousSocket.close(1000, "goAway-swap"); } catch {}
      }
      this.ready = true;
      this.retries = 0;
      this.handlers.onReady?.({ resumed: Boolean(this.resumeHandle) });
      while (this.controlQueue.length > 0 && sock.readyState === WebSocket.OPEN) {
        sock.send(this.controlQueue.shift());
      }
      return;
    }

    if (sock !== this.socket) return;
    this.handlers.onMessage?.(msg);
  }

  #triggerQuotaExceeded(detalle, retryAfterSec = null) {
    if (this.quotaExceeded) return;
    this.quotaExceeded = true;
    this.ready = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.log(`Gemini cuota excedida (${detalle || "429"})`);
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) {
      try { this.socket.terminate(); } catch {}
    }
    this.socket = null;
    this.handlers.onQuotaExceeded?.(buildQuotaPayload(detalle, retryAfterSec));
  }

  #scheduleReconnect(motivo) {
    if (this.closed || this.quotaExceeded || this.reconnectTimer) return;
    if (this.retries >= MAX_REINTENTOS) {
      this.log(`Gemini sin recuperación tras ${this.retries} intentos (${motivo})`);
      this.handlers.onFatalClose?.(motivo);
      return;
    }

    const delayMs = Math.min(8000, 350 * (2 ** this.retries)) + Math.floor(Math.random() * 250);
    this.retries++;
    this.handlers.onReconnect?.();
    this.log(`reconectando Gemini #${this.retries} en ${delayMs}ms (${motivo}, handle=${this.resumeHandle ? "sí" : "no"})`);
    this.handlers.onStatus?.(`reconectando con Gemini (${this.retries}/${MAX_REINTENTOS})…`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect(false);
    }, delayMs);
  }
}
