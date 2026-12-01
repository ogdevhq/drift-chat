/**
 * Wire protocol shared by the browser and the WebSocket server. Kept free of
 * DOM and Node APIs so both sides validate events with the same rules.
 */
export type WireMessage = { id: string; author: string; text: string; time: string };
export type RoomInfo = { id: string; topic: string; category: string };

export type LiveEvent =
  /** A peer entered a room. */
  | { type: "join"; roomId: string; alias: string }
  /** A peer left a room (tab closed, reset, or socket dropped). */
  | { type: "leave"; roomId: string; alias: string }
  /** Reply to a join: "I'm already here." */
  | { type: "present"; roomId: string; alias: string }
  | { type: "message"; roomId: string; message: WireMessage }
  | { type: "typing"; roomId: string; alias: string }
  /** Ask peers (or the server) for a room you only know by ID. */
  | { type: "sync-request"; roomId: string; alias: string }
  /** A room's details and recent history; answers sync-request or announces a new room. */
  | { type: "room"; room: RoomInfo; messages: WireMessage[]; members: string[] };

export const maxMessageLength = 2000;
export const maxHistory = 100;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const alias = /^[0-9A-F]{4}$/;
const str = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max;

function isMessage(v: unknown): v is WireMessage {
  const m = v as WireMessage;
  return (
    !!m &&
    str(m.id, 64) &&
    alias.test(String(m.author)) &&
    str(m.text, maxMessageLength) &&
    m.text.trim().length > 0 &&
    str(m.time, 16)
  );
}
function isRoom(v: unknown): v is RoomInfo {
  const r = v as RoomInfo;
  return !!r && uuid.test(String(r.id)) && str(r.topic, 80) && str(r.category, 40);
}

/** Parse untrusted input into a LiveEvent, or null if it is not one. */
export function parseEvent(raw: unknown): LiveEvent | null {
  let e: unknown = raw;
  if (typeof raw === "string") {
    if (raw.length > 64_000) return null;
    try {
      e = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  const v = e as Record<string, unknown>;
  if (!v || typeof v !== "object") return null;
  switch (v.type) {
    case "join":
    case "leave":
    case "present":
    case "typing":
    case "sync-request":
      return uuid.test(String(v.roomId)) && alias.test(String(v.alias))
        ? ({ type: v.type, roomId: v.roomId, alias: v.alias } as LiveEvent)
        : null;
    case "message":
      return uuid.test(String(v.roomId)) && isMessage(v.message)
        ? { type: "message", roomId: v.roomId as string, message: v.message }
        : null;
    case "room":
      return isRoom(v.room) &&
        Array.isArray(v.messages) &&
        v.messages.length <= maxHistory &&
        v.messages.every(isMessage) &&
        Array.isArray(v.members) &&
        v.members.length <= 200 &&
        v.members.every((m) => alias.test(String(m)))
        ? {
            type: "room",
            room: v.room,
            messages: v.messages,
            members: v.members as string[],
          }
        : null;
    default:
      return null;
  }
}
