import { TurnBasedRoom } from "@tikron/server";

// The public room list. Every ArenaRoom reports its seat count here when the
// count changes, and GET /api/rooms answers with the live counts so the game's
// server list shows how many pilots are in each public room.

export interface DirectoryState {
  rooms: Record<string, { count: number; at: number }>;
}

const STALE_MS = 120000;

export class RoomDirectoryImpl extends TurnBasedRoom<DirectoryState> {
  override onCreate(): void {
    this.setState({ rooms: {} });
  }

  onRequest(request: Request): Response | Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/report" && request.method === "POST") {
      return request
        .json()
        .then((body) => {
          const data = (body ?? {}) as { roomId?: unknown; count?: unknown };
          const roomId = String(data.roomId ?? "").replace(/[^a-z0-9-]/gi, "").slice(0, 48);
          const count = Math.max(0, Math.min(99, Math.round(Number(data.count) || 0)));
          if (roomId) {
            if (count > 0) this.state.rooms[roomId] = { count, at: Date.now() };
            else delete this.state.rooms[roomId];
            this.markStateChanged();
          }
          return Response.json({ ok: true });
        })
        .catch(() => Response.json({ ok: false }, { status: 400 }));
    }
    if (url.pathname === "/list") {
      const now = Date.now();
      const rooms: Record<string, number> = {};
      for (const [id, entry] of Object.entries(this.state.rooms)) {
        if (now - entry.at > STALE_MS) continue;
        rooms[id] = entry.count;
      }
      return Response.json({ rooms });
    }
    return new Response("not found", { status: 404 });
  }
}
