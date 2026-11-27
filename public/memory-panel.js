const CATEGORY_LABELS = {
  preferencias: "Preferencias de Pepe",
  glosario: "Glosario y términos",
  lecciones: "Lecciones de Zelia",
};

function authHeaders(extra = {}) {
  const token = new URLSearchParams(location.search).get("token");
  return token ? { ...extra, authorization: `Bearer ${token}` } : extra;
}

/** Panel lateral interactivo para inspeccionar, agregar, editar y olvidar aprendizajes de Zelia. */
export class MemoryPanel {
  constructor() {
    this.panel = document.getElementById("memory-panel");
    this.toggleBtn = document.getElementById("btn-mem");
    this.closeBtn = document.getElementById("btn-mem-close");
    this.exportBtn = document.getElementById("btn-mem-export");
    this.importBtn = document.getElementById("btn-mem-import");
    this.importFile = document.getElementById("mem-import-file");
    this.listEl = document.getElementById("mem-list");
    this.form = document.getElementById("mem-form");
    this.catInput = document.getElementById("mem-cat");
    this.keyInput = document.getElementById("mem-key");
    this.valInput = document.getElementById("mem-val");
    this.msgEl = document.getElementById("mem-msg");

    this.#bindEvents();
  }

  toggle() {
    const willOpen = this.panel.hidden;
    this.panel.hidden = !willOpen;
    if (willOpen) this.refresh();
  }

  async refresh() {
    try {
      const res = await fetch("/api/memory", { headers: authHeaders() });
      if (!res.ok) {
        this.#setMessage("Memoria desactivada o no disponible.", true);
        return;
      }
      const data = await res.json();
      this.#render(data);
    } catch {
      this.#setMessage("No se pudo cargar la memoria.", true);
    }
  }

  #bindEvents() {
    this.toggleBtn?.addEventListener("click", () => this.toggle());
    this.closeBtn?.addEventListener("click", () => { this.panel.hidden = true; });
    this.exportBtn?.addEventListener("click", () => this.#exportJson());
    this.importBtn?.addEventListener("click", () => this.importFile?.click());
    this.importFile?.addEventListener("change", () => this.#importJsonFile());

    this.form?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      await this.#saveForm();
    });
  }

  async #exportJson() {
    try {
      const res = await fetch("/api/memory", { headers: authHeaders() });
      if (!res.ok) return;
      const data = await res.json();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `zelia-memoria-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      this.#setMessage("Memoria exportada.", false);
    } catch {
      this.#setMessage("No se pudo exportar.", true);
    }
  }

  async #importJsonFile() {
    const file = this.importFile?.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const res = await fetch("/api/memory/import", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) {
        this.#setMessage(data.error || "Error al importar.", true);
        return;
      }
      this.#render(data);
      const st = data.stats || {};
      this.#setMessage(`Importado (+${st.aceptados || 0} aceptados, ${st.rechazados || 0} bloqueados).`, false);
    } catch {
      this.#setMessage("Archivo JSON inválido.", true);
    } finally {
      this.importFile.value = "";
    }
  }

  async #saveForm() {
    const categoria = this.catInput.value;
    const clave = this.keyInput.value.trim();
    const valor = this.valInput.value.trim();
    if (!valor) return;

    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({ categoria, clave: clave || valor, valor }),
      });
      const data = await res.json();
      if (!res.ok) {
        this.#setMessage(data.error || "No se pudo guardar.", true);
        return;
      }
      this.keyInput.value = "";
      this.valInput.value = "";
      this.#setMessage("Guardado en memoria.", false);
      this.#render(data);
    } catch {
      this.#setMessage("Error de red al guardar.", true);
    }
  }

  async #deleteItem(categoria, clave) {
    const qs = new URLSearchParams({ categoria, clave });
    const res = await fetch(`/api/memory?${qs}`, { method: "DELETE", headers: authHeaders() });
    if (res.ok) {
      this.#render(await res.json());
      this.#setMessage("Recuerdo eliminado.", false);
    }
  }

  async #deleteEpisode(index) {
    const res = await fetch(`/api/memory?episodio=${index}`, { method: "DELETE", headers: authHeaders() });
    if (res.ok) {
      this.#render(await res.json());
      this.#setMessage("Episodio eliminado.", false);
    }
  }

  #editItem(categoria, item) {
    this.catInput.value = categoria;
    this.keyInput.value = item.clave;
    this.valInput.value = item.valor;
    this.valInput.focus();
    this.#setMessage(`Editando "${item.clave}"…`, false);
  }

  #setMessage(text, isError) {
    this.msgEl.textContent = text;
    this.msgEl.className = isError ? "mem-msg err-txt" : "mem-msg";
  }

  #render({ profile, episodes }) {
    this.listEl.innerHTML = "";
    let total = 0;

    for (const [cat, title] of Object.entries(CATEGORY_LABELS)) {
      const items = profile?.[cat] ?? [];
      if (!items.length) continue;
      total += items.length;

      const sec = document.createElement("section");
      sec.className = "mem-section";
      const h3 = document.createElement("h3");
      h3.textContent = title;
      sec.append(h3);

      for (const item of items) {
        const card = document.createElement("div");
        card.className = "mem-item";

        const text = document.createElement("div");
        text.className = "mem-text";
        text.textContent = item.valor;

        const meta = document.createElement("div");
        meta.className = "mem-meta";
        meta.textContent = `${item.clave} · conf ${Math.round((item.confianza || 0) * 100)}%`;

        const actions = document.createElement("div");
        actions.className = "mem-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "mini";
        editBtn.textContent = "Editar";
        editBtn.onclick = () => this.#editItem(cat, item);

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "mini danger";
        delBtn.textContent = "Olvidar";
        delBtn.onclick = () => this.#deleteItem(cat, item.clave);

        actions.append(editBtn, delBtn);
        card.append(text, meta, actions);
        sec.append(card);
      }
      this.listEl.append(sec);
    }

    if (episodes?.length) {
      total += episodes.length;
      const sec = document.createElement("section");
      sec.className = "mem-section";
      const h3 = document.createElement("h3");
      h3.textContent = "Sesiones recientes";
      sec.append(h3);

      episodes.forEach((ep, idx) => {
        const card = document.createElement("div");
        card.className = "mem-item";

        const text = document.createElement("div");
        text.className = "mem-text";
        text.textContent = `[${ep.fecha}] ${ep.resumen}`;

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "mini danger";
        delBtn.textContent = "Borrar";
        delBtn.onclick = () => this.#deleteEpisode(idx);

        card.append(text, delBtn);
        sec.append(card);
      });
      this.listEl.append(sec);
    }

    if (total === 0) {
      const empty = document.createElement("p");
      empty.className = "mem-empty";
      empty.textContent = "Aún no hay aprendizajes guardados. Puedes pedirle a Zelia por voz que recuerde algo o agregarlo abajo.";
      this.listEl.append(empty);
    }
  }
}
