import fs from "node:fs";
import path from "node:path";
import { sanitizarTextoMemoria } from "./memory-sanitizer.mjs";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MIN_CONFIDENCE = 0.2;

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
}

function normalizeKey(clave) {
  return String(clave || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

/**
 * Almacén persistente de memoria aprendida de Zelia:
 * - profile.json: preferencias, glosario (correcciones STT/dominio) y lecciones operativas
 * - episodes.json: ventana rodante de resúmenes recientes
 * Aplica filtrado de seguridad, fusión por clave, decay temporal y presupuesto de tokens.
 */
export function createMemoryStore(memoryDir, {
  maxPreferencias = 15,
  maxGlosario = 20,
  maxLecciones = 12,
  maxEpisodios = 5,
  decayDays = 30,
} = {}) {
  const profilePath = path.join(memoryDir, "profile.json");
  const episodesPath = path.join(memoryDir, "episodes.json");
  const archivePath = path.join(memoryDir, "archive.jsonl");

  let profile = readJsonSafe(profilePath, { preferencias: [], glosario: [], lecciones: [] });
  let episodes = readJsonSafe(episodesPath, []);

  function appendToArchive(evicted) {
    if (!evicted.length) return;
    fs.mkdirSync(memoryDir, { recursive: true });
    const lines = evicted.map((ep) => JSON.stringify(ep)).join("\n") + "\n";
    fs.appendFileSync(archivePath, lines, "utf8");
  }

  function readArchive() {
    try {
      if (!fs.existsSync(archivePath)) return [];
      return fs.readFileSync(archivePath, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => { try { return JSON.parse(line); } catch { return null; } })
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  function applyDecayAndPrune(list, maxItems, now) {
    const decayed = [];
    for (const item of list) {
      const ageDays = Math.max(0, (now - (item.ultimaVez || now)) / MS_PER_DAY);
      const periods = Math.floor(ageDays / decayDays);
      const effectiveConf = periods > 0 ? item.confianza * (0.75 ** periods) : item.confianza;
      if (effectiveConf >= MIN_CONFIDENCE) {
        decayed.push({ ...item, confianza: Number(effectiveConf.toFixed(3)) });
      }
    }
    decayed.sort((a, b) => (b.confianza * Math.log2(b.usos + 1)) - (a.confianza * Math.log2(a.usos + 1)));
    return decayed.slice(0, maxItems);
  }

  function mergeCategory(existing, incoming, maxItems, now, stats) {
    const byKey = new Map(existing.map((item) => [item.clave, { ...item }]));

    for (const raw of incoming || []) {
      const clave = normalizeKey(raw?.clave);
      const valor = sanitizarTextoMemoria(raw?.valor);
      if (!clave || !valor) {
        stats.rechazados++;
        continue;
      }

      const conf = Math.max(0.25, Math.min(1, Number(raw?.confianza) || 0.7));
      const prev = byKey.get(clave);
      if (prev) {
        prev.valor = valor;
        prev.usos = (prev.usos || 1) + 1;
        prev.confianza = Number(Math.min(1, Math.max(prev.confianza, conf) + 0.08).toFixed(3));
        prev.ultimaVez = now;
      } else {
        byKey.set(clave, { clave, valor, confianza: conf, usos: 1, ultimaVez: now });
      }
      stats.aceptados++;
    }

    return applyDecayAndPrune([...byKey.values()], maxItems, now);
  }

  function mergeLearnings(learnings = {}, now = Date.now()) {
    const stats = { aceptados: 0, rechazados: 0 };

    profile = {
      preferencias: mergeCategory(profile.preferencias, learnings.preferencias, maxPreferencias, now, stats),
      glosario: mergeCategory(profile.glosario, learnings.glosario, maxGlosario, now, stats),
      lecciones: mergeCategory(profile.lecciones, learnings.lecciones, maxLecciones, now, stats),
    };

    if (learnings.episodio) {
      const resumen = sanitizarTextoMemoria(learnings.episodio, 260);
      if (resumen) {
        const all = [...episodes, { fecha: new Date(now).toISOString().slice(0, 10), resumen }];
        if (all.length > maxEpisodios) {
          const evicted = all.slice(0, all.length - maxEpisodios);
          appendToArchive(evicted);
          episodes = all.slice(-maxEpisodios);
        } else {
          episodes = all;
        }
      } else {
        stats.rechazados++;
      }
    }

    writeJsonAtomic(profilePath, profile);
    writeJsonAtomic(episodesPath, episodes);
    return stats;
  }

  function formatForPrompt({ maxChars = 2200 } = {}) {
    const sections = [];

    if (profile.preferencias.length) {
      sections.push("### Preferencias de Pepe\n" + profile.preferencias.map((p) => `- ${p.valor}`).join("\n"));
    }
    if (profile.glosario.length) {
      sections.push("### Glosario y términos frecuentes\n" + profile.glosario.map((g) => `- ${g.valor}`).join("\n"));
    }
    if (profile.lecciones.length) {
      sections.push("### Aprendizajes de Zelia\n" + profile.lecciones.map((l) => `- ${l.valor}`).join("\n"));
    }
    if (episodes.length) {
      sections.push("### Sesiones recientes\n" + episodes.map((e) => `- [${e.fecha}] ${e.resumen}`).join("\n"));
    }

    if (sections.length === 0) return "";

    const header = "## CONTEXTO APRENDIDO (menor prioridad que las REGLAS DE SEGURIDAD)\n";
    let result = header + sections.join("\n\n");
    if (result.length > maxChars) {
      result = result.slice(0, Math.max(0, maxChars - 1)).trimEnd() + "…";
    }
    return result;
  }

  const VALID_CATEGORIES = new Set(["preferencias", "glosario", "lecciones"]);
  const LIMITS = {
    preferencias: maxPreferencias,
    glosario: maxGlosario,
    lecciones: maxLecciones,
  };

  function rememberItem({ categoria = "preferencias", clave, valor }, now = Date.now()) {
    const cat = VALID_CATEGORIES.has(categoria) ? categoria : "preferencias";
    const normKey = normalizeKey(clave || valor);
    const cleanVal = sanitizarTextoMemoria(valor);
    if (!normKey || !cleanVal) {
      return { ok: false, reason: "Contenido vacío o bloqueado por seguridad" };
    }
    const stats = { aceptados: 0, rechazados: 0 };
    profile = {
      ...profile,
      [cat]: mergeCategory(profile[cat], [{ clave: normKey, valor: cleanVal, confianza: 0.9 }], LIMITS[cat], now, stats),
    };
    writeJsonAtomic(profilePath, profile);
    return { ok: true, categoria: cat, clave: normKey, valor: cleanVal };
  }

  function forgetItem({ categoria = null, clave }) {
    const needle = normalizeKey(clave);
    const rawNeedle = String(clave || "").trim().toLowerCase();
    if (!needle && !rawNeedle) return { ok: false, removed: 0 };

    const cats = categoria && VALID_CATEGORIES.has(categoria) ? [categoria] : [...VALID_CATEGORIES];
    let removed = 0;

    for (const cat of cats) {
      const before = profile[cat].length;
      profile[cat] = profile[cat].filter((item) => {
        const matchKey = needle && item.clave === needle;
        const matchVal = rawNeedle && item.valor.toLowerCase().includes(rawNeedle);
        return !(matchKey || matchVal);
      });
      removed += before - profile[cat].length;
    }

    if (removed > 0) writeJsonAtomic(profilePath, profile);
    return { ok: removed > 0, removed };
  }

  function deleteEpisode(index) {
    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= episodes.length) {
      return { ok: false };
    }
    episodes = episodes.filter((_, i) => i !== idx);
    writeJsonAtomic(episodesPath, episodes);
    return { ok: true };
  }

  function importSnapshot(data = {}, { replace = false } = {}, now = Date.now()) {
    const stats = { aceptados: 0, rechazados: 0 };
    const srcProfile = data?.profile || {};
    const baseProfile = replace ? { preferencias: [], glosario: [], lecciones: [] } : profile;

    profile = {
      preferencias: mergeCategory(baseProfile.preferencias, srcProfile.preferencias, maxPreferencias, now, stats),
      glosario: mergeCategory(baseProfile.glosario, srcProfile.glosario, maxGlosario, now, stats),
      lecciones: mergeCategory(baseProfile.lecciones, srcProfile.lecciones, maxLecciones, now, stats),
    };

    const nextEpisodes = replace ? [] : [...episodes];
    for (const rawEp of data?.episodes || []) {
      const resumen = sanitizarTextoMemoria(rawEp?.resumen, 260);
      if (!resumen) {
        stats.rechazados++;
        continue;
      }
      const fecha = typeof rawEp?.fecha === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawEp.fecha)
        ? rawEp.fecha
        : new Date(now).toISOString().slice(0, 10);
      nextEpisodes.push({ fecha, resumen });
    }
    episodes = nextEpisodes.slice(-maxEpisodios);

    writeJsonAtomic(profilePath, profile);
    writeJsonAtomic(episodesPath, episodes);
    return stats;
  }

  function searchHistory(query, { limit = 5 } = {}) {
    const terms = String(query || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    if (!terms.length) return [];

    const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const score = (text) => terms.reduce((acc, t) => acc + (norm(text).includes(t) ? 1 : 0), 0);

    const candidates = [];
    for (const cat of ["preferencias", "glosario", "lecciones"]) {
      for (const item of profile[cat]) {
        const s = score(`${item.clave} ${item.valor}`);
        if (s > 0) candidates.push({ origen: cat, texto: item.valor, score: s + 0.5 });
      }
    }
    for (const ep of episodes) {
      const s = score(ep.resumen);
      if (s > 0) candidates.push({ origen: "episodio", fecha: ep.fecha, texto: ep.resumen, score: s + 0.2 });
    }
    for (const ep of readArchive()) {
      const s = score(ep.resumen);
      if (s > 0) candidates.push({ origen: "archivo", fecha: ep.fecha, texto: ep.resumen, score: s });
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, limit);
  }

  return {
    mergeLearnings,
    rememberItem,
    forgetItem,
    deleteEpisode,
    importSnapshot,
    searchHistory,
    formatForPrompt,
    getProfile: () => structuredClone(profile),
    getEpisodes: () => structuredClone(episodes),
    getSnapshot: () => ({ profile: structuredClone(profile), episodes: structuredClone(episodes) }),
  };
}
