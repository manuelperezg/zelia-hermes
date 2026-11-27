import test from "node:test";
import assert from "node:assert/strict";
import { isRequestAuthorized } from "../src/auth.mjs";
import { createHermesRunner } from "../src/hermes-client.mjs";
import { setup } from "../persona.mjs";

test("auth: permite todo sin token y valida Bearer, x-zelia-token y ?token= cuando está activo", () => {
  assert.equal(isRequestAuthorized({ url: "/api/metrics", headers: {} }, ""), true);
  assert.equal(isRequestAuthorized({ url: "/api/metrics", headers: {} }, null), true);

  const secret = "mi-token-super-secreto";
  assert.equal(isRequestAuthorized({ url: "/api/metrics", headers: {} }, secret), false);
  assert.equal(
    isRequestAuthorized({ url: "/api/metrics", headers: { authorization: "Bearer wrong" } }, secret),
    false,
  );
  assert.equal(
    isRequestAuthorized({ url: "/api/metrics", headers: { authorization: `Bearer ${secret}` } }, secret),
    true,
  );
  assert.equal(
    isRequestAuthorized({ url: "/api/metrics", headers: { "x-zelia-token": secret } }, secret),
    true,
  );
  assert.equal(
    isRequestAuthorized({ url: `/ws?sesion=test&token=${secret}`, headers: {} }, secret),
    true,
  );
});

test("hermes-client: usa daemon HTTP cuando endpointUrl está configurado y soporta AbortSignal", async () => {
  let receivedPayload = null;
  const mockFetch = async (_url, opts) => {
    receivedPayload = JSON.parse(opts.body);
    return {
      ok: true,
      json: async () => ({ response: "Respuesta rápida desde daemon Hermes" }),
    };
  };

  const ask = createHermesRunner({
    endpointUrl: "http://127.0.0.1:9090/ask",
    fetchFn: mockFetch,
    fallbackToCli: false,
  });

  const res = await ask("revisa estado", "zelia-voz");
  assert.equal(res, "Respuesta rápida desde daemon Hermes");
  assert.equal(receivedPayload.session, "zelia-voz");
  assert.match(receivedPayload.text, /revisa estado/);

  // Cancelación antes de ejecutar
  const ac = new AbortController();
  ac.abort();
  const cancelled = await ask("otra", "zelia-voz", ac.signal);
  assert.match(cancelled, /cancelada/i);
});

test("persona.setup(): soporta ZELIA_TOOL_NON_BLOCKING=1 en hermes_ask", () => {
  const prev = process.env.ZELIA_TOOL_NON_BLOCKING;
  process.env.ZELIA_TOOL_NON_BLOCKING = "1";
  try {
    const cfg = setup();
    const hermesDecl = cfg.setup.tools[0].functionDeclarations.find((f) => f.name === "hermes_ask");
    assert.equal(hermesDecl.behavior, "NON_BLOCKING");
  } finally {
    if (prev === undefined) delete process.env.ZELIA_TOOL_NON_BLOCKING;
    else process.env.ZELIA_TOOL_NON_BLOCKING = prev;
  }
});
