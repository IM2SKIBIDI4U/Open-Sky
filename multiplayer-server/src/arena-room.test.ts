import { describe, it, expect } from "vitest";
import { createTestRoom } from "@tikron/server/testing";
import { ArenaRoomImpl } from "./arena-room.js";

/**
 * In-process room tests: no Durable Object, no WebSocket, no network.
 */
describe("ArenaRoom", () => {
  it("seats a pilot and stores a clamped pose", async () => {
    const h = await createTestRoom(ArenaRoomImpl);
    const alice = await h.connect("alice");
    await alice.send("hello", { i: "aaaa1111", n: "ALICE", p: "skyhawk" });
    await alice.send("pose", { x: 12.345, y: 300, z: -40, h: 1.5, pi: 0.1, ro: -0.2, sp: 60, g: 0, w: 0, m: "" });
    await h.flush();
    const pilot = h.snapshot().pilots["alice"];
    expect(pilot).toMatchObject({ i: "aaaa1111", n: "ALICE", p: "skyhawk", x: 12.35, y: 300, z: -40, sp: 60 });
  });

  it("drops the old seat when the same pilot reloads", async () => {
    const h = await createTestRoom(ArenaRoomImpl);
    const first = await h.connect("seat-1");
    await first.send("hello", { i: "aaaa1111", n: "ALICE", p: "skyhawk" });
    const second = await h.connect("seat-2");
    await second.send("hello", { i: "aaaa1111", n: "ALICE", p: "skyhawk" });
    await h.flush();
    const pilots = h.snapshot().pilots;
    expect(Object.keys(pilots)).toEqual(["seat-2"]);
  });

  it("relays an arena message to the other pilots with the server-stamped sender", async () => {
    const h = await createTestRoom(ArenaRoomImpl);
    const alice = await h.connect("alice");
    const bob = await h.connect("bob");
    await alice.send("hello", { i: "aaaa1111", n: "ALICE", p: "skyhawk" });
    await bob.send("hello", { i: "bbbb2222", n: "BOB", p: "skyhawk" });
    await alice.send("arena", { t: "a-hit", k: "gun" });
    await h.flush();
    const toBob = bob.frames().map((frame) => JSON.stringify(frame));
    const toAlice = alice.frames().map((frame) => JSON.stringify(frame));
    expect(toBob.some((text) => text.includes('"a-hit"') && text.includes('"aaaa1111"'))).toBe(true);
    expect(toAlice.some((text) => text.includes('"a-hit"'))).toBe(false);
  });

  it("ignores a pose from a seat that never said hello", async () => {
    const h = await createTestRoom(ArenaRoomImpl);
    const stranger = await h.connect("stranger");
    await stranger.send("pose", { x: 1, y: 2, z: 3 });
    await h.flush();
    expect(h.snapshot().pilots).toEqual({});
  });
});
