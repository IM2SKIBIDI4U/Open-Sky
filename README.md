## Open Sky Arena

A free browser flight-combat game. The 3D archipelago, the aircraft and the flight model are the ones from the Open Sky build; everything around them is new.

### What you can do

- **Create a pilot account.** A handle, a callsign and a password. The password is salted and hashed, and the account is stored on your device only.
- **Add friends.** Share your pilot code (`OSKY-...`), add a friend by code or handle, accept a request, see who is online and invite them to a queue.
- **Fly a 1v1 duel or a 2v2 squad fight.** Queue from the home screen. The match starts when the right number of pilots are ready. First team to five kills, or the higher score after four minutes, wins.
- **Fight with real weapons.** `J` or left click for the cannon, `K` or right click for a missile, and `V` for flares to decoy an incoming enemy missile. Guns and locks follow the nose in 3D, and both wing guns converge ahead of the aircraft. Hits cut a 100 point shield; a downed pilot respawns in the air after three seconds. In the combat patrol, landing on a runway strip lets the ground crew repair the hull and rearm guns, missiles and flares.
- **Fly freely on your own.** The whole archipelago, the hangar, the missions and the training flights are still there.

### Controls

| Action | Key |
| --- | --- |
| Throttle | 1 to 9 (10% to 90%), 0 stops it; or the THR buttons on a phone |
| Nose down / up | W or ↑ / S or ↓ |
| Bank | A or ← / D or → |
| Rudder | Q / E |
| Flaps / gear | Z / G |
| Cannon | J or left click |
| Missile | K or right click |
| Flares | V |
| Boost | Shift |
| Pause | Esc |

A phone or tablet gets touch controls instead: the stick banks and pitches, and
the buttons run the throttle, flaps, gear, boost, pause and the weapons.

### Online play

Rooms run on public MQTT brokers over secure WebSocket, with no game server to deploy. The first broker is the Shiftr public broker on port 443 (`wss://public.cloud.shiftr.io/mqtt`), so it works through school and office proxies that allow only standard HTTPS traffic. If that broker is blocked or down, the game tries other public brokers on other ports. Each room holds ten pilots.

Every pilot joins the room `arena-hub`; one deterministic host forms each match, so two clients cannot start competing matches from the same queue. A match is client-authoritative: the pilot who is hit decides the damage and reports its own death. A modified client can still cheat in a match.

### Files

- `arena/accounts.js` — accounts, friends, stats, local storage
- `arena/arena.js` — queue, teams, the match protocol and combat scoring
- `arena/ui.js`, `arena.css` — the new front end and theme
- `game.js`, `warfare.js`, `multiplayer.js` — the 3D engine, weapons and room transport
- `vendor/mqtt/mqtt.bundle.js` — bundled MQTT browser client

Dm me at im2skibidi4u on discord for update requests.

## https://im2skibidi4u.github.io/Traffic-Racer-2.o/
