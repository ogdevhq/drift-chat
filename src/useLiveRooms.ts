import { useEffect, useRef, useState } from "react";
import { me, type Message, type Room } from "./data";
import { fixtureIds } from "./identity";
import { maxHistory, type LiveEvent, type WireMessage } from "./protocol";
import { createTransport, type Transport } from "./transport";

type Setter<T> = (update: (current: T) => T) => void;
const toWire = ({ id, author, text, time }: Message): WireMessage => ({
  id,
  author,
  text,
  time,
});

/**
 * Connects rooms to live peers through a Transport. Messages, joins, typing
 * and room history travel live; reactions and direct messages stay local.
 */
export function useLiveRooms({
  rooms,
  setRooms,
  setTyping,
  openRoom,
  notify,
  token,
}: {
  rooms: Room[];
  setRooms: Setter<Room[]>;
  setTyping: Setter<Record<string, number>>;
  openRoom: (id: string) => void;
  notify: (text: string) => void;
  token?: string;
}) {
  const transport = useRef<Transport | null>(null);
  const [mode, setMode] = useState<Transport["mode"] | null>(null);
  /** Live peers (never fixtures, never me) currently in each room. */
  const [live, setLive] = useState<Record<string, string[]>>({});
  const roomsRef = useRef(rooms);
  roomsRef.current = rooms;
  const pending = useRef(new Set<string>());
  const lastTyping = useRef(0);
  const callbacks = useRef({ openRoom, notify });
  callbacks.current = { openRoom, notify };

  const joinedRoom = (id: string) =>
    roomsRef.current.find((r) => r.id === id && r.joined);
  const addPeer = (roomId: string, alias: string) => {
    setLive((l) =>
      (l[roomId] || []).includes(alias)
        ? l
        : { ...l, [roomId]: [...(l[roomId] || []), alias] },
    );
    setRooms((rs) =>
      rs.map((r) =>
        r.id === roomId && !r.members.includes(alias)
          ? { ...r, members: [...r.members, alias] }
          : r,
      ),
    );
  };
  const removePeer = (roomId: string, alias: string) => {
    setLive((l) => ({
      ...l,
      [roomId]: (l[roomId] || []).filter((a) => a !== alias),
    }));
    if (!fixtureIds.includes(alias))
      setRooms((rs) =>
        rs.map((r) =>
          r.id === roomId
            ? { ...r, members: r.members.filter((m) => m !== alias) }
            : r,
        ),
      );
  };
  const appendMessages = (roomId: string, incoming: WireMessage[]) =>
    setRooms((rs) =>
      rs.map((r) => {
        if (r.id !== roomId) return r;
        const known = new Set(r.messages.map((m) => m.id));
        const fresh = incoming.filter((m) => !known.has(m.id));
        return fresh.length ? { ...r, messages: [...r.messages, ...fresh] } : r;
      }),
    );

  function handle(event: LiveEvent) {
    const t = transport.current;
    if (!t) return;
    switch (event.type) {
      case "join":
      case "present":
        if (event.alias === me.id || !joinedRoom(event.roomId)) return;
        addPeer(event.roomId, event.alias);
        // Between tabs there is no server to report membership, so answer joins directly.
        if (event.type === "join" && t.mode === "tabs")
          t.send({ type: "present", roomId: event.roomId, alias: me.id });
        return;
      case "leave":
        if (event.alias !== me.id) removePeer(event.roomId, event.alias);
        return;
      case "message":
        if (event.message.author === me.id || !joinedRoom(event.roomId)) return;
        appendMessages(event.roomId, [event.message]);
        return;
      case "typing": {
        if (event.alias === me.id || !joinedRoom(event.roomId)) return;
        const key = `room:${event.roomId}`;
        setTyping((ty) => ({ ...ty, [key]: (ty[key] || 0) + 1 }));
        setTimeout(
          () =>
            setTyping((ty) => ({ ...ty, [key]: Math.max(0, (ty[key] || 1) - 1) })),
          1600,
        );
        return;
      }
      case "sync-request": {
        if (t.mode !== "tabs" || event.alias === me.id) return;
        const room = joinedRoom(event.roomId);
        if (room)
          t.send({
            type: "room",
            room: { id: room.id, topic: room.topic, category: room.category },
            messages: room.messages.slice(-maxHistory).map(toWire),
            members: room.members.filter((m) => /^[0-9A-F]{4}$/.test(m)),
          });
        return;
      }
      case "room": {
        const { room, messages, members } = event;
        const local = roomsRef.current.find((r) => r.id === room.id);
        if (local) {
          // A re-join or reconnect: merge any history this tab has not seen.
          if (local.joined) appendMessages(room.id, messages);
          return;
        }
        if (!pending.current.delete(room.id)) return;
        setRooms((rs) =>
          rs.some((r) => r.id === room.id)
            ? rs
            : [
                ...rs,
                {
                  ...room,
                  members: [...new Set([...members, me.id])],
                  messages,
                  joined: true,
                },
              ],
        );
        for (const alias of members)
          if (alias !== me.id && !fixtureIds.includes(alias))
            setLive((l) => ({
              ...l,
              [room.id]: [...new Set([...(l[room.id] || []), alias])],
            }));
        t.send({ type: "join", roomId: room.id, alias: me.id });
        callbacks.current.openRoom(room.id);
        callbacks.current.notify("Joined a live room.");
        return;
      }
    }
  }

  useEffect(() => {
    const t = createTransport(token);
    if (!t) return;
    transport.current = t;
    setMode(t.mode);
    const unsubscribe = t.subscribe((event) => handle(event));
    for (const room of roomsRef.current)
      if (room.joined) t.send({ type: "join", roomId: room.id, alias: me.id });
    const leaveAll = () => {
      for (const room of roomsRef.current)
        if (room.joined) t.send({ type: "leave", roomId: room.id, alias: me.id });
    };
    window.addEventListener("pagehide", leaveAll);
    return () => {
      window.removeEventListener("pagehide", leaveAll);
      leaveAll();
      unsubscribe();
      t.close();
      transport.current = null;
    };
    // The transport lives for the whole page; handlers read current state through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    mode,
    live,
    join(roomId: string) {
      transport.current?.send({ type: "join", roomId, alias: me.id });
    },
    leave(roomId: string) {
      transport.current?.send({ type: "leave", roomId, alias: me.id });
      setLive((l) => ({ ...l, [roomId]: [] }));
    },
    announce(room: Room) {
      transport.current?.send({
        type: "room",
        room: { id: room.id, topic: room.topic, category: room.category },
        messages: [],
        members: [me.id],
      });
      transport.current?.send({ type: "join", roomId: room.id, alias: me.id });
    },
    message(roomId: string, message: Message) {
      transport.current?.send({ type: "message", roomId, message: toWire(message) });
    },
    typing(roomId: string) {
      const now = Date.now();
      if (now - lastTyping.current < 1200) return;
      lastTyping.current = now;
      transport.current?.send({ type: "typing", roomId, alias: me.id });
    },
    /** Open a room by ID: locally if known, otherwise ask live peers for it. */
    open(roomId: string) {
      if (roomsRef.current.some((r) => r.id === roomId)) return false;
      if (!transport.current) {
        callbacks.current.notify("Live rooms need a browser with BroadcastChannel.");
        return true;
      }
      pending.current.add(roomId);
      transport.current.send({ type: "sync-request", roomId, alias: me.id });
      callbacks.current.notify("Looking for this room…");
      setTimeout(() => {
        if (pending.current.delete(roomId))
          callbacks.current.notify(
            "No one has that room open right now. Keep the inviting tab open and try again.",
          );
      }, 2500);
      return true;
    },
  };
}
