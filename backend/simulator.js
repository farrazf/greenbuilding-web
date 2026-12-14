// Simulator ESP32: meniru telemetri perangkat supaya dashboard bisa dicoba
// tanpa hardware.  Pemakaian:  node simulator.js [ws://localhost:3000] [token]
const { ROLES, SETTINGS, pick } = require('./devices');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');

let token = process.argv[3] || process.env.DEVICE_TOKEN;
if (!token) {
  const envFile = path.join(__dirname, '.env');
  const m = fs.existsSync(envFile) && fs.readFileSync(envFile, 'utf8').match(/^DEVICE_TOKEN=(.*)$/m);
  token = m ? m[1].trim() : 'ganti-token-rahasia';
}
const base = process.argv[2] || 'ws://localhost:' + (process.env.PORT || 3000);

const st = {
  lamp: { on: false, mode: 'auto', manual: false },
  fan: { speed: 0, mode: 'auto', manual: 0 },
  settings: { lcdBrightness: 55, lcdInvert: false, lampTimeout: 10, fanTempOn: 28, crowdCount: 3, fanSlow: 40, fanMid: 70, fanFast: 100, maxRange: 6000, confirmMs: 300, staticGhostS: 0, emptyResetMin: 15 },
  lastPresence: 0,
  occ: 0,
  rule: 'kosong',
  zones: [],
  tempTest: null, // suhu uji dari dashboard (null = pakai suhu simulasi)
};
// pelacakan per slot, meniru Zones.h di firmware
const track = [{}, {}, {}];
let nextPid = 0; // nomor orang (targets[].pid), naik terus seperti TrackInfo.uid di firmware
function classify(targets) {
  const now = Date.now(), s = st.settings;
  const room = st.zones.some((z) => z.type === 'room');
  const inZ = (z, t) => t.x >= z.x1 && t.x <= z.x2 && t.y >= z.y1 && t.y <= z.y2;
  const counts = { in: 0, out: 0, blocked: 0 };
  for (let i = 0; i < 3; i++) {
    const t = targets.find((x) => x.id === i + 1), k = track[i];
    if (!t) { track[i] = {}; continue; }
    const jumped = k.first && Math.abs(t.x - k.lx) + Math.abs(t.y - k.ly) > 1500;
    if (!k.first || jumped) Object.assign(k, { first: now, ax: t.x, ay: t.y, am: now, pid: ++nextPid });
    t.pid = k.pid;
    k.lx = t.x; k.ly = t.y;
    if (Math.abs(t.x - k.ax) + Math.abs(t.y - k.ay) > 200) Object.assign(k, { ax: t.x, ay: t.y, am: now });
    t.zone = !room || st.zones.some((z) => z.type === 'room' && inZ(z, t)) ? 'in' : 'out';
    let reason = null;
    if (st.zones.some((z) => z.type === 'block' && inZ(z, t))) reason = 'zone';
    else if (Math.hypot(t.x, t.y) > s.maxRange) reason = 'range';
    else if (s.staticGhostS && now - k.am > s.staticGhostS * 1000) reason = 'static';
    if (reason) { t.state = 'blocked'; t.reason = reason; counts.blocked++; }
    else if (now - k.first < s.confirmMs) t.state = 'pending';
    else { t.state = 'ok'; counts[t.zone]++; }
  }
  return counts;
}

// Garis pintu: sama dengan LineCounter.h (tanpa memori orang hilang, target simulasi tidak hilang)
const lc = { count: 0, entered: 0, exited: 0, seq: 0, ev: [], lastSeen: Date.now() };
const lineSt = [{}, {}, {}];
function sideOf(L, px, py, prev) {
  const dx = L.x2 - L.x1, dy = L.y2 - L.y1, len2 = dx * dx + dy * dy;
  if (len2 < 1) return 0;
  const len = Math.sqrt(len2), t = ((px - L.x1) * dx + (py - L.y1) * dy) / len2, m = 300 / len;
  if (t < -m || t > 1 + m) return 0;
  const d = (dy * (px - L.x1) - dx * (py - L.y1)) / len; // > 0 = kanan garis A->B = dalam
  if (prev > 0) return d < -150 ? -1 : 1;
  if (prev < 0) return d > 150 ? 1 : -1;
  return d >= 0 ? 1 : -1;
}
function lineUpdate(targets, now) {
  const L = st.zones.find((z) => z.type === 'line');
  const vis = { in: 0, out: 0 };
  for (let i = 0; i < 3; i++) {
    const t = targets.find((x) => x.id === i + 1);
    if (!t) { lineSt[i] = {}; continue; }
    if (lineSt[i].first !== track[i].first) lineSt[i] = { first: track[i].first };
    const k = lineSt[i];
    if (t.state === 'ok') lc.lastSeen = now;
    if (!L || t.state === 'blocked') continue;
    if (!k.side) {
      const raw = sideOf(L, t.x, t.y, 0);
      if (!raw) { t.zone = 'out'; if (t.state === 'ok') vis.out++; continue; }
      k.side = raw;
    }
    if (t.state === 'ok') {
      const z = sideOf(L, t.x, t.y, k.side);
      if (z && z !== k.side) {
        if (k.cand !== z) { k.cand = z; k.since = now; }
        else if (now - k.since >= 300) {
          k.side = z; k.cand = 0;
          if (z > 0) { lc.entered++; lc.count = Math.min(99, lc.count + 1); } else { lc.exited++; lc.count = Math.max(0, lc.count - 1); }
          lc.seq++; lc.lastSeen = now;
          lc.ev = [[lc.seq, z, i + 1, t.pid], ...lc.ev].slice(0, 4);
        }
      } else k.cand = 0;
      vis[k.side > 0 ? 'in' : 'out']++;
    }
    t.zone = k.side > 0 ? 'in' : 'out';
  }
  return L ? vis : null;
}

const people = [
  { phase: 0, r: 900, cx: 1500, cy: 2600, w: 0.3, active: true },    // berputar di dalam ruangan (kanan)
  { door: true, active: true },                                       // keluar-masuk lewat pintu, kadang berlari
  { ghost: true, x: 1350, y: 1900, active: false },                  // pantulan AC/kipas (hantu)
];
let t0 = Date.now();

let lastRadar = 0, receivedOccupancy = 0;
function radarStep() {
  const t = (Date.now() - t0) / 1000;
  // skenario: orang datang & pergi berkala
  people[0].active = (t % 120) < 80;
  people[2].active = (t % 40) < 30;
  const targets = [];
  people.forEach((p, i) => {
    if (!p.active) return;
    if (p.door) {
      // tiap 24 dtk satu orang baru: muncul di A (luar, kiri), masuk ke B (dalam, kanan), tinggal 6 dtk,
      // keluar lagi ke A lalu hilang dari jangkauan radar. Bergantian berjalan (1,3 m/s) dan berlari (3,2 m/s).
      const A = [-2600, 3200], B = [1000, 2400], L = Math.hypot(B[0] - A[0], B[1] - A[1]);
      const cyc = Math.floor(t / 24), run = cyc % 2 === 1, v = run ? 3200 : 1300, tm = L / v;
      const u = t % 24;
      if (u < 4 || u > 13 + 2 * tm) return;
      let f, dir = 0;
      if (u < 6) f = 0; else if (u < 6 + tm) { f = (u - 6) / tm; dir = 1; }
      else if (u < 12 + tm) f = 1; else if (u < 12 + 2 * tm) { f = 1 - (u - 12 - tm) / tm; dir = -1; } else f = 0;
      const x = Math.round(A[0] + (B[0] - A[0]) * f + (Math.random() - 0.5) * 40);
      const y = Math.round(A[1] + (B[1] - A[1]) * f + (Math.random() - 0.5) * 40);
      // kecepatan radial (cm/s, negatif = mendekat) seperti LD2450
      const vx = dir * v * (B[0] - A[0]) / L, vy = dir * v * (B[1] - A[1]) / L;
      const speed = Math.round((x * vx + y * vy) / Math.hypot(x, y) / 10);
      targets.push({ id: i + 1, x, y, speed, res: 360 });
      return;
    }
    if (p.ghost) {
      targets.push({ id: i + 1, x: p.x + Math.round((Math.random() - 0.5) * 60), y: p.y + Math.round((Math.random() - 0.5) * 60), speed: 0, res: 360 });
      return;
    }
    const a = p.phase + t * p.w;
    const x = Math.round(p.cx + p.r * Math.cos(a));
    const y = Math.max(300, Math.round(p.cy + p.r * 0.6 * Math.sin(a)));
    const speed = Math.round(-p.r * 0.6 * p.w * Math.cos(a) / 10);
    targets.push({ id: i + 1, x, y, speed, res: 360 });
  });
  const counts = classify(targets);
  const lineVis = lineUpdate(targets, Date.now());
  let peopleNow = counts.in;
  if (lineVis) {
    // mode garis pintu: hitungan masuk - keluar, minimal sebanyak yang terlihat di sisi dalam
    counts.in = lineVis.in; counts.out = lineVis.out;
    if (lc.count && st.settings.emptyResetMin && Date.now() - lc.lastSeen > st.settings.emptyResetMin * 60000) lc.count = 0;
    peopleNow = Math.max(lc.count, lineVis.in);
  }
  const now = peopleNow > 0;
  if (now) st.lastPresence = Date.now();
  const presence = now || (st.lastPresence && Date.now() - st.lastPresence < st.settings.lampTimeout * 1000);

  if (now) st.occ = peopleNow; else if (!presence) st.occ = 0;
  return {
    presence: !!presence, radarOk: true, targets, counts, zoneCount: st.zones.length,
    occupancy: st.occ,
    line: lineVis ? { count: lc.count, entered: lc.entered, exited: lc.exited, seq: lc.seq, ev: lc.ev } : undefined,
  };
}

function controlStep() {
  const t = (Date.now() - t0) / 1000;
  const temp = 28 + 1.5 * Math.sin(t / 120) + (Math.random() - 0.5) * 0.1;
  // Seperti ESP32 2, hanya gunakan data yang benar-benar diteruskan backend.
  const radarLinked = Date.now() - lastRadar < 3000;
  const occ = radarLinked ? receivedOccupancy : 0;
  const presence = occ > 0;
  if (st.lamp.mode === 'auto') st.lamp.on = !!presence; else st.lamp.on = st.lamp.manual;
  if (st.fan.mode === 'auto') {
    const s = st.settings, hot = (st.tempTest ?? temp) >= s.fanTempOn, crowd = occ >= s.crowdCount;
    if (!occ) { st.rule = radarLinked ? 'kosong' : 'no_radar'; st.fan.speed = 0; }
    else if (!hot && !crowd) { st.rule = 'sejuk_sepi'; st.fan.speed = 0; }
    else if (!hot) { st.rule = 'sejuk_ramai'; st.fan.speed = s.fanSlow; }
    else if (!crowd) { st.rule = 'panas_sepi'; st.fan.speed = s.fanMid; }
    else { st.rule = 'panas_ramai'; st.fan.speed = s.fanFast; }
  } else { st.fan.speed = st.fan.manual; st.rule = 'manual'; }

  const voltage = 12.05 + (Math.random() - 0.5) * 0.04;
  const current = st.lamp.on ? 410 + (Math.random() - 0.5) * 12 : 0.4 * Math.random();
  return {
    radarLinked,
    env: { temp: +temp.toFixed(2), override: st.tempTest },
    power: { voltage: +voltage.toFixed(3), current: +current.toFixed(1), power: +(voltage * current).toFixed(1) },
    lamp: { on: st.lamp.on, mode: st.lamp.mode },
    fan: { speed: st.fan.speed, mode: st.fan.mode, rule: st.rule },
    sensors: { aht20: true, bmp280: true, ina219: true },
  };
}

function connect(role) {
  const ws = new WebSocket(`${base}/device?role=${role}&token=${encodeURIComponent(token)}`);
  let timer;
  function publish() {
    const frame = role === 'radar' ? radarStep() : controlStep();
    ws.send(JSON.stringify({
      type: 'telemetry', role, uptime: Math.round((Date.now() - t0) / 1000),
      rssi: role === 'radar' ? -55 : -62, settings: pick(st.settings, SETTINGS[role]), ...frame,
    }));
  }
  ws.on('open', () => {
    console.log('[sim]', role, 'terhubung');
    publish();
    timer = setInterval(publish, role === 'radar' ? 100 : 500);
  });
  ws.on('message', (buf) => {
    const c = JSON.parse(buf.toString());
    if (c.type === 'peer') {
      if (role === 'control' && c.role === 'radar') {
        lastRadar = Date.now();
        receivedOccupancy = c.occupancy;
      }
      return;
    }
    console.log('[sim]', role, 'perintah:', JSON.stringify(c));
    if (c.lamp) {
      if (c.lamp.mode) st.lamp.mode = c.lamp.mode;
      if (typeof c.lamp.on === 'boolean') { st.lamp.manual = c.lamp.on; st.lamp.mode = 'manual'; }
      else if (st.lamp.mode === 'manual') st.lamp.manual = st.lamp.on;
    }
    if (c.fan) {
      if (c.fan.mode) st.fan.mode = c.fan.mode;
      if (typeof c.fan.speed === 'number') { st.fan.manual = c.fan.speed; st.fan.mode = 'manual'; }
      else if (st.fan.mode === 'manual') st.fan.manual = st.fan.speed;
    }
    if (c.count) {
      if (typeof c.count.set === 'number') lc.count = Math.max(0, Math.min(99, c.count.set));
      if (typeof c.count.add === 'number') lc.count = Math.max(0, Math.min(99, lc.count + c.count.add));
      lc.lastSeen = Date.now();
    }
    if (c.temp) {
      if (c.temp.mode === 'sensor') st.tempTest = null;
      if (typeof c.temp.value === 'number') st.tempTest = c.temp.value;
    }
    if (c.settings) Object.assign(st.settings, c.settings);
    if (Array.isArray(c.zones)) st.zones = c.zones;
    if (role === 'control') publish();
  });
  ws.on('close', () => { clearInterval(timer); console.log('[sim] terputus, coba lagi 3 dtk'); setTimeout(connect, 3000, role); });
  ws.on('error', (e) => console.log('[sim] error:', e.message));
}
const roles = process.env.SIM_ROLE ? [process.env.SIM_ROLE] : ROLES;
for (const role of roles) {
  if (!ROLES.includes(role)) throw new Error('SIM_ROLE harus radar atau control');
  connect(role);
}
