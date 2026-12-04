# Zelia <-> Hermes (`bridge`)

Puente local de voz en tiempo real en Node.js que conecta el navegador (micrófono y bocina) con **Gemini Live API** (voz y personalidad de **Zelia**) y con el agente local **Hermes** (`hermes chat` o daemon HTTP local).

La llave de Gemini (`GEMINI_API_KEY`) vive únicamente en el backend y nunca se expone al navegador.

---

## Arquitectura

```text
Navegador (public/, PWA)              Bridge local (Node.js)                 Servicios
────────────────────────              ──────────────────────                 ─────────
worklet.js (16 kHz, 30 ms, gate) ──▶  ClientSession (WS binario PCM16)  ──▶  Gemini Live (Bidi WS)
player-worklet.js (24 kHz ring)  ◀──  GeminiSession (resumption/goAway) ◀──  Audio + Transcripciones
voice-controls.js + audio-devices     ActionGuard + ConversationModes
memory-panel.js (/api/memory)    ◀─▶  MemoryStore + MemoryConsolidator  ──▶  Gemini REST (post-sesión)
metrics badge (/api/metrics)     ◀──  MetricsCollector + Auth           ──▶  Hermes HTTP / CLI
```

---

## Características principales

### 1. Conexión resiliente y manejo de errores
* **Reanudación transparente (`sessionResumption` + `goAway`):** Guarda `sessionResumptionUpdate.newHandle` y, ante `goAway`, abre un nuevo socket contra Gemini y hace el intercambio sin desconectar al navegador ni perder contexto.
* **Compresión de ventana (`contextWindowCompression`):** Habilita `slidingWindow` para sesiones largas de audio.
* **Reconexión inteligente y keepalive:** *Heartbeat* (`ping`/`pong`) cada 25 s y reconexión con *backoff* exponencial + *jitter*.
* **Manejo dedicado de cuota excedida (`429` / `RESOURCE_EXHAUSTED`):** Detecta cuota agotada en handshake HTTP `429` (incluyendo `Retry-After`), cierres WebSocket o errores JSON; detiene los reintentos inmediatamente, notifica `{ t: "cuota" }` a la UI y cierra el WebSocket del cliente con código `4029`.

### 2. Audio de baja latencia y controles en vivo
* **Transporte WebSocket binario (PCM16):** Sin codificación Base64/JSON entre navegador y servidor en ambos sentidos.
* **Captura de 30 ms + *Noise Gate* ajustable (`public/worklet.js`):** Emite chunks de 480 muestras a 16 kHz (*zero-copy* `ArrayBuffer`) con umbral configurable (`40–500`), mute sin colgar y telemetría para vúmetro en vivo.
* **Reproductor con *ring buffer* (`public/player-worklet.js`):** Reproducción a 24 kHz con *jitter buffer* inicial de 20 ms y corte instantáneo (`clear`) al interrumpir (*barge-in*).
* **Controles en vivo (`public/voice-controls.js`):** **Mute (`M`)**, **Push-to-Talk (`Espacio`)**, **Callar (`Esc`)**, deslizador de umbral y **vúmetro en tiempo real**.
* **Selector de micrófono y salida de audio (`public/audio-devices.js`):** Persiste tu selección en `localStorage` y soporta `setSinkId`.

### 3. Hermes rápido, cancelable y seguro
* **Modo daemon HTTP sin *cold start* (`ZELIA_HERMES_URL`):** Consulta un endpoint HTTP local de Hermes con *fallback* automático al CLI `hermes chat --oneshot` si el daemon no responde.
* **Tool calling paralelo, cancelable y opcionalmente no bloqueante:** Ejecución en paralelo (`Promise.all`), soporte `ZELIA_TOOL_NON_BLOCKING=1`, cancelación desde Gemini (`toolCallCancellation`) o desde el botón **Cancelar** + cronómetro en vivo en la UI.
* **Confirmación visual para acciones sensibles (`src/action-guard.mjs`):** Detecta acciones destructivas, despliegues, envíos externos o pagos y exige aprobación explícita en pantalla (**Aprobar / Cancelar**) antes de ejecutar `hermes_ask`.

### 4. Memoria inteligente, modos y productividad
* **Memoria en 3 capas + archivo histórico:**
  1. **Núcleo inmutable (`prompt.md`):** Identidad, tono y reglas de seguridad.
  2. **Perfil aprendido (`memory/profile.json`):** `preferencias`, `glosario` y `lecciones`, con fusión por clave y *decay* temporal.
  3. **Episodios recientes (`memory/episodes.json`) + Archivo (`memory/archive.jsonl`):** Ventana rodante de 5 sesiones con archivado automático y búsqueda histórica bajo demanda.
* **Reflexión post-sesión (0 ms de latencia en vivo):** Al colgar, `src/memory-consolidator.mjs` analiza transcripciones, interrupciones y metadata de Hermes con `gemini-2.5-flash`.
* **Control por voz (`zelia_memory`) y panel lateral (`public/memory-panel.js`):** `recordar`, `olvidar`, `listar` y `buscar` por voz; panel lateral con edición, eliminación, **Exportar JSON** e **Importar JSON** (validado por `src/memory-sanitizer.mjs` contra secretos/PII y *prompt injection*).
* **Modos de conversación (`src/conversation-modes.mjs`):** `Normal`, `Incidente`, `Arquitectura` y `Silencioso` (solo texto en pantalla sin audio de salida), cambiables en vivo.
* **Exportar sesión:** Botón **Copiar MD** para copiar la conversación actual en Markdown.

### 5. Observabilidad, seguridad y PWA
* **Métricas en vivo (`GET /api/metrics`):** `TTFA`, duración y cancelaciones de `hermes_ask`, *drops*, reconexiones, errores de cuota y badge en vivo en la UI.
* **Seguridad:** Validación de `Origin` anti-CSRF en `/ws` y `POST`/`DELETE /api/memory*`, más autenticación opcional por token (`ZELIA_AUTH_TOKEN`, comparación *constant-time*) para uso fuera de `127.0.0.1` (`ZELIA_HOST=0.0.0.0`) con soporte automático de `wss://`.
* **PWA instalable:** Incluye `manifest.json`, `icon.svg` y Service Worker (`sw.js`) para instalar Zelia como app de escritorio.

---

## Estructura del proyecto

```text
bridge/
├── server.mjs                 # Punto de entrada (arranque, navegador, señales, auto-apagado)
├── bridge-core.mjs            # Fachada del servidor HTTP + WebSocket y exportaciones públicas
├── persona.mjs                # Setup de Gemini Live y declaraciones (hermes_ask, zelia_memory)
├── prompt.md                  # Identidad, estilo y reglas de seguridad de Zelia
├── src/
│   ├── auth.mjs               # Autenticación opcional por token (Bearer / header / query)
│   ├── action-guard.mjs       # Detección de acciones sensibles para confirmación visual
│   ├── audio-metrics.mjs      # Cálculo RMS PCM16 y resumen cada 3 s
│   ├── client-session.mjs     # Orquestación Browser <-> Gemini <-> Hermes <-> Memoria
│   ├── config.mjs             # Carga de .env y configuración centralizada
│   ├── conversation-modes.mjs # Modos Normal, Incidente, Arquitectura y Silencioso
│   ├── gemini-errors.mjs      # Detección y payload de cuota excedida (429 / 4029)
│   ├── gemini-session.mjs     # Ciclo de vida WS con Gemini Live
│   ├── hermes-client.mjs      # Sanitización de sesión y ejecutor HTTP / CLI de Hermes
│   ├── logger.mjs             # Logger asíncrono con rotación (>5 MB)
│   ├── memory-api.mjs         # Endpoints REST `/api/memory` y `/api/memory/import`
│   ├── memory-consolidator.mjs# Reflexión post-sesión vía Gemini REST
│   ├── memory-sanitizer.mjs   # Filtro de secretos, PII y prompt injection
│   ├── memory-store.mjs       # Persistencia atómica, fusión, decay, archivo y búsqueda
│   ├── memory-tool.mjs        # Ejecución de la herramienta de voz `zelia_memory`
│   ├── metrics-collector.mjs  # Métricas operativas para `/api/metrics`
│   ├── semaphore.mjs          # Semáforo asíncrono con soporte AbortSignal
│   ├── session-transcript.mjs # Recolector ligero de turnos e interrupciones en memoria
│   └── static-files.mjs       # Caché y servicio HTTP de activos estáticos y PWA
├── public/
│   ├── index.html             # Interfaz semántica con chat, barra de voz y panel de memoria
│   ├── styles.css             # Estilos de la aplicación, controles y panel lateral
│   ├── app.js                 # Cliente modular (ChatUI, AudioEngine, BridgeClient)
│   ├── voice-controls.js      # Mute (M), Push-to-Talk (Espacio), Callar (Esc), vúmetro
│   ├── audio-devices.js       # Selector de micrófono y salida de audio
│   ├── memory-panel.js        # Panel lateral de memoria (CRUD + exportar/importar JSON)
│   ├── worklet.js             # AudioWorklet de captura (16 kHz, 30 ms, gate, mute, nivel)
│   ├── player-worklet.js      # AudioWorklet de reproducción (24 kHz, ring buffer)
│   ├── manifest.json          # Web App Manifest (PWA)
│   ├── icon.svg               # Icono vectorial
│   └── sw.js                  # Service Worker ligero (network-first)
└── test/
    ├── persona.test.mjs       # Pruebas de configuración y herramientas
    ├── worklets.test.mjs      # Pruebas de CaptureProcessor y PlayerProcessor
    ├── memory.test.mjs        # Pruebas de sanitizador, store, archivo, búsqueda, consolidador y tool
    ├── metrics.test.mjs       # Pruebas del recolector de métricas
    ├── fase3.test.mjs         # Pruebas de modos de conversación y action-guard
    ├── fase4.test.mjs         # Pruebas de auth, Hermes HTTP runner y NON_BLOCKING
    └── bridge-core.test.mjs   # Pruebas unitarias y de integración del puente + APIs
```

---

## Instalación y configuración

### Requisitos
* Node.js 20+ (usa `node:test`, `fetch` nativo y ESM).
* CLI `hermes` disponible en `PATH` (o daemon HTTP en `ZELIA_HERMES_URL`).
* Clave de API de Google AI Studio (`GEMINI_API_KEY`).

```bash
npm install
cp .env.example .env
# Edita .env y coloca tu GEMINI_API_KEY
npm start
```

### Arranque en 1 clic (Portable en Windows)
* **Doble clic en `Zelia.vbs`:** Arranca el puente en segundo plano sin ventana de consola (si falta `node_modules`, lo instala automáticamente) y abre Zelia en una ventana limpia estilo app de escritorio (`--app=`). Si ya estaba corriendo, simplemente abre la ventana sin duplicar procesos.
* **Anclar a la barra de tareas (1 clic):** Ejecuta una vez:
  ```powershell
  powershell -ExecutionPolicy Bypass -File crear-acceso-directo.ps1
  ```
  Luego haz clic derecho en el acceso directo **Zelia** del Escritorio → **Anclar a la barra de tareas**.
* Si prefieres abrir en una pestaña normal del navegador en vez de ventana de app, define `ZELIA_MODO_VENTANA=0` en `.env`.

### Variables de entorno (`.env`)

| Variable | Por defecto | Descripción |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | *(requerida)* | Llave de Google AI Studio para Gemini Live y consolidación de memoria. |
| `PORT` | `8787` | Puerto del servidor HTTP/WS. |
| `ZELIA_HOST` | `127.0.0.1` | Host de escucha (`0.0.0.0` recomendado solo junto con `ZELIA_AUTH_TOKEN`). |
| `ZELIA_AUTH_TOKEN` | *(vacío)* | Token opcional para proteger `/ws` y `/api/*` (`Bearer`, `x-zelia-token` o `?token=`). |
| `ZELIA_VOZ` | `Sulafat` | Voz predefinida de Gemini Live (`Sulafat`, `Aoede`, `Vindemiatrix`, `Callirrhoe`, `Zephyr`). |
| `ZELIA_MODELO` | `gemini-3.8-live` | Modelo de Gemini Live para conversación en tiempo real. |
| `ZELIA_HERMES_SESION` | `zelia-voz` | Sesión por defecto de `hermes chat`. |
| `ZELIA_HERMES_URL` | *(vacío)* | Endpoint HTTP local de Hermes (evita *cold start* del CLI, con *fallback* automático). |
| `ZELIA_TOOL_NON_BLOCKING` | `0` | `1` marca `hermes_ask` con `behavior: "NON_BLOCKING"`. |
| `HERMES_TIMEOUT_MS` | `180000` | Timeout máximo por consulta a Hermes (ms). |
| `ZELIA_RESUMPTION` | `1` | `0` desactiva `sessionResumption`. |
| `ZELIA_COMPRESION` | `1` | `0` desactiva `contextWindowCompression`. |
| `ZELIA_VAD_RAPIDO` | `1` | `0` desactiva la configuración de VAD rápido. |
| `ZELIA_AFECTIVO` | `0` | `1` habilita diálogo afectivo en Gemini Live. |
| `ZELIA_MAX_CLIENTES` | `10` | Límite de conexiones WebSocket simultáneas. |
| `ZELIA_MAX_HERMES` | `2` | Máximo de consultas a Hermes concurrentes. |
| `ZELIA_MAX_WS_BUFFER` | `65536` | Umbral de *backpressure* en bytes antes de descartar audio obsoleto. |
| `ZELIA_MEMORIA` | `1` | `0` desactiva la memoria aprendida y su consolidación. |
| `ZELIA_MEMORIA_MODELO` | `gemini-2.5-flash` | Modelo usado para la reflexión post-sesión. |
| `ZELIA_IDLE_MIN` | `20` | Minutos de inactividad antes de auto-apagarse (`0` = nunca). |
| `ZELIA_NO_ABRIR` | `0` | `1` evita abrir el navegador automáticamente al arrancar. |

---

## Endpoints locales

* **`WS /ws`** (`?sesion=<nombre>&modo=<modo>&token=<token>`): Canal bidireccional de audio binario PCM16 y eventos JSON de control.
* **`GET /api/metrics`**: Métricas en vivo (`uptimeSec`, `activeClients`, `ttfa`, `hermes`, `audioDrops`, `reconnects`, `quotaErrors`).
* **`GET /api/memory`**: Devuelve `{ profile, episodes }`.
* **`POST /api/memory`**: Guarda o actualiza un recuerdo (`{ categoria, clave, valor }`). Protegido con validación de `Origin` y sanitizador.
* **`POST /api/memory/import`**: Importa un respaldo JSON (`{ profile, episodes, replace }`) filtrando secretos e inyecciones.
* **`DELETE /api/memory`**: Elimina por `?categoria=...&clave=...` o por índice de episodio (`?episodio=0`).

---

## Pruebas

La suite está escrita con el runner nativo de Node (`node:test`) bajo metodología TDD (**39 pruebas** unitarias y de integración):

```bash
npm test
```
