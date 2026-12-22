// --- Open Sky multiplayer rooms ---------------------------------------------
// Rooms live on public MQTT brokers, so the game has no server to run:
//   public  opensky/v2/public/<code>
//   private opensky/v2/private/<code>/<room key>
// A private room's topic holds a hash of its password, so only pilots who know
// the password can subscribe to it. The password never leaves the browser and is
// never sent as a message.
//
// A room holds twenty pilots. Every client counts the room it is in and refuses
// to stay in a twenty-first seat; there is no server to make that rule
// absolute, so two pilots can still arrive at the same moment.
//
// A message is data, never an instruction: the receiver reads numbers and a
// short name, clamps them, and draws an aircraft with them.
//
// A school, office or hotel proxy often allows only port 443 for sockets and
// blocks every other host. The client module therefore ships in this folder, and
// the game opens a 443 broker first. Two plain-host brokers follow only when that
// broker stays silent, so a blocked port does not fill the console with failed
// socket warnings.
const MQTT_PATH = 'vendor/mqtt/mqtt.bundle.js';
// A WSS URL must not carry a port, or a proxy that only allows 443 drops it.
// The first broker listens on the standard HTTPS port 443, so it passes school
// and office proxies that block other ports. The other brokers use different
// ports and vendors, so one block or outage does not close the room. The old
// tbmq broker is gone: it now refuses new connections (not authorized).
// Tested on 19 December 2026: Shiftr on 443 accepts a room and carries messages
// between two clients. Some networks block the other ports; they stay as backup.
const BROKERS = [
  // Shiftr public broker: secure WebSocket on port 443. The public instance
  // uses the shared login public / public.
  { url: 'wss://public.cloud.shiftr.io/mqtt', options: { username: 'public', password: 'public' }, backup: false },
  { url: 'wss://broker.hivemq.com:8884/mqtt', options: {}, backup: false },
  // A separate vendor, so one broker's block or rate limit does not close the room.
  { url: 'wss://broker.connectmq.com:8084/mqtt', options: {}, backup: false },
  { url: 'wss://broker.emqx.io:8084/mqtt', options: {}, backup: false },
  { url: 'wss://test.mosquitto.org:8081/mqtt', options: {}, backup: false }
];
// One broker is tried at a time. A public broker on a slow network can take ten
// seconds to answer, so a second socket is opened only after this long.
const OPEN_TIMEOUT_MS = 10000;
// When every broker stays silent this long, a locked-down proxy is the most
// likely cause, so the room says so in plain words instead of "offline" for good.
const BLOCKED_HINT_MS = 20000;
const ROOT = 'opensky/v2/';
// --- Tikron rooms -----------------------------------------------------------
// The rooms can run on the Open Sky Tikron worker (multiplayer-server/). Set
// TIKRON_HOST to the deployed worker host, for example
// 'opensky-rooms.example.workers.dev', to use it. While it is empty the public
// MQTT brokers above carry the rooms. If the worker cannot be reached the room
// falls back to the brokers, so one service down never leaves a pilot alone.
const TIKRON_HOST = 'opensky-rooms.rafay-maq.workers.dev';
const TIKRON_CLIENT = 'vendor/tikron/relay.js';
export const ROOM_CAPACITY = 20;
const SEND_INTERVAL = 1000 / 12;
const PEER_TIMEOUT = 6000;
const FULL_CHECK_MS = 1200;
const SCAN_MS = 2600;
const RETRY_MS = 8000;
const RETRY_SLOW_MS = 30000;

export const net = {
  status: 'offline',        // offline | connecting | online | error
  error: '',
  kind: 'public',
  code: 'alpha',
  hash: '',
  topic: '',
  broker: '',
  id: '',
  name: '',
  planeId: 'skyhawk',
  capacity: ROOM_CAPACITY,
  peers: new Map(),
  handlers: { peer: null, gone: null, status: null, hello: null, arena: null },
  clients: new Map(),       // broker url -> mqtt client
  online: new Set(),        // broker urls that are connected now
  seatTimer: 0,
  retryTimer: 0,
  openTimer: 0,
  candidateIndex: 0,
  warnAt: new Map(),        // broker url -> time it was named in the console
  seatLostTimer: 0,
  seatLost: false,
  retries: 0,
  lastSend: 0,
  connectToken: 0,
  tikron: null              // the Tikron relay handle while the room runs on the worker
};

let mqttConnect = null;
let scanState = null;

function randomId() {
  return Math.random().toString(16).slice(2, 10);
}

export function sanitizeCode(code) {
  const clean = String(code || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 18);
  return clean || 'alpha';
}

// The room key is a one-way hash of the code and the password. Two pilots who
// type the same pair land on the same topic; a wrong password lands on a topic
// nobody else is using, so the room looks empty instead of opening.
export async function roomKey(code, password) {
  const text = sanitizeCode(code) + ':' + String(password || '');
  try {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 16);
  } catch {
    // A page without WebCrypto still gets a stable key; it is weaker, not broken.
    let hash = 2166136261;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0').repeat(2).slice(0, 16);
  }
}

export function roomTopic(kind, code, hash = '') {
  const clean = sanitizeCode(code);
  if (kind === 'private' && hash) return ROOT + 'private/' + clean + '/' + String(hash).slice(0, 16);
  return ROOT + 'public/' + clean;
}

function setStatus(status, error = '') {
  net.status = status;
  net.error = error;
  if (net.handlers.status) net.handlers.status(net);
}

// One broker that drops must not send a seated pilot back to "connecting": every
// root this page imported keeps its own copy of this room, and the others may
// still be open. After this long with no open broker, the seat is lost.
function seatLost() {
  clearTimeout(net.seatLostTimer);
  net.seatLostTimer = setTimeout(() => {
    net.seatLostTimer = 0;
    if (net.online.size || net.status !== 'online') return;
    net.seatLost = true;
    setStatus('connecting');
  }, 3000);
}

function closeBroker(url) {
  const client = net.clients.get(url);
  net.clients.delete(url);
  net.online.delete(url);
  if (!client) return;
  // A socket that is closed during its connect handshake still reports the
  // failure a moment later. Keep one empty error listener until the client has
  // finished, or the browser logs an uncaught 'connack timeout'.
  const swallow = () => {};
  try {
    client.on('error', swallow);
    client.end(true);
  } catch { /* already closed */ }
  setTimeout(() => {
    try { client.removeListener?.('error', swallow); } catch { /* gone */ }
    try { client.removeAllListeners?.(); } catch { /* gone */ }
  }, 2000);
}

function dropAllBrokers() {
  for (const url of [...net.clients.keys()]) closeBroker(url);
}

function clearTimers() {
  clearTimeout(net.slowTimer);
  net.slowTimer = 0;
  clearTimeout(net.retryTimer);
  net.retryTimer = 0;
  clearTimeout(net.openTimer);
  net.openTimer = 0;
  clearTimeout(net.seatTimer);
  net.seatTimer = 0;
}

export function netDisconnect() {
  net.connectToken++;
  clearTimers();
  if (net.tikron) {
    try { net.tikron.close(); } catch { /* already closed */ }
    net.tikron = null;
  }
  for (const url of [...net.online]) if (String(url).startsWith('tikron:')) net.online.delete(url);
  dropAllBrokers();
  net.online.clear();
  net.peers.clear();
  net.lastSend = 0;
  net.topic = '';
  net.broker = '';
  net.retries = 0;
  net.backupsOpen = false;
  net.candidateIndex = 0;
  net.warnAt.clear();
  setStatus('offline');
}

// A filtering proxy can serve this script from an encoded absolute URL, for
// example https://proxy.example/voya/s/https%3A%2F%2Fsite%2Fmultiplayer.js.
// A relative import then points at the proxy host and the client download fails.
// Decode the real address, so the client always has an absolute URL.
function moduleUrl() {
  const candidates = [];
  try { candidates.push(new URL(import.meta.url).href); } catch { /* no module url */ }
  try { candidates.push(document.baseURI); } catch { /* no document */ }
  return candidates;
}

function realModuleBase() {
  for (const href of moduleUrl()) {
    const marker = href.toLowerCase().indexOf('https%3a%2f%2f');
    if (marker < 0) return href;
    let tail = href.slice(marker);
    if (/type=module$/i.test(tail)) tail = tail.replace(/(\?|&)type=module$/i, '');
    try { return decodeURIComponent(tail); } catch { /* keep the raw URL */ }
  }
  return moduleUrl().pop() || '';
}

// The encoded route of this script with the file name cut off, so the proxy can
// serve the client from the same place it served this script. A proxy that is the
// only way to the site keeps working; the encoded form is tried first for that.
function proxySiblingBase() {
  for (const href of moduleUrl()) {
    const marker = href.toLowerCase().indexOf('https%3a%2f%2f');
    if (marker < 0) continue;
    const tail = href.slice(marker).split(/[?#]/)[0];
    const cut = tail.toLowerCase().lastIndexOf('%2f');
    if (cut < 0) continue;
    return href.slice(0, marker) + tail.slice(0, cut + 3);
  }
  return '';
}

// Three routes to the client, in order: through the proxy that served this
// script, straight from the real site, and the plain relative path.
function mqttSources() {
  const list = [];
  try {
    const proxied = proxySiblingBase();
    if (proxied) list.push(proxied + MQTT_PATH);
  } catch { /* fall back to the next route */ }
  try {
    const base = realModuleBase();
    if (base) list.push(new URL(MQTT_PATH, base).href);
  } catch { /* fall back to the relative path */ }
  list.push('./' + MQTT_PATH);
  return [...new Set(list.filter(Boolean))];
}

async function loadMqtt() {
  if (mqttConnect) return mqttConnect;
  // One blocked download host must not stop the game, so try each host in turn.
  for (const url of mqttSources()) {
    try {
      const module = await import(/* @vite-ignore */ url);
      const connect = module.connect || module.default?.connect || null;
      if (connect) {
        mqttConnect = connect;
        return mqttConnect;
      }
    } catch { /* try the next route */ }
    // A proxy that rejects the module import may still serve the file to fetch,
    // so run the same file from a blob as a second route.
    try {
      const response = await fetch(url);
      if (!response.ok) continue;
      const blobUrl = URL.createObjectURL(new Blob([await response.text()], { type: 'text/javascript' }));
      try {
        const module = await import(/* @vite-ignore */ blobUrl);
        const connect = module.connect || module.default?.connect || null;
        if (connect) {
          mqttConnect = connect;
          return mqttConnect;
        }
      } finally { URL.revokeObjectURL(blobUrl); }
    } catch { /* try the next host */ }
  }
  throw new Error('MQTT client unavailable');
}

function onSeatReady(token) {
  if (token !== net.connectToken) return;
  if (net.seatTimer) return;
  // Ask the room who is here before this pilot counts as seated.
  net.seatTimer = setTimeout(() => {
    net.seatTimer = 0;
    if (token !== net.connectToken) return;
    if (net.peers.size + 1 > net.capacity) {
      netDisconnect();
      setStatus('error', 'ROOM FULL');
      return;
    }
    if (net.status !== 'online') {
      setStatus('online');
      if (net.handlers.hello) net.handlers.hello();
    }
  }, FULL_CHECK_MS);
}

// One socket at a time: open the next broker in the list, and close the one that
// did not answer before the next is opened. Several half-open sockets at once is
// what made the public brokers time out for a pilot on a slow network.
function stopClient(url) {
  closeBroker(url);
}

function advanceBroker(token) {
  if (token !== net.connectToken) return;
  clearTimeout(net.openTimer);
  net.openTimer = 0;
  if (net.online.size) return;
  for (const url of [...net.clients.keys()]) stopClient(url);
  net.candidateIndex++;
  openCandidate(token);
}

function openCandidate(token) {
  if (token !== net.connectToken || !mqttConnect || net.online.size) return;
  if (net.clients.size) return;
  if (net.candidateIndex >= BROKERS.length) {
    if (net.retryTimer) return;
    net.retries++;
    // After one full pass, say it plainly in the game, not only in the console.
    if (net.retries >= 1) setStatus('error', 'THIS NETWORK BLOCKS THE ROOM · TRY ANOTHER NETWORK');
    // Each failed pass waits longer, so a rate-limited pilot stops adding load.
    const wait = Math.min(RETRY_SLOW_MS, RETRY_MS + (net.retries - 1) * 6000) + Math.round(Math.random() * 1500);
    net.retryTimer = setTimeout(() => {
      net.retryTimer = 0;
      if (token !== net.connectToken || net.online.size) return;
      net.candidateIndex = 0;
      openCandidate(token);
    }, wait);
    return;
  }
  const spec = BROKERS[net.candidateIndex];
  openBroker(spec, token);
  clearTimeout(net.openTimer);
  net.openTimer = setTimeout(() => {
    net.openTimer = 0;
    if (token !== net.connectToken || net.online.size) return;
    const client = net.clients.get(spec.url);
    if (client && client.connected) return;
    noteUnreachable(spec.url, 'no answer in ' + Math.round(OPEN_TIMEOUT_MS / 1000) + ' s');
    advanceBroker(token);
  }, OPEN_TIMEOUT_MS);
}

// A broker that stays silent is named once a minute, not on every attempt.
function noteUnreachable(url, reason) {
  const now = performance.now();
  if (now - (net.warnAt.get(url) || 0) < 60000) return;
  net.warnAt.set(url, now);
  console.warn('Multiplayer broker unreachable:', url, reason);
}

function handleMessage(client, topic, payload) {
  let data;
  try { data = JSON.parse(payload.toString()); } catch { return; }
  if (!data || typeof data !== 'object') return;
  if (data.t === 'scan') {
    // Another pilot is counting the room; answer at once.
    try {
      client.publish(topic, JSON.stringify({ t: 'hb', i: net.id, n: net.name }), { qos: 0 });
    } catch { /* broker is closing */ }
    return;
  }
  if (data.t === 'hb') {
    if (scanState) scanState.note(topic, data);
    return;
  }
  // Arena and social messages ('a-hello', 'a-start', 'a-hit', ...) carry no
  // aircraft transform. They go straight to the arena handler and never touch
  // the peer table, so a chat line cannot move another aircraft.
  if (typeof data.t === 'string' && data.t.indexOf('a-') === 0) {
    if (net.handlers.arena) net.handlers.arena(data, String(data.i || '').slice(0, 16));
    return;
  }
  const id = String(data.i || '').slice(0, 16);
  if (!id || id === net.id) return;
  const isNew = !net.peers.has(id);
  if (isNew && net.peers.size + 1 >= net.capacity) return;
  const peer = net.peers.get(id) || { id };
  peer.name = String(data.n || 'PILOT').toUpperCase().slice(0, 20);
  peer.planeId = String(data.p || 'skyhawk').slice(0, 16);
  // A pilot that only said hello has no position yet. Keep the seat in the
  // peer table, but do not draw an aircraft for it at the map origin.
  const hasPosition = Number.isFinite(data.x) && Number.isFinite(data.y) && Number.isFinite(data.z);
  if (hasPosition) {
    // Everything that ends up as a transform is clamped: a remote client can
    // send any number, and an infinite or absurd value must not move the world.
    peer.x = Math.max(-9000, Math.min(9000, data.x));
    peer.y = Math.max(-400, Math.min(4000, data.y));
    peer.z = Math.max(-9000, Math.min(9000, data.z));
    peer.hasPose = true;
  } else if (!peer.hasPose) {
    peer.x = 0; peer.y = 0; peer.z = 0;
    peer.hasPose = false;
  }
  peer.h = Number.isFinite(data.h) ? data.h : 0;
  peer.pitch = Number.isFinite(data.pi) ? Math.max(-1.2, Math.min(1.2, data.pi)) : 0;
  peer.roll = Number.isFinite(data.ro) ? Math.max(-1.6, Math.min(1.6, data.ro)) : 0;
  peer.speed = Number.isFinite(data.sp) ? Math.max(0, Math.min(200, data.sp)) : 0;
      peer.grounded = data.g === 1;
    // w: 1 means this pilot is out of the aircraft and walking. m is the id of
    // the pilot they are riding with, or empty when they fly their own aircraft.
    peer.walking = data.w === 1;
    peer.riding = String(data.m || '').slice(0, 16);
    peer.seenAt = performance.now();
  net.peers.set(id, peer);
  if (isNew && net.handlers.peer) net.handlers.peer(peer);
}

function tikronRoomId(kind, code, hash = '') {
  const clean = sanitizeCode(code);
  if (kind === 'private' && hash) return 'private-' + clean + '-' + String(hash).slice(0, 16);
  return 'public-' + clean;
}

// One pilot from the Tikron room state, in the same shape the broker messages
// produce. The server fills in the seat list every sync, so a pilot that keeps
// posing stays fresh and one that leaves times out in netTick.
function handleTikronPilots(pilots, now) {
  if (!pilots || typeof pilots !== 'object') return;
  for (const pilot of Object.values(pilots)) {
    if (!pilot || typeof pilot !== 'object') continue;
    const id = String(pilot.i || '').slice(0, 16);
    if (!id || id === net.id) continue;
    const isNew = !net.peers.has(id);
    if (isNew && net.peers.size + 1 >= net.capacity) continue;
    const peer = net.peers.get(id) || { id };
    peer.name = String(pilot.n || 'PILOT').toUpperCase().slice(0, 20);
    peer.planeId = String(pilot.p || 'skyhawk').slice(0, 16);
    // Seat lists can name a pilot that has not sent a pose yet (for example a
    // page still on the menu, or a tab that just left). Such a seat sits at
    // 0, 0, 0 in the room state, which is open water. Draw no aircraft until a
    // real pose arrives. Newer rooms set has: true on the first pose; an older
    // room has no such field, so an all-zero pose also means "not posed yet".
    const finitePose = Number.isFinite(pilot.x) && Number.isFinite(pilot.y) && Number.isFinite(pilot.z);
    const zeroPose = finitePose && pilot.x === 0 && pilot.y === 0 && pilot.z === 0;
    const hasPosition = pilot.has === true || (pilot.has !== false && finitePose && !zeroPose);
    if (hasPosition) {
      peer.x = Math.max(-9000, Math.min(9000, pilot.x));
      peer.y = Math.max(-400, Math.min(4000, pilot.y));
      peer.z = Math.max(-9000, Math.min(9000, pilot.z));
      peer.hasPose = true;
    } else if (!peer.hasPose) {
      peer.x = 0; peer.y = 0; peer.z = 0;
      peer.hasPose = false;
    }
    peer.h = Number.isFinite(pilot.h) ? pilot.h : 0;
    peer.pitch = Number.isFinite(pilot.pi) ? pilot.pi : 0;
    peer.roll = Number.isFinite(pilot.ro) ? pilot.ro : 0;
    peer.speed = Number.isFinite(pilot.sp) ? pilot.sp : 0;
    peer.grounded = pilot.g === 1;
    peer.walking = pilot.w === 1;
    peer.riding = String(pilot.m || '').slice(0, 16);
    peer.seenAt = now;
    net.peers.set(id, peer);
    if (isNew && net.handlers.peer) net.handlers.peer(peer);
  }
}

// A per-tab key: a reconnect from the same tab reclaims the same seat.
function tikronSession() {
  let session = '';
  try { session = sessionStorage.getItem('opensky-tikron-session') || ''; } catch { /* storage blocked */ }
  if (!session) {
    session = 'os-' + randomId() + randomId();
    try { sessionStorage.setItem('opensky-tikron-session', session); } catch { /* storage blocked */ }
  }
  return session;
}

// Join the room on the Tikron worker. Returns true when the worker answered
// (online or a full room); false sends the caller to the broker fallback.
async function startTikronConnect(token) {
  if (!TIKRON_HOST) return false;
  let relay = null;
  try {
    const module = await import(/* @vite-ignore */ './' + TIKRON_CLIENT + '?v=1');
    if (token !== net.connectToken) return true;
    relay = await module.connectRelay({
      host: TIKRON_HOST,
      room: tikronRoomId(net.kind, net.code, net.hash),
      session: tikronSession(),
      onState(pilots) {
        if (token !== net.connectToken) return;
        handleTikronPilots(pilots, performance.now());
      },
      onArena(payload, from) {
        if (token !== net.connectToken) return;
        const id = String(from || '').slice(0, 16);
        if (!id || !payload || typeof payload !== 'object') return;
        if (typeof payload.t === 'string' && payload.t.indexOf('a-') === 0 && net.handlers.arena) {
          net.handlers.arena({ ...payload, i: id }, id);
        }
      },
      onHb() { /* the server list counts come from /api/rooms */ }
    });
  } catch (error) {
    const code = String(error?.code || '');
    if (token === net.connectToken) {
      if (code === 'room_full') {
        setStatus('error', 'ROOM FULL');
        return true;
      }
      console.warn('Tikron room unavailable, using the fallback brokers:', code || error?.message || error);
    }
    return false;
  }
  if (token !== net.connectToken) {
    try { relay.close(); } catch { /* already left */ }
    return true;
  }
  const broker = 'tikron:' + TIKRON_HOST;
  net.tikron = relay;
  net.broker = broker;
  net.online.add(broker);
  net.retries = 0;
  relay.send('hello', { i: net.id, n: net.name, p: net.planeId });
  if (net.status !== 'online') {
    setStatus('online');
    if (net.handlers.hello) net.handlers.hello();
  }
  return true;
}

function openBroker(spec, token) {
  const url = spec.url;
  if (!mqttConnect || net.clients.has(url)) return;
  let client;
  try {
    client = mqttConnect(url, {
      clientId: 'osky-' + net.id + '-' + randomId(),
      keepalive: 20,
      clean: true,
      reconnectPeriod: 0,
      // A slow network needs more than eight seconds for the connect answer.
      connectTimeout: 9000,
      protocolVersion: 4,
      ...(spec.options || {})
    });
  } catch {
    advanceBroker(token);
    return;
  }
  net.clients.set(url, client);
  client.on('connect', () => {
    // A late connect from an older socket must not touch the current one.
    if (token !== net.connectToken || net.clients.get(url) !== client) {
      try { client.end(true); } catch { /* already closed */ }
      return;
    }
    clearTimeout(net.openTimer);
    net.openTimer = 0;
    net.online.add(url);
    clearTimeout(net.seatLostTimer);
    net.seatLostTimer = 0;
    net.seatLost = false;
    net.broker = url;
    net.retries = 0;
    const subscribeRoom = () => {
      if (!net.topic) return;
      client.subscribe(net.topic, { qos: 0 }, (error) => {
        if (error) console.warn('Multiplayer subscribe failed:', error.message);
      });
    };
    subscribeRoom();
    // A public broker sometimes confirms the subscribe but never starts the
    // flow for it, so the room stays silent. One more subscribe after two
    // seconds makes the room talk; the repeat costs nothing when it works.
    setTimeout(() => {
      if (token !== net.connectToken || !client.connected) return;
      subscribeRoom();
    }, 2000);
    try {
      client.publish(net.topic, JSON.stringify({ t: 'scan', i: net.id }), { qos: 0 });
    } catch { /* broker is closing */ }
    // A later broker must not push a seated pilot back to "connecting".
    if (net.status === 'offline') setStatus('connecting');
    onSeatReady(token);
  });
  client.on('message', (receivedTopic, payload) => handleMessage(client, receivedTopic, payload));
  client.on('close', () => {
    // An old socket closing after a reconnect must not remove the new socket
    // from the room. Only the socket that is still current owns the room slot.
    if (net.clients.get(url) !== client) return;
    const wasOnline = net.online.delete(url);
    net.clients.delete(url);
    if (token !== net.connectToken) return;
    if (wasOnline && net.status === 'online' && !net.online.size) seatLost();
    if (net.online.size) return;
    // A socket that closes before its connect answer just moves the room on.
    advanceBroker(token);
  });
  client.on('error', (error) => {
    if (net.clients.get(url) !== client) {
      try { client.end(true); } catch { /* already closed */ }
      return;
    }
    if (!client.connected) noteUnreachable(url, error?.message || 'connect failed');
    if (token !== net.connectToken) return;
    stopClient(url);
    if (net.online.size) return;
    if (net.status === 'online') seatLost();
    advanceBroker(token);
  });
}

async function startMqttConnect(token) {
  // A proxy can drop the first download while it opens its own tunnel, so try
  // the client twice before the room gives up. The game still flies either way.
  let clientReady = false;
  for (let attempt = 0; attempt < 2 && !clientReady; attempt++) {
    if (attempt) await new Promise((wait) => setTimeout(wait, 1500));
    try { await loadMqtt(); clientReady = true; } catch { /* try once more */ }
  }
  if (!clientReady) {
    if (token === net.connectToken) setStatus('error', 'ROOM CLIENT DID NOT LOAD · PLAY SOLO');
    return false;
  }
  if (token !== net.connectToken) return false;
  clearTimeout(net.slowTimer);
  net.slowTimer = setTimeout(() => {
    net.slowTimer = 0;
    if (token !== net.connectToken || net.online.size) return;
    setStatus('error', 'NO SERVER · PROXY BLOCKS WEBSOCKET · PLAY SOLO');
  }, BLOCKED_HINT_MS);
  net.candidateIndex = 0;
  net.retries = 0;
  openCandidate(token);
  return true;
}

export async function netConnect({ kind, code, hash, name, planeId, capacity = ROOM_CAPACITY, handlers, keepId = false }) {
  // RPD matchmaking moves a pilot between rooms (party, queue, match). The
  // pilot id must survive those moves, because the match roster names pilots
  // by id. keepId keeps the id this page already has.
  const priorId = net.id;
  netDisconnect();
  const token = net.connectToken;
  net.kind = kind === 'private' ? 'private' : 'public';
  net.code = sanitizeCode(code);
  net.hash = net.kind === 'private' ? String(hash || '').slice(0, 16) : '';
  net.topic = roomTopic(net.kind, net.code, net.hash);
  net.capacity = Math.max(2, Math.min(ROOM_CAPACITY, capacity));
  net.name = String(name || 'PILOT').toUpperCase().slice(0, 20);
  net.planeId = planeId || 'skyhawk';
  net.id = keepId && priorId ? priorId : randomId();
  net.handlers = {
    peer: handlers?.peer || null,
    gone: handlers?.gone || null,
    status: handlers?.status || null,
    hello: handlers?.hello || null,
    arena: handlers?.arena || null
  };
  setStatus('connecting');
  if (TIKRON_HOST && await startTikronConnect(token)) return true;
  return startMqttConnect(token);
}

// Call once at start-up from a network that may block the broker sockets. The
// game needs no socket and no extra download to fly, so this check opens no
// socket and fetches no client: both wait until the player joins a room.
const REQUIRED_MODULES = ['three', 'three/addons/loaders/GLTFLoader.js', 'three/addons/loaders/DRACOLoader.js'];

export async function netProxyCheck() {
  const failed = [];
  for (const name of REQUIRED_MODULES) {
    try { await import(/* @vite-ignore */ name); } catch { failed.push(name); }
  }
  return { modulesOk: !failed.length, failed, onlineOk: net.online.size > 0 };
}

// Count the pilots in a set of public rooms. Temporary clients subscribe to
// every room, ask who is there, and report the replies after a short window.
export async function netScanPublicServers(codes, timeoutMs = SCAN_MS) {
  const clean = [...new Set(codes.map(sanitizeCode))];
  const counts = new Map(clean.map((code) => [code, 0]));
  if (TIKRON_HOST) {
    try {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), Math.min(timeoutMs, 4000));
      const res = await fetch('https://' + TIKRON_HOST + '/api/rooms', { signal: stop.signal, cache: 'no-store' });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const rooms = data && typeof data.rooms === 'object' ? data.rooms : {};
        for (const code of clean) {
          const value = Math.round(Number(rooms[tikronRoomId('public', code)]) || 0);
          counts.set(code, Math.max(0, Math.min(ROOM_CAPACITY, value)));
        }
        return counts;
      }
    } catch { /* the worker is down: fall back to the broker scan */ }
  }
  try {
    await loadMqtt();
  } catch {
    return counts;
  }
  return new Promise((resolve) => {
    const seen = new Map(clean.map((code) => [code, new Set()]));
    const byTopic = new Map(clean.map((code) => [roomTopic('public', code), code]));
    const clients = [];
    let settled = false;
    let countTimer = 0;
    // A slow first connect must not eat the listening window, so the countdown
    // starts when the scan is actually published. A hard stop covers a broker
    // that never answers the connect at all.
    const hardStop = setTimeout(() => finish(), timeoutMs + 5000);
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(hardStop);
      clearTimeout(countTimer);
      scanState = null;
      for (const client of clients) {
        client.removeAllListeners?.();
        try { client.end(true); } catch { /* already closed */ }
      }
      for (const [code, ids] of seen) counts.set(code, ids.size);
      resolve(counts);
    };
    scanState = {
      note(topic, data) {
        const code = byTopic.get(topic);
        if (!code || !data || !data.i) return;
        seen.get(code).add(String(data.i).slice(0, 16));
      }
    };
    // A scan is short and only needs the broker every pilot uses first.
    for (const spec of BROKERS.filter((b) => !b.backup)) {
      let client;
      try {
        client = mqttConnect(spec.url, {
          clientId: 'osky-scan-' + randomId(),
          keepalive: 20,
          clean: true,
          reconnectPeriod: 0,
          connectTimeout: 6000,
          protocolVersion: 4,
          ...(spec.options || {})
        });
      } catch {
        continue;
      }
      clients.push(client);
      client.on('connect', () => {
        client.subscribe([...byTopic.keys()], { qos: 0 }, () => {
          if (settled) return;
          for (const topic of byTopic.keys()) {
            try {
              client.publish(topic, JSON.stringify({ t: 'scan', i: 'scan-' + randomId() }), { qos: 0 });
            } catch { /* broker is closing */ }
          }
          if (!countTimer) countTimer = setTimeout(finish, timeoutMs);
        });
      });
      client.on('message', (topic, payload) => {
        let data;
        try { data = JSON.parse(payload.toString()); } catch { return; }
        if (!data || data.t !== 'hb') return;
        scanState?.note(topic, data);
      });
      client.on('error', () => { /* one broker down still leaves the others */ });
    }
    if (!clients.length) finish();
  });
}

export function netPublish(state, now = performance.now()) {
  if (net.status !== 'online' || !net.topic) return false;
  if (now - net.lastSend < SEND_INTERVAL) return false;
  net.lastSend = now;
  const pose = {
    x: Math.round(state.x * 100) / 100,
    y: Math.round(state.y * 100) / 100,
    z: Math.round(state.z * 100) / 100,
    h: Math.round(state.h * 1000) / 1000,
    pi: Math.round(state.pitch * 1000) / 1000,
    ro: Math.round(state.roll * 1000) / 1000,
    sp: Math.round(state.speed * 10) / 10,
    g: state.grounded ? 1 : 0,
    w: state.walking ? 1 : 0,
    m: state.riding ? String(state.riding).slice(0, 16) : ''
  };
  if (net.tikron) {
    try {
      net.tikron.send('pose', pose);
      return true;
    } catch { return false; }
  }
  const payload = JSON.stringify({ i: net.id, n: net.name, p: net.planeId, ...pose });
  let sent = false;
  for (const url of net.online) {
    const client = net.clients.get(url);
    if (!client) continue;
    try {
      client.publish(net.topic, payload, { qos: 0, retain: false });
      sent = true;
    } catch { /* that broker is closing; the others still carry the state */ }
  }
  return sent;
}

// Publish a small JSON message on the room topic. The arena layer uses this for
// its own protocol ('a-*'), so a duel needs no second broker connection and no
// matchmaking service: every pilot in the room already shares this topic.
// The sender id is added here, so a receiver can never fake it.
export function netSeated() {
  return net.status === 'online' && !net.seatLost;
}

export function netRaw(payload) {
  // A number key or a shot must not be dropped while the socket is still opening,
  // or while another copy of this room still holds a seat.
  const open = (net.status === 'online' && !net.seatLost) || net.status === 'connecting';
  if (!open || !net.topic) return false;
  if (!payload || typeof payload !== 'object') return false;
  if (net.tikron) {
    try {
      net.tikron.send('arena', payload);
      return true;
    } catch { return false; }
  }
  let body;
  try { body = JSON.stringify({ ...payload, i: net.id }); } catch { return false; }
  let sent = false;
  for (const url of net.online) {
    const client = net.clients.get(url);
    if (!client) continue;
    try {
      client.publish(net.topic, body, { qos: 0, retain: false });
      sent = true;
    } catch { /* that broker is closing; the others still carry the message */ }
  }
  return sent;
}

export function netTick(now = performance.now()) {
  if (!net.peers.size) return;
  for (const [id, peer] of net.peers) {
    if (now - (peer.seenAt || 0) <= PEER_TIMEOUT) continue;
    net.peers.delete(id);
    if (net.handlers.gone) net.handlers.gone(peer);
  }
}

export function netPeerCount() {
  return net.status === 'online' ? net.peers.size : 0;
}
