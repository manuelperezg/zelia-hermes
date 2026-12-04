import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

function getWindowsBrowserCandidates(env = process.env) {
  const pf = env.PROGRAMFILES || "C:\\Program Files";
  const pf86 = env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
  const local = env.LOCALAPPDATA || "";

  return [
    path.win32.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.win32.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.win32.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    path.win32.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    ...(local ? [path.win32.join(local, "Google", "Chrome", "Application", "chrome.exe")] : []),
  ];
}

/** Resuelve el comando óptimo para abrir Zelia (en Windows prefiere ventana limpia --app). */
export function resolveBrowserCommand(url, {
  platform = process.platform,
  existsSync = fs.existsSync,
  env = process.env,
  preferAppWindow = env.ZELIA_MODO_VENTANA !== "0",
} = {}) {
  if (platform === "win32") {
    if (preferAppWindow) {
      for (const exe of getWindowsBrowserCandidates(env)) {
        if (existsSync(exe)) {
          return [exe, [`--app=${url}`]];
        }
      }
    }
    return ["cmd", ["/c", "start", "", url]];
  }
  if (platform === "darwin") {
    return ["open", [url]];
  }
  return ["xdg-open", [url]];
}

/** Abre la interfaz de Zelia en una ventana de navegador o modo app desacoplada. */
export function openAppWindow(url, opts = {}) {
  const [cmd, args] = resolveBrowserCommand(url, opts);
  spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
}
