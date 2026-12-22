import { CasualRealtimeRoom, type Client } from "@tikron/server";

// One Open Sky room, run as a Tikron Durable Object on Cloudflare.
//
// The game keeps the same messages it already sends over its old broker rooms:
//   hello  { i, n, p }        pilot id, callsign and plane
//   pose   { x, y, z, ... }   aircraft transform, kept in the room state
//   arena  { ... }            arena protocol message, sent to the other pilots
//   scan                      ask who is here (answered with "hb")
//
// The server owns the state, validates every value and holds twenty pilots.

export interface Pilot {
  i: string;            // game pilot id (8 hex chars)
  n: string;            // callsign
  p: string;            // plane id
  x: number;            // metres
  y: number;            // metres
  z: number;            // metres
  h: number;            // heading, radians
  pi: number;           // pitch, radians
  ro: number;           // roll, radians
  sp: number;           // speed, m/s
  g: number;            // 1 = on the ground
  w: number;            // 1 = walking
  m: string;            // pilot id being ridden with, or empty
  has: boolean;         // true after the first pose: x, y, z are real
  seen: number;         // server time of the last hello or pose
}

export interface ArenaState {
  pilots: Record<string, Pilot>;
}

export const ROOM_CAPACITY = 20;
const MAX_MESSAGE_BYTES = 4096;

function cleanText(value: unknown, fallback: string, max: number): string {
  const text = String(value ?? "").toUpperCase().replace(/[^A-Z0-9 _.-]/g, "").slice(0, max);
  return text || fallback;
}

function cleanId(value: unknown, max = 16): string {
  return String(value ?? "").replace(/[^a-zA-Z0-9]/g, "").slice(0, max);
}

function num(value: unknown, lo: number, hi: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.round(Math.max(lo, Math.min(hi, value)) * 100) / 100;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class ArenaRoomImpl extends CasualRealtimeRoom<ArenaState> {
  // Twenty pilots, the same cap as the game's broker rooms.
  protected override maxClients = ROOM_CAPACITY;

  override onCreate(): void {
    this.setState({ pilots: {} });

    this.onMessage("hello", (client, payload) => {
      if (!isPlainObject(payload)) return;
      const i = cleanId(payload.i);
      if (!i) return;
      // A reload with a new seat must not leave the old seat behind.
      for (const [seat, pilot] of Object.entries(this.state.pilots)) {
        if (seat !== client.id && pilot.i === i) delete this.state.pilots[seat];
      }
      const before = this.state.pilots[client.id];
      this.state.pilots[client.id] = {
        i,
        n: cleanText(payload.n, "PILOT", 14),
        p: cleanId(payload.p, 16) || "skyhawk",
        x: before?.x ?? 0,
        y: before?.y ?? 0,
        z: before?.z ?? 0,
        h: before?.h ?? 0,
        pi: before?.pi ?? 0,
        ro: before?.ro ?? 0,
        sp: before?.sp ?? 0,
        g: before?.g ?? 0,
        w: before?.w ?? 0,
        m: before?.m ?? "",
        has: before?.has ?? false,
        seen: Date.now(),
      };
      this.markStateChanged();
    });

    this.onMessage("pose", (client, payload) => {
      const me = this.state.pilots[client.id];
      if (!me || !isPlainObject(payload)) return;
      me.x = num(payload.x, -9000, 9000);
      me.y = num(payload.y, -400, 4000);
      me.z = num(payload.z, -9000, 9000);
      me.h = Math.round(num(payload.h, -100, 100) * 1000) / 1000;
      me.pi = num(payload.pi, -1.2, 1.2);
      me.ro = num(payload.ro, -1.6, 1.6);
      me.sp = num(payload.sp, 0, 200);
      me.g = payload.g === 1 ? 1 : 0;
      me.w = payload.w === 1 ? 1 : 0;
      me.m = cleanId(payload.m, 16);
      me.has = true;
      me.seen = Date.now();
      this.markStateChanged();
    });

    this.onMessage("arena", (client, payload) => {
      const me = this.state.pilots[client.id];
      if (!me || !isPlainObject(payload)) return;
      let size = 0;
      try {
        size = JSON.stringify(payload).length;
      } catch {
        return;
      }
      if (!size || size > MAX_MESSAGE_BYTES) return;
      this.broadcast("arena", { from: me.i, d: payload }, client.id);
    });

    this.onMessage("scan", (client) => {
      const me = this.state.pilots[client.id];
      if (me) this.broadcast("hb", { i: me.i, n: me.n }, client.id);
    });
  }

  // A dropped pilot keeps the seat for the reconnection window. When the
  // window expires the pilot leaves the room state.
  protected override onSeatExpired(client: Client): void {
    delete this.state.pilots[client.id];
    this.markStateChanged();
  }
}
