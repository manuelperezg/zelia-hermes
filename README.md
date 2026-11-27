# Zelia <-> Hermes (`bridge`)

Puente local de voz en tiempo real en Node.js que conecta el navegador (micrófono y bocina) con **Gemini Live API** (voz y personalidad de **Zelia**) y con el agente local **Hermes** (`hermes chat`).

La llave de Gemini (`GEMINI_API_KEY`) vive únicamente en el backend local y nunca se expone al navegador.

---

## Arquitectura

```text
Navegador (public/)                   Bridge local (Node.js)                 Servicios
───────────────────                   ──────────────────────                 ─────────
worklet.js (16 kHz, 30 ms, gate) ──▶  ClientSession (WS binario PCM16)  ──▶  Gemini Live (Bidi WS)
player-worklet.js (24 kHz ring)  ◀──  GeminiSession (resumption/goAway) ◀──  Audio + Transcripciones
memory-panel.js (/api/memory)    ◀─▶  MemoryStore + MemoryConsolidator  ──▶  Gemini REST (post-sesión)
                                      HermesRunner (semáforo + abort)   ──▶  CLI `hermes chat`
```

---

## Características principales

### 1. Conexión resiliente y manejo de errores
* **Reanudación transparente (`sessionResumption` + `goAway`):** Guarda `sessionResumptionUpdate.newHandle` y, ante un aviso `goAway`, abre un nuevo socket contra Gemini y hace el intercambio sin desconectar al navegador ni perder contexto.
* **Compresión de ventana (`contextWindowCompression`):** Habilita `slidingWindow` para sesiones largas de audio.
* **Reconexión inteligente y keepalive:** *Heartbeat* (`ping`/`pong`) cada 25 s para limpiar sockets zombis y reconexión con *backoff* exponencial + *jitter*.
* **Manejo dedicado de cuota excedida (`429` / `RESOURCE_EXHAUSTED`):** Detecta cuota agotada en handshake HTTP `429` (incluyendo `Retry-After`), cierres WebSocket o errores JSON; detiene los reintentos inmediatamente, notifica `{ t: "cuota" }` a la UI y cierra el WebSocket del cliente con código `4029`.

### 2. Baja latencia de audio y herramientas
* **Transporte WebSocket binario (PCM16):** Sin codificación Base64/JSON entre navegador y servidor en ambos sentidos.
* **Captura de 30 ms + Filtro de ruido (`public/worklet.js`):** Emite chunks de 480 muestras a 16 kHz (*zero-copy* `ArrayBuffer`) con *noise gate* opcional (~420 ms de *hangover*) para evitar que el VAD remoto se quede atascado en ruido ambiente.
* **Reproductor con *ring buffer* (`public/player-worklet.js`):** Reproducción a 24 kHz con *jitter buffer* inicial de 20 ms y corte instantáneo (`clear`) al interrumpir a Zelia (*barge-in*).
* **Tool calling paralelo y cancelable:** Ejecuta múltiples `functionCalls` en paralelo (`Promise.all`) y aborta procesos `hermes` en curso ante `toolCallCancellation` vía `AbortController`.
* **I/O no bloqueante:** Archivos estáticos cacheados en memoria y bitácora asíncrona (`sesiones.log`) con rotación automática al superar 5 MB.

### 3. Memoria y contexto inteligente (auto-aprendizaje)
* **3 capas con presupuesto fijo de tokens:**
  1. **Núcleo inmutable (`prompt.md`):** Identidad, tono y reglas de seguridad (nunca auto-modificables).
  2. **Perfil aprendido (`memory/profile.json`):** `preferencias`, `glosario` (correcciones de voz/dominio) y `lecciones`, con fusión por clave y *decay* temporal de entradas viejas.
  3. **Episodios recientes (`memory/episodes.json`):** Ventana rodante de las últimas 5 sesiones.
* **Reflexión post-sesión (0 ms de latencia en vivo):** Al colgar, `src/memory-consolidator.mjs` analiza transcripciones, interrupciones (`interrupted`) y metadata de `hermes_ask` con `gemini-2.5-flash` para actualizar la memoria en segundo plano.
* **Control por voz (`zelia_memory`):** Zelia puede `recordar`, `olvidar` y `listar` aprendizajes al instante y refrescar la UI en tiempo real.
* **Panel lateral interactivo (`public/memory-panel.js`):** Botón **Memoria** en la interfaz para ver, agregar, editar o borrar cualquier recuerdo o episodio.
* **Guardrails de seguridad (`src/memory-sanitizer.mjs`):** Bloquea secretos/PII (API keys, tokens, contraseñas, correos, tarjetas) y patrones de *prompt injection*, y nunca persiste salidas crudas devueltas por Hermes.

### 4. Escalabilidad y aislamiento
* **Aislamiento de sesiones:** Abre `http://127.0.0.1:8787/?sesion=mi_sesion` para aislar el historial de Hermes por pestaña o usuario.
* **Límites y *backpressure*:** Límite de clientes simultáneos, semáforo de concurrencia para `hermes chat` y descarte de frames de audio viejos si `bufferedAmount` supera el umbral configurado.

---

## Estructura del proyecto

```text
bridge/
├── server.mjs                 # Punto de entrada (arranque, navegador, señales, auto-apagado)
├── bridge-core.mjs            # Fachada del servidor HTTP + WebSocket y exportaciones públicas
├── persona.mjs                # Setup de Gemini Live y declaraciones (hermes_ask, zelia_memory)
├── prompt.md                  # Identidad, estilo y reglas de seguridad de Zelia
├── src/
│   ├── config.mjs             # Carga de .env y configuración centralizada
│   ├── logger.mjs             # Logger asíncrono con rotación (>5 MB)
│   ├── static-files.mjs       # Caché y servicio HTTP de activos estáticos
│   ├── audio-metrics.mjs      # Cálculo RMS PCM16 y resumen cada 3 s
│   ├── semaphore.mjs          # Semáforo asíncrono con soporte AbortSignal
│   ├── hermes-client.mjs      # Sanitización de sesión y ejecutor de `hermes chat`
│   ├── gemini-errors.mjs      # Detección y payload de cuota excedida (429 / 4029)
│   ├── gemini-session.mjs     # Ciclo de vida WS con Gemini Live
│   ├── client-session.mjs     # Orquestación Browser <-> Gemini <-> Hermes <-> Memoria
│   ├── session-transcript.mjs # Recolector ligero de turnos e interrupciones en memoria
│   ├── memory-sanitizer.mjs   # Filtro de secretos, PII y prompt injection
│   ├── memory-store.mjs       # Persistencia atómica, fusión, decay y formato para prompt
│   ├── memory-consolidator.mjs# Reflexión post-sesión vía Gemini REST
│   ├── memory-tool.mjs        # Ejecución de la herramienta de voz `zelia_memory`
│   └── memory-api.mjs         # Endpoints REST `/api/memory` (GET / POST / DELETE)
├── public/
│   ├── index.html             # Interfaz semántica con chat y panel lateral de memoria
│   ├── styles.css             # Estilos de la aplicación y panel lateral
│   ├── app.js                 # Cliente modular (ChatUI, AudioEngine, BridgeClient)
│   ├── memory-panel.js        # Controlador del panel lateral de memoria
│   ├── worklet.js             # AudioWorklet de captura (16 kHz, 30 ms, noise gate)
│   └── player-worklet.js      # AudioWorklet de reproducción (24 kHz, ring buffer)
└── test/
    ├── persona.test.mjs       # Pruebas de configuración y declaraciones de herramientas
    ├── worklets.test.mjs      # Pruebas de CaptureProcessor y PlayerProcessor
    ├── memory.test.mjs        # Pruebas de sanitizador, store, transcript, consolidador y tool
    └── bridge-core.test.mjs   # Pruebas unitarias y de integración del puente + API
```

---

## Instalación y uso

### Requisitos
* Node.js 20+ (usa `node:test`, `fetch` nativo y ESM).
* CLI `hermes` disponible en `PATH` (para ejecutar `hermes_ask`).
* Clave de API de Google AI Studio (`GEMINI_API_KEY`).

### Configuración
```bash
npm install
cp .env.example .env
# Edita .env y coloca tu GEMINI_API_KEY
```

### Variables de entorno (`.env`)

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | *(requerida)* | Llave de Google AI Studio para Gemini Live y consolidación de memoria. |
| `PORT` | `8787` | Puerto local del servidor HTTP/WS (`127.0.0.1`). |
| `ZELIA_VOZ` | `Zephyr` | Voz predefinida de Gemini Live. |
| `ZELIA_MODELO` | `gemini-3.8-live` | Modelo de Gemini Live para conversación en tiempo real. |
| `ZELIA_HERMES_SESION` | `zelia-voz` | Sesión por defecto de `hermes chat`. |
| `HERMES_TIMEOUT_MS` | `180000` | Timeout máximo por consulta a Hermes (ms). |
| `ZELIA_RESUMPTION` | `1` | `0` desactiva `sessionResumption`. |
| `ZELIA_COMPRESION` | `1` | `0` desactiva `contextWindowCompression`. |
| `ZELIA_VAD_RAPIDO` | `1` | `0` desactiva la configuración de VAD rápido. |
| `ZELIA_AFECTIVO` | `0` | `1` habilita diálogo afectivo en Gemini Live. |
| `ZELIA_MAX_CLIENTES` | `10` | Límite de conexiones WebSocket simultáneas. |
| `ZELIA_MAX_HERMES` | `2` | Máximo de procesos `hermes` concurrentes. |
| `ZELIA_MAX_WS_BUFFER` | `65536` | Umbral de *backpressure* en bytes antes de descartar audio obsoleto. |
| `ZELIA_MEMORIA` | `1` | `0` desactiva la memoria aprendida y su consolidación. |
| `ZELIA_MEMORIA_MODELO` | `gemini-2.5-flash` | Modelo usado para la reflexión post-sesión. |
| `ZELIA_IDLE_MIN` | `20` | Minutos de inactividad antes de auto-apagarse (`0` = nunca). |
| `ZELIA_NO_ABRIR` | `0` | `1` evita abrir el navegador automáticamente al arrancar. |

### Ejecutar
```bash
npm start
```
Abrirá `http://127.0.0.1:8787` automáticamente. Para usar una sesión aislada de Hermes: `http://127.0.0.1:8787/?sesion=trabajo`.

---

## Endpoints locales

* **`WS /ws`** (`?sesion=<nombre>` opcional): Canal bidireccional de audio binario PCM16 y eventos JSON de control (`listo`, `estado`, `tu`, `zelia`, `turno`, `interrumpido`, `hermes`, `memoria_actualizada`, `cuota`, `error`, `cerrado`). Restringido a `Origin` local.
* **`GET /api/memory`**: Devuelve `{ profile, episodes }`.
* **`POST /api/memory`**: Guarda o actualiza un recuerdo (`{ categoria, clave, valor }`). Responde `400` si el contenido es rechazado por el sanitizador de seguridad.
* **`DELETE /api/memory`**: Elimina por `?categoria=...&clave=...` o por índice de episodio (`?episodio=0`).

---

## Pruebas

La suite está escrita con el runner nativo de Node (`node:test`) bajo metodología TDD (26 pruebas unitarias y de integración):

```bash
npm test
```
