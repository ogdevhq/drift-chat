import { serverMode } from "./transport";

/**
 * In server mode the drift server issues this tab's anonymous alias, so it is
 * fetched before the app (and its fixtures) load. The public demo skips this.
 */
async function boot() {
  if (serverMode) {
    try {
      const response = await fetch("api/session", { method: "POST" });
      if (response.ok) {
        const { alias, token } = await response.json();
        sessionStorage.setItem("drift.alias", alias);
        sessionStorage.setItem("drift.token", token);
      }
    } catch {
      // The app still renders; live rooms reconnect once the server is reachable.
    }
  }
  await import("./main");
}
void boot();
