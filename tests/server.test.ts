import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createDriftServer } from "../server/server.ts";
import type { LiveEvent } from "../src/protocol.ts";

const server = createDriftServer({ rateLimit: 5 });
let base = "";
before(async () => {
  base = `127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
});
after(() => server.close());

const room = "11111111-2222-4333-8444-555555555555";
const other = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const message = (id: string, text: string, author = "ABCD") => ({
  id,
  author,
  text,
  time: "12:00",
});

async function session() {
  const r = await fetch(`http://${base}/api/session`, { method: "POST" });
  return (await r.json()) as { alias: string; token: string };
}

/** A connected client that records every event it receives. */
async function client() {
  const { alias, token } = await session();
  const socket = new WebSocket(`ws://${base}/live?token=${token}`);
  const events: LiveEvent[] = [];
  socket.onmessage = (e) => events.push(JSON.parse(String(e.data)));
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = fail;
  });
  return {
    alias,
    events,
    send: (event: unknown) => socket.send(JSON.stringify(event)),
    close: () => socket.close(),
    /** Wait until an event matching the predicate arrives. */
    async next(match: (e: LiveEvent) => boolean, ms = 2000) {
      const start = Date.now();
      while (Date.now() - start < ms) {
        const found = events.find(match);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("Timed out waiting for event");
    },
  };
}
const settle = () => new Promise((r) => setTimeout(r, 150));

test("sessions are server-issued, unique, and required for the socket", async () => {
  const a = await session();
  const b = await session();
  assert.match(a.alias, /^[0-9A-F]{4}$/);
  assert.notEqual(a.alias, b.alias);
  assert.ok(!["A19F", "B284", "E603", "F91D", "C508"].includes(a.alias));
  const rejected = new WebSocket(`ws://${base}/live?token=forged`);
  await new Promise((done) => (rejected.onerror = rejected.onclose = done));
  assert.notEqual(rejected.readyState, WebSocket.OPEN);
});

test("members see joins, messages and typing; non-members see nothing", async () => {
  const alice = await client();
  const bob = await client();
  const outsider = await client();
  alice.send({ type: "join", roomId: room, alias: alice.alias });
  await settle();
  bob.send({ type: "join", roomId: room, alias: bob.alias });
  outsider.send({ type: "join", roomId: other, alias: outsider.alias });
  await alice.next((e) => e.type === "join" && e.alias === bob.alias);
  await bob.next((e) => e.type === "present" && e.alias === alice.alias);

  // The sender claims to be a fixture; the server stamps the real alias.
  alice.send({ type: "message", roomId: room, message: message("m-1", "hi bob", "A19F") });
  alice.send({ type: "typing", roomId: room, alias: "A19F" });
  const received = await bob.next((e) => e.type === "message");
  assert.equal(received.type === "message" && received.message.author, alice.alias);
  assert.equal(received.type === "message" && received.message.text, "hi bob");
  const typing = await bob.next((e) => e.type === "typing");
  assert.equal(typing.type === "typing" && typing.alias, alice.alias);
  await settle();
  assert.equal(outsider.events.filter((e) => e.type === "message").length, 0);
  assert.equal(alice.events.filter((e) => e.type === "message").length, 0, "no echo to sender");

  bob.close();
  await alice.next((e) => e.type === "leave" && e.alias === bob.alias);
  alice.close();
  outsider.close();
});

test("late joiners get recent history; sync-request returns announced rooms", async () => {
  const roomId = "22222222-3333-4444-8555-666666666666";
  const host = await client();
  host.send({
    type: "room",
    room: { id: roomId, topic: "Late night ideas", category: "NEW CONVERSATIONS" },
    messages: [],
    members: [host.alias],
  });
  host.send({ type: "join", roomId, alias: host.alias });
  host.send({ type: "message", roomId, message: message("h-1", "first!") });
  await settle();

  const guest = await client();
  guest.send({ type: "sync-request", roomId, alias: guest.alias });
  const synced = await guest.next((e) => e.type === "room");
  assert.ok(synced.type === "room");
  assert.equal(synced.room.topic, "Late night ideas");
  assert.deepEqual(synced.members, [host.alias]);
  assert.equal(synced.messages[0].text, "first!");

  guest.send({ type: "join", roomId, alias: guest.alias });
  const replayed = await guest.next((e) => e.type === "message");
  assert.equal(replayed.type === "message" && replayed.message.id, "h-1");

  // Unknown rooms get no answer rather than an invented one.
  guest.send({ type: "sync-request", roomId: other, alias: guest.alias });
  await settle();
  assert.equal(guest.events.filter((e) => e.type === "room").length, 1);
  host.close();
  guest.close();
});

test("invalid, oversized and flooding input is dropped", async () => {
  const roomId = "33333333-4444-4555-8666-777777777777";
  const a = await client();
  const b = await client();
  for (const c of [a, b]) c.send({ type: "join", roomId, alias: c.alias });
  await settle();
  a.send("not json");
  a.send({ type: "message", roomId, message: message("x-1", "x".repeat(2001)) });
  a.send({ type: "message", roomId, message: message("x-2", "   ") });
  a.send({ type: "message", roomId: "not-a-uuid", message: message("x-3", "hi") });
  a.send({ type: "message", roomId: other, message: message("x-4", "not a member") });
  await settle();
  assert.equal(b.events.filter((e) => e.type === "message").length, 0);
  // Rate limit is 5 per 10 seconds in this test server.
  for (let i = 0; i < 8; i++)
    a.send({ type: "message", roomId, message: message(`r-${i}`, `msg ${i}`) });
  await settle();
  assert.equal(b.events.filter((e) => e.type === "message").length, 5);
  a.close();
  b.close();
});
