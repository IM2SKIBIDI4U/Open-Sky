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
  currentAccount, ensureLocalPilot, accountCode,
  setCallsign, listFriends, addFriend, acceptFriend, declineFriend, removeFriend,
  playerStats, onChange as onAccountChange
} from './accounts.js?v=3';
import {
  arena, onArenaUpdate, connect, queue, leaveQueue, leaveMatch,
  sendFriendRequest, acceptFriendRequest, inviteFriend, dismissResults,
  joinParty, leaveParty, newPartyRoom, partyRoomCode, setChatAllowed, currentRoom, partyMembers,
  syncRoomData as syncArenaRoom, setInviteRoom, portalInviteLink, setSdkGate, sdkGateOpen, openSdkGate, sdkGateShut,
  openSdkGateQuiet, queueJoin, runJoins, dropJoins
} from './arena.js?v=26';
import {
  cgIsInstant, cgInviteParams, cgOnJoinRoom, cgOnRoomState,
  cgOnRoomChange, cgChatDisabled, cgWhenReady, cgIsReady,
  cgStore, cgUser, cgUserAvailable, cgOnUserChange, cgShowAuthPrompt,
  cgHappytime, cgReportProgress, cgMidgameAd
} from '../crazygames.js?v=8';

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
  friendNotice: '',
  friendNoticeBad: false,
  hudLive: false,
  partyRoom: '',       // room code from the page link (?room=), if any
  partyMode: '1v1'
};
const refs = {};

let ui = null;
let hud = null;
let mounted = false;
let booted = false;
let queueTicker = 0;
let homeTicker = 0;
let hudTicker = 0;
let rivalTicker = 0;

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

  for (const name of ['home', 'queue', 'friends', 'results']) {
    const section = el('section', 'arena-screen');
    section.dataset.screen = name;
    section.setAttribute('aria-label', name + ' screen');
    screens[name] = section;
    ui.append(section);
  }
  buildHome(screens.home);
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
    try { reportProgress(); } catch { /* optional */ }
  });
  onArenaUpdate(() => {
    syncStatus();
    if (state.active === 'home') updateHomeLive();
    if (state.active === 'queue') renderQueue();
    try { reportRoom(); } catch { /* optional */ }
  });
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const field = screens.friends?.querySelector('.arena-add-input');
    if (field && document.activeElement === field) field.blur();
  });
}

// Hold the first updateRoom until the SDK has started (or will never start).
function holdRoom() {
  // Without the wait hook or the gate exports (an SDK module that is older),
  // report at once, as before.
  if (typeof cgWhenReady !== 'function' || typeof setSdkGate !== 'function' || typeof sdkGateOpen !== 'function' || typeof openSdkGate !== 'function') {
    cgWhenReady(() => { try { reportRoom(); } catch { /* optional */ } });
    return;
  }
  // Close the gate at boot: no updateRoom goes out until the SDK has started
  // (or the wait hook fires and says the SDK will never start).
  try { setSdkGate(); } catch { /* optional */ }
  cgWhenReady(() => {
    try {
      // The SDK will never start (normal website, SDK blocked): drop queued
      // join requests, open the gate quietly and send nothing.
      if (typeof cgIsReady === 'function' && !cgIsReady()) {
        try { dropJoins(); } catch { /* optional */ }
        try { openSdkGateQuiet(); } catch { /* optional */ }
        return;
      }
      try { openSdkGate(); } catch { /* optional */ }
      if (!sdkGateOpen()) return;
      try { syncArenaRoom(true); } catch { /* optional */ }
      try { markJoinable(); } catch { /* optional */ }
      // Join requests that came in while the SDK started run after the first
      // room report.
      try { runJoins(); } catch { /* optional */ }
    } catch { /* optional */ }
  });
}

// Start only what the page address can decide now: an invite link that names a
// room, or a party link. A portal invite needs the SDK, so it runs on ready.
let flowRoom = null;
function startFlow() {
  if (partyBooted) return;
  // A portal (CrazyGames) invite link carries the room in inviteParams.
  const portal = roomFromPortal();
  if (portal) {
    partyBooted = true;
    enterParty(portal.room, portal.mode, { hub: portal.hub === true });
    return;
  }
  // A page link can name a party room: ?room=<name>&mode=<mode>
  if (flowRoom) {
    partyBooted = true;
    enterParty(flowRoom.room, flowRoom.mode, { hub: flowRoom.hub === true });
    return;
  }
  // Instant multiplayer: the portal asks for a fresh, joinable party at once.
  if (call(cgIsInstant)) {
    startInstantParty();
    return;
  }
  // Join the online hub at once, so the room is open when the player picks a match.
  // With the Real Plane Damage layer on the page, that layer owns the shared
  // room connection, so an automatic hub join here must not replace its room.
  if (window.__rpdLayer) return;
  call(connect, { callsign: pilotCallsign(), planeId: 'skyhawk' });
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

  const modeGrid = el('div', 'arena-mode-grid');
  refs.modeGrid = modeGrid;
  modeGrid.append(buildModeCard('1v1'), buildModeCard('2v2'));
  body.append(modeGrid);

  const quick = el('div', 'arena-quick');
  const serversBtn = quickButton('SERVERS', 'Online rooms and private rooms', () => enginePage('servers'));
  const hangarBtn = quickButton('HANGAR', 'Change aircraft', () => enginePage('hangar'));
  const missionsBtn = quickButton('MISSIONS', 'Contract board', () => enginePage('missions'));
  const friendsBtn = quickButton('FRIENDS', 'Add pilots', () => showScreen('friends'));
  const friendsBadge = el('span', 'arena-badge is-hidden', '0');
  friendsBtn.append(friendsBadge);
  refs.friendsBadge = friendsBadge;
  const settingsBtn = quickButton('SETTINGS', 'Graphics and sound', () => enginePage('settings'));
  quick.append(serversBtn, hangarBtn, missionsBtn, friendsBtn, settingsBtn);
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
  const avatar = el('span', 'arena-avatar');
  if (account?.avatar) {
    // A logged in CrazyGames player shows their CrazyGames avatar.
    const image = el('img', 'arena-avatar-img');
    image.src = String(account.avatar);
    image.alt = '';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => { image.remove(); avatar.textContent = initials(account?.callsign || account?.handle); });
    avatar.append(image);
  } else {
    avatar.textContent = initials(account?.callsign || account?.handle);
  }
  chip.append(avatar);
  const text = el('div', 'arena-chip-text');
  text.append(el('b', 'arena-chip-name', String(account?.callsign || account?.handle || 'PILOT').toUpperCase()));
  text.append(el('small', 'arena-chip-meta', rankOf(stats) + ' · LV ' + levelOf(stats)));
  chip.append(text);
  const credits = el('span', 'arena-chip-credits');
  credits.append(el('i', 'arena-credits-mark', ''));
  credits.append(el('b', null, money(walletCredits(stats))));
  chip.append(credits);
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
  const account = call(currentAccount) || call(ensureLocalPilot, { callsign: pilotCallsign() });
  clear(refs.chipSlot);
  refs.chipSlot.append(buildPortalLogin());
  if (account) refs.chipSlot.append(accountChip(account));
  renderStats();
  updateHomeLive();
  try { reportProgress(); } catch { /* optional */ }
}

// A guest can log in with a CrazyGames account from the arena header. It is a
// small button, never a blocker: the game is fully playable as a guest.
function buildPortalLogin() {
  const button = el('button', 'arena-chip-out arena-login', 'LOG IN');
  button.type = 'button';
  button.title = 'Log in with CrazyGames to save progress on all your devices.';
  const show = cgUserAvailable() && !cgUser();
  button.hidden = !show;
  button.style.display = show ? '' : 'none';
  on(button, 'click', async () => {
    button.disabled = true;
    const user = await call(cgShowAuthPrompt);
    button.disabled = false;
    if (user && user.username) {
      applyPortalName(user.username);
      renderHome();
      try { reportRoom(); } catch { /* optional */ }
      try { reportProgress(); } catch { /* optional */ }
    }
  });
  return button;
}

// Keep the pilot name in step with a CrazyGames login (username is the callsign).
function applyPortalName(name) {
  const clean = String(name || '').toUpperCase().replace(/[^A-Z0-9 _.-]/g, '').slice(0, 20);
  if (!clean) return;
  try { window.__arenaSetCallsign?.(clean); } catch { /* optional */ }
  try { window.__openSky?.setPilotName?.(clean); } catch { /* optional */ }
}

// Report career progress to the portal (0 to 100). Every level adds 10%.
let reportedProgress = -1;
function reportProgress() {
  const level = levelOf(accountStats());
  const percent = Math.min(100, Math.max(0, (level - 1) * 10));
  if (percent === reportedProgress) return;
  reportedProgress = percent;
  call(cgReportProgress, percent);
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
  // The line reports the real room server connection from the engine, not the
  // arena matchmaking socket, so ONLINE means the pilot can join a room now.
  const server = call(window.__openSky?.serverStatus) || null;
  const rawServer = server ? String(server.status || 'offline').toUpperCase() : '';
  const code = server ? String(server.room || 'arena-hub') : arena?.roomCode || 'arena-hub';
  const status = server
    ? (rawServer === 'ONLINE' ? 'ONLINE' : rawServer === 'CONNECTING' ? 'CONNECTING' : 'OFFLINE')
    : String(arena?.netStatus || arena?.status || 'offline').toUpperCase();
  refs.statusLine.replaceChildren();
  refs.statusLine.append(el('i', 'arena-dot ' + (status === 'ONLINE' || status === 'HUB' || status === 'LIVE' ? 'is-live' : '')));
  refs.statusLine.append(document.createTextNode('ROOM ' + code.toUpperCase() + ' · ' + status));
  // A blocked network is named on the home screen too, not only in the queue.
  if (server ? rawServer === 'ERROR' && server.error : status === 'ERROR' && arena?.error) {
    refs.statusLine.append(document.createTextNode(' · ' + (server ? server.error : arena.error)));
  }
}

// The game has no sign-in. The name saved by the cockpit, or the name the
// engine made for this visit, becomes the local pilot callsign.
function pilotCallsign() {
  const portal = cgUser();
  if (portal && portal.username) return String(portal.username).toUpperCase().slice(0, 20);
  try {
    const saved = String(cgStore.getItem('tr-multiplayer-name') || '').trim();
    if (saved) return saved.toUpperCase().slice(0, 20);
  } catch { /* storage can be blocked */ }
  const fromEngine = call(window.__openSky?.pilotName);
  if (fromEngine) return String(fromEngine).toUpperCase().slice(0, 20);
  return 'PILOT';
}

// --- queue -------------------------------------------------------------------
function buildQueue(screen) {
  const wrap = el('div', 'arena-queue');
  const top = el('div', 'arena-queue-top');
  const back = el('button', 'arena-link', 'BACK');
  back.type = 'button';
  on(back, 'click', () => {
    call(leaveQueue);
    // In a party room BACK leaves the party too: the portal hears leftRoom
    // and the pilot is in the public hub again.
    if (arena?.party === true) {
      state.partyRoom = '';
      call(leaveParty, { callsign: pilotCallsign() }).then(() => { try { reportRoom(); } catch { /* optional */ } });
    }
    showScreen('home');
  });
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
  refs.queueSearchLabel = el('span', 'arena-muted', 'SEARCHING');
  search.append(refs.queueSearchLabel, refs.queueClock);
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
  refs.inviteLinkButton = el('button', 'arena-btn arena-btn-ghost', 'COPY INVITE LINK');
  refs.inviteLinkButton.type = 'button';
  on(refs.inviteLinkButton, 'click', copyInviteLink);
  foot.append(cancel, invite, refs.inviteLinkButton);
  wrap.append(foot);
  refs.partyLine = el('p', 'arena-party-line');
  wrap.append(refs.partyLine);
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
  // Joining a server from a link while the network is not up yet: say so
  // instead of showing an empty search clock.
  const connecting = String(arena?.status || '') === 'connecting' || String(arena?.netStatus || '') === 'connecting';
  if (refs.queueSearchLabel) refs.queueSearchLabel.textContent = connecting ? 'CONNECTING TO THE ROOM' : 'SEARCHING';
  if (refs.queueNotice) {
    let notice = state.queueNotice || '';
    if (!notice && connecting) {
      notice = navigator.onLine === false
        ? 'You are offline. Check your internet connection. The room opens by itself when the network returns.'
        : 'Connecting to the server. This can take a few seconds on a slow network.';
    }
    refs.queueNotice.textContent = notice;
    refs.queueNotice.classList.toggle('is-visible', Boolean(notice));
    refs.queueNotice.classList.toggle('is-bad', Boolean(state.queueNotice) || (connecting && navigator.onLine === false));
  }
  if (refs.partyLine) {
    const party = arena?.party === true;
    refs.partyLine.textContent = party
      ? 'PARTY ROOM · ' + String(arena?.roomCode || '').replace(/^p-/, '').toUpperCase() + ' · FRIENDS CAN JOIN WITH YOUR LINK'
      : '';
    refs.partyLine.classList.toggle('is-visible', party);
  }
  // A hub pilot who shared a link keeps the same room name while queued.
  if (refs.partyLine && arena?.party !== true && arena?.status === 'queued' && inviteRoom) {
    refs.partyLine.textContent = 'INVITE LINK READY · FRIENDS WHO OPEN IT JOIN THIS QUEUE';
    refs.partyLine.classList.add('is-visible');
  }
  if (refs.inviteLinkButton) refs.inviteLinkButton.classList.toggle('is-hidden', arena?.party === true);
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

// --- party links (CrazyGames invites and share links) ------------------------
// The page address can name a room: ?room=<name>&mode=<1v1|2v2>. A partner's
// invite link, and the link behind COPY INVITE LINK, use that form.
function roomFromAddress() {
  try {
    const params = new URLSearchParams(window.location.search || '');
    const room = String(params.get('room') || params.get('roomCode') || '').trim().toLowerCase().slice(0, 24);
    const rawMode = String(params.get('mode') || '').toLowerCase();
    const mode = rawMode === '2v2' ? '2v2' : '1v1';
    return room ? { room, mode, hub: rawMode === 'hub' } : null;
  } catch { return null; }
}

// The link a friend opens to join this queue. On the portal the SDK link adds
// the room as an invite parameter; elsewhere the room sits in the address.
function inviteLinkFor(room, mode, hub) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('room', room);
    // A hub invite opens the public arena, not a private party room.
    url.searchParams.set('mode', hub ? 'hub' : (mode === '2v2' ? '2v2' : '1v1'));
    url.searchParams.delete('useLocalSdk');
    return url.href;
  } catch { return ''; }
}

let copiedTimer = 0;
async function copyInviteLink() {
  const room = partyRoomForInvite();
  const hub = arena?.party !== true;
  const mode = arena?.mode || state.queueMode || '1v1';
  const link = inviteLinkFor(room, mode, hub);
  if (!link) return;
  // The SDK link for this room is the portal's own game link. It is asked for
  // when the lobby opens; ask again here in case it failed the first time.
  let sdkLink = String(call(portalInviteLink) || '');
  if (!sdkLink) {
    let api = null;
    try { api = window.CrazyGames && window.CrazyGames.SDK; } catch { api = null; }
    if (api && typeof api.game?.inviteLink === 'function') {
      try { sdkLink = String((await api.game.inviteLink({ roomName: room })) || ''); } catch { sdkLink = ''; }
    }
  }
  const copied = await copyText(sdkLink || link);
  if (refs.inviteLinkButton) {
    refs.inviteLinkButton.textContent = copied ? 'LINK COPIED' : 'COPY FAILED';
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { if (refs.inviteLinkButton) refs.inviteLinkButton.textContent = 'COPY INVITE LINK'; }, 1800);
  }
}

// The room a pilot shares: the party the pilot is in, or a new room name that
// the SDK link then carries. The room name is kept for the session so the
// portal lists one room for this pilot, not a new one on every click.
let inviteRoom = '';
function partyRoomForInvite() {
  if (arena?.party && arena.roomCode) return String(arena.roomCode).replace(/^p-/, '');
  if (!inviteRoom) {
    inviteRoom = newPartyRoom();
    state.partyRoom = partyRoomCode(inviteRoom);
  }
  // The hub uses this name as the room id while this pilot is in the queue.
  call(setInviteRoom, inviteRoom);
  return inviteRoom;
}

async function enterParty(room, mode, options = {}) {
  // An invite link or a join request that opens while the boot flow is still
  // deciding must not move the pilot out of the room it already opened.
  if (!partyBooted && state.partyRoom) return false;

  // A share link carries the room code itself ("p-123"); a portal invite
  // carries the room name ("123"). Both name the same room.
  const clean = String(room || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18);
  if (!clean) return false;
  if (mode === 'hub') options = { hub: true };
  if (options.hub === true) {
    // An invite to the public arena: the pilot joins the hub and its queue.
    // The friend's name is kept as the shared room id, so the portal lists the
    // pilot under the same name as the link.
    state.partyRoom = '';
    call(setInviteRoom, clean);
    await startQueue(mode === '2v2' ? '2v2' : '1v1');
    return true;
  }
  // A portal invite with mode "hub" opens the public arena under that name.
  const code = partyRoomCode(clean);
  if (!code) return false;
  state.partyRoom = code;
  state.partyMode = mode === '2v2' ? '2v2' : '1v1';
  state.queueMode = state.partyMode;
  state.queueStartedAt = Date.now();
  state.queueNotice = '';
  showScreen('queue');
  const callsign = call(currentAccount)?.callsign || pilotCallsign();
  // joinParty takes the plain room name; a full room code ("p-123") is
  // reduced to its name first so the room is never named twice.
  const name = code.replace(/^p-/, '');
  const ok = await call(joinParty, name, { mode: state.partyMode, callsign });
  if (!ok) {
    state.queueNotice = String(arena?.error || '') || 'The party room did not open. Check the network and open the link again.';
    renderQueue();
    return false;
  }
  return true;
}

async function startQueue(mode) {
  if (!partyBooted && state.partyRoom) return false;

  call(ensureLocalPilot, { callsign: pilotCallsign() });
  // In a party room from a link the queue stays in the party room.
  if (arena?.party) {
    state.queueMode = mode === '2v2' ? '2v2' : '1v1';
    state.queueStartedAt = Date.now();
    state.queueNotice = '';
    showScreen('queue');
    const started = call(queue, mode);
    if (started === false) { state.queueNotice = arena?.error || 'The party room is not open. Try again in a moment.'; renderQueue(); }
    // The queue may still be waiting for the room to open; show that state.
    setTimeout(() => { if (state.active === 'queue') { state.queueNotice = arena?.netStatus === 'error' ? String(arena?.error || '') : ''; renderQueue(); } }, 9000);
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
  const settings = el('button', 'arena-link', 'SETTINGS');
  settings.type = 'button';
  on(settings, 'click', () => enginePage('settings'));
  foot.append(settings);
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
  refs.resultsParty = el('p', 'arena-party-line');
  wrap.append(refs.resultsParty);

  const actions = el('div', 'arena-results-actions');
  refs.againButton = el('button', 'arena-btn arena-btn-primary', 'PLAY AGAIN');
  refs.againButton.type = 'button';
  on(refs.againButton, 'click', playAgain);
  refs.homeButton = el('button', 'arena-btn arena-btn-ghost', 'HOME');
  refs.homeButton.type = 'button';
  on(refs.homeButton, 'click', exitHome);
  actions.append(refs.againButton, refs.homeButton);
  wrap.append(actions);
  screen.append(wrap);
}

function clearResults() {
  call(dismissResults);
  if (arena && arena.status === 'results') arena.status = 'hub';
}

// PLAY AGAIN: back to the queue for the next round. In a party room the same
// pilots and the same room stay; the room is closed for new players during the
// match and opens again on the next results screen.
function playAgain() {
  if (!partyBooted && state.partyRoom) return false;

  const mode = arena?.results?.mode || arena?.mode || state.queueMode;
  clearResults();
  startQueue(mode);
}

function exitHome() {
  const party = arena?.party === true;
  clearResults();
  hideHud();
  // Leaving a party room (Back / Home) tells the portal this pilot left it.
  // The hub is always there, so only a party room is left.
  if (party) {
    leavePartyToHub();
    showScreen('home');
    engine('home');
    return;
  }
  showScreen('home');
  engine('home');
}

// Back to the public hub after a party: the room is left for good.
async function leavePartyToHub() {
  state.partyRoom = '';
  clearInstantRoom();
  const callsign = call(currentAccount)?.callsign || pilotCallsign();
  await call(leaveParty, { callsign });
}

function renderResults() {
  if (!mounted) return;
  const result = arena?.results || {};
  const win = result.win === true;
  refs.verdict.textContent = win ? 'VICTORY' : 'DEFEAT';
  try { markJoinable(); } catch { /* optional */ }
  refs.verdict.classList.toggle('is-win', win);
  refs.verdict.classList.toggle('is-loss', !win);
  refs.resultsMode.textContent = MODE_LABEL[result.mode || arena?.mode] || 'MATCH';
  clear(refs.resultsScore);
  const score = Array.isArray(result.scores) ? result.scores : Array.isArray(result.score) ? result.score : [0, 0];
  const myTeam = num(result.team, num(arena?.me?.team, 0));
  const mine = num(score[myTeam === 1 ? 1 : 0]);
  const theirs = num(score[myTeam === 1 ? 0 : 1]);
  // A party room is open again on this screen, so the preview videos can show
  // the lobby that others can join while the party exists.
  const lobby = document.querySelector('.arena-results');
  if (lobby) lobby.dataset.partyRoom = arena?.party === true ? String(arena?.roomCode || '').replace(/^p-/, '') : '';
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
  if (refs.resultsParty) {
    const party = arena?.party === true;
    const names = party ? (call(partyMembers) || []).map((row) => row.callsign).filter(Boolean) : [];
    refs.resultsParty.textContent = party
      ? 'PARTY ROOM · ' + String(arena?.roomCode || '').replace(/^p-/, '').toUpperCase() +
        (names.length ? ' · STILL HERE: ' + names.join(', ') : '') +
        ' · PLAY AGAIN FOR THE NEXT ROUND WITH THE SAME PILOTS'
      : '';
    refs.resultsParty.classList.toggle('is-visible', party);
    if (refs.homeButton) refs.homeButton.textContent = party ? 'LEAVE PARTY' : 'HOME';
  }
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

  // Rival marker: shows where the nearest opponent is. The engine projects the
  // rival into the camera and reports either a screen position or a direction
  // to the screen edge. Only the inner arrow rotates; the outer node moves.
  const rival = el('div', 'arena-rival-marker');
  rival.setAttribute('aria-hidden', 'true');
  refs.hudRivalArrow = el('i', 'arena-rival-arrow');
  refs.hudRivalLabel = el('span', 'arena-rival-label', 'RIVAL');
  rival.append(el('i', 'arena-rival-ring'), refs.hudRivalArrow, refs.hudRivalLabel);
  refs.hudRival = rival;
  // Appended to the body, not the HUD: the engine reticle and weapon HUD sit
  // above the arena HUD, and the rival marker must stay on top of both.
  document.body.append(rival);
}

const clampPct = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
function rivalLabel(name, meters) {
  const clean = String(name || 'RIVAL').slice(0, 20).toUpperCase() || 'RIVAL';
  const d = Math.max(0, num(meters, 0));
  const range = d >= 1000 ? (d / 1000).toFixed(1) + ' KM' : Math.round(d) + ' M';
  return clean + ' · ' + range;
}
function updateRivalMarker() {
  const marker = refs.hudRival;
  if (!marker) return;
  let rival = null;
  // Only pilots on the other team are rivals; other pilots waiting in the same
  // room must not steal the marker. Without a live roster every peer counts.
  let opponentIds = null;
  try {
    const roster = Array.isArray(arena?.roster) ? arena.roster : [];
    const ids = (arena?.match?.rosterIds || [])
      .map((id) => roster.find((row) => row.id === id))
      .filter((row) => row && !row.isMe && row.team !== num(arena?.me?.team, 0))
      .map((row) => row.id);
    if (ids.length) opponentIds = ids;
  } catch { opponentIds = null; }
  try { rival = window.__openSky?.arenaRival?.(opponentIds) || null; } catch { rival = null; }
  const live = state.hudLive && String(arena?.status) === 'live';
  if (!rival || !live) {
    marker.classList.remove('is-on', 'is-screen', 'is-edge');
    return;
  }
  if (refs.hudRivalLabel) refs.hudRivalLabel.textContent = rivalLabel(rival.name, rival.distance);
  let left;
  let top;
  let angle;
  if (rival.onScreen) {
    // Over the aircraft itself: the directional arrow turns to a small point.
    left = 50 + clampPct(num(rival.nx, 0), -1, 1) * 46;
    top = 50 - clampPct(num(rival.ny, 0), -1, 1) * 42;
    angle = 0; // the tick glyph points down at the aircraft
    marker.classList.add('is-on', 'is-screen');
    marker.classList.remove('is-edge');
  } else {
    // Off screen: sit near the edge, in the direction of the rival. Screen y
    // points down while CSS rotation is clockwise, so use (-ay, ax).
    const ax = num(rival.ax, 0);
    const ay = num(rival.ay, -1);
    const len = Math.hypot(ax, ay) || 1;
    const ux = ax / len;
    const uy = ay / len;
    left = clampPct(50 + ux * 40, 8, 92);
    top = clampPct(50 - uy * 34, 18, 82);
    angle = Math.atan2(-uy, ux) * 180 / Math.PI;
    marker.classList.add('is-on', 'is-edge');
    marker.classList.remove('is-screen');
  }
  marker.style.left = clampPct(left, 6, 94).toFixed(1) + '%';
  marker.style.top = clampPct(top, 18, 84).toFixed(1) + '%';
  if (refs.hudRivalArrow) refs.hudRivalArrow.style.transform = 'rotate(' + angle.toFixed(1) + 'deg)';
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
  updateRivalMarker();
  if (!hudTicker) hudTicker = setInterval(() => { if (state.hudLive) renderHud(); }, 250);
  // The rival marker tracks the aircraft at 10 Hz so it does not lag the camera.
  if (!rivalTicker) rivalTicker = setInterval(() => { if (state.hudLive) updateRivalMarker(); }, 100);
}

function hideHud() {
  state.hudLive = false;
  if (hud) hud.classList.remove('is-live');
  document.body.classList.remove('arena-match');
  if (hudTicker) { clearInterval(hudTicker); hudTicker = 0; }
  if (rivalTicker) { clearInterval(rivalTicker); rivalTicker = 0; }
  refs.hudRival?.classList.remove('is-on', 'is-screen', 'is-edge');
}

// --- screen and status control ----------------------------------------------
function showScreen(name) {
  mount();
  state.active = name;
  for (const [key, node] of Object.entries(screens)) node.classList.toggle('is-active', key === name);
  if (ui) ui.classList.remove('is-hidden');
  if (name === 'home') renderHome();
  if (name === 'queue') renderQueue();
  if (name === 'friends') renderFriends();
  if (name === 'results') renderResults();
  if (name !== 'queue' && queueTicker) { clearInterval(queueTicker); queueTicker = 0; }
  if (name === 'queue' && !queueTicker) {
    queueTicker = setInterval(() => { if (state.active === 'queue') updateQueueClock(); }, 500);
  }
  if (name !== 'home' && homeTicker) { clearInterval(homeTicker); homeTicker = 0; }
  if (name === 'home' && !homeTicker) {
    homeTicker = setInterval(() => { if (state.active === 'home') updateHomeLive(); }, 1000);
  }
}

function hideScreens() {
  state.active = '';
  for (const node of Object.values(screens)) node.classList.remove('is-active');
  if (ui) ui.classList.add('is-hidden');
  if (homeTicker) { clearInterval(homeTicker); homeTicker = 0; }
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
      // The match is over: a natural break for a midgame ad, and a win is a
      // happy moment for the portal confetti.
      try { cgMidgameAd(); } catch { /* optional */ }
      try { if (arena?.results && arena.results.win === true) cgHappytime(); } catch { /* optional */ }
    }
    try { markJoinable(); } catch { /* optional */ }
    return;
  }
  if (status === 'queued') {
    if (state.active !== 'queue' && !state.active) {
      state.queueStartedAt = state.queueStartedAt || Date.now();
      showScreen('queue');
    }
    try { markJoinable(); } catch { /* optional */ }
    return;
  }
  if (previous === 'live' || previous === 'results') {
    showScreen('home');
  }
  try { markJoinable(); } catch { /* optional */ }
}

// --- room reporting (CrazyGames room data) ------------------------------------
// The portal shows which room this pilot is in, and friends can join it from
// there. The room id is the room code from the link, so both sides agree.
// The arena sends the portal room data itself (updateRoom) on every status
// change; this nudges it after the UI changed something the SDK should hear
// about, such as a new invite room or a return to the home screen.
function reportRoom() {
  if (typeof sdkGateShut === 'function' && sdkGateShut()) return;
  try { syncArenaRoom(true); } catch { /* optional */ }
  try { markJoinable(); } catch { /* optional */ }
}

// A lobby that others can join now: data-cg-room on <body> is the portal room
// id (the plain room name), or empty when the room is closed. data-cg-screen
// is the screen that is up. Only used to record the preview videos.
function markJoinable() {
  try {
    const status = String(arena?.status || 'offline');
    const room = arena?.party === true ? String(arena?.roomCode || '').replace(/^p-/, '') : '';
    const id = String(arena?.roomCode || '').split('-')[1] || '';
    // The queue is open for others to join while this pilot waits there.
    const queueOpen = state.active === 'queue' && status === 'queued' && Boolean(id);
    // A party on the results screen is the lobby for the next round.
    const resultsOpen = state.active === 'results' && status === 'results' && arena?.party === true && Boolean(room);
    document.body.dataset.cgScreen = state.active || '';
    document.body.dataset.cgRoom = queueOpen ? id : (resultsOpen ? room : '');
    document.body.dataset.cgParty = arena?.party === true ? room : '';
    const lobby = document.querySelector('.arena-queue');
    if (lobby) lobby.dataset.partyRoom = queueOpen && arena?.party === true ? id : '';
    const results = document.querySelector('.arena-results');
    if (results) results.dataset.partyRoom = resultsOpen ? room : '';
    const arenaRoot = document.getElementById('arena-root');
    if (arenaRoot) arenaRoot.dataset.partyRoom = arena?.party === true ? room : '';
  } catch { /* optional */ }
}

// Copy text to the clipboard. Returns true when the copy worked.

async function copyText(value) {
  try { await navigator.clipboard.writeText(value); return true; } catch { /* fall back */ }
  const helper = el('textarea', 'arena-copy-helper');
  helper.value = value;
  document.body.append(helper);
  helper.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  helper.remove();
  return ok;
}

let partyBooted = false;
// Portal parameters from the invite link: roomName (the host's room name), mode.
function portalRoomParams() {
  const out = {};
  for (const [key, value] of Object.entries(cgInviteParams() || {})) out[String(key).toLowerCase()] = String(value);
  return out;
}

function roomFromPortal() {
  const params = portalRoomParams();
  const room = String(params.roomname || params.room || params.roomcode || params.arena || '').trim().toLowerCase().slice(0, 24);
  if (!room) return null;
  return { room, mode: params.mode === 'hub' ? 'hub' : (params.mode === '2v2' ? '2v2' : '1v1'), hub: params.mode === 'hub' };
}

function wirePortalRooms() {
  try {
    holdRoom();
    setChatAllowed(!cgChatDisabled());
    cgOnRoomChange(() => { try { setChatAllowed(!cgChatDisabled()); } catch { /* optional */ } });
    // A CrazyGames login while the game is open (or a login button click):
    // take the CrazyGames username and avatar into the pilot profile.
    cgOnUserChange((user) => {
      if (!user || !user.username) return;
      applyPortalName(user.username);
      renderHome();
      try { reportProgress(); } catch { /* optional */ }
    });
    // A join request from the CrazyGames UI while the game is open.
    cgOnJoinRoom(({ room, mode, hub } = {}) => {
      if (!room) return;
      // A join request waits until the room gate is open (SDK started), so two
      // rooms never open side by side at start.
      // A request that names the room this pilot just opened is not a move.
      const open = () => {
        const current = String(arena?.roomCode || '').replace(/^p-/, '');
        const clean = String(room || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18);
        if (arena?.party && clean && current === clean) return;
        enterParty(room, mode, { hub: hub === true });
      };
      if (typeof queueJoin === 'function') { queueJoin(open); return; }
      open();
    });
    // The invite link that opened the page names a room.
    cgOnRoomState(({ room, mode } = {}) => {
      if (!room || partyBooted || state.partyRoom) return;
      partyBooted = true;
      enterParty(room, mode);
    });
  } catch { /* optional */ }
}

// CrazyGames opens the game with isInstantMultiplayer=true when a player starts
// it from the portal's multiplayer pages: the pilot goes straight into a fresh
// room that friends can join, with no menu in between. The room is kept for the
// tab, so a reload returns to the same joinable room. Leaving the party clears
// it, so the next instant launch makes a new room.
const INSTANT_ROOM_KEY = 'opensky-cg-instant-room';
function clearInstantRoom() {
  try { sessionStorage.removeItem(INSTANT_ROOM_KEY); } catch { /* storage blocked */ }
}
async function startInstantParty() {
  let room = '';
  try {
    room = String(sessionStorage.getItem(INSTANT_ROOM_KEY) || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18);
  } catch { room = ''; }
  if (room.length < 4) room = newPartyRoom();
  try { sessionStorage.setItem(INSTANT_ROOM_KEY, room); } catch { /* storage blocked */ }
  partyBooted = true;
  state.partyRoom = partyRoomCode(room);
  await enterParty(room, '1v1');
}

// --- public API --------------------------------------------------------------
export function boot() {
  if (booted) return;
  mount();
  document.getElementById('main-menu')?.classList.add('hidden');
  const callsign = pilotCallsign();
  call(ensureLocalPilot, { callsign });
  renderHome();
  showScreen('home');
  wirePortalRooms();
  // A page party link opens at once; a portal invite waits for the SDK.
  flowRoom = roomFromAddress();
  // Hold the first room report until the SDK has started (or will never start).
  holdRoom();
  // Mark the boot done only after the menu exists, so a failed boot can retry.
  booted = true;
  if (flowRoom) { partyBooted = true; startFlow(); return; }
  cgWhenReady(() => startFlow());
  // An SDK module without the wait hook: start the portal flow soon after.
  if (typeof cgWhenReady !== 'function') {
    for (const delay of [100, 400, 1200, 3000]) setTimeout(() => { try { startFlow(); } catch { /* optional */ } }, delay);
  }
}

export function showHome() {
  mount();
  document.getElementById('main-menu')?.classList.add('hidden');
  call(ensureLocalPilot, { callsign: pilotCallsign() });
  // Leaving the cockpit through Pause, Main menu ends a live match as a
  // forfeit instead of leaving it running in the background.
  if (String(arena?.status) === 'live') call(leaveMatch);
  if (String(arena?.status) === 'results') {
    // The match just ended and the engine stepped out of the cockpit: the result
    // card stays up until the pilot picks the next action.
    renderHome();
    showScreen('results');
    return;
  }
  // Back to the main menu from a party room leaves the party: the portal hears
  // leftRoom and the pilot is in the public hub again.
  if (arena?.party === true) {
    state.partyRoom = '';
    clearInstantRoom();
    call(leaveParty, { callsign: pilotCallsign() }).then(() => { try { reportRoom(); } catch { /* optional */ } });
  }
  renderHome();
  showScreen('home');
}

export function showResults(result) {
  mount();
  if (result && arena) arena.results = result;
  showScreen('results');
}

// The engine Settings page edits the callsign; keep the local pilot in step.
window.__arenaSetCallsign = (name) => {
  let result = call(setCallsign, name);
  if (!result || result.ok !== true) {
    call(ensureLocalPilot, { callsign: name });
    result = { ok: true };
  }
  if (result && result.ok) {
    const account = call(currentAccount);
    call(connect, { callsign: account?.callsign || name });
  }
  return result;
};
window.__arenaUI = { boot, showHome, showResults, enterParty, roomFromPortal, roomFromAddress, invitedRoom: () => state.partyRoom, reportRoom };

// The engine can finish loading before this module does. If the loading screen
// is already gone, open the arena home now; boot() is safe to call twice.
if (document.getElementById('loading-screen')?.classList.contains('hidden')) {
  setTimeout(() => { try { boot(); } catch (error) { console.warn('[arena]', error); } }, 0);
}
