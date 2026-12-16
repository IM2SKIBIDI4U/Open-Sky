// --- Open Sky Arena: front end -----------------------------------------------
// The whole menu is built here so the engine keeps its 3D world and its own
// in-flight instruments. Nothing in this file touches three.js: it reads the
// arena state, calls the arena module, and asks the engine bridge
// (window.__openSky) for the pages the engine already owns.
//
// Screens are siblings inside #arena-ui. They are NOT .overlay elements, so the
// engine's showPage() never hides them. The in-match HUD is appended to <body>
// at z-index 2, below every engine dialog, so pause and results stay readable.
import {
  currentAccount, isSignedIn, createAccount, signIn, signOut, accountCode,
  setCallsign, listFriends, addFriend, acceptFriend, declineFriend, removeFriend,
  playerStats, onChange as onAccountChange
} from './accounts.js?v=1';
import {
  arena, onArenaUpdate, connect, disconnect, queue, leaveQueue, leaveMatch,
  sendFriendRequest, acceptFriendRequest, inviteFriend, dismissResults
} from './arena.js?v=11';

const TEAM_NAMES = ['ALPHA', 'BRAVO'];
const MODE_LABEL = { '1v1': '1V1 DUEL', '2v2': '2V2 SQUAD' };
const MODE_COPY = {
  '1v1': 'Two pilots, one sky. First to five kills or the higher score when the clock runs out takes the round.',
  '2v2': 'Pick a wingman. Two flights of two, shared sky, same five-kill target. Cover your partner.'
};
const MODE_NEEDED = { '1v1': 2, '2v2': 4 };

const screens = {};
const state = {
  active: '',
  status: 'offline',
  queueMode: '1v1',
  queueStartedAt: 0,
  queueNotice: '',
  authMode: 'signin',
  authBusy: false,
  friendNotice: '',
  friendNoticeBad: false,
  hudLive: false
};
const refs = {};

let ui = null;
let hud = null;
let mounted = false;
let queueTicker = 0;
let hudTicker = 0;

// --- small helpers -----------------------------------------------------------
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};
const clear = (node) => { if (node) node.replaceChildren(); return node; };
const on = (node, type, fn, options) => { if (node) node.addEventListener(type, fn, options); return node; };
const call = (fn, ...args) => { try { return typeof fn === 'function' ? fn(...args) : undefined; } catch (error) { console.warn('[arena]', error); return undefined; } };
const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const money = (value) => Math.max(0, Math.round(num(value))).toLocaleString('en-US');
// The hangar wallet in the engine is the one that buys aircraft, so the arena
// shows that same number once the engine is loaded.
const walletCredits = (stats) => {
  const engineCredits = call(window.__openSky?.getCredits);
  return Number.isFinite(engineCredits) ? engineCredits : num(stats?.credits);
};
const initials = (text) => {
  const clean = String(text || 'P').replace(/[^A-Za-z0-9]/g, '');
  return (clean.slice(0, 2) || 'P').toUpperCase();
};
const clock = (ms) => {
  const total = Math.max(0, Math.ceil(num(ms) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes + ':' + String(seconds).padStart(2, '0');
};
const engine = (name) => call(window.__openSky?.ui?.[name]);

function enginePage(name) {
  if (ui) ui.classList.add('is-hidden');
  state.active = '';
  engine(name);
}

function freeFlight() {
  // The engine owns the bridge. Try the known names, then let it listen for the
  // event if it prefers its own wiring.
  const action = window.__openSky?.ui?.freeFlight || window.__openSky?.ui?.fly ||
    window.__openSky?.startFreeFlight || window.__openSky?.startFlight;
  if (typeof action === 'function') {
    if (ui) ui.classList.add('is-hidden');
    call(action);
    return;
  }
  window.dispatchEvent(new CustomEvent('arena:freeflight'));
}

// --- account helpers ---------------------------------------------------------
function accountStats() {
  const stats = call(playerStats);
  if (stats && typeof stats === 'object') return stats;
  const account = call(currentAccount) || {};
  return account.stats || {};
}
function rankOf(stats) {
  return stats.rank || stats.rankName || 'ROOKIE';
}
function levelOf(stats) {
  return Math.max(1, Math.round(num(stats.level, 1)));
}
function friendsOnline() {
  return (call(listFriends) || []).filter((friend) => friend && friend.online).length;
}

// --- mount -------------------------------------------------------------------
function mount() {
  if (mounted) return;
  const root = document.getElementById('arena-root') || document.body;
  ui = el('div', 'arena-ui');
  ui.id = 'arena-ui';
  root.append(ui);

  for (const name of ['home', 'auth', 'queue', 'friends', 'results']) {
    const section = el('section', 'arena-screen');
    section.dataset.screen = name;
    section.setAttribute('aria-label', name + ' screen');
    screens[name] = section;
    ui.append(section);
  }
  buildHome(screens.home);
  buildAuth(screens.auth);
  buildQueue(screens.queue);
  buildFriends(screens.friends);
  buildResults(screens.results);

  hud = el('div', 'arena-hud');
  hud.id = 'arena-hud';
  hud.setAttribute('aria-live', 'polite');
  buildHud(hud);
  document.body.append(hud);

  mounted = true;
  onAccountChange(() => {
    renderHome();
    if (state.active === 'friends') renderFriends();
  });
  onArenaUpdate(() => {
    syncStatus();
    if (state.active === 'home') updateHomeLive();
    if (state.active === 'queue') renderQueue();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const field = screens.friends?.querySelector('.arena-add-input');
    if (field && document.activeElement === field) field.blur();
  });
}

// --- brand block -------------------------------------------------------------
function brandBlock(compact) {
  const block = el('div', compact ? 'arena-brand is-compact' : 'arena-brand');
  block.append(el('span', 'arena-brand-mark', 'OS'));
  const text = el('div', 'arena-brand-text');
  text.append(el('span', 'arena-brand-name', 'OPEN SKY'));
  text.append(el('span', 'arena-brand-sub', 'ARENA'));
  block.append(text);
  return block;
}

// --- home --------------------------------------------------------------------
function buildHome(screen) {
  screen.append(buildHomeBar());

  const body = el('div', 'arena-home-body');
  screen.append(body);

  const signedOut = el('div', 'arena-signedout is-hidden');
  signedOut.append(el('h2', 'arena-signedout-title', 'SIGN IN TO FLY'));
  signedOut.append(el('p', 'arena-muted', 'Make a pilot account to queue for 1v1 and 2v2 matches and to keep your friends list.'));
  const createButton = el('button', 'arena-btn arena-btn-primary', 'CREATE ACCOUNT');
  createButton.type = 'button';
  on(createButton, 'click', () => openAuth('create'));
  const signInButton = el('button', 'arena-btn arena-btn-ghost', 'SIGN IN');
  signInButton.type = 'button';
  on(signInButton, 'click', () => openAuth('signin'));
  const actions = el('div', 'arena-signedout-actions');
  actions.append(createButton, signInButton);
  signedOut.append(actions);
  body.append(signedOut);

  const modeGrid = el('div', 'arena-mode-grid is-hidden');
  refs.modeGrid = modeGrid;
  modeGrid.append(buildModeCard('1v1'), buildModeCard('2v2'));
  body.append(modeGrid);

  const quick = el('div', 'arena-quick');
  const freeBtn = quickButton('FREE FLIGHT', 'Solo patrol over the islands', () => freeFlight());
  const hangarBtn = quickButton('HANGAR', 'Change aircraft', () => enginePage('hangar'));
  const missionsBtn = quickButton('MISSIONS', 'Contract board', () => enginePage('missions'));
  const friendsBtn = quickButton('FRIENDS', 'Add pilots', () => showScreen('friends'));
  const friendsBadge = el('span', 'arena-badge is-hidden', '0');
  friendsBtn.append(friendsBadge);
  refs.friendsBadge = friendsBadge;
  const settingsBtn = quickButton('SETTINGS', 'Graphics and sound', () => enginePage('settings'));
  quick.append(freeBtn, hangarBtn, missionsBtn, friendsBtn, settingsBtn);
  body.append(quick);

  const statsStrip = el('div', 'arena-stats');
  refs.stats = statsStrip;
  body.append(statsStrip);

  const statusLine = el('p', 'arena-status-line');
  refs.statusLine = statusLine;
  screen.append(statusLine);
}

function buildHomeBar() {
  const bar = el('header', 'arena-topbar');
  bar.append(brandBlock(false));
  const chipSlot = el('div', 'arena-chip-slot');
  refs.chipSlot = chipSlot;
  bar.append(chipSlot);
  return bar;
}

function accountChip(account) {
  const stats = accountStats();
  const chip = el('div', 'arena-chip');
  chip.append(el('span', 'arena-avatar', initials(account?.callsign || account?.handle)));
  const text = el('div', 'arena-chip-text');
  text.append(el('b', 'arena-chip-name', String(account?.callsign || account?.handle || 'PILOT').toUpperCase()));
  text.append(el('small', 'arena-chip-meta', rankOf(stats) + ' · LV ' + levelOf(stats)));
  chip.append(text);
  const credits = el('span', 'arena-chip-credits');
  credits.append(el('i', 'arena-credits-mark', ''));
  credits.append(el('b', null, money(walletCredits(stats))));
  chip.append(credits);
  const out = el('button', 'arena-chip-out', 'SIGN OUT');
  out.type = 'button';
  on(out, 'click', () => {
    call(disconnect);
    call(signOut);
    showScreen('auth');
  });
  chip.append(out);
  return chip;
}

function buildModeCard(mode) {
  const card = el('article', 'arena-mode-card');
  card.dataset.mode = mode;
  const top = el('div', 'arena-mode-top');
  top.append(el('span', 'arena-mode-tag', 'LIVE AIR COMBAT'));
  const waiting = el('span', 'arena-mode-waiting');
  waiting.append(el('i', 'arena-dot'));
  const waitingCount = el('b', null, '0');
  waiting.append(waitingCount, document.createTextNode(' WAITING'));
  top.append(waiting);
  card.append(top);

  const title = el('h2', 'arena-mode-title');
  const left = el('span', null, mode === '1v1' ? '1' : '2');
  const versus = el('em', null, 'V');
  const right = el('span', null, mode === '1v1' ? '1' : '2');
  title.append(left, versus, right);
  card.append(title);
  card.append(el('p', 'arena-mode-copy', MODE_COPY[mode]));

  const meta = el('div', 'arena-mode-meta');
  meta.append(el('span', null, MODE_NEEDED[mode] + ' PILOTS'));
  meta.append(el('span', null, '5 KILLS OR 4:00'));
  card.append(meta);

  const find = el('button', 'arena-btn arena-btn-primary arena-find', 'FIND MATCH');
  find.type = 'button';
  on(find, 'click', () => startQueue(mode));
  card.append(find);

  refs['waiting_' + mode] = waitingCount;
  return card;
}

function quickButton(label, note, action) {
  const button = el('button', 'arena-quick-btn');
  button.type = 'button';
  button.append(el('b', null, label));
  button.append(el('small', null, note));
  on(button, 'click', action);
  return button;
}

function renderHome() {
  if (!mounted) return;
  const signed = call(isSignedIn) === true;
  const account = call(currentAccount);
  clear(refs.chipSlot);
  if (signed && account) {
    refs.chipSlot.append(accountChip(account));
  } else {
    const button = el('button', 'arena-btn arena-btn-primary arena-chip-signin', 'SIGN IN');
    button.type = 'button';
    on(button, 'click', () => openAuth('signin'));
    refs.chipSlot.append(button);
  }
  screens.home?.querySelector('.arena-signedout')?.classList.toggle('is-hidden', signed);
  refs.modeGrid?.classList.toggle('is-hidden', !signed);
  refs.stats?.classList.toggle('is-hidden', !signed);
  if (signed) renderStats();
  updateHomeLive();
}

function renderStats() {
  const stats = accountStats();
  clear(refs.stats);
  const cells = [
    ['MATCHES', money(stats.matches)],
    ['WINS', money(stats.wins)],
    ['K / D', money(stats.kills) + ' / ' + money(stats.deaths)],
    ['RANK', rankOf(stats)],
    ['LEVEL', levelOf(stats)],
    ['CREDITS', money(walletCredits(stats))]
  ];
  for (const [label, value] of cells) {
    const cell = el('div', 'arena-stat');
    cell.append(el('small', null, label));
    cell.append(el('b', null, value));
    refs.stats.append(cell);
  }
}

function queueCountFor(mode) {
  const counts = arena?.queueCount;
  if (Number.isFinite(Number(counts))) return Math.max(0, Number(counts));
  if (counts && typeof counts === 'object') return Math.max(0, num(counts[mode]));
  const list = arena?.queue?.[mode];
  if (Array.isArray(list)) return list.length;
  const roster = Array.isArray(arena?.roster) ? arena.roster : [];
  return roster.filter((pilot) => pilot && pilot.ready && pilot.mode === mode).length;
}

function updateHomeLive() {
  if (!refs.statusLine) return;
  for (const mode of ['1v1', '2v2']) {
    const node = refs['waiting_' + mode];
    if (node) node.textContent = String(queueCountFor(mode));
  }
  const online = friendsOnline();
  if (refs.friendsBadge) {
    refs.friendsBadge.textContent = String(online);
    refs.friendsBadge.classList.toggle('is-hidden', online === 0);
  }
  const code = arena?.roomCode || 'arena-hub';
  const status = String(arena?.netStatus || arena?.status || 'offline').toUpperCase();
  refs.statusLine.replaceChildren();
  refs.statusLine.append(el('i', 'arena-dot ' + (status === 'ONLINE' || status === 'HUB' || status === 'LIVE' ? 'is-live' : '')));
  refs.statusLine.append(document.createTextNode('ROOM ' + code.toUpperCase() + ' · ' + status));
  // A blocked network is named on the home screen too, not only in the queue.
  if (status === 'ERROR' && arena?.error) {
    refs.statusLine.append(document.createTextNode(' · ' + arena.error));
  }
}

// --- auth --------------------------------------------------------------------
function openAuth(mode) {
  state.authMode = mode || 'signin';
  setAuthError('');
  syncAuthMode();
  showScreen('auth');
}

function buildAuth(screen) {
  const card = el('div', 'arena-auth-card');
  const head = el('div', 'arena-auth-head');
  head.append(brandBlock(true));
  const close = el('button', 'arena-link', 'BACK');
  close.type = 'button';
  on(close, 'click', () => showScreen('home'));
  head.append(close);
  card.append(head);

  const tabs = el('div', 'arena-tabs');
  refs.tabSignin = el('button', 'arena-tab is-active', 'SIGN IN');
  refs.tabCreate = el('button', 'arena-tab', 'CREATE ACCOUNT');
  for (const tab of [refs.tabSignin, refs.tabCreate]) tab.type = 'button';
  on(refs.tabSignin, 'click', () => openAuth('signin'));
  on(refs.tabCreate, 'click', () => openAuth('create'));
  tabs.append(refs.tabSignin, refs.tabCreate);
  card.append(tabs);

  const form = el('form', 'arena-form');
  form.noValidate = true;

  const handleField = field('PILOT HANDLE', 'handle', 'text', 'im2skibidi', 'lowercase letters, numbers, underscore; 3 to 16');
  refs.authHandle = handleField.input;
  form.append(handleField.row);

  const callsignField = field('CALLSIGN', 'callsign', 'text', 'FALCON', 'name shown in the air; 2 to 14');
  refs.authCallsign = callsignField.input;
  refs.callsignRow = callsignField.row;
  form.append(callsignField.row);

  const passwordField = field('PASSWORD', 'password', 'password', '', 'at least 4 characters');
  refs.authPassword = passwordField.input;
  form.append(passwordField.row);

  refs.authError = el('p', 'arena-error');
  refs.authError.setAttribute('role', 'alert');
  form.append(refs.authError);

  refs.authSubmit = el('button', 'arena-btn arena-btn-primary arena-submit', 'SIGN IN');
  refs.authSubmit.type = 'submit';
  form.append(refs.authSubmit);

  const note = el('p', 'arena-note', 'This account is stored on this device only. Your password is never sent anywhere.');
  form.append(note);

  on(form, 'submit', submitAuth);
  card.append(form);
  screen.append(card);
}

function field(label, name, type, placeholder, hint) {
  const row = el('label', 'arena-field');
  row.htmlFor = 'arena-' + name;
  row.append(el('span', 'arena-field-label', label));
  const input = el('input', 'arena-input');
  input.id = 'arena-' + name;
  input.name = name;
  input.type = type;
  input.placeholder = placeholder || '';
  input.autocomplete = type === 'password' ? 'current-password' : 'off';
  input.spellcheck = false;
  row.append(input);
  if (hint) row.append(el('small', 'arena-field-hint', hint));
  return { row, input };
}

function syncAuthMode() {
  const creating = state.authMode === 'create';
  refs.tabSignin?.classList.toggle('is-active', !creating);
  refs.tabCreate?.classList.toggle('is-active', creating);
  refs.callsignRow?.classList.toggle('is-hidden', !creating);
  if (refs.authSubmit) refs.authSubmit.textContent = creating ? 'CREATE PILOT' : 'SIGN IN';
  if (refs.authPassword) refs.authPassword.autocomplete = creating ? 'new-password' : 'current-password';
}

function setAuthError(text) {
  if (!refs.authError) return;
  refs.authError.textContent = text || '';
  refs.authError.classList.toggle('is-visible', Boolean(text));
}

function setAuthBusy(busy) {
  state.authBusy = busy;
  if (!refs.authSubmit) return;
  refs.authSubmit.disabled = busy;
  refs.authSubmit.classList.toggle('is-busy', busy);
  refs.authSubmit.textContent = busy ? 'WORKING' : state.authMode === 'create' ? 'CREATE PILOT' : 'SIGN IN';
}

async function submitAuth(event) {
  event.preventDefault();
  if (state.authBusy) return;
  const creating = state.authMode === 'create';
  const handle = String(refs.authHandle?.value || '').trim();
  const callsign = String(refs.authCallsign?.value || '').trim();
  const password = String(refs.authPassword?.value || '');
  if (!handle || !password || (creating && !callsign)) {
    setAuthError('Fill every field to continue.');
    return;
  }
  setAuthError('');
  setAuthBusy(true);
  let result = null;
  try {
    result = creating
      ? await createAccount({ handle, callsign, password })
      : await signIn({ handle, password });
  } catch (error) {
    result = { ok: false, error: 'The account could not be saved on this device.' };
    console.warn('[arena] auth failed', error);
  }
  setAuthBusy(false);
  if (!result || result.ok !== true) {
    setAuthError(result?.error || 'That did not work. Check your details.');
    return;
  }
  if (refs.authPassword) refs.authPassword.value = '';
  const account = call(currentAccount);
  showScreen('home');
  renderHome();
  call(connect, { callsign: account?.callsign || callsign || 'PILOT', planeId: 'skyhawk' });
}

// --- queue -------------------------------------------------------------------
function buildQueue(screen) {
  const wrap = el('div', 'arena-queue');
  const top = el('div', 'arena-queue-top');
  const back = el('button', 'arena-link', 'BACK');
  back.type = 'button';
  on(back, 'click', () => { call(leaveQueue); showScreen('home'); });
  top.append(brandBlock(true), back);
  wrap.append(top);

  wrap.append(el('p', 'arena-eyebrow', 'MATCHMAKING'));
  refs.queueTitle = el('h2', 'arena-queue-title', '1V1 DUEL');
  wrap.append(refs.queueTitle);
  refs.queueModeNote = el('p', 'arena-muted', '');
  wrap.append(refs.queueModeNote);
  refs.queueNotice = el('p', 'arena-notice is-bad');
  wrap.append(refs.queueNotice);

  const search = el('div', 'arena-search');
  const bars = el('div', 'arena-search-bars');
  for (let i = 0; i < 5; i++) bars.append(el('i'));
  search.append(bars);
  refs.queueClock = el('b', 'arena-search-clock', '0:00');
  search.append(el('span', 'arena-muted', 'SEARCHING'), refs.queueClock);
  wrap.append(search);

  refs.queueRosterLabel = el('p', 'arena-eyebrow', 'PILOTS READY');
  wrap.append(refs.queueRosterLabel);
  refs.queueRoster = el('div', 'arena-roster');
  wrap.append(refs.queueRoster);

  const foot = el('div', 'arena-queue-foot');
  const cancel = el('button', 'arena-btn arena-btn-ghost', 'CANCEL');
  cancel.type = 'button';
  on(cancel, 'click', () => { call(leaveQueue); showScreen('home'); });
  const invite = el('button', 'arena-btn arena-btn-ghost', 'INVITE FRIENDS');
  invite.type = 'button';
  on(invite, 'click', () => showScreen('friends'));
  foot.append(cancel, invite);
  wrap.append(foot);
  wrap.append(el('p', 'arena-note', 'A match starts on its own when enough pilots are ready. Keep this screen open.'));
  screen.append(wrap);
}

function renderQueue() {
  if (!mounted) return;
  const mode = arena?.mode || state.queueMode || '1v1';
  if (refs.queueTitle) refs.queueTitle.textContent = MODE_LABEL[mode] || 'MATCH';
  if (refs.queueModeNote) {
    refs.queueModeNote.textContent = mode === '2v2'
      ? 'Four pilots, two flights. Teams are set when the match starts.'
      : 'Two pilots. One winner.';
  }
  if (refs.queueNotice) {
    refs.queueNotice.textContent = state.queueNotice || '';
    refs.queueNotice.classList.toggle('is-visible', Boolean(state.queueNotice));
  }
  if (refs.queueClock) {
    refs.queueClock.classList.toggle('is-idle', String(arena?.status) !== 'queued');
  }
  const roster = Array.isArray(arena?.roster) ? arena.roster.filter((pilot) => pilot && pilot.mode === mode && pilot.ready) : [];
  if (refs.queueRosterLabel) refs.queueRosterLabel.textContent = 'PILOTS READY · ' + roster.length + ' / ' + MODE_NEEDED[mode];
  clear(refs.queueRoster);
  if (!roster.length) {
    refs.queueRoster.append(el('p', 'arena-empty', 'No pilots waiting yet. Invite a friend to fill the flight.'));
  }
  for (const pilot of roster) {
    const row = el('div', 'arena-roster-row' + (pilot.isMe ? ' is-me' : ''));
    row.append(el('span', 'arena-avatar is-small', initials(pilot.callsign || pilot.handle)));
    const text = el('div', 'arena-roster-text');
    text.append(el('b', null, String(pilot.callsign || pilot.handle || 'PILOT').toUpperCase()));
    const teamLine = String(arena?.status) === 'live'
      ? 'TEAM ' + (TEAM_NAMES[pilot.team] || 'ALPHA')
      : 'IN QUEUE';
    text.append(el('small', null, teamLine + (pilot.isMe ? ' · YOU' : '')));
    row.append(text);
    row.append(el('span', 'arena-ready', 'READY'));
    refs.queueRoster.append(row);
  }
  if (!state.queueStartedAt) state.queueStartedAt = Date.now();
  updateQueueClock();
}

function updateQueueClock() {
  if (!refs.queueClock) return;
  const elapsed = state.queueStartedAt ? Date.now() - state.queueStartedAt : 0;
  refs.queueClock.textContent = clock(elapsed);
}

async function ensureConnected() {
  // The room opens in the background. Wait for it instead of failing the click:
  // a pilot who presses FIND MATCH the moment the menu appears still gets a match.
  // The public brokers answer in about six seconds, sometimes later. The loop
  // waits thirty seconds instead of five, because a pilot who presses FIND MATCH
  // before the room is open must not be sent back to the menu.
  const callsign = call(currentAccount)?.callsign || 'PILOT';
  for (let attempt = 0; attempt < 100; attempt++) {
    const status = String(arena?.status || 'offline');
    if (status === 'hub' || status === 'queued' || status === 'live') return true;
    // The room is already opening, so wait for it; a second call only renames.
    if (status !== 'connecting') {
      const ok = await call(connect, { callsign, planeId: 'skyhawk' });
      if (ok === true) return true;
    }
    if (status === 'results') return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function startQueue(mode) {
  if (call(isSignedIn) !== true) {
    openAuth('signin');
    return;
  }
  state.queueMode = mode;
  state.queueStartedAt = Date.now();
  state.queueNotice = '';
  showScreen('queue');
  const ready = await ensureConnected();
  if (!ready) {
    // The room module knows why it failed; show that, so a blocked network is
    // not hidden behind a general message.
    state.queueNotice = String(arena?.error || '') || 'The arena room did not open. This network may block it. Try another network.';
    renderQueue();
    return;
  }
  const started = call(queue, mode);
  if (started === false) {
    state.queueNotice = arena?.error || 'The arena room did not open. Try again in a moment.';
    renderQueue();
  }
}

// --- friends -----------------------------------------------------------------
function buildFriends(screen) {
  const wrap = el('div', 'arena-friends');
  const top = el('div', 'arena-queue-top');
  const back = el('button', 'arena-link', 'BACK');
  back.type = 'button';
  on(back, 'click', () => showScreen('home'));
  top.append(brandBlock(true), back);
  wrap.append(top);

  wrap.append(el('p', 'arena-eyebrow', 'YOUR SQUAD'));
  wrap.append(el('h2', 'arena-page-title', 'FRIENDS'));
  wrap.append(el('p', 'arena-muted', 'Share your pilot code. A friend adds it, and you show as online while you are in the arena.'));

  const codeBox = el('div', 'arena-code');
  const codeText = el('div', 'arena-code-text');
  codeText.append(el('small', null, 'YOUR PILOT CODE'));
  refs.codeValue = el('b', null, 'OSKY-0000');
  codeText.append(refs.codeValue);
  codeBox.append(codeText);
  refs.copyButton = el('button', 'arena-btn arena-btn-ghost', 'COPY CODE');
  refs.copyButton.type = 'button';
  on(refs.copyButton, 'click', copyCode);
  codeBox.append(refs.copyButton);
  wrap.append(codeBox);

  const add = el('form', 'arena-add');
  refs.addInput = el('input', 'arena-add-input arena-input');
  refs.addInput.type = 'text';
  refs.addInput.placeholder = 'PILOT CODE OR HANDLE';
  refs.addInput.setAttribute('aria-label', 'Pilot code or handle to add');
  refs.addInput.autocomplete = 'off';
  refs.addInput.spellcheck = false;
  const addButton = el('button', 'arena-btn arena-btn-primary', 'ADD');
  addButton.type = 'submit';
  add.append(refs.addInput, addButton);
  on(add, 'submit', (event) => {
    event.preventDefault();
    submitFriendAdd();
  });
  wrap.append(add);
  refs.friendNotice = el('p', 'arena-notice');
  refs.friendNotice.setAttribute('role', 'status');
  wrap.append(refs.friendNotice);

  refs.friendList = el('div', 'arena-friend-list');
  wrap.append(refs.friendList);

  const foot = el('div', 'arena-friends-foot');
  const dj = el('button', 'arena-link danger', 'SIGN OUT');
  dj.type = 'button';
  on(dj, 'click', () => { call(disconnect); call(signOut); showScreen('auth'); });
  const settings = el('button', 'arena-link', 'SETTINGS');
  settings.type = 'button';
  on(settings, 'click', () => enginePage('settings'));
  foot.append(settings, dj);
  wrap.append(foot);
  screen.append(wrap);
}

function renderFriends() {
  if (!mounted) return;
  if (refs.codeValue) refs.codeValue.textContent = String(call(accountCode) || 'OSKY-0000');
  const friends = call(listFriends) || [];
  if (refs.friendNotice) {
    refs.friendNotice.textContent = state.friendNotice || '';
    refs.friendNotice.classList.toggle('is-visible', Boolean(state.friendNotice));
    refs.friendNotice.classList.toggle('is-bad', state.friendNoticeBad);
  }
  clear(refs.friendList);
  if (!friends.length) {
    const empty = el('div', 'arena-empty-card');
    empty.append(el('b', null, 'NO FRIENDS YET'));
    empty.append(el('p', null, 'Add a pilot code above. Friends can be invited to your next match.'));
    refs.friendList.append(empty);
    return;
  }
  for (const friend of friends) {
    const row = el('div', 'arena-friend' + (friend.online ? ' is-online' : ''));
    row.append(el('span', 'arena-avatar', initials(friend.callsign || friend.handle)));
    const text = el('div', 'arena-friend-text');
    const name = el('b', null, String(friend.callsign || friend.handle || 'PILOT').toUpperCase());
    text.append(name);
    const meta = el('small');
    meta.append(el('i', 'arena-dot ' + (friend.online ? 'is-live' : '')));
    meta.append(document.createTextNode(' ' + String(friend.handle || '') + ' · ' + (friend.online ? 'ONLINE' : 'OFFLINE')));
    text.append(meta);
    row.append(text);

    const actions = el('div', 'arena-friend-actions');
    const accountId = friend.id || friend.code;
    const friendKey = friend.id || friend.code;
    if (friend.status === 'incoming') {
      const accept = el('button', 'arena-btn arena-btn-primary is-tiny', 'ACCEPT');
      accept.type = 'button';
      on(accept, 'click', () => {
        call(acceptFriend, friendKey);
        call(acceptFriendRequest, accountId);
        state.friendNotice = 'You are now friends with ' + String(friend.callsign || friend.handle || 'that pilot') + '.';
        state.friendNoticeBad = false;
        renderFriends();
      });
      const decline = el('button', 'arena-btn arena-btn-ghost is-tiny', 'DECLINE');
      decline.type = 'button';
      on(decline, 'click', () => { call(declineFriend, friendKey); renderFriends(); });
      actions.append(accept, decline);
    } else {
      if (friend.online && accountId) {
        const invite = el('button', 'arena-btn arena-btn-ghost is-tiny', 'INVITE');
        invite.type = 'button';
        on(invite, 'click', () => {
          const sent = call(inviteFriend, accountId);
          state.friendNotice = sent === false
            ? 'That pilot cannot be invited yet. Ask them to accept your request first.'
            : 'Invite sent to ' + String(friend.callsign || friend.handle || 'your friend') + '.';
          state.friendNoticeBad = sent === false;
          renderFriends();
        });
        actions.append(invite);
      }
      const remove = el('button', 'arena-btn arena-btn-ghost is-tiny danger', 'REMOVE');
      remove.type = 'button';
      on(remove, 'click', () => { call(removeFriend, friendKey); renderFriends(); });
      actions.append(remove);
    }
    row.append(actions);
    refs.friendList.append(row);
  }
}

function submitFriendAdd() {
  const value = String(refs.addInput?.value || '').trim();
  if (!value) return;
  const result = call(addFriend, value);
  if (!result || result.ok !== true) {
    state.friendNotice = result?.error || 'That code did not match a pilot.';
    state.friendNoticeBad = true;
    renderFriends();
    return;
  }
  call(sendFriendRequest, value);
  state.friendNotice = 'Request sent. It shows here once that pilot accepts.';
  state.friendNoticeBad = false;
  if (refs.addInput) refs.addInput.value = '';
  renderFriends();
}

async function copyCode() {
  const code = String(call(accountCode) || '');
  if (!code) return;
  let copied = false;
  try {
    await navigator.clipboard.writeText(code);
    copied = true;
  } catch {
    // Clipboard permissions are often missing on plain http, so fall back.
    const helper = el('textarea', 'arena-copy-helper');
    helper.value = code;
    document.body.append(helper);
    helper.select();
    try { copied = document.execCommand('copy'); } catch { copied = false; }
    helper.remove();
  }
  if (refs.copyButton) {
    refs.copyButton.textContent = copied ? 'COPIED' : 'COPY FAILED';
    setTimeout(() => { if (refs.copyButton) refs.copyButton.textContent = 'COPY CODE'; }, 1600);
  }
}

// --- results -----------------------------------------------------------------
function buildResults(screen) {
  const wrap = el('div', 'arena-results');
  refs.verdict = el('p', 'arena-verdict', 'VICTORY');
  wrap.append(refs.verdict);
  refs.resultsMode = el('p', 'arena-eyebrow', '1V1 DUEL');
  wrap.append(refs.resultsMode);
  refs.resultsScore = el('div', 'arena-results-score');
  wrap.append(refs.resultsScore);

  refs.resultsGrid = el('div', 'arena-results-grid');
  wrap.append(refs.resultsGrid);

  refs.resultsNote = el('p', 'arena-note', '');
  wrap.append(refs.resultsNote);

  const actions = el('div', 'arena-results-actions');
  refs.againButton = el('button', 'arena-btn arena-btn-primary', 'PLAY AGAIN');
  refs.againButton.type = 'button';
  on(refs.againButton, 'click', () => {
    const mode = arena?.results?.mode || arena?.mode || state.queueMode;
    clearResults();
    startQueue(mode);
  });
  const home = el('button', 'arena-btn arena-btn-ghost', 'HOME');
  home.type = 'button';
  on(home, 'click', exitHome);
  actions.append(refs.againButton, home);
  wrap.append(actions);
  screen.append(wrap);
}

function clearResults() {
  call(dismissResults);
  if (arena && arena.status === 'results') arena.status = 'hub';
}

function exitHome() {
  clearResults();
  hideHud();
  showScreen('home');
  engine('home');
}

function renderResults() {
  if (!mounted) return;
  const result = arena?.results || {};
  const win = result.win === true;
  refs.verdict.textContent = win ? 'VICTORY' : 'DEFEAT';
  refs.verdict.classList.toggle('is-win', win);
  refs.verdict.classList.toggle('is-loss', !win);
  refs.resultsMode.textContent = MODE_LABEL[result.mode || arena?.mode] || 'MATCH';
  clear(refs.resultsScore);
  const score = Array.isArray(result.scores) ? result.scores : Array.isArray(result.score) ? result.score : [0, 0];
  const myTeam = num(result.team, num(arena?.me?.team, 0));
  const mine = num(score[myTeam === 1 ? 1 : 0]);
  const theirs = num(score[myTeam === 1 ? 0 : 1]);
  refs.resultsScore.append(el('b', null, String(mine)));
  refs.resultsScore.append(el('span', null, 'V'));
  refs.resultsScore.append(el('b', null, String(theirs)));
  clear(refs.resultsGrid);
  const cells = [
    ['KILLS', money(result.kills)],
    ['DEATHS', money(result.deaths)],
    ['XP', '+' + money(result.xpGain)],
    ['CREDITS', '+' + money(result.credits)]
  ];
  for (const [label, value] of cells) {
    const cell = el('div', 'arena-result-cell');
    cell.append(el('small', null, label));
    cell.append(el('b', null, value));
    refs.resultsGrid.append(cell);
  }
  refs.resultsNote.textContent = result.reason === 'forfeit'
    ? 'You left the match before the last kill.'
    : result.reason === 'time'
      ? 'The clock ran out. The higher score takes the round.'
      : 'First flight to five kills takes the round.';
}

// --- in-match HUD ------------------------------------------------------------
function buildHud(node) {
  const top = el('div', 'arena-hud-top');
  const mode = el('div', 'arena-hud-mode');
  refs.hudMode = mode;
  top.append(mode);

  const board = el('div', 'arena-hud-board');
  const mine = el('div', 'arena-side is-mine');
  refs.hudMineName = el('span', null, 'ALPHA');
  refs.hudMineScore = el('b', null, '0');
  mine.append(refs.hudMineName, refs.hudMineScore);
  const centre = el('div', 'arena-hud-centre');
  refs.hudClock = el('b', null, '4:00');
  centre.append(refs.hudClock, el('small', null, 'TIME'));
  const theirs = el('div', 'arena-side');
  refs.hudEnemyName = el('span', null, 'BRAVO');
  refs.hudEnemyScore = el('b', null, '0');
  theirs.append(refs.hudEnemyName, refs.hudEnemyScore);
  board.append(mine, centre, theirs);
  top.append(board);

  const leave = el('button', 'arena-hud-leave', 'LEAVE');
  leave.type = 'button';
  on(leave, 'click', () => {
    call(leaveMatch);
    setTimeout(() => {
      if (arena?.status !== 'live') {
        hideHud();
        showScreen('home');
      }
    }, 700);
  });
  top.append(leave);
  node.append(top);

  const bottom = el('div', 'arena-hud-bottom');
  const shield = el('div', 'arena-shield');
  const shieldHead = el('div', 'arena-shield-head');
  shieldHead.append(el('span', null, 'SHIELD'));
  refs.hudShieldValue = el('b', null, '100');
  shieldHead.append(refs.hudShieldValue);
  shield.append(shieldHead);
  const track = el('div', 'arena-shield-track');
  refs.hudShieldFill = el('i', 'arena-shield-fill');
  track.append(refs.hudShieldFill);
  shield.append(track);
  const kd = el('div', 'arena-hud-kd');
  kd.append(document.createTextNode('KILLS '));
  refs.hudKills = el('b', null, '0');
  kd.append(refs.hudKills, document.createTextNode(' · DEATHS '));
  refs.hudDeaths = el('b', null, '0');
  kd.append(refs.hudDeaths);
  shield.append(kd);
  bottom.append(shield);

  refs.hudFeed = el('div', 'arena-killfeed');
  bottom.append(refs.hudFeed);
  node.append(bottom);
}

function renderHud() {
  if (!mounted) return;
  const meTeam = num(arena?.match?.team, num(arena?.me?.team, 0));
  const enemyTeam = meTeam === 0 ? 1 : 0;
  const score = Array.isArray(arena?.match?.scores) ? arena.match.scores : [0, 0];
  if (refs.hudMode) refs.hudMode.textContent = MODE_LABEL[arena?.match?.mode || arena?.mode] || 'MATCH';
  if (refs.hudMineName) refs.hudMineName.textContent = TEAM_NAMES[meTeam];
  if (refs.hudEnemyName) refs.hudEnemyName.textContent = TEAM_NAMES[enemyTeam];
  if (refs.hudMineScore) refs.hudMineScore.textContent = String(num(score[meTeam]));
  if (refs.hudEnemyScore) refs.hudEnemyScore.textContent = String(num(score[enemyTeam]));
  const left = num(arena?.match?.timeLeft, num(arena?.timeLeft, 240000));
  if (refs.hudClock) refs.hudClock.textContent = clock(left);
  const shield = Math.max(0, Math.min(100, num(arena?.me?.shield, 100)));
  if (refs.hudShieldValue) refs.hudShieldValue.textContent = String(Math.round(shield));
  if (refs.hudShieldFill) {
    refs.hudShieldFill.style.width = shield + '%';
    refs.hudShieldFill.classList.toggle('is-low', shield <= 30);
  }
  if (refs.hudKills) refs.hudKills.textContent = String(num(arena?.me?.kills));
  if (refs.hudDeaths) refs.hudDeaths.textContent = String(num(arena?.me?.deaths));
  const feed = Array.isArray(arena?.feed) ? arena.feed.slice(0, 4) : [];
  if (refs.hudFeed) {
    clear(refs.hudFeed);
    for (const entry of feed) {
      const text = typeof entry === 'string' ? entry : entry?.text;
      if (!text) continue;
      const line = el('div', 'arena-feed-line');
      line.append(el('i', 'arena-dot is-hot'));
      line.append(el('span', null, String(text)));
      refs.hudFeed.append(line);
    }
  }
}

function showHud() {
  if (!hud) return;
  state.hudLive = true;
  hud.classList.add('is-live');
  document.body.classList.add('arena-match');
  renderHud();
  if (!hudTicker) hudTicker = setInterval(() => { if (state.hudLive) renderHud(); }, 250);
}

function hideHud() {
  state.hudLive = false;
  if (hud) hud.classList.remove('is-live');
  document.body.classList.remove('arena-match');
  if (hudTicker) { clearInterval(hudTicker); hudTicker = 0; }
}

// --- screen and status control ----------------------------------------------
function showScreen(name) {
  mount();
  state.active = name;
  for (const [key, node] of Object.entries(screens)) node.classList.toggle('is-active', key === name);
  if (ui) ui.classList.remove('is-hidden');
  if (name === 'home') renderHome();
  if (name === 'auth') syncAuthMode();
  if (name === 'queue') renderQueue();
  if (name === 'friends') renderFriends();
  if (name === 'results') renderResults();
  if (name !== 'queue' && queueTicker) { clearInterval(queueTicker); queueTicker = 0; }
  if (name === 'queue' && !queueTicker) {
    queueTicker = setInterval(() => { if (state.active === 'queue') updateQueueClock(); }, 500);
  }
}

function hideScreens() {
  state.active = '';
  for (const node of Object.values(screens)) node.classList.remove('is-active');
  if (ui) ui.classList.add('is-hidden');
}

function syncStatus() {
  mount();
  const status = String(arena?.status || 'offline');
  const previous = state.status;
  state.status = status;
  if (status === 'queued') state.queueNotice = '';
  if (status === 'live') {
    hideScreens();
    showHud();
    return;
  }
  hideHud();
  if (status === 'results') {
    if (previous !== 'results') {
      hideScreens();
      showScreen('results');
    }
    return;
  }
  if (status === 'queued') {
    if (state.active !== 'queue' && !state.active) {
      state.queueStartedAt = state.queueStartedAt || Date.now();
      showScreen('queue');
    }
    return;
  }
  if (previous === 'live' || previous === 'results') {
    showScreen('home');
  }
}

// --- public API --------------------------------------------------------------
export function boot() {
  mount();
  const signed = call(isSignedIn) === true;
  renderHome();
  if (!signed) {
    showScreen('auth');
    return;
  }
  showScreen('home');
  const account = call(currentAccount);
  call(connect, { callsign: account?.callsign || 'PILOT', planeId: 'skyhawk' });
}

export function showHome() {
  mount();
  renderHome();
  // Leaving the cockpit through Pause, Main menu ends a live match as a
  // forfeit instead of leaving it running in the background.
  if (String(arena?.status) === 'live') call(leaveMatch);
  if (String(arena?.status) === 'results') {
    // The match just ended and the engine stepped out of the cockpit: the result
    // card stays up until the pilot picks the next action.
    showScreen('results');
    return;
  }
  showScreen(call(isSignedIn) === true ? 'home' : 'auth');
}

export function showResults(result) {
  mount();
  if (result && arena) arena.results = result;
  showScreen('results');
}

// The engine Settings page edits the callsign; keep the pilot account in step.
window.__arenaSetCallsign = (name) => {
  const result = call(setCallsign, name);
  if (result && result.ok) {
    const account = call(currentAccount);
    call(connect, { callsign: account?.callsign || name });
  }
  return result;
};
window.__arenaUI = { boot, showHome, showResults };
