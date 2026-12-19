// --- CrazyGames SDK integration ---------------------------------------------
// Hooks for the CrazyGames HTML5 SDK v3: loading and gameplay events, the
// portal's mute setting, one optional rewarded-ad offer in the hangar, and the
// portal's multiplayer room data (instant multiplayer, invites, join requests).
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
    const stored = Number(localStorage.getItem(COOLDOWN_KEY));
    if (Number.isFinite(stored) && stored > 0) rewardUntil = stored;
  } catch { /* storage is optional */ }
}

function startCooldown(ms) {
  rewardUntil = Date.now() + ms;
  try { localStorage.setItem(COOLDOWN_KEY, String(rewardUntil)); } catch { /* storage is optional */ }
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
async function boot() {
  const api = window.CrazyGames && window.CrazyGames.SDK;
  const wake = () => { sdkReady = true; for (const fn of readyWaiters.splice(0)) { try { fn(); } catch { /* optional */ } } };
  if (!api || typeof api.init !== 'function') { wake(); return; }
  try {
    await api.init();
  } catch (error) {
    console.warn('[crazygames] SDK init failed', error);
    wake();
    return;
  }
  let env = '';
  try { env = api.environment; } catch { env = ''; }
  if (env !== 'local' && env !== 'crazygames') { wake(); return; } // normal website: leave the game as it is

  sdk = api;
  try { sdk.game.loadingStart(); } catch { /* optional */ }
  if (loadingDone) { try { sdk.game.loadingStop(); } catch { /* optional */ } }
  if (gameplayOn) { try { sdk.game.gameplayStart(); } catch { /* optional */ } }
  readCooldown();
  applySettings(sdk.game && sdk.game.settings);
  try { if (sdk.game.addSettingsChangeListener) sdk.game.addSettingsChangeListener(applySettings); } catch { /* optional */ }
  wake();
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
