// --- CrazyGames SDK integration ---------------------------------------------
// Hooks for the CrazyGames HTML5 SDK v3: loading and gameplay events, the
// portal's mute setting, the optional rewarded-ad offer in the hangar, midgame
// ads at a break, the portal's multiplayer room data (instant multiplayer,
// invites, join requests), the player's CrazyGames profile and the Data module
// that saves progress across devices.
//
// Outside CrazyGames (and outside localhost) the SDK reports the environment
// "disabled". Every call here then does nothing, the rewarded-ad panel stays
// hidden, and the game behaves exactly as it does without the SDK.

const REWARD_CREDITS = 250;
const REWARD_COOLDOWN_MS = 3 * 60 * 1000; // one rewarded ad every three minutes
const RETRY_COOLDOWN_MS = 30 * 1000;      // pause after an unfilled ad
const ERROR_COOLDOWN_MS = 60 * 1000;      // portal asked us to wait (adCooldown)
const COOLDOWN_KEY = 'tr-cg-reward-until';
const DEFAULT_NOTE = 'Optional reward. You can also earn credits by flying contracts, missions and arena matches.';

let sdk = null;              // usable SDK (environment local or crazygames)
let loadingDone = false;
let gameplayOn = false;
let adPlaying = false;
let platformMuted = false;
let adBlocked = false;
let adsDisabled = false;
let adBusy = false;
let rewardUntil = 0;
let transientNote = '';
let transientTone = '';
let ticker = 0;
let disabledChat = false;
let currentRoom = null;      // { roomId, isJoinable, inviteParams }
let joinHandler = null;      // fn({ room, mode }) when a player joins from the portal
let roomStateHandler = null; // fn(room) when the URL names a room at start
let roomListeners = new Set();
let sdkReady = false;
const readyWaiters = [];
const audioListeners = new Set();
const panel = { root: null, button: null, note: null };

// --- audio -------------------------------------------------------------------
// The game is silent while the portal asks for mute, or while a video ad plays.
function isAudioBlocked() {
  return adPlaying || platformMuted;
}

export function cgAudioBlocked() {
  return isAudioBlocked();
}

export function cgOnAudioBlockedChange(fn) {
  if (typeof fn !== 'function') return () => {};
  audioListeners.add(fn);
  return () => audioListeners.delete(fn);
}

function notifyAudio() {
  for (const fn of [...audioListeners]) {
    try { fn(isAudioBlocked()); } catch (error) { console.warn('[crazygames] audio listener failed', error); }
  }
}

function applySettings(settings) {
  if (!settings) return;
  const next = settings.muteAudio === true;
  if (next !== platformMuted) {
    platformMuted = next;
    notifyAudio();
  }
  disabledChat = settings.disableChat === true;
  for (const fn of [...roomListeners]) { try { fn({ disableChat: disabledChat }); } catch { /* optional */ } }
}

export function cgChatDisabled() {
  return disabledChat;
}

function setAdPlaying(value) {
  const next = value === true;
  if (next === adPlaying) return;
  adPlaying = next;
  notifyAudio();
}

// --- loading and gameplay events ---------------------------------------------
function usableSdk() {
  if (!sdk) return null;
  try {
    return (sdk.environment === 'local' || sdk.environment === 'crazygames') ? sdk : null;
  } catch { return null; }
}

export function cgLoadingStop() {
  loadingDone = true;
  if (!sdk) return;
  try { sdk.game.loadingStop(); } catch { /* the game keeps loading */ }
}

export function cgGameplay(active) {
  const next = active === true;
  if (next === gameplayOn) return;
  gameplayOn = next;
  if (!sdk) return;
  try {
    if (next) sdk.game.gameplayStart();
    else sdk.game.gameplayStop();
  } catch { /* tracking is optional */ }
}

// --- rewarded ad offer -------------------------------------------------------
function readCooldown() {
  try {
    const stored = Number(cgStore.getItem(COOLDOWN_KEY));
    if (Number.isFinite(stored) && stored > 0) rewardUntil = stored;
  } catch { /* storage is optional */ }
}

function startCooldown(ms) {
  rewardUntil = Date.now() + ms;
  cgStore.setItem(COOLDOWN_KEY, String(rewardUntil));
  startTicker();
}

function clock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes + ':' + String(seconds).padStart(2, '0');
}

function startTicker() {
  if (ticker) return;
  ticker = setInterval(() => {
    if (Date.now() >= rewardUntil) {
      stopTicker();
      transientNote = '';
      transientTone = '';
    }
    updatePanel();
  }, 500);
}

function stopTicker() {
  if (!ticker) return;
  clearInterval(ticker);
  ticker = 0;
}

function mountRewardPanel() {
  if (panel.root) return;
  panel.root = document.getElementById('cg-reward');
  panel.button = document.getElementById('cg-reward-button');
  panel.note = document.getElementById('cg-reward-note');
  if (!panel.root || !panel.button) return;
  panel.button.addEventListener('click', requestReward);
}

function updatePanel() {
  if (!panel.root) return;
  if (!usableSdk()) {
    panel.root.classList.add('hidden');
    stopTicker();
    return;
  }
  panel.root.classList.remove('hidden');
  const wait = Math.max(0, rewardUntil - Date.now());
  if (wait > 0) startTicker(); else stopTicker();

  let label = '\u25B6 WATCH AD \u00B7 +' + REWARD_CREDITS + ' CREDITS';
  let enabled = false;
  let note = transientNote || DEFAULT_NOTE;
  let tone = transientTone;

  if (adBusy) {
    label = adPlaying ? 'AD PLAYING\u2026' : 'LOADING AD\u2026';
    note = adPlaying ? 'Your reward is added when the ad finishes.' : 'Loading the ad. The buttons are locked until it starts or fails.';
  } else if (adsDisabled) {
    label = 'REWARD ADS OFF';
    note = 'Reward ads are not available right now. You can still earn credits from contracts, missions and arena matches.';
    tone = '';
  } else if (adBlocked) {
    label = 'REWARD ADS BLOCKED';
    note = 'Your ad blocker blocks reward ads. Turn it off and reload to support the game. You can still earn credits from contracts, missions and arena matches.';
    tone = 'bad';
  } else if (wait > 0) {
    label = 'NEXT REWARD IN ' + clock(wait);
  } else {
    enabled = true;
  }

  panel.button.textContent = label;
  panel.button.disabled = !enabled;
  // While an ad is requested or playing, the rest of the hangar is locked.
  const card = panel.root.closest ? panel.root.closest('.menu-card') : null;
  if (card) card.classList.toggle('cg-ad-busy', adBusy);
  if (panel.note) {
    panel.note.textContent = note;
    panel.note.classList.toggle('good', tone === 'good');
    panel.note.classList.toggle('bad', tone === 'bad');
  }
}

function finishReward(done, api, rewarded, error, errorData) {
  if (done.finished) return;
  done.finished = true;
  adBusy = false;
  setAdPlaying(false);

  if (rewarded) {
    let added = false;
    try {
      const add = window.__openSky && window.__openSky.addCredits;
      if (typeof add === 'function') { add(REWARD_CREDITS); added = true; }
    } catch (error) { console.warn('[crazygames] reward failed', error); }
    if (added) {
      transientNote = 'REWARD ADDED \u00B7 +' + REWARD_CREDITS + ' CREDITS';
      transientTone = 'good';
      startCooldown(REWARD_COOLDOWN_MS);
    } else {
      transientNote = 'THE REWARD COULD NOT BE ADDED \u00B7 TRY AGAIN LATER';
      transientTone = 'bad';
      startCooldown(RETRY_COOLDOWN_MS);
    }
  } else {
    const code = (error && error.code) || (errorData && errorData.code) || (typeof error === 'string' ? error : 'other');
    if (code === 'adblock') {
      adBlocked = true;
    } else if (code === 'adsDisabled') {
      adsDisabled = true;
    } else {
      transientNote = 'NO AD AVAILABLE RIGHT NOW \u00B7 TRY AGAIN LATER';
      transientTone = 'bad';
      startCooldown(code === 'adCooldown' ? ERROR_COOLDOWN_MS : RETRY_COOLDOWN_MS);
    }
  }
  updatePanel();
}

function requestReward() {
  const api = usableSdk();
  if (!api || adBusy || adBlocked || adsDisabled || Date.now() < rewardUntil) return;
  const done = { finished: false };
  adBusy = true;
  updatePanel();
  try {
    const result = api.ad.requestAd('rewarded', {
      adStarted: () => {
        if (done.finished) return;
        setAdPlaying(true);
        updatePanel();
      },
      adFinished: () => finishReward(done, api, true),
      adError: (error, errorData) => finishReward(done, api, false, error, errorData)
    });
    if (result && typeof result.catch === 'function') {
      result.catch((error) => finishReward(done, api, false, error));
    }
  } catch (error) {
    finishReward(done, api, false, error);
  }
}


// --- progress save (CrazyGames Data module) ----------------------------------
// The SDK data module has the same calls as localStorage and syncs a logged in
// player's progress across devices. Guests are stored locally by the SDK. Until
// the SDK is ready (or when it is disabled or the data module is off), every
// call goes to localStorage instead.
let dataApi = null;           // set once in boot(), never swapped mid-session
let storageLocked = false;    // true once the game starts
const KEYS_INDEX = '__opensky_keys';

function readKeyIndex() {
  try {
    const raw = dataApi ? dataApi.getItem(KEYS_INDEX) : null;
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((key) => typeof key === 'string').slice(0, 200) : [];
  } catch { return []; }
}

function writeKeyIndex(keys) {
  if (!dataApi) return;
  try { dataApi.setItem(KEYS_INDEX, JSON.stringify([...new Set(keys)].slice(0, 200))); } catch { /* quota */ }
}

export const cgStore = {
  getItem(key) {
    const k = String(key);
    if (dataApi) { try { return dataApi.getItem(k); } catch { /* fall back */ } }
    try { return localStorage.getItem(k); } catch { return null; }
  },
  setItem(key, value) {
    const k = String(key);
    const text = String(value);
    if (dataApi) {
      try {
        dataApi.setItem(k, text);
        const keys = readKeyIndex();
        if (!keys.includes(k)) { keys.push(k); writeKeyIndex(keys); }
        return;
      } catch { /* fall back */ }
    }
    try { localStorage.setItem(k, text); } catch { /* storage blocked */ }
  },
  removeItem(key) {
    const k = String(key);
    if (dataApi) {
      try {
        dataApi.removeItem(k);
        const keys = readKeyIndex();
        if (keys.includes(k)) writeKeyIndex(keys.filter((entry) => entry !== k));
        return;
      } catch { /* fall back */ }
    }
    try { localStorage.removeItem(k); } catch { /* storage blocked */ }
  },
  clear() {
    if (dataApi) { try { dataApi.clear(); return; } catch { /* fall back */ } }
    try { localStorage.clear(); } catch { /* storage blocked */ }
  },
  keys() {
    if (dataApi) {
      return readKeyIndex().filter((k) => { try { return dataApi.getItem(k) !== null; } catch { return false; } });
    }
    try { return Object.keys(localStorage); } catch { return []; }
  }
};

// Copy saves made before the game used the Data module (or by an older build)
// into it. Values already in the account's cloud save always win.
function migrateLocalSaves() {
  let localKeys = [];
  try { localKeys = Object.keys(localStorage); } catch { return; }
  const keys = readKeyIndex();
  for (const key of localKeys) {
    if (!key.startsWith('tr-') && !key.startsWith('opensky.')) continue;
    try {
      if (dataApi.getItem(key) !== null) continue;
      const value = localStorage.getItem(key);
      if (value === null) continue;
      dataApi.setItem(key, value);
      if (!keys.includes(key)) keys.push(key);
    } catch { /* skip this key */ }
  }
  writeKeyIndex(keys);
}

// --- user profile ------------------------------------------------------------
// A logged in CrazyGames player gives their username and avatar. Guests play
// without an account. The game has no login screen of its own. The profile
// picture URL is kept for the UI only; the user id is not used for login.
let portalUser = null;
let userAvailable = false;
const userListeners = new Set();

function normalizePortalUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const username = String(raw.username || '').trim().slice(0, 20);
  if (!username) return null;
  return {
    username,
    avatar: String(raw.profilePictureUrl || '').slice(0, 500)
  };
}

function setPortalUser(raw) {
  const next = normalizePortalUser(raw);
  if (JSON.stringify(next) === JSON.stringify(portalUser)) return;
  portalUser = next;
  for (const fn of [...userListeners]) { try { fn(cgUser()); } catch { /* optional */ } }
}

export function cgUser() {
  return portalUser ? { ...portalUser } : null;
}

export function cgUserAvailable() {
  return userAvailable;
}

export function cgOnUserChange(fn) {
  if (typeof fn !== 'function') return () => {};
  userListeners.add(fn);
  return () => userListeners.delete(fn);
}

export async function cgShowAuthPrompt() {
  const api = usableSdk();
  if (!api || !api.user || typeof api.user.showAuthPrompt !== 'function') return null;
  try {
    const user = await api.user.showAuthPrompt();
    if (user) setPortalUser(user);
  } catch { /* cancelled or already signed in */ }
  return cgUser();
}

export function cgSystemInfo() {
  try {
    const api = usableSdk();
    return api && api.user && api.user.systemInfo ? api.user.systemInfo : null;
  } catch { return null; }
}

// --- extra game events -------------------------------------------------------
// Happytime celebrates a win or a big achievement with the portal confetti.
let lastHappyAt = 0;
export function cgHappytime() {
  const api = usableSdk();
  if (!api || !api.game || typeof api.game.happytime !== 'function') return;
  const now = Date.now();
  if (now - lastHappyAt < 15000) return;
  lastHappyAt = now;
  try { api.game.happytime(); } catch { /* optional */ }
}

// Report how far the player is through the game (0 to 100). The portal uses it
// for completion badges and post-game suggestions.
let lastReportedProgress = -1;
export function cgReportProgress(percent) {
  const api = usableSdk();
  if (!api || !api.game || typeof api.game.reportGameCompletedPercentage !== 'function') return;
  const value = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  if (value === lastReportedProgress) return;
  lastReportedProgress = value;
  try { api.game.reportGameCompletedPercentage(value); } catch { /* optional */ }
}

// --- midgame ads -------------------------------------------------------------
// A midgame ad runs at a natural break (end of a sortie or after a match).
// While the ad is requested the screen is locked, and the game audio is muted
// only from adStarted until adFinished or adError.
let adLock = null;
function showAdLock(text) {
  if (typeof document === 'undefined' || !document.body) return;
  if (!adLock) {
    adLock = document.createElement('div');
    adLock.id = 'cg-ad-lock';
    adLock.setAttribute('role', 'status');
    adLock.style.cssText = 'position:fixed;inset:0;z-index:99990;display:grid;place-items:center;padding:24px;background:rgba(4,10,16,.82);color:#f6f7f2;font:700 14px/1.2 sans-serif;letter-spacing:.18em;text-transform:uppercase;text-align:center;cursor:wait;';
    document.body.append(adLock);
  }
  adLock.textContent = text || 'ADVERTISEMENT';
  adLock.style.display = 'grid';
}
function hideAdLock() {
  if (!adLock) return;
  adLock.style.display = 'none';
  adLock.remove();
  adLock = null;
}

export function cgMidgameAd() {
  const api = usableSdk();
  if (!api || !api.ad || typeof api.ad.requestAd !== 'function') return false;
  if (adBusy || adBlocked || adsDisabled) return false;
  const done = { finished: false };
  adBusy = true;
  showAdLock('LOADING AD\u2026');
  updatePanel();
  const finish = () => {
    if (done.finished) return;
    done.finished = true;
    adBusy = false;
    setAdPlaying(false);
    hideAdLock();
    updatePanel();
  };
  try {
    const result = api.ad.requestAd('midgame', {
      adStarted: () => {
        if (done.finished) return;
        hideAdLock();
        setAdPlaying(true);
        updatePanel();
      },
      adFinished: finish,
      adError: (error, errorData) => {
        const code = (error && error.code) || (errorData && errorData.code) || (typeof error === 'string' ? error : 'other');
        if (code === 'adsDisabled') adsDisabled = true;
        finish();
      }
    });
    if (result && typeof result.catch === 'function') result.catch(finish);
  } catch { finish(); }
  return true;
}

// --- multiplayer rooms -------------------------------------------------------
// The portal knows which player sits in which room, so friends can join from the
// CrazyGames UI. A room id is the room code used in the page link (see below),
// optionally followed by the pre-game part, so every listed room is unique.
export function cgIsInstant() {
  const api = usableSdk();
  try { return !!(api && api.game && (api.game.isInstantMultiplayer === true || api.game.isInstantJoin === true)); }
  catch { return false; }
}

// Parameters of the invite link that opened the game, or null.
export function cgInviteParams() {
  const api = usableSdk();
  if (!api) return null;
  try {
    const raw = api.game && api.game.inviteParams;
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    for (const key of Object.keys(raw)) {
      const value = raw[key];
      if (value === null || value === undefined) continue;
      const k = String(key).slice(0, 40);
      out[k] = String(value).slice(0, 120);
      // Parameters can arrive in any letter case; keep the known ones
      // readable as lower-case keys too.
      const lower = k.toLowerCase();
      if ((lower === 'roomname' || lower === 'room' || lower === 'roomcode' || lower === 'arena' || lower === 'mode') && out[lower] === undefined) out[lower] = out[k];
    }
    return Object.keys(out).length ? out : null;
  } catch { return null; }
}

function notifyRoom() {
  for (const fn of [...roomListeners]) { try { fn({ room: currentRoom, disableChat: disabledChat }); } catch { /* optional */ } }
}

// Tell the portal which room this player is in. isJoinable is true while other
// players can still join. Only the fields that changed are sent.
export function cgSetRoom(next) {
  const api = usableSdk();
  if (!api) return false;
  const prev = currentRoom || {};
  const update = {};
  if (Object.prototype.hasOwnProperty.call(next, 'roomId') && next.roomId !== prev.roomId) update.roomId = String(next.roomId || '').slice(0, 64) || 'lobby';
  if (Object.prototype.hasOwnProperty.call(next, 'isJoinable') && next.isJoinable !== prev.isJoinable) update.isJoinable = next.isJoinable === true;
  if (Object.prototype.hasOwnProperty.call(next, 'inviteParams') && JSON.stringify(next.inviteParams || null) !== JSON.stringify(prev.inviteParams || null)) {
    update.inviteParams = next.inviteParams || {};
  }
  currentRoom = { roomId: next.roomId ?? prev.roomId ?? 'lobby', isJoinable: next.isJoinable ?? prev.isJoinable ?? false, inviteParams: next.inviteParams ?? prev.inviteParams ?? {} };
  if (Object.keys(update).length) {
    try {
      const result = api.game.updateRoom(update);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch { /* the portal room data is optional */ }
  }
  notifyRoom();
  return true;
}

export function cgLeftRoom() {
  const api = usableSdk();
  const had = currentRoom !== null;
  currentRoom = null;
  if (api && had) { try { api.game.leftRoom(); } catch { /* optional */ } }
  notifyRoom();
}

export function cgRoom() {
  return currentRoom ? { ...currentRoom, inviteParams: { ...(currentRoom.inviteParams || {}) } } : null;
}

export function cgOnRoomChange(fn) {
  if (typeof fn !== 'function') return () => {};
  roomListeners.add(fn);
  return () => roomListeners.delete(fn);
}

// Called by the arena when the browser address names a room (a link opened from
// an invite, or the address bar) and when the portal sends a join request.
export function cgOnJoinRoom(fn) {
  joinHandler = typeof fn === 'function' ? fn : null;
}

export function cgOnRoomState(fn) {
  roomStateHandler = typeof fn === 'function' ? fn : null;
}

// Runs fn once the SDK has started (or at once when it never will). The arena
// boots before the SDK on a cold load; this keeps its first room report from
// going out before init().
export function cgWhenReady(fn) {
  if (typeof fn !== 'function') return;
  if (sdkReady) { fn(); return; }
  readyWaiters.push(fn);
}

export function cgIsReady() {
  return usableSdk() !== null;
}

function listenJoinRequests() {
  const api = usableSdk();
  if (!api || typeof api.game.addJoinRoomListener !== 'function') return;
  try {
    api.game.addJoinRoomListener((params) => {
      const p = params && typeof params === 'object' ? params : {};
      const room = String(p.roomName || p.room || p.roomCode || p.roomId || '').slice(0, 40).toLowerCase();
      const rawMode = String(p.mode || p.Mode || '').toLowerCase();
      const mode = rawMode === '2v2' ? '2v2' : '1v1';
      const hub = rawMode === 'hub';
      if (joinHandler) { try { joinHandler({ room, mode, hub }); } catch { /* optional */ } }
    });
  } catch { /* optional */ }
}

// --- start -------------------------------------------------------------------
// The game waits for the SDK to finish its init before its modules load (see
// cg-start.js), so the Data module already holds the player's cloud save when
// the game reads progress. If the SDK is slow or absent, the wait is capped.
let settleResolve = null;
let settled = false;
const settledPromise = new Promise((resolve) => { settleResolve = resolve; });
function settle() {
  if (settled) return;
  settled = true;
  storageLocked = true;
  if (settleResolve) settleResolve();
}
export function cgSettled() {
  if (settled || typeof window === 'undefined') return Promise.resolve();
  return Promise.race([
    settledPromise,
    new Promise((resolve) => setTimeout(() => { storageLocked = true; resolve(); }, 4000))
  ]);
}

async function boot() {
  const api = window.CrazyGames && window.CrazyGames.SDK;
  const wake = () => { sdkReady = true; for (const fn of readyWaiters.splice(0)) { try { fn(); } catch { /* optional */ } } };
  if (!api || typeof api.init !== 'function') { wake(); settle(); return; }
  try {
    await api.init();
  } catch (error) {
    console.warn('[crazygames] SDK init failed', error);
    wake();
    settle();
    return;
  }
  let env = '';
  try { env = api.environment; } catch { env = ''; }
  if (env !== 'local' && env !== 'crazygames') { wake(); settle(); return; } // normal website: leave the game as it is

  sdk = api;
  try { sdk.game.loadingStart(); } catch { /* optional */ }
  if (loadingDone) { try { sdk.game.loadingStop(); } catch { /* optional */ } }
  if (gameplayOn) { try { sdk.game.gameplayStart(); } catch { /* optional */ } }
  readCooldown();
  applySettings(sdk.game && sdk.game.settings);
  try { if (sdk.game.addSettingsChangeListener) sdk.game.addSettingsChangeListener(applySettings); } catch { /* optional */ }

  // Progress save: use the SDK Data module for every game save once it is ready.
  // If the data module is off (submission toggle) the probe throws and saves
  // stay in localStorage.
  if (sdk.data && !storageLocked) {
    try {
      sdk.data.getItem(KEYS_INDEX);
      dataApi = sdk.data;
      migrateLocalSaves();
    } catch { dataApi = null; }
  }

  // Profile: a logged in CrazyGames user gives their username and avatar.
  try {
    const userApi = sdk.user;
    userAvailable = !!(userApi && userApi.isUserAccountAvailable !== false);
    if (userApi && typeof userApi.getUser === 'function') {
      try {
        const user = await userApi.getUser();
        if (user) setPortalUser(user);
      } catch { /* guest */ }
    }
    if (userApi && typeof userApi.addAuthListener === 'function') {
      try { userApi.addAuthListener((user) => { if (user) setPortalUser(user); }); } catch { /* optional */ }
    }
  } catch { /* the user module is optional */ }

  wake();
  settle();
  // Accept a join request that is already waiting when the game finishes loading.
  listenJoinRequests();

  // Ad blockers still play normally; only the reward offer is disabled.
  try {
    const blocked = await sdk.ad.hasAdblock();
    adBlocked = blocked === true;
  } catch { adBlocked = false; }

  mountRewardPanel();
  updatePanel();
}

boot();
