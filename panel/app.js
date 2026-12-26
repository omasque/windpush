/* Home panel: talks straight to Home Assistant on the same address. No build step, no libraries.
   Old-browser safe on purpose (no optional chaining). To add a device, add a tile to TILES. */
'use strict';
const $ = s => document.querySelector(s), ORIGIN = location.origin + '/';
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let S = {}, daily = [], hourly = [], ws, seq = 0, waiting = {}, open = null, sawUntil = 0, retry = 1000;

/* ---------- sign-in ---------- */
let auth = JSON.parse(localStorage.getItem('home-auth') || 'null'), access = null;
async function tokenCall(f) {
  const r = await fetch('/auth/token', { method: 'POST', body: new URLSearchParams(Object.assign({ client_id: ORIGIN }, f)) });
  if (!r.ok) { const e = new Error('refused'); e.refused = r.status === 400 || r.status === 403; throw e; }
  return r.json();
}
async function signIn(username, password) {
  const post = (u, b) => fetch(u, { method: 'POST', body: JSON.stringify(b) }).then(r => r.json());
  const f = await post('/auth/login_flow', { client_id: ORIGIN, handler: ['homeassistant', null], redirect_uri: ORIGIN });
  const r = await post('/auth/login_flow/' + f.flow_id, { client_id: ORIGIN, username, password });
  if (r.type !== 'create_entry') throw new Error('wrong');
  const t = await tokenCall({ grant_type: 'authorization_code', code: r.result });
  auth = { refresh: t.refresh_token }; localStorage.setItem('home-auth', JSON.stringify(auth)); access = t.access_token;
}
$('#signin').addEventListener('submit', async e => {
  e.preventDefault(); $('#err').textContent = '';
  try { await signIn($('#u').value.trim(), $('#p').value); $('#p').value = ''; $('#signin').hidden = true; connect(); }
  catch (x) { $('#err').textContent = x.message === 'wrong' ? 'That name or password is not right. Try again.' : 'Home Assistant did not answer. Check the Wi-Fi and try again.'; }
});

/* ---------- live link ---------- */
function send(m, onEvent) {
  return new Promise((ok, no) => {
    if (!ws || ws.readyState !== 1) return no(new Error('offline'));
    const id = ++seq; waiting[id] = { ok, no, onEvent }; ws.send(JSON.stringify(Object.assign({ id }, m)));
  });
}
async function connect() {
  if (!auth) { $('#signin').hidden = false; return; }
  try { access = (await tokenCall({ grant_type: 'refresh_token', refresh_token: auth.refresh })).access_token; }
  catch (e) {
    if (e.refused) { localStorage.removeItem('home-auth'); auth = null; $('#signin').hidden = false; return; }
    return again();
  }
  const w = ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/websocket');
  seq = 0; waiting = {};
  w.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.type === 'auth_required') w.send(JSON.stringify({ type: 'auth', access_token: access }));
    else if (m.type === 'auth_ok') ready();
    else if (m.type === 'pong') w.alive = true;
    else if (waiting[m.id]) {
      const q = waiting[m.id];
      if (m.type === 'event') { if (q.onEvent) q.onEvent(m.event); }
      else if (m.success) q.ok(m.result); else q.no(new Error(m.error.message));
    }
  };
  w.alive = true;
  const beat = setInterval(() => { if (!w.alive) return w.close(); w.alive = false; if (w.readyState === 1) w.send(JSON.stringify({ id: ++seq, type: 'ping' })); }, 15000);
  w.onclose = () => { clearInterval(beat); if (w === ws) again(); };
}
function again() { $('#lost').hidden = false; cam.stop(); setTimeout(connect, retry); retry = Math.min(retry * 2, 2000); }
async function ready() {
  retry = 1000; $('#lost').hidden = true;
  (await send({ type: 'get_states' })).forEach(s => { S[s.entity_id] = s; });
  send({ type: 'subscribe_events', event_type: 'state_changed' }, e => {
    const n = e.data.new_state, id = e.data.entity_id; if (n) S[id] = n; else delete S[id]; if (id === PERSON) visitor(); later();
  });
  const W = weatherId();
  if (W) {
    send({ type: 'weather/subscribe_forecast', entity_id: W, forecast_type: 'daily' }, e => { daily = e.forecast || []; later(); }).catch(() => {});
    send({ type: 'weather/subscribe_forecast', entity_id: W, forecast_type: 'hourly' }, e => { hourly = e.forecast || []; later(); }).catch(() => {});
  }
  send({ type: 'get_config' }).then(c => { TZ = c.time_zone || TZ; later(); }).catch(() => {});
  draw(); visitor(); cam.start(); calendars(); airLook(); tankLook();
}
/* Asleep: the controller switched the unit off because every room is cool enough, and will switch it back on. Any press of the unit's
   own controls ends that, so Off means off. */
/* Turn on picks the mode from the average of the rooms (owner, 21 Dec): 21 or below heat, 23 or above cool, fan in between. */
const startMode = () => {
  const t = ROOMS().map(k => Number(at(k).current_temperature)).filter(v => v > 0), h = t.length ? Math.round(t.reduce((a, b) => a + b, 0) / t.length * 10) / 10 : Number(at('climate.ac_0').current_temperature);
  return h > 0 && h <= 21 ? 'heat' : h >= 23 ? 'cool' : 'fan_only';
};
const asleep = () => st('input_boolean.aircon_asleep') === 'on' && st('climate.ac_0') === 'off';
const AUTO = 'input_boolean.aircon_context_auto', autoOn = () => st(AUTO) === 'on';      // owner 24 Dec: Context auto moves between heat, fan and cool; a mode picked by hand ends it and stays
const acMode = () => { const c = at('sensor.aircon_controller'); return autoOn() ? 'context' : asleep() || st('input_boolean.aircon_asleep') === 'on' ? c.set_mode || st('climate.ac_0') : st('climate.ac_0'); };
const call = (domain, service, entity_id, data) => (domain === 'climate' && service === 'set_hvac_mode' && entity_id === 'climate.ac_0' ? Promise.all([AUTO, 'input_boolean.aircon_asleep'].filter(b => st(b) === 'on').map(b => call('input_boolean', 'turn_off', b))) : Promise.resolve()).then(() =>
  send({ type: 'call_service', domain, service, service_data: data || {}, target: { entity_id } })).catch(e => toast('That did not work: ' + e.message));
let tt; function toast(t) { const l = $('#lost'); l.textContent = t; l.hidden = false; clearTimeout(tt); tt = setTimeout(() => { l.hidden = true; l.textContent = 'No connection to Home Assistant. Trying again.'; }, 5000); }

/* ---------- reading the house ---------- */
const st = id => (S[id] ? S[id].state : undefined), at = id => {
  if (!S[id]) return {}; const a = S[id].attributes, t = id.startsWith('climate.') && S['input_number.room_target_' + id.slice(8)];
  if (id === 'climate.ac_0') { const k = (S['sensor.aircon_controller'] || {}).attributes || {}; if (k.unit_for && k.unit_set === a.temperature) return { ...a, temperature: k.unit_for }; }      // heating, the unit aims 1-2 over the rooms so it runs on slowly; show what was asked for
  return t && !isNaN(t.state) ? { ...a, temperature: Number(t.state) } : a;      // a room's wanted temperature is ours; the AirTouch is only told vent positions
};
/* the temperature a control should show and step from: the value just tapped (until Home Assistant confirms), else the live state */
/* One control path for every aircon control (room temperature, house temperature, room on/off). Each control keeps its latest
   target; taps during a send are queued and the newest wins; a send is only shown as done once Home Assistant reports it;
   a send that does not take is retried once, then the panel says so and shows the real value. */
const cmd = {};
const same = (a, b) => a != null && (a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.05));
const shownT = id => (cmd[id] && cmd[id].shown != null ? cmd[id].shown : at(id).temperature);
/* At 0 % the AirTouch calls a room "off". If the controller closed it because it is cold, nobody turned it off: it is on, at 0 %. */
const resting = id => st(id) === 'off' && (at('sensor.aircon_controller').closed_cold || []).includes(id.split('.')[1]) && st('input_select.room_intent_' + id.split('.')[1]) !== 'off';
const roomSt = id => (resting(id) ? 'fan_only' : st(id));      // owner 24 Dec, later: a room he turned on shows on, even while its vent is shut at 0 % because it is warm (or cool) enough
const shownMode = id => { const c = cmd[id + ':mode']; return c && c.shown != null ? c.shown : roomSt(id); };      // its own key: reading cmd[id] took the temperature being saved for "on"
const roomMode = (id, m) => ctlAsk(id + ':mode', m, () => roomSt(id), v => { call('input_select', 'select_option', 'input_select.room_intent_' + id.split('.')[1], { option: v }); call('climate', 'set_hvac_mode', id, { hvac_mode: v }); }, roomName(id));
const waitFor = (f, ms) => new Promise(res => { const t0 = Date.now(), tick = () => { if (f()) return res(true); if (Date.now() - t0 >= ms) return res(false); setTimeout(tick, 150); }; tick(); });
function ctlAsk(key, target, get, set, label) {
  const c = cmd[key] = cmd[key] || {}; c.target = target; c.get = get; c.set = set; c.label = label;
  if (c.busy) { draw(); return; }                       // the running loop picks up the newest target
  c.busy = true;
  (async () => {
    while (c.target != null) {
      const w = c.target; c.target = null; c.shown = w; draw();
      let ok = false;
      for (let tries = 0; tries < 2 && !ok; tries++) { c.set(w); ok = await waitFor(() => same(c.get(), w), 4000); }
      if (!ok) toast(`That did not take. ${c.label} is ${typeof c.get() === 'number' ? c.get() + '°' : c.get()}.`);
      c.shown = null; draw();
    }
    c.busy = false;
  })();
}
const known = v => v !== undefined && v !== 'unavailable' && v !== 'unknown';
const ids = (d, test) => Object.keys(S).filter(k => k.indexOf(d + '.') === 0 && (!test || test(k))).sort();
const weatherId = () => ids('weather')[0];
const ROOMS = () => ids('climate', k => k !== 'climate.ac_0');
const CAM = 'camera.front_camera_fluent', SEEN = [['person', 'Person'], ['vehicle', 'Vehicle'], ['pet', 'Pet'], ['motion', 'Movement']];
const seeing = () => SEEN.filter(x => st('binary_sensor.front_camera_' + x[0]) === 'on')[0];
let TZ = 'Australia/Melbourne';   // replaced by Home Assistant's own zone, so a tablet set to the wrong zone still shows house time
const time = t => new Date(t).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', timeZone: TZ });
const day = (t, o) => new Date(t).toLocaleDateString('en-AU', Object.assign({ timeZone: TZ }, o || { weekday: 'short' }));
const hour = t => +new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', timeZone: TZ }).slice(0, 2) % 24;
const clock = () => lcd(time(new Date()).replace(/[^0-9:]/g, ''), 4);
const sameDay = (a, b) => day(a, { dateStyle: 'short' }) === day(b, { dateStyle: 'short' });
const roomName = k => esc(at(k).friendly_name || k);
const HW = { performance: 'Boost', heat_pump: 'Heat pump', eco: 'Quiet', off: 'Off' };
const MODES = { off: 'Off', auto: 'Auto', cool: 'Cool', dry: 'Dry', fan_only: 'Fan', heat: 'Heat' };
const SKY = { 'clear-night': 'Clear', sunny: 'Sunny', partlycloudy: 'Part cloudy', cloudy: 'Cloudy', rainy: 'Rain', pouring: 'Heavy rain', lightning: 'Storms', 'lightning-rainy': 'Storms', fog: 'Fog', windy: 'Windy', 'windy-variant': 'Windy', hail: 'Hail', snowy: 'Snow', 'snowy-rainy': 'Sleet', exceptional: 'Warning' };

/* ---------- LCD drawing ---------- */
const SEG = { a: '3,1 19,1 15,5.6 7,5.6', b: '20.4,2.4 15.8,7 15.8,15.6 18.6,18 20.4,16.6', c: '20.4,35.6 15.8,31 15.8,22.4 18.6,20 20.4,21.4', d: '3,37 19,37 15,32.4 7,32.4', e: '1.6,35.6 6.2,31 6.2,22.4 3.4,20 1.6,21.4', f: '1.6,2.4 6.2,7 6.2,15.6 3.4,18 1.6,16.6', g: '4.6,19 7.2,16.7 14.8,16.7 17.4,19 14.8,21.3 7.2,21.3' };
const ON = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg', '-': 'g', ' ': '' };
function lcd(text, pad) {
  let x = 0, out = ''; text = String(text); while (text.replace(/[.:°]/g, '').length < (pad || 0)) text = ' ' + text;
  for (const ch of text) {
    if (ch === ':') { out += `<circle cx="${x + 3}" cy="12.5" r="2.4"/><circle cx="${x + 3}" cy="25.5" r="2.4"/>`; x += 9; }
    else if (ch === '.') { out += `<circle cx="${x + 1}" cy="34.6" r="2.2"/>`; x += 6; }
    else if (ch === '°') { out += `<circle cx="${x + 4}" cy="5.4" r="3.4" fill="none" stroke-width="2.8"/>`; x += 11; }
    else { for (const k in SEG) out += `<polygon transform="translate(${x})" points="${SEG[k]}"${(ON[ch] || '').indexOf(k) < 0 ? ' class="off"' : ''}/>`; x += 25; }
  }
  return `<svg class="lcd" viewBox="0 0 ${x + 1} 38" fill="currentColor" role="img" aria-label="${esc(text.trim())}"><g transform="skewX(-5) translate(2.6)">${out}</g></svg>`;
}
/* Real temperature dark, the one it is set to in light grey beside it. */
const pair = (a, on) => `<div class="pair">${temp(a.current_temperature)}${on && a.temperature != null ? `<span class="goal">${temp(a.temperature)}</span>` : ''}</div>`;
const temp = (v, pad) => (v == null || isNaN(v) ? lcd('--°') : lcd(Math.round(v) + '°', pad || 2));
const P = { sun: '<circle cx="12" cy="12" r="4.5"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.500 12h3M4.600 4.600l2 2M17.400 17.400l2 2M4.600 19.400l2-2M17.400 6.600l2-2"/>', moon: '<path d="M19 14.500A8 8 0 1 1 10 4.500a6.500 6.500 0 0 0 9 10z"/>', cloud: '<path d="M6 18h12a3.500 3.500 0 0 0 0-7h-.6A5.500 5.500 0 0 0 7 10.500 3.800 3.800 0 0 0 6 18z"/>', part: '<path d="M8 4V2M3 9H1M4.400 5.400L3 4M12.500 5.500l1.400-1.400M4.500 10a3.800 3.800 0 0 1 6-3.600M8 20h10a3.200 3.200 0 0 0 0-6.400h-.5a5 5 0 0 0-9.600-.4A3.400 3.400 0 0 0 8 20z"/>', rain: '<path d="M6 14h12a3.500 3.500 0 0 0 0-7h-.6A5.500 5.500 0 0 0 7 6.500 3.800 3.800 0 0 0 6 14zM8 17.500l-1 3M12.500 17.500l-1 3M17 17.500l-1 3"/>', storm: '<path d="M6 14h12a3.500 3.500 0 0 0 0-7h-.6A5.500 5.500 0 0 0 7 6.500 3.800 3.800 0 0 0 6 14zM13 12l-3.500 5H13l-2 5"/>', fog: '<path d="M4 8h16M2 12h16M6 16h16"/>', wind: '<path d="M2 9h12a3 3 0 1 0-3-3M2 13h17a3 3 0 1 1-3 3M2 17h8"/>' };
const ICON = { 'clear-night': 'moon', sunny: 'sun', partlycloudy: 'part', cloudy: 'cloud', rainy: 'rain', pouring: 'rain', hail: 'rain', snowy: 'rain', 'snowy-rainy': 'rain', lightning: 'storm', 'lightning-rainy': 'storm', fog: 'fog', windy: 'wind', 'windy-variant': 'wind' };
const pict = c => `<svg class="pict" viewBox="0 0 24 24" aria-hidden="true">${P[ICON[c] || 'cloud']}</svg>`;

/* ---------- tiles ---------- */
const name = (a, b) => `<div class="name">${a}<span>${b || ''}</span></div>`;
const waitTile = (n, t) => name(n) + lcd('--') + `<div class="sub">${t}</div>`;
const waitPage = (a, b) => `<div class="note"><p>${a}</p><p>${b}</p></div>`;
const kw = w => lcd((Math.max(0, w) / 1000).toFixed(1), 2);
const hotWater = () => ids('water_heater')[0];
const players = () => ids('media_player');
const mmss = x => { x = Math.round(+x || 0); return Math.floor(x / 60) + ':' + String(x % 60).padStart(2, '0'); };
/* One row per speaker or TV: artwork, track, artist, album, app, time, every control its device supports, and a volume slider. */
function playerRow(k) {
  const a = at(k) || {}, s = st(k), on = known(s), f = a.supported_features || 0, has = b => (f & b) === b;
  const vol = Math.round((a.volume_level || 0) * 100), muted = a.is_volume_muted === true, playing = s === 'playing';
  const title = a.media_title || (on ? s : 'Not answering');
  const sub = [a.media_artist, a.media_album_name].filter(Boolean).join(' · ');
  const from = [a.app_name || a.source, a.media_duration ? mmss(a.media_position) + ' / ' + mmss(a.media_duration) : ''].filter(Boolean).join(' · ');
  const btn = (act, data, label, pressed) => `<button class="btn" data-do="${act}" data-id="${k}"${data ? ` data-v='${data}'` : ''}${pressed !== undefined ? ` aria-pressed="${pressed}"` : ''}>${label}</button>`;
  const rep = a.repeat || 'off', nextRep = { off: 'all', all: 'one', one: 'off' }[rep] || 'all';
  const ctl = [
    has(16) ? btn('media_player.media_previous_track', '', 'Previous') : '',
    (has(16384) || has(1)) && on ? btn('media_player.media_play_pause', '', playing ? 'Pause' : 'Play') : '',
    has(32) ? btn('media_player.media_next_track', '', 'Next') : '',
    has(32768) ? btn('media_player.shuffle_set', `{"shuffle":${a.shuffle !== true}}`, 'Shuffle', a.shuffle === true) : '',
    has(262144) ? btn('media_player.repeat_set', `{"repeat":"${nextRep}"}`, 'Repeat ' + rep) : '',
    has(8) ? btn('media_player.volume_mute', `{"is_volume_muted":${!muted}}`, muted ? 'Unmute' : 'Mute', muted) : ''
  ].join('');
  const vs = has(4) && on && a.volume_level != null ? `<div class="vol"><button class="btn" aria-label="Quieter" data-do="media_player.volume_set" data-id="${k}" data-v='{"volume_level":${Math.max(0, vol - 5) / 100}}'>−</button><input type="range" min="0" max="100" value="${vol}" aria-label="Volume, ${roomName(k)}" data-vol="${k}"><span class="vnum">${vol}</span><button class="btn" aria-label="Louder" data-do="media_player.volume_set" data-id="${k}" data-v='{"volume_level":${Math.min(100, vol + 5) / 100}}'>+</button></div>` : '';
  const art = a.entity_picture ? `<img class="art" alt="" src="${esc(a.entity_picture)}">` : '<div class="art none"></div>';
  return `<div class="line player">${art}<div class="meta"><h2>${roomName(k)}</h2><b>${esc(title)}</b><small>${esc(sub)}</small><small>${esc(from)}</small></div>${vs}<div class="ctl">${ctl}</div></div>`;
}
const X = () => H().x || {}, WX = () => X().wx || {}, NEAR = () => X().near || {}, STN = () => NEAR().station || {};
/* Flat watch-face symbols: dark when on, a ghost when off. */
const SIGN = {
  sun: 'M12 7a5 5 0 1 0 0 10a5 5 0 0 0 0-10zM11 1h2v4h-2zM11 19h2v4h-2zM1 11h4v2h-4zM19 11h4v2h-4zM3.500 4.900l1.400-1.400 2.800 2.800-1.400 1.400zM16.300 17.700l1.400-1.400 2.800 2.800-1.400 1.400zM3.500 19.100l2.800-2.800 1.400 1.400-2.800 2.800zM16.300 6.300l2.800-2.800 1.400 1.400-2.800 2.800z',
  drop: 'M12 1.500C9 6.500 5 10.500 5 15a7 7 0 0 0 14 0c0-4.500-4-8.500-7-13.500z', rain: 'M6 13a4.500 4.500 0 0 1 .3-9A6 6 0 0 1 17.500 5 4 4 0 0 1 18 13zM6 15h2.500l-2 7H4zM11 15h2.500l-2 7H9zM16 15h2.500l-2 7H14z',
  wind: 'M1 7h13a2 2 0 1 0-2-2H9.500A4.500 4.500 0 1 1 14 9.500H1zM1 11.500h18a4 4 0 1 1-4 4h2.500a1.500 1.500 0 1 0 1.500-1.500H1zM1 16h10a3.500 3.500 0 1 1-3.500 3.500H10a1 1 0 1 0 1-1H1z',
  fire: 'M13 1c.5 4 5.500 6.500 5.500 13A6.500 6.500 0 0 1 12 22.500 6.500 6.500 0 0 1 5.500 15c0-3 1.500-5 3-6.500.2 2 .8 3 2 3.500C10 8 10.500 4 13 1z', snow: 'M11 1h2v22h-2zM2 6.800l1-1.700 19 11-1 1.700zM2 17.200l1 1.700 19-11-1-1.700z',
  bolt: 'M14 1L4 13.500h6L8.500 23 20 9.500h-7z', battery: 'M2 7h17v3h3v4h-3v3H2zM4.500 9.500v5h3v-5zM9 9.500v5h3v-5zM13.500 9.500v5h3v-5z', plug: 'M7 1h2.500v6H7zM14.500 1H17v6h-2.500zM5 8h14v4a7 7 0 0 1-5.500 6.800V23h-3v-4.200A7 7 0 0 1 5 12z', panel: 'M5 4h6.300v5H4zM12.700 4H19l1 5h-7.300zM3.700 10.500h7.600v5H2.700zM12.700 10.500h7.600l1 5h-8.600zM10.500 17h3v5h-3z',
  warn: 'M12 2l11 20H1zM10.800 9v6.500h2.400V9zM10.800 17v2.500h2.400V17z', tool: 'M21.500 6.500l-4 4-3.500-.5-.5-3.500 4-4A6 6 0 0 0 10 9.500L2 17.500A3 3 0 0 0 6.500 22l8-8a6 6 0 0 0 7-7.500z', fan: 'M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM11 8.500C7 7 8 1 12 1s4 4 1.500 7.500zM15.500 11C17 7 23 8 23 12s-4 4-7.500 1.500zM13 15.500c4 1.500 3 7.500-1 7.500s-4-4-1.500-7.500zM8.500 13C7 17 1 16 1 12s4-4 7.500-1.500z',
  window: 'M2 2h20v20H2zM4.500 4.500v6.300h6.300V4.500zM13.200 4.500v6.300h6.300V4.500zM4.500 13.200v6.300h6.300v-6.300zM13.200 13.200v6.300h6.300v-6.300z', leaf: 'M21 2C9 2 3 7 3 14c0 2 .6 3.500 1.500 4.700L2 22h3l1.600-2C16 23 22 14 21 2zM7.500 17C9 12.500 12 9.500 16 7.500 13 10.500 10.500 13.500 9 17.500z', coin: 'M12 1a11 11 0 1 0 0 22 11 11 0 0 0 0-22zM11 5h2v1.500c2 .3 3.200 1.500 3.200 3h-2.300c0-.8-.8-1.200-1.900-1.200s-1.800.4-1.800 1.100c0 2 6.200.6 6.200 4.700 0 1.800-1.400 3-3.400 3.300V19h-2v-1.600c-2.200-.3-3.600-1.500-3.600-3.400h2.300c.1 1 1 1.500 2.300 1.500s2-.5 2-1.300c0-2.200-6.200-.7-6.200-4.700 0-1.600 1.200-2.700 3.200-3z',
  star: 'M12 1.500l3 7.200 7.800.6-5.900 5 1.800 7.600L12 17.800l-6.700 4.100 1.800-7.600-5.900-5 7.800-.6z', meteor: 'M15 10a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11zM2 1l9.500 8-1.500 1.500zM8 1l7 7-2 .7zM1 7l8 6-1 1.800z', aurora: 'M3 3c2 3 0 6 1.500 9S3 18 4 22h2.500c-1-4 1-6-.2-10S8 6 5.500 2zM10 2c2 3 0 6 1.500 9s-1.500 6-.5 10h2.500c-1-4 1-6-.2-10S15 5 12.500 1zM17 3c2 3 0 6 1.500 9S17 18 18 22h2.500c-1-4 1-6-.2-10S22 6 19.500 2z',
  up: 'M12 2l9.500 10.500H16V22H8v-9.500H2.500z', down: 'M12 22L2.500 11.500H8V2h8v9.500h5.500z',
  moon: 'M20 15A9.500 9.500 0 1 1 9.500 3 7.500 7.500 0 0 0 20 15z', shirt: 'M8 2c1 2.500 7 2.500 8 0l7 4-2.500 5.500L18 10.500V22H6V10.500L3.500 11.500 1 6z', craft: 'M1 5h6v14H1zM17 5h6v14h-6zM8 11h1.500V8h5v3H16v2h-1.500v3h-5v-3H8z', date: 'M2 4h4V1.500h2.500V4h7V1.500H18V4h4v18H2zM4.500 9.500v10h15v-10z', note: 'M8 3l13-2v15.500a3.500 3.500 0 1 1-2.500-3.400V6.500L10.500 7.700V19A3.500 3.500 0 1 1 8 15.600z', hot: 'M14 12.500V4a3 3 0 0 0-6 0v8.500a6 6 0 1 0 6 0zM17 4h5v2h-5zM17 8h4v2h-4z', cloud: 'M6 19a5 5 0 0 1 .3-10A6.500 6.500 0 0 1 19 10a4.600 4.600 0 0 1-.5 9z', night: 'M2 9h3v9h14v-4H8V8h9a5 5 0 0 1 5 5v9h-3v-2H5v2H2z'
};
const sign = (k, on, label) => `<svg class="sign${on ? ' on' : ''}" viewBox="0 0 24 24" role="img" aria-label="${label || k}${on ? '' : ', off'}"><path fill-rule="evenodd" d="${SIGN[k]}"/></svg>`;
/* Shorts or pants: the top is always dark, the lower legs fill in on a pants day. Shorts from 22 degrees, or 25 when it is wet or blowing. */
const legs = k => { const t = hiOf(k); return t == null ? null : t < (wetOf(k) >= 60 || (WX().gust || [])[k] >= 60 ? 25 : 22); };
const pants = long => `<svg class="sign on" viewBox="3 0 18 24" role="img" aria-label="${long ? 'Pants' : 'Shorts'}"><path d="M5 1h14v2.200H5zM5 4.200h14l1 7.300h-6.600L12 7.500l-1.400 4H4z"/><path fill-opacity="${long ? 1 : .13}" d="M3.900 12.500h6.500L9.600 23H4.800zM13.600 12.500h6.500L19.200 23h-4.800z"/></svg>`;
const bar = a => `<i class="bar">${a.filter(Boolean).map(x => sign(x[0], x[1], x[2])).join('')}</i>`;
/* Symbols with a number and a word. a = [symbol, on, number, word] */
const signs = a => `<div class="signs">${a.filter(x => x && x[2] != null && x[2] !== 'NaN').map(x => `<div class="${x[1] ? 'on' : ''}">${x[0][0] === '<' ? x[0] : sign(x[0], x[1], x[3])}${/^[-\d.:°]+$/.test(String(x[2])) ? lcd(x[2]) : `<b>${esc(String(x[2]))}</b>`}<small>${x[3]}</small></div>`).join('')}</div>`;
const alertsNear = () => (NEAR().alerts || {}).warn || [];
const uvOf = k => ((NEAR().forecast || []).filter(q => sameDay(q.d + 'T12:00', Date.now() + k * 864e5))[0] || {}).uv || (WX().uv ? Math.round(WX().uv[k]) : null);
const bom = k => (NEAR().forecast || []).filter(q => sameDay(q.d + 'T12:00', Date.now() + k * 864e5))[0] || {};
/* One source for the temperatures: the 7-day forecast at home (met.no via Home Assistant), so the headline, hottest day and strip agree. BOM's Melbourne (city) figures are only a fallback. */
const dayOf = k => daily.filter(q => sameDay(q.datetime, Date.now() + k * 864e5))[0] || {};
const hiOf = k => dayOf(k).temperature != null ? Math.round(dayOf(k).temperature) : bom(k).hi != null ? bom(k).hi : WX().hi ? WX().hi[k] : null, loOf = k => dayOf(k).templow != null ? Math.round(dayOf(k).templow) : bom(k).lo != null ? bom(k).lo : WX().lo ? WX().lo[k] : null, wetOf = k => bom(k).prob != null ? bom(k).prob : WX().prob ? WX().prob[k] : null;
const hottest = () => [0, 1, 2, 3, 4, 5, 6].reduce((b, k) => hiOf(k) > hiOf(b) ? k : b, 0);
const SKYS = () => X().sky || {}, passes = () => (SKYS().sats || []).filter(x => x.end * 1000 > Date.now()), tonight = () => passes().filter(x => x.at * 1000 < Date.now() + 864e5)[0];
/* Small glass readouts. m = [label, value, unit, note] */
const cell = m => `<div class="cell">${m[4] ? sign(m[4][0], m[4][1], m[0]) : ''}${m[0]}<div class="row">${m[2] && m[2][0] === '$' ? '<span class="unit pre">$</span>' : ''}${/^[-\d.:°]+$/.test(String(m[1])) ? lcd(m[1]) : `<b>${esc(String(m[1]))}</b>`}${m[2] && m[2] !== '$' ? `<span class="unit">${m[2].replace(/^\$ /, '')}</span>` : ''}</div>${m[3] ? `<small>${m[3]}</small>` : ''}</div>`;
const cells = (a, k) => `<div class="cells ${k || ''}">${a.filter(m => m && m[1] != null && m[1] !== 'NaN').map(cell).join('')}</div>`;
const block = (t, a, k) => { const h = cells(a, k); return /class="cell"/.test(h) ? `<h2 class="cap">${t}</h2>${h}` : ''; };
/* A strip of 50 segments split by share. */
function share(parts) {
  const tot = parts.reduce((a, p) => a + Math.max(0, p[1]), 0); if (!(tot > 0)) return ''; let c = [], sum = 0;
  parts.forEach((p, i) => { sum += Math.max(0, p[1]); while (c.length < Math.round(50 * sum / tot)) c.push([[1, i]]); });
  return `<div class="share">${matrix(c, 3)}<div class="key">${parts.map((p, i) => `<span><i class="k-bar" style="opacity:${SHADE[i]}"></i>${p[0]} <b>${Math.round(100 * Math.max(0, p[1]) / tot)}%</b></span>`).join('')}</div></div>`;
}
const cents = v => lcdMoney(v), lcdMoney = v => (Math.abs(v) < 10 ? v.toFixed(2) : Math.round(v) + '');
function moon() { const a = ((Date.now() / 864e5 - 10962.76) / 29.530588 % 1 + 1) % 1, lit = Math.round(50 * (1 - Math.cos(a * 2 * Math.PI))); return { lit, name: lit < 3 ? 'New' : lit > 97 ? 'Full' : a < .5 ? 'Growing' : 'Shrinking', full: Math.round(((.5 - a + 1) % 1) * 29.53) }; }
const table = (h, r) => `<div class="paper"><table><tr>${h.map(x => `<th>${x}</th>`).join('')}</tr>${r.map(x => `<tr>${x.map(y => `<td>${esc(y == null ? '' : String(y))}</td>`).join('')}</tr>`).join('')}</table></div>`;
const H = () => at('sensor.home_charts');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const money = v => (v < 0 ? '-$' : '$') + (Math.abs(v) >= 100 || v === Math.round(v) ? Math.round(Math.abs(v)) : Math.abs(v).toFixed(2));
const hourOf = h => (h % 12 || 12) + (h % 24 < 12 ? ' am' : ' pm'), hourName = t => hourOf(hour(t));
const peakNow = () => { const r = H().rates, h = hour(new Date()) * 60; return r && h >= r.start && h < r.end; };
const centsNow = o => { const r = H().rates || {}; return Math.round(o.grid / 10 * (o.grid < 0 ? r.sell : peakNow() ? r.peak : r.off)); };
const facts = a => `<dl class="facts">${a.filter(Boolean).map(x => `<div><dt>${x[0]}</dt><dd>${x[1]}</dd></div>`).join('')}</dl>`;
const ventNow = (z, c) => at('cover.' + z + '_damper').current_position ?? (c && c.dampers ? c.dampers[z] : undefined);   // one source for every view: the live vent (the controller's copy can lag a tick)
const vent = k => { const v = at(k.replace('climate.', 'cover.') + '_damper').current_position; return v == null ? '' : resting(k) ? '. There already, so its vent is shut for now' : `, vent ${v}% open`; };
/* 10 kWh: two 5 kWh batteries. */
function batteryWhen(o) {
  const f = o.battery_flow / 1000, spare = (o.battery - (o.reserve || 0)) / 10; if (f > .1 && o.battery < 99) return 'Full around ' + time(Date.now() + (100 - o.battery) / 10 / f * 36e5);
  if (f < -.1 && spare > 0) return `Down to its ${o.reserve}% reserve around ${time(Date.now() - spare / f * 36e5)}`; return `Resting at ${o.battery}%`;
}
/* Battery settings, through the helper on the server. Storm Guard is shown, never changed here. */
const clockAt = t => { const h = +t.slice(0, 2), m = t.slice(3, 5); return (h % 12 || 12) + (m === '00' ? '' : ':' + m) + (h < 12 ? ' am' : ' pm'); };
function batterySet() {
  const b = at('sensor.panel_battery'), on = (b.windows || []).filter(w => w.on); if (!b.windows) return ''; const wait = b.busy || b.pending;
  const btn = (d, v, t, now, sure) => `<button class="btn" data-do="script.turn_on" data-id="script.panel_battery" data-v='{"variables":{"do":"${d}","value":"${v}"}}' data-sure="${sure}" aria-pressed="${now}"${wait ? ' disabled' : ''}>${t}</button>`;
  return block('Battery settings', [['Fills from the grid', on.length ? clockAt(on[0].start) : 'Never', '', on.length === 1 ? `until ${clockAt(on[0].end)}, only if the sun has not` : `${on.length} windows set`], ['Kept for blackouts', b.reserve, '%'], ['Storm Guard', b.storm ? 'On' : 'Off'], ['Enphase', wait ? 'Changing' : b.problem ? 'Problem' : 'Set', '', b.problem || `Checked ${time(b.at * 1000)}`]])
    + `<div class="line"><h2>Grid top-up starts</h2><div class="seg tight">${['11:00', '12:00', '13:00', '14:00'].map(t => btn('window', t, clockAt(t), on.length === 1 && on[0].start === t, `start the top-up at ${clockAt(t)}`)).join('')}</div></div><div class="line"><h2>Keep for blackouts</h2><div class="seg tight">${[10, 25, 40].map(n => btn('reserve', n, n + '%', b.reserve === n, `keep ${n}% in the battery`)).join('')}</div></div>`;
}
/* One control for any switch, number, choice or light the house has. sure = ask for a second tap. */
function control(id, label, names, sure) {
  const d = id.split('.')[0], a = at(id), v = st(id); if (!known(v)) return ''; let c = '';
  if (d === 'number') { const n = +v, s = a.max > 200 ? Math.round(a.max / 16) : a.max > 60 ? 10 : a.max > 20 ? 5 : 1, b = (t, x, l) => `<button class="btn" aria-label="${l}" data-do="number.set_value" data-id="${id}" data-v='{"value":${Math.max(a.min, Math.min(a.max, x))}}'>${t}</button>`; c = `<div class="ctl">${b('−', n - s, 'Less')}${lcd(Math.round(n), 2)}${b('+', n + s, 'More')}</div>`; }
  else if (d === 'select') return `<div class="line"><h2>${label}</h2><div class="seg tight">${a.options.map(o => `<button class="btn" data-do="select.select_option" data-id="${id}" data-v='{"option":"${esc(o)}"}' aria-pressed="${v === o}">${(names || {})[o] || esc(o)}</button>`).join('')}</div></div>`;
  else { const on = v === 'on'; c = `<button class="btn" data-do="${d}.${on ? 'turn_off' : 'turn_on'}" data-id="${id}" aria-pressed="${on}"${sure && !on ? ` data-sure="${sure}"` : ''}>${on ? 'On' : 'Off'}</button>`; }
  return `<div class="line"><h2>${label}</h2>${c}</div>`;
}
/* Frigate, the recorder that watches the camera (owner 21 Dec: "down the right side, put all the Frigate functions there too"). Data from sensor.frigate (ha/frigate_feed.py). */
const LABEL = { person: 'Person', car: 'Car', license_plate: 'Number plate', face: 'Face', dog: 'Dog', cat: 'Cat' };
function frigateBlock() {
  const s = S['sensor.frigate']; if (!s) return '';
  const a = s.attributes || {}, B = a.base || 'http://frigate.local:5000';
  if (s.state !== 'running') return `<h2 class="cap">Frigate recorder</h2><p>Not answering right now. Recordings and sightings show up here again once it is back.</p>`;
  const n = o => Object.keys(o || {}).length, today = Object.entries(a.today || {}).map(([k, v]) => `${v} ${(LABEL[k] || k).toLowerCase()}${v === 1 ? '' : 's'}`).join(', ') || 'Nothing yet';
  const dl = `<dl><dt>Seen today</dt><dd>${today}</dd>
    <dt>Recordings</dt><dd>${a.storage_gb} GB kept${a.retain_days ? `, sightings for ${a.retain_days} days` : ''}</dd>
    <dt>Looking</dt><dd>${(a.tracks || []).map(t => LABEL[t] || t).join(', ')}, ${a.detection_fps} checks a second on the ${a.detector}${a.inference_ms ? `, ${Math.round(a.inference_ms)} ms each` : ''}</dd></dl>`;
  const shots = (a.recent || []).map(e => `<button class="fg-shot" data-clip="${esc(e.id)}" data-base="${esc(B)}"${e.clip ? ' data-video' : ''} data-name="${esc(`${e.name || e.plate || LABEL[e.label] || e.label}, ${e.at}`)}" aria-label="${e.clip ? 'Play the video of' : 'Show the photo of'} this sighting"><img loading="lazy" src="${esc(B)}/api/events/${esc(e.id)}/thumbnail.jpg" alt=""><span>${esc(e.name || e.plate || LABEL[e.label] || e.label)}<small>${e.at}, ${e.clip ? 'video' : 'photo'}</small></span></button>`).join('');
  const links = [['Review', '/review'], ['Explore', '/explore'], ['Faces', '/faces'], ['Exports', '/export'], ['Settings', '/settings'], ['System', '/system']]
    .map(([t, u]) => `<a class="btn" href="${esc(B)}${u}" target="_blank" rel="noopener">${t}</a>`).join('');
  const k4 = (S['sensor.frigate4k'] || {}).attributes || {}, when = t => t ? new Date(t * 1000).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  const people = (k4.faces || []).map(f => `<button class="fg-shot fg-face" data-face="${esc(f.id)}" data-now="${esc(f.name || '')}"><img src="${esc(f.img)}" alt=""><span>${esc(f.name || 'Tap to name')}<small>${f.n} ${f.n === 1 ? 'photo' : 'photos'}, last ${when(f.last)}</small></span></button>`).join('');
  const cars = (k4.plates || []).map(c => `<div class="fg-shot">${c.img ? `<img src="${esc(c.img)}" alt="">` : ''}<span>${esc(c.plate)}<small>${when(c.at)}</small></span></div>`).join('');
  const sharp = (people ? `<h2 class="cap">Faces</h2><div class="fg-shots">${people}</div>` : '') + (cars ? `<h2 class="cap">Number plates</h2><div class="fg-shots">${cars}</div>` : '');
  return `<h2 class="cap">Frigate recorder</h2>${dl}${shots ? `<h2 class="cap">Latest sightings</h2><div class="fg-shots">${shots}</div>` : ''}${sharp}
    ${group('What it does', [['input_boolean.frigate_detect', 'Look for people, cars, animals and plates'], ['input_boolean.frigate_record', 'Keep video of people (3 days)'], ['input_boolean.frigate_snapshots', 'Save a picture of each sighting']])}
    <h2 class="cap">Open in Frigate</h2><div class="seg fg-links">${links}</div>`;
}
const group = (t, list) => { const h = list.map(x => control(x[0], x[1], x[2], x[3])).join(''); return h && (t ? `<h2 class="cap">${t}</h2>` : '') + h; };
const rules = (p, t) => group(t, ids('automation', k => String(at(k).id).indexOf('panel_' + p) === 0).map(k => [k, esc(at(k).friendly_name), null, at(k).id.indexOf('siren') > 0 ? 'let this rule sound the siren' : '']));
/* ---- history charts: this period in ink, earlier ones as grey shadows, what is still to come in dashes ---- */
const NAMES = { solar: 'Solar made', home: 'House used', buy: 'Bought', sell: 'Sold', cost: 'Cost' }; let view = { m: 'solar', p: 'day' };
function measures(list) {
  const c = H(); if (!c.day) return ''; const m = list.indexOf(view.m) < 0 ? list[0] : view.m, p = view.p, s = c[p][m], cost = m === 'cost', BAR = INK;
  const pick = (k, v, t) => `<button class="btn" data-view="${k}" data-to="${v}" aria-pressed="${(k === 'm' ? m : p) === v}">${t}</button>`;
  const o = { id: 'main', label: NAMES[m], unit: cost ? '' : 'kWh', mark: cost ? 'Dollars' : 'kWh', fmt: cost ? money : null };
  if (p === 'day') {
    Object.assign(o, { n: 24, every: 3, x: hourOf, full: i => `${hourOf(i)} to ${hourOf(i + 1)}`, series: [{ name: `Usual day, ${c.mn} ${c.y - 1}`, kind: 'line', color: SHADOW2, v: s.y }, { name: 'Usual day, ' + c.lm, kind: 'line', color: SHADOW1, v: s.m }, { name: 'Today', kind: 'area', color: INK, v: s.now }] });
    if (m === 'solar') { let l = -1; s.now.forEach((v, i) => { if (v != null) l = i; }); o.series.push({ name: 'Still to come', kind: 'dash', color: INK, v: c.fc.today.map((v, i) => i > l ? v : i === l ? s.now[l] : null) }); }
  } else {
    const yr = p === 'year';
    Object.assign(o, { n: yr ? 12 : 31, every: yr ? 1 : 3, x: i => yr ? MONTHS[i] : i + 1, full: i => yr ? MONTHS[i] : `Day ${i + 1}`, series: [{ name: yr ? '' + (c.y - 1) : `${c.mn} ${c.y - 1}`, kind: 'bar', wide: 1, color: SHADOW2, v: yr ? s.m : s.y }].concat(yr ? [] : [{ name: c.lm, kind: 'line', color: SHADOW1, v: s.m }], [{ name: yr ? '' + c.y : c.mn, kind: 'bar', color: BAR, v: s.now }]) });
  }
  return `<div class="pick"><div class="seg">${list.length > 1 ? list.map(x => pick('m', x, NAMES[x])).join('') : ''}</div><div class="seg">${pick('p', 'day', 'Today')}${pick('p', 'month', c.mn)}${pick('p', 'year', c.y)}</div></div>` + chart(o);
}
/* ---- family calendar: every calendar Home Assistant knows, next 14 days ---- */
let events = [], gotEvents = 0;
function calendars() {
  const list = ids('calendar', k => k === 'calendar.family' && known(st(k))); if (!list.length) return; // owner, 20 Dec 2026: the family calendar only
  send({ type: 'call_service', domain: 'calendar', service: 'get_events', target: { entity_id: list }, service_data: { start_date_time: new Date(Date.now() - 36e5).toISOString(), end_date_time: new Date(Date.now() + 14 * 864e5).toISOString() }, return_response: true }).then(r => {
    const all = r.response || {}; events = []; Object.keys(all).forEach(k => all[k].events.forEach(e => events.push({ all: e.start.length === 10, t: e.start.length === 10 ? +new Date(e.start + 'T02:00:00Z') : +new Date(e.start), end: +new Date(e.end), what: e.summary, where: e.location, cal: at(k).friendly_name || k }))); events.sort((a, b) => a.t - b.t); later();
  }).catch(() => {});
}
const nextEvent = () => { const e = events.filter(x => x.all ? sameDay(x.t, new Date()) : x.end > Date.now() && sameDay(x.t, new Date()))[0]; return e ? (e.all ? '' : time(e.t) + ' ') + e.what : ''; };
/* Man United's next and last match and the next Formula 1 race (owner, 26 Dec 2026). No scores, ever: the feed drops them. A match counts as on for two hours. */
const GAME = 72e5, united = e => `Man United v ${e.vs}`, race = e => `Formula 1: ${e.name} Grand Prix`;
const sport = () => { const s = NEAR().sport || {}, mu = s.mu || [], ahead = a => (a || []).find(e => e.t + GAME > Date.now()); return { mu, f1: s.f1 || [], next: ahead(mu), last: mu.filter(e => e.t + GAME <= Date.now()).pop(), race: ahead(s.f1) }; };
const when = e => day(e.t, { weekday: 'short', day: 'numeric', month: 'short' }) + (e.tbc ? ', time to be confirmed' : ', ' + time(e.t)), ground = e => (e.home ? 'Home' : 'Away') + (e.cup ? ', ' + e.cup : '');
const daysTo = t => { const n = x => Date.parse(new Date(x).toLocaleDateString('en-CA', { timeZone: TZ })); return Math.max(0, Math.round((n(t) - n(Date.now())) / 864e5)); };
/* Two little squares on the clock tile, days to go (owner, 26 Dec 2026: where the public holiday was; that moved to the page). */
const countdowns = () => { const s = sport(), sq = (l, e, full) => e ? `<div class="cell" aria-label="${esc(full + ', ' + when(e))}">${l}<div class="row">${daysTo(e.t) ? lcd(daysTo(e.t)) + '<span class="unit">d</span>' : `<b>${e.t <= Date.now() ? 'Now' : 'Today'}</b>`}</div></div>` : ''; return `<div class="cells pair">${sq('Utd', s.next, s.next && united(s.next))}${sq('F1', s.race, s.race && race(s.race))}</div>`; };
function sports() {
  const s = sport(), row = (l, e, what, more) => e ? `<div class="event"><b>${l}</b><span>${esc(what(e))}<small>${esc(when(e) + '. ' + more(e))}</small></span></div>` : '', on = e => e && e.t <= Date.now() ? 'On now' : 'Next';
  const m = row(on(s.next), s.next, united, ground) + row('Last', s.last, united, ground), f = row(on(s.race), s.race, e => e.name + ' Grand Prix', e => e.where);
  return (m && '<h2 class="cap">Manchester United</h2>' + m) + (f && '<h2 class="cap">Formula 1</h2>' + f);
}
function agenda() {
  if (!ids('calendar').length) return '<h2 class="cap">Family calendar</h2><p>Not connected yet. Once the Apple calendar is added in Home Assistant, the next two weeks show here.</p>';
  const key = e => e.what + (e.all ? '' : time(e.t)), n = {}; events.forEach(e => { n[key(e)] = (n[key(e)] || 0) + 1; }); const daily = events.filter((e, i) => n[key(e)] >= 12 && events.findIndex(x => key(x) === key(e)) === i).sort((x, y) => (new Date(x.t).getHours() * 60 + new Date(x.t).getMinutes()) - (new Date(y.t).getHours() * 60 + new Date(y.t).getMinutes())), S2 = sport(), soon = e => e.t + GAME > Date.now() && e.t < Date.now() + 14 * 864e5, rest = events.filter(e => n[key(e)] < 12).concat(S2.mu.filter(soon).map(e => ({ t: e.t, all: e.tbc, what: united(e), where: ground(e) })), S2.f1.filter(soon).map(e => ({ t: e.t, all: e.tbc, what: race(e), where: e.where }))).sort((a, b) => a.t - b.t);
  let h = '<h2 class="cap">Family calendar</h2>' + (daily.length ? block('Every day', daily.map(e => [esc(e.what), e.all ? 'All day' : time(e.t)])) : ''), was = ''; rest.forEach(e => { const d = day(e.t, { weekday: 'long', day: 'numeric', month: 'long' }); if (d !== was) { h += `<h3>${sameDay(e.t, new Date()) ? 'Today' : d}</h3>`; was = d; } h += `<div class="event"><b>${e.all ? 'All day' : time(e.t)}</b><span>${esc(e.what)}<small>${esc(e.where || '')}</small></span></div>`; });
  return h + (rest.length ? '' : `<p>Nothing ${daily.length ? 'else ' : ''}on in the next two weeks.</p>`);
}
setInterval(() => { if (Object.keys(S).length) calendars(); }, 3e5);
/* A new version loads by itself, once nobody is on a page. */
const MINE = ((document.querySelector('script[src*="app.js"]') || {}).src || '').split('v=')[1];
const newer = () => { if (!$('#detail').hidden) return; fetch('index.html?now=' + Date.now(), { cache: 'no-store' }).then(q => q.text()).then(t => { const v = (t.match(/app\.js.v=(\d+)/) || [])[1]; if (v && MINE && v !== MINE) location.replace('index.html?r=' + v); }).catch(() => {}); };
newer(); setInterval(newer, 12e4);   // Home Assistant lets devices keep this page for 31 days, so ask as soon as it opens
/* ---- the tank: last 24 hours in ink, yesterday in grey, boost shaded, and the climb to full in dashes ---- */
let tank = [];
function tankLook() {
  const k = hotWater(); if (!k) return;
  send({ type: 'history/history_during_period', start_time: new Date(Date.now() - 7 * 864e5).toISOString(), entity_ids: [k], minimal_response: false, no_attributes: false, significant_changes_only: false }).then(h => { tank = (h[k] || []).map(r => ({ t: (r.lu || r.lc) * 1000, s: r.s, c: (r.a || {}).current_temperature })); last.more = null; later(); }).catch(() => {});
}
function tankChart() {
  const k = hotWater(), a = at(k), Q = 3e5, N = 288, end = Math.floor(Date.now() / Q) * Q, seen = t => { let r = null; for (const x of tank) { if (x.t > t) break; r = x; } return r; };
  const val = t => { const r = seen(t); return r && r.c != null ? r.c : null; }, now = [], yes = [], next = [], bands = []; let b = -1;
  for (let i = 0; i < N + 36; i++) {
    const t = end - (N - 1 - i) * Q, r = i < N ? seen(i === N - 1 ? Date.now() : t) : null; now.push(i < N ? (i === N - 1 ? a.current_temperature : val(t)) : null); yes.push(val(t - 864e5));
    const on = r && r.s === 'performance'; if (on && b < 0) b = i; if (!on && b >= 0) { bands.push([b, i]); b = -1; }
    next.push(null);
  }
  if (b >= 0) bands.push([b, N - 1]);
  const gap = a.temperature - a.current_temperature, rate = st(k) === 'performance' ? 1.37 : .73; let v = a.current_temperature; if (gap > 0 && st(k) !== 'off') for (let i = N - 1; i < N + 36; i++) { next[i] = Math.min(a.temperature, v); v += rate; }
  const starts = []; tank.forEach((x, i) => { if (x.s === 'performance' && i && tank[i - 1].s !== 'performance' && known(tank[i - 1].s)) starts.push(x.t); });
  const low = Math.min(50, ...now.concat(yes).filter(x => x != null)), n = now.filter(x => x != null).length;
  return `<h2 class="cap">The tank, last 24 hours</h2>` + chart({ id: 'tank', label: 'Tank temperature', n: N + 36, every: 36, table: 0, h: 300, unit: '°', from: low - 2, to: 64, x: i => hourName(end - (N - 1 - i) * Q), full: i => time(end - (N - 1 - i) * Q), bands, band: 'Boost on', series: [{ name: 'The day before', kind: 'line', color: SHADOW1, v: yes }, { name: 'Tank', kind: 'area', color: INK, v: now }, { name: 'Expected climb', kind: 'dash', color: INK, v: next }], now: [N - 1, a.current_temperature] })
    + facts([['Full again', gap > 0 && st(k) !== 'off' ? `Around ${time(Date.now() + gap / rate * Q)}` : st(k) === 'off' ? 'Hot water is off' : 'Full now'], ['Boost last came on', starts.length ? `${day(starts[starts.length - 1])} ${time(starts[starts.length - 1])}` : 'Not in the last 7 days'], ['Boosts in the last 7 days', starts.length]]) + tankLog() + (n < 144 ? '<p>The tank joined the panel on 19 December, so its curve is still filling in.</p>' : '');
}
function skySigns() {
  const x = WX(), n = NEAR(), k = hour(new Date()) >= 16 ? 1 : 0, fire = x.fire || [], hi = hiOf(k); if (!x.temp) return '';
  return `<div class="beside"><h2 class="cap">${k ? 'Tomorrow' : 'Today'}</h2>` + signs([legs(k) == null ? null : [pants(legs(k)), true, legs(k) ? 'Pants' : 'Shorts', 'weather'], ['drop', STN().hum >= 70, STN().hum == null ? null : Math.round(STN().hum), '% damp'], ['sun', uvOf(k) >= 8, uvOf(k), 'UV'], ['hot', hi >= 32, Math.round(hi) + '°', 'Top'], ['snow', loOf(k) <= 5, Math.round(loOf(k)) + '°', 'Low'], ['rain', wetOf(k) >= 50, wetOf(k), '% rain'], ['wind', x.gust[k] >= 60, x.gust[k], 'gusts'], ['fire', fire[k] && (fire[k].ban || /high|extreme|cata/i.test(fire[k].r)), fire[k] ? (fire[k].ban ? 'Ban' : String(fire[k].r).replace('Moderate', 'Mod')) : null, 'Fire risk'], ['shirt', x.dry && x.dry.hours && x.dry.hours < 4, x.dry && x.dry.hours, 'h to dry'], ['leaf', x.pm < 25, x.pm == null ? null : Math.round(x.pm), 'Air'], ['drop', x.wash > 7, x.wash, 'days dry'], ['warn', (n.warnings || []).length + alertsNear().length, (n.warnings || []).length + alertsNear().length, 'Warnings']]) + '</div>';
}
function vicGrid() {
  const v = X().vic || {}, t = X().today || {}; if (v.green == null) return '';
  return `<h2 class="cap">Victoria's power grid at ${time(v.at)}</h2>${signs([['leaf', v.green >= 50, v.green, '% renewable'], ['wind', v.wind >= 30, v.wind, '% wind'], ['sun', v.solar >= 20, v.solar, '% solar'], ['drop', v.hydro >= 10, v.hydro, '% hydro'], ['fire', v.coal >= 50, v.coal, '% coal'], ['coin', true, v.price, 'c wholesale']])}${share(gridMix(v))}${cells([['We pay', ((peakNow() ? H().rates.peak : H().rates.off) * 100).toFixed(1), 'c a kWh'], ['We are paid', (H().rates.sell * 100).toFixed(1), 'c a kWh'], ['Carbon', v.co2, 'g a kWh'], ['Kept out of the air', v.saved, 'kg', 'By our roof today, estimate']])}`;
}
/* ---- the sky from this house ---- */
let STARS = null; fetch("sky.json?v=1").then(q => q.json()).then(d => { STARS = d; last.page = null; later(); }).catch(() => {});
const RAD = Math.PI / 180;
/* Height above the horizon and compass bearing of a spot in the sky, hours from now. */
function place(ra, dec, hrs) {
  const p = SKYS().pos || [-37.8, 145], n = (Date.now() + (hrs || 0) * 36e5) / 864e5 + 2440587.5 - 2451545, h = ((280.46061837 + 360.98564736629 * n + p[1] - ra) % 360) * RAD, d = dec * RAD, l = p[0] * RAD, al = Math.asin(Math.sin(d) * Math.sin(l) + Math.cos(d) * Math.cos(l) * Math.cos(h));
  return [al / RAD, (Math.atan2(-Math.cos(d) * Math.sin(h), Math.sin(d) * Math.cos(l) - Math.cos(d) * Math.sin(l) * Math.cos(h)) / RAD + 360) % 360];
}
const WAYS = { N: 'north', S: 'south', E: 'east', W: 'west', NE: 'north-east', NW: 'north-west', SE: 'south-east', SW: 'south-west', NNE: 'north to north-east', NNW: 'north to north-west', SSE: 'south to south-east', SSW: 'south to south-west', ENE: 'east to north-east', ESE: 'east to south-east', WNW: 'west to north-west', WSW: 'west to south-west' };
const high = a => a >= 75 ? 'overhead' : a >= 50 ? 'high' : a >= 25 ? 'halfway up' : 'low';
const bearing = z => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(z / 45) % 8];
function skyChart(big, hrs) {
  const R = 300, k = SKYS(), taken = []; let g = '', names = '';
  const label = (x, y, t, c, mid, f) => { const w = t.length * f * .58, l = mid ? x - w / 2 : x, q = [l - 3, y - f, l + w + 3, y + 4]; if (taken.some(o => q[0] < o[2] && q[2] > o[0] && q[1] < o[3] && q[3] > o[1])) return; taken.push(q); names += `<text x="${x}" y="${y}" class="${c}">${t}</text>`; }; const xy = (ra, dec) => { const a = place(ra, dec, +hrs); if (a[0] < 0) return null; const q = (90 - a[0]) / 90 * R; return [(-q * Math.sin(a[1] * RAD)).toFixed(1), (-q * Math.cos(a[1] * RAD)).toFixed(1)]; };
  (k.planets || []).concat(k.moon || []).forEach(b => { if (!big || b.mag > 5) return; const p = xy(b.ra, b.dec), z = b.n === 'Moon' ? 15 : 8; if (p) { taken.push([+p[0] - z - 4, +p[1] - z - 4, +p[0] + z + 4, +p[1] + z + 4]); label(+p[0] + z + 8, +p[1] + 5, b.n, 'pn', 0, 17); } });
  if (STARS) {
    let d = ''; STARS.lines.forEach(l => { let on = false; l.forEach(c => { const p = xy(c[0], c[1]); if (p) { d += (on ? 'L' : 'M') + p; on = true; } else on = false; }); }); g += `<path class="lines" d="${d}"/>`;
    STARS.stars.forEach(t => { if (!big && t[2] > 2.9) return; const p = xy(t[0], t[1]); if (!p) return; const z = big ? Math.max(1.1, 5.6 - 1.05 * t[2]) : Math.max(3.5, 10 - 2.2 * t[2]); g += `<circle cx="${p[0]}" cy="${p[1]}" r="${z.toFixed(1)}"/>`; if (big && t[3]) label(+p[0] + 8, +p[1] + 4, t[3], 'sn', 0, 12); });
    if (big) STARS.names.forEach(c => { const p = xy(c[1], c[2]); if (p && Math.hypot(p[0], p[1]) < R - 30) label(+p[0], +p[1], c[0], 'cn', 1, 12); });
  }
  (k.planets || []).concat(k.moon || []).forEach(b => { if (b.mag > 5) return; const p = xy(b.ra, b.dec); if (!p) return; const z = b.n === 'Moon' ? (big ? 15 : 26) : big ? 8 : 15; g += `<g class="wander"><circle cx="${p[0]}" cy="${p[1]}" r="${z + (big ? 4 : 8)}" class="halo"/><circle cx="${p[0]}" cy="${p[1]}" r="${z}"/></g>`; });
  return `<svg class="sky" viewBox="${big ? '-340 -340 680 680' : '-306 -306 612 612'}" role="img" aria-label="Star chart, looking straight up"><circle r="300" class="disc"/>${big ? '<circle r="200" class="ring"/><circle r="100" class="ring"/>' : ''}${g}${names}<circle r="300" class="edge"/>${big ? '<text y="-312" class="nsew">N</text><text y="330" class="nsew">S</text><text x="-322" y="8" class="nsew">E</text><text x="322" y="8" class="nsew">W</text>' : ''}</svg>`;
}
function skyNow() {
  const k = SKYS(), h = view.sky || 0, a = NEAR().aurora || {}, up = k.planets.concat(k.moon).map(b => [b, place(b.ra, b.dec, h)]).filter(x => x[1][0] > 0).sort((x, y) => x[0].mag - y[0].mag), t = tonight(), m = (k.meteors || [])[0], w = k.sunwx || {};
  return signs([['moon', true, k.moon.lit, '% lit'], ['cloud', k.cloud >= 50, k.cloud, '% cloud tonight'], ['aurora', a.peak >= 7, a.peak == null ? null : a.peak.toFixed(1), 'aurora, 7 is on'], ['craft', t, t ? time(t.at * 1000) : 'None', t ? t.n.replace('Space Station', 'Station') : 'stations tonight'], ['meteor', m && m.t * 1000 < Date.now() + 3 * 864e5, m ? Math.max(0, Math.round((m.t * 1000 - Date.now()) / 864e5)) : null, 'days to meteors'], ['sun', w.spots >= 100, w.spots, 'sunspots']])
    + `<h2 class="cap">Up ${h ? 'at ' + time(Date.now() + h * 36e5) : 'now'}</h2>` + (up.map(x => `<div class="event"><b>${x[0].n}</b><span>Look ${WAYS[bearing(x[1][1])]}, ${high(x[1][0])}<small>${Math.round(x[1][0])}° up, in ${esc(x[0].con)}${x[0].mag > 5 ? ', needs binoculars or a telescope' : ''}</small></span></div>`).join('') || '<p>No planets or moon up.</p>');
}
function skyMore() {
  const k = SKYS(), a = NEAR().aurora || {}, n = NEAR(), T = t => time(t * 1000), Dm = t => day(t * 1000, { weekday: 'short', day: 'numeric', month: 'short' }), yr = t => day(t * 1000, { day: 'numeric', month: 'long', year: 'numeric' }); if (!k.planets) return '';
  const tbl = (t, hd, rows, note) => rows && rows.length ? `<h2 class="cap">${t}</h2>${note ? `<p>${note}</p>` : ''}<div class="paper"><table class="sums"><tr>${hd.map(x => `<th>${x}</th>`).join('')}</tr>${rows.map(q => `<tr>${q.map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</table></div>` : '';
  const look = b => b.alt < 5 ? 'Too low tonight' : `${T(b.at)}, ${WAYS[b.way]}, ${b.alt}° up`;
  return tbl('Planets and the moon', ['', 'Rises', 'Crosses highest', 'Sets', 'Best look in the dark', 'Brightness', 'In'], k.planets.concat(k.moon).map(p => [p.n, p.rise ? T(p.rise) : '', p.top ? T(p.top) : '', p.set ? T(p.set) : '', look(p.best), p.mag < -3 ? 'Dazzling' : p.mag < 0 ? 'Very bright' : p.mag < 2 ? 'Bright' : p.mag < 6 ? 'Faint' : 'Telescope', esc(p.con)]), `Full darkness runs ${T(k.dark[0])} to ${T(k.dark[1])}.`)
    + tbl('Best things to find tonight', ['', 'Highest at', 'Look', 'Height', 'With'], (k.deep || []).map(d => [d.n, T(d.at), WAYS[d.way], d.alt + '°', d.how]))
    + tbl('Space stations and Hubble overhead', ['', 'Starts', 'Lasts', 'From', 'Highest', 'Ends'], passes().map(p => [p.n, `${Dm(p.at)} ${T(p.at)}`, Math.max(1, Math.round((p.end - p.at) / 60)) + ' min', WAYS[p.a], `${WAYS[p.b]}, ${p.high}°`, WAYS[p.c]]), 'Each looks like a bright star moving steadily, with no blinking.')
    + tbl('Planet line-ups, next 60 days', ['', 'Best seen', 'Look', 'Apart'], (k.meets || []).map(m => [`${m.a} and ${m.b}`, `${Dm(m.t)} ${T(m.t)}`, `${WAYS[m.way]}, ${m.alt}° up`, `${m.deg.toFixed(1)}°, about ${Math.max(1, Math.round(m.deg / .5))} moon widths`]))
    + tbl('Meteor showers', ['', 'Peak', 'Best time', 'Look', 'An hour, at best', 'Moon'], (k.meteors || []).map(m => [m.n, Dm(m.t), T(m.at), `${WAYS[m.way]}, ${m.alt}° up`, m.rate, m.moon + '% lit']))
    + block('Aurora and the sun', [['Aurora index now', a.now == null ? null : a.now.toFixed(1), 'of 9'], ['Peak, next 2 days', a.peak == null ? null : a.peak.toFixed(1), 'of 9', a.peak >= 7 ? 'Look south, away from lights' : 'Melbourne usually needs 7'], k.sunwx ? ['Latest flare', k.sunwx.flare, '', 'A, B, C are small. M and X are big'] : null, k.sunwx ? ['Sunspots', k.sunwx.spots, '', 'Monthly count'] : null])
    + block('The moon', [['Lit', k.moon.lit, '%'], ['Full', Dm(k.moon.full)], ['New', Dm(k.moon.new), '', 'Darkest skies'], ['Distance', Math.round(k.moon.km / 1000), 'thousand km']])
    + tbl('Eclipses we can see from here', ['', 'When', 'Covered'], (k.eclipse || []).map(e => [e.k === 'Sun' ? 'Sun' : 'Moon', `${yr(e.t)}, ${T(e.t)}`, e.cover + '%']))
    + tbl('Asteroids passing close', ['', 'Closest', 'Distance', 'Size', 'Speed'], (k.rocks || []).filter(q => q.t * 1000 > Date.now() - 864e5).map(q => [esc(q.n), `${Dm(q.t)} ${T(q.t)}`, `${q.moons} times the moon's distance`, q.m ? `About ${q.m} m` : '', q.kms + ' km a second']))
    + tbl('Comets in reach', ['', 'Brightness', 'Needs'], (k.comets || []).map(c => [esc(c.n), c.mag.toFixed(1), c.mag < 5 ? 'Eye' : c.mag < 9 ? 'Binoculars, dark sky' : 'Telescope']));
}
const gridMix = v => { let s = 0; return [['Wind, sun and water', v.green], ['Gas', v.gas], ['Coal', v.coal]].map(p => [p[0], p[1], s += p[1]]); };
/* ---- everything put together ---- */
let air24 = [];
function inOut(a, b, rows) {
  if (!b) return spark(a, null, rows, { min: 8 }); const all = a.concat(b).filter(v => v != null), lo = Math.min(...all) - 1, hi = Math.max(...all), f = v => v == null ? 0 : (v - lo) / (hi - lo);
  return matrix(a.map((v, i) => { const x = f(v), y = f(b[i]), one = 1 / rows; return y < x ? [[y, 2], [Math.max(0, x - y - one), 3], [one, 0]] : [[Math.max(0, x - one), 2], [one, 0], [y - x, 2]]; }), rows);
}
const tankAt = t => { let r = null; for (const x of tank) { if (x.t > t) break; if (x.c != null) r = x; } return r; };
const tankSpark = () => { const now = Date.now(), on = [], v = Array.from({ length: 48 }, (_, i) => { const r = tankAt(now - (47 - i) * 18e5); on.push(r && r.s === 'performance'); return r ? r.c : null; }), seen = v.filter(x => x != null), lo = Math.min(50, ...seen) - 2, hi = Math.max(60, ...seen); return matrix(v.map((x, i) => x == null ? [] : [[(x - lo) / (hi - lo) - .12, on[i] ? 1 : 2], [.13, 0]]), 8); };
const tankLow = () => tank.filter(x => x.t > Date.now() - 864e5 && x.c != null).reduce((b, x) => !b || x.c < b.c ? x : b, null);
const hwToday = () => { const h = X().hw || [], l = h[h.length - 1]; return l && sameDay(l.d + 'T12:00', new Date()) ? l : null; };
function airLook() {
  const k = 'climate.ac_0', all = [k, ...ROOMS()]; send({ type: 'history/history_during_period', start_time: new Date(Date.now() - 864e5).toISOString(), entity_ids: all, minimal_response: false, no_attributes: false, significant_changes_only: false }).then(h => {
    const series = (id, key) => (h[id] || []).map(r => [(r.lu || r.lc) * 1000, (r.a || {})[key]]).filter(r => r[1] != null), now = Date.now(); const sample = a => Array.from({ length: 48 }, (_, i) => { let v = null; const t = now - (47 - i) * 18e5; for (const r of a) { if (r[0] > t) break; v = r[1]; } return v; });
    const a = series(k, 'current_temperature'); air24 = sample(a); airRooms = {}; ROOMS().forEach(r => { airRooms[r] = sample(series(r, 'current_temperature')); }); const avg = air24.map((_, i) => { const v = Object.values(airRooms).map(r => r[i]).filter(x => x != null); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; }); if (avg.some(x => x != null)) air24 = avg; later();
  }).catch(() => {});
}
let airRooms = {};
/* The Daikin's own report, read from the AirTouch once a minute by ha/daikin_feed.py (owner 21 Dec). */
let DAIKIN = null; const daikinLoad = () => fetch('daikin.json?t=' + Date.now()).then(r => r.ok ? r.json() : null).then(d => { if (d) { DAIKIN = d; later(); } }).catch(() => {});
daikinLoad(); setInterval(daikinLoad, 6e4);
const FANW = { quiet: 'Quiet', diffuse: 'Quiet', low: 'Low', medium: 'Medium', high: 'High', auto: 'Auto', turbo: 'Turbo', powerful: 'Powerful' };
function unitBlock() {
  const d = DAIKIN; if (!d) return '<h2 class="cap">The unit itself</h2><p>Waiting for the first report from the unit.</p>';
  const age = Math.round(Date.now() / 1000 - d.at), stale = age > 300;
  const fault = d.error_code ? `Fault code ${esc(String(d.error_code))}${d.error ? ': ' + esc(d.error) : ''}. Check the AirTouch screen, and call Daikin service if it stays.` : 'No faults reported';
  const flags = [d.turbo && 'turbo on', d.bypass && 'bypass open', d.spill && 'spill open', d.timer && 'a timer is set on the AirTouch'].filter(Boolean);
  const zs = (d.zones || []).map(z => { const mine = z.control === 'percentage_control', name = esc(z.name || '?');
    return `<tr><td>${name}</td><td>${z.power === 'on' ? 'On' : 'Off'}</td><td>${z.open}%</td><td>${mine ? 'Ours' : '<b>AirTouch has taken it over</b>'}</td><td>${z.temp ?? '?'}°</td><td>${!z.sensor ? 'No sensor' : z.low_battery ? '<b>Battery low</b>' : 'OK'}</td></tr>`; }).join('');
  return `<h2 class="cap">The unit itself</h2>${stale ? `<p><b>No report for ${Math.round(age / 60)} minutes.</b> The figures below are the last ones.</p>` : ''}
    ${cells([['Unit', d.name || 'Daikin', '', d.power === 'on' ? (MODES[d.mode] || d.mode) : 'Off'], ['Fan', FANW[d.fan] || d.fan, '', 'as the unit reports it'], ['Unit reading', (d.temp ?? '?') + '°', '', 'set to ' + (d.set ?? '?') + '°'], ['Faults', d.error_code ? 'Fault' : 'None', '', fault]])}
    ${flags.length ? `<p>Also: ${flags.join(', ')}.</p>` : ''}
    <table class="ctl-table"><tr><th>Zone</th><th>Power</th><th>Vent</th><th>Who runs it</th><th>Reading</th><th>Sensor</th></tr>${zs}</table>
    <p>Read from the AirTouch ${stale ? Math.round(age / 60) + ' minutes' : age + ' seconds'} ago (console ${d.console_version}). The AirTouch passes on the unit's fault codes only, not its coil or compressor temperatures.${d.problem ? ' Last read problem: ' + esc(d.problem) + '.' : ''}</p>`;
}
setInterval(() => { if (Object.keys(S).length) { airLook(); tankLook(); } }, 6e5);
/* What the controller is doing (sensor.aircon_controller, written by aircon/controller.py on the server). */
const ctl = () => { const c = at('sensor.aircon_controller'); return c && c.rooms ? c : null; };
const ctlQuiet = () => { const s = S['sensor.aircon_controller']; return !s || Date.now() - new Date(s.last_updated) > 3e5; };   // it reports every minute: 5 minutes of silence means it has stopped
const ctlWord = c => { const x = st('sensor.aircon_controller'); return st('input_boolean.aircon_smart_control') !== 'on' ? 'Off' : ctlQuiet() ? 'Stopped' : asleep() ? 'Asleep' : x === 'yielding' ? 'Paused' : x === 'live' ? 'Running' : x === 'dry run' ? 'Dry run' : 'Starting'; };
const ctlState = c => st('input_boolean.aircon_handed_back') === 'on' ? 'Handed back: the AirTouch runs everything (Settings to take it back)' : st('input_boolean.aircon_smart_control') !== 'on' ? 'Off, the unit runs as set' : ctlQuiet() ? 'Stopped: no report for 5 minutes, vents stay where they are' : c.yielding_until ? `Standing back until ${c.yielding_until}: the AirTouch app or a tap changed something` : asleep() ? 'Asleep: no room needs air, the unit comes back on when one is 1° off its set temperature' : st('sensor.aircon_controller') === 'live' ? 'Running' : st('sensor.aircon_controller') === 'dry run' ? 'Dry run, changing nothing' : st('sensor.aircon_controller') === 'yielding' ? 'Standing back' : st('sensor.aircon_controller') || 'Starting';
/* The big number: the average of the room sensors. The unit's own sensor sits in the ducts and can read 16 in a 22 degree house (owner, 23 Dec 2026). */
const indoor = a => { const t = ROOMS().map(k => Number(at(k).current_temperature)).filter(v => v > 0); return t.length ? { ...a, current_temperature: t.reduce((x, y) => x + y, 0) / t.length } : a; };
/* Front tile (owner, 23 Dec): Shared Rooms to the decimal, and what Shared Rooms is set to in light grey, on or off. */
const bigTwo = a => { const r = at('climate.shared_rooms'), c = Number(r.current_temperature); return c > 0 ? `<div class="pair">${lcd(c.toFixed(1) + '°')}${r.temperature != null ? `<span class="goal">${lcd(+Number(r.temperature).toFixed(1) + '°')}</span>` : ''}</div>` : pair(indoor(a), true); };
const roomAvg = () => { const r = ROOMS(); return r.length ? (r.reduce((a, k) => a + at(k).temperature, 0) / r.length).toFixed(1) : '?'; };
const ctlShort = c => `${ctlState(c).split(':')[0].split(',')[0]} · ${c.mode}<br>` + ROOMS().map(k => { const z = k.replace('climate.', ''), r = at(k); return `${roomName(k).split("'")[0].split(' ')[0]} ${Math.round(r.current_temperature)}/${r.temperature}° ${ventNow(z, c) ?? '?'}%`; }).join(' · ');
const ctlLine = () => { const c = ctl(); if (!c) return ''; const short = ROOMS().map(k => `${roomName(k).split(' ')[0]} ${ventNow(k.replace('climate.', ''), c) ?? '?'}%`).join(' · '); return `${ctlState(c)} · ${c.mode} · ${short}`; };
function ctlBlock() {
  const c = ctl(); if (!c) return '<p>The controller is not reporting yet.</p>';
  const rows = ROOMS().map(k => { const z = k.replace('climate.', ''), r = at(k), err = (r.current_temperature - r.temperature).toFixed(1); return `<tr><td>${roomName(k)}</td><td>${r.current_temperature}°</td><td>${r.temperature}°</td><td>${err > 0 ? '+' : ''}${err}°</td><td>${ventNow(z, c) ?? '?'}%</td><td>${(c.targets || {})[z] == null || c.targets[z] === 'n/a' ? 'Left alone' : c.targets[z] + '%' + (z === 'shared_rooms' ? ', takes the excess' : '')}</td></tr>`; }).join('');
  return `<h2 class="cap">What the controller is doing</h2><p>${ctlState(c)}. Unit ${MODES[c.unit] || c.unit}. Updated ${c.updated}.</p>
    <table class="ctl-table"><tr><th>Room</th><th>Now</th><th>Set</th><th>Off by</th><th>Damper</th><th>Aiming for</th></tr>${rows}</table>
    <p>${c.boost ? 'Boost is on: every room opens to 100% with the fan on High, until Shared Rooms has been half a degree past its temperature for 15 minutes. ' : ''}A room near its temperature gets a little air and a warm one gets more, up to ${c.max_open}% now, or 100% if it is 1.5° over. Vents ease down 5% every 5 minutes.${c.cold ? ' When nothing needs cooling, the unit goes to fan only on Quiet, and back to Cool when every room is half a degree over, or one is 1° over. If you change that back to Fan twice within 45 minutes, it stays on Fan until you choose Cool.' : ''}${c.start ? ` When the house reaches ${c.start[1]}° it starts cooling, and at ${c.start[0]}° heating, with every room at its default temperature. If you turn it off after that, it stays off.` : ''} It sends nothing to the rooms while the unit is off.</p>
    <h2 class="cap">Latest steps</h2><ul class="ctl-steps">${(c.recent || []).slice().reverse().map(x => `<li>${x}</li>`).join('') || '<li>None yet</li>'}</ul>`;
}
const srcs = t => [['Sun, as it shone', t.sun], ['Sun, from the battery', t.bsun], ['Grid, from the battery', t.bgrid], ['Grid', t.grid]];
function powerSplit() {
  const t = X().today; if (!t) return ''; const R = X().hours, top = Math.max(1, ...R[0].map((_, h) => R[0][h] + R[1][h] + R[2][h] + R[3][h]));
  return `<h2 class="cap">Where today's power came from</h2><div class="paper">${matrix(R[0].map((_, h) => R.map((s, i) => [s[h] / top, i])).reduce((o, c) => o.concat([c, c]), []), 12)}<div class="ends"><span>12 am</span><span>6 am</span><span>12 pm</span><span>6 pm</span><span>12 am</span></div></div>${share(srcs(t))}` + cells([['Free from the sun', (t.sun + t.bsun).toFixed(1), 'kWh', `${Math.round(t.free)}% of today`], ['Paid for', (t.grid + t.bgrid).toFixed(1), 'kWh', `${t.bgrid.toFixed(1)} of it through the battery`], ['Better off today', lcdMoney(t.would - H().sum.cost_today), '$', `${money(t.would)} without solar`], ['Better off this month', lcdMoney(X().month.would - H().sum.cost_month), '$', `${money(X().last.would - H().sum.cost_last)} in ${H().lm}`]]);
}
function houseFacts(o) {
  const x = X(); if (!x.base) return ''; const left = 10 * o.battery / 100, f = H().fc, done = H().day.solar.now.reduce((a, v, h) => v == null ? a : [a[0] + v, a[1] + f.today[h]], [0, 0]);
  return block('Crossed with the weather', [['Roof against forecast', done[1] > 1 ? Math.round(100 * done[0] / done[1]) : null, '%', 'Today, for the sunshine we got'], ['Panels, last 2 weeks', x.panels.now, '%', 'Against the month before'], ['Last rain wash', x.panels.wash, 'days ago', '5 mm or more'], ['Tomorrow will cost', lcdMoney(x.tom.cost), '$', `Give or take ${money(x.tom.miss)}`]])
    + block('The house', [['Always on', x.base.w, 'W', `${x.base.share}% of all we use`], ['Always on costs', x.base.year, '$ a year'], ['Biggest draw today', x.top.kw.toFixed(1), 'kW', 'Around ' + hourOf(x.top.h)], ['In a blackout', (left / Math.max(.2, x.night)).toFixed(0), 'hours', 'At our usual night use']]);
}
function costSplit() {
  const x = X(), k = H().sum, t = x.today; if (!t) return ''; const col = (n, a, net) => `<tr><td>${n}</td><td>${money(a.would)}</td><td>${money(net + a.sold)}</td><td>${money(a.sold)}</td><td>${money(net)}</td><td>${money(a.would - net)}</td><td>${Math.round(a.free)}%</td></tr>`;
  return `<h2 class="cap">Paying and getting free</h2>${share([['Free from the sun', t.sun + t.bsun], ['Paid, kept in the battery', t.bgrid], ['Paid, straight from the grid', t.grid]])}<div class="paper"><table class="sums"><tr><th></th><th>Without solar</th><th>Bought</th><th>Sold</th><th>We pay</th><th>Better off</th><th>Free</th></tr>${col('Today', t, k.cost_today)}${col('Yesterday', x.yday, x.yday.net)}${col(H().mn, x.month, k.cost_month)}${col(H().lm, x.last, k.cost_last)}${col('Since April 2024', x.all, x.all.net)}</table></div>`
    + cells([['Tomorrow will cost', lcdMoney(x.tom.cost), '$', `Like past ${Math.round(x.tom.temp)}° days with that sun`], ['Battery right now', x.batt.sun, '% sun', x.batt.cost ? `The rest cost ${Math.round(x.batt.cost * 100)}c a kWh` : 'All free'], ['Hot water today', hwToday() ? lcdMoney(hwToday().c) : null, '$', hwToday() ? `${hwToday().s}% of the house` : ''], ['Always on', lcdMoney(x.base.year / 365), '$ a day', `${x.base.w} W, day and night`]]);
}
function tankLog() {
  const H7 = 168, end = Math.floor(Date.now() / 36e5) * 36e5, v = Array.from({ length: H7 }, (_, i) => { const x = tankAt(end - (H7 - 1 - i) * 36e5); return x ? x.c : null; }), ch = []; tank.forEach(x => { const l = ch[ch.length - 1]; if (x.c != null && (!l || l.c !== x.c || l.s !== x.s)) ch.push(x); });
  const week = v.filter(x => x != null).length > 24 ? `<h2 class="cap">The tank, last 7 days</h2>` + chart({ id: 'tank7', label: 'Tank temperature over 7 days', n: H7, every: 24, h: 260, unit: '°', from: Math.min(50, ...v.filter(x => x != null)) - 2, to: 64, table: 0, x: i => day(end - (H7 - 1 - i) * 36e5), full: i => `${day(end - (H7 - 1 - i) * 36e5)} ${time(end - (H7 - 1 - i) * 36e5)}`, series: [{ name: 'Tank', kind: 'area', color: INK, v }] }) : '';
  return week + `<h2 class="cap">Every change, to the minute</h2><div class="paper"><table class="sums"><tr><th>When</th><th>Tank</th><th>Change</th><th>Running as</th></tr>${ch.slice(-40).reverse().map((x, i, a) => { const p = a[i + 1] || ch[ch.indexOf(x) - 1]; return `<tr><td>${day(x.t)} ${time(x.t)}</td><td>${x.c}°</td><td>${!p || p.c === x.c ? '' : (x.c > p.c ? '+' : '−') + Math.abs(x.c - p.c) + '°'}</td><td>${HW[x.s] || esc(x.s || '')}</td></tr>`; }).join('')}</table></div>`;
}
function waterSigns() {
  const q = hwToday(), A = at(hotWater()), d = at('sensor.hot_water_details'); return `<div class="beside four">` + signs([['drop', A.current_temperature >= A.temperature, Math.round(A.current_temperature) + '°', 'Tank'], ['fire', A.current_temperature < A.temperature && st(hotWater()) !== 'off', Math.max(0, A.temperature - A.current_temperature) + '°', 'To go'], ['bolt', st(hotWater()) === 'performance', st(hotWater()) === 'performance' ? 'On' : 'Off', 'Boost'], ['coin', true, q ? q.c.toFixed(2) : null, '$ today'], ['leaf', q && q.f > q.k / 2, q ? Math.round(100 * q.f / Math.max(.1, q.k)) : null, '% free'], ['snow', X().tom && X().tom.temp < 12, X().tom ? X().tom.hw.toFixed(1) : null, 'kWh tomorrow'], ['tool', d.fault, d.state && d.fault ? d.state : d.fault ? 'E88' : 'None', 'Fault, 11 July']]) + '</div>';
}
function waterCost() {
  const a = X().hw || [], t = hwToday(), x = X(); if (!a.length) return ''; const sum = k => a.reduce((s, d) => s + (d[k] || 0), 0), top = Math.max(...a.map(d => d.k), ...a.map(d => d.e || 0)), k = hotWater(), gap = Math.max(0, at(k).current_temperature - 40);
  return `<h2 class="cap">What it really costs</h2><div class="paper"><table class="sums"><tr><th></th><th>Used</th><th>Free</th><th>Paid for</th><th>Cost</th><th>Expected use</th><th>Share of house</th></tr>${a.slice().reverse().map(d => `<tr><td>${day(d.d + 'T12:00', { weekday: 'long' })}</td><td>${d.k.toFixed(1)} kWh</td><td>${d.f.toFixed(1)}</td><td>${Math.max(0, d.k - d.f).toFixed(1)}</td><td>${money(d.c)}</td><td>${d.e == null ? '' : d.e.toFixed(1) + ' kWh'}</td><td>${d.s == null ? '' : d.s + '%'}</td></tr>`).join('')}</table></div>`
    + cells([t ? ['Today', lcdMoney(t.c), '$', `${t.k.toFixed(1)} kWh, ${Math.round(100 * t.f / Math.max(.1, t.k))}% free`] : null, ['Last 7 days', lcdMoney(sum('c')), '$', `${sum('k').toFixed(1)} kWh, ${Math.round(100 * sum('f') / sum('k'))}% free`], ['Tomorrow should use', x.tom.hw.toFixed(1), 'kWh', `For a ${Math.round(x.tom.temp)}° day`], ['Showers in the tank', Math.round(270 * gap / 22 / 63 + 270 / 63 * .6), '', 'About 7 minutes each, estimate']]);
}
/* Help: articles come from help/*.md through help/build.py. The section for the page you came from is listed first. */
let helpList = null, helpFrom = '';
const HELP_FOR = { cam1: 'Camera and alarm', air: 'Aircon', solar: 'Power and hot water', cam3: 'Camera and alarm', eff: 'Power and hot water', water: 'Power and hot water', settings: 'Devices', clock: 'Everything else', weather: 'Everything else', sky: 'Everything else', music: 'Everything else', sites: 'Everything else', net: 'When something goes wrong' };
function loadHelp() { fetch('help.json?t=' + Date.now()).then(r => r.ok ? r.json() : Promise.reject()).then(j => { helpList = j; draw(); }).catch(() => { if (!helpList) { helpList = []; draw(); } }); }
function helpPage() {
  if (!helpList) return waitPage('Opening the articles.', ''); if (!helpList.length) return waitPage('The articles could not be opened.', 'Press Back, then Help, to try again.');
  const a = helpList.filter(x => x.id === view.help)[0];
  if (a) return `<div class="seg"><button class="btn" data-view="help" data-to="">All articles</button></div><article class="kb"><h1>${esc(a.title)}</h1>${a.html}</article>`;
  const first = HELP_FOR[helpFrom], secs = helpList.map(x => x.section).filter((s, i, l) => l.indexOf(s) === i).sort((x, y) => (y === first) - (x === first));
  return `<label class="find">Search<input id="find" type="search" autocomplete="off"></label><p id="nofind" hidden>No article has that word. Try a shorter one.</p>`
    + secs.map(s => `<section class="kbs"><h2 class="cap">${esc(s)}</h2>${helpList.filter(x => x.section === s).map(x => `<button class="kbl" data-view="help" data-to="${x.id}">${esc(x.title)}</button>`).join('')}</section>`).join('') + `<div class="seg"><button class="btn" data-open="settings">Settings</button></div>`;
}
document.addEventListener('input', e => {
  if (e.target.id !== 'find') return; const q = e.target.value.trim().toLowerCase(); let n = 0;
  document.querySelectorAll('.kbl').forEach(b => { const a = helpList.filter(x => x.id === b.dataset.to)[0], ok = !q || (a.title + ' ' + a.html.replace(/<[^>]+>/g, ' ')).toLowerCase().indexOf(q) >= 0; b.hidden = !ok; if (ok) n++; });
  document.querySelectorAll('.kbs').forEach(s => { s.hidden = !s.querySelector('.kbl:not([hidden])'); }); $('#nofind').hidden = n > 0;
});
/* the owner's Plane queue (25 Dec): a tile at the top of the Wi-Fi page that opens the full list. Data: ha/plane_feed.py, every 5 minutes. */
const queue = () => { const o = at('sensor.plane_queue'), l = o.list || []; return { at: o.at, todo: l.filter(x => x[2] !== 'backlog'), parked: l.filter(x => x[2] === 'backlog') }; };
const queueTile = () => {
  const q = queue(); if (!q.at) return '';
  const n = p => q.todo.filter(x => x[1] === p).length;
  return `<button class="queue" data-open="queue"><div class="name">Plane queue<span>${n('urgent')} urgent, ${n('high')} high</span></div><div class="row">${lcd(q.todo.length)}<span class="unit">waiting</span></div>${q.todo.slice(0, 3).map(x => `<div class="top"><b>${esc(x[0])}</b><span>${esc(x[4].replace(/^\[?owner\]?:? */, ''))}</span></div>`).join('')}</button>`;
};
const TILES = {
  queue: {
    title: 'Plane queue', hidden: true,
    page() {
      const q = queue(); if (!q.at) return waitPage('Waiting for Plane.', 'It is read every 5 minutes.');
      const part = (t, l) => l.length ? `<h2 class="cap">${t}: ${l.length}</h2>${table(['Job', 'What', 'Due'], l.map(x => [x[0], x[4], x[3] ? day(new Date(x[3] + 'T12:00')) + ' ' + Number(x[3].slice(8)) + '/' + Number(x[3].slice(5, 7)) : '']))}` : '';
      return ['urgent', 'high', 'medium', 'low', 'none'].map(p => part({ urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low', none: 'No priority set' }[p], q.todo.filter(x => x[1] === p))).join('') + part('Parked for later', q.parked) + `<p>Jobs in the queue. Read at ${time(new Date(q.at * 1000))}.</p>`;
    }
  },
  help: { title: 'Help', hidden: true, page: helpPage },
  settings: {
    title: 'Settings', hidden: true,
    page() {
      const W = window.WallPanel, row = (t, n, b) => `<div class="line"><h2>${t}<br><small>${n}</small></h2>${b}</div>`;
      return row('Help and support', 'Articles about everything on this panel', '<button class="btn" data-help="settings">Open help</button>')
        + group('', [['input_boolean.aircon_smart_control', 'Aircon smart control'], ['automation.hot_water_auto_boost', 'Hot water automatic boost']])
        + (st('input_boolean.aircon_handed_back') === 'on'
          ? row('The AirTouch is in charge of the aircon', 'Our controller is stopped and the AirTouch runs every room on its own temperatures. Press when you want our controller back.', '<button class="btn" data-do="script.turn_on" data-id="script.take_control_back" data-sure="give control back to our controller">Take control back</button>')
          : row('Hand all control back to AirTouch', 'If anything goes wrong and it can\'t be fixed: our controller stops, and the AirTouch runs every room on its own temperatures, as it came. Works even if our server is down. You can take control back later.', '<button class="btn" data-do="script.turn_on" data-id="script.hand_back_to_airtouch" data-sure="hand all control back to AirTouch">Hand back</button>'))
        + (W && W.settings ? row('This tablet', 'Wi-Fi, sound, brightness and apps', '<button class="btn" data-tablet>Tablet settings</button>') : '')
        + row('Dark look', 'On this screen only', `<div class="seg"><button class="btn" data-look="dark" aria-pressed="${DARK}">Dark</button><button class="btn" data-look="light" aria-pressed="${!DARK}">Light</button></div>`)
        + row('Load the panel again', 'Use this if something looks stuck', '<button class="btn" data-again>Load again</button>');
    }
  },
  cam1: {
    title: 'Front camera', keep: true,
    sub: () => { const s = seeing(); return !known(st(CAM)) ? 'Offline' : s ? s[1] + ' now' : 'Live'; },
    page() {
      const rows = SEEN.map(x => { const id = 'binary_sensor.front_camera_' + x[0]; return `<dt>${x[1]}</dt><dd>${st(id) === 'on' ? 'Now' : sightings[id] ? time(sightings[id]) : 'Not seen yet'}</dd>`; }).join(''), c = 'front_camera_';
      return `<dl>${rows}</dl><div class="seg"><button class="btn" data-do="siren.turn_on" data-id="siren.${c}siren" data-v='{"duration":5}'>Siren</button><button class="btn" data-do="siren.turn_off" data-id="siren.${c}siren">Siren off</button></div>${frigateBlock()}
        ${group('Lights', [['light.' + c + 'floodlight', 'Floodlight'], ['number.' + c + 'floodlight_turn_on_brightness', 'Brightness'], ['select.' + c + 'floodlight_mode', 'Floodlight by itself', { off: 'Never', auto: 'When it sees something at night', schedule: 'On a timer' }], ['switch.' + c + 'infrared_lights_in_night_mode', 'Night vision light'], ['select.' + c + 'day_night_mode', 'Night picture', { auto: 'Auto', color: 'Colour', blackwhite: 'Black and white' }]])}
        ${rules('cam_', 'If this, then that')}${group('', [['input_boolean.panel_shows_camera', 'Wake this screen and show the camera when a person is seen'], ['switch.' + c + 'siren_on_event', "Camera's own alarm: siren on anything it detects", null, 'let the camera sound its siren by itself'], ['switch.' + c + 'push_notifications', 'Alerts in the Reolink app']])}
        ${group('How easily it notices', [['number.' + c + 'ai_person_sensitivity', 'People'], ['number.' + c + 'ai_vehicle_sensitivity', 'Vehicles'], ['number.' + c + 'ai_pet_sensitivity', 'Pets'], ['number.' + c + 'motion_sensitivity', 'Any movement'], ['number.' + c + 'ai_person_delay', 'Seconds a person must stay']])}
        ${group('Picture', [['number.' + c + 'zoom', 'Zoom'], ['number.' + c + 'focus', 'Focus'], ['switch.' + c + 'auto_focus', 'Focus by itself'], ['number.' + c + 'image_brightness', 'Brightness'], ['number.' + c + 'image_contrast', 'Contrast'], ['number.' + c + 'image_saturation', 'Colour'], ['number.' + c + 'image_sharpness', 'Sharpness']])}
        ${group('Sound and recording', [['number.' + c + 'volume', 'Speaker volume'], ['switch.' + c + 'record_audio', 'Microphone'], ['switch.' + c + 'record', 'Record to a memory card']])}<p>There is no memory card in the camera, so it cannot record by itself yet.</p>
        <div class="seg"><button class="btn" data-do="button.press" data-id="button.${c}restart" data-sure="restart the camera">Restart camera</button></div>`;
    }
  },
  clock: {
    title: 'Today',
    tile() {
      const d = new Date(), g = sport().next, next = nextEvent() || (g && sameDay(g.t, d) ? (g.tbc ? '' : time(g.t) + ' ') + united(g) : ''), u = at('sun.sun'), m = moon(), n = NEAR();
      return name(day(d, { weekday: 'short', day: 'numeric', month: 'short' }), bar([['warn', alertsNear().length, 'Emergency warning nearby'], ['fire', (n.fires || {}).count, 'Fires within 30 km'], ['craft', tonight(), 'Space station visible tonight'], ['moon', m.lit > 50, 'Moon more than half lit'], ['date', next, 'Something on today']]) + (hour(d) < 12 ? 'am' : 'pm')) + `<div class="duo">${clock()}${cells([u.next_rising && u.next_setting ? [new Date(u.next_rising) < new Date(u.next_setting) ? 'Sunrise' : 'Sunset', time(new Date(u.next_rising) < new Date(u.next_setting) ? u.next_rising : u.next_setting).replace(/ .*/, ''), ''] : null], 'one').replace(/<\/div>$/, countdowns() + '</div>')}</div>` + (alertsNear()[0] ? `<div class="sub">${esc(alertsNear()[0].level)}: ${esc(alertsNear()[0].what)}, ${esc(alertsNear()[0].where)}, ${alertsNear()[0].km} km</div>` : next ? `<div class="sub">${esc(next)}</div>` : '');
    },
    page() { return `<div class="hero">${clock()}<p>${day(new Date(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p></div>`; },
    more() {
      const u = at('sun.sun'), m = moon(), n = NEAR(), L = WX().len || [], q = n.quake || {}, sea = n.sea || {};
      const al = n.alerts; const warn = al ? `<h2 class="cap">Emergency warnings within 50 km</h2>${al.warn.length ? al.warn.map(w => `<div class="event"><b>${w.km} km</b><span>${esc(w.level)}: ${esc(w.what)}, ${esc(w.where)}<small>${esc(w.do)}</small></span></div>`).join('') : '<p>None. Checked with VicEmergency every 15 minutes.</p>'}${al.other.map(w => `<div class="event"><b>${w.km} km</b><span>${esc(w.what)}, ${esc(w.where)}</span></div>`).join('')}` : '';
      return sports() + agenda() + warn + block('Sky', [['Sunrise', u.next_rising ? time(u.next_rising).replace(/ .*/, '') : null, 'am'], ['Sunset', u.next_setting ? time(u.next_setting).replace(/ .*/, '') : null, 'pm'], L[1] ? ['Daylight', (L[1] / 60).toFixed(1), 'hours', L[2] === L[1] ? 'Same tomorrow' : `${Math.abs(L[2] - L[1])} min ${L[2] > L[1] ? 'more' : 'less'} tomorrow`] : null, ['Moon', m.lit, '%', `${m.name}, full in ${m.full} days`]]
        )
        + block('Around us', [n.holiday && Date.parse(n.holiday.d + 'T23:59') > Date.now() ? ['Next public holiday', daysTo(n.holiday.d + 'T12:00'), 'days', esc(n.holiday.name)] : null, (n.fires ? ['Fires within 30 km', n.fires.count, '', n.fires.near[0] ? `${esc(n.fires.near[0].what)}, ${esc(n.fires.near[0].where)}, ${n.fires.near[0].km} km` : 'None burning'] : null), q.mag ? ['Nearest quake this week', q.mag.toFixed(1), '', `${esc(q.where)}, ${q.km} km away`] : null, sea.sea_surface_temperature ? ['The bay', Math.round(sea.sea_surface_temperature) + '°', '', `Waves ${sea.wave_height.toFixed(1)} m`] : null, n.birds ? ['Birds about this month', n.birds[0], '', esc(n.birds.slice(1, 4).join(', '))] : null]);
    }
  },
  weather: {
    title: 'Weather',
    /* The next 24 hours from the hourly forecast. Rain and gusts are reported for the hour just gone, so they are read one along. */
    ahead() {
      const x = WX(), i = Math.floor((Date.now() - x.t0) / 36e5), of = (a, k) => a ? Array.from({ length: 24 }, (_, j) => a[i + j + k] == null ? null : a[i + j + k]) : null;
      return x.pop && i >= 0 ? { at: j => x.t0 + (i + j) * 36e5, pop: of(x.pop, 1), mm: of(x.mm, 1), gust: of(x.gusth, 1), uv: of(x.uvh, 0) } : null;
    },
    /* First spell of likely rain: [first hour, hour it ends, mm], joined across a one hour gap. */
    spell(h) {
      const wet = j => h.pop[j] >= 40, a = h.pop.findIndex((p, j) => wet(j)); if (a < 0) return null; let b = a; while (wet(b + 1) || wet(b + 2)) b++;
      return [a, b + 1, h.mm.slice(a, b + 1).reduce((p, q) => p + (q || 0), 0), h.mm.slice(b + 1).some((_, j) => wet(b + 1 + j))];
    },
    rainSay(h) {
      const s = this.spell(h), top = Math.max(...h.pop), w = j => hourName(h.at(j)) + (sameDay(h.at(j), new Date()) ? '' : ' tomorrow'); if (!s) return top >= 15 ? `Rain is unlikely in the next 24 hours. The highest chance is ${top}%, around ${w(h.pop.indexOf(top))}.` : 'No rain expected in the next 24 hours.';
      const peak = h.pop.indexOf(Math.max(...h.pop.slice(s[0], s[1])), s[0]);
      return `Rain likely ${s[0] === 0 ? 'now' : 'from about ' + w(s[0])}${s[1] >= 24 ? ', and still going in 24 hours' : ' until about ' + w(s[1])}. ${s[2] < .2 ? 'Only a few drops' : 'About ' + s[2].toFixed(1) + ' mm'}, most likely around ${hourName(h.at(peak))} (${h.pop[peak]}%).${s[3] ? ' More later.' : ''}`;
    },
    /* Sunny patches in the next day: runs of hours with 35+ minutes of sun expected, or 12+ if there is nothing better. */
    patches() {
      const S = WX().sunny; if (!S) return null; const i0 = Math.floor((Date.now() - S.t0) / 36e5), at = i => S.t0 + i * 36e5, find = min => { const o = []; for (let i = i0; i < i0 + 24; i++) if (S.m[i] >= min) { const p = o[o.length - 1]; if (p && p.b === at(i)) { p.b += 36e5; p.v.push(S.m[i]); } else o.push({ a: at(i), b: at(i + 1), v: [S.m[i]] }); } return o; };
      const good = find(35), all = good.length ? good : find(12), left = p => p.b - Math.max(Date.now(), p.a); return { good: good.length > 0, all: all.filter(p => left(p) >= 5 * 6e4), h: Array.from({ length: 24 }, (_, j) => S.m[i0 + j]), at: j => at(i0 + j) };
    },
    sunWhen(p) { return p.a <= Date.now() ? 'Now' : hourName(p.a); },
    sunSay(P) {
      if (!P.all.length) return 'No real sun expected in the next 24 hours.'; const n = x => sameDay(x, new Date()) ? '' : ' tomorrow', p = P.all[0], len = q => q.v.reduce((a, b) => a + b, 0), best = P.all.reduce((a, b) => len(b) > len(a) ? b : a), say = q => `${q.a <= Date.now() ? 'now' : 'about ' + hourName(q.a) + n(q.a)} until ${hourName(q.b)}`;
      return `${P.good ? 'Next sunny patch' : 'Mostly cloudy. Best chance of a break'}: ${say(p)}.${best !== p ? ` The longest one is ${say(best)}.` : ''}`;
    },
    tile() {
      const w = weatherId(), a = at(w), x = WX(), st8 = STN(), f = (NEAR().forecast || []), n = daily.filter(q => new Date(q.datetime) > new Date() && !sameDay(q.datetime, new Date()))[0], late = hour(new Date()) >= 16, k = late ? 1 : 0; if (!w) return waitTile('Weather', 'No forecast yet');
      const q = this.ahead(), sp = q && this.spell(q), uv = uvOf(k), dn = k ? day(Date.now() + 864e5) : 'today', fire = (x.fire || [])[0], P = this.patches(), next = (icon, on, say, t) => `<span class="patch${on ? '' : ' none'}" role="img" aria-label="${esc(say)}">${sign(icon, on)}<b>${t}</b></span>`,
        soon = (q ? next('rain', !!sp, this.rainSay(q), !sp ? 'None' : sp[0] ? hourName(q.at(sp[0])) : 'Now') : '') + (P ? next('sun', !!P.all.length, this.sunSay(P), P.all.length ? this.sunWhen(P.all[0]) : 'None') : '');
      return name('Weather', `${sp ? `Rain ${sp[0] ? 'from ' + hourName(q.at(sp[0])) : 'now'}` : SKY[st(w)] || ''}${hiOf(k) == null ? '' : `. ${late ? day(Date.now() + 864e5, { weekday: 'long' }) : 'Today'} ${Math.round(loOf(k))}° to ${Math.round(hiOf(k))}°${!sp && hiOf(hottest()) >= 35 ? `, ${day(Date.now() + hottest() * 864e5, { weekday: 'long' })} ${hiOf(hottest())}°` : ''}`}`) + `<div class="duo"><div>${temp(st8.temp == null ? a.temperature : st8.temp)}${x.temp ? spark(x.temp.slice(24, 48), null, 6, { min: 8 }) : ''}</div>${cells([['Feels', st8.feels == null ? null : Math.round(st8.feels) + '°', '', '', [st8.feels > 18 ? 'hot' : 'snow', st8.feels >= 30 || st8.feels <= 8]], ['Wind', Math.round(st8.wind == null ? a.wind_speed : st8.wind), '', '', ['wind', st8.wind >= 30]], uv == null ? null : ['UV', uv, '', '', ['sun', uv >= 8]], x.prob ? ['Rain', wetOf(k), '%', '', ['rain', wetOf(k) >= 50]] : null, x.pm == null ? null : ['Air', Math.round(x.pm), '', '', ['leaf', x.pm < 25]], fire ? ['Fire', fire.ban ? 'Ban' : String(fire.r || '--').replace('Moderate', 'Mod'), '', '', ['fire', fire.ban || /high|extreme|cata/i.test(fire.r)]] : null], 'three')}${legs(k) == null ? '' : `<div class="cell wear"><span class="patch legs">${pants(legs(k))}<b>${legs(k) ? 'Pants' : 'Shorts'}</b></span>${soon}</div>`}</div>`;
    },
    page() {
      const w = weatherId(), a = at(w), h = hourly.slice(0, 24), q = this.ahead(), by = (id, title, unit, v, o) => `<h2 class="cap">${title}</h2>` + chart(Object.assign({ id, label: title, n: 24, every: 3, h: 210, unit, from: 0, x: j => hourName(q.at(j)), series: [{ name: unit === '%' ? 'Chance of rain' : title.replace(/,.*/, ''), kind: 'bar', color: INK, v }] }, o)); let c = '';
      if (q) c = by('rainh', 'Rain, next 24 hours', '%', q.pop, { to: 100, full: j => `${hourName(q.at(j))}${q.mm[j] ? ', ' + q.mm[j].toFixed(1) + ' mm' : ''}` }).replace('</h2>', `</h2><p class="say">${this.rainSay(q)}</p>`);
      const P = this.patches(); if (P) c = `<h2 class="cap">Sunny patches, next 24 hours</h2><p class="say">${this.sunSay(P)}</p>` + chart({ id: 'sunny', label: 'Sunny patches, next 24 hours', n: 24, every: 3, h: 210, unit: 'min', from: 0, to: 60, x: j => hourName(P.at(j)), series: [{ name: 'Minutes of sun in the hour', kind: 'bar', color: INK, v: P.h }] }) + '<p>The average of five weather models, so treat it as a rough guide. It updates every hour.</p>' + c;
      if (h.length > 2) c += '<h2 class="cap">Temperature, next 24 hours</h2>' + chart({ id: 'sky', label: 'Temperature over the next 24 hours', n: h.length, every: 3, h: 260, unit: '°', from: Math.min(...h.map(x => x.temperature)) - 1, x: i => hourName(h[i].datetime), series: [{ name: 'Temperature', kind: 'area', color: INK, v: h.map(x => x.temperature) }], now: [0, h[0].temperature] });
      return `<div class="hero">${temp(STN().temp == null ? a.temperature : STN().temp)}${pict(st(w))}${skySigns()}</div>${c}${q && q.gust && q.gust[0] != null ? by('gusth', 'Wind gusts, next 24 hours', 'km/h', q.gust, { to: Math.max(40, ...q.gust) }) : ''}${q ? by('uvh', 'UV, next 24 hours', '', q.uv, { to: 12 }) + '<p>Cover up at 3 or more. This allows for cloud, so it can be lower than the UV number at the top.</p>' : ''}<div class="days">${daily.slice(0, 6).map(f => `<div>${day(f.datetime)}${pict(f.condition)}${temp(f.temperature)}${Math.round(f.templow)}° low${f.precipitation ? '<br>' + f.precipitation + ' mm' : ''}</div>`).join('')}</div>`;
    },
    more() {
      const x = WX(), n = NEAR(), s8 = STN(), f = n.forecast || [], k = hour(new Date()) >= 16 ? 1 : 0, F = f.filter(q => sameDay(q.d + 'T12:00', Date.now() + k * 864e5))[0] || {}, g = X(), inside = at('climate.ac_0').current_temperature; if (!x.temp) return '';
      const hot = hottest(), dry = x.dry && x.dry.hours ? new Date(x.t0 + (24 + x.dry.i) * 36e5) : null, when = i => i === 0 ? 'Today' : day(Date.now() + i * 864e5, { weekday: 'long' }), wet = x.prob.findIndex((p, i) => wetOf(i) >= 50), fire = x.fire || [];
      const hi = hiOf(k);
      return (n.warnings && n.warnings.length ? `<h2 class="cap">Warnings</h2>${n.warnings.map(w => `<p>${esc(w)}</p>`).join('')}` : '') + (F.text ? `<h2 class="cap">${k ? 'Tomorrow' : 'Today'}</h2><p class="say">${esc(F.text)}</p>` : '')
        + block(`Measured at ${esc(s8.name || '')}, ${s8.km} km away`, [['Feels like', s8.feels == null ? null : Math.round(s8.feels) + '°'], ['Wind', s8.wind, 'km/h', s8.dir], ['Top gust today', s8.gust, 'km/h'], ['Humidity', s8.hum == null ? null : Math.round(s8.hum), '%'], ['Rain since 9 am', s8.rain == null ? null : s8.rain.toFixed(1), 'mm'], ['Pressure', s8.press == null ? null : Math.round(s8.press), 'hPa'], ['High and low', s8.hi == null ? null : Math.round(s8.hi) + '°', '', `Low ${s8.lo}°`], ['Fine smoke and dust', x.pm == null ? null : Math.round(x.pm), 'PM2.5', x.pm < 25 ? 'Good' : x.pm < 50 ? 'Fair' : 'Poor']])
        + block('Sun', [['UV right now', x.uvnow == null ? null : x.uvnow.toFixed(1), '', 'Measured in Melbourne'], ['UV peak ' + (k ? 'tomorrow' : 'today'), F.uv || Math.round(x.uv[k]), '', F.uvname], F.uvfrom ? ['Cover up from', F.uvfrom.replace(/[ap]m/, ''), F.uvfrom.slice(-2), 'Until ' + F.uvto] : null, ['Sunshine ' + (k ? 'tomorrow' : 'today'), x.sunh[k].toFixed(1), 'hours', g.tom ? `About ${Math.round(H().fc[k ? 'tomorrow' : 'today'].reduce((a, b) => a + b, 0))} kWh from the roof` : '']])
        + block('Rain and garden', [['Last 30 days', Math.round(x.rain30), 'mm'], ['Last good soak', x.wash, 'days ago', '5 mm or more'], ['Next rain', wet < 0 ? 'None in sight' : when(wet), '', wet < 0 ? 'Next 7 days' : `${bom(wet).mm || x.rain[wet] + ' mm'}, ${wetOf(wet)}% chance`], dry ? ['Best hour for washing', hourOf(hour(dry)).replace(/ .*/, ''), hourOf(hour(dry)).slice(-2), `${sameDay(dry, new Date()) ? 'Today' : day(dry, { weekday: 'long' })}, dry in about ${x.dry.hours} h`] : null]) + `<div class="paper">${spark(x.last14.reduce((o, v) => o.concat(v, v), []), null, 8, { lo: 0, min: 10 })}<div class="ends"><span>Rain each day, 30 days ago</span><span>Today</span></div></div>`
        + block('Heat and fire', [['Hottest day ahead', Math.round(hiOf(hot)) + '°', '', when(hot)], ['Strongest gust ahead', Math.max(...x.gust), 'km/h', when(x.gust.indexOf(Math.max(...x.gust)))]].concat(fire.slice(0, 4).map((q, i) => ['Fire risk ' + (i ? day(q.d + 'T12:00') : 'today'), q.ban ? 'Total ban' : q.r || '--']), [n.fires ? ['Fires within 30 km', n.fires.count, '', n.fires.near[0] ? `${esc(n.fires.near[0].where)}, ${n.fires.near[0].km} km` : 'None burning'] : null]));
    }
  },
  air: {
    title: 'Aircon',
    tile() {
      const u = 'climate.ac_0', a = at(u); if (!known(st(u))) return waitTile('Aircon', 'The aircon is not answering');
      const on = st(u) !== 'off', x = WX(), out = STN().temp;
      const c = ctl(); if (c) {
        const word = ctlWord(c), vents = ROOMS().filter(k => (ventNow(k.replace('climate.', ''), c) || 0) > 0).length;
        const rooms = ROOMS().map(k => { const z = k.replace('climate.', ''), r = at(k); return `<div class="cell"><b>${roomName(k).split("'")[0].split(' ')[0]}</b><div class="row"><span class="lcd">${Math.round(r.current_temperature * 10) / 10}</span></div><small>${r.temperature}° · ${ventNow(z, c) ?? 0}%</small></div>`; }).join('');
        return name('Aircon', bar([['fire', st(u) === 'heat', 'Heating'], ['snow', st(u) === 'cool', 'Cooling'], ['fan', on, 'Fan']]) + (autoOn() ? 'Auto · ' : '') + (on ? MODES[st(u)] : asleep() ? 'Asleep' : 'Off')) + `<div class="big big-row">${bigTwo(a)}<span class="ac-pill side" role="button" tabindex="0" data-actoggle>${on || asleep() ? 'Turn off' : 'Turn on'}</span></div><div class="cells two ctl-facts">${[['Controller', word], ['House set', a.temperature + '°'], ['Rooms set', roomAvg() + '°'], ['Vents open', vents + ' of 4']].map(m => `<div class="cell">${m[0]}<div class="row"><span class="lcd">${m[1]}</span></div></div>`).join('')}</div><div class="cells two">${rooms}</div><div class="spark">${spark(air24, null, 8, { min: 8 })}</div>`;
      }
      return name('Aircon', bar([['fire', st(u) === 'heat', 'Heating'], ['snow', st(u) === 'cool', 'Cooling'], ['drop', st(u) === 'dry', 'Drying'], ['fan', on, 'Fan'], ['window', out != null && Math.abs(out - 21) < Math.abs(a.current_temperature - 21), 'Better outside than in']]) + (on ? MODES[st(u)] : 'Off')) + `<div class="duo"><div class="big">${bigTwo(a)}</div>${cells([['Outside', out == null ? null : Math.round(out) + '°'], ['Fan', { diffuse: 'Quiet', low: 'Low', medium: 'Medium', high: 'High', focus: 'Power', turbo: 'Turbo', auto: 'Auto', intelligent_auto: 'Smart' }[a.fan_mode] || a.fan_mode || null]], 'one')}</div>${air24.length ? `<div class="graph">${inOut(air24, x.temp ? x.temp.slice(1, 25).reduce((o, v) => o.concat(v, v), []) : null, 8)}<div class="ends"><span>Inside dark, outside light</span><span>24 h</span></div></div>` : ''}<div class="rooms">${ROOMS().map(k => { const q = on && st(k) !== 'off'; return `<div class="${q ? '' : 'is-off'}">${roomName(k).replace(/ (Room|Rooms)$/, '').replace('Main Bedroom', 'Main')}${pair(at(k), q)}</div>`; }).join('')}</div>`;
    },
    page() {
      const u = 'climate.ac_0', a = at(u); if (!known(st(u))) return waitPage('The aircon is not answering right now.', 'It usually comes back by itself. The wall panel still controls it.');
      const step = k => { const t = shownT(k); return `<div class="ctl"><button class="btn" aria-label="Cooler" data-delta="-1" data-id="${k}">−</button>${temp(t)}<button class="btn" aria-label="Warmer" data-delta="1" data-id="${k}">+</button></div>`; };
      const houseStep = k => { const t = cmd.house && cmd.house.shown != null ? cmd.house.shown : at(k).temperature; return `<div class="ctl"><button class="btn" aria-label="Cooler" data-delta="-1" data-house="1" data-id="house">−</button>${temp(t)}<button class="btn" aria-label="Warmer" data-delta="1" data-house="1" data-id="house">+</button></div>`; };
      const off = st(u) === 'off', FAN = { diffuse: 'Quiet', low: 'Low', medium: 'Medium', high: 'High', focus: 'Powerful', turbo: 'Turbo', auto: 'Auto', intelligent_auto: 'Smart' };
      return `<div class="hero">${pair(indoor(a), !off)}<p>${off ? 'Inside now<br>Aircon is off' : `${MODES[st(u)]}, set to ${a.temperature}°<br>Inside ${a.current_temperature}°`}</p></div>
        <div class="seg">${known(st(AUTO)) ? `<button class="btn" data-do="input_boolean.turn_on" data-id="${AUTO}" aria-pressed="${autoOn()}">Context auto</button>` : ''}${a.hvac_modes.filter(m => m !== 'auto').map(m => `<button class="btn" data-do="climate.set_hvac_mode" data-id="${u}" data-v='{"hvac_mode":"${m}"}' aria-pressed="${acMode() === m}">${MODES[m] || m}</button>`).join('')}</div>${autoOn() ? '<p class="note">Context auto: fan in the middle, cooling as rooms creep up, heating once the house falls to 18°. Any other button ends it.</p>' : ''}
        <div class="line"><h2>Set every room<br><small>Rooms average ${roomAvg()}°</small></h2>${houseStep(u)}</div><div class="line"><h2>Fan</h2><div class="seg tight">${(a.fan_modes || []).map(m => `<button class="btn" data-do="climate.set_fan_mode" data-id="${u}" data-v='{"fan_mode":"${m}"}' aria-pressed="${a.fan_mode === m}">${FAN[m] || m}</button>`).join('')}</div></div>
        ${(() => { const on = st('input_boolean.aircon_boost') === 'on'; return `<div class="line"><h2>Boost<br><small>${on ? 'Every room ramping to 100%, fan High' : 'Every room to 100% and the fan to High, until turned off'}</small></h2><div class="seg tight"><button class="btn" data-do="input_boolean.turn_on" data-id="input_boolean.aircon_boost" aria-pressed="${on}">On</button><button class="btn" data-do="input_boolean.turn_off" data-id="input_boolean.aircon_boost" aria-pressed="${!on}">Off</button></div></div>`; })()}
        ${ROOMS().map(k => `<div class="line"><h2>${roomName(k)}<br><small>${at(k).current_temperature}° now${vent(k)}</small></h2>${step(k)}<button class="btn room-${shownMode(k) === 'off' ? 'off' : 'on'}" data-toggle="${k}" aria-pressed="${shownMode(k) !== 'off'}">${shownMode(k) === 'off' ? 'Room off' : 'Room on'}</button></div>`).join('')}
        ${(() => { const c = at('sensor.aircon_controller'), on = st('input_boolean.aircon_smart_control') === 'on', last = (c.recent || []).slice(-1)[0] || '';
          return `<div class="line"><h2>Smart control<br><small>${on ? (c.updated ? 'Running, updated ' + c.updated : 'Starting') : 'Off: the unit runs as set above'}${last ? ' · last: ' + last : ''}</small></h2><div class="seg tight"><button class="btn" data-do="input_boolean.turn_on" data-id="input_boolean.aircon_smart_control" aria-pressed="${on}">On</button><button class="btn" data-do="input_boolean.turn_off" data-id="input_boolean.aircon_smart_control" aria-pressed="${!on}">Off</button></div></div>`; })()}${rules('ac_', 'If this, then that')}`;
    },
    more() {
      const rooms = ROOMS().map((k, i) => ({ name: roomName(k), v: (airRooms[k] || []).map((v, j) => j % 2 ? v : null).filter(v => v != null) }));
      const ctrl = ctlBlock();
      const x = WX(), g = X(), e = g.heat || {}, a = at('climate.ac_0'), now = a.current_temperature, ahead = (x.temp || []).slice(24); if (!ahead.length) return ctrl + unitBlock();
      const cross = ahead.findIndex((v, i) => i && (v > now) !== (ahead[0] > now)), t0 = x.t0 + 24 * 36e5, hot = hottest(), p = H().sum.price;
      const ins = air24.length ? air24.filter((v, i) => i % 2).concat(Array(36).fill(null)) : Array(60).fill(null); ins[23] = now;
      return `<h2 class="cap">Inside and outside</h2>` + chart({ id: 'air', label: 'Inside and outside temperature', n: 60, every: 6, h: 300, unit: '°', x: i => hourName(t0 + (i - 24) * 36e5), series: [{ name: 'Outside', kind: 'line', color: SHADOW1, v: x.temp.map((v, i) => i <= 24 ? v : null) }, { name: 'Outside, forecast', kind: 'dash', color: BLUE, v: x.temp.map((v, i) => i >= 24 ? v : null) }, { name: 'Inside', kind: 'line', color: INK, v: ins }], now: [23, now] })
        + `<h2 class="cap">Each room, over the last day</h2>` + chart({ id: 'rooms', label: 'Room temperatures', n: 48, every: 6, h: 260, unit: '°', x: i => hourName(Date.now() - (47 - i) * 18e5), series: rooms.map((r, i) => ({ name: r.name, kind: 'line', color: [INK, SHADOW1, BLUE, FOURTH][i % 4], v: airRooms[ROOMS()[i]] || [] })), now: [47, ROOMS().map(k => at(k).current_temperature).pop()] }) + ctrl
        + cells([['Difference now', Math.abs(now - ahead[0]).toFixed(1) + '°', '', ahead[0] < now ? 'Cooler outside' : 'Warmer outside'], cross > 0 ? [ahead[0] < now ? 'Outside passes inside' : 'Cooler outside from', hourName(t0 + cross * 36e5).replace(/ .*/, ''), hourName(t0 + cross * 36e5).slice(-2), day(t0 + cross * 36e5, { weekday: 'long' })] : null, ['Hottest day ahead', Math.round(hiOf(hot)) + '°', '', hot ? day(Date.now() + hot * 864e5, { weekday: 'long' }) : 'Today'], ['Each colder degree', money(e.cold * p), 'a day', `${e.cold} kWh, below 16° average`], ['Each hotter degree', money(e.hot * p), 'a day', `${e.hot} kWh, above 19° average`], ['Weather-driven use', e.month, 'kWh', `${H().mn} so far, estimate`]]) + unitBlock();
    }
  },
  solar: {
    title: 'House power, solar and battery',
    tile() {
      const o = at('sensor.home_solar_feed'), ok = known(st('sensor.solar_power')); if (!ok) return waitTile('Solar', 'Enphase is not answering');
const bat = Math.abs(o.battery_flow) < 60 ? 'Battery' : o.battery_flow > 0 ? 'Charging' : 'Battery', grid = Math.abs(o.grid) < 60 ? 'Grid' : o.grid > 0 ? 'Buying' : 'Selling', mini = (t, v) => `<div>${t}${kw(Math.abs(v) < 60 ? 0 : Math.abs(v))}</div>`;
      return name('House power', bar([['panel', o.solar > 30, 'Making solar'], ['battery', Math.abs(o.battery_flow) >= 60, 'Battery working'], ['plug', o.grid > 60, 'Buying'], ['coin', o.grid < -60, 'Selling'], ['bolt', peakNow(), 'Peak price'], ['warn', o.grid_on === false, 'Grid is out']]) + o.battery + '%') + `<div class="row">${kw(o.home)}<span class="unit">kW</span><div class="fill">${H().day ? spark(H().day.home.now, H().day.solar.now, 6, { lo: 0 }) : ''}</div></div><div class="minis">${mini('Solar', o.solar)}${mini(bat, o.battery_flow)}${mini(grid, o.grid)}<div>Free<div class="row">${lcd(X().today ? Math.round(X().today.free) : '--')}<span class="unit">%</span></div></div>${X().eff && X().eff.rows.solar.month != null ? `<div>Panels<div class="row">${lcd(X().eff.rows.solar.month)}<span class="unit">%</span></div></div>` : ''}<div>Made<div class="row">${lcd(o.solar_today)}<span class="unit">kWh</span></div></div></div>`;
    },
    page() {
      const o = at('sensor.home_solar_feed'); if (!known(st('sensor.solar_power'))) return waitPage('Enphase is not answering right now.', 'The numbers come back by themselves.');
      const box = (t, v, u, n) => `<div>${t}<div class="row">${u === '%' ? lcd(v, 3) : kw(Math.abs(v))}<span class="unit">${u}</span></div><small>${n}</small></div>`;
      return `<div class="flows">${box('House', o.home, 'kW', 'Using now')}${box('Solar', o.solar, 'kW', o.solar > 30 ? 'Making power' : 'Asleep')}${box('Battery', o.battery, '%', Math.abs(o.battery_flow) < 60 ? 'Resting' : (o.battery_flow > 0 ? 'Charging at ' : 'Running the house at ') + (Math.abs(o.battery_flow) / 1000).toFixed(1) + ' kW')}${box('Grid', o.grid, 'kW', Math.abs(o.grid) < 60 ? 'Nothing either way' : o.grid > 0 ? 'Buying' : 'Selling')}</div>
        <dl class="today"><dt>Made today</dt><dd>${o.solar_today} kWh</dd><dt>House used today</dt><dd>${o.home_today} kWh</dd><dt>Bought from the grid</dt><dd>${o.import_today} kWh</dd><dt>Sold to the grid</dt><dd>${o.export_today} kWh</dd></dl><p>${o.live ? 'Live from the Envoy' : 'The Envoy is not answering, so these are from'} ${time(o.at * 1000)}</p>`;
    },
    more() {
      const o = at('sensor.home_solar_feed'), c = H(), k = c.sum; if (!k) return '';
      const p = o.panels || [], best = o.panel_best || [], tom = c.fc.tomorrow.reduce((a, b) => a + b, 0), top = Math.max(...c.fc.tomorrow), sun = c.fc.tomorrow.map((v, i) => v > top * .75 ? i : -1).filter(i => i >= 0);
      const T = X().today || {}; return signs([['panel', o.solar > 30, (o.solar / 1000).toFixed(1), 'kW solar'], ['tool', X().eff && X().eff.rows.solar.month < 95, X().eff ? X().eff.rows.solar.month : null, '% panels'], ['battery', Math.abs(o.battery_flow) >= 60, o.battery, '% battery'], ['plug', o.grid > 60, (Math.max(0, o.grid) / 1000).toFixed(1), 'kW buying'], ['coin', o.grid < -60, (Math.max(0, -o.grid) / 1000).toFixed(1), 'kW selling'], ['leaf', T.free >= 50, T.free == null ? null : Math.round(T.free), '% free today'], ['bolt', peakNow(), ((peakNow() ? c.rates.peak : c.rates.off) * 100).toFixed(0), 'c a kWh'], ['sun', tom >= 30, Math.round(tom), 'kWh tomorrow'], ['night', true, X().base ? X().base.w : null, 'W always on'], ['warn', o.grid_on === false, o.grid_on === false ? 'Out' : 'On', 'Grid']]) + powerSplit() + measures(['solar', 'home', 'buy', 'sell']) + houseFacts(o) + `<h2 class="cap">Worked out for you</h2>${facts([['Battery', batteryWhen(o)], ['Tomorrow should make', `${tom.toFixed(0)} kWh, give or take ${Math.round(c.fc.miss)}`], ['Best time to run things tomorrow', sun.length ? `${hourOf(sun[0])} to ${hourOf(sun[sun.length - 1] + 1)}` : 'No strong sun'], ['Our own power, last 30 days', k.own + '% of what we used'], ['Best day ever', `${k.best} kWh, ${day(k.best_on + 'T12:00', { day: 'numeric', month: 'long', year: 'numeric' })}`], ['Made since April 2024', k.made.toLocaleString() + ' kWh']])}
        ${batterySet()}<h2 class="cap">Every panel, last report</h2><div class="panels">${p.map((w, i) => `<div><i style="height:${Math.round(100 * w / (best[i] || 360))}%"></i><b>${w}</b></div>`).join('')}</div><p>${p.some(w => w > 0) ? 'Watts now. A full bar is the best that panel has ever done.' : 'All asleep until sunrise.'}</p>
        <h2 class="cap">Equipment</h2>${facts([['Grid', o.grid_on === false ? 'Power is out' : 'Connected'], ['Kept in the battery for blackouts', o.reserve + '%']].concat((o.batteries || []).map((b, i) => ['Battery ' + (i + 1), `${b.full}% full, ${b.temp}°${b.ok ? '' : ', not answering'}`]), [['Panels', p.length + ' on the roof']]))}`;
    }
  },
  water: {
    title: 'Hot water',
    tile() { const k = hotWater(), lo = tankLow(); return !k || !known(st(k)) ? waitTile('Hot water', k ? 'Not answering' : 'Emerald to be connected') : name('Hot water', bar([['bolt', st(k) === 'performance', 'Boost'], ['leaf', hwToday() && hwToday().f > hwToday().k / 2, 'Mostly free today'], ['tool', at('sensor.hot_water_details').fault, 'Fault on record']])) + temp(at(k).current_temperature) + tankSpark() + `<div class="sub">${st(k) === 'off' ? '<b>Switched off</b><br>' : at(k).current_temperature <= at(k).temperature - 3 && !at(k).is_heating ? '<b>Not heating</b><br>' : at(k).is_heating ? 'Heating now<br>' : lo ? `Low ${lo.c}° ${time(lo.t)}<br>` : ''}${hwToday() ? `${money(hwToday().c)} today` : HW[st(k)] || esc(st(k))}</div>`; },
    page() { const k = hotWater(); if (!k) return waitPage('The Emerald hot water system is not connected to Home Assistant yet.', 'Once it is added there with your Emerald login, the tank temperature and mode show up here.'); if (!known(st(k))) return waitPage('The tank is not answering.', 'Emerald is not replying. It carries on in the mode it was last in, and the numbers come back by themselves.'); const a = at(k), B = 'automation.hot_water_auto_boost', on = st(B) === 'on'; return `<div class="hero">${temp(a.current_temperature)}<p>In the tank<br>Set to ${a.temperature}°</p>${waterSigns()}</div>${known(st(B)) ? `<div class="line"><h2>Automatic heating<br><small>Boost on spare sun and after showers. Normal mode otherwise</small></h2><button class="btn" data-do="automation.${on ? 'turn_off' : 'turn_on'}" data-id="${B}" aria-pressed="${on}">${on ? 'On' : 'Off'}</button></div>${control('input_boolean.hot_water_sun_70', 'Store spare sun up to 70°<br><small>Tops the tank up when there is sun to spare</small>', null, 'heat the tank to 70 degrees on spare sun')}` : ''}<div class="seg">${(a.operation_list || []).map(m => `<button class="btn" data-do="water_heater.set_operation_mode" data-id="${k}" data-v='{"operation_mode":"${esc(m)}"}' aria-pressed="${a.operation_mode === m || st(k) === m}">${HW[m] || esc(m)}</button>`).join('')}</div>`; },
    more() {
      const d = at('sensor.hot_water_details'), c = H(), k = c.sum, w = d.week || {}, wk = Object.keys(w).sort(), M = d.months || {}, y = c.y; if (!k) return '';
      const mine = yy => MONTHS.map((m, i) => { const v = M[`${yy}-${('0' + (i + 1)).slice(-2)}`]; return v == null ? null : v; }), exp = MONTHS.map((m, i) => { const e = (c.hw || {})[`${y}-${('0' + (i + 1)).slice(-2)}`]; return e == null ? null : e * new Date(y, i + 1, 0).getDate(); });
      const t = w[wk[wk.length - 1]] || 0, mon = new Date().getMonth(), full = mine(y)[mon - 1], ex = exp[mon - 1], over = full && ex ? Math.round(100 * (full / ex - 1)) : null;
      return tankChart() + waterCost() + `<h2 class="cap">Power used by hot water</h2>` + chart({ id: 'hw', label: 'Hot water power by month', n: 12, every: 1, h: 280, unit: 'kWh', x: i => MONTHS[i], series: [{ name: '' + (y - 1), kind: 'bar', wide: 1, color: SHADOW2, v: mine(y - 1) }, { name: '' + y, kind: 'bar', color: INK, v: mine(y) }, { name: 'Expected for the weather', kind: 'dash', color: BLUE, v: exp }] })
        + facts([over == null ? null : ['Last month against the weather', over > 0 ? over + '% more than expected' : -over + '% less than expected'], ['Fault on record', d.fault ? `${esc(d.fault)}, ${day(String(d.fault_at).slice(0, 10) + 'T02:00:00Z', { day: 'numeric', month: 'long', year: 'numeric' })}` : 'None'], ['Unit', 'Emerald 270 litre, 1.6 kW backup heater'], ['Wi-Fi and software', `${d.signal || ''}, ${d.firmware || ''}${d.update_ready ? ', update ready' : ''}`]]);
    }
  },
  music: {
    title: 'Music and TV',
    tile() { const p = players().filter(k => st(k) === 'playing')[0]; const vol = p && at(p).volume_level; return name('Music and TV', bar([['note', p, 'Playing']])) + (p && vol != null ? `<div>${lcd(Math.round(vol * 100), 2)}${matrix(Array.from({ length: 24 }, (_, i) => i < Math.round(vol * 24) ? [[1, 0]] : []), 3)}</div>` : '') + `<div class="sub">${p ? `<span class="one">${esc(at(p).media_title || 'Playing')}</span>${roomName(p)}` : players().length ? 'Nothing playing' : 'No players found'}</div>`; },
    page() { const ps = players(); return ps.length ? ps.map(playerRow).join('') : waitPage('No speakers or TVs found.', ''); }
  },
  sites: {
    title: 'Websites',
    top(x) {
      const t = x.top; if (!t) return ''; let land = c => c; try { const d = new Intl.DisplayNames(['en'], { type: 'region' }); land = c => d.of(c) || c; } catch (e) { /* old browser: keep the code */ }
      const list = (h, a, f) => { if (!a || !a.length) return ''; const hi = Math.max(...a.map(r => r[1])); return `<div><h3>${h}</h3>${a.map(r => `<div class="top"><i style="width:${Math.max(2, r[1] / hi * 100)}%"></i><span>${esc(String(f ? f(r[0]) : r[0]))}</span><b>${r[1]}</b></div>`).join('')}</div>`; };
      return `<div class="tops">${list('Where they came from', t.src)}${list('Countries', t.land, land)}${list('Top pages', t.page)}${list('What they did', t.did)}</div>`;
    },
    tile() {
      const a = X().sites || []; if (!a.length) return waitTile('Websites', 'Waiting for the first check'); const down = a.filter(x => x.ok === false).length;
      return name('Websites', down ? `${down} down` : 'All up') + `<div class="sites">${a.map(x => `<div class="${x.ok === false ? 'is-down' : ''}">${sign(x.ok === false ? 'down' : 'up', x.ok != null, x.ok === false ? 'Down' : 'Up')}<b>${x.n}</b>${lcd(x.v == null ? '--' : x.v)}<small>${x.p == null ? '' : x.p + (x.p === 1 ? ' page' : ' pages')}<br>${x.ok === false ? 'Error ' + x.code : x.ms + ' ms'}</small></div>`).join('')}</div>`;
    },
    page() {
      const a = X().sites || []; if (!a.length) return waitPage('Waiting for the first check.', 'Sites are checked from outside the house every 15 minutes.');
      return a.map(x => `<div class="site">${sign(x.ok === false ? 'down' : 'up', x.ok != null, '')}<div><h2>${x.n} <small>${x.h}, ${x.ok === false ? `down, error ${x.code}` : 'up'}</small></h2>${cells([['On it now', x.on], ['Visitors today', x.v], ['Pages today', x.p], ['Visitors, 7 days', x.wv], ['Pages, 7 days', x.wp], ['Australians, 7 days', x.au], ['Left after one page', x.one, '%'], ['Average visit', x.mins == null ? null : x.mins.toFixed(1), 'min'], ['Speed', x.ms, 'ms'], ['Page size', x.kb, 'KB'], ['Up', x.up == null ? null : x.up === 100 ? 100 : x.up.toFixed(1), '%'], ['Certificate', x.cert, 'days'], ['Domain name', x.dom, 'days']], 'tiny')}${x.days ? `<div class="paper">${spark(x.days.reduce((o, v) => o.concat(v, v, v), []), null, 6, { lo: 0, min: 6 })}<div class="ends"><span>Visitors each day, 2 weeks ago</span><span>Today</span></div></div>` : ''}${this.top(x)}</div></div>`).join('') + '<p>The lists cover the last 7 days. Visitors from Singapore and other far places are often robots, so the Australian count is the better guide.</p><p>Visitor counting for Speedpaint, Solar Storm, owner Hackney and Stellar Harbor began on 19 December 2026.</p>';
    }
  },
  sky: {
    title: 'Sky tonight',
    tile() {
      const k = SKYS(), t = tonight(), a = NEAR().aurora || {}, m = (k.meteors || [])[0], up = (k.planets || []).filter(p => p.mag < 3 && place(p.ra, p.dec)[0] > 5); if (!k.planets) return waitTile('Sky', 'Waiting for the first look');
      return name('Sky', k.cloud == null ? '' : k.cloud < 30 ? 'Clear' : k.cloud < 70 ? 'Some cloud' : 'Cloudy') + `<div class="skyrow">${skyChart(0)}<div class="col">${sign('star', up.length, up.length + ' bright planets up')}${sign('craft', t, 'Space station tonight')}${sign('meteor', m && Math.abs(m.t * 1000 - Date.now()) < 3 * 864e5, 'Meteor shower')}${sign('aurora', a.peak >= 7, 'Aurora chance')}</div></div>`;
    },
    page() { const k = SKYS(); if (!k.planets) return waitPage('Waiting for the first look at the sky.', 'It is worked out every 15 minutes.'); const at8 = view.sky || 0; return `<div class="skypage"><div>${skyChart(1, at8)}<div class="seg">${[0, 1, 2, 3, 4, 6, 8].map(h => `<button class="btn" data-view="sky" data-to="${h}" aria-pressed="${+at8 === h}">${h ? time(Date.now() + h * 36e5).replace(/:\d\d/, '') : 'Now'}</button>`).join('')}</div></div><div>${skyNow()}</div></div>`; },
    more: skyMore
  },
  /* Efficiency (owner, 25 Dec). It uses the spot held for a second camera. Numbers from solar/efficiency.py, once an hour. 100 = how this house normally did before 20 Dec 2026. */
  /* Camera 3: the smart doorbell, once there is one (owner, 26 Dec 2026). Shown as Front door. */
  cam3: { title: 'Front door', empty: true, tile: () => name('Front door') + '<div class="sub">Camera coming soon</div>', page: () => waitPage('This spot is held for the front door camera.', 'The picture shows here once the doorbell is in.') },
  /* Power cost and efficiency share one tile and one page (owner, 26 Dec 2026). */
  eff: {
    title: 'Power cost and efficiency',
    now: r => r ? (r.week != null ? r.week : r.month) : null,
    tile() {
      const k = H().sum, e = X().eff; if (!k || !e || !known(st('sensor.grid_power'))) return waitTile('Power cost', 'Waiting for the numbers'); const c = centsNow(at('sensor.home_solar_feed')), r = e.rows, v = this.now(r.house), n = x => x == null ? '--' : x;
      return name('Power cost', bar([['bolt', peakNow(), 'Peak price'], ['coin', c < 0, 'Earning']])) + `<div class="speeds"><div><small>Cents an hour</small>${lcd(Math.abs(c), 2)}</div><div><small>Efficiency</small>${lcd(n(v))}</div></div>${spark(H().day.cost.now, H().day.cost.m, 4, { lo: 0 })}<div class="sub">${c < 0 ? 'Earning, ' : ''}${money(k.cost_today)} today<br>Solar ${n(r.solar.week)}, water ${n(r.water.week)}</div>`;
    },
    page() { return TILES.cost.page(); },
    rating() {
      const e = X().eff; if (!e) return ''; const r = e.rows, a = e.air, n = this.now;
      const vs = (x, y, t) => x == null || y == null ? '' : x === y ? `Same as ${t}` : `${Math.abs(x - y)} ${x > y ? 'better' : 'worse'} than ${t}`, air = (m, t) => a[m].week == null ? null : [t, a[m].week.toFixed(1), 'kWh', a[m].prev == null ? 'for each degree held for a day' : `was ${a[m].prev.toFixed(1)} the week before`];
      return `<div class="hero">${lcd(n(r.house) == null ? '--' : n(r.house))}<p>Whole house, last 7 days.<br>100 is normal for this weather since the aircon replaced gas in May, up to 20 December.<br>${vs(r.house.week, r.house.prev, 'the week before')}</p></div>`
        + cells([['Hot water', r.water.week, '', vs(r.water.week, r.water.last, 'this month last year')], ['Solar panels', r.solar.week, '', vs(r.solar.week, r.solar.prev, 'the week before')], ['Battery', r.battery.month, '%', 'of what goes in comes back'], ['Own power', r.own.week, '%', vs(r.own.week, r.own.prev, 'the week before')], air('heat', 'Aircon heating'), air('cool', 'Aircon cooling')]);
    },
    /* One small picture for each system: bars on a shared scale, what it means, and what to do about it. */
    glance(e) {
      const n = e.now, r = e.rows, c = H().rates || {}, card = (t, u, rows, says, todo) => { const a = rows.filter(x => x[1] != null); if (a.length < 2) return ''; const hi = Math.max(...a.map(x => x[1])) || 1; return `<div><h3>${t}, ${u}</h3>${a.map(x => `<div class="top"><i style="width:${Math.max(2, x[1] / hi * 100)}%"></i><span>${x[0]}</span><b>${x[1]}</b></div>`).join('')}<p>${says}${todo ? `<br><b>${todo}</b>` : ''}</p></div>`; };
      const pc = (a, b) => Math.round(100 * (a / b - 1)), over = (a, b, t) => a == null || b == null ? '' : Math.abs(pc(a, b)) < 3 ? `About the same as ${t}.` : `${Math.abs(pc(a, b))}% ${a > b ? 'more' : 'less'} than ${t}.`, L = ['This week', 'Week before', 'Same week last year'], cd = e.days.filter(x => x.d > e.new && x.comfort != null).slice(-4);
      return `<h2 class="cap">At a glance</h2><div class="tops">`
        + card('Solar panels', 'kWh a day', [['This week', n.made[0]], ['With panels at full strength', n.made[3]], ['Best days, last month', n.clear[0]], ['Best days, a year ago', n.clear[1]]], `Panels are ${r.solar.month == null ? 'not rated yet' : r.solar.month >= 100 ? 'at full strength' : `${100 - r.solar.month}% down on other years, mornings and afternoons`}.${n.cap && n.cap[0] > .2 ? ` Held back about ${n.cap[0]} hours a day by the 5 kW selling limit.` : ''}`, r.solar.month < 93 ? 'Worth a clean. Then watch this number for a week.' : n.cap && n.cap[0] > .5 ? 'Power used while selling 5 kW is free.' : '')
        + card('Hot water', 'kWh a day', [['This week', n.water[0]], ['This month last year', n.water[2]], ['Normal for this weather', n.water[3]]], over(n.water[0], n.water[2], 'this month last year'), n.water[0] > 1.3 * n.water[2] ? 'Boost is costly. Keep it for spare sun and a nearly cold tank.' : '')
        + card('Whole house', 'kWh a day', [['This week', n.use[0]], ['Week before', n.use[1]], ['Normal for this weather', n.use[3]]], over(n.use[0], n.use[3], 'normal for the weather') + ' Only days with similar weather on record count.')
        + card('Bought at peak price', 'kWh a day', L.map((t, i) => [t, n.peak[i]]), n.peak[0] == null ? '' : `About ${money(n.peak[0] * c.peak)} a day, 3 pm to 9 pm.`, n.peak[0] > 3 ? 'The battery ran out before 9 pm on some days. Cool or heat the house before 3 pm.' : '')
        + card('Bought and sold', 'kWh a day', [['Sold this week', n.sold[0]], ['Bought this week', n.bought[0]], ['Sold, same week last year', n.sold[2]], ['Bought, same week last year', n.bought[2]]], `Sold for ${(c.sell * 100).toFixed(1)}c, bought back for ${(c.off * 100).toFixed(0)}c or more.`, n.sold[0] > 8 ? 'Run washing, dryer and dishwasher while the sun is selling.' : '')
        + card('Battery', '% that comes back', [['Last 30 days', r.battery.month], ['30 days before', r.battery.prev], ['A year ago', r.battery.last]], r.battery.month == null || r.battery.last == null ? '' : r.battery.month >= r.battery.last ? 'Holding up against last year.' : 'Worse than last year.')
        + card('Aircon comfort', '% of time on target', cd.map(x => [day(x.d + 'T02:00:00Z', { weekday: 'long' }), x.comfort]), 'Rooms within half a degree of what was asked.')
        + card('Own power', '% not bought', [['This week', r.own.week], ['Week before', r.own.prev], ['A year ago', r.own.last]], 'The rest came from the grid, mostly overnight.') + `</div>`;
    },
    more() {
      const paid = TILES.cost.more(), e = X().eff; if (!e) return paid; const r = e.rows, M = e.months, D = e.daily.d, s = v => v == null ? '--' : v, mon = i => MONTHS[+M.m[i].slice(5) - 1], full = i => mon(i) + ' ' + M.m[i].slice(0, 4), dd = d => day(d + 'T02:00:00Z', { day: 'numeric', month: 'short' }), P = v => v == null ? '--' : v + '%';
      const line = (id, label, ser, unit) => chart({ id, label, n: M.m.length, every: 3, h: 260, from: 0, unit, x: mon, full, series: ser }), hundred = n => ({ name: 'Normal', kind: 'dash', color: SHADOW1, v: Array(n).fill(100) });
      const ok = [], no = [], put = (v, w, t) => { if (v != null) (v >= 95 ? ok : v < 90 ? no : []).push(`${w}: ${t(v)}`); };
      put(r.house.week, 'Whole house', v => v >= 100 ? 'using no more than normal for the weather' : `using ${Math.round(1e4 / v - 100)}% more than normal for the weather`);
      put(r.water.week, 'Hot water', v => v >= 100 ? 'using no more than the weather calls for' : `using ${Math.round(1e4 / v - 100)}% more than the weather calls for`);
      put(r.solar.month, 'Solar panels', v => v >= 100 ? 'making what they should for the sunshine' : `${100 - v}% down on other years for the same sunshine`);
      if (r.battery.month != null && r.battery.last != null) (r.battery.month >= r.battery.last ? ok : no).push(`Battery: ${r.battery.month}% of what goes in comes back, ${r.battery.last}% this time last year`);
      const last = e.days.filter(x => x.d > e.new && x.d <= D[D.length - 1] && x.comfort != null).slice(-1)[0]; if (last) (last.comfort >= 85 ? ok : no).push(`Aircon comfort: rooms within half a degree ${last.comfort}% of the time on ${dd(last.d)}`);
      const A = e.days.filter(x => x.kwh && x.d > e.new), rate = (m, d) => { const f = e.air[m].days.filter(x => x[0] === d)[0]; return f ? f[1] : null; };
      return paid + '<h2 class="cap">Efficiency</h2>' + this.rating() + this.glance(e) + `<div class="tops"><div><h3>Working</h3>${ok.map(x => `<p>${x}</p>`).join('') || '<p>Nothing is at its normal level yet.</p>'}</div><div><h3>Not working yet</h3>${no.map(x => `<p>${x}</p>`).join('') || '<p>Nothing stands out.</p>'}</div></div>`
        + `<h2 class="cap">Compared</h2>${table(['', 'Last 7 days', 'Week before', 'Last 30 days', 'Same time last year', 'Month before the change'], [['Whole house', s(r.house.week), s(r.house.prev), s(r.house.month), s(r.house.last), s(r.house.before)], ['Hot water', s(r.water.week), '--', '--', s(r.water.last), s(r.water.before)], ['Solar panels', s(r.solar.week), s(r.solar.prev), s(r.solar.month), s(r.solar.last), s(r.solar.before)], ['Own power', P(r.own.week), P(r.own.prev), P(r.own.month), P(r.own.last), P(r.own.before)], ['Battery', '--', '--', P(r.battery.month), P(r.battery.last), P(r.battery.before)]])}`
        + `<h2 class="cap">Whole house, day by day</h2>${chart({ id: 'effd', label: 'Whole house rating by day', n: D.length, every: 7, h: 260, from: 0, x: i => dd(D[i]), series: [{ name: 'Whole house', kind: 'line', color: INK, v: e.daily.house }, hundred(D.length)], bands: e.changes.map(c => D.indexOf(c.d)).filter((i, k, l) => i >= 0 && l.indexOf(i) === k).map(i => [i, i]), band: 'A change we made' })}<p>Higher is better. Gaps are power cuts, or days with no similar weather on record to compare against.</p>`
        + `<h2 class="cap">What each change did</h2>${table(['When', 'Change', 'Before', 'After'], e.changes.map(c => [dd(c.d), c.what, s(c.before), c.after == null ? (c.ready > new Date().toISOString().slice(0, 10) ? 'From ' + dd(c.ready) : '--') : c.after]))}<p>The week either side. Heating shows kWh for each degree held, so lower is better there. Changes made close together can't be told apart.</p>`
        + `<h2 class="cap">Aircon, day by day</h2>${table(['', 'kWh', 'For each degree', 'Starts', 'Comfort', 'Inside', 'Outside'], A.slice(-14).reverse().map(x => [dd(x.d), (x.kwh.heat + x.kwh.cool).toFixed(1), s(x.mins.heat >= x.mins.cool ? rate('heat', x.d) : rate('cool', x.d)), x.starts, P(x.comfort), s(x.inside) + '°', s(x.out) + '°']))}<p>The aircon has no meter, so this is worked out from house power and is roughest on days it hardly stops. Comfort is the time rooms were within half a degree of what was asked.</p>`
        + `<h2 class="cap">Whole house by month</h2>${line('effh', 'Whole house rating by month', [{ name: 'Whole house', kind: 'line', color: INK, v: M.house }, hundred(M.m.length)])}<p>Before and after May 2026 are each scored against themselves, because the aircon replaced gas heating then.</p>`
        + `<h2 class="cap">Hot water and solar by month</h2>${line('effw', 'Hot water and solar rating by month', [{ name: 'Hot water', kind: 'line', color: INK, v: M.water }, { name: 'Solar panels', kind: 'line', color: BLUE, v: M.solar }, hundred(M.m.length)])}`
        + `<h2 class="cap">Battery and own power by month</h2>${line('effb', 'Battery and own power by month', [{ name: 'Battery, comes back out', kind: 'line', color: INK, v: M.battery }, { name: 'Own power, not bought', kind: 'line', color: BLUE, v: M.own }], '%')}<p>The house was warmer or cooler than it used to be on some of these days, and nobody recorded room temperatures before 18 December. So a low house rating can be comfort, not waste.</p>`;
    }
  },
  net: {
    title: 'Wi-Fi and internet',
    word: { ok: 'Online', 'router down': 'Router down', 'no internet': 'No internet', 'lookups failing': 'DNS down' },
    /* history as evenly spaced columns, newest on the right; a gap stays a gap */
    past(name, cols, mins) {
      const a = at('sensor.router_history'), i = (a.cols || []).indexOf(name), out = Array(cols).fill(null), n = Array(cols).fill(0);
      (a.rows || []).forEach(r => { const x = cols - 1 - Math.floor((Date.now() / 1000 - r[0]) / 60 / mins); if (x >= 0 && x < cols && r[i] != null) { out[x] = (out[x] || 0) + r[i]; n[x]++; } });
      return out.map((v, x) => n[x] ? v / n[x] : null);
    },
    tile() {
      const o = at('sensor.router'), k = st('sensor.router'); if (!known(k)) return waitTile('Wi-Fi', 'Waiting for the router');
      const whole = v => v == null ? '--' : v >= 10 ? Math.round(v) : v, big = (n, v) => `<div><small>${n}</small>${lcd(whole(v))}</div>`, mini = (n, v, u) => `<div><small>${n}</small><b>${v == null ? '--' : v}<i>${u || ''}</i></b></div>`;
      return name('Wi-Fi', bar([['up', k === 'ok', 'Internet'], ['leaf', (o.adguard || {}).on, 'Ad blocking'], ['warn', k !== 'ok', 'Problem']])) + `<div class="speeds">${big('Down Mb/s', o.down)}${big('Up Mb/s', o.up)}</div>${k !== 'ok' ? `<div class="sub"><b>${this.word[k] || ''}</b></div>` : spark(this.past('down', 48, 5), null, 5, { lo: 0, min: 2 })}<div class="net">${mini('Ping', o.ping == null ? null : Math.round(o.ping), 'ms')}${mini('DNS', o.dns_ms, 'ms')}${mini('Online', o.devices)}${mini('RAM', o.mem_free == null ? null : Math.round(100 * (1 - o.mem_free / o.mem_total)), '%')}</div>`;
    },
    page() {
      const o = at('sensor.router'), k = st('sensor.router'); if (!known(k)) return waitPage('Waiting for the router.', 'It is read every 15 seconds.');
      const g = o.adguard || {}, w = o.wan || {}, i = o.info || {}, up = o.uptime || 0, big = v => v == null ? null : v.toLocaleString('en-AU'), gb = v => !v ? '' : v > 1e9 ? (v / 1e9).toFixed(1) + ' GB' : Math.round(v / 1e6) + ' MB', dns = o.dhcp || [], L = at('sensor.router_devices').list || [];
      const line = (t, n, u, opt) => { const v = this.past(n, 96, 15), y = v.filter(x => x != null), f = x => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10) + u; return y.length < 2 ? `<div><h3>${t}</h3><p>Fills in from now on</p></div>` : `<div><h3>${t} <b>${f(y[y.length - 1])}</b></h3>${spark(v, null, 8, opt)}<div class="ends"><span>Low ${f(Math.min(...y))}</span><span>High ${f(Math.max(...y))}</span></div></div>`; };
      const hrs = g.hours || [], top = Math.max(1, ...(hrs[0] || [])), stack = hrs[0] ? `<div class="paper"><h3>Lookups each hour, last day</h3>${matrix(hrs[0].map((q, x) => [[(hrs[1][x] || 0) / top, 0], [Math.max(0, q - (hrs[1][x] || 0)) / top, 2]]).reduce((l, c) => l.concat([c, c, c]), []), 10)}<div class="ends"><span>Dark: blocked. Light: allowed</span><span>Busiest hour ${big(top)}</span></div></div>` : '';
      const who = ip => (L.filter(d => d.ip === ip && d.n && d.n !== 'TP-Link extender')[0] || {}).n || ip, when = t => { const d = new Date(t * 1000); return `${day(d)} ${time(d)}`; };
      return signs([['up', o.ping != null, this.word[k], 'Internet'], ['drop', o.dns_ms != null, o.dns_ms != null ? 'Working' : 'Failing', 'DNS'], ['leaf', g.on, g.on ? 'On' : 'Off', 'Ad blocking'], ['date', dns.length === 1, dns.length === 1 ? 'Clean' : dns.length ? dns.length + ' servers' : 'Unknown', 'DHCP']])
        + queueTile() + block('Internet', [['Down now', o.down, 'Mb/s'], ['Up now', o.up, 'Mb/s'], ['Ping', o.ping == null ? null : Math.round(o.ping), 'ms'], ['Lookup time', o.dns_ms, 'ms'], ['Our address', (w.ip || '').split('/')[0] || null], ['Provider gateway', w.gateway], ['Provider DNS', (w.dns || []).join(', ') || null]], 'tiny wide')
        + `<h2 class="cap">Trends, last 24 hours</h2><div class="tops trends">${line('Download', 'down', ' Mb/s', { lo: 0, min: 5 })}${line('Upload', 'up', ' Mb/s', { lo: 0, min: 2 })}${line('Ping', 'ping', ' ms', { lo: 0, min: 20 })}${line('Lookup time', 'dns', ' ms', { lo: 0, min: 20 })}${line('Lookups answered', 'ok', '%', { lo: 0, hi: 100 })}${line('Free memory', 'mem', ' MB', { lo: 0, hi: 1000 })}${line('Devices', 'devices', '', { lo: 0, min: 10 })}${line('Processor load', 'load', '', { lo: 0, min: 4 })}${line('Temperature', 'temp', '\u00b0', { lo: 30, min: 40 })}</div>`
        + (L.some(d => d.on && d.got) ? `<h2 class="cap">Who uses the most, since each joined</h2>${share((() => { const u = L.filter(d => d.on).map(d => [esc(d.n || d.ip), d.got + d.sent]).sort((x, y) => y[1] - x[1]); return u.slice(0, 3).concat([['Everyone else', u.slice(3).reduce((q, d) => q + d[1], 0)]]); })())}` : '')
        + block('Router', [['Free memory', o.mem_free, 'MB'], ['Processor load', o.load && o.load[0].toFixed(1)], ['Temperature', o.cpu_temp == null ? null : o.cpu_temp + '°'], ['Running for', up > 172800 ? Math.floor(up / 86400) : up > 7200 ? Math.floor(up / 3600) : Math.floor(up / 60), up > 172800 ? 'days' : up > 7200 ? 'hours' : 'min'], ['Storage free', o.flash_free, 'GB'], ['Model', i.model && i.model.toUpperCase()], ['Firmware', i.firmware_version]], 'tiny wide')
        + `<h2 class="cap">Wi-Fi networks</h2>${table(['Name', 'Band', 'Channel', 'For', 'Security', ''], (o.wifi || []).map(x => [x.name, x.band === '5G' ? '5 GHz' : '2.4 GHz', x.channel, x.kind, x.security.toUpperCase(), x.on ? 'On' : 'Off']))}`
        + `<h2 class="cap">Devices: ${o.devices == null ? '' : `${o.devices} connected, ${o.known} known`}</h2>${o.by_band ? cells(Object.keys(o.by_band).map(b => [b, o.by_band[b]]), 'tiny') : ''}${table(['Device', 'Address', 'Joined by', 'Down Mb/s', 'Up Mb/s', 'Received', 'Sent', 'Since', 'Hardware address'], L.filter(d => d.on).map(d => [d.n || 'No name', d.ip, d.band, d.down, d.up, gb(d.got), gb(d.sent), d.since ? when(d.since) : '', d.mac]))}`
        + `<h2 class="cap">Known but not connected</h2>${table(['Device', 'Address', 'Joined by', 'Hardware address'], L.filter(d => !d.on).map(d => [d.n || 'No name', d.ip, d.band, d.mac]))}`
        + block('Ad blocking (AdGuard), last day', [['Lookups', big(g.asked)], ['Blocked', big(g.blocked)], ['Share blocked', g.asked ? Math.round(100 * g.blocked / g.asked) : null, '%'], ['Average answer', g.ms, 'ms'], ['Blocking rules', big(g.rules)]], 'tiny wide') + stack
        + `<div class="tops">${[['Most blocked', g.top, x => x], ['Busiest devices', g.who, who]].map(([h, a, f]) => a && a.length ? `<div><h3>${h}</h3>${a.map(r => `<div class="top"><i style="width:${Math.max(2, r[1] / a[0][1] * 100)}%"></i><span>${esc(f(r[0]))}</span><b>${r[1]}</b></div>`).join('')}</div>` : '').join('')}</div>`
        + table(['Block list', 'Rules'], (g.lists || []).map(x => [x[0], big(x[1])])) + `<p>Lookups go to ${esc((g.servers || []).join(', '))}. Backup: ${esc((g.backup || []).join(', '))}.</p>`
        + `<h2 class="cap">Addresses (DHCP) and open doors</h2>${table(['Handed out by', 'Gateway', 'DNS given to devices', 'Lasts'], dns.map(x => [x.server, x.gateway.join(', '), x.dns.join(', '), x.hours + ' hours']))}${table(['Let in from outside', 'Port', 'Goes to'], (o.forwards || []).map(x => [x[0], x[1], who(x[2])]))}`
        + `<p>On: ${Object.keys(o.services || {}).filter(x => o.services[x]).join(', ') || 'nothing extra'}. Off: ${Object.keys(o.services || {}).filter(x => !o.services[x]).join(', ')}.</p>`
        + `<h2 class="cap">Watchdog</h2>${table(['When', 'What happened'], (o.events || []).slice().reverse().map(x => [when(x[0]), x[1]]))}<h2 class="cap">Router log</h2>${table(['Time', ''], (o.log || []))}<p>Read at ${esc(o.updated)}.${o.admin_error ? ' The router admin did not answer: ' + esc(o.admin_error) : ''}</p>`;
    }
  },
cost: {
    title: 'Power cost', hidden: true,   // shown inside the efficiency tile and page
    page() {
      const o = at('sensor.home_solar_feed'), c = H(), k = c.sum; if (!k || !known(st('sensor.grid_power'))) return waitPage('Waiting for the first numbers.', 'They arrive every 15 minutes.');
      const n = centsNow(o), pk = peakNow();
      const real = c.x && o.home > 0 ? Math.round((Math.max(0, o.grid) * (pk ? c.rates.peak : c.rates.off) + Math.max(0, -o.battery_flow) * c.x.batt.cost) / 10) : null, full = Math.round(o.home / 10 * (pk ? c.rates.peak : c.rates.off));
      return `<div class="gauge">${dial(o.grid / 1000, -8, 8, 'Power to and from the grid', ['Selling', 'Buying'])}<div><div class="row">${lcd(Math.abs(n), 2)}<span class="unit">cents an hour</span></div><p>${n < 0 ? 'Earning right now' : n ? 'Spending right now' : 'Costing nothing right now'}<br>${pk ? `Peak price, ${(c.rates.peak * 100).toFixed(1)}c, until 9 pm` : `Normal price, ${(c.rates.off * 100).toFixed(1)}c. Peak starts at 3 pm`}</p></div>${cells([['House without solar', full, 'c/h'], real == null ? null : ['Really costing', real, 'c/h', 'Battery power counted'], ['From sun and battery', Math.round(100 * Math.max(0, 1 - Math.max(0, o.grid) / Math.max(1, o.home))), '%'], ['Usual night', X().night ? Math.round(X().night * c.rates.off * 100) : null, 'c/h']], 'two')}</div>`;
    },
    more() {
      const c = H(), k = c.sum; if (!k) return '';
      return `<div class="flows three"><div>Today so far<div class="row"><span class="unit">$</span>${lcd(k.cost_today.toFixed(2))}</div><small>A usual day is ${money(k.cost_day)}</small></div><div>${c.mn} so far<div class="row"><span class="unit">$</span>${lcd(Math.round(k.cost_month))}</div><small>${c.lm} was ${money(k.cost_last)}</small></div><div>Heading for<div class="row"><span class="unit">$</span>${lcd(Math.round(k.bill))}</div><small>${c.mn} bill, give or take ${money(Math.round(k.cost_spread))}</small></div></div>` + costSplit() + measures(['cost']) + vicGrid()
        + `<p>Power bought, less power sold. The bill figure adds the ${money(c.rates.supply)} daily supply charge and takes off the $${c.rates.credit} monthly credit. It leaves out the solar instalment. Older months are shown at today's prices.</p>`;
    }
  }
};

/* One tile is lit: the camera when it sees someone, the aircon while it runs, otherwise the clock. */
function litTile() {
  const s = seeing(); if (s && s[0] !== 'motion') sawUntil = Date.now() + 60000;
  return Date.now() < sawUntil ? 'cam1' : known(st('climate.ac_0')) && st('climate.ac_0') !== 'off' ? 'air' : 'clock';
}
/* A person at the camera brings it up on this screen, waking the tablet if it is asleep. It stays while they do, and goes 30 seconds after they leave.
   Nobody is interrupted: if a page is already open on a lit screen, nothing happens. Touching the screen makes it yours. */
const PERSON = 'binary_sensor.front_camera_person', tablet = window.Tablet; let visit = 0, gone, wasPerson = true;   // visit: 1 opened the camera, 2 also woke the tablet
function visitor() {
  const on = st(PERSON) === 'on'; if (on === wasPerson) return; wasPerson = on; clearTimeout(gone);
  if (!on) { if (visit) gone = setTimeout(() => { const v = visit; visit = 0; if (window.pinned && v !== 2) return; if (open === 'cam1') history.back(); if (v === 2) tablet.sleep(); else if (tablet && tablet.rest) tablet.rest(); }, 30000); return; }
  if (visit || st('input_boolean.panel_shows_camera') !== 'on') return;
  const slept = !!tablet && tablet.asleep(); if (open && !slept) return;
  if (!slept && !document.hidden && Date.now() - touchedAt < 90000) return;      // someone is using the screen right now: don't pop the camera over them
  if (tablet) tablet.wake(); if (open !== 'cam1') { if (open) hide(); show('cam1'); } clearTimeout(idle); visit = slept ? 2 : 1;
  if (slept && !(cam.pc && /connected|completed/.test(cam.pc.iceConnectionState))) cam.start();
}
['pointerdown', 'touchstart', 'mousedown', 'keydown'].forEach(e => document.addEventListener(e, ev => { touchedAt = Date.now(); if (visit) { visit = 0; clearTimeout(gone); if (open === 'cam1' && !window.pinned) { ev.preventDefault(); ev.stopPropagation(); history.back(); swallow = Date.now() + 700; } else rest(); } }, true));   // owner 21 Dec: a tap after the camera popped up goes back to the wallboard
let touchedAt = 0, swallow = 0;
document.addEventListener('click', ev => { if (Date.now() < swallow) { ev.preventDefault(); ev.stopPropagation(); } }, true);   // the same tap must not also open a tile
const last = {};
function put(el, key, html) { if (last[key] !== html) { last[key] = html; el.innerHTML = html; } }
function draw() {
  const lit = litTile();
  for (const k in TILES) {
    const T = TILES[k]; if (T.hidden) continue; let el = $('.t-' + k);
    if (!el) {
      el = document.createElement('button'); el.className = 'tile t-' + k + (T.empty ? ' empty' : ''); el.dataset.open = k; $('#home').appendChild(el);
      if (T.keep) el.innerHTML = name(T.title) + '<div class="view"><p>Connecting to the camera</p></div>';
    }
    el.classList.toggle('lit', k === lit);
    if (T.keep) { const s = el.querySelector('.name span'), t = T.sub(); if (s.textContent !== t) s.textContent = t; } else put(el, k, T.tile());
  }
  if (open) {
    const b = $('#page'); if (b) put(b, 'page', TILES[open].page()); const m = $('#more'); if (m && TILES[open].more) put(m, 'more', TILES[open].more());
  }
}
const sightings = {};
function lookBack() {
  const list = SEEN.map(x => 'binary_sensor.front_camera_' + x[0]);
  send({ type: 'history/history_during_period', start_time: new Date(Date.now() - 864e5).toISOString(), entity_ids: list, minimal_response: true, no_attributes: true }).then(h => {
    list.forEach(id => { (h[id] || []).forEach(r => { if (r.s === 'on') sightings[id] = (r.lc || r.lu) * 1000; }); }); later();
  }).catch(() => {});
}
let dq; function later() { if (!dq) dq = setTimeout(() => { dq = 0; draw(); }, 250); }
setInterval(() => { if (Object.keys(S).length) draw(); }, 5000);

function show(k) {
  open = k; last.page = last.more = null; const d = $('#detail'), isCam = k === 'cam1';
  d.innerHTML = `<div class="head"><h1>${TILES[k].title}</h1>${isCam ? `<button class="btn" data-pincam>${window.pinned ? 'Pinned' : 'Pin'}</button><button class="btn" data-fullcam>Full screen</button>` : ''}${k === 'help' || k === 'settings' ? '' : `<button class="btn" data-help="${k}">Help</button>`}<button class="btn" data-close>Back</button></div><div class="body${isCam ? ' cam' : ''}">${isCam ? '<div class="view whole"></div>' : ''}<div id="page" class="${isCam ? 'side' : ''}"></div>${isCam ? '' : '<div id="more"></div>'}</div>`;
  d.hidden = false; if (isCam) cam.move(d.querySelector('.view')); draw(); history.pushState({ k }, ''); rest(); if (isCam) lookBack(); if (k === 'water') tankLook(); if (k === 'air') airLook(); if (k === 'clock') calendars();
}
/* A sighting opens in its own window: the camera page redraws every 20 seconds and used to wipe out the playing video (owner 23 Dec). */
function nameFace(id, now) {
  const m = document.createElement('dialog'); m.className = 'fg-view fg-name';
  m.innerHTML = `<form method="dialog"><h2>Who is this?</h2><p>New sightings of this face will show the name.</p><input maxlength="30" autocomplete="off" aria-label="Name" value="${esc(now || '')}"><div class="fg-foot"><button class="btn" type="button" data-shut>Cancel</button><button class="btn" type="submit" data-save>Save name</button></div></form>`;
  m.onclick = e => { if (e.target === m || e.target.closest('[data-shut]')) m.close(); }; m.onclose = () => m.remove();
  m.querySelector('form').onsubmit = () => { const v = m.querySelector('input').value.replace(/[^\p{L}\p{N}_' -]/gu, '').trim(); call('input_text', 'set_value', 'input_text.frigate_face_name', { value: id + '=' + v }); toast(v ? `Saved. ${v} shows up here within a minute.` : 'Name removed.'); };
  document.body.append(m); m.showModal(); m.querySelector('input').focus();
}
function sighting(d) {
  const ev = d.base + '/api/events/' + d.clip, m = document.createElement('dialog'); m.className = 'fg-view';
  const photo = note => { m.querySelector('.fg-media').innerHTML = `<img src="${esc(ev)}/snapshot.jpg" alt="Photo of this sighting">${note ? `<p>${note}</p>` : ''}`; };
  m.innerHTML = `<div class="fg-media"></div><div class="fg-foot"><b>${esc(d.name)}</b><button class="btn" data-shut>Close</button></div>`;
  if ('video' in d) {
    m.querySelector('.fg-media').innerHTML = `<video controls autoplay muted playsinline><source src="${esc(ev)}/clip.mp4" type="video/mp4"><source src="${esc(d.base)}/vod/event/${esc(d.clip)}/master.m3u8" type="application/vnd.apple.mpegurl"></video>`;
    m.querySelector('source:last-child').onerror = m.querySelector('video').onerror = () => photo('The video would not play here, so this is the photo.');
  } else photo('');
  m.onclick = e => { if (e.target === m || e.target.closest('[data-shut]')) m.close(); }; m.onclose = () => m.remove();
  document.body.append(m); m.showModal();
}
function hide() { document.querySelectorAll('.fg-view').forEach(m => m.close()); if (!open) return; const was = open; open = null; $('#detail').classList.remove('full-cam'); if (was === 'cam1') cam.move($('.t-cam1 .view')); $('#detail').hidden = true; const t = $('.t-' + was); if (t) t.focus({ preventScroll: true }); }
window.addEventListener('popstate', hide);
/* Any siren that sounds is gated: a warning, then a tap on "Sound it". Cancel or a tap outside does nothing. */
function askSiren(el) {
  const now = el.dataset.do === 'siren.turn_on', m = document.createElement('div'); m.className = 'gate';
  m.innerHTML = `<div class="gate-box"><h2>${now ? 'Sound the camera siren?' : 'Let the siren go off by itself?'}</h2><p>${now ? 'Are you sure? This makes a loud noise outside for 5 seconds.' : 'Are you sure? The siren is loud, and it will sound without asking each time this is triggered, including at night.'}</p><div class="gate-row"><button class="btn" data-gate-no>Cancel</button><button class="btn" data-gate-yes>${now ? 'Sound it' : 'Turn it on'}</button></div></div>`;
  document.body.appendChild(m);
  m.addEventListener('click', ev => {
    if (ev.target.closest('[data-gate-yes]')) { m.remove(); call(el.dataset.do.split('.')[0], el.dataset.do.split('.')[1], el.dataset.id, JSON.parse(el.dataset.v || '{}')); }
    else if (ev.target.closest('[data-gate-no]') || ev.target === m) m.remove();
  });
}
/* Pin: the wall stays on the screen it is showing, no return to the overview and no sleep. The native shell sets it too. */
window.pinned = false;
window.setPinned = function (v) { window.pinned = !!v; if (window.pinned) clearTimeout(idle); else rest(); const b = document.querySelector('[data-pincam]'); if (b) b.textContent = window.pinned ? 'Pinned' : 'Pin'; };
/* The wall goes back to the overview by itself. The camera stays up longer. */
let idle, sureOf = ''; function rest() { clearTimeout(idle); if (open && !window.pinned) idle = setTimeout(() => open && history.back(), open === 'cam1' ? 600000 : 120000); }
/* Press feedback: a tiny synthesized tick on every button press, fired on pointerdown so it lands with the touch, not after the server answers. */
let tickCtx; function tick() { try { tickCtx = tickCtx || new (window.AudioContext || window.webkitAudioContext)(); if (tickCtx.state === 'suspended') tickCtx.resume(); const n = Math.floor(tickCtx.sampleRate * 0.006), buf = tickCtx.createBuffer(1, n, tickCtx.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3); const src = tickCtx.createBufferSource(), f = tickCtx.createBiquadFilter(), g = tickCtx.createGain(); src.buffer = buf; f.type = 'bandpass'; f.frequency.value = 2400; f.Q.value = 1.2; g.gain.value = 0.035; src.connect(f).connect(g).connect(tickCtx.destination); src.start(); } catch (e) { /* no audio on this device: the press still works */ } }
document.addEventListener('pointerdown', e => { if (e.target.closest && e.target.closest('button')) tick(); }, { passive: true });
document.addEventListener('click', e => {
  rest();
  const pc = e.target.closest && e.target.closest('[data-pincam]'), fc = e.target.closest && e.target.closest('[data-fullcam]');
  if (pc) { window.setPinned(!window.pinned); if (window.WallPanel && WallPanel.pin) WallPanel.pin(!!window.pinned); return; }
  const sg = e.target.closest && e.target.closest('button[data-do$=".turn_on"][data-id*="siren"]');   // every control that sounds the siren, or arms a rule that will
  if (sg) { askSiren(sg); return; }
  if (fc) { const f = $('#detail').classList.toggle('full-cam'); fc.textContent = f ? 'Exit full screen' : 'Full screen'; return; }
  const ac = e.target.closest && e.target.closest('[data-actoggle]');
  if (ac) { /* the whole system: unit and all four rooms go off together, and come back on together (owner 20 Dec) */
    const on = st('climate.ac_0') === 'off' && !asleep();
    if (on && st('input_boolean.aircon_smart_control') === 'on' && known(st(AUTO))) call('input_boolean', 'turn_on', AUTO);      // Turn on = Context auto: the controller starts it by the house within 10 s
    else call('climate', 'set_hvac_mode', 'climate.ac_0', { hvac_mode: on ? startMode() : 'off' });
    ['shared_rooms', 'main_bedroom', 'bedroom_2', 'bedroom_3'].forEach(z => call('climate', 'set_hvac_mode', 'climate.' + z, { hvac_mode: on ? 'fan_only' : 'off' }));
    return; }
  const b = e.target.closest('button'); if (!b) return;
  if ('screenoff' in b.dataset) { if (window.WallPanel) WallPanel.sleep(); }
  if ('help' in b.dataset) { helpFrom = b.dataset.help; view.help = ''; show('help'); loadHelp(); }
  else if ('tablet' in b.dataset) WallPanel.settings();
  else if (b.dataset.look) { localStorage.setItem('look', b.dataset.look); location.reload(); }
  else if ('again' in b.dataset) location.reload();
  else if (b.dataset.open) show(b.dataset.open);
  else if ('close' in b.dataset) history.back();
  else if (b.dataset.view) { view[b.dataset.view] = b.dataset.to; draw(); if (b.dataset.view === 'help') $('#detail .body').scrollTop = 0; }
  else if (b.dataset.sure && sureOf !== b.dataset.id + b.dataset.do + b.dataset.v) { sureOf = b.dataset.id + b.dataset.do + b.dataset.v; setTimeout(() => { sureOf = ''; }, 4000); toast('Tap again to ' + b.dataset.sure + '.'); }
  else if (b.dataset.toggle) {
    const id = b.dataset.toggle, key = id + ':mode', base = cmd[key] && cmd[key].target != null ? cmd[key].target : shownMode(id);
    if (!base) return; roomMode(id, base === 'off' ? 'fan_only' : 'off');
  }
  else if (b.dataset.house) {
    const base = cmd.house && cmd.house.target != null ? cmd.house.target : Number(at('climate.ac_0').temperature), v = Math.round(base + Number(b.dataset.delta));
    ctlAsk('house', v, () => at('climate.ac_0').temperature, x => { call('climate', 'set_temperature', 'climate.ac_0', { temperature: x }); ROOMS().forEach(k => call('input_number', 'set_value', 'input_number.room_target_' + k.split('.')[1], { value: Math.max(16, Math.min(30, x)) })); }, 'Every room');   // owner 21 Dec: Set to is "select all", every room below follows it, then tweak rooms one by one
  }
  else if (b.dataset.delta) {
    const id = b.dataset.id, base = cmd[id] && cmd[id].target != null ? cmd[id].target : shownT(id), v = Math.round(base + Number(b.dataset.delta));
    ctlAsk(id, Math.max(16, Math.min(30, v)), () => at(id).temperature, x => call('input_number', 'set_value', 'input_number.room_target_' + id.split('.')[1], { value: x }), roomName(id));
    const u = st('climate.ac_0');      // owner 24 Dec: asking an off room for more warmth (or more cool, when cooling) turns it on, the same as pressing its button
    if (shownMode(id) === 'off' && u !== 'off' && known(u) && (Number(b.dataset.delta) > 0 || u === 'cool')) roomMode(id, 'fan_only');
  }
  else if (b.dataset.clip) sighting(b.dataset);
  else if (b.dataset.face) nameFace(b.dataset.face, b.dataset.now);
  else if (b.dataset.do) { if (b.dataset.sure) { sureOf = ''; $('#lost').hidden = true; } const s = b.dataset.do.split('.'); call(s[0], s[1], b.dataset.id, JSON.parse(b.dataset.v || '{}')); }
});

/* ---------- camera: live video, with stills every 2 seconds if video will not start ---------- */
const cam = {
  el: null, pc: null, timer: 0, check: 0,
  move(box) { if (!this.el || !box) return; const p = box.querySelector('p'); if (p) p.remove(); box.appendChild(this.el); if (this.el.play) this.el.play().catch(() => {}); },
  box() { return open === 'cam1' ? $('#detail .view') : $('.t-cam1 .view'); },
  swap(el) { if (this.el) this.el.remove(); this.el = el; this.move(this.box()); },
  lost(t) { if (this.el) { this.el.remove(); this.el = null; } const b = this.box(); if (b) { let p = b.querySelector('p'); if (!p) { p = document.createElement('p'); b.appendChild(p); } p.textContent = t; } },
  stop() { clearInterval(this.timer); clearTimeout(this.check); if (this.pc) { this.pc.close(); this.pc = null; } },
  async start() {
    this.stop(); this.stills();
    if (!window.RTCPeerConnection) return;
    const pc = this.pc = new RTCPeerConnection(), v = document.createElement('video'); let sid = null, queue = [];
    v.muted = v.autoplay = v.playsInline = true; v.setAttribute('muted', ''); v.setAttribute('playsinline', '');
    pc.addTransceiver('video', { direction: 'recvonly' }); pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.ontrack = e => { if (e.track.kind === 'video') v.srcObject = e.streams[0] || new MediaStream([e.track]); };
    v.onplaying = () => { if (pc !== this.pc || this.el === v) return; clearInterval(this.timer); this.swap(v); this.watch(pc, v); };
    const give = c => send({ type: 'camera/webrtc/candidate', entity_id: CAM, session_id: sid, candidate: c.toJSON() }).catch(() => {});
    pc.onicecandidate = e => { if (e.candidate && e.candidate.candidate) { if (sid) give(e.candidate); else queue.push(e.candidate); } };
    this.check = setTimeout(() => { if (pc === this.pc && this.el !== v) this.start(); }, 45000);
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await send({ type: 'camera/webrtc/offer', entity_id: CAM, offer: pc.localDescription.sdp }, m => {
        if (m.type === 'session') { sid = m.session_id; queue.forEach(give); queue = []; }
        else if (m.type === 'answer') pc.setRemoteDescription({ type: 'answer', sdp: m.answer }).catch(() => {});
        else if (m.type === 'candidate') pc.addIceCandidate(typeof m.candidate === 'string' ? { candidate: m.candidate, sdpMid: '0' } : m.candidate).catch(() => {});
      });
      v.play().catch(() => {});
    } catch (e) { /* stills keep running; the 45 s check tries again */ }
  },
  /* A frozen picture is worse than none: if the video clock stops moving, reconnect. */
  watch(pc, v) { let t = -1; this.timer = setInterval(() => { if (pc !== this.pc) return; if (document.hidden) { t = -1; return; } if (v.currentTime === t || pc.iceConnectionState === 'failed') { this.lost('The camera is not answering. Trying again.'); this.start(); } else t = v.currentTime; }, 10000); },
  stills() {
    const i = document.createElement('img'); i.alt = 'Front camera'; let shown = false;
    const next = () => { const p = at(CAM).entity_picture; if (!p || document.hidden) return; const n = new Image(); n.onload = () => { i.src = n.src; if (!shown && this.el !== i ) { shown = true; this.swap(i); } }; n.onerror = () => { if (!shown) this.lost('The camera is not answering. Trying again.'); }; n.src = p + '&t=' + Date.now(); };
    next(); this.timer = setInterval(next, 3000);
  }
};
/* Wake from sleep: the page is already up, so go straight to the overview. Reload only if the Home Assistant connection died while asleep. */
window.wakeHome = function () { if (visit) { draw(); return; }   // a person woke it: keep the camera up
  if (!ws || ws.readyState !== 1) { retry = 500; connect(); if (open) hide(); return; } if (open) hide(); draw(); if (cam.el && cam.el.tagName === 'VIDEO') cam.el.play().catch(() => {}); };
document.addEventListener('change', e => { const i = e.target; if (i.matches && i.matches('input[data-vol]')) call('media_player', 'volume_set', i.dataset.vol, { volume_level: i.value / 100 }); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && open === 'cam1' && !window.pinned) { visit = 0; clearTimeout(gone); hide(); } if (!document.hidden && ws && ws.readyState === 1) { draw(); if (cam.el && cam.el.tagName === 'VIDEO') cam.el.play().catch(() => {}); } });
connect();
