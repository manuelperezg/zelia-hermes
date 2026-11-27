/**
 * Ejecuta la herramienta de voz `zelia_memory` (recordar / olvidar / listar).
 * Devuelve texto claro para leerse en voz alta y una bandera `changed` para refrescar la UI.
 */
export function executeMemoryTool(store, args = {}) {
  if (!store) {
    return { result: "La memoria de Zelia está desactivada en este momento.", changed: false };
  }

  const accion = String(args.accion || "").toLowerCase();

  if (accion === "listar") {
    const { profile, episodes } = store.getSnapshot();
    const partes = [];
    if (profile.preferencias.length) {
      partes.push(`Preferencias: ${profile.preferencias.map((p) => p.valor).join("; ")}`);
    }
    if (profile.glosario.length) {
      partes.push(`Glosario: ${profile.glosario.map((g) => g.valor).join("; ")}`);
    }
    if (profile.lecciones.length) {
      partes.push(`Lecciones: ${profile.lecciones.map((l) => l.valor).join("; ")}`);
    }
    if (episodes.length) {
      partes.push(`Recientes: ${episodes.map((e) => e.resumen).join("; ")}`);
    }
    if (partes.length === 0) {
      return { result: "Todavía no tengo aprendizajes guardados sobre ti.", changed: false };
    }
    return { result: partes.join(". "), changed: false };
  }

  if (accion === "recordar") {
    const res = store.rememberItem({
      categoria: args.categoria || "preferencias",
      clave: args.clave || args.valor,
      valor: args.valor,
    });
    if (!res.ok) {
      return {
        result: `No pude guardar eso en memoria (${res.reason}).`,
        changed: false,
      };
    }
    return {
      result: `Guardado en ${res.categoria}: ${res.valor}`,
      changed: true,
    };
  }

  if (accion === "olvidar") {
    const res = store.forgetItem({
      categoria: args.categoria || null,
      clave: args.clave || args.valor,
    });
    if (!res.ok) {
      return { result: "No encontré ningún recuerdo que coincida con eso.", changed: false };
    }
    return {
      result: `Listo, olvidé ${res.removed} recuerdo${res.removed > 1 ? "s" : ""}.`,
      changed: true,
    };
  }

  if (accion === "buscar") {
    const query = args.clave || args.valor || "";
    const hits = store.searchHistory(query, { limit: 5 });
    if (!hits.length) {
      return { result: `No encontré recuerdos históricos relacionados con "${query}".`, changed: false };
    }
    const text = hits
      .map((h) => (h.fecha ? `[${h.fecha}] ${h.texto}` : h.texto))
      .join("; ");
    return { result: `Encontré esto en tu historial: ${text}`, changed: false };
  }

  return { result: `Acción de memoria desconocida: ${accion}`, changed: false };
}
