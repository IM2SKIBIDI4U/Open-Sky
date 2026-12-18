# Friend starter · multiplayer rooms

Online rooms with no game server. Players meet on public MQTT brokers through a
WebSocket. A room is one topic. Players send small JSON messages on it.

This is the same logic that Open Sky uses. The whole module is one file:
`multiplayer.js`.

## 1. Copy two files into your game

- `friend-starter/multiplayer.js` → your project, next to your page. For example
  `multiplayer.js` in the same folder as `index.html`.
- `vendor/mqtt/mqtt.bundle.js` from this repo → `vendor/mqtt/mqtt.bundle.js`
  in your project (same folder as your page).

`multiplayer.js` is a module. Load it with `<script type="module">`. No other
link or pointer is needed. The import path in your page must match the file
you copied.

**It must run on a web server** (`http://localhost` or `https://`), not by
opening `index.html` from the file system (`file://`). Browsers block modules
and sockets from `file://`.

## 2. Fill in the config block

Open `multiplayer.js`. The config block is at the top, between the
`CONFIG` lines. Change these values:

```js
const ROOM_PREFIX = 'mygame/v1/';   // your own game name, end with a slash
const MQTT_PATH = 'vendor/mqtt/mqtt.bundle.js';
const BROKERS = [                   // add, remove or reorder brokers
  // Port 443 broker first: it passes school and office proxies that block other ports.
  { url: 'wss://public.cloud.shiftr.io/mqtt', options: { username: 'public', password: 'public' }, backup: false },
  { url: 'wss://broker.hivemq.com:8884/mqtt', options: {}, backup: false },
  { url: 'wss://broker.connectmq.com:8084/mqtt', options: {}, backup: false },
  { url: 'wss://broker.emqx.io:8084/mqtt', options: {}, backup: false },
  { url: 'wss://demo.tbmq.io/mqtt', options: {}, backup: true }
];
export const ROOM_CAPACITY = 10;    // max players in one room
const SEND_RATE = 12;               // position updates per second
```

Use your own `ROOM_PREFIX`. Then your rooms are not shared with other games.

`MQTT_PATH` is where your page can load the MQTT client. The module tries
these in order: relative to the page, then `./vendor/mqtt/mqtt.bundle.js`,
then the address written in `MQTT_PATH`. If you copy the bundle to another
place, set `MQTT_PATH` to that path (for example `/js/mqtt.bundle.js`).

## 3. Use it

Put this in your own `<script type="module">` (or in your own game file).
Change the import path to where you copied `multiplayer.js`.

```js
import {
  net, netConnect, netDisconnect, netPublish, netTick, netRaw, netPeerCount
} from './multiplayer.js';

// Join a public room. Two players with the same code meet in the same room.
await netConnect({
  kind: 'public',          // 'public' or 'private'
  code: 'myroom',          // room code, letters, digits and '-'
  hash: '',                // for private rooms: await roomKey(code, password)
  name: 'PILOT ONE',       // shown to others, 14 characters
  planeId: 'skyhawk',      // any id your game uses
  handlers: {
    peer(peer) { /* a new player appeared: draw it */ },
    gone(peer) { /* that player left: remove it */ },
    status(state) { /* state.status is offline | connecting | online | error */ },
    hello() { /* you are seated in the room. Send your first state now */ },
    arena(data, senderId) { /* custom messages, see netRaw below */ }
  }
});
```

### Send your position: `netPublish`

Call it every frame. The module sends at most `SEND_RATE` messages per second.
Missing fields become 0, so a short object still works.

```js
function frame(now) {
  netPublish({
    x: 12.5, y: 3, z: -40,    // position
    h: 1.2,                    // heading, radians
    pitch: 0.05, roll: -0.2,   // radians
    speed: 30,                 // units per second
    grounded: false,           // true when on the ground
    walking: false,            // true when walking
    riding: ''                 // id of a player you ride with, or ''
  }, now);
  netTick(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
```

Other players show up in `net.peers` (a `Map`, keyed by player id). Each peer
has the same fields as above, plus `name`, `planeId`, `id` and `seenAt`.

### Remove quiet players: `netTick`

Call `netTick(now)` every frame. It removes players that sent nothing for 6
seconds and calls your `gone(peer)` handler.

### Send your own messages: `netRaw`

Use `netRaw` for chat, shots, scores, game state, anything. It adds your player
id as `i`. Messages whose `t` starts with `'a-'` go only to the `arena` handler.
All other messages go to the position code (see `handleMessage`).

```js
// sender
netRaw({ t: 'a-chat', text: 'hello' });
netRaw({ t: 'a-shoot', x: 1, y: 2, z: 3 });

// receiver (in handlers)
arena(data, senderId) {
  if (data.t === 'a-chat') showChat(senderId, data.text);
  if (data.t === 'a-shoot') spawnShot(data.x, data.y, data.z);
}
```

### Other helpers

- `net.status` is `offline`, `connecting`, `online` or `error`. `net.error` has
  the reason. `netPeerCount()` returns the number of other players in the room.
- `net.log` keeps the last 20 status lines with times. Print it when something
  fails.
- `net.id` is this player's id. `net.code` is the current room code.
- `netDisconnect()` leaves the room and closes the sockets.
- `roomKey(code, password)` makes the private room key (a hash). Send the same
  code and password to your friend; the password never goes over the network.
- `netScanPublicServers(['room1', 'room2'])` counts players in public rooms.
- `sanitizeCode(code)` cleans a room code. `roomTopic(kind, code, hash)` shows
  the topic for a room.

## 4. If it does not work

Open the browser console (F12 → Console) and look for red lines.

| What you see | What it means | What to do |
| --- | --- | --- |
| `Failed to load module script` or `404` for `multiplayer.js` | The import path is wrong, or the file is not beside the page | Fix the import path. Check the file is on the server. |
| `CORS` or `blocked by CORS policy` | The page was opened as `file://` | Serve the page from a web server. |
| `MQTT client not found` | `vendor/mqtt/mqtt.bundle.js` is not on the server | Copy the file. Or set `MQTT_PATH` to where it is. The console lists the URLs it tried. |
| `ROOM CLIENT DID NOT LOAD` | Same as above | Same. |
| `NO BROKER ANSWERED` | No broker in `BROKERS` accepted the socket | Try another network or another broker URL in `BROKERS`. |
| `status` is `online`, but you see no other player | The other player is on a different room code, prefix or broker | Use the same `ROOM_PREFIX` and the same room code on both sides. |

**The `CONFIG` block only changes settings.** It does not turn the room on.
The room starts when your code calls `netConnect(...)`. Without that call,
nothing connects.

## Notes

- No server, no account, no database. Brokers carry the messages.
- A public broker is not private. Anyone who knows the room code can join it.
- Public brokers can be slow or go down. The module tries each broker in turn
  and says `error` with a plain message when none answers.
- There is no referee. Each client trusts what other clients send.
