/**
 * Recolector ligero en memoria de la sesión actual (0 ms de latencia en vivo).
 * Registra únicamente transcripciones de Pepe/Zelia, interrupciones y metadata de Hermes
 * (NUNCA el contenido crudo retornado por Hermes para prevenir prompt injection).
 */
export class SessionTranscript {
  constructor(maxTurns = 80) {
    this.maxTurns = maxTurns;
    this.turns = [];
    this.tools = [];
    this.interruptions = 0;
    this.currentUser = "";
    this.currentZelia = "";
    this.currentInterrupted = false;
  }

  addUser(chunk) {
    if (!chunk) return;
    this.currentUser += chunk;
  }

  addZelia(chunk) {
    if (!chunk) return;
    this.currentZelia += chunk;
  }

  markInterrupted() {
    this.interruptions++;
    this.currentInterrupted = true;
  }

  addHermesCall({ peticion, durMs, ok, cancelado }) {
    this.tools.push({
      peticion: String(peticion || "").slice(0, 200),
      durMs: Number(durMs) || 0,
      ok: Boolean(ok),
      cancelado: Boolean(cancelado),
    });
  }

  endTurn() {
    const userText = this.currentUser.trim();
    const zeliaText = this.currentZelia.trim();

    if (userText) {
      this.#pushTurn({ rol: "pepe", texto: userText });
    }
    if (zeliaText) {
      this.#pushTurn({
        rol: "zelia",
        texto: zeliaText,
        ...(this.currentInterrupted ? { interrumpido: true } : {}),
      });
    }

    this.currentUser = "";
    this.currentZelia = "";
    this.currentInterrupted = false;
  }

  hasEnoughData() {
    const pendingUser = this.currentUser.trim() ? 1 : 0;
    const savedUserTurns = this.turns.filter((t) => t.rol === "pepe").length;
    return savedUserTurns + pendingUser >= 2;
  }

  buildSummary() {
    this.endTurn();
    return {
      turnos: [...this.turns],
      herramientas: [...this.tools],
      estadisticas: {
        totalTurnos: this.turns.length,
        interrupciones: this.interruptions,
        llamadasHermes: this.tools.length,
      },
    };
  }

  #pushTurn(entry) {
    this.turns.push(entry);
    if (this.turns.length > this.maxTurns) {
      this.turns.shift();
    }
  }
}
