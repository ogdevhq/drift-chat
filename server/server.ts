import { createServer, type IncomingMessage, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import {
  maxHistory,
  parseEvent,
  type LiveEvent,
  type RoomInfo,
  type WireMessage,
} from "../src/protocol.ts";

/** Fixture aliases are reserved so a live session never impersonates one. */
const reserved = new Set(["A19F", "B284", "E603", "F91D", "C508"]);
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

type Client = { socket: WebSocket; alias: string; rooms: Set<string>; sent: number[] };
type RoomState = { info?: RoomInfo; history: WireMessage[] };

export interface DriftServerOptions {
  /** Built frontend to serve; omit to serve the API only (tests). */
  staticDir?: string;
  /** Messages allowed per client per 10 seconds. */
  rateLimit?: number;
  maxSessions?: number;
}

/**
 * The drift live server: issues anonymous sessions, then relays room events
 * between WebSocket clients. The server is authoritative for who said what:
 * it stamps every event with the sender's session alias, only relays to room
 * members, and keeps a short in-memory history per room.
 */
export function createDriftServer(options: DriftServerOptions = {}) {
  const sessions = new Map<string, string>(); // token -> alias
  const clients = new Set<Client>();
  const rooms = new Map<string, RoomState>();
  const rateLimit = options.rateLimit ?? 20;
  const maxSessions = options.maxSessions ?? 5000;

  const roomState = (id: string) => {
    let room = rooms.get(id);
    if (!room) rooms.set(id, (room = { history: [] }));
    return room;
  };
  const membersOf = (roomId: string) =>
    [...clients].filter((c) => c.rooms.has(roomId));
  const sendTo = (client: Client, event: LiveEvent) => {
    if (client.socket.readyState === client.socket.OPEN)
      client.socket.send(JSON.stringify(event));
  };
  const broadcast = (roomId: string, event: LiveEvent, except?: Client) => {
    for (const member of membersOf(roomId))
      if (member !== except) sendTo(member, event);
  };
  const leave = (client: Client, roomId: string) => {
    if (!client.rooms.delete(roomId)) return;
    // Another tab of the same session may still be in the room.
    if (!membersOf(roomId).some((m) => m.alias === client.alias))
      broadcast(roomId, { type: "leave", roomId, alias: client.alias });
  };

  function issueSession() {
    const active = new Set(sessions.values());
    let alias: string;
    do alias = randomBytes(2).toString("hex").toUpperCase();
    while (reserved.has(alias) || active.has(alias));
    const token = randomBytes(24).toString("hex");
    if (sessions.size >= maxSessions)
      sessions.delete(sessions.keys().next().value!);
    sessions.set(token, alias);
    return { alias, token };
  }

  function handle(client: Client, event: LiveEvent) {
    // Never trust a claimed identity: events carry the session's alias.
    switch (event.type) {
      case "join": {
        const { roomId } = event;
        if (client.rooms.has(roomId)) return;
        if (client.rooms.size >= 50) return;
        const peers = membersOf(roomId);
        client.rooms.add(roomId);
        if (!peers.some((p) => p.alias === client.alias))
          broadcast(roomId, { type: "join", roomId, alias: client.alias }, client);
        for (const alias of new Set(peers.map((p) => p.alias)))
          if (alias !== client.alias) sendTo(client, { type: "present", roomId, alias });
        // Replay recent history; clients ignore messages they already have.
        for (const message of roomState(roomId).history)
          sendTo(client, { type: "message", roomId, message });
        return;
      }
      case "leave":
        leave(client, event.roomId);
        return;
      case "message": {
        if (!client.rooms.has(event.roomId)) return;
        const now = Date.now();
        client.sent = client.sent.filter((t) => now - t < 10_000);
        if (client.sent.length >= rateLimit) return;
        client.sent.push(now);
        const message = { ...event.message, author: client.alias };
        const room = roomState(event.roomId);
        if (room.history.some((m) => m.id === message.id)) return;
        room.history = [...room.history, message].slice(-maxHistory);
        broadcast(event.roomId, { type: "message", roomId: event.roomId, message }, client);
        return;
      }
      case "typing":
        if (client.rooms.has(event.roomId))
          broadcast(
            event.roomId,
            { type: "typing", roomId: event.roomId, alias: client.alias },
            client,
          );
        return;
      case "room": {
        // A client announcing a room it created. First announcement wins.
        const room = roomState(event.room.id);
        room.info ??= event.room;
        return;
      }
      case "sync-request": {
        const room = rooms.get(event.roomId);
        if (!room?.info) return;
        sendTo(client, {
          type: "room",
          room: room.info,
          messages: room.history,
          members: [...new Set(membersOf(event.roomId).map((m) => m.alias))],
        });
        return;
      }
      case "present":
        return; // Membership is the server's job in this mode.
    }
  }

  async function serveStatic(url: string, res: import("node:http").ServerResponse) {
    if (!options.staticDir) {
      res.writeHead(404).end();
      return;
    }
    const root = resolve(options.staticDir);
    const path = normalize(decodeURIComponent(url.split("?")[0]));
    let file = resolve(join(root, path === "/" ? "index.html" : path));
    if (!file.startsWith(root)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file).catch(async () => {
        // Client-side routes fall back to the app shell.
        file = join(root, "index.html");
        return readFile(file);
      });
      res
        .writeHead(200, {
          "Content-Type": types[extname(file)] ?? "application/octet-stream",
          "X-Content-Type-Options": "nosniff",
        })
        .end(body);
    } catch {
      res.writeHead(404).end();
    }
  }

  const http: Server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (req.method === "POST" && url === "/api/session") {
      res
        .writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
        .end(JSON.stringify(issueSession()));
      return;
    }
    if (req.method === "GET" && url === "/api/health") {
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ ok: true, clients: clients.size }));
      return;
    }
    if (req.method === "GET") return void serveStatic(url, res);
    res.writeHead(405).end();
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  http.on("upgrade", (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? "/", "http://drift");
    const alias = sessions.get(url.searchParams.get("token") ?? "");
    if (url.pathname !== "/live" || !alias) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = { socket: ws, alias, rooms: new Set(), sent: [] };
      clients.add(client);
      ws.on("message", (data) => {
        const event = parseEvent(String(data));
        if (event) handle(client, event);
      });
      ws.on("close", () => {
        clients.delete(client);
        for (const roomId of [...client.rooms]) leave(client, roomId);
      });
    });
  });

  return {
    http,
    listen(port: number, host = "0.0.0.0") {
      return new Promise<number>((done) =>
        http.listen(port, host, () => {
          const address = http.address();
          done(typeof address === "object" && address ? address.port : port);
        }),
      );
    },
    close() {
      for (const client of clients) client.socket.terminate();
      wss.close();
      return new Promise<void>((done) => http.close(() => done()));
    },
  };
}
