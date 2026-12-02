import { parseEvent, type LiveEvent } from "./protocol";

/**
 * How live room events travel. The UI only knows this interface:
 * - "tabs": BroadcastChannel between tabs of this browser (the public demo, no server)
 * - "server": a WebSocket to the drift server (Docker Compose)
 */
export interface Transport {
  readonly mode: "tabs" | "server";
  send(event: LiveEvent): void;
  subscribe(handler: (event: LiveEvent) => void): () => void;
  close(): void;
}

class Listeners {
  private handlers = new Set<(event: LiveEvent) => void>();
  add(handler: (event: LiveEvent) => void) {
    this.handlers.add(handler);
    return () => void this.handlers.delete(handler);
  }
  emit(raw: unknown) {
    // Every inbound event is validated; malformed or hostile input is dropped.
    const event = parseEvent(raw);
    if (event) for (const handler of this.handlers) handler(event);
  }
}

export class TabTransport implements Transport {
  readonly mode = "tabs";
  private listeners = new Listeners();
  private channel: BroadcastChannel;
  constructor(name = "drift-live-rooms") {
    this.channel = new BroadcastChannel(name);
    this.channel.onmessage = (e) => this.listeners.emit(e.data);
  }
  send(event: LiveEvent) {
    this.channel.postMessage(event);
  }
  subscribe(handler: (event: LiveEvent) => void) {
    return this.listeners.add(handler);
  }
  close() {
    this.channel.close();
  }
}

export class SocketTransport implements Transport {
  readonly mode = "server";
  private listeners = new Listeners();
  private socket?: WebSocket;
  private queue: string[] = [];
  private closed = false;
  private retry = 500;
  constructor(private url: string) {
    this.connect();
  }
  private connect() {
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.onopen = () => {
      this.retry = 500;
      for (const data of this.queue.splice(0)) socket.send(data);
    };
    socket.onmessage = (e) => this.listeners.emit(String(e.data));
    socket.onclose = () => {
      if (this.closed) return;
      // Reconnect with capped backoff; the server replays room history on re-join.
      setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(this.retry * 2, 8000);
    };
  }
  send(event: LiveEvent) {
    const data = JSON.stringify(event);
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(data);
    else if (this.queue.length < 100) this.queue.push(data);
  }
  subscribe(handler: (event: LiveEvent) => void) {
    return this.listeners.add(handler);
  }
  close() {
    this.closed = true;
    this.socket?.close();
  }
}

/** Server mode is a build-time choice (Compose); the public demo links tabs. */
export const serverMode = import.meta.env?.VITE_TRANSPORT === "server";

export function createTransport(token?: string): Transport | null {
  if (serverMode) {
    const url = new URL("live", location.href.replace(/[^/]*$/, ""));
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    if (token) url.searchParams.set("token", token);
    return new SocketTransport(url.toString());
  }
  return typeof BroadcastChannel === "undefined" ? null : new TabTransport();
}
