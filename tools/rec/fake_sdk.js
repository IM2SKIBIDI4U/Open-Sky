// Fake CrazyGames SDK v3 for local recording and checks. Not shipped in the zip.
(() => {
  const q = new URLSearchParams(location.search);
  const logs = [];
  window.__cgLogs = logs;
  const log = (type, data) => { logs.push({ type, data, t: Date.now() }); try { window.__cgPost && window.__cgPost(type, data); } catch {} };
  window.addEventListener('message', (e) => {
    if (e && e.source === window.parent && e.data && typeof e.data === 'object' && e.data.type && !e.data.__fromPage) log(e.data.type, e.data.data);
  });
  const settingsListeners = [];
  const joinListeners = [];
  let settings = { muteAudio: q.get('mute') === '1', disableChat: q.get('disableChat') === '1' };
  const inviteParams = q.get('inviteParams') ? JSON.parse(q.get('inviteParams')) : null;
  const sdk = {
    environment: q.get('env') || 'local',
    init: async () => { log('init'); await new Promise((r) => setTimeout(r, Number(q.get('initDelay') || 0))); },
    game: {
      loadingStart: async () => log('loadingStart'),
      loadingStop: async () => log('loadingStop'),
      gameplayStart: async () => log('gameplayStart'),
      gameplayStop: async () => log('gameplayStop'),
      get settings() { return { ...settings }; },
      addSettingsChangeListener: (fn) => { settingsListeners.push(fn); },
      updateRoom: async (u) => { log('updateRoom', u); return true; },
      leftRoom: async () => log('leftRoom'),
      inviteLink: async (p) => { const url = 'https://www.crazygames.com/game/opensky?invite=' + encodeURIComponent(JSON.stringify(p || {})); log('inviteLink', p); return url; },
      showInviteButton: async (p) => log('showInviteButton', p),
      hideInviteButton: async () => log('hideInviteButton'),
      isInstantMultiplayer: q.get('instantJoin') === 'true',
      inviteParams,
      addJoinRoomListener: (fn) => { joinListeners.push(fn); },
    },
    ad: { hasAdblock: async () => false, requestAd: (t, c) => { c && c.adError && c.adError({ code: 'other' }); } },
  };
  window.__cgTest = {
    logs,
    sendJoin: (p) => joinListeners.forEach((fn) => fn(p)),
    setSettings: (s) => { settings = { ...settings, ...s }; settingsListeners.forEach((fn) => fn(settings)); },
  };
  window.CrazyGames = { SDK: sdk };
  // Server messages queued by the recorder (?msg=[[ms, type, data], ...]).
  try {
    const msgs = JSON.parse(q.get('msg') || '[]');
    for (const [ms, kind, data] of msgs) setTimeout(() => { if (kind === 'invite') log('inviteUrl', data); }, ms);
  } catch {}
  // for recordings: move a join request or change settings at a set time
  window.__cgAt = (ms, fn) => setTimeout(fn, ms);
})();
