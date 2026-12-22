// --- Real Plane Damage online: matchmaking, parties, public servers -----------
// Sits between the RPD interface (plane-damage.js) and the engine bridge in
// game.js. The engine owns the single multiplayer connection and the pose feed;
// this module owns the lobby protocol on top of it.
//
// Every message starts with 'a-rpd-' so multiplayer.js hands it to the arena
// handler (only 'a-*' messages are routed there) and never treats it as a pose.
//
//   a-rpd-hello   {p, n}                 presence in a party or queue room
//   a-rpd-ready   {mode, p, n}           "I am queueing for this mode"
//   a-rpd-start   {m, mode, roster}      host opens a match
//   a-rpd-trip    {k, to, ...}           party leader moves the party
//   a-rpd-chat    {from, n, text}        party chat line
//   a-rpd-hit     {m, to, k, rid}        shooter reports a hit
//   a-rpd-down    {m, who, by}           a pilot is shot down or crashes
//   a-rpd-alive   {m, who}               a pilot respawned
//   a-rpd-end     {m, winner}            match result
//   a-rpd-leave   {m, who}               a pilot forfeited the match
//
// Rooms are ordinary public rooms on the same broker:
//   party-<code>   party lobby (up to 20 pilots, invite link ?party=CODE)
//   mm-1v1 / mm-2v2 / mm-3v3   matchmaking queues
//   match-<id>     one running match (only the roster is in it)

export const MODES = {
  '1v1': { id: '1v1', teamSize: 1, label: '1V1', need: 2 },
  '2v2': { id: '2v2', teamSize: 2, label: '2V2', need: 4 },
  '3v3': { id: '3v3', teamSize: 3, label: '3V3', need: 6 }
};

const MATCH_SECONDS = 180;
const MATCH_TARGET = 5;
const SHIELD_MAX = 100;
const RESPAWN_SECONDS = 3;
const READY_EVERY = 700;
const HELLO_EVERY = 900;
const READY_TTL = 2800;
const PRESENCE_TTL = 4500;
const QUEUE_TIMEOUT = 90000;
const START_REPEAT_MS = 900;
const PARTY_ROOM_CAP = 20;
const MATCH_ROOM_CAP = 20;

const GUN = { dmg: 12, range: 950, cone: Math.cos(5 * Math.PI / 180), gap: 80 };
const MISSILE = { dmg: 25, range: 1600, cone: Math.cos(3.5 * Math.PI / 180), gap: 1200 };

const REWARD = { win: 500, loss: 100, draw: 150, kill: 30 };
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const SPAWN_RADIUS = 980;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const randHex = (n) => {
  let out = '';
  for (let i = 0; i < n; i++) out += Math.floor(Math.random() * 16).toString(16);
  return out;
};
const randomPartyCode = () => {
  let out = '';
  for (let i = 0; i < 5; i++) out += CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)];
  return out;
};

// Six spawn gates around the city. Slots 0-2 are team ALPHA, 3-5 are team BRAVO,
// so the two teams always start on opposite sides of downtown.
export function spawnPoint(slot) {
  const s = clamp(Math.round(Number(slot) || 0), 0, 5);
  const angle = s * (Math.PI / 3) + 0.35;
  const x = -20 + Math.sin(angle) * SPAWN_RADIUS;
  const z = 1015 + Math.cos(angle) * SPAWN_RADIUS;
  const heading = Math.atan2(-20 - x, 1015 - z);
  const alt = 250 + (s % 3) * 45;
  return { x, z, alt, heading, speed: 84 };
}

export function initOnline(engine, hooks = {}) {
  const online = {
    phase: 'menu',          // menu | party | queue | match | server | results
    status: 'offline',
    error: '',
    gen: 0,
    roomCode: '',
    mode: null,
    party: null,            // { code, members: [{id,name}], leader }
    partyCache: null,
    queue: null,            // { mode, party, startAt, need, found, timedOut }
    server: null,           // { code, name, capacity, armed, shield, dead, respawnAt }
    serverCounts: {},
    scanning: false,
    match: null,
    results: null,
    showResults: false,
    presence: new Map(),    // id → { id, name, party, at }
    ready: new Map(),       // id → { id, name, party, mode, at }
    chat: [],
    log: [],                // recent match feed lines for debugging
    lastHello: 0,
    lastReady: 0,
    pendingStart: null,
    autoJoinParty: '',
    seenRid: new Set(),
    events: [],           // short trace of hit / down messages for checks
    lastTick: 0
  };

  let timer = 0;
  let starting = false;

  const now = () => performance.now();
  const myId = () => { try { return engine.getOnline().id || ''; } catch { return ''; } };
  const myName = () => {
    try { return String(engine.getSettings().name || 'PILOT').toUpperCase().slice(0, 20); } catch { return 'PILOT'; }
  };
  const send = (payload) => {
    try { return engine.onlineSend(payload); } catch { return false; }
  };
  const feed = (text, tone = 'info') => {
    online.log.push(text);
    if (online.log.length > 40) online.log.shift();
    try { hooks.onFeed?.(text, tone); } catch { /* UI only */ }
  };
  const changed = () => { try { hooks.onChange?.(); } catch { /* UI only */ } };
  const note = (kind, data) => {
    online.events.push({ kind, ...data });
    if (online.events.length > 40) online.events.shift();
  };

  // --- rooms ------------------------------------------------------------------
  function joinRoom(code, capacity) {
    note('join', { room: code, gen: online.gen + 1, phase: online.phase });
    online.gen++;
    const gen = online.gen;
    online.presence.clear();
    online.ready.clear();
    starting = false;
    const ok = engine.onlineJoin({
      kind: 'public', code, capacity: capacity || PARTY_ROOM_CAP,
      handlers: {
        message(data, from) {
          if (gen !== online.gen) return;
          try { onMessage(data, from); } catch (error) { console.warn('[RPD online] message handler:', error); }
        },
        status(info) {
          if (gen !== online.gen) return;
          onStatus(info);
        }
      }
    });
    if (!ok) return false;
    online.roomCode = code;
    online.status = 'connecting';
    online.error = '';
    return true;
  }

  function onStatus(info) {
    const prev = online.status;
    note('status', { s: info.status, gen: online.gen, phase: online.phase, room: online.roomCode });
    online.status = info.status;
    online.error = info.status === 'error' ? String(info.error || 'CONNECTION PROBLEM') : '';
    if (info.status === 'online') {
      if (online.phase === 'queue') { online.lastReady = 0; online.lastHello = 0; }
      if (online.phase === 'party') { online.lastHello = 0; }
      if (online.phase === 'server' && online.server && !online.server.ready) {
        online.server.ready = true;
        try { hooks.onServerReady?.({ code: online.server.code, name: online.server.name }); } catch { /* ignored */ }
      }
      if (online.phase === 'match' && online.match) {
        online.lastHello = 0;
        // Fly only once the match room is open, so every pose and hit message
        // reaches the other pilots from the first second.
        if (!online.match.launched) launchMatch();
      }
    }
    if (info.status === 'error' && prev !== 'error') {
      if (online.phase === 'queue' && online.queue) {
        online.queue.timedOut = true;
      } else if (online.phase === 'match' && online.match && !online.match.launched) {
        feed('CONNECTION PROBLEM · ' + (online.error || 'THE MATCH ROOM DID NOT OPEN'), 'bad');
        finishMatch(-1);
      } else if (online.phase === 'server' && online.server && !online.server.ready) {
        feed('CANNOT JOIN ' + online.server.name + ' · ' + (online.error || 'CONNECTION PROBLEM'), 'bad');
      }
    }
    changed();
  }

  function leaveRoom() {
    note('leave', { gen: online.gen, phase: online.phase, room: online.roomCode });
    online.gen++;
    try { engine.onlineLeave(); } catch { /* ignored */ }
    online.roomCode = '';
    online.status = 'offline';
    online.presence.clear();
    online.ready.clear();
    online.pendingStart = null;
    starting = false;
    online.lastHello = 0;
    online.lastReady = 0;
  }

  // --- party ------------------------------------------------------------------
  function enterParty(code) {
    online.partyCache = code;
    online.phase = 'party';
    online.mode = null;
    online.queue = null;
    online.server = null;
    online.party = { code, members: [], leader: '' };
    joinRoom('party-' + code.toLowerCase(), PARTY_ROOM_CAP);
    refreshParty();
  }

  function refreshParty() {
    if (!online.party) return;
    const cutoff = now() - PRESENCE_TTL;
    const members = [...online.presence.values()]
      .filter((p) => p.party === online.party.code && p.at >= cutoff)
      .map((p) => ({ id: p.id, name: p.name || 'PILOT' }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (!members.some((m) => m.id === myId())) members.push({ id: myId(), name: myName() });
    members.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const before = online.party.leader;
    const sigBefore = online.party.members.map((m) => m.id + ':' + m.name).join('|');
    const sigAfter = members.map((m) => m.id + ':' + m.name).join('|');
    online.party.members = members;
    online.party.leader = members.length ? members[0].id : '';
    // Redraw when the leader changes AND when a pilot joins or leaves the list.
    if (before !== online.party.leader || sigBefore !== sigAfter) changed();
  }

  function isPartyLeader() {
    return !!online.party && online.party.leader === myId();
  }

  function createParty() {
    if (online.phase === 'match') return { ok: false, reason: 'FINISH THE MATCH FIRST' };
    const code = randomPartyCode();
    leaveRoom();
    enterParty(code);
    return { ok: true, code };
  }

  function joinParty(rawCode) {
    if (online.phase === 'match') return { ok: false, reason: 'FINISH THE MATCH FIRST' };
    const code = String(rawCode || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 10);
    if (code.length < 3) return { ok: false, reason: 'PARTY CODE NEEDS 3 LETTERS OR MORE' };
    if (online.party && online.party.code === code && online.phase === 'party') return { ok: true, code, same: true };
    leaveRoom();
    enterParty(code);
    return { ok: true, code };
  }

  function leaveParty() {
    if (online.phase === 'match') { forfeitMatch({ silent: true }); }
    online.partyCache = null;
    online.party = null;
    online.phase = 'menu';
    online.showResults = false;
    online.queue = null;
    leaveRoom();
    changed();
    return true;
  }

  function rejoinParty() {
    if (!online.partyCache) return false;
    if (online.phase === 'party' && online.status === 'online') return true;
    leaveRoom();
    enterParty(online.partyCache);
    changed();
    return true;
  }

  function sendChat(text) {
    if (!online.party || online.phase !== 'party') return false;
    const clean = String(text || '').trim().slice(0, 120);
    if (!clean) return false;
    send({ t: 'a-rpd-chat', from: myId(), n: myName(), c: online.party.code, text: clean });
    addChat({ id: myId(), name: myName(), text: clean, own: true });
    return true;
  }

  function addChat(line) {
    online.chat.push({ ...line, at: Date.now() });
    if (online.chat.length > 30) online.chat.shift();
    changed();
  }

  // --- matchmaking --------------------------------------------------------------
  function startQueue(mode, partyTag = '') {
    const def = MODES[mode];
    if (!def) return { ok: false, reason: 'UNKNOWN MODE' };
    if (online.phase === 'match') return { ok: false, reason: 'FINISH THE MATCH FIRST' };
    online.mode = mode;
    online.phase = 'queue';
    online.showResults = false;
    online.results = null;
    online.queue = { mode, party: partyTag || '', startAt: now(), need: def.need, found: [], timedOut: false };
    online.ready.clear();
    online.presence.clear();
    joinRoom('mm-' + mode, 20);
    changed();
    return { ok: true };
  }

  function leaveQueue() {
    if (online.phase !== 'queue') return false;
    online.queue = null;
    if (online.partyCache) { rejoinParty(); }
    else { online.phase = 'menu'; leaveRoom(); changed(); }
    return true;
  }

  function startPartySearch(mode) {
    const def = MODES[mode];
    if (!def) return { ok: false, reason: 'UNKNOWN MODE' };
    if (!online.partyCache || !online.party) return { ok: false, reason: 'NO PARTY' };
    if (!isPartyLeader()) return { ok: false, reason: 'ONLY THE PARTY LEADER CAN SEARCH' };
    if (online.status !== 'online' && online.phase === 'party') return { ok: false, reason: 'STILL CONNECTING · TRY AGAIN IN A SECOND' };
    const size = online.party.members.length || 1;
    if (size > def.teamSize) return { ok: false, reason: 'PARTY OF ' + size + ' IS TOO BIG FOR ' + def.label + ' · MAX ' + def.teamSize };
    const targets = online.party.members.filter((m) => m.id !== myId()).map((m) => m.id);
    send({ t: 'a-rpd-trip', k: 'queue', m: mode, c: online.partyCache, to: targets });
    return startQueue(mode, online.partyCache);
  }

  function startPartyServer(code) {
    if (!online.partyCache || !online.party) return { ok: false, reason: 'NO PARTY' };
    if (!isPartyLeader()) return { ok: false, reason: 'ONLY THE PARTY LEADER CAN PICK A SERVER' };
    const targets = online.party.members.filter((m) => m.id !== myId()).map((m) => m.id);
    send({ t: 'a-rpd-trip', k: 'server', c: code, to: targets });
    return joinServer(code);
  }

  function groupEntries(entries) {
    const groups = new Map();
    for (const entry of entries) {
      const key = entry.party ? 'party:' + entry.party : 'solo:' + entry.id;
      if (!groups.has(key)) groups.set(key, { key, members: [] });
      groups.get(key).members.push(entry);
    }
    for (const group of groups.values()) group.members.sort((a, b) => (a.id < b.id ? -1 : 1));
    return groups;
  }

  function findSubset(groups, target) {
    const m = groups.length;
    const memo = new Map();
    const go = (i, rem) => {
      if (rem === 0) return [];
      if (i >= m || rem < 0) return null;
      const key = i * 64 + rem;
      if (memo.has(key)) return memo.get(key);
      const group = groups[i];
      let res = null;
      if (group.members.length <= rem) {
        const rest = go(i + 1, rem - group.members.length);
        if (rest) res = [group, ...rest];
      }
      if (!res) res = go(i + 1, rem);
      memo.set(key, res);
      return res;
    };
    return go(0, target);
  }

  // Put whole parties on one team and fill both teams to exactly teamSize.
  // The host's party goes to team ALPHA; the rest fills ALPHA, then BRAVO.
  function pickTeams(entries, teamSize, hostKey) {
    const groups = [...groupEntries(entries).values()];
    const host = groups.find((g) => g.key === hostKey);
    if (!host || host.members.length > teamSize) return null;
    if (entries.length < teamSize * 2) return null;
    const others = groups.filter((g) => g !== host)
      .sort((a, b) => b.members.length - a.members.length || (a.key < b.key ? -1 : 1));
    const restA = findSubset(others, teamSize - host.members.length);
    if (!restA) return null;
    const used = new Set([host, ...restA]);
    const teamBGroups = findSubset(others.filter((g) => !used.has(g)), teamSize);
    if (!teamBGroups) return null;
    const teamAGroups = [host, ...restA];
    const roster = [];
    let slotA = 0;
    for (const g of teamAGroups) for (const m of g.members) {
      roster.push({ id: m.id, name: m.name || 'PILOT', team: 0, spawn: slotA++, party: m.party || '' });
    }
    let slotB = 3;
    for (const g of teamBGroups) for (const m of g.members) {
      roster.push({ id: m.id, name: m.name || 'PILOT', team: 1, spawn: slotB++, party: m.party || '' });
    }
    if (slotA !== teamSize || slotB !== teamSize + 3) return null;
    return roster;
  }

  function checkStart() {
    if (online.phase !== 'queue' || online.queue.timedOut) return;
    const def = MODES[online.queue.mode];
    if (!def) return;
    const cutoff = now() - READY_TTL;
    const entries = [...online.ready.values()].filter((e) => e.mode === def.id && e.at >= cutoff);
    // Our own ready message is never echoed back to us, so add our own seat.
    const selfId = myId();
    if (selfId && !entries.some((e) => e.id === selfId)) {
      entries.push({ id: selfId, name: myName(), party: online.queue.party || '', mode: def.id, at: now() });
    }
    if (entries.length < def.need) return;
    entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    if (entries[0].id !== selfId) return;      // the lowest pilot id is the host
    const me = entries.find((e) => e.id === selfId);
    const hostKey = me.party ? 'party:' + me.party : 'solo:' + me.id;
    const roster = pickTeams(entries, def.teamSize, hostKey);
    if (!roster) return;
    if (online.pendingStart) return;
    const matchId = randHex(6);
    online.pendingStart = { m: matchId, mode: def.id, roster, at: now(), left: online.ready.size };
    sendStart();
  }

  function sendStart() {
    const pending = online.pendingStart;
    if (!pending) return;
    send({ t: 'a-rpd-start', m: pending.m, mode: pending.mode, roster: pending.roster, host: myId() });
  }

  // --- match lifecycle ------------------------------------------------------------
  function beginMatch(m, mode, roster, asHost) {
    const def = MODES[mode];
    if (!def || !Array.isArray(roster)) return;
    if (online.pendingStart && online.pendingStart.m === m && !asHost) return;
    if (online.match && online.match.id === m) return;
    if (online.phase === 'match') return;
    const cleanRoster = roster.slice(0, def.need * 2).map((r, i) => ({
      id: String(r.id || '').slice(0, 16), name: String(r.name || 'PILOT').toUpperCase().slice(0, 20),
      team: r.team === 1 ? 1 : 0, spawn: clamp(Math.round(Number(r.spawn) || 0), 0, 5), party: String(r.party || '').slice(0, 16)
    })).filter((r) => r.id);
    const me = cleanRoster.find((r) => r.id === myId());
    if (!me) return;
    online.pendingStart = null;
    online.queue = null;
    online.mode = mode;
    online.phase = 'match';
    online.showResults = false;
    online.results = null;
    const match = {
      id: m, mode: def.id, teamSize: def.teamSize, roster: cleanRoster, host: asHost ? myId() : '',
      me, team: me.team, spawn: me.spawn,
      scores: [0, 0], kills: {}, deaths: {}, alive: {},
      startedAt: now(), endsAt: now() + MATCH_SECONDS * 1000, timeLeft: MATCH_SECONDS,
      shield: SHIELD_MAX, dead: false, respawnAt: 0, ended: false, launched: false,
      lastGun: 0, lastMissile: 0, lastHello: 0, startSends: 0
    };
    for (const r of cleanRoster) { match.alive[r.id] = true; match.kills[r.id] = 0; match.deaths[r.id] = 0; }
    online.match = match;
    joinRoom('match-' + m, MATCH_ROOM_CAP);
    feed('MATCH FOUND · ' + def.label + ' · TEAM ' + (me.team === 0 ? 'ALPHA' : 'BRAVO') + ' · OPENING ROOM…', 'good');
    changed();
  }

  function launchMatch() {
    const match = online.match;
    if (!match || match.ended || match.launched) return;
    match.launched = true;
    match.startedAt = now();
    match.endsAt = now() + MATCH_SECONDS * 1000;
    match.timeLeft = MATCH_SECONDS;
    feed('MATCH LIVE · ' + (match.team === 0 ? 'TEAM ALPHA' : 'TEAM BRAVO') + ' · FIRST TO ' + MATCH_TARGET + ' KILLS', 'good');
    try {
      hooks.onMatchStart?.({ id: match.id, mode: match.mode, roster: match.roster, team: match.team, teamSize: match.teamSize, spawn: spawnPoint(match.spawn), matchId: match.id });
    } catch (error) { console.warn('[RPD online] match start:', error); }
  }

  function entryOf(id) {
    const match = online.match;
    if (!match) return null;
    return match.roster.find((r) => r.id === id) || null;
  }

  function applyDown(who, by) {
    const match = online.match;
    if (!match || match.ended) return false;
    const victim = entryOf(who);
    if (!victim || match.alive[who] === false) return false;
    match.alive[who] = false;
    match.deaths[who] = (match.deaths[who] || 0) + 1;
    match.scores[1 - victim.team] = (match.scores[1 - victim.team] || 0) + 1;
    if (by && by !== who) {
      const killer = entryOf(by);
      if (killer && killer.team !== victim.team) match.kills[by] = (match.kills[by] || 0) + 1;
    }
    return true;
  }

  function localDown(by) {
    const match = online.match;
    if (!match || match.ended || match.dead) return;
    match.dead = true;
    match.shield = 0;
    note('down-out', { who: myId(), by: by || '' });
    send({ t: 'a-rpd-down', m: match.id, who: myId(), by: by || '' });
    const fresh = applyDown(myId(), by || '');
    const killer = by ? entryOf(by) : null;
    try { hooks.onPlayerDown?.({ by: killer ? killer.name : by ? 'PILOT' : '', respawnIn: RESPAWN_SECONDS, crashed: !by }); } catch { /* ignored */ }
    if (!fresh) return;
    checkEnd();
  }

  function respawnSelf() {
    const match = online.match;
    if (!match) return;
    match.dead = false;
    match.shield = SHIELD_MAX;
    match.alive[myId()] = true;
    send({ t: 'a-rpd-alive', m: match.id, who: myId() });
    try { hooks.onRespawn?.({ spawn: spawnPoint(match.spawn) }); } catch (error) { console.warn('[RPD online] respawn:', error); }
    feed('RESPAWNED · SHIELD ' + SHIELD_MAX + '%', 'info');
    changed();
  }

  function checkEnd() {
    const match = online.match;
    if (!match || match.ended) return;
    if (match.scores[0] >= MATCH_TARGET || match.scores[1] >= MATCH_TARGET || match.timeLeft <= 0) finishMatch();
  }

  function finishMatch(forcedWinner) {
    const match = online.match;
    if (!match || match.ended) return;
    match.ended = true;
    match.dead = false;
    let winner;
    if (forcedWinner === 0 || forcedWinner === 1 || forcedWinner === -1) winner = forcedWinner;
    else winner = match.scores[0] === match.scores[1] ? -1 : (match.scores[0] > match.scores[1] ? 0 : 1);
    const message = { t: 'a-rpd-end', m: match.id, winner, s: match.scores.slice() };
    send(message);
    const id = match.id;
    window.setTimeout(() => { if (online.roomCode === 'match-' + id || (online.phase === 'match' && online.match?.id === id)) send(message); }, 140);
    const myTeam = match.team;
    const outcome = winner === -1 ? 'draw' : (winner === myTeam ? 'win' : 'loss');
    const myKills = match.kills[myId()] || 0;
    const reward = (outcome === 'win' ? REWARD.win : outcome === 'loss' ? REWARD.loss : REWARD.draw) + myKills * REWARD.kill;
    try { engine.addCredits(reward); } catch { /* wallet optional */ }
    const results = {
      matchId: id, mode: match.mode, winner, outcome, scores: match.scores.slice(),
      myTeam, roster: match.roster.map((r) => ({
        id: r.id, name: r.name, team: r.team, kills: match.kills[r.id] || 0, deaths: match.deaths[r.id] || 0, me: r.id === myId()
      })),
      reward, kills: myKills, deaths: match.deaths[myId()] || 0, at: Date.now()
    };
    online.results = results;
    online.showResults = true;
    online.phase = 'results';
    online.match = null;
    feed(outcome === 'win' ? 'VICTORY · +$' + reward : outcome === 'loss' ? 'DEFEAT · +$' + reward : 'DRAW · +$' + reward, outcome === 'win' ? 'good' : 'warn');
    try { hooks.onMatchEnd?.(results); } catch (error) { console.warn('[RPD online] match end:', error); }
    changed();
    // After the result card opens, the party gathers again in its lobby. Solo
    // pilots drop the match room and stay on the result card.
    window.setTimeout(() => {
      if (online.results !== results) return;
      const keepParty = online.partyCache;
      if (keepParty) rejoinParty();
      else { leaveRoom(); online.phase = 'results'; changed(); }
    }, 1500);
  }

  function forfeitMatch(options = {}) {
    const match = online.match;
    if (!match || match.ended) return false;
    if (options.silent) {
      send({ t: 'a-rpd-leave', m: match.id, who: myId() });
      match.ended = true;
      online.match = null;
      return true;
    }
    send({ t: 'a-rpd-leave', m: match.id, who: myId() });
    finishMatch(1 - match.team);
    return true;
  }

  function playAgain() {
    const results = online.results;
    online.showResults = false;
    if (!results) return { ok: false, reason: 'NO MATCH' };
    online.results = null;
    if (online.partyCache) {
      if (online.phase === 'party' && online.party && isPartyLeader()) return startPartySearch(results.mode);
      if (online.phase !== 'party') rejoinParty();
      return { ok: true, waiting: true };
    }
    return startQueue(results.mode);
  }

  function backToMenu() {
    online.showResults = false;
    online.results = null;
    if (online.phase === 'match') forfeitMatch({ silent: true });
    if (online.partyCache) { if (online.phase !== 'party') rejoinParty(); }
    else { leaveRoom(); online.phase = 'menu'; }
    changed();
    return true;
  }

  // Called when the player leaves the flight layer for the hangar or menu.
  function handleMenuReturn() {
    online.showResults = false;
    online.results = null;
    if (online.phase === 'match' && online.match) {
      send({ t: 'a-rpd-leave', m: online.match.id, who: myId() });
      online.match = null;
    }
    if (online.phase === 'queue' || online.phase === 'match' || online.phase === 'results' || online.phase === 'server') {
      const keepParty = online.partyCache;
      online.queue = null;
      online.server = null;
      online.party = null;
      online.phase = 'menu';
      leaveRoom();
      // A party pilot who leaves the cockpit goes back to the party lobby.
      if (keepParty) enterParty(keepParty);
    }
    changed();
    return true;
  }

  // --- public servers -----------------------------------------------------------
  function joinServer(code) {
    const clean = String(code || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 18);
    if (!clean) return { ok: false, reason: 'PICK A SERVER' };
    if (online.phase === 'match') return { ok: false, reason: 'FINISH THE MATCH FIRST' };
    online.mode = 'server';
    online.phase = 'server';
    online.showResults = false;
    online.results = null;
    online.queue = null;
    online.server = { code: clean, name: clean.toUpperCase(), capacity: 20, armed: false, shield: SHIELD_MAX, dead: false, respawnAt: 0, ready: false };
    joinRoom(clean, 20);
    changed();
    return { ok: true };
  }

  function leaveServer() {
    if (online.phase !== 'server') return false;
    online.server = null;
    if (online.partyCache) rejoinParty();
    else { online.phase = 'menu'; leaveRoom(); changed(); }
    return true;
  }

  function setServerArmed(on) {
    if (online.phase !== 'server' || !online.server) return false;
    online.server.armed = !!on;
    try { engine.setPvp(!!on); } catch { /* ignored */ }
    changed();
    return online.server.armed;
  }

  async function scanServers() {
    if (online.scanning) return online.serverCounts;
    online.scanning = true;
    changed();
    try {
      const map = await engine.scanServers();
      const counts = {};
      if (map && typeof map.forEach === 'function') map.forEach((value, key) => { counts[String(key).toLowerCase()] = Number(value) || 0; });
      online.serverCounts = counts;
    } catch { /* keep the old counts */ }
    online.scanning = false;
    changed();
    return online.serverCounts;
  }

  // --- combat -------------------------------------------------------------------
  function forwardOf(state) {
    const h = Number(state.heading) || 0;
    const p = Number(state.pitch) || 0;
    return { x: Math.sin(h) * Math.cos(p), y: Math.sin(p), z: Math.cos(h) * Math.cos(p) };
  }

  function findTarget(spec, myTeam) {
    let st;
    try { st = engine.getState(); } catch { return null; }
    if (!st || !Number.isFinite(st.x)) return null;
    const fwd = forwardOf(st);
    let best = null, bestDot = spec.cone;
    let peers;
    try { peers = engine.getPeers(); } catch { return null; }
    for (const peer of peers) {
      if (!peer || !peer.hasPose || peer.id === myId()) continue;
      if (myTeam !== undefined && myTeam !== null) {
        const entry = entryOf(peer.id);
        if (entry && entry.team === myTeam) continue;
      }
      const dx = peer.x - st.x, dy = peer.y - st.y, dz = peer.z - st.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > spec.range || dist < 4) continue;
      const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / dist;
      if (dot > bestDot) { bestDot = dot; best = peer; }
    }
    return best;
  }

  function fireAt(kind) {
    const weapon = kind === 'missile' ? MISSILE : GUN;
    const stamp = now();
    if (online.phase === 'match') {
      const match = online.match;
      if (!match || match.ended || match.dead) return;
      if (stamp - match.startedAt < 1500) return;         // short truce while everyone loads in
      if (kind === 'missile') {
        if (stamp - match.lastMissile < MISSILE.gap) return;
        match.lastMissile = stamp;
      } else {
        if (stamp - match.lastGun < GUN.gap) return;
        match.lastGun = stamp;
      }
      const target = findTarget(weapon, match.team);
      if (!target) return;
      note('hit-out', { to: target.id, k: kind, me: myId() });
      send({ t: 'a-rpd-hit', m: match.id, to: target.id, k: weapon === MISSILE ? 'missile' : 'gun', n: myName(), rid: randHex(8) });
      const entry = entryOf(target.id);
      try { hooks.onHitMarker?.({ hit: true, name: entry ? entry.name : 'PILOT', kind }); } catch { /* ignored */ }
    } else if (online.phase === 'server' && online.server && online.server.armed && !online.server.dead) {
      if (kind === 'missile') {
        if (stamp - (online.server.lastMissile || 0) < MISSILE.gap) return;
        online.server.lastMissile = stamp;
      }
      const target = findTarget(weapon, null);
      if (!target) return;
      send({ t: 'a-rpd-hit', m: 'srv', to: target.id, k: weapon === MISSILE ? 'missile' : 'gun', n: myName(), rid: randHex(8) });
      try { hooks.onHitMarker?.({ hit: true, name: String(target.name || 'PILOT'), kind }); } catch { /* ignored */ }
    }
  }

  function damageMe(kind, from, fromName, matchId) {
    const weapon = kind === 'missile' ? MISSILE : GUN;
    if (online.phase === 'match' && online.match && online.match.id === matchId) {
      const match = online.match;
      if (match.ended || match.dead) return;
      match.shield = clamp(match.shield - weapon.dmg, 0, SHIELD_MAX);
      try { hooks.onDamage?.({ shield: match.shield, dmg: weapon.dmg, from: fromName || 'PILOT', kind }); } catch { /* ignored */ }
      if (match.shield <= 0) localDown(from);
    } else if (online.phase === 'server' && online.server && matchId === 'srv' && online.server.armed) {
      if (online.server.dead) return;
      online.server.shield = clamp(online.server.shield - weapon.dmg, 0, SHIELD_MAX);
      try { hooks.onDamage?.({ shield: online.server.shield, dmg: weapon.dmg, from: fromName || 'PILOT', kind }); } catch { /* ignored */ }
      if (online.server.shield <= 0) {
        online.server.dead = true;
        online.server.respawnAt = now() + RESPAWN_SECONDS * 1000;
        send({ t: 'a-rpd-down', m: 'srv', who: myId(), by: from || '' });
        try { hooks.onPlayerDown?.({ by: fromName || 'PILOT', respawnIn: RESPAWN_SECONDS, crashed: false }); } catch { /* ignored */ }
        changed();
      }
    }
  }

  function reportCrash() {
    if (online.phase === 'match' && online.match && !online.match.ended) {
      localDown('');
      return true;
    }
    if (online.phase === 'server' && online.server && online.server.armed && !online.server.dead) {
      online.server.dead = true;
      online.server.respawnAt = now() + RESPAWN_SECONDS * 1000;
      send({ t: 'a-rpd-down', m: 'srv', who: myId(), by: '' });
      try { hooks.onPlayerDown?.({ by: '', respawnIn: RESPAWN_SECONDS, crashed: true }); } catch { /* ignored */ }
      changed();
      return true;
    }
    return false;
  }

  function canReportCrash() {
    if (online.phase === 'match' && online.match && !online.match.ended && online.match.launched) return true;
    if (online.phase === 'server' && online.server && online.server.armed && !online.server.dead) return true;
    return false;
  }

  // --- messages -----------------------------------------------------------------
  function onMessage(data, from) {
    if (!data || typeof data.t !== 'string' || !from || from === myId()) return;
    const stamp = now();
    const type = data.t;
    if (type === 'a-rpd-hello') {
      const party = String(data.p || '').toUpperCase().slice(0, 10);
      online.presence.set(from, { id: from, name: String(data.n || 'PILOT').toUpperCase().slice(0, 20), party, at: stamp });
      if (online.phase === 'party' && online.party && party === online.party.code) {
        refreshParty();
        // Answer a new hello at once. A tab in the background can have its
        // timers slowed to a crawl; a reply here keeps the pilot list complete
        // for everyone without waiting for that tab's timer.
        if (online.status === 'online' && stamp - online.lastHello > 500 && party === online.party.code) {
          online.lastHello = stamp;
          send({ t: 'a-rpd-hello', p: online.party.code, n: myName() });
        }
      }
      return;
    }
    if (type === 'a-rpd-ready') {
      const mode = String(data.mode || '');
      if (!MODES[mode]) return;
      const party = String(data.p || '').toUpperCase().slice(0, 10);
      online.ready.set(from, { id: from, name: String(data.n || 'PILOT').toUpperCase().slice(0, 20), party, mode, at: stamp });
      if (online.phase === 'queue' && online.queue && mode === online.queue.mode) {
        refreshFound();
        // Same idea as the hello reply: keep this pilot visible in the queue
        // even when a background tab's timers are throttled.
        if (online.status === 'online' && stamp - online.lastReady > 500) {
          online.lastReady = stamp;
          send({ t: 'a-rpd-ready', mode: online.queue.mode, p: online.queue.party || '', n: myName() });
        }
      }
      return;
    }
    if (type === 'a-rpd-trip') {
      if (!Array.isArray(data.to) || !data.to.includes(myId())) return;
      if (data.k === 'queue' && MODES[data.m]) {
        const code = String(data.c || '').toUpperCase().slice(0, 10);
        if (online.partyCache && code && code !== online.partyCache) return;
        startQueue(data.m, code);
      } else if (data.k === 'server' && data.c) {
        joinServer(data.c);
      }
      return;
    }
    if (type === 'a-rpd-chat') {
      if (!online.party || online.phase !== 'party') return;
      if (String(data.c || '').toUpperCase() !== online.party.code) return;
      addChat({ id: from, name: String(data.n || 'PILOT').toUpperCase().slice(0, 20), text: String(data.text || '').slice(0, 120), own: false });
      return;
    }
    if (type === 'a-rpd-start') {
      if (online.phase !== 'queue') return;
      const mode = String(data.mode || '');
      if (!MODES[mode] || online.queue?.mode !== mode) return;
      if (!Array.isArray(data.roster) || !data.roster.some((r) => r && r.id === myId())) return;
      if (online.pendingStart) {
        // Our own start was already sent; someone else opened the match first.
        if (insideRoster(online.pendingStart.roster, from) || from < myId()) { online.pendingStart = null; starting = false; }
        else return;
      }
      beginMatch(String(data.m || '').slice(0, 16), mode, data.roster, false);
      return;
    }
    if (type === 'a-rpd-hit') {
      if (data.to !== myId()) return;
      const rid = String(data.rid || '');
      if (rid) {
        if (online.seenRid.has(rid)) return;
        online.seenRid.add(rid);
        if (online.seenRid.size > 120) online.seenRid.delete(online.seenRid.values().next().value);
      }
      const matchId = String(data.m || '');
      const shooter = entryOf(from);
      // Public servers have no roster, so the hit message carries the callsign.
      const shooterName = shooter ? shooter.name : String(data.n || 'PILOT').toUpperCase().slice(0, 20);
      note('hit-in', { from, to: data.to, k: data.k, me: myId(), shooter: !!shooter });
      damageMe(String(data.k || 'gun'), from, shooterName, matchId);
      return;
    }
    if (type === 'a-rpd-down') {
      const matchId = String(data.m || '');
      if (online.phase !== 'match' || !online.match || online.match.id !== matchId) return;
      const who = String(data.who || '');
      const by = String(data.by || '');
      note('down-in', { from, who, by, me: myId() });
      const fresh = applyDown(who, by);
      if (!fresh) return;
      if (who !== myId()) {
        const victim = entryOf(who);
        const killer = by ? entryOf(by) : null;
        feed((victim ? victim.name : 'PILOT') + ' DOWN' + (killer ? ' · ' + killer.name : ''), killer && killer.team === online.match.team ? 'good' : 'warn');
      }
      checkEnd();
      return;
    }
    if (type === 'a-rpd-alive') {
      if (online.phase !== 'match' || !online.match || online.match.id !== String(data.m || '')) return;
      const who = String(data.who || '');
      if (entryOf(who)) online.match.alive[who] = true;
      return;
    }
    if (type === 'a-rpd-leave') {
      if (online.phase !== 'match' || !online.match || online.match.id !== String(data.m || '')) return;
      const who = String(data.who || '');
      const entry = entryOf(who);
      if (!entry || online.match.ended) return;
      feed(entry.name + ' LEFT THE MATCH', 'warn');
      // A 1v1 ends when one pilot leaves. In 2v2 / 3v3 the rest of the match
      // goes on: the pilot who left counts as one down for their team.
      if (online.match.mode === '1v1') { finishMatch(1 - entry.team); return; }
      applyDown(who, '');
      checkEnd();
      return;
    }
    if (type === 'a-rpd-end') {
      if (online.phase !== 'match' || !online.match || online.match.id !== String(data.m || '')) return;
      finishMatch(Number(data.winner));
      return;
    }
  }

  function insideRoster(roster, id) {
    return Array.isArray(roster) && roster.some((r) => r && r.id === id);
  }

  function refreshFound() {
    if (!online.queue) return;
    const cutoff = now() - READY_TTL;
    const def = MODES[online.queue.mode];
    const found = [...online.ready.values()]
      .filter((e) => e.mode === online.queue.mode && e.at >= cutoff)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    if (!found.some((e) => e.id === myId())) found.push({ id: myId(), name: myName(), party: online.queue.party, mode: online.queue.mode });
    online.queue.found = found;
    online.queue.need = def.need;
  }

  // --- periodic work ------------------------------------------------------------
  function tick() {
    const stamp = now();
    online.lastTick = stamp;
    // prune stale entries
    for (const [id, entry] of online.presence) if (stamp - entry.at > PRESENCE_TTL) online.presence.delete(id);
    for (const [id, entry] of online.ready) if (stamp - entry.at > READY_TTL) online.ready.delete(id);

    if (online.phase === 'party' && online.party) {
      refreshParty();
      if (online.status === 'online' && stamp - online.lastHello >= HELLO_EVERY) {
        online.lastHello = stamp;
        send({ t: 'a-rpd-hello', p: online.party.code, n: myName() });
      }
      return;
    }

    if (online.phase === 'queue' && online.queue) {
      const queue = online.queue;
      if (queue.timedOut) return;
      if (stamp - online.lastHello >= HELLO_EVERY) {
        online.lastHello = stamp;
        send({ t: 'a-rpd-hello', p: queue.party || '', n: myName() });
      }
      if (queue.party && online.status === 'online') {
        // Keep party presence fresh inside the queue room.
        online.presence.set(myId(), { id: myId(), name: myName(), party: queue.party, at: stamp });
      }
      if (stamp - online.lastReady >= READY_EVERY) {
        online.lastReady = stamp;
        send({ t: 'a-rpd-ready', mode: queue.mode, p: queue.party || '', n: myName() });
        refreshFound();
      }
      if (online.pendingStart) {
        const pending = online.pendingStart;
        // Re-send the start a few times so a lost packet cannot strand anyone.
        sendStart();
        if (stamp - pending.at >= START_REPEAT_MS) {
          const hostEntry = pending.roster.find((r) => r.id === myId());
          online.pendingStart = null;
          if (hostEntry) beginMatch(pending.m, pending.mode, pending.roster, true);
          return;
        }
      } else {
        checkStart();
      }
      if (stamp - queue.startAt > QUEUE_TIMEOUT) {
        queue.timedOut = true;
        feed('NO MATCH FOUND · NO OTHER PILOTS IN THE QUEUE', 'warn');
        changed();
      }
      return;
    }

    if (online.phase === 'match' && online.match) {
      const match = online.match;
      if (match.ended || !match.launched) return;
      match.timeLeft = Math.max(0, (match.endsAt - stamp) / 1000);
      if (online.status === 'online' && stamp - match.lastHello >= HELLO_EVERY) {
        match.lastHello = stamp;
        send({ t: 'a-rpd-hello', m: match.id, n: myName() });
      }
      if (match.dead && stamp >= match.respawnAt) respawnSelf();
      if (match.timeLeft <= 0) { finishMatch(); return; }
      return;
    }

    if (online.phase === 'server' && online.server) {
      const server = online.server;
      if (server.dead && stamp >= server.respawnAt) {
        server.dead = false;
        server.shield = SHIELD_MAX;
        server.lastMissile = 0;
        const slot = Math.floor(Math.random() * 6);
        try { hooks.onRespawn?.({ spawn: spawnPoint(slot), server: true }); } catch { /* ignored */ }
        changed();
      }
    }
  }

  function start() {
    if (timer) return;
    timer = window.setInterval(() => { try { tick(); } catch (error) { console.warn('[RPD online] tick:', error); } }, 250);
  }
  function stop() {
    if (!timer) return;
    window.clearInterval(timer);
    timer = 0;
  }

  function getState() { return online; }

  return {
    state: online, getState, start, stop,
    createParty, joinParty, leaveParty, rejoinParty, sendChat,
    startQueue, leaveQueue, startPartySearch, startPartyServer,
    joinServer, leaveServer, setServerArmed, scanServers,
    reportCrash, canReportCrash, fireAt, onWeaponFire: fireAt,
    forfeitMatch, playAgain, backToMenu, handleMenuReturn,
    spawnPoint
  };
}
