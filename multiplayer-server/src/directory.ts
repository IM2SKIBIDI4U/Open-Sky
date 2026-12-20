import { DurableObject } from "cloudflare:workers";

// The public room list. Every ArenaRoom reports its seat count here when the
// count changes, and GET /api/rooms answers with the live counts so the game's
// server list shows how many pilots are in each public room.

interface RoomEntry {
  count: number;
  at: number;
}

const STALE_MS = 120000;
const KEY = "rooms";

export class Directory extends DurableObject {
  private async load(): Promise<Record<string, RoomEntry>> {
    const stored = await this.ctx.storage.get<Record<string, RoomEntry>>(KEY);
    return stored && typeof stored === "object" ? stored : {};
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/report" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { roomId?: unknown; count?: unknown } | null;
      const roomId = String(body?.roomId ?? "").replace(/[^a-z0-9-]/gi, "").slice(0, 48);
      const count = Math.max(0, Math.min(99, Math.round(Number(body?.count) || 0)));
      if (roomId) {
        const rooms = await this.load();
        if (count > 0) rooms[roomId] = { count, at: Date.now() };
        else delete rooms[roomId];
        await this.ctx.storage.put(KEY, rooms);
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/list") {
      const now = Date.now();
      const rooms = await this.load();
      const live: Record<string, number> = {};
      for (const [id, entry] of Object.entries(rooms)) {
        if (!entry || now - entry.at > STALE_MS) continue;
        live[id] = entry.count;
      }
      return Response.json({ rooms: live });
    }
    return new Response("not found", { status: 404 });
  }
}
