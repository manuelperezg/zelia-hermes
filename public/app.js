import { MemoryPanel } from "/memory-panel.js";
import { VoiceControls } from "/voice-controls.js";
import { AudioDeviceSelector } from "/audio-devices.js";
import { PresenceOrb } from "/presence-orb.js";

function computePcm16Rms(arrayBuffer) {
  const pcm = new Int16Array(arrayBuffer);
  if (!pcm.length) return 0;
  let ss = 0;
  // Muestreo ligero (cada 4 muestras) para 0 impacto en CPU
  let count = 0;
  for (let i = 0; i < pcm.length; i += 4) {
    ss += pcm[i] * pcm[i];
    count++;
  }
  return Math.sqrt(ss / Math.max(count, 1));
}

const WS_CLOSE_QUOTA_EXCEEDED = 4029;
const MAX_RETRIES = 5;
const MAX_WS_BUFFER = 65536;

/** Maneja el DOM de conversación, tarjetas activas de Hermes y alertas. */
class ChatUI {
  constructor({ onCancelHermes, onConfirmAction } = {}) {
    this.onCancelHermes = onCancelHermes;
    this.onConfirmAction = onConfirmAction;
    this.btn = document.getElementById("btn");
    this.btnLabel = document.getElementById("btn-label");
    this.exportMdBtn = document.getElementById("btn-export-md");
    this.modeSelect = document.getElementById("mode-select");
    this.meetingAudioWrap = document.getElementById("meeting-audio-wrap");
    this.meetingAudioCheck = document.getElementById("meeting-audio");
    this.voiceSelect = document.getElementById("voice-select");
    this.metricsBadge = document.getElementById("metrics-badge");
    this.estado = document.getElementById("estado");
    this.log = document.getElementById("log");
    this.form = document.getElementById("f");
    this.input = document.getElementById("txt");
    this.bubbles = {};
    this.hermesCards = new Map(); // id -> { el, body, timerEl, cancelBtn, interval, t0 }
  }

  setStatus(text) {
    this.estado.textContent = text;
  }

  setActive(isActive) {
    if (this.btnLabel) {
      this.btnLabel.textContent = isActive ? "Colgar" : "Hablar con Zelia";
    } else {
      this.btn.textContent = isActive ? "Colgar" : "Hablar con Zelia";
    }
    this.btn.className = isActive ? "call-btn primary-cta off" : "call-btn primary-cta";
    if (!isActive) this.clearAllHermesTimers();
  }

  appendTranscript(key, text, className) {
    this.onMessageAdded?.();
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

  updateHermes({ id, estado, txt, ms, redactado }) {
    const cardKey = id || `h-${Date.now()}`;

    if (estado === "trabajando") {
      const el = document.createElement("div");
      el.className = "her";

      const head = document.createElement("div");
      head.className = "her-head";

      const title = document.createElement("span");
      title.textContent = "⚙ Hermes consultando…";

      const timerEl = document.createElement("span");
      timerEl.className = "her-timer";
      timerEl.textContent = "0.0s";

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "mini danger";
      cancelBtn.textContent = "Cancelar";
      cancelBtn.onclick = () => {
        cancelBtn.disabled = true;
        this.onCancelHermes?.(id);
      };

      head.append(title, timerEl, cancelBtn);

      const body = document.createElement("div");
      body.textContent = txt || "";

      el.append(head, body);
      this.log.append(el);
      this.scrollToBottom();
      this.closeOpenBubbles();

      const t0 = Date.now();
      const interval = setInterval(() => {
        timerEl.textContent = `${((Date.now() - t0) / 1000).toFixed(1)}s`;
      }, 200);

      this.hermesCards.set(cardKey, { el, title, body, timerEl, cancelBtn, interval });
      return;
    }

    const existing = this.hermesCards.get(cardKey);
    const dur = ms ? ` (${(ms / 1000).toFixed(1)}s)` : "";

    if (existing) {
      clearInterval(existing.interval);
      existing.cancelBtn.remove();
      existing.timerEl.remove();
      if (estado === "cancelado") {
        existing.el.classList.add("cancelled");
        existing.title.textContent = `✖ Hermes cancelado${dur}`;
      } else {
        existing.title.textContent = `✔ Hermes${dur}${redactado ? " · 🔒 datos protegidos" : ""}`;
      }
      existing.body.textContent = txt || "";
      this.hermesCards.delete(cardKey);
    } else {
      const el = document.createElement("div");
      el.className = estado === "cancelado" ? "her cancelled" : "her";
      el.textContent = (estado === "cancelado" ? `✖ Hermes cancelado${dur}:\n` : `✔ Hermes${dur}:\n`) + (txt || "");
      this.log.append(el);
    }

    this.scrollToBottom();
    this.closeOpenBubbles();
  }

  clearAllHermesTimers() {
    for (const card of this.hermesCards.values()) {
      clearInterval(card.interval);
      card.cancelBtn?.remove();
    }
    this.hermesCards.clear();
  }

  appendError(msg, detalle) {
    const el = document.createElement("div");
    el.className = "err";
    el.textContent = `⚠ ${msg}${detalle ? `\nDetalle: ${detalle}` : ""}`;
    this.log.append(el);
    this.scrollToBottom();
  }

  showConfirmation({ id, peticion }) {
    const card = document.createElement("div");
    card.className = "confirm-card";

    const title = document.createElement("div");
    title.textContent = `⚠ Confirmar acción sensible en Hermes:\n${peticion}`;

    const actions = document.createElement("div");
    actions.className = "confirm-actions";

    const approveBtn = document.createElement("button");
    approveBtn.type = "button";
    approveBtn.className = "mini approve";
    approveBtn.textContent = "Aprobar";

    const rejectBtn = document.createElement("button");
    rejectBtn.type = "button";
    rejectBtn.className = "mini danger";
    rejectBtn.textContent = "Cancelar";

    const resolveUi = (aprobado) => {
      approveBtn.disabled = true;
      rejectBtn.disabled = true;
      actions.textContent = aprobado ? "✔ Aprobada por Pepe" : "✖ Cancelada por Pepe";
      this.onConfirmAction?.(id, aprobado);
    };

    approveBtn.onclick = () => resolveUi(true);
    rejectBtn.onclick = () => resolveUi(false);

    actions.append(approveBtn, rejectBtn);
    card.append(title, actions);
    this.log.append(card);
    this.scrollToBottom();
  }

  scrollToBottom() {
    this.log.scrollTop = this.log.scrollHeight;
  }

  setMetrics(m) {
    if (!this.metricsBadge || !m) return;
    const parts = [];
    if (m.ttfa?.avgMs != null) parts.push(`TTFA ${m.ttfa.avgMs}ms`);
    if (m.hermes?.avgMs != null) parts.push(`Hermes ${(m.hermes.avgMs / 1000).toFixed(1)}s`);
    if (m.audioDrops > 0) parts.push(`Drops ${m.audioDrops}`);
    if (m.reconnects > 0) parts.push(`Reconn ${m.reconnects}`);
    this.metricsBadge.textContent = parts.join(" · ");
  }

  exportMarkdown() {
    const lines = [`# Sesión Zelia (${new Date().toLocaleString()})`, ""];
    for (const node of this.log.children) {
      const txt = node.textContent.trim();
      if (!txt) continue;
      if (node.classList.contains("tu")) lines.push(`**Pepe:** ${txt}`, "");
      else if (node.classList.contains("zel")) lines.push(`**Zelia:** ${txt}`, "");
      else if (node.classList.contains("her")) lines.push(`> ${txt.replace(/\n/g, "\n> ")}`, "");
    }
    return lines.join("\n");
  }
}

/** Captura micrófono a 16 kHz (PCM16) y reproduce salida de Zelia a 24 kHz con corte instantáneo. */
class AudioEngine {
  constructor({ onCaptureChunk, onStreamEnd, onLevel, getAudioConfig, devices }) {
    this.onCaptureChunk = onCaptureChunk;
    this.onStreamEnd = onStreamEnd;
    this.onLevel = onLevel;
    this.getAudioConfig = getAudioConfig;
    this.devices = devices;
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

    const micId = this.devices?.getSelectedMicId();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(micId ? { deviceId: { ideal: micId } } : {}),
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    this.devices?.refresh();

    this.captureCtx = new AudioContext({ sampleRate: 16000 });
    this.playCtx = new AudioContext({ sampleRate: 24000 });
    await this.devices?.applySpeaker(this.playCtx);

    await this.#setupCapture();
    await this.#setupPlayback();
  }

  async applySpeaker() {
    await this.devices?.applySpeaker(this.playCtx);
  }

  applyConfig(cfg) {
    if (this.captureNode?.port) {
      this.captureNode.port.postMessage(cfg);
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
      this.captureNode.port.postMessage(this.getAudioConfig());
      source.connect(this.captureNode);
      this.captureNode.port.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          this.onCaptureChunk(ev.data);
        } else if (ev.data?.t === "stream_end") {
          this.onStreamEnd?.();
        } else if (ev.data?.t === "level") {
          this.onLevel?.(ev.data.rms, ev.data.gated);
        }
      };
    } catch {
      let acc = [];
      this.captureNode = this.captureCtx.createScriptProcessor(512, 1, 1);
      source.connect(this.captureNode);
      this.captureNode.connect(this.captureCtx.destination);
      this.captureNode.onaudioprocess = (ev) => {
        const cfg = this.getAudioConfig();
        acc.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
        const total = acc.reduce((sum, arr) => sum + arr.length, 0);
        if (total >= 480) {
          const pcm = new Int16Array(total);
          if (!cfg.muted) {
            let offset = 0;
            for (const chunk of acc) {
              for (let i = 0; i < chunk.length; i++) {
                pcm[offset++] = Math.max(-1, Math.min(1, chunk[i])) * 32767;
              }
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
  constructor(ui, { voiceControls, devices, orb, onMemoryUpdated } = {}) {
    this.ui = ui;
    this.voiceControls = voiceControls;
    this.orb = orb;
    this.onMemoryUpdated = onMemoryUpdated;
    this.active = false;
    this.retries = 0;
    this.ws = null;
    this.vadTimer = null;
    this.reconnectTimer = null;
    this.metricsTimer = null;

    this.audio = new AudioEngine({
      devices,
      getAudioConfig: () => this.voiceControls.getAudioConfig(),
      onCaptureChunk: (buf) => this.#sendAudio(buf),
      onStreamEnd: () => this.#sendAudioStreamEnd(),
      onLevel: (rms, gated) => {
        this.voiceControls.updateMeter(rms, gated);
        this.orb?.setInputLevel(rms, gated);
      },
    });
  }

  async start() {
    this.active = true;
    this.retries = 0;
    this.ui.setActive(true);
    this.voiceControls.setSessionActive(true);
    this.orb?.setState("connecting");
    await this.audio.start();
    this.#connect();
    this.#startMetricsPolling();
  }

  stop() {
    this.active = false;
    clearTimeout(this.vadTimer);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.metricsTimer);
    this.metricsTimer = null;
    try { this.ws?.close(); } catch {}
    this.ws = null;
    this.audio.stop();
    this.ui.setActive(false);
    this.voiceControls.setSessionActive(false);
    this.orb?.setState("idle");
  }

  async applySpeaker() {
    await this.audio.applySpeaker();
  }

  #startMetricsPolling() {
    clearInterval(this.metricsTimer);
    const token = new URLSearchParams(location.search).get("token");
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const poll = async () => {
      try {
        const res = await fetch("/api/metrics", { headers });
        if (res.ok) this.ui.setMetrics(await res.json());
      } catch {}
    };
    poll();
    this.metricsTimer = setInterval(poll, 5000);
  }

  sendText(text) {
    if (!text || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ t: "texto", txt: text }));
    this.ui.appendTranscript(`tu-${Date.now()}`, text, "tu");
  }

  cancelHermes(id) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "cancelar_hermes", id }));
    }
  }

  respondConfirmation(id, aprobado) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "respuesta_confirmacion", id, aprobado }));
    }
  }

  setMode(modo) {
    const isMeeting = modo === "reunion";
    if (this.ui.meetingAudioWrap) {
      this.ui.meetingAudioWrap.hidden = !isMeeting;
    }
    this.voiceControls.setMeetingPreset(isMeeting);
    if (this.isSilentMode()) this.audio.silence();
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "modo", modo }));
    }
    if (this.active && isMeeting) {
      this.orb?.setState("muted", "Modo Teams · Mantén Espacio para hablar");
    }
  }

  isSilentMode() {
    const modo = this.ui.modeSelect?.value;
    if (modo === "silencioso") return true;
    if (modo === "reunion") return !this.ui.meetingAudioCheck?.checked;
    return false;
  }

  applyAudioConfig(cfg) {
    this.audio.applyConfig(cfg);
    if (this.active && this.orb && this.orb.state !== "speaking" && this.orb.state !== "thinking") {
      this.orb.setState(cfg.muted ? "muted" : "listening");
    }
  }

  silence() {
    this.audio.silence();
    if (this.active) this.orb?.setState("listening");
  }

  #sendAudio(arrayBuffer) {
    if (this.ws?.readyState === WebSocket.OPEN && this.ws.bufferedAmount < MAX_WS_BUFFER) {
      this.ws.send(arrayBuffer);
    }
  }

  #sendAudioStreamEnd() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ t: "audio_stream_end" }));
    }
  }

  #connect() {
    if (!this.active) return;
    const params = new URLSearchParams(location.search);
    const modo = this.ui.modeSelect?.value || "normal";
    if (modo && modo !== "normal") params.set("modo", modo);
    const voz = this.ui.voiceSelect?.value;
    if (voz) params.set("voz", voz);
    const qs = params.toString() ? `?${params.toString()}` : "";
    const proto = location.protocol === "https:" ? "wss" : "ws";
    this.ws = new WebSocket(`${proto}://${location.host}/ws${qs}`);
    this.ws.binaryType = "arraybuffer";

    this.ws.onopen = () => this.ui.setStatus("conectando…");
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
      if (!this.isSilentMode()) {
        const outRms = computePcm16Rms(ev.data);
        this.orb?.setOutputLevel(outRms);
        this.audio.playPcmBuffer(ev.data);
      }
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
        this.ui.setStatus(msg.reanudada ? "en línea · sesión reanudada" : "en línea");
        this.orb?.setState(this.voiceControls.getAudioConfig().muted ? "muted" : "listening");
        break;
      case "estado":
        this.ui.setStatus(msg.msg);
        this.orb?.setState("connecting", msg.msg);
        break;
      case "error":
      case "cerrado":
        this.ui.setStatus(msg.msg);
        this.orb?.setState("error", msg.msg);
        break;
      case "cuota":
        this.ui.appendError(msg.msg, msg.detalle);
        this.stop();
        this.ui.setStatus(msg.msg);
        this.orb?.setState("error", "Cuota de Gemini Live excedida");
        break;
      case "interrumpido":
        this.audio.silence();
        this.orb?.setState("listening");
        break;
      case "tu":
        this.ui.appendTranscript("tu", msg.txt, "tu");
        break;
      case "zelia":
        this.ui.appendTranscript("zel", msg.txt, "zel");
        break;
      case "turno":
        this.ui.closeOpenBubbles();
        if (this.active) {
          this.orb?.setState(this.voiceControls.getAudioConfig().muted ? "muted" : "listening");
        }
        break;
      case "hermes":
        this.ui.updateHermes(msg);
        if (msg.estado === "trabajando") {
          this.orb?.setState("thinking", "Consultando a Hermes…");
        } else if (this.active) {
          this.orb?.setState("listening");
        }
        break;
      case "confirmar_accion":
        this.ui.showConfirmation(msg);
        this.orb?.setState("thinking", "Esperando tu confirmación…");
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
let client;
const toggleCall = () => {
  if (client.active) {
    client.stop();
    ui.setStatus("desconectada");
  } else {
    client.start().catch((err) => {
      client.stop();
      ui.setStatus(`error: ${err.message}`);
      orb.setState("error", err.message);
    });
  }
};

const orb = new PresenceOrb({ onToggleCall: toggleCall });
const ui = new ChatUI({
  onCancelHermes: (id) => client?.cancelHermes(id),
  onConfirmAction: (id, aprobado) => client?.respondConfirmation(id, aprobado),
});
ui.onMessageAdded = () => orb.setCompact(true);

const savedMode = localStorage.getItem("zelia.mode");
if (savedMode && ui.modeSelect) ui.modeSelect.value = savedMode;
ui.modeSelect?.addEventListener("change", () => {
  localStorage.setItem("zelia.mode", ui.modeSelect.value);
  client?.setMode(ui.modeSelect.value);
});
ui.meetingAudioCheck?.addEventListener("change", () => {
  if (client?.isSilentMode()) client.silence();
});

const savedVoice = localStorage.getItem("zelia.voice");
if (savedVoice && ui.voiceSelect) ui.voiceSelect.value = savedVoice;
ui.voiceSelect?.addEventListener("change", () => {
  localStorage.setItem("zelia.voice", ui.voiceSelect.value);
});

const memoryPanel = new MemoryPanel();
const devices = new AudioDeviceSelector({
  onSpeakerChange: () => client?.applySpeaker(),
});
const voiceControls = new VoiceControls({
  onConfigChange: (cfg) => client?.applyAudioConfig(cfg),
  onSilence: () => client?.silence(),
});
client = new BridgeClient(ui, {
  voiceControls,
  devices,
  orb,
  onMemoryUpdated: () => {
    if (!memoryPanel.panel.hidden) memoryPanel.refresh();
  },
});

if (ui.modeSelect?.value === "reunion") {
  client.setMode("reunion");
}

const audioDrawer = document.getElementById("audio-drawer");
const audioSettingsBtn = document.getElementById("btn-audio-settings");
audioSettingsBtn?.addEventListener("click", () => {
  const willOpen = audioDrawer.hidden;
  audioDrawer.hidden = !willOpen;
  audioSettingsBtn.classList.toggle("active-toggle", willOpen);
});

document.querySelectorAll("#quick-chips .chip").forEach((chip) => {
  chip.addEventListener("click", async () => {
    const promptText = chip.dataset.prompt;
    if (!promptText) return;
    if (!client.active) {
      try {
        await client.start();
      } catch (err) {
        client.stop();
        ui.setStatus(`error: ${err.message}`);
        return;
      }
    }
    const trySend = () => {
      if (client.ws?.readyState === WebSocket.OPEN) {
        client.sendText(promptText);
      } else if (client.active) {
        setTimeout(trySend, 150);
      }
    };
    trySend();
  });
});

ui.exportMdBtn?.addEventListener("click", async () => {
  const md = ui.exportMarkdown();
  try {
    await navigator.clipboard.writeText(md);
    const prev = ui.exportMdBtn.textContent;
    ui.exportMdBtn.textContent = "Copiado ✓";
    setTimeout(() => { ui.exportMdBtn.textContent = prev; }, 1500);
  } catch {
    ui.setStatus("No se pudo copiar al portapapeles.");
  }
});

ui.btn.addEventListener("click", toggleCall);

ui.form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const text = ui.input.value.trim();
  if (!text) return;
  client.sendText(text);
  ui.input.value = "";
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
