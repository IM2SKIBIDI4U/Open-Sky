import { routePartykitRequest } from "partyserver";
import { defineRoom, platformReporter, platformLeaderboard } from "@tikron/server";
import { ArenaRoomImpl, ROOM_CAPACITY } from "./arena-room.js";
import { RoomDirectoryImpl } from "./directory.js";

export interface Env {
  ArenaRoom: DurableObjectNamespace;
  Directory: DurableObjectNamespace;
  /**
   * Optional hosted-platform key (a `tk_live_...` secret from tikron.dev).
   * Unset: the rooms run entirely on your own Cloudflare account.
   *   wrangler secret put TIKRON_API_KEY
   */
  TIKRON_API_KEY?: string;
}

const reportPlatform = platformReporter({ apiKey: (e) => (e as Env).TIKRON_API_KEY });

/**
 * Binding `ArenaRoom` maps to the party name `arena-room`:
 *   wss://<host>/parties/arena-room/<room-id>
 * Every <room-id> is its own isolated room, created on first join.
 */
export const ArenaRoom = defineRoom(ArenaRoomImpl, {
  // Every seat-count change updates the public room list for the server list.
  reportOccupancy: async (env, report) => {
    try {
      const e = env as Env;
      await e.Directory.get(e.Directory.idFromName("main")).fetch("https://directory/report", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ roomId: report.roomId, count: report.count }),
      });
    } catch {
      /* the room list is best effort */
    }
    await reportPlatform(env, report);
  },
  services: {
    submitScore: platformLeaderboard({ apiKey: (e) => (e as Env).TIKRON_API_KEY }),
  },
});

export const Directory = defineRoom(RoomDirectoryImpl, {});

// A new room is created near whoever connects first. A client may pin the
// region of a new room with joinOrCreate(roomId, { region: "weur" }).
const LOCATION_HINTS = new Set(["wnam", "enam", "weur", "eeur", "apac", "oc", "afr", "me"]);

function locationHintFrom(request: Request): DurableObjectLocationHint | undefined {
  const region = new URL(request.url).searchParams.get("region");
  if (!region || !LOCATION_HINTS.has(region)) return undefined;
  return region as DurableObjectLocationHint;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "cache-control": "no-store",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return json({ ok: true, party: "arena-room", capacity: ROOM_CAPACITY });
    }
    // Live seat counts for the public rooms in the game's server list.
    if (url.pathname === "/api/rooms") {
      try {
        const res = await env.Directory.get(env.Directory.idFromName("main")).fetch("https://directory/list");
        return new Response(await res.text(), {
          headers: {
            "content-type": "application/json",
            "access-control-allow-origin": "*",
            "cache-control": "no-store",
          },
        });
      } catch {
        return json({ rooms: {} });
      }
    }
    const hint = locationHintFrom(request);
    return (
      (await routePartykitRequest(request, env, hint ? { locationHint: hint } : undefined)) ??
      new Response("not found", { status: 404 })
    );
  },
} satisfies ExportedHandler<Env>;
