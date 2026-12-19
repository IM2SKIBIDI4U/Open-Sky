// --- CrazyGames SDK integration ---------------------------------------------
// Hooks for the CrazyGames HTML5 SDK v3: loading and gameplay events, the
// portal's mute setting, and one optional rewarded-ad offer in the hangar.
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
  if (next === platformMuted) return;
  platformMuted = next;
  notifyAudio();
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

// --- start -------------------------------------------------------------------
async function boot() {
  const api = window.CrazyGames && window.CrazyGames.SDK;
  if (!api || typeof api.init !== 'function') return;
  try {
    await api.init();
  } catch (error) {
    console.warn('[crazygames] SDK init failed', error);
    return;
  }
  let env = '';
  try { env = api.environment; } catch { env = ''; }
  if (env !== 'local' && env !== 'crazygames') return; // normal website: leave the game as it is

  sdk = api;
  try { sdk.game.loadingStart(); } catch { /* optional */ }
  if (loadingDone) { try { sdk.game.loadingStop(); } catch { /* optional */ } }
  if (gameplayOn) { try { sdk.game.gameplayStart(); } catch { /* optional */ } }
  readCooldown();
  applySettings(sdk.game && sdk.game.settings);
  try { if (sdk.game.addSettingsChangeListener) sdk.game.addSettingsChangeListener(applySettings); } catch { /* optional */ }

  // Ad blockers still play normally; only the reward offer is disabled.
  try {
    const blocked = await sdk.ad.hasAdblock();
    adBlocked = blocked === true;
  } catch { adBlocked = false; }

  mountRewardPanel();
  updatePanel();
}

boot();
