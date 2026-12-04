import test from "node:test";
import assert from "node:assert/strict";
import { resolveBrowserCommand } from "../src/browser-launcher.mjs";

test("browser-launcher: en Windows abre Edge/Chrome en modo ventana --app si existe", () => {
  const edgePath = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  const [cmd, args] = resolveBrowserCommand("http://127.0.0.1:8787", {
    platform: "win32",
    existsSync: (p) => p === edgePath,
    preferAppWindow: true,
  });
  assert.equal(cmd, edgePath);
  assert.deepEqual(args, ["--app=http://127.0.0.1:8787"]);
});

test("browser-launcher: hace fallback a cmd /c start si no hay Edge/Chrome o si preferAppWindow=false", () => {
  const [cmd1, args1] = resolveBrowserCommand("http://127.0.0.1:8787", {
    platform: "win32",
    existsSync: () => false,
    preferAppWindow: true,
  });
  assert.equal(cmd1, "cmd");
  assert.deepEqual(args1, ["/c", "start", "", "http://127.0.0.1:8787"]);

  const [cmd2] = resolveBrowserCommand("http://127.0.0.1:8787", {
    platform: "win32",
    existsSync: () => true,
    preferAppWindow: false,
  });
  assert.equal(cmd2, "cmd");
});

test("browser-launcher: soporta macOS (open) y Linux (xdg-open)", () => {
  assert.deepEqual(resolveBrowserCommand("http://127.0.0.1:8787", { platform: "darwin" }), ["open", ["http://127.0.0.1:8787"]]);
  assert.deepEqual(resolveBrowserCommand("http://127.0.0.1:8787", { platform: "linux" }), ["xdg-open", ["http://127.0.0.1:8787"]]);
});
