import { GameClient, type Room } from "@tikron/client";

// Browser side of the Open Sky Tikron room, bundled for the game as
// vendor/tikron/relay.js by `npm run build:client`.

export interface RelayPilot {
  i: string;
  n: string;
  p: string;
  x: number;
  y: number;
  z: number;
  h: number;
  pi: number;
  ro: number;
  sp: number;
  g: number;
  w: number;
  m: string;
  has?: boolean;
  seen: number;
}

export interface RelayOptions {
  host: string;         // worker host, e.g. opensky-rooms.example.workers.dev
  room: string;         // room id, e.g. public-alpha
  session: string;      // per-tab key: same key reclaims the same seat on reconnect
  onState: (pilots: Record<string, RelayPilot>) => void;
  onArena: (payload: Record<string, unknown>, from: string) => void;
  onHb: (payload: Record<string, unknown>) => void;
}

export interface Relay {
  send(type: string, payload?: unknown): void;
  close(): void;
}

export async function connectRelay(options: RelayOptions): Promise<Relay> {
  const client = new GameClient(options.host, { party: "arena-room" });
  let room: Room;
  try {
    room = await client.joinOrCreate(options.room, { _session: options.session });
  } catch (error) {
    const code = String((error as { code?: unknown } | null)?.code ?? "join-failed");
    throw Object.assign(new Error(code), { code });
  }
  room.onStateChange((state) => {
    const pilots = (state as { pilots?: Record<string, RelayPilot> } | undefined)?.pilots;
    options.onState(pilots && typeof pilots === "object" ? pilots : {});
  });
  room.onMessage("arena", (payload) => {
    const data = payload as { from?: unknown; d?: unknown } | null;
    if (!data || typeof data.from !== "string" || !data.d || typeof data.d !== "object") return;
    options.onArena(data.d as Record<string, unknown>, data.from);
  });
  room.onMessage("hb", (payload) => {
    if (payload && typeof payload === "object") options.onHb(payload as Record<string, unknown>);
  });
  return {
    send(type, payload) {
      try {
        room.send(type, payload);
      } catch {
        /* the socket is closing */
      }
    },
    close() {
      try {
        room.leave();
      } catch {
        /* already left */
      }
    },
  };
}
