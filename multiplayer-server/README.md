# Open Sky rooms (Tikron)

Multiplayer room service for Open Sky. It runs on Cloudflare Workers + Durable
Objects through [Tikron](https://tikron.dev).

## What it does

- `ArenaRoom` (party name `arena-room`) is one room per room id
  (`public-<code>` or `private-<code>-<hash>`). It holds up to 10 pilots, keeps
  each pilot's callsign, plane and aircraft pose in the room state, and relays
  the arena messages (`a-*`) between the pilots.
- `Directory` keeps the live pilot count of every public room. `GET /api/rooms`
  returns the counts for the server list.
- `GET /health` reports the party name and the room cap.
- `npm run build:client` bundles the browser relay into `../vendor/tikron/relay.js`.

## Run locally

```bash
npm install
npm run typecheck
npm test
npm run dev            # http://127.0.0.1:8787
```

## Deploy to Cloudflare

Cloudflare needs the owner's account. Use an API token, not a browser login:

1. Make a token at <https://dash.cloudflare.com/profile/api-tokens> with the
   "Edit Cloudflare Workers" template (Workers Scripts: Edit, Durable Objects: Edit).
2. Save these as project secrets: `CLOUDFLARE_API_TOKEN` and
   `CLOUDFLARE_ACCOUNT_ID` (the account id is in the Workers page sidebar).
3. Run `npm run deploy`. It prints `https://opensky-rooms.<account>.workers.dev`.

Then set `TIKRON_HOST` near the top of `../multiplayer.js` to that host and
rebuild the upload zip. While `TIKRON_HOST` is empty the game keeps using its
public MQTT brokers.

Optional: `npx wrangler secret put TIKRON_API_KEY` with a `tk_live_...` key from
tikron.dev turns on usage metering and hosted leaderboards.

## Live deployment

Deployed at `https://opensky-rooms.rafay-maq.workers.dev` (Cloudflare account `9d57ba0f4d6c7ca712c6ba5f51bf3ee3`, workers.dev subdomain `rafay-maq`).
`TIKRON_HOST` in `../multiplayer.js` points to it. The `TIKRON_API_KEY` worker secret is not set yet, so usage metering is off; add it with `npx wrangler secret put TIKRON_API_KEY` if needed.
