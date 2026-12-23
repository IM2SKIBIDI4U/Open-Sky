# Real Plane Damage — Crash Physics

A browser crash sandbox in the style of Roblox “Real Plane Damage”, built on the Open Sky flight engine. It is a fan-made mode and is not affiliated with Roblox or the original game.

### Crash-physics mode

- **Destructible downtown.** A city slab north of the main airport holds 22 buildings (skyscrapers, office towers and houses), a park with trees, three wind turbines, a suspension bridge and promenade trees. Each target has hit points and a cash reward. Destroyed targets break into physics chunks, raise dust and smoke, and the city crew rebuilds them after 45 seconds.
- **Soft-body parts.** Every aircraft is split into fuselage, nose, left wing, right wing, tail, engines and landing gear. Damaged parts droop, sag and bend; at zero health they tear off as debris with sparks and smoke, and the flight model loses lift, thrust and control authority. Over-G bends the wings.
- **Failures menu.** Press `H` (or FAILURES) for engine fire, engine cut-out, engine fall-off, all engines out, heavy controls, left/right wing snap, left/right fuel leak, tail snap and landing gear jam. It also has SURPRISE ME and FIX ALL.
- **Visual effects.** Jet engines show twin orange afterburner cones that grow with throttle, bend with the nacelle and tear off with it. Crashes raise a tall black smoke column over the wreck, destroyed buildings burn and smoke for several seconds, engines on fire throw sparks and orange light, damaged parts shed smoke, towers have glowing neon crown bands, windows glow stronger at night, and the city ground turns white in snow and blizzard. The crash camera pulls in and lifts above nearby blocks so the wreck stays visible downtown. Effect density follows the Graphics quality setting: LOW sends fewer smoke and fire sprites and hides the afterburner glow sprite.
- **Weather.** Clear, rain, storm with lightning, a moving tornado, snow, blizzard and night. Set it from the menu or in flight with `T` (WEATHER), or cycle it from the replay screen. The tornado throws aircraft around and adds strong wind.
- **RPD-style HUD.** A top-centre dial cluster shows speed (km/h), altitude (m), power (%) and gear (UP/DOWN with bars). A PvP switch and cash chip sit top right, a control hint list sits on the left on desktop, the airframe and part bars sit top right, and a circular minimap sits on the right.
- **Crash results and slow-motion replay.** Every crash slows down, breaks the aircraft apart, orbits the wreck and opens a crash overlay: a left card lists each part as intact or LOST, plus payout, buildings down, top speed (km/h), airframe damage and run total; cash with a green `+$` payout shows top right; HANGAR, REPLAY and the blue FLY AGAIN buttons sit bottom right. REPLAY opens a free-camera replay of the last seconds in flight and the impact: `Replay m:ss.s / m:ss.s` timer, timeline with a red crash marker, speeds 0.1× to 2×, TO THE CRASH, WEATHER (cycles), RESPAWN and CLOSE, drag to orbit, wheel or pinch to zoom, Space play or pause.
- **Hangar.** 29 RPD-named aircraft (26 free, 2 premium, 1 limited event FROST TYPHOON), liveries and smoke-trail colours saved per aircraft, and five-level engine, wings and airframe upgrades. Cash is shared with the existing Credits wallet.
- **Play.** PVP DOGFIGHT matchmaking (1v1, 2v2 or 3v3) and PUBLIC SERVERS (10 rooms of 20 pilots: ALPHA to JULIET). Parties let friends fly on one team, with party chat and an invite link (`?party=CODE`). Weather is picked on the Play tab. Progress and preferences use the existing save system.

### Controls (crash-physics mode)

| Action | Key |
| --- | --- |
| Pitch / roll / rudder | W/S, A/D, Q/E |
| Power | Hold Shift to raise power, hold Ctrl to lower it, or press 0-9 for 10-90% detents (0 = idle) |
| Dogfight weapons (PVP) | J cannon, K missile, V flares |
| Reset aircraft | F |
| Flight chart / minimap size | M / P |
| Landing gear | G |
| Failures menu | H |
| Weather menu | T |
| Pause | Esc |
| Replay | Drag orbit, wheel/pinch zoom, Space play/pause, ←/→ step, TO THE CRASH, 0.1×–2× speed, WEATHER cycle, RESPAWN, Esc close |
| Touch devices | Existing flight stick and pedals stay; HUD buttons give Failures, Weather, Gear and Pause |

---

## Base game — Open Sky Arena

A free browser flight-combat game. The 3D archipelago, the aircraft and the flight model are the ones from the Open Sky build; everything around them is the crash-physics layer described above.

### What you can do

- **No sign-in.** The game gives your device a pilot callsign and pilot code on first open. Change the callsign in Settings; the profile is stored on your device only.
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
| Reverse (on the ground) | R |
| Cannon | J or left click |
| Missile | K or right click |
| Flares | V |
| Pause | Esc |

Flaps, landing gear and boost were removed. A phone or tablet gets touch
controls instead: drag the round joystick on the left to bank and pitch, and
use the buttons for throttle, reverse (REV), wheel brake, pause, RESET and
weapons. The in-game phone (Settings app) and the Settings page both have a
Reset progress button on mobile. If you crash, the aircraft respawns on the
runway by itself after a short pause; F on a computer or RESET on a phone puts
it back on the runway at once.

### Online play

Rooms run on the Open Sky Tikron worker (`multiplayer-server/`, deployed at `opensky-rooms.rafay-maq.workers.dev`). If the worker cannot be reached, the game falls back to public MQTT brokers over secure WebSocket. The game joins the online hub by itself when the menu opens, with no sign-in. The first broker is the Shiftr public broker on port 443 (`wss://public.cloud.shiftr.io/mqtt`), so it works through school and office proxies that allow only standard HTTPS traffic. If that broker is blocked or down, the game tries other public brokers (HiveMQ, ConnectMQ, EMQX and Eclipse Mosquitto). Each room holds twenty pilots.

Every pilot joins the room `arena-hub`; one deterministic host forms each match, so two clients cannot start competing matches from the same queue. A match is client-authoritative: the pilot who is hit decides the damage and reports its own death. A modified client can still cheat in a match.

### CrazyGames

The game loads the CrazyGames HTML5 SDK v3 (`https://sdk.crazygames.com/crazygames-sdk-v3.js` in `index.html`). On CrazyGames and on localhost the SDK reports a live environment. `cg-start.js` waits for the SDK init (4 second cap) before loading the game modules, so the Data module already holds the player's cloud save when progress is read. `crazygames.js` then does these things:

- Sends loading start/stop and gameplay start/stop events, so CrazyGames can measure load time and pause its own work in menus. Gameplay starts with the flight or arena screen and stops on pause, crash results and menus.
- Follows the portal `muteAudio` setting. This overrides the in-game sound toggle while it is on.
- Saves progress with the CrazyGames Data module (`cgStore` in `crazygames.js`), which syncs a logged in player across devices and stores guest data locally. All `tr-*` and `opensky.*` saves go through it; old `localStorage` saves are copied in once, and cloud values win. If the data module is off or the SDK is absent, `localStorage` is used instead.
- Uses the CrazyGames profile: a logged in player's username becomes the pilot callsign (locked while signed in) and their profile picture shows in the arena header. A guest sees a small LOG IN button in the arena header that calls `showAuthPrompt`; the auth listener also catches a login while the game is open. Guests can play everything.
- Shows one optional rewarded-ad offer in the hangar: watch a short video ad and get 250 credits. The offer is never shown during gameplay. It shows a video icon, says the reward is optional, and points to the free alternative: contracts, missions and arena matches give credits. The reward is added only after the `adFinished` callback. An `adError` (no ad, cooldown, ad blocker, ads off) gives no reward and shows a message.
- Requests a midgame ad at natural breaks: after a sortie ends and after an arena match ends. The UI is locked while the ad is requested, the game audio is muted from `adStarted` until the ad ends, and an `adError` (including `adCooldown` and `adsDisabled`) just continues the game.
- The reward has a 3-minute cooldown and a visible countdown, saved with the other progress.
- If the player has an ad blocker, the game still plays normally. Only the reward offer is disabled, with a short notice.
- Calls `happytime` on an arena win or a completed shift, and `reportGameCompletedPercentage` as the pilot levels up (10% per level).
- On any other website the SDK is disabled, the offer stays hidden, and the game runs as before.
- Multiplayer rooms for the portal:
  - **Instant Multiplayer.** When the portal opens the game with `isInstantMultiplayer`, the game skips the menu and goes straight into the 1V1 queue of a new party room. The room is joinable at once.
  - **Invite links.** The room name is in the link: `?room=<name>&mode=<1v1|2v2>` in the page address, and `inviteParams: { roomName }` on the portal. Opening such a link joins that party room and its queue. The arena screen has a COPY INVITE LINK button, which asks `inviteLink` from the SDK and copies the link.
  - **Room data.** In a room the game calls `updateRoom` with the room id (the room name used in the link), `isJoinable` (true while the lobby is open, false during a match) and `inviteParams: { roomName }` (plus `mode: "hub"` for the public arena). A party room is open on the home screen, in the queue and on the results screen. The room is kept across matches: PLAY AGAIN starts the next round in the same room with the same pilots. BACK or HOME leaves the party and calls `leftRoom`.
  - **Invite link.** When the lobby opens, the game calls `inviteLink` with the room parameters and keeps the returned link. COPY INVITE LINK on the queue screen copies that link. A pilot in the public hub gets a room name for the link, so a friend who opens it joins the same public queue.
  - **Invite button (deprecated).** While a room is joinable the game also calls `showInviteButton` with the same room parameters, and calls `hideInviteButton` when the room closes (match starts, or the pilot leaves the room).
  - **Join requests.** `addJoinRoomListener` handles a join from the portal while the game is open; the game switches to that party room.
  - The portal `disableChat` setting turns the arena chat off for that player.

To test locally, run the game on `localhost` and add `?useLocalSdk=true` to the URL. CrazyGames then shows demo ads and console logs for the events. To publish, zip the game folder (with `index.html` at the top) and upload it at https://developer.crazygames.com/ , then use their preview and QA tool. The portal first runs a Basic Launch (ads off), and after a good review moves the game to a Full Launch with ads on.

### Graphics, phones and loading

- **Graphics setting.** Settings has AUTO, LOW, MEDIUM, HIGH and MAX. AUTO is the default: it reads the GPU name, the CPU count and the device memory and picks a starting tier (integrated graphics and software renderers start on LOW, discrete GPUs on HIGH, others on MEDIUM). With AUTO, the adaptive loop lowers the whole tier when frames stay slow and raises it again after a fast stretch. A manual tier keeps its effects and only trims the render scale between its own limits. LOW draws straight to the canvas at native size with cheaper sky and sea shaders, MEDIUM adds the photographic pass with FXAA, and HIGH and MAX add 4x MSAA. Every phone and tablet can pick MEDIUM, HIGH or MAX as well, and MAX is always an explicit choice.
- **Shadows and the film-lens pass** turn on from MEDIUM up (on phones too), and LOW stays the light mode with no shadows, no post effect and smaller model textures (1024 px). On HIGH and MAX the shadow box is wider so airport buildings and parked aircraft throw long shadows across the aprons.
- **Open ocean world.** The big city map is removed (its 13 MB model and baked hitboxes are no longer downloaded). The world is open sea with thirteen island airstrips, the main Open Sky airport and three large international airports (Calgary, Barcelona and Shanghai), all built in code. Every island sits on an irregular sand-and-grass base with a height field. Trees and boulders that match the theme (palms, pines, cacti or rock) and one landmark (lighthouse, pier, beacon, ruins or the airport buildings) are merged into one mesh per island. Six sculpted landform files are loaded once each and cloned for the islands that use them. The water shader paints shallow water and foam around all thirteen islands and their islets. The minimap and the en route chart are painted from the same data.
- **Photographic look.** Sharper unsharp mask, stronger bloom, more colour and slightly less grain on MEDIUM to MAX.
- **Sky and lamps.** HIGH and MAX phones now load the HDR sky panorama for real reflections. The sun has a soft glare halo that the bloom picks up, and every aircraft has red and green wingtip glow halos plus a blinking white tail strobe.
- **Dynamic lighting.** The sun moves across the sky through a full day and night. The sun, moon, sky fill light, ground bounce light and exposure all change with the day phase, and the shadow box follows the aircraft. A ground bounce light now lifts the underside of wings and hulls.
- **Car models removed.** The Lexus player car and the traffic vehicle GLB files are deleted and never fetched, which removes about 10 MB of downloads and about 160 MB of decoded textures. The island land, airport and aircraft models stay.
- **Faster loading.** With no city model to download, the loading screen waits only for the island and airport models. The game module is preloaded while the SDK starts, and the 5 MB HDR sky panorama is fetched only after the menu has painted.
- **Arena.** The duel border is smaller (780 m radius, 460 m ceiling), and the opposing pilots are drawn as aircraft with their callsign above them. A rival marker in the match HUD shows the opponent's callsign and distance, with an arrow at the screen edge when the opponent is off screen.
- **Touch.** Phones show REV and RESET buttons, the flight and combat hints name the touch buttons, and in landscape the flight dials sit clear of the stick and throttle. A held button no longer shows the tap highlight or a context menu, and fast repeated taps no longer zoom the page.

Large model textures are still redrawn smaller on phones at LOW. Phones skip the heavy island landform files; the code-built island base, trees, landmarks and rock domes for the islets take their place. The paved strips, airports and every flyable aircraft are still there.

### Files

- `arena/accounts.js` — local pilot profile, friends, stats, local storage
- `arena/arena.js` — queue, teams, the match protocol and combat scoring
- `arena/ui.js`, `arena.css` — the new front end and theme
- `game.js`, `warfare.js`, `multiplayer.js` — the 3D engine, weapons and room transport
- `aircraft-models.js` — real-aircraft 3D models for the whole fleet and the 3D missile models
- `bullet-holes.js` — impact decal bullet holes for aircraft and ships
- `assets/models/real/` — downloaded 3D aircraft models used by 30 fleet planes (see Credits)
- `crazygames.js` — CrazyGames SDK hooks, portal mute setting, the hangar reward offer and portal multiplayer room data
- `vendor/mqtt/mqtt.bundle.js` — bundled MQTT browser client

### Aircraft model credits

Every plane is built at its real-world size (metres). Thirty fleet planes use
models downloaded from the web:

- `skyhawk`, `cub`, `seafarer`, `sailplane`, `aerobat`, `meridian`, `freighter`: free CC0 models from [mint.gg](https://mint.gg/free-3d-models/category/aircraft).
- `barnstormer` (Spitfire), `ironsidef4` (F-101 Voodoo), `brutea10` (A-10), `hammerfa18` (F/A-18E), `ocelotf14` (F-14), `kestrelf16` (F-16), `talonf15e` (F-15E), `longbowb52` (B-52), `starfighter` (F-22A Raptor), `umbrasr71` (SR-71), `concorde` (Concorde), `lynxf35` (F-35A), `titan225` (An-124), `shadowb2` (B-2), `yf23` (Su-57), `darkstar` (F-117), `frost57` (Eurofighter Typhoon): CC0 1.0 models by mgg8 / aviationgazetteer from [airmuseums.co.uk](https://airmuseums.co.uk/), resized and simplified for the game.
- `corsair`, `airliner`, `longhaul777`, `jumbo747`, `colossus380`, `trijet`: lite models from Japan Airliners 3D by Tabisora — 3D Model: 旅客機3D図鑑 by 旅そら (https://aviation3d.jp). Free for commercial use with this credit.

Dm me at im2skibidi4u on discord for update requests.

## https://im2skibidi4u.github.io/Open-Sky/
