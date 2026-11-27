import { MemoryPanel } from "/memory-panel.js";

const WS_CLOSE_QUOTA_EXCEEDED = 4029;
const MAX_RETRIES = 5;
const MAX_WS_BUFFER = 65536;

/** Maneja el DOM de conversación, estado y alertas. */
class ChatUI {
  constructor() {
    this.btn = document.getElementById("btn");
    this.estado = document.getElementById("estado");
    this.gate = document.getElementById("gate");
    this.log = document.getElementById("log");
    this.form = document.getElementById("f");
    this.input = document.getElementById("txt");
    this.bubbles = {};
  }

  setStatus(text) {
    this.estado.textContent = text;
  }

  setActive(isActive) {
    this.btn.textContent = isActive ? "Colgar" : "Hablar con Zelia";
    this.btn.className = isActive ? "off" : "";
  }

  appendTranscript(key, text, className) {
    let bubble = this.bubbles[key];
    if (!bubble || bubble.dataset.closed) {
      bubble = document.createElement("div");
      bubble.className = className;
      this.bubbles[key] = bubble;
      this.log.append(bubble);
    }
    bubble.textContent += text;
    this.scrollToBottom();
  }

  closeOpenBubbles() {
    for (const bubble of Object.values(this.bubbles)) {
      bubble.dataset.closed = "1";
    }
  }

  appendHermes(estado, text, ms) {
    const el = document.createElement("div");
    el.className = "her";
    const dur = ms ? ` (${(ms / 1000).toFixed(1)}s)` : "";
    el.textContent = (estado === "trabajando" ? "⚙ Hermes: " : `✔ Hermes${dur}:\n`) + text;
    this.log.append(el);
    this.scrollToBottom();
    this.closeOpenBubbles();
  }

  appendError(msg, detalle) {
    const el = document.createElement("div");
    el.className = "err";
    el.textContent = `⚠ ${msg}${detalle ? `\nDetalle: ${detalle}` : ""}`;
    this.log.append(el);
    this.scrollToBottom();
  }

  scrollToBottom() {
    this.log.scrollTop = this.log.scrollHeight;
  }
}

/** Captura micrófono a 16 kHz (PCM16) y reproduce salida de Zelia a 24 kHz con corte instantáneo. */
class AudioEngine {
  constructor({ onCaptureChunk, getGateEnabled }) {
    this.onCaptureChunk = onCaptureChunk;
    this.getGateEnabled = getGateEnabled;
    this.stream = null;
    this.captureCtx = null;
    this.captureNode = null;
    this.playCtx = null;
    this.playNode = null;
    this.fallbackNextTime = 0;
    this.fallbackSources = [];
  }

  async start() {
    if (this.captureCtx && this.playCtx) return;

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });

    this.captureCtx = new AudioContext({ sampleRate: 16000 });
    this.playCtx = new AudioContext({ sampleRate: 24000 });

    await this.#setupCapture();
    await this.#setupPlayback();
  }

  setGate(enabled) {
    if (this.captureNode?.port) {
      this.captureNode.port.postMessage({ gate: enabled });
    }
  }

  playPcmBuffer(arrayBuffer) {
    if (this.playNode) {
      this.playNode.port.postMessage(arrayBuffer, [arrayBuffer]);
      return;
    }
    this.#playFallback(arrayBuffer);
  }

  silence() {
    if (this.playNode) {
      this.playNode.port.postMessage("clear");
      return;
    }
    for (const src of this.fallbackSources) {
      try { src.stop(); } catch {}
    }
    this.fallbackSources = [];
    this.fallbackNextTime = 0;
  }

  stop() {
    this.silence();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.captureCtx?.close();
    this.playCtx?.close();
    this.stream = null;
    this.captureCtx = null;
    this.captureNode = null;
    this.playCtx = null;
    this.playNode = null;
  }

  async #setupCapture() {
    const source = this.captureCtx.createMediaStreamSource(this.stream);
    try {
      await this.captureCtx.audioWorklet.addModule("/worklet.js");
      this.captureNode = new AudioWorkletNode(this.captureCtx, "p");
      this.captureNode.port.postMessage({ gate: this.getGateEnabled() });
      source.connect(this.captureNode);
      this.captureNode.port.onmessage = (ev) => this.onCaptureChunk(ev.data);
    } catch {
      let acc = [];
      this.captureNode = this.captureCtx.createScriptProcessor(512, 1, 1);
      source.connect(this.captureNode);
      this.captureNode.connect(this.captureCtx.destination);
      this.captureNode.onaudioprocess = (ev) => {
        acc.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
        const total = acc.reduce((sum, arr) => sum + arr.length, 0);
        if (total >= 480) {
          const pcm = new Int16Array(total);
          let offset = 0;
          for (const chunk of acc) {
            for (let i = 0; i < chunk.length; i++) {
              pcm[offset++] = Math.max(-1, Math.min(1, chunk[i])) * 32767;
            }
          }
          acc = [];
          this.onCaptureChunk(pcm.buffer);
        }
      };
    }
  }

  async #setupPlayback() {
    try {
      await this.playCtx.audioWorklet.addModule("/player-worklet.js");
      this.playNode = new AudioWorkletNode(this.playCtx, "player");
      this.playNode.connect(this.playCtx.destination);
    } catch {
      this.playNode = null;
    }
  }

  #playFallback(arrayBuffer) {
    const pcm = new Int16Array(arrayBuffer);
    const floats = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) floats[i] = pcm[i] / 32768;

    const audioBuf = this.playCtx.createBuffer(1, floats.length, 24000);
    audioBuf.copyToChannel(floats, 0);

    const src = this.playCtx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(this.playCtx.destination);
    this.fallbackNextTime = Math.max(this.fallbackNextTime, this.playCtx.currentTime + 0.02);
    src.start(this.fallbackNextTime);
    this.fallbackNextTime += audioBuf.duration;

    this.fallbackSources.push(src);
    src.onended = () => {
      this.fallbackSources = this.fallbackSources.filter((item) => item !== src);
    };
  }
}

/** Controla la sesión WebSocket con el puente local, reconexión y eventos de protocolo. */
class BridgeClient {
  constructor(ui, { onMemoryUpdated } = {}) {
    this.ui = ui;
    this.onMemoryUpdated = onMemoryUpdated;
    this.active = false;
    this.retries = 0;
    this.ws = null;
    this.vadTimer = null;
    this.reconnectTimer = null;

    this.audio = new AudioEngine({
      getGateEnabled: () => this.ui.gate.checked,
      onCaptureChunk: (buf) => this.#sendAudio(buf),
    });
  }

  async start() {
    this.active = true;
    this.retries = 0;
    this.ui.setActive(true);
    await this.audio.start();
    this.#connect();
  }

  stop() {
    this.active = false;
    clearTimeout(this.vadTimer);
    clearTimeout(this.reconnectTimer);
    try { this.ws?.close(); } catch {}
    this.ws = null;
    this.audio.stop();
    this.ui.setActive(false);
  }

  sendText(text) {
    if (!text || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ t: "texto", txt: text }));
    this.ui.appendTranscript(`tu-${Date.now()}`, text, "tu");
  }

  setGate(enabled) {
    this.audio.setGate(enabled);
  }

  #sendAudio(arrayBuffer) {
    if (this.ws?.readyState === WebSocket.OPEN && this.ws.bufferedAmount < MAX_WS_BUFFER) {
      this.ws.send(arrayBuffer);
    }
  }

  #connect() {
    if (!this.active) return;
    const qs = location.search || "";
    this.ws = new WebSocket(`ws://${location.host}/ws${qs}`);
    this.ws.binaryType = "arraybuffer";

    this.ws.onopen = () => this.ui.setStatus("conectando con Gemini…");
    this.ws.onclose = (ev) => this.#onClose(ev);
    this.ws.onmessage = (ev) => this.#onMessage(ev);
  }

  #onClose(ev) {
    clearTimeout(this.vadTimer);
    if (ev.code === WS_CLOSE_QUOTA_EXCEEDED) {
      this.stop();
      return;
    }
    if (!this.active) {
      this.ui.setStatus("desconectada");
      return;
    }
    if (this.retries < MAX_RETRIES) {
      const delay = Math.min(8000, 400 * (2 ** this.retries++)) + Math.floor(Math.random() * 250);
      this.ui.setStatus(`conexión perdida, reintentando (${this.retries}/${MAX_RETRIES})…`);
      this.reconnectTimer = setTimeout(() => this.#connect(), delay);
    } else {
      this.stop();
      this.ui.setStatus("desconectada · no se pudo reconectar");
    }
  }

  #onMessage(ev) {
    if (ev.data instanceof ArrayBuffer) {
      clearTimeout(this.vadTimer);
      this.audio.playPcmBuffer(ev.data);
      return;
    }

    const msg = JSON.parse(ev.data);
    if (msg.t === "vad" && msg.tipo === "ACTIVITY_START") {
      this.#armVadWatchdog();
      return;
    }
    if (["zelia", "hermes", "interrumpido"].includes(msg.t)) {
      clearTimeout(this.vadTimer);
    }

    switch (msg.t) {
      case "listo":
        this.retries = 0;
        this.ui.setStatus(`escuchando · ${msg.modelo}${msg.reanudada ? " (sesión reanudada)" : ""}`);
        break;
      case "estado":
      case "error":
      case "cerrado":
        this.ui.setStatus(msg.msg);
        break;
      case "cuota":
        this.ui.appendError(msg.msg, msg.detalle);
        this.stop();
        this.ui.setStatus(msg.msg);
        break;
      case "interrumpido":
        this.audio.silence();
        break;
      case "tu":
        this.ui.appendTranscript("tu", msg.txt, "tu");
        break;
      case "zelia":
        this.ui.appendTranscript("zel", msg.txt, "zel");
        break;
      case "turno":
        this.ui.closeOpenBubbles();
        break;
      case "hermes":
        this.ui.appendHermes(msg.estado, msg.txt, msg.ms);
        break;
      case "memoria_actualizada":
        this.onMemoryUpdated?.();
        break;
    }
  }

  #armVadWatchdog() {
    clearTimeout(this.vadTimer);
    this.vadTimer = setTimeout(() => {
      if (this.active && this.retries < 2) {
        this.retries++;
        this.ui.setStatus("sin respuesta, reconectando…");
        try { this.ws?.close(); } catch {}
      } else {
        this.ui.setStatus("Gemini no responde a tu voz; revisa sesiones.log");
      }
    }, 25000);
  }
}

// --- Bootstrap ---
const ui = new ChatUI();
const memoryPanel = new MemoryPanel();
const client = new BridgeClient(ui, {
  onMemoryUpdated: () => {
    if (!memoryPanel.panel.hidden) memoryPanel.refresh();
  },
});

ui.gate.addEventListener("change", () => client.setGate(ui.gate.checked));
ui.btn.addEventListener("click", () => {
  if (client.active) {
    client.stop();
    ui.setStatus("desconectada");
  } else {
    client.start().catch((err) => {
      client.stop();
      ui.setStatus(`error: ${err.message}`);
    });
  }
});
ui.form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const text = ui.input.value.trim();
  if (!text) return;
  client.sendText(text);
  ui.input.value = "";
});
