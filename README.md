## Open Sky Arena

A free browser flight-combat game. The 3D archipelago, the aircraft and the flight model are the ones from the Open Sky build; everything around them is new.

### What you can do

- **Create a pilot account.** A handle, a callsign and a password. The password is salted and hashed, and the account is stored on your device only.
- **Add friends.** Share your pilot code (`OSKY-...`), add a friend by code or handle, accept a request, see who is online and invite them to a queue.
- **Fly a 1v1 duel or a 2v2 squad fight.** Queue from the home screen. The match starts when the right number of pilots are ready. First team to five kills, or the higher score after four minutes, wins.
- **Fight with real weapons.** `J` or left click for the cannon, `K` or right click for a missile. Hits cut a 100 point shield; a downed pilot respawns in the air after three seconds.
- **Fly freely on your own.** The whole archipelago, the hangar, the missions and the training flights are still there.

### Controls

| Action | Key |
| --- | --- |
| Throttle up / down | ↑ / ↓, or the THR buttons |
| Nose down / up | W / S |
| Bank | A / D |
| Rudder | Q / E |
| Flaps / gear | Z / G |
| Cannon | J or left click |
| Missile | K or right click |
| Boost | Shift |
| Pause | Esc |

A phone or tablet gets touch controls instead: the stick banks and pitches, and
the buttons run the throttle, flaps, gear, boost, pause and the weapons.

### Online play

All matches run on public MQTT brokers, so there is no server to host. Every pilot joins the room `arena-hub`; one deterministic host forms each match, so two clients cannot start competing matches from the same queue. A match is client-authoritative: the pilot who is hit decides the damage and reports its own death. That keeps the game serverless, and it means a modified client can cheat.

### Files

- `arena/accounts.js` — accounts, friends, stats, local storage
- `arena/arena.js` — queue, teams, the match protocol and combat scoring
- `arena/ui.js`, `arena.css` — the new front end and theme
- `game.js`, `warfare.js`, `multiplayer.js` — the 3D engine, weapons and room transport

Dm me at im2skibidi4u on discord for update requests.

## https://im2skibidi4u.github.io/Traffic-Racer-2.o/
