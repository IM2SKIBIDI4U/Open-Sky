// --- Open Sky Arena ----------------------------------------------------------
// 1v1 duels and 2v2 squad fights on top of the flight the game already renders.
//
// There is no game server. Every pilot in the arena joins ONE public room
// ('arena-hub') through multiplayer.js, which already carries the aircraft
// transforms that make the opponents visible in 3D. The same room carries the
// arena protocol below as small JSON messages, so a match needs no second
// connection and no matchmaking service.
//
// Why one deterministic host: the room has no authority, so every client must
// agree on who forms the match without a vote. The ready pilots are sorted by
// their session id (a random hex string from multiplayer.js) and the lowest id
// is the host. Sorting the same set gives the same answer on every client, so
// the host is stable and a second host cannot form a competing match from the
// same queue.
//
// Messages are data, never instructions. Every number is clamped, every name is
// cut to a short length, and a malformed message is dropped without a throw.
//
// Protocol (t is always a string that starts with 'a-'):
//   a-hello  {a, h, c}                  presence, every 2 s
//   a-ready  {a, c, mode}               "I am queueing for this mode", every 800 ms
//   a-start  {m, mode, roster, teams, spawn, host}  host forms a match, sent 3x
//   a-ack    {m}                        roster member confirms
//   a-cancel {m}                        host cancels an unconfirmed start
//   a-hit    {m, to, k, rid}            shooter reports a hit on `to`
//   a-down   {m, who, by}               victim reports its own death
//   a-end    {m, winner}                both sides report the final score
//   a-leave  {m}                        a pilot forfeits or leaves the match
//   a-invite {mode, to}                 invite a friend to the queue
//   a-friend {kind, a, c, code, target} friend request / acceptance
//   a-chat   {text}                     short lobby chat
import { net, netConnect, netDisconnect, netRaw, sanitizeCode } from '../multiplayer.js?v=28';
import {
  currentAccount, ensureLocalPilot, accountCode, listFriends, acceptFriend, setFriendOnline, recordMatch,
  receiveFriendRequest, confirmFriend
} from './accounts.js?v=3';

export const ROOM_CODE = 'arena-hub';
export const ROOM_CAPACITY = 10;
// A party room that friends can join: the host makes the name, and the page
// link carries it (?room=<name>&mode=<mode>). Any name is accepted, so a room
// from an invite link always lands in the same place.
function roomCodeFromName(name) {
  const clean = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 14);
  return clean ? 'p-' + clean : '';
}
export function partyRoomCode(name) { return roomCodeFromName(name); }
export function newPartyRoom() {
  const letters = 'abcdefghjkmnpqrstuvwxyz';
  let out = '';
  const bytes = new Uint8Array(5);
  try { crypto.getRandomValues(bytes); } catch { for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256); }
  for (const byte of bytes) out += letters[byte % letters.length];
  return out;
}
export const MATCH_MS = 240000;       // four minutes
export const KILL_TARGET = 5;
const HELLO_MS = 2000;
const READY_MS = 800;
const READY_TIMEOUT_MS = 6000;        // a ready pilot that goes quiet is dropped
// A start message is repeated for the whole ack window: a pilot who is still
// opening the room or loading the 3D world must not miss the one announcement
// that forms the match.
const ACK_TIMEOUT_MS = 10000;
const START_REPEAT_MS = 700;
const START_REPEATS = 12;
const DEATH_RESPAWN_MS = 3000;
const EMIT_MS = 250;                  // the UI redraws at most four times a second

// Combat. The cone is generous because the opponent is drawn from a 12 Hz feed.
const GUN_DAMAGE = 14;
// A missile takes a fifth of the shield: 20 of 100. A slow device or a slow
// link can send the same hit report more than once (new random id, same
// shot), so the victim counts a second missile from one shooter only after a
// short gap. 20 x 4 = 80, 20 x 5 = 100: five clean missile hits still win.
const MISSILE_DAMAGE = 20;
const MISSILE_GAP_MS = 1200;
const GUN_RANGE = 700;
const MISSILE_RANGE = 1400;
const GUN_CONE = Math.cos(4.5 * Math.PI / 180);
const MISSILE_CONE = Math.cos(3 * Math.PI / 180);
const GUN_COOLDOWN_MS = 110;
const MISSILE_COOLDOWN_MS = 2500;
const MAX_SHIELD = 100;
const XP_WIN = 140;
const XP_LOSS = 45;
const CREDIT_WIN = 300;
const CREDIT_LOSS = 80;

// Live state the UI renders. The object identity never changes; fields do.
export const arena = {
  status: 'offline',      // offline | connecting | hub | queued | live | results
  error: '',
  mode: '1v1',
  roomCode: ROOM_CODE,
  netStatus: 'offline',
  me: {
    id: '',
    handle: '',
    callsign: 'PILOT',
    team: 0,
    shield: MAX_SHIELD,
    kills: 0,
    deaths: 0,
    alive: true,
    ready: false,
    mode: '1v1'
  },
  roster: [],
  queueCount: { '1v1': 0, '2v2': 0 },
  match: null,
  feed: [],
  results: null,
  roomCode: ROOM_CODE,
  party: false,              // true while the room is a party from a link
  inviteRoom: ''             // room name a hub pilot shared (COPY INVITE LINK)
};

// --- SDK room data -----------------------------------------------------------
// The CrazyGames SDK module is optional. The arena reads the SDK itself, so the
// portal's room data stays in step on every status change: roomId and
// inviteParams go with isJoinable, never in pieces.
function roomSdk() {
  try { return typeof window !== 'undefined' ? (window.CrazyGames && window.CrazyGames.SDK) || null : null; } catch { return null; }
}
let lastRoomUpdate = '';
let lastInviteRoom = '';
// The room gate. The UI shuts it at boot (setSdkGate) until the CrazyGames SDK
// has started, so the first updateRoom goes out after init(), never before it.
// The registered join requests wait behind the same gate, so they never run
// before the SDK is up. Without the UI (a module check) the gate is open.
let sdkGate = true;
const pendingJoins = [];
export function setSdkGate() { sdkGate = false; lastRoomUpdate = ''; lastInviteRoom = ''; }
export function sdkGateShut() { return !sdkGate; }
export function sdkGateOpen() { return sdkGate; }
export function openSdkGate() { sdkGate = true; lastRoomUpdate = ''; }
// Open the gate without a report (the SDK will never start).
export function openSdkGateQuiet() { sdkGate = true; }
// A join request from the portal waits for the SDK. Only the latest is kept.
export function queueJoin(fn) {
  if (typeof fn !== 'function') return false;
  if (sdkGate) { try { fn(); } catch { /* optional */ } return true; }
  pendingJoins.length = 0;
  pendingJoins.push(fn);
  return true;
}
export function runJoins() { for (const fn of pendingJoins.splice(0)) { try { fn(); } catch { /* optional */ } } }
export function dropJoins() { pendingJoins.length = 0; }
function partyRoomName(code) {
  const raw = String(code || '');
  return raw.startsWith('p-') ? raw.slice(2) : raw;
}
export function syncRoomData(force = false) {
  if (!sdkGate) return false;
  const api = roomSdk();
  const game = api && api.game;
  if (!game || typeof game.updateRoom !== 'function') return false;
  const status = arena.status;
  const party = arena.party === true;
  const name = partyRoomName(arena.roomCode || ROOM_CODE);
  const shared = arena.inviteRoom || '';
  let roomId = 'arena-hub';
  let invite = {};
  let joinable = false;
  if (party) {
    // The room id is the plain room name used in links and invite params, so
    // the portal and the game always agree on which room this is.
    roomId = name || 'party';
    invite = { roomName: name };
    // A party room is open on the home screen, in the queue and on the results
    // screen (the lobby for the next round). It is closed during a match.
    joinable = status === 'hub' || status === 'queued' || status === 'results';
  } else if (shared) {
    // The public hub with a shared link: the room id is the shared name, so
    // the portal, the invite link and the friend who opens that link all name
    // the same room. The friend queues in the public hub, like this pilot.
    roomId = shared;
    invite = { roomName: shared, mode: 'hub' };
    // A friend who joins from the portal lands in the hub. The pilot is
    // joinable while the queue is open; in a match it is closed.
    joinable = status === 'queued';
  } else {
    // The public hub without a shared link.
    roomId = 'arena-hub';
    joinable = status === 'queued';
  }
  const key = JSON.stringify([roomId, joinable, invite]);
  // The gate was checked at the top: before the SDK starts nothing is sent,
  // and the UI sends the room again once it has.
  if (force !== true && key === lastRoomUpdate) return true;
  lastRoomUpdate = key;
  const update = { roomId, isJoinable: joinable };
  // inviteParams always go with the room id they belong to: the portal passes
  // them to the friend who joins, and an empty object clears old parameters.
  if (joinable || invite.roomName) update.inviteParams = invite;
  lastInviteRoom = roomId;
  try {
    sendRoomUpdate(game, update);
  } catch { /* the portal room data is optional */ return false; }
  return true;
}

// updateRoom on its own is plain SDK use. This thin wrapper does two things:
// it never throws, and when the lobby opens (isJoinable true) it also asks the
// SDK for the invite link of this room. The link is the portal's game link
// with the room parameters in it; COPY INVITE LINK copies the link the SDK
// gives back, so the friend who opens it joins through the portal.
function sendRoomUpdate(game, update) {
  let result = null;
  try { result = game.updateRoom(update); } catch { return; }
  if (result && typeof result.catch === 'function') result.catch(() => {});
  if (update.isJoinable === true) {
    const name = (update.inviteParams && update.inviteParams.roomName) || (!arena.party && arena.inviteRoom) || 'arena-hub';
    // The link carries the same parameters as the room data: the friend who
    // opens it reaches the same room (the hub or the party room).
    const params = { roomName: name };
    if (update.inviteParams && update.inviteParams.mode) params.mode = update.inviteParams.mode;
    else if (!arena.party) params.mode = 'hub';
    // Deprecated invite button: shown while the room is open for friends and
    // hidden when the room closes. It returns the same link as inviteLink.
    if (typeof game.showInviteButton === 'function') {
      try {
        const shown = game.showInviteButton(params);
        inviteButtonShown = true;
        if (shown && typeof shown.then === 'function') shown.then((value) => { if (value) sdkInviteLink = String(value || ''); }, () => {});
        else if (typeof shown === 'string' && shown) sdkInviteLink = shown;
      } catch { /* the deprecated button is optional */ }
    }
    if (typeof game.inviteLink === 'function') {
      try {
        const link = game.inviteLink(params);
        if (link && typeof link.then === 'function') link.then((value) => { sdkInviteLink = String(value || ''); }, () => {});
        else if (typeof link === 'string') sdkInviteLink = link;
      } catch { /* the SDK link is optional */ }
    }
  } else {
    hideInviteButton(game);
  }
}
let sdkInviteLink = '';
let inviteButtonShown = false;
function hideInviteButton(game) {
  if (!inviteButtonShown) return;
  inviteButtonShown = false;
  if (!game || typeof game.hideInviteButton !== 'function') return;
  try {
    const result = game.hideInviteButton();
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch { /* the deprecated button is optional */ }
}
export function portalInviteLink() { return sdkInviteLink; }

// First state for a freshly opened room: the room id is sent at once, so the
// portal knows the room while the pilot is still on the home screen.
function announceRoom(roomId) {
  if (!sdkGate) return;   // the SDK has not started: syncRoomData sends the room later
  const api = roomSdk();
  const game = api && api.game;
  if (!game || typeof game.updateRoom !== 'function') return;
  lastRoomUpdate = '';
  try {
    const result = game.updateRoom({ roomId: String(roomId || 'arena-hub').slice(0, 64) });
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch { /* optional */ }
}

// Leave the portal room for good (the player went back to the public hub).
export function leaveRoomData() {
  const api = roomSdk();
  lastRoomUpdate = '';
  lastInviteRoom = '';
  hideInviteButton(api && api.game);
  if (api && api.game && typeof api.game.leftRoom === 'function') {
    try { api.game.leftRoom(); } catch { /* optional */ }
  }
}

// --- internal state ----------------------------------------------------------
const listeners = new Set();
let emitTimer = 0;
let emitPending = false;
let clockTimer = 0;
let connected = false;
let connecting = false;
let callsignWanted = 'PILOT';
let planeIdWanted = 'skyhawk';
let ownAccountId = '';
let ownPilotCode = '';
// netId -> { accountId, handle, callsign, code, seenAt }
const pilots = new Map();
// netId -> { handle, callsign, accountId, mode, seenAt } for pilots in the queue
const readyMap = new Map();
let pendingStart = null;
let respawnTimer = 0;
let lastGunAt = 0;
let lastMissileAt = 0;
let lastHelloAt = 0;
let lastReadyAt = 0;
let lastFriendSyncAt = 0;
let friendRequestSentTo = '';
// Ids already counted, so a repeated a-down cannot score twice.
const seenDowns = new Set();
const seenHits = new Set();
// shooter id -> time of the last missile hit that counted, in this match.
const lastMissileHitAt = new Map();
let finishGuard = false;
let roomWanted = ROOM_CODE;
let chatAllowed = true;
let onPartyJoined = null;   // callback for a join from a CrazyGames invite
let lastRoomReport = '';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const text = (value, max) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);

function num(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function bridge() {
  try {
    return typeof window !== 'undefined' ? window.__openSky || null : null;
  } catch {
    return null;
  }
}

function randomHex(length = 6) {
  let out = '';
  while (out.length < length) out += Math.random().toString(16).slice(2);
  return out.slice(0, length);
}

function ownId() {
  return net.id || '';
}

function displayCallsign() {
  return text(callsignWanted, 20).toUpperCase() || 'PILOT';
}

// netRaw is the only way out. A broker that is closing must not break a match,
// so every failure is swallowed and reported as a false return.
function send(message, now = performance.now()) {
  try {
    if (typeof netRaw !== 'function') return false;
    const payload = Object.assign({}, message);
    if (ownAccountId) payload.a = ownAccountId;
    payload.c = displayCallsign();
    payload.ts = Math.round(now);
    return netRaw(payload);
  } catch {
    return false;
  }
}

function feed(entry) {
  const line = { text: text(entry, 96), at: Date.now() };
  if (!line.text) return;
  arena.feed.unshift(line);
  if (arena.feed.length > 6) arena.feed.length = 6;
  emit();
}

// The UI subscribes once and redraws from the live `arena` object.
export function onArenaUpdate(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  emitPending = true;
  if (emitTimer) return;
  emitTimer = setTimeout(() => {
    emitTimer = 0;
    emitPending = false;
    for (const fn of [...listeners]) {
      try { fn(arena); } catch { /* a broken listener must not stop the match */ }
    }
  }, EMIT_MS);
  try { syncRoomData(); } catch { /* optional */ }
}

function flushEmit() {
  emitPending = false;
  if (emitTimer) {
    clearTimeout(emitTimer);
    emitTimer = 0;
  }
  for (const fn of [...listeners]) {
    try { fn(arena); } catch { /* ignored */ }
  }
}

// --- accounts ----------------------------------------------------------------
function loadAccount() {
  let account = null;
  try { account = currentAccount() || ensureLocalPilot(); } catch { account = null; }
  ownAccountId = text(account && account.id, 24);
  try { ownPilotCode = text(accountCode(), 16); } catch { ownPilotCode = ''; }
  arena.me.handle = text(account && account.handle, 16) || 'pilot';
  if (account && account.callsign) {
    callsignWanted = text(account.callsign, 20).toUpperCase();
    // The cockpit and the room both read the engine pilot name, so the
    // account callsign becomes the name on the aircraft.
    const api = bridge();
    if (api && typeof api.setPilotName === 'function') {
      try { api.setPilotName(callsignWanted); } catch { /* the room still opens */ }
    }
  }
  arena.me.callsign = displayCallsign();
}

function accountIdOf(id) {
  const pilot = pilots.get(id);
  return pilot ? pilot.accountId : '';
}

function callsignOf(id) {
  const pilot = pilots.get(id);
  if (pilot && pilot.callsign) return pilot.callsign;
  const peer = net.peers.get(id);
  return peer ? text(peer.name, 20) : 'PILOT';
}

function noteFriendPresence(now) {
  if (now - lastFriendSyncAt < 1000) return;
  lastFriendSyncAt = now;
  let friends = [];
  try { friends = listFriends() || []; } catch { friends = []; }
  const online = new Set();
  for (const pilot of pilots.values()) {
    if (now - pilot.seenAt >= READY_TIMEOUT_MS) continue;
    if (pilot.accountId) online.add(pilot.accountId);
    if (pilot.code) online.add(pilot.code);
  }
  for (const friend of friends) {
    if (!friend) continue;
    // A friend saved from a pilot code has no account id yet, so the code is
    // the key then; either one identifies the same pilot on this side.
    const live = online.has(friend.id) || (friend.code && online.has(friend.code));
    const key = friend.id || friend.code;
    if (!key) continue;
    try { setFriendOnline(key, live); } catch { /* friend list is optional */ }
  }
}

// --- connection --------------------------------------------------------------
export async function connect({ callsign, planeId, room } = {}) {
  if (callsign) callsignWanted = text(callsign, 20).toUpperCase();
  if (room) roomWanted = roomCodeFromName(room) || ROOM_CODE;
  // The plane that will fly the match is the one in the hangar now, so the
  // other pilots see the right aircraft instead of always a trainer.
  const api = bridge();
  let currentPlane = '';
  try { currentPlane = api && typeof api.planeId === 'function' ? String(api.planeId() || '') : ''; } catch { currentPlane = ''; }
  if (currentPlane) planeIdWanted = currentPlane.slice(0, 16);
  else if (planeId) planeIdWanted = String(planeId).slice(0, 16);
  loadAccount();
  arena.me.callsign = displayCallsign();
  if (connected && net.code !== roomWanted) {
    // The pilot moved to another room (a party link, for example).
    connected = false;
    try { netDisconnect(); } catch { /* already closed */ }
    pilots.clear();
    readyMap.clear();
  }
  if (connected) {
    // A later call just renames the pilot, as the settings screen does.
    try { net.planeId = planeIdWanted; } catch { /* the next room join uses it */ }
    send({ t: 'a-hello', h: arena.me.handle, n: displayCallsign() });
    flushEmit();
    return true;
  }
  if (connecting) return false;
  connecting = true;
  arena.status = 'connecting';
  arena.error = '';
  emit();
  let ok = false;
  try {
    ok = await netConnect({
      kind: 'public',
      code: roomWanted,
      hash: '',
      name: displayCallsign(),
      planeId: planeIdWanted,
      capacity: ROOM_CAPACITY,
      handlers: {
        arena(message, senderId) { onArenaMessage(message, senderId); },
        peer(peer) { onPeer(peer); },
        gone(peer) { onGone(peer); },
        status() { onNetStatus(); },
        hello() { onHubHello(); }
      }
    });
  } catch {
    ok = false;
  }
  connecting = false;
  if (!ok) {
    arena.status = 'offline';
    arena.error = 'ARENA ROOM DID NOT OPEN';
    emit();
    return false;
  }
  connected = true;
  arena.me.id = ownId();
  arena.status = 'hub';
  arena.error = '';
  arena.roomCode = roomWanted;
  arena.party = roomWanted !== ROOM_CODE;
  lastRoomReport = '';
  if (arena.party) announceRoom(partyRoomName(roomWanted));
  else if (net.code !== ROOM_CODE) announceRoom(ROOM_CODE);
  installWeaponHook();
  startClock();
  hello(true);
  flushEmit();
  return true;
}

function installWeaponHook() {
  const api = bridge();
  if (!api || typeof api.setWeaponHook !== 'function') return;
  try { api.setWeaponHook((kind) => onLocalFire(kind)); } catch { /* the arena still plays */ }
  // The engine calls this when the aircraft itself crashes mid-match.
  window.__arenaCrash = onLocalCrash;
}

function startClock() {
  if (clockTimer) return;
  clockTimer = setInterval(() => {
    try { tick(performance.now()); } catch { /* never let a timer throw */ }
  }, 250);
}

function stopClock() {
  if (!clockTimer) return;
  clearInterval(clockTimer);
  clockTimer = 0;
}

export function disconnect() {
  stopClock();
  connected = false;
  connecting = false;
  clearTimeout(respawnTimer);
  respawnTimer = 0;
  clearTimeout(pendingStart?.timer);
  pendingStart = null;
  try { netDisconnect(); } catch { /* already closed */ }
  pilots.clear();
  readyMap.clear();
  seenDowns.clear();
  seenHits.clear();
  arena.status = 'offline';
  arena.netStatus = 'offline';
  arena.me.id = '';
  arena.me.ready = false;
  arena.roster = [];
  arena.queueCount = { '1v1': 0, '2v2': 0 };
  arena.match = null;
  arena.roomCode = ROOM_CODE;
  arena.party = false;
  emit();
}

// Switch to another room (a party from a CrazyGames invite). The hub is left and
// the queue, a running match or the room list are dropped with it.
export async function joinRoom(room, { callsign } = {}) {
  // room is a plain room name ("123"); the room code is made from it.
  const code = roomCodeFromName(room);
  roomWanted = code || ROOM_CODE;
  if (!code) { arena.inviteRoom = ''; lastRoomUpdate = ''; lastInviteRoom = ''; }
  stopClock();
  connected = false;
  connecting = false;
  clearTimeout(respawnTimer);
  respawnTimer = 0;
  clearTimeout(pendingStart?.timer);
  pendingStart = null;
  try { netDisconnect(); } catch { /* already closed */ }
  pilots.clear();
  readyMap.clear();
  seenDowns.clear();
  seenHits.clear();
  finishGuard = false;
  arena.match = null;
  arena.results = null;
  arena.me.ready = false;
  arena.roster = [];
  arena.queueCount = { '1v1': 0, '2v2': 0 };
  arena.status = 'connecting';
  arena.netStatus = 'connecting';
  arena.roomCode = roomWanted;
  arena.party = roomWanted !== ROOM_CODE;
  announceRoom(arena.party ? partyRoomName(roomWanted) : ROOM_CODE);
  emit();
  // roomWanted is already a full room code ("p-123"); pass no room so connect()
  // does not prefix it a second time.
  const ok = await connect({ callsign: callsign || arena.me.callsign, planeId: planeIdWanted });
  if (ok) { try { installWeaponHook(); } catch { /* optional */ } }
  syncRoomData();
  return ok;
}

export function currentRoom() {
  return { code: arena.roomCode || ROOM_CODE, party: arena.party === true };
}

// Back to the public hub after a party room: the pilot leaves the party and
// the hub opens again. The pilot is not in a hub queue, only in the hub.
export async function leaveParty({ callsign } = {}) {
  // The party is closed before the hub opens: the next room report closes
  // the party room, so a report from a timer cannot open it again.
  if (arena.party) { arena.party = false; arena.roomCode = ROOM_CODE; }
  // leftRoom tells the portal the pilot left the party room. The arena keeps
  // the same room object; the next updateRoom goes to the public hub.
  const api = roomSdk();
  hideInviteButton(api && api.game);
  if (api && api.game && typeof api.game.leftRoom === 'function') {
    try { api.game.leftRoom(); } catch { /* optional */ }
  }
  // The hub is a different room: forget the party cache so the hub state is sent.
  lastRoomUpdate = '';
  lastInviteRoom = '';
  const ok = await joinRoom('', { callsign });   // an empty name means the hub room
  // Tell the portal about the hub room right away; the party room is gone.
  syncRoomData();
  return ok;
}

// A hub pilot shared a link; the portal gets this room id while queueing, so a
// friend who joins from the portal lands in the same public room.
export function setInviteRoom(name) {
  const clean = String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18);
  arena.inviteRoom = clean;
  if (!arena.party && clean) announceRoom(clean);
  syncRoomData();
}

// The pilots still in this room (the whole party in a party room), so the
// results screen can say who stays for the next round.
export function partyMembers() {
  const now = performance.now();
  const rows = [];
  for (const [id, pilot] of pilots) {
    if (now - pilot.seenAt >= READY_TIMEOUT_MS) continue;
    if (id === ownId()) continue;
    rows.push({ id, callsign: pilot.callsign || callsignOf(id) });
  }
  return rows;
}

function onNetStatus() {
  arena.netStatus = net.status;
  if (net.status === 'online' && (arena.status === 'offline' || arena.status === 'connecting')) {
    arena.status = 'hub';
    hello(true);
  }
  if (net.status === 'error' && !net.peers.size) arena.error = net.error || 'ROOM ERROR';
  emit();
}

function onHubHello() {
  arena.me.id = ownId();
  hello(true);
  emit();
}

function hello(force = false) {
  const now = performance.now();
  if (!force && now - lastHelloAt < HELLO_MS) return;
  lastHelloAt = now;
  send({ t: 'a-hello', h: arena.me.handle, n: displayCallsign(), code: ownPilotCode }, now);
}

function onPeer(peer) {
  if (!peer || !peer.id) return;
  const known = pilots.get(peer.id) || { accountId: '', handle: '', callsign: '', code: '', seenAt: 0 };
  known.callsign = text(peer.name, 20) || known.callsign;
  known.seenAt = performance.now();
  pilots.set(peer.id, known);
  noteFriendPresence(performance.now());
  updateRosterFromPeers();
  emit();
}

function onGone(peer) {
  if (!peer || !peer.id) return;
  pilots.delete(peer.id);
  readyMap.delete(peer.id);
  if (arena.match) {
    const member = arena.match.rosterIds.includes(peer.id);
    if (member && arena.status === 'live') {
      feed(callsignOf(peer.id) + ' LEFT THE MATCH');
      forfeitIfTeamEmpty(peer.id);
    }
  }
  refreshRoster();
  emit();
}

// --- queue -------------------------------------------------------------------
export function queue(mode) {
  const clean = mode === '2v2' ? '2v2' : '1v1';
  // A free flight in between moves the shared connection to its own room. The
  // queue must live in the arena room to be heard, so rejoin it first.
  if (connected && net.code !== roomWanted) {
    connected = false;
    try { netDisconnect(); } catch { /* already closed */ }
  }
  if (!connected) {
    arena.mode = clean;
    arena.error = '';
    emit();
    connect({ callsign: arena.me.callsign, planeId: planeIdWanted }).then((ok) => {
      if (ok) queue(clean);
      else {
        arena.status = 'offline';
        arena.error = 'ARENA ROOM DID NOT OPEN';
        emit();
      }
    });
    return true;
  }
  arena.mode = clean;
  arena.me.mode = clean;
  arena.match = null;
  arena.results = null;
  arena.error = '';
  arena.me.ready = true;
  arena.me.kills = 0;
  arena.me.deaths = 0;
  arena.me.alive = true;
  arena.me.shield = MAX_SHIELD;
  arena.me.team = 0;
  seenDowns.clear();
  seenHits.clear();
  finishGuard = false;
  arena.status = connected ? 'queued' : 'offline';
  if (!connected) {
    arena.error = 'NOT IN THE ARENA ROOM';
    emit();
    return false;
  }
  // Announce at once; the 250 ms clock repeats it, so a lost packet costs 800 ms.
  readyMap.set(ownId(), {
    handle: arena.me.handle,
    callsign: displayCallsign(),
    accountId: ownAccountId,
    mode: clean,
    seenAt: performance.now()
  });
  publishReady(true);
  send({ t: 'a-ready', mode: clean });
  feed('SEARCHING FOR A ' + (clean === '1v1' ? '1 V 1' : '2 V 2') + ' MATCH');
  tryStartMatch(clean);
  flushEmit();
  return true;
}

export function leaveQueue() {
  if (arena.status !== 'queued') {
    arena.me.ready = false;
    // A party on the results screen also went back to the home screen: the
    // portal room closes with it (the pilot is in the hub, not in the party).
    if (arena.party && arena.status === 'results') { arena.status = connected ? 'hub' : 'offline'; flushEmit(); }
    return;
  }
  arena.me.ready = false;
  readyMap.delete(ownId());
  arena.status = connected ? 'hub' : 'offline';
  feed('LEFT THE QUEUE');
  flushEmit();
}

function publishReady(force = false) {
  if (!arena.me.ready || arena.status !== 'queued') return;
  const now = performance.now();
  if (!force && now - lastReadyAt < READY_MS) return;
  lastReadyAt = now;
  readyMap.set(ownId(), {
    handle: arena.me.handle,
    callsign: displayCallsign(),
    accountId: ownAccountId,
    mode: arena.me.mode,
    seenAt: now
  });
  send({ t: 'a-ready', mode: arena.me.mode }, now);
}

// --- lobby messages ----------------------------------------------------------
function onArenaMessage(data, senderId) {
  try {
    if (!data || typeof data !== 'object') return;
    const type = String(data.t || '');
    if (!type.startsWith('a-')) return;
    const from = text(senderId || data.i, 16);
    if (!from || from === ownId()) return;
    const now = performance.now();
    notePilot(from, data, now);
    switch (type) {
      case 'a-hello': onHelloMessage(from, data, now); break;
      case 'a-ready': onReadyMessage(from, data, now); break;
      case 'a-start': onStartMessage(from, data, now); break;
      case 'a-ack': onAckMessage(from, data); break;
      case 'a-cancel': onCancelMessage(from, data); break;
      case 'a-hit': onHitMessage(from, data, now); break;
      case 'a-down': onDownMessage(from, data, now); break;
      case 'a-end': onEndMessage(from, data); break;
      case 'a-leave': onLeaveMessage(from, data); break;
      case 'a-invite': onInviteMessage(from, data); break;
      case 'a-friend': onFriendMessage(from, data); break;
      case 'a-chat': onChatMessage(from, data); break;
      default: break;
    }
  } catch {
    // A hostile or corrupt message must never break the frame.
  }
}

function notePilot(id, data, now) {
  const known = pilots.get(id) || { accountId: '', handle: '', callsign: '', code: '', seenAt: 0 };
  known.accountId = text(data.a, 24) || known.accountId;
  known.handle = text(data.h, 16) || known.handle;
  known.callsign = text(data.c, 20) || known.callsign;
  known.code = text(data.code, 16) || known.code;
  known.seenAt = now;
  pilots.set(id, known);
  noteFriendPresence(now);
}

function onHelloMessage(id, data, now) {
  const pilot = pilots.get(id);
  if (pilot && pilot.callsign) {
    const peer = net.peers.get(id);
    if (peer && peer.name !== pilot.callsign) peer.name = pilot.callsign;
  }
  // Answer a new pilot so their map of the room fills in quickly.
  if (now - (pilots.get(id)?.greetedAt || 0) > HELLO_MS) {
    const entry = pilots.get(id);
    if (entry) entry.greetedAt = now;
    hello(true);
  }
  emit();
}

function onReadyMessage(id, data, now) {
  const mode = data.mode === '2v2' ? '2v2' : '1v1';
  readyMap.set(id, {
    handle: text(data.h, 16) || (pilots.get(id)?.handle || ''),
    callsign: text(data.c, 20) || callsignOf(id),
    accountId: text(data.a, 24) || accountIdOf(id),
    mode,
    seenAt: now
  });
  countQueue();
  emit();
}

function onAckMessage(id, data) {
  if (!pendingStart) return;
  if (text(data.m, 12) !== pendingStart.matchId) return;
  if (!pendingStart.roster.includes(id)) return;
  pendingStart.acks.add(id);
  // Every room member confirmed, so the host can start its own flight too.
  if (pendingStart.acks.size >= pendingStart.roster.length) {
    const confirmed = pendingStart;
    pendingStart = null;
    clearTimeout(confirmed.timer);
    if (confirmed.roster.includes(ownId()) && arena.status !== 'live' && arena.status !== 'results') {
      beginMatch({
        id: confirmed.matchId,
        mode: confirmed.mode,
        roster: confirmed.roster.slice(),
        host: ownId(),
        team: confirmed.roster.indexOf(ownId()) % 2,
        spawnIndex: clamp(confirmed.roster.indexOf(ownId()), 0, 3)
      });
    }
  }
}

function onCancelMessage(id, data) {
  if (!pendingStart) return;
  if (text(data.m, 12) !== pendingStart.matchId) return;
  if (pendingStart.roster.includes(ownId()) && arena.status === 'queued') {
    pendingStart = null;
    feed('A MATCH START WAS CANCELLED');
    emit();
  }
}

function onStartMessage(id, data) {
  const matchId = text(data.m, 12);
  if (!matchId) return;
  const roster = Array.isArray(data.roster) ? data.roster.map((entry) => text(entry, 16)).filter(Boolean) : [];
  if (!roster.includes(ownId())) return;
  if (arena.status === 'live' && arena.match && arena.match.id === matchId) {
    // A repeated start for the match already running; confirm again.
    send({ t: 'a-ack', m: matchId });
    return;
  }
  if (arena.status === 'live' || arena.status === 'results') return;
  const teamTable = data.teams && typeof data.teams === 'object' ? data.teams : {};
  const spawnTable = data.spawn && typeof data.spawn === 'object' ? data.spawn : {};
  beginMatch({
    id: matchId,
    mode: data.mode === '2v2' ? '2v2' : '1v1',
    roster,
    host: text(data.host, 16) || id,
    team: Number(teamTable[ownId()]) === 1 ? 1 : 0,
    spawnIndex: clamp(Math.round(num(Number(spawnTable[ownId()]), roster.indexOf(ownId()))), 0, 3)
  });
}

function beginMatch({ id, mode, roster, host, team, spawnIndex }) {
  clearTimeout(pendingStart?.timer);
  pendingStart = null;
  lastMissileHitAt.clear();
  const teamSize = mode === '2v2' ? 2 : 1;
  arena.mode = mode;
  arena.status = 'live';
  arena.error = '';
  arena.me.ready = false;
  arena.me.mode = mode;
  arena.me.team = team;
  arena.me.shield = MAX_SHIELD;
  arena.me.kills = 0;
  arena.me.deaths = 0;
  arena.me.alive = true;
  seenDowns.clear();
  seenHits.clear();
  finishGuard = false;
  readyMap.delete(ownId());
  const now = performance.now();
  const scores = [0, 0];
  arena.match = {
    id,
    mode,
    myTeam: team,
    // `team` and `score` are the short names the HUD reads; they point at the
    // same values as myTeam and scores.
    team,
    teamSize,
    host,
    rosterIds: roster.slice(0, teamSize * 2),
    scores,
    score: scores,
    teamNames: ['ALPHA', 'BRAVO'],
    durationMs: MATCH_MS,
    startedAt: now,
    endsAt: now + MATCH_MS,
    timeLeft: MATCH_MS,
    killTarget: KILL_TARGET,
    winner: null
  };
  refreshRoster(roster, {
    teamTable: null,
    fallbackTeam: team
  });
  // Teams come from the start message order: 0,2 to ALPHA and 1,3 to BRAVO.
  arena.match.rosterIds.forEach((memberId, index) => {
    const entry = arena.roster.find((row) => row.id === memberId);
    if (entry) entry.team = index % 2;
  });
  arena.me.team = arena.roster.find((row) => row.isMe)?.team ?? team;
  arena.match.myTeam = arena.me.team;

  const api = bridge();
  // The 3D world can still be finalising when the start arrives (a slow phone,
  // a cold cache). Retry for a few seconds instead of dropping the match.
  const tryStart = (attempt) => {
    let started = false;
    if (api && typeof api.startArena === 'function') {
      try {
        started = api.startArena({ mode, team: arena.me.team, spawnIndex }) !== false;
      } catch {
        started = false;
      }
    }
    if (started) {
      send({ t: 'a-ack', m: id });
      feed((mode === '1v1' ? '1 V 1 STARTED' : '2 V 2 STARTED') + ' · FIRST TO ' + KILL_TARGET + ' KILLS');
      flushEmit();
      return;
    }
    if (attempt < 12) {
      setTimeout(() => {
        if (arena.status !== 'live' || !arena.match || arena.match.id !== id) return;
        tryStart(attempt + 1);
      }, 500);
      return;
    }
    arena.status = 'hub';
    arena.match = null;
    arena.error = 'FLIGHT NOT READY';
    send({ t: 'a-leave', m: id });
    feed('COULD NOT START THE FLIGHT');
    flushEmit();
  };
  tryStart(0);
}

function refreshRoster(onlyIds = null, options = {}) {
  const ids = onlyIds || (arena.match ? arena.match.rosterIds : []);
  const teamOf = (memberId, index) => {
    const row = arena.roster.find((entry) => entry.id === memberId);
    if (row) return row.team;
    return index % 2;
  };
  arena.roster = ids.map((memberId, index) => {
    const previous = arena.roster.find((entry) => entry.id === memberId);
    const pilot = pilots.get(memberId);
    const isMe = memberId === ownId();
    return {
      id: memberId,
      accountId: pilot ? pilot.accountId : '',
      handle: pilot ? pilot.handle : '',
      callsign: isMe ? displayCallsign() : callsignOf(memberId),
      team: previous ? previous.team : teamOf(memberId, index),
      ready: !!readyMap.get(memberId),
      mode: arena.match ? arena.match.mode : arena.mode,
      shield: isMe ? arena.me.shield : (previous ? previous.shield : MAX_SHIELD),
      kills: isMe ? arena.me.kills : (previous ? previous.kills : 0),
      deaths: isMe ? arena.me.deaths : (previous ? previous.deaths : 0),
      alive: isMe ? arena.me.alive : (previous ? previous.alive : true),
      isMe
    };
  });
  if (options.fallbackTeam != null && !arena.match) {
    for (const row of arena.roster) row.team = row.isMe ? options.fallbackTeam : row.team;
  }
}

function updateRosterFromPeers() {
  if (!arena.match) {
    // In the hub the "roster" is the queue board plus the room.
    refreshQueueBoard();
    return;
  }
  for (const row of arena.roster) {
    if (row.isMe) continue;
    if (row.callsign === 'PILOT') row.callsign = callsignOf(row.id);
  }
}

function refreshQueueBoard() {
  const ids = [...readyMap.keys()];
  arena.roster = ids.map((memberId) => ({
    id: memberId,
    accountId: accountIdOf(memberId),
    handle: pilots.get(memberId)?.handle || '',
    callsign: callsignOf(memberId),
    team: 0,
    ready: true,
    mode: readyMap.get(memberId)?.mode || arena.mode,
    shield: MAX_SHIELD,
    kills: 0,
    deaths: 0,
    alive: true,
    isMe: memberId === ownId()
  }));
}

function countQueue() {
  const counts = { '1v1': 0, '2v2': 0 };
  for (const entry of readyMap.values()) {
    if (entry.mode === '2v2') counts['2v2']++;
    else counts['1v1']++;
  }
  arena.queueCount = counts;
}

// --- host ---------------------------------------------------------------------
function readyIdsFor(mode, now) {
  const ids = [];
  for (const [id, entry] of readyMap) {
    if (entry.mode !== mode) continue;
    if (now - entry.seenAt > READY_TIMEOUT_MS) continue;
    if (arena.status === 'live' && id === ownId()) continue;
    ids.push(id);
  }
  return ids.sort();
}

function tryStartMatch(mode) {
  if (!connected) return;
  if (arena.status !== 'queued' && arena.status !== 'hub') return;
  if (arena.match) return;
  if (pendingStart) return;
  const now = performance.now();
  const ids = readyIdsFor(mode, now);
  const needed = mode === '2v2' ? 4 : 2;
  if (ids.length < needed) return;
  // Deterministic host: the lowest session id in this mode's queue.
  if (ids[0] !== ownId()) return;
  const roster = ids.slice(0, needed);
  const teams = {};
  const spawn = {};
  roster.forEach((memberId, index) => {
    teams[memberId] = index % 2;
    spawn[memberId] = index;
  });
  const matchId = randomHex(6);
  const message = { t: 'a-start', m: matchId, mode, roster, teams, spawn, host: ownId() };
  pendingStart = {
    matchId,
    roster,
    acks: new Set([ownId()]),
    timer: 0,
    repeats: 0,
    mode
  };
  // The repeats are keyed on the match, not on pendingStart: the host starts its
  // own flight below, and beginMatch() clears pendingStart. A guest who is still
  // loading the world must keep hearing the start either way.
  let bursts = 0;
  const sendStart = () => {
    if (arena.match && arena.match.id !== matchId) return;
    send(message);
    bursts++;
    if (bursts < START_REPEATS) setTimeout(sendStart, START_REPEAT_MS);
  };
  sendStart();
  pendingStart.timer = setTimeout(() => {
    if (!pendingStart || pendingStart.matchId !== matchId) return;
    const missing = pendingStart.roster.filter((memberId) => !pendingStart.acks.has(memberId));
    pendingStart = null;
    if (missing.length) {
      send({ t: 'a-cancel', m: matchId });
      feed('A PILOT DID NOT ANSWER · MATCH CANCELLED');
      emit();
    }
  }, ACK_TIMEOUT_MS);
  // The host never receives its own publish, so it starts itself here. Without
  // this the host stayed in the queue while the guest flew the match alone.
  beginMatch({ id: matchId, mode, roster, host: ownId(), team: teams[ownId()], spawnIndex: spawn[ownId()] });
  emit();
}

// --- combat ------------------------------------------------------------------
export function onLocalFire(kind) {
  if (arena.status !== 'live' || !arena.match || !arena.me.alive) return;
  const api = bridge();
  if (!api || typeof api.pose !== 'function') return;
  let pose = null;
  try { pose = api.pose(); } catch { pose = null; }
  if (!pose || pose.alive === false) return;
  const now = performance.now();
  const gun = kind !== 'missile';
  if (gun) {
    if (now - lastGunAt < GUN_COOLDOWN_MS) return;
    lastGunAt = now;
  } else {
    if (now - lastMissileAt < MISSILE_COOLDOWN_MS) return;
    lastMissileAt = now;
  }
  const hit = nearestTargetInCone(pose, gun);
  if (!hit) return;
  const rid = randomHex(8);
  send({ t: 'a-hit', m: arena.match.id, to: hit.id, k: gun ? 'gun' : 'missile', rid });
  feed((gun ? 'GUNS ON ' : 'MISSILE ON ') + callsignOf(hit.id));
}

// A short cone around the nose is the whole hit test: at 700 m a 4.5 degree
// cone is a 55 m circle, which is wider than an aircraft and fair at 12 Hz.
function nearestTargetInCone(pose, gun) {
  if (!arena.match) return null;
  const range = gun ? GUN_RANGE : MISSILE_RANGE;
  const minDot = gun ? GUN_CONE : MISSILE_CONE;
  const pitch = clamp(num(pose.pitch), -1.4, 1.4);
  const heading = num(pose.heading);
  const cosPitch = Math.cos(pitch);
  const forward = {
    x: Math.sin(heading) * cosPitch,
    y: Math.sin(pitch),
    z: Math.cos(heading) * cosPitch
  };
  let best = null;
  for (const memberId of arena.match.rosterIds) {
    if (memberId === ownId()) continue;
    const row = arena.roster.find((entry) => entry.id === memberId);
    if (row && row.team === arena.me.team) continue;
    const peer = net.peers.get(memberId);
    if (!peer || peer.walking) continue;
    const dx = peer.x - num(pose.x);
    const dy = peer.y - num(pose.y);
    const dz = peer.z - num(pose.z);
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (distance < 1 || distance > range) continue;
    const dot = (dx * forward.x + dy * forward.y + dz * forward.z) / distance;
    if (dot < minDot) continue;
    if (!best || distance < best.distance) best = { id: memberId, distance };
  }
  return best;
}

function onHitMessage(from, data, now) {
  if (!arena.match || arena.status !== 'live') return;
  if (text(data.m, 12) !== arena.match.id) return;
  if (text(data.to, 16) !== ownId()) return;
  if (!arena.me.alive) return;
  const rid = text(data.rid, 12);
  if (rid) {
    if (seenHits.has(rid)) return;
    seenHits.add(rid);
    if (seenHits.size > 400) seenHits.clear();
  }
  const shooter = arena.roster.find((row) => row.id === from);
  if (!shooter) return; // only pilots in this match may report a hit
  if (shooter.team === arena.me.team) return; // no friendly fire
  const kind = text(data.k, 10) === 'missile' ? 'missile' : 'gun';
  if (kind === 'missile') {
    const last = lastMissileHitAt.get(from) || 0;
    if (now - last < MISSILE_GAP_MS) return;
    lastMissileHitAt.set(from, now);
  }
  const damage = kind === 'missile' ? MISSILE_DAMAGE : GUN_DAMAGE;
  arena.me.shield = clamp(arena.me.shield - damage, 0, MAX_SHIELD);
  const row = arena.roster.find((entry) => entry.isMe);
  if (row) row.shield = arena.me.shield;
  if (arena.me.shield <= 0) {
    die(from);
  } else {
    feed((kind === 'missile' ? 'MISSILE' : 'GUN') + ' HIT FROM ' + callsignOf(from) + ' · SHIELD ' + Math.round(arena.me.shield));
  }
  emit();
}

function die(byId) {
  if (!arena.match || !arena.me.alive) return;
  arena.me.alive = false;
  arena.me.shield = 0;
  arena.me.deaths++;
  const row = arena.roster.find((entry) => entry.isMe);
  if (row) {
    row.alive = false;
    row.shield = 0;
    row.deaths = arena.me.deaths;
  }
  send({ t: 'a-down', m: arena.match.id, who: ownId(), by: text(byId, 16) });
  feed('SHOT DOWN BY ' + callsignOf(byId) + ' · RESPAWN IN 3 S');
  clearTimeout(respawnTimer);
  respawnTimer = setTimeout(respawnAfterDeath, DEATH_RESPAWN_MS);
  emit();
}

// The 3D aircraft can also end up in the sea or on the ground without any pilot
// shooting it. The game reports that crash through window.__arenaCrash, and the
// arena counts it as a death with no killer, so the scoreboard stays honest and
// the pilot still respawns.
export function onLocalCrash() {
  if (arena.status !== 'live' || !arena.match || !arena.me.alive) return;
  arena.me.alive = false;
  arena.me.shield = 0;
  arena.me.deaths++;
  const row = arena.roster.find((entry) => entry.isMe);
  if (row) {
    row.alive = false;
    row.shield = 0;
    row.deaths = arena.me.deaths;
  }
  send({ t: 'a-down', m: arena.match.id, who: ownId(), by: '' });
  feed('CRASHED · RESPAWN IN 3 S');
  clearTimeout(respawnTimer);
  respawnTimer = setTimeout(respawnAfterDeath, DEATH_RESPAWN_MS);
  emit();
}

function respawnAfterDeath() {
  respawnTimer = 0;
  if (!arena.match || arena.status !== 'live') return;
  const api = bridge();
  if (api && typeof api.arenaRespawn === 'function') {
    try { api.arenaRespawn(); } catch { /* the next death retries */ }
  }
  arena.me.shield = MAX_SHIELD;
  arena.me.alive = true;
  const row = arena.roster.find((entry) => entry.isMe);
  if (row) {
    row.alive = true;
    row.shield = MAX_SHIELD;
  }
  feed('BACK IN THE FIGHT · SHIELD RESTORED');
  emit();
}

function onDownMessage(from, data, now) {
  if (!arena.match || arena.status !== 'live') return;
  if (text(data.m, 12) !== arena.match.id) return;
  const who = text(data.who, 16) || from;
  if (who !== from) return; // a pilot may only report its own death
  const killer = text(data.by, 16);
  const key = arena.match.id + ':' + who;
  if (seenDowns.has(key)) return;
  seenDowns.add(key);
  const victim = arena.roster.find((row) => row.id === who);
  if (victim) {
    victim.deaths++;
    victim.alive = false;
  }
  const shooter = arena.roster.find((row) => row.id === killer);
  if (shooter && (!victim || shooter.team !== victim.team)) {
    shooter.kills++;
    arena.match.scores[shooter.team]++;
    feed(callsignOf(killer) + ' DOWNED ' + callsignOf(who));
  } else {
    feed(callsignOf(who) + ' WENT DOWN');
  }
  arena.me.kills = arena.roster.find((row) => row.isMe)?.kills ?? arena.me.kills;
  checkEnd();
  emit();
}

function onEndMessage(from, data) {
  if (!arena.match || arena.status !== 'live') return;
  if (text(data.m, 12) !== arena.match.id) return;
  // A draw is sent as null; Number(null) would read as team 0, so check first.
  const raw = data.winner;
  const winner = raw === null || raw === undefined ? null : Number(raw);
  if (winner !== null && winner !== 0 && winner !== 1) return;
  if (arena.match.winner != null) return;
  finishMatch({ winner, reason: data.reason === 'time' ? 'time' : 'kills' });
}

function onLeaveMessage(from, data) {
  if (!arena.match) return;
  if (text(data.m, 12) !== arena.match.id) return;
  if (!arena.match.rosterIds.includes(from)) return;
  feed(callsignOf(from) + ' LEFT THE MATCH');
  if (arena.status === 'live') forfeitIfTeamEmpty(from);
  emit();
}

// When an opponent leaves a live match and no pilot of that team is still in
// the air, the match is over: this pilot's team wins by forfeit. Without this
// the other pilot flies on alone until the clock runs out.
function forfeitIfTeamEmpty(leftId) {
  if (!arena.match || arena.status !== 'live' || finishGuard) return;
  const row = arena.roster.find((entry) => entry.id === leftId);
  if (row) row.alive = false;
  if (!row || row.team === arena.me.team) return;
  const teamStillFlying = arena.roster.some((entry) =>
    !entry.isMe && entry.team === row.team && entry.alive && arena.match.rosterIds.includes(entry.id));
  if (!teamStillFlying) finishMatch({ winner: arena.me.team, reason: 'forfeit' });
}

function checkEnd() {
  if (!arena.match || arena.status !== 'live' || finishGuard) return;
  const now = performance.now();
  const [a, b] = arena.match.scores;
  if (a >= KILL_TARGET || b >= KILL_TARGET) {
    finishMatch({ winner: a >= KILL_TARGET ? 0 : 1, reason: 'kills' });
    return;
  }
  if (now >= arena.match.endsAt) finishMatch({ reason: 'time' });
  else arena.match.timeLeft = Math.max(0, arena.match.endsAt - now);
}

function finishMatch({ winner = null, reason = 'time' } = {}) {
  if (!arena.match || finishGuard) return;
  finishGuard = true;
  const match = arena.match;
  const [a, b] = match.scores;
  let resolved = winner;
  if (resolved == null) resolved = a === b ? null : (a > b ? 0 : 1);
  match.winner = resolved;
  match.timeLeft = Math.max(0, match.endsAt - performance.now());
  const win = resolved != null && resolved === arena.me.team;
  let xpGain = win ? XP_WIN : XP_LOSS;
  let credits = win ? CREDIT_WIN : CREDIT_LOSS;
  try {
    const paid = recordMatch?.({ mode: match.mode, win, kills: arena.me.kills, deaths: arena.me.deaths });
    if (paid && Number.isFinite(paid.xpGain)) xpGain = paid.xpGain;
    if (paid && Number.isFinite(paid.credits)) credits = paid.credits;
  } catch { /* the match still ends without saved stats */ }
  // Match pay also goes into the hangar wallet, so arena wins buy aircraft.
  if (credits > 0) {
    const api = bridge();
    if (api && typeof api.addCredits === 'function') {
      try { api.addCredits(credits); } catch { /* the result card still shows it */ }
    }
  }
  arena.status = 'results';
  // The match is over: the roster now shows the results card, not the flight.
  arena.match = null;
  arena.results = {
    win,
    mode: match.mode,
    scores: [a, b],
    kills: arena.me.kills,
    deaths: arena.me.deaths,
    xpGain,
    credits,
    reason
  };
  clearTimeout(respawnTimer);
  respawnTimer = 0;
  send({ t: 'a-end', m: match.id, winner: resolved, reason });
  feed(win ? 'VICTORY · ' + a + ' — ' + b : (resolved == null ? 'DRAW · ' + a + ' — ' + b : 'DEFEAT · ' + a + ' — ' + b));
  // The cockpit HUD covers the results card; step out of the aircraft first.
  // The results screen is a lobby again: in a party the room opens for new
  // players, so friends can join for the next round.
  setTimeout(() => {
    const api = bridge();
    if (api && typeof api.arenaEnd === 'function') {
      try { api.arenaEnd(); } catch { /* the UI still shows the result */ }
    }
    if (arena.party) { emit(); try { syncRoomData(); } catch { /* optional */ } }
  }, 1200);
  flushEmit();
}

export function leaveMatch() {
  if (!arena.match) {
    leaveQueue();
    return;
  }
  const match = arena.match;
  send({ t: 'a-leave', m: match.id });
  if (arena.status === 'live' && !finishGuard) {
    finishMatch({ winner: arena.me.team === 0 ? 1 : 0, reason: 'forfeit' });
  } else {
    arena.match = null;
    arena.status = 'hub';
    emit();
    flushEmit();
  }
}

// --- social ------------------------------------------------------------------
export function sendChat(value) {
  const body = text(value, 90);
  if (!body) return;
  if (!chatAllowed) { feed('CHAT IS OFF IN THIS ROOM'); return; }
  send({ t: 'a-chat', text: body });
  feed(displayCallsign() + ': ' + body);
}

// CrazyGames can switch chat off for a player (the disableChat setting).
export function setChatAllowed(allowed) {
  chatAllowed = allowed !== false;
}

export function chatIsAllowed() {
  return chatAllowed;
}

function onChatMessage(from, data) {
  if (!chatAllowed) return;
  const body = text(data.text, 90);
  if (!body) return;
  feed(callsignOf(from) + ': ' + body);
}

export function sendFriendRequest(value) {
  const target = text(value, 24).toUpperCase();
  if (!target) return false;
  friendRequestSentTo = target;
  send({ t: 'a-friend', kind: 'add', code: ownPilotCode, target });
  feed('FRIEND REQUEST SENT TO ' + target);
  return true;
}

export function acceptFriendRequest(accountId) {
  const id = text(accountId, 24);
  if (!id) return false;
  try { acceptFriend(id); } catch { /* stored anyway */ }
  send({ t: 'a-friend', kind: 'accept', to: id, code: ownPilotCode, handle: arena.me.handle });
  feed('FRIEND ADDED');
  return true;
}

export function inviteFriend(accountId) {
  const id = text(accountId, 24);
  if (!id) return false;
  send({ t: 'a-invite', mode: arena.mode, to: id });
  return true;
}

// The results screen hands control back here, so the next queue starts clean.
export function dismissResults() {
  arena.results = null;
  arena.match = null;
  arena.roster = [];
  finishGuard = false;
  seenDowns.clear();
  seenHits.clear();
  arena.status = connected ? 'hub' : 'offline';
  arena.me.ready = false;
  flushEmit();
}

function onFriendMessage(from, data) {
  const kind = text(data.kind, 10);
  const otherId = text(data.a, 24);
  const target = text(data.target, 24).toUpperCase();
  const code = text(data.code, 16).toUpperCase();
  if (kind === 'add') {
    // A request addressed to this pilot code only: every other pilot in the
    // room ignores it.
    if (target && target !== ownPilotCode) return;
    let recorded = false;
    try {
      const result = receiveFriendRequest({
        id: otherId,
        code,
        callsign: text(data.c, 20)
      });
      recorded = !!(result && result.ok);
    } catch {
      recorded = false;
    }
    if (!recorded) return;
    // Answer every request so the sender's list flips to "friend" as well.
    send({ t: 'a-friend', kind: 'accept', to: otherId, code: ownPilotCode, handle: arena.me.handle });
    feed(callsignOf(from) + ' IS NOW ON YOUR FRIEND LIST');
  } else if (kind === 'accept') {
    // The target may be this pilot's account id or pilot code: a request added
    // by code is answered with the code, not the id.
    const to = text(data.to, 24);
    if (to && to !== ownAccountId && to !== ownPilotCode) return;
    const senderPilot = pilots.get(from);
    try {
      confirmFriend({
        id: otherId,
        handle: senderPilot?.handle || text(data.handle, 16),
        callsign: text(data.c, 20) || callsignOf(from),
        code
      });
    } catch { /* local list is optional */ }
    feed(callsignOf(from) + ' ACCEPTED YOUR FRIEND REQUEST');
  }
  emit();
}

function onInviteMessage(from, data) {
  const to = text(data.to, 24);
  if (to && to !== ownAccountId && to !== ownPilotCode) return;
  const mode = data.mode === '2v2' ? '2v2' : '1v1';
  feed(callsignOf(from) + ' INVITED YOU TO A ' + (mode === '1v1' ? '1 V 1' : '2 V 2'));
  arena.mode = mode;
  emit();
}

// --- clock -------------------------------------------------------------------
export function tick(now = performance.now()) {
  if (!connected) return;
  // Presence. A hello every two seconds keeps the map of the room current and
  // tells friends this pilot is online.
  hello(false);
  publishReady(false);
  for (const [id, entry] of pilots) {
    if (now - entry.seenAt > READY_TIMEOUT_MS * 2) pilots.delete(id);
  }
  for (const [id, entry] of readyMap) {
    if (now - entry.seenAt > READY_TIMEOUT_MS) readyMap.delete(id);
  }
  countQueue();
  if (arena.status === 'queued' || arena.status === 'hub') {
    tryStartMatch(arena.me.ready ? arena.me.mode : arena.mode);
    if (arena.status === 'queued') refreshQueueBoard();
  }
  if (arena.match && arena.status === 'live') {
    arena.match.timeLeft = Math.max(0, arena.match.endsAt - now);
    for (const row of arena.roster) {
      if (!row.isMe) row.callsign = callsignOf(row.id) || row.callsign;
    }
    checkEnd();
  }
  if (emitPending) emit();
}

// --- party rooms from CrazyGames links ----------------------------------------
// The link opened for a friend carries the room name. The arena joins that room
// at once, in the queue, so the host's party list shows the new pilot.
let partyIntent = null;     // { room, mode } waiting for the connection
let partyJoinHandler = null;

export function setPartyJoinHandler(fn) {
  partyJoinHandler = typeof fn === 'function' ? fn : null;
}

export function partyIntentPending() {
  return partyIntent;
}

// Join a party room from an invite link or a CrazyGames join request.
export async function joinParty(room, { mode, callsign } = {}) {
  const code = roomCodeFromName(room);
  if (!code) return false;
  const cleanMode = mode === '2v2' ? '2v2' : '1v1';
  partyIntent = { room: code, mode: cleanMode };
  const ok = await joinRoom(room, { callsign });
  partyIntent = null;
  if (!ok) {
    // A link opened while the network is down: nothing else to try.
    if (arena.status === 'offline' || arena.netStatus === 'error') return false;
    // The room is still opening. When the broker answers, the queue starts on
    // its own, so hosts and guests who opened the same room come together.
    const started = queue(cleanMode);
    return started !== false;
  }
  queue(cleanMode);
  return true;
}

// A tiny readable dump for tests and the console.
export function debugState() {
  return {
    status: arena.status,
    error: arena.error,
    mode: arena.mode,
    id: ownId(),
    netStatus: net.status,
    room: arena.roomCode,
    party: arena.party,
    inviteRoom: arena.inviteRoom,
    peers: net.peers.size,
    ready: [...readyMap.entries()].map(([id, entry]) => ({ id, mode: entry.mode, callsign: entry.callsign })),
    match: arena.match ? {
      id: arena.match.id,
      mode: arena.match.mode,
      team: arena.me.team,
      scores: [...arena.match.scores],
      timeLeft: Math.round(arena.match.timeLeft)
    } : null,
    me: { ...arena.me },
    results: arena.results
  };
}
