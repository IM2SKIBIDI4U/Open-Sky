// arena/accounts.js
// Local player accounts, friends and match stats for Open Sky Arena.
//
// There is no game server for accounts, so an account lives in this browser's
// localStorage. The same handle typed on another device is a different account,
// and a friend's handle is only a label: the pilot code is the real identity.
//
// The password is never stored. Only a salted SHA-256 hash is kept. That stops
// someone who reads the saved data from signing in as you. It is not a strong
// security boundary, because whoever holds the device can edit localStorage.
//
// Friend requests cannot reach an offline pilot by themselves. They are stored
// as 'pending' and the network layer (arena/arena.js) sends them when it sees
// the pilot online. That is why addFriend() never waits for an answer.

import { cgStore, cgUser, cgOnUserChange } from '../crazygames.js?v=8';

const DB_KEY = 'opensky.account.v2';
const INDEX_KEY = 'opensky.accounts.v2';

export const RANKS = ['ROOKIE', 'JUNIOR', 'FLIGHT LEAD', 'WING ACE', 'SQUADRON ACE', 'LEGEND'];

const XP_PER_LEVEL = 500;
const XP_WIN = 120;
const XP_LOSS = 45;
const XP_PER_KILL = 20;
const CREDITS_WIN = 60;
const CREDITS_LOSS = 20;
const CREDITS_PER_KILL = 15;
const MAX_PAID_KILLS = 5;

const listeners = new Set();
// Filled in after the storage helpers exist: loadDb() reads localStorage, and a
// `const storage` declared below would still be in its temporal dead zone here.
let db = null;

// --- storage ---------------------------------------------------------------
// A private-mode browser can refuse localStorage, and Node has none. Both
// cases fall back to a Map, so the game still runs for this visit.
// Progress goes through the CrazyGames Data module when it is available (it
// syncs a logged in player across devices), so guest and logged in saves live
// in the same store. Off the portal, cgStore falls back to localStorage.
const storage = {
  getItem(key) {
    try { return cgStore.getItem(key); } catch { return null; }
  },
  setItem(key, value) {
    try { cgStore.setItem(key, value); return true; } catch { return false; }
  }
};
const memory = new Map();

db = loadDb();

function readRaw(key) {
  if (storage) {
    try {
      const value = storage.getItem(key);
      if (value !== null) return value;
    } catch { /* storage can be blocked after load */ }
  }
  return memory.has(key) ? memory.get(key) : null;
}

function writeRaw(key, value) {
  memory.set(key, value);
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch { /* quota or permission failure; the copy in memory stays */ }
}

function loadDb() {
  const raw = readRaw(DB_KEY);
  if (!raw) return { version: 2, current: null, accounts: {} };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { version: 2, current: null, accounts: {} };
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.accounts || typeof parsed.accounts !== 'object') {
    return { version: 2, current: null, accounts: {} };
  }
  const accounts = {};
  for (const handle of Object.keys(parsed.accounts)) {
    const account = normalizeAccount(parsed.accounts[handle]);
    if (account) accounts[account.handle] = account;
  }
  const current = typeof parsed.current === 'string' && accounts[parsed.current] ? parsed.current : null;
  return { version: 2, current, accounts };
}

function saveDb() {
  const payload = { version: 2, current: db.current, accounts: db.accounts };
  try {
    const text = JSON.stringify(payload);
    writeRaw(DB_KEY, text);
    writeRaw(INDEX_KEY, JSON.stringify(Object.keys(db.accounts)));
  } catch {
    // A cyclic or oversized value must not break the session.
  }
}

function notify() {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // One broken UI listener must not stop the others.
    }
  }
}

// --- small helpers ---------------------------------------------------------
function randomHex(length) {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  const subtleCrypto = globalThis.crypto;
  if (subtleCrypto && typeof subtleCrypto.getRandomValues === 'function') {
    subtleCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out.slice(0, length);
}

// FNV-1a is used only when WebCrypto is missing. It is fast and stable, and it
// still hides the password from a casual reader of localStorage.
function fnv1a(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

async function hashPassword(salt, password) {
  const text = salt + ':' + password;
  try {
    const subtle = globalThis.crypto && globalThis.crypto.subtle;
    if (subtle && typeof TextEncoder === 'function') {
      const bytes = new TextEncoder().encode(text);
      const digest = await subtle.digest('SHA-256', bytes);
      return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fall through to FNV-1a when WebCrypto is blocked on an unsafe origin.
  }
  return fnv1a(text);
}

function sameHash(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function normalizeHandle(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeCallsign(value) {
  return String(value || '').trim().toUpperCase().slice(0, 20);
}

// The CrazyGames profile of a logged in player. The username becomes the pilot
// callsign (it cannot be edited while signed in) and the avatar is shown in the
// arena header. Guests keep their own callsign.
let portalUser = null;
function syncPortalUser(user = cgUser()) {
  const username = user && user.username ? normalizeCallsign(user.username) : '';
  portalUser = username ? { username, avatar: String(user.avatar || '') } : null;
  const account = liveAccount();
  if (portalUser && account && account.callsign !== portalUser.username) {
    account.callsign = portalUser.username;
    saveDb();
    notify();
  }
}
cgOnUserChange((user) => syncPortalUser(user));

function makePilotCode() {
  const hex = randomHex(8);
  return 'OSKY-' + hex.slice(0, 4) + '-' + hex.slice(4, 8);
}

function defaultStats() {
  return { matches: 0, wins: 0, losses: 0, kills: 0, deaths: 0, xp: 0, credits: 0 };
}

function normalizeStats(raw) {
  const stats = defaultStats();
  if (!raw || typeof raw !== 'object') return stats;
  for (const key of Object.keys(stats)) {
    const value = Math.floor(Number(raw[key]));
    if (Number.isFinite(value) && value >= 0) stats[key] = value;
  }
  return stats;
}

function normalizeFriend(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const status = raw.status === 'friend' || raw.status === 'incoming' ? raw.status : 'pending';
  const friend = {
    id: typeof raw.id === 'string' ? raw.id.slice(0, 32) : '',
    handle: normalizeHandle(raw.handle).slice(0, 16),
    callsign: normalizeCallsign(raw.callsign) ||
      normalizeHandle(raw.handle).slice(0, 20).toUpperCase() ||
      (typeof raw.code === 'string' ? raw.code.toUpperCase().slice(0, 20) : ''),
    code: typeof raw.code === 'string' ? raw.code.trim().slice(0, 32) : '',
    status,
    since: Number.isFinite(Number(raw.since)) ? Number(raw.since) : Date.now(),
    online: raw.online === true
  };
  if (!friend.handle && !friend.code) return null;
  // A code-only request still needs a name on screen, so it shows the code.
  if (!friend.callsign) friend.callsign = friend.code;
  return friend;
}

function normalizeAccount(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const handle = normalizeHandle(raw.handle);
  if (!handle) return null;
  const friends = [];
  if (Array.isArray(raw.friends)) {
    for (const entry of raw.friends) {
      const friend = normalizeFriend(entry);
      if (friend) friends.push(friend);
    }
  }
  return {
    id: typeof raw.id === 'string' && raw.id.length >= 6 ? raw.id.slice(0, 32) : randomHex(12),
    handle,
    callsign: normalizeCallsign(raw.callsign) || handle.slice(0, 20).toUpperCase(),
    code: typeof raw.code === 'string' && raw.code.startsWith('OSKY-') ? raw.code : makePilotCode(),
    salt: typeof raw.salt === 'string' ? raw.salt : randomHex(16),
    hash: typeof raw.hash === 'string' ? raw.hash : '',
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
    stats: normalizeStats(raw.stats),
    friends
  };
}

function validateHandle(handle) {
  if (!handle) return 'Enter a handle.';
  if (!/^[a-z0-9_]{3,16}$/.test(handle)) {
    return 'Use 3 to 16 letters, numbers or underscores.';
  }
  return '';
}

function validateCallsign(callsign) {
  if (!callsign) return '';
  if (callsign.length < 2) return 'The callsign needs at least 2 characters.';
  if (!/^[A-Z0-9 _.-]+$/.test(callsign)) {
    return 'Use letters, numbers, spaces, dots, dashes or underscores.';
  }
  return '';
}

function validatePassword(password) {
  if (String(password || '').length < 4) return 'Use a password of at least 4 characters.';
  return '';
}

function liveAccount() {
  if (!db.current) return null;
  return db.accounts[db.current] || null;
}

function levelOf(xp) {
  return 1 + Math.floor(Math.max(0, xp) / XP_PER_LEVEL);
}

function rankOf(level) {
  const index = Math.min(RANKS.length - 1, Math.floor((Math.max(1, level) - 1) / 2));
  return RANKS[index];
}

// --- public API ------------------------------------------------------------
export function currentAccount() {
  return liveAccount();
}

export function isSignedIn() {
  return !!liveAccount();
}

export async function createAccount({ handle, callsign, password } = {}) {
  const cleanHandle = normalizeHandle(handle);
  const handleError = validateHandle(cleanHandle);
  if (handleError) return { ok: false, error: handleError };
  if (db.accounts[cleanHandle]) {
    return { ok: false, error: 'That handle is already used on this device. Sign in instead.' };
  }
  const cleanCallsign = normalizeCallsign(callsign) || cleanHandle.toUpperCase();
  const callsignError = validateCallsign(cleanCallsign);
  if (callsignError) return { ok: false, error: callsignError };
  const passwordError = validatePassword(password);
  if (passwordError) return { ok: false, error: passwordError };

  const salt = randomHex(16);
  const hash = await hashPassword(salt, String(password));
  const account = {
    id: randomHex(12),
    handle: cleanHandle,
    callsign: cleanCallsign,
    code: makePilotCode(),
    salt,
    hash,
    createdAt: Date.now(),
    stats: defaultStats(),
    friends: []
  };
  db.accounts[cleanHandle] = account;
  db.current = cleanHandle;
  saveDb();
  notify();
  return { ok: true, account: exportAccount() };
}

export async function signIn({ handle, password } = {}) {
  const cleanHandle = normalizeHandle(handle);
  const handleError = validateHandle(cleanHandle);
  if (handleError) return { ok: false, error: handleError };
  const account = db.accounts[cleanHandle];
  if (!account) return { ok: false, error: 'No account with that handle on this device.' };
  const hash = await hashPassword(account.salt, String(password || ''));
  if (!sameHash(hash, account.hash)) return { ok: false, error: 'Wrong password.' };
  db.current = cleanHandle;
  saveDb();
  notify();
  return { ok: true, account: exportAccount() };
}

export function signOut() {
  if (!db.current) return;
  db.current = null;
  saveDb();
  notify();
}

// The game has no sign-in. Every device gets one local pilot profile, so the
// callsign, pilot code, friends list and stats work as soon as the game opens.
// An account that is already saved on this device is reused.
export function ensureLocalPilot({ callsign } = {}) {
  syncPortalUser(cgUser());
  const portalName = portalUser ? portalUser.username : '';
  let account = liveAccount();
  if (!account) {
    const handles = Object.keys(db.accounts);
    account = handles.length ? db.accounts[handles[0]] : null;
  }
  const wanted = normalizeCallsign(callsign);
  // A CrazyGames username wins over the local callsign while signed in.
  const validWanted = !portalName && wanted.length >= 2 && validateCallsign(wanted) === '' ? wanted : '';
  if (!account) {
    account = {
      id: randomHex(12),
      handle: 'pilot',
      callsign: portalName || validWanted || 'PILOT',
      code: makePilotCode(),
      salt: randomHex(16),
      hash: '',
      createdAt: Date.now(),
      stats: defaultStats(),
      friends: []
    };
    db.accounts[account.handle] = account;
  } else if (portalName && account.callsign !== portalName) {
    account.callsign = portalName;
  } else if (validWanted && account.callsign !== validWanted) {
    account.callsign = validWanted;
  }
  db.current = account.handle;
  saveDb();
  notify();
  return exportAccount();
}

export function accountCode() {
  return liveAccount()?.code || '';
}

export function setCallsign(text) {
  const account = liveAccount();
  if (!account) return { ok: false, error: 'Sign in first.' };
  if (portalUser) return { ok: false, error: 'Your CrazyGames name is used while you are signed in.' };
  const callsign = normalizeCallsign(text);
  const error = validateCallsign(callsign);
  if (error) return { ok: false, error };
  account.callsign = callsign;
  saveDb();
  notify();
  return { ok: true };
}

// Friends are shown online first, then friends, then the requests still open.
export function listFriends() {
  const account = liveAccount();
  if (!account) return [];
  const weight = (friend) => (friend.online ? 0 : friend.status === 'friend' ? 1 : 2);
  return account.friends
    .map((friend) => ({ ...friend }))
    .sort((a, b) => weight(a) - weight(b) || a.callsign.localeCompare(b.callsign));
}

export function addFriend(codeOrHandle) {
  const account = liveAccount();
  if (!account) return { ok: false, error: 'Sign in first.' };
  const raw = String(codeOrHandle || '').trim();
  if (raw.length < 3) return { ok: false, error: 'Enter a pilot code or a handle.' };

  const asCode = raw.toUpperCase().startsWith('OSKY-') ? raw.toUpperCase() : '';
  const asHandle = asCode ? '' : normalizeHandle(raw);
  if (!asCode && validateHandle(asHandle)) {
    return { ok: false, error: 'Use a pilot code like OSKY-1A2B-3C4D, or a handle.' };
  }
  if (asCode && account.code === asCode) return { ok: false, error: 'That is your own pilot code.' };
  if (asHandle && account.handle === asHandle) return { ok: false, error: 'That is your own handle.' };

  const existing = account.friends.find((friend) =>
    (asCode && friend.code === asCode) || (asHandle && friend.handle === asHandle));
  if (existing) {
    return { ok: true, friend: { ...existing }, note: 'Already in your friends list.' };
  }

  const friend = normalizeFriend({
    id: '',
    handle: asHandle,
    callsign: asHandle ? asHandle.toUpperCase() : '',
    code: asCode,
    status: 'pending',
    since: Date.now(),
    online: false
  });
  account.friends.push(friend);
  saveDb();
  notify();
  return { ok: true, friend: { ...friend } };
}

export function acceptFriend(id) {
  const account = liveAccount();
  if (!account) return { ok: false, error: 'Sign in first.' };
  const friend = account.friends.find((entry) => entry.id === id) ||
    account.friends.find((entry) => entry.code === id);
  if (!friend) return { ok: false, error: 'No such friend request.' };
  friend.status = 'friend';
  saveDb();
  notify();
  return { ok: true, friend: { ...friend } };
}

export function declineFriend(id) {
  const account = liveAccount();
  if (!account) return { ok: false, error: 'Sign in first.' };
  const before = account.friends.length;
  account.friends = account.friends.filter((entry) => entry.id !== id && entry.code !== id);
  if (account.friends.length === before) return { ok: false, error: 'No such request.' };
  saveDb();
  notify();
  return { ok: true };
}

export function removeFriend(id) {
  const account = liveAccount();
  if (!account) return { ok: false, error: 'Sign in first.' };
  const before = account.friends.length;
  account.friends = account.friends.filter((entry) => entry.id !== id && entry.code !== id);
  if (account.friends.length === before) return { ok: false, error: 'No such friend.' };
  saveDb();
  notify();
  return { ok: true };
}

export function setFriendOnline(id, online) {
  const account = liveAccount();
  if (!account) return;
  const friend = account.friends.find((entry) => entry.id === id || entry.code === id);
  if (!friend) return;
  const next = online === true;
  if (friend.online === next) return;
  friend.online = next;
  saveDb();
  notify();
}

// Called by the network layer when another pilot sends a request. If a request
// to that pilot is already pending on this side, the two requests match and the
// friendship is made at once.
export function receiveFriendRequest({ id, handle, callsign, code } = {}) {
  const account = liveAccount();
  if (!account) return { ok: false, error: 'Sign in first.' };
  const cleanCode = String(code || '').trim().toUpperCase();
  const cleanHandle = normalizeHandle(handle);
  if (!cleanCode && !cleanHandle) return { ok: false, error: 'The request had no pilot code.' };
  if (account.code === cleanCode) return { ok: false, error: 'That is your own pilot code.' };

  const existing = account.friends.find((friend) =>
    (cleanCode && friend.code === cleanCode) || (cleanHandle && friend.handle === cleanHandle));
  if (existing) {
    if (existing.status === 'friend') return { ok: true, matched: false };
    existing.status = 'friend';
    existing.online = true;
    if (!existing.code && cleanCode) existing.code = cleanCode;
    if (!existing.handle && cleanHandle) existing.handle = cleanHandle;
    if (callsign) existing.callsign = normalizeCallsign(callsign) || existing.callsign;
    saveDb();
    notify();
    return { ok: true, matched: true };
  }

  const friend = normalizeFriend({
    id: typeof id === 'string' && id ? id : '',
    handle: cleanHandle,
    callsign: normalizeCallsign(callsign) || cleanHandle.toUpperCase(),
    code: cleanCode,
    status: 'incoming',
    since: Date.now(),
    online: true
  });
  if (!friend) return { ok: false, error: 'The request was incomplete.' };
  account.friends.push(friend);
  saveDb();
  notify();
  return { ok: true, matched: false };
}

// Called when the other pilot accepted the request this device sent.
export function confirmFriend({ id, handle, callsign, code } = {}) {
  const account = liveAccount();
  if (!account) return { ok: false, error: 'Sign in first.' };
  const cleanCode = String(code || '').trim().toUpperCase();
  const cleanHandle = normalizeHandle(handle);
  const friend = account.friends.find((entry) =>
    (id && entry.id === id) || (cleanCode && entry.code === cleanCode) || (cleanHandle && entry.handle === cleanHandle));
  if (!friend) {
    const created = normalizeFriend({
      id: typeof id === 'string' ? id : '',
      handle: cleanHandle,
      callsign: normalizeCallsign(callsign) || cleanHandle.toUpperCase(),
      code: cleanCode,
      status: 'friend',
      since: Date.now(),
      online: true
    });
    if (!created) return { ok: false, error: 'The answer had no pilot.' };
    account.friends.push(created);
    saveDb();
    notify();
    return { ok: true };
  }
  friend.status = 'friend';
  friend.online = true;
  if (cleanCode) friend.code = cleanCode;
  if (cleanHandle) friend.handle = cleanHandle;
  if (callsign) friend.callsign = normalizeCallsign(callsign) || friend.callsign;
  saveDb();
  notify();
  return { ok: true };
}

export function recordMatch({ mode, win, kills, deaths } = {}) {
  const account = liveAccount();
  if (!account) return { xpGain: 0, credits: 0, levelUp: false };
  const safeKills = Math.max(0, Math.min(99, Math.floor(Number(kills) || 0)));
  const safeDeaths = Math.max(0, Math.min(99, Math.floor(Number(deaths) || 0)));
  const beforeLevel = levelOf(account.stats.xp);

  const xpGain = (win ? XP_WIN : XP_LOSS) + Math.min(safeKills, MAX_PAID_KILLS) * XP_PER_KILL;
  const credits = (win ? CREDITS_WIN : CREDITS_LOSS) + Math.min(safeKills, MAX_PAID_KILLS) * CREDITS_PER_KILL;

  account.stats.matches += 1;
  if (win) account.stats.wins += 1;
  else account.stats.losses += 1;
  account.stats.kills += safeKills;
  account.stats.deaths += safeDeaths;
  account.stats.xp += xpGain;
  account.stats.credits += credits;

  saveDb();
  notify();
  const afterLevel = levelOf(account.stats.xp);
  return { xpGain, credits, levelUp: afterLevel > beforeLevel, level: afterLevel, mode: String(mode || '') };
}

export function playerStats() {
  const account = liveAccount();
  const stats = account ? account.stats : defaultStats();
  const level = levelOf(stats.xp);
  return {
    level,
    xp: stats.xp,
    xpForNext: XP_PER_LEVEL,
    xpIntoLevel: stats.xp % XP_PER_LEVEL,
    rank: rankOf(level),
    wins: stats.wins,
    losses: stats.losses,
    matches: stats.matches,
    kills: stats.kills,
    deaths: stats.deaths,
    credits: stats.credits,
    kd: stats.deaths > 0 ? Math.round((stats.kills / stats.deaths) * 100) / 100 : stats.kills
  };
}

export function onChange(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// A plain copy for the UI and for network announcements. The salt and hash must
// never leave this module, so the copy is built field by field.
export function exportAccount() {
  const account = liveAccount();
  if (!account) return null;
  return {
    id: account.id,
    handle: account.handle,
    callsign: account.callsign,
    code: account.code,
    avatar: portalUser ? portalUser.avatar : '',
    portalName: portalUser ? portalUser.username : '',
    createdAt: account.createdAt,
    stats: { ...account.stats },
    friends: account.friends.map((friend) => ({ ...friend }))
  };
}
