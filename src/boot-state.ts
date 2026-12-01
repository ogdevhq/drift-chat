/** Server-issued session token (Compose only); set by boot.ts before the app loads. */
export function liveToken(): string | undefined {
  try {
    return sessionStorage.getItem("drift.token") ?? undefined;
  } catch {
    return undefined;
  }
}
