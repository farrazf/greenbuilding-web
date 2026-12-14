// Satu ruangan, dua ESP32. USB mengungguli WiFi hanya untuk peran yang sama.
const ROLES = ['radar', 'control'];
const LABEL = { radar: 'ESP32 1 (radar)', control: 'ESP32 2 (kontrol)' };
const SETTINGS = {
  radar: ['lcdBrightness', 'lcdInvert', 'chimeMode', 'lampTimeout', 'maxRange', 'confirmMs', 'staticGhostS', 'emptyResetMin'],
  control: ['fanTempOn', 'crowdCount', 'fanSlow', 'fanMid', 'fanFast'],
};
const FIELDS = {
  radar: ['presence', 'presenceLed', 'occupancy', 'radarOk', 'targets', 'counts', 'line', 'zoneCount', 'lcdPhase', 'chimePlaying', 'chimeMaxMode'],
  control: ['env', 'power', 'lamp', 'fan', 'sensors', 'radarLinked'],
};

function pick(obj, keys) {
  return Object.fromEntries(keys.filter(k => obj?.[k] !== undefined).map(k => [k, obj[k]]));
}

function commandsFor(cmd) {
  const result = {};
  for (const role of ROLES) {
    const part = pick(cmd, role === 'radar' ? ['zones', 'count', 'lcdTest', 'chimeTest'] : ['lamp', 'fan', 'temp']);
    const settings = pick(cmd.settings, SETTINGS[role]);
    if (Object.keys(settings).length) part.settings = settings;
    if (Object.keys(part).length) result[role] = { type: 'cmd', ...part };
  }
  return result;
}

function createDevices({ onFrame, onOffline, onConnect }) {
  const nodes = Object.fromEntries(ROLES.map(role => [role, { seen: 0, frame: null, transport: null }]));

  function online(role, now = Date.now()) {
    const n = nodes[role];
    return !!n.transport && now - n.seen < (n.transport.link === 'usb' ? 3000 : 5000);
  }
  function send(role, message) {
    if (!online(role)) return false;
    return nodes[role].transport.send(JSON.stringify(message));
  }
  function offline(role) {
    const n = nodes[role];
    if (!n.transport) return;
    n.transport = n.frame = null;
    onOffline(role);
  }
  function disconnect(transport) {
    for (const role of ROLES) if (nodes[role].transport === transport) offline(role);
  }
  function expire() {
    for (const role of ROLES) if (!online(role)) offline(role);
  }
  function receive(role, transport, msg) {
    if (!ROLES.includes(role) || msg?.type !== 'telemetry' || (msg.role && msg.role !== role)) return;
    const now = Date.now(), n = nodes[role];
    if (online(role, now) && n.transport !== transport && n.transport.link === 'usb') return;
    if (!online(role, now)) offline(role);
    const prev = n.frame, changed = n.transport !== transport;
    n.transport = transport;
    n.seen = now;
    n.frame = { ...pick(msg, FIELDS[role]), settings: pick(msg.settings, SETTINGS[role]),
      uptime: msg.uptime, rssi: msg.rssi, ts: now, link: transport.link };
    if (changed) onConnect(role, transport, !prev);
    onFrame(role, n.frame, prev);
  }
  function frame(role) { return online(role) ? nodes[role].frame : null; }
  function status() {
    const devices = {};
    for (const role of ROLES) {
      const t = frame(role);
      devices[role] = { online: !!t, lastSeen: nodes[role].seen, link: t?.link ?? null,
        rssi: t?.rssi ?? null, uptime: t?.uptime ?? null };
    }
    return { devices, online: devices.radar.online || devices.control.online,
      ready: devices.radar.online && devices.control.online,
      lastSeen: Math.max(nodes.radar.seen, nodes.control.seen) };
  }
  function room() {
    const r = frame('radar'), c = frame('control');
    if (!r && !c) return null;
    // Tiap kolom punya satu sumber tetap, terlepas dari urutan kedatangan.
    return { type: 'telemetry', ts: Math.max(r?.ts || 0, c?.ts || 0),
      ...pick(r, FIELDS.radar), ...pick(c, FIELDS.control),
      settings: { ...r?.settings, ...c?.settings }, radarTs: r?.ts,
      rssi: r?.rssi, controlRssi: c?.rssi };
  }
  return { receive, disconnect, expire, send, online, status, room, frame };
}

// Data antar-ESP hanya dikirim saat ada frame baru. Putusnya satu sumber
// menghentikan pembaruan, sehingga timer di penerima dapat kedaluwarsa.
function peerMessage(role, t) {
  if (role === 'radar') {
    if (t.radarOk === false || !Number.isInteger(t.occupancy)) return null;
    return { type: 'peer', role, occupancy: t.occupancy };
  }
  if (!t.lamp || !t.fan) return null;
  return { type: 'peer', role, temp: t.env?.temp, override: t.env?.override,
    power: t.power?.power, current: t.power?.current, lamp: t.lamp.on, lampAuto: t.lamp.mode === 'auto',
    fan: t.fan.speed, fanAuto: t.fan.mode === 'auto' };
}

module.exports = { ROLES, LABEL, SETTINGS, pick, commandsFor, createDevices, peerMessage };
