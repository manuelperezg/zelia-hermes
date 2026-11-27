function average(list) {
  if (list.length === 0) return null;
  const sum = list.reduce((acc, n) => acc + n, 0);
  return Math.round(sum / list.length);
}

/** Recolector en memoria de métricas operativas del puente (TTFA, Hermes, drops, reconexiones). */
export function createMetricsCollector({ maxSamples = 50 } = {}) {
  const startedAt = Date.now();
  let activeClients = 0;
  let totalSessions = 0;
  let audioDrops = 0;
  let reconnects = 0;
  let quotaErrors = 0;

  const ttfaSamples = [];
  let ttfaCount = 0;
  let ttfaLastMs = null;

  const hermesSamples = [];
  let hermesCount = 0;
  let hermesCancelled = 0;
  let hermesLastMs = null;

  function pushBounded(arr, val) {
    arr.push(val);
    if (arr.length > maxSamples) arr.shift();
  }

  return {
    clientConnected() {
      activeClients++;
      totalSessions++;
    },
    clientDisconnected() {
      activeClients = Math.max(0, activeClients - 1);
    },
    recordTtfa(ms) {
      if (!Number.isFinite(ms) || ms < 0) return;
      ttfaCount++;
      ttfaLastMs = Math.round(ms);
      pushBounded(ttfaSamples, ttfaLastMs);
    },
    recordHermes({ durMs, cancelled = false } = {}) {
      hermesCount++;
      if (cancelled) hermesCancelled++;
      if (Number.isFinite(durMs) && durMs >= 0) {
        hermesLastMs = Math.round(durMs);
        pushBounded(hermesSamples, hermesLastMs);
      }
    },
    recordAudioDrop() {
      audioDrops++;
    },
    recordReconnect() {
      reconnects++;
    },
    recordQuotaError() {
      quotaErrors++;
    },
    getSnapshot() {
      return {
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        activeClients,
        totalSessions,
        ttfa: {
          lastMs: ttfaLastMs,
          avgMs: average(ttfaSamples),
          count: ttfaCount,
        },
        hermes: {
          lastMs: hermesLastMs,
          avgMs: average(hermesSamples),
          count: hermesCount,
          cancelled: hermesCancelled,
        },
        audioDrops,
        reconnects,
        quotaErrors,
      };
    },
  };
}
