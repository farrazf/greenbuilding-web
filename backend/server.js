const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const express = require('express');
const { WebSocketServer } = require('ws');
const { DatabaseSync } = require('node:sqlite');

// Variabel proses didahulukan dari nilai di .env.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
const PORT = Number(process.env.PORT || 3000);
const DEVICE_TOKEN = process.env.DEVICE_TOKEN || 'ganti-token-rahasia';
const SAMPLE_MS = Math.max(200, Number(process.env.SAMPLE_MS || 1000));
const DB_PATH = path.resolve(__dirname, process.env.DB_PATH || './data/greenbuilding.db');
const { ROLES, LABEL, commandsFor, createDevices, peerMessage } = require('./devices');

// Database
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS samples (
    ts            INTEGER PRIMARY KEY,   -- epoch ms
    temp          REAL,                  -- °C (selalu sensor)
    temp_override REAL,                  -- °C suhu uji dari dashboard (NULL = algoritma memakai sensor)
    voltage      REAL,                  -- V (INA219, jalur lampu)
    current_ma    REAL,                  -- mA
    power_mw      REAL,                  -- mW
    energy_wh     REAL,                  -- Wh kumulatif
    presence      INTEGER,               -- 0/1
    target_count  INTEGER,               -- target valid (dalam + luar), tanpa yang diblokir
    in_count      INTEGER,               -- orang di dalam ruangan
    out_count     INTEGER,               -- orang di luar ruangan
    blocked_count INTEGER,               -- target anomali yang disaring
    occupancy     INTEGER,               -- jumlah orang yang dipakai algoritma lampu/kipas
    line_count    INTEGER,               -- hitungan garis pintu (masuk - keluar), NULL bila tanpa garis
    t1_x INTEGER, t1_y INTEGER, t1_speed INTEGER, t1_zone INTEGER,
    t2_x INTEGER, t2_y INTEGER, t2_speed INTEGER, t2_zone INTEGER,
    t3_x INTEGER, t3_y INTEGER, t3_speed INTEGER, t3_zone INTEGER,
    lamp_on       INTEGER,
    lamp_auto     INTEGER,
    fan_speed     INTEGER,               -- %
    fan_auto      INTEGER,
    rssi          INTEGER
  );
  CREATE TABLE IF NOT EXISTS events (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    ts      INTEGER NOT NULL,
    type    TEXT NOT NULL,
    detail  TEXT
  );
  CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
  CREATE TABLE IF NOT EXISTS config (
    key    TEXT PRIMARY KEY,
    value  TEXT
  );
  -- sesi pengujian skenario (label untuk dataset & laporan akurasi)
  CREATE TABLE IF NOT EXISTS sessions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    scenario      INTEGER,            -- nomor skenario 1..10 (NULL = bebas)
    title         TEXT,
    time_of_day   TEXT,               -- siang / malam
    room_size     TEXT,               -- kecil / luas
    people        INTEGER,            -- jumlah orang yang direncanakan
    activity      TEXT,               -- jenis gerakan
    duration_min  INTEGER,            -- durasi target (NULL = berhenti manual)
    start_inside  INTEGER DEFAULT 0,  -- orang sudah di dalam saat mulai
    temp_start    REAL,               -- suhu sensor saat mulai
    temp_manual   REAL,               -- suhu awal dari termometer pembanding
    temp_end      REAL,
    temp_min      REAL,
    temp_max      REAL,
    started       INTEGER NOT NULL,
    ended         INTEGER,
    truth_in      INTEGER DEFAULT 0,  -- hitungan manual operator
    truth_out     INTEGER DEFAULT 0,
    det_in        INTEGER DEFAULT 0,  -- hitungan radar
    det_out       INTEGER DEFAULT 0,
    final_truth   INTEGER,
    final_detected INTEGER,
    max_detected  INTEGER,
    count_exact   REAL,               -- % waktu jumlah radar = jumlah sebenarnya
    count_mae     REAL,               -- rata-rata selisih jumlah orang
    dir_correct   INTEGER,
    dir_wrong     INTEGER,
    dir_missed    INTEGER,
    dir_extra     INTEGER,
    notes         TEXT
  );
  -- setiap kali orang melewati batas zona ruangan (radar) atau ditandai operator (manual)
  CREATE TABLE IF NOT EXISTS crossings (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ts          INTEGER NOT NULL,
    session_id  INTEGER,
    source      TEXT NOT NULL,        -- radar / manual
    dir         TEXT NOT NULL,        -- in / out
    target_id   INTEGER,
    speed       INTEGER,              -- cm/s (kecepatan gerak di bidang lantai)
    motion      INTEGER               -- 0 diam, 1 jalan, 2 lari
  );
  CREATE INDEX IF NOT EXISTS crossings_ts ON crossings(ts);
  -- dataset lintasan: satu baris per orang yang pernah terlihat radar (nomor unik, tidak dipakai ulang)
  CREATE TABLE IF NOT EXISTS people (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    first_ts    INTEGER NOT NULL,     -- pertama terlihat (ms)
    last_ts     INTEGER NOT NULL,     -- terakhir terlihat (ms)
    points      INTEGER NOT NULL DEFAULT 0,
    start_side  INTEGER,              -- 1 sisi dalam, -1 sisi luar saat pertama terlihat
    end_side    INTEGER,              -- saat terakhir terlihat
    entered     INTEGER NOT NULL DEFAULT 0,
    exited      INTEGER NOT NULL DEFAULT 0,
    session_id  INTEGER,
    scenario    INTEGER
  );
  CREATE INDEX IF NOT EXISTS people_last ON people(last_ts);
  -- posisi tiap orang setiap telemetri (10x per detik). Titik anomali & posisi tahanan tidak dicatat.
  CREATE TABLE IF NOT EXISTS track_points (
    person   INTEGER NOT NULL,
    ts       INTEGER NOT NULL,
    x        INTEGER,                 -- mm
    y        INTEGER,                 -- mm
    speed    INTEGER,                 -- cm/s radial dari radar
    door_mm  INTEGER,                 -- jarak bertanda ke garis pintu (atau batas zona ruangan), + = sisi dalam
    side     INTEGER                  -- 1 dalam, -1 luar (menurut pelacak ESP32)
  );
  CREATE INDEX IF NOT EXISTS track_points_person ON track_points(person, ts);
  CREATE INDEX IF NOT EXISTS track_points_ts ON track_points(ts);
`);

const SAMPLE_COLS = [
  'ts', 'temp', 'temp_override', 'voltage', 'current_ma', 'power_mw', 'energy_wh',
  'presence', 'target_count', 'in_count', 'out_count', 'blocked_count', 'occupancy', 'line_count',
  't1_x', 't1_y', 't1_speed', 't1_zone', 't2_x', 't2_y', 't2_speed', 't2_zone',
  't3_x', 't3_y', 't3_speed', 't3_zone',
  'lamp_on', 'lamp_auto', 'fan_speed', 'fan_auto', 'rssi',
  'session_id', 'scenario', 'truth_inside', 'entered', 'exited', 't1_motion', 't2_motion', 't3_motion', 'control_rssi',
];
// Mode garis memakai nilai terbesar antara hitungan pintu dan jumlah yang terlihat di dalam.
// Mode zona hanya menghitung target di area ruangan.
const peopleOf = (t) => (!t ? null : t.line ? Math.max(Number(t.line.count) || 0, t.counts?.in ?? 0) : t.counts ? t.counts.in : null);
const PEOPLE_SQL = 'COALESCE(MAX(line_count, in_count), in_count)';

{
  const REAL_COLS = new Set(['temp', 'temp_override', 'voltage', 'current_ma', 'power_mw', 'energy_wh']);
  const have = new Set(db.prepare('PRAGMA table_info(samples)').all().map((c) => c.name));
  for (const c of SAMPLE_COLS) if (!have.has(c)) db.exec(`ALTER TABLE samples ADD COLUMN ${c} ${REAL_COLS.has(c) ? 'REAL' : 'INTEGER'}`);
  const haveX = new Set(db.prepare('PRAGMA table_info(crossings)').all().map((c) => c.name));
  if (!haveX.has('person')) db.exec('ALTER TABLE crossings ADD COLUMN person INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS crossings_person ON crossings(person)');
}

// Backend menyimpan zona dan mengirim salinannya ke ESP32.
const ZONE_TYPES = ['room', 'block', 'blind', 'line'];
const getConfig = db.prepare('SELECT value FROM config WHERE key = ?');
const setConfig = db.prepare('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
let zones = [];
try { zones = JSON.parse(getConfig.get('zones')?.value || '[]'); } catch { zones = []; }

function sanitizeZones(list) {
  if (!Array.isArray(list)) throw new Error('zones harus berupa array');
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(Number(v))));
  const out = [];
  for (const z of list) {
    if (!z || !ZONE_TYPES.includes(z.type)) continue;
    const vals = [z.x1, z.y1, z.x2, z.y2];
    if (!vals.every((v) => Number.isFinite(Number(v)))) continue;
    if (z.type === 'line') {
      // garis pintu: urutan titik = arah masuk (kanan garis A->B = dalam), jangan diurutkan
      if (out.some((o) => o.type === 'line')) throw new Error('Hanya boleh satu garis pintu');
      const [lx1, ly1, lx2, ly2] = [clamp(z.x1, -6000, 6000), clamp(z.y1, 0, 6000), clamp(z.x2, -6000, 6000), clamp(z.y2, 0, 6000)];
      if (Math.hypot(lx2 - lx1, ly2 - ly1) < 300) continue;
      out.push({ id: String(z.id || Math.random().toString(36).slice(2, 9)).slice(0, 16), type: 'line', name: String(z.name || '').slice(0, 32), x1: lx1, y1: ly1, x2: lx2, y2: ly2 });
      continue;
    }
    const x1 = clamp(Math.min(z.x1, z.x2), -6000, 6000), x2 = clamp(Math.max(z.x1, z.x2), -6000, 6000);
    const y1 = clamp(Math.min(z.y1, z.y2), 0, 6000), y2 = clamp(Math.max(z.y1, z.y2), 0, 6000);
    if (x2 - x1 < 50 || y2 - y1 < 50) continue;
    out.push({
      id: String(z.id || Math.random().toString(36).slice(2, 9)).slice(0, 16),
      type: z.type,
      name: String(z.name || '').slice(0, 32),
      x1, y1, x2, y2,
    });
  }
  const dev = out.filter((z) => z.type !== 'blind');
  if (dev.length > 10) throw new Error('Maksimal 10 zona ruangan + blokir + garis pintu (batas memori ESP32)');
  if (out.length > 40) throw new Error('Terlalu banyak zona');
  return out;
}
// ESP32 hanya butuh zona ruangan, blokir & garis pintu, format ringkas
const deviceZones = () => zones.filter((z) => z.type !== 'blind').map((z) => ({ type: z.type, x1: z.x1, y1: z.y1, x2: z.x2, y2: z.y2 }));
const insertSample = db.prepare(
  `INSERT OR REPLACE INTO samples (${SAMPLE_COLS.join(',')}) VALUES (${SAMPLE_COLS.map(() => '?').join(',')})`
);
const insertEvent = db.prepare('INSERT INTO events (ts, type, detail) VALUES (?, ?, ?)');

let energyWh = db.prepare('SELECT energy_wh FROM samples ORDER BY ts DESC LIMIT 1').get()?.energy_wh || 0;

// Status ruangan
let lastPowerTs = 0;
const lastPeer = { radar: 0, control: 0 };
const devices = createDevices({
  onConnect(role, transport, fresh) {
    logEvent('device', LABEL[role] + ' terhubung lewat ' + transport.name);
    if (role === 'radar') {
      if (fresh) lineSeq = null;
      devices.send(role, { type: 'cmd', zones: deviceZones() });
    }
    lastPeer[role] = 0;
  },
  onOffline(role) {
    if (role === 'control') lastPowerTs = 0;
    else {
      tracks.clear();
      lostTracks = [];
      synthSlot = {};
      for (const id of [1, 2, 3]) { cross[id] = {}; motion[id] = slotTrack[id] = null; }
    }
    logEvent('device', LABEL[role] + ' terputus');
    broadcast(statePayload());
  },
  onFrame: onTelemetry,
});

// Arah (masuk/keluar) & jenis gerak
const CROSS_CONFIRM_MS = 400;     // zona baru harus bertahan selama ini sebelum dihitung
const STILL_MS = 30, RUN_MS = 170; // batas kecepatan (cm/s): < diam, >= lari
const MATCH_MS = 3000;            // toleransi waktu mencocokkan hitungan manual vs radar
const cross = { 1: {}, 2: {}, 3: {} };
// Sambungkan kembali lintasan yang terputus jika posisi dan arah geraknya sesuai.
const LOST_MS = 4000;              // lama orang yang hilang diingat sejak terakhir terlihat
const LOST_MM = 900;               // muncul sedekat ini dari perkiraan posisinya = orang yang sama
const LOST_MM_PER_S = 700;         // perkiraan makin longgar per detik hilang
const LOST_MAX_SPEED = 3500;       // kecepatan maksimum untuk perkiraan posisi (mm/s)
let lostTracks = [];               // { zone, x, y, vx, vy, ts, person }
const motion = { 1: null, 2: null, 3: null };
let pendingIn = 0, pendingOut = 0;
const insertCrossing = db.prepare('INSERT INTO crossings (ts, session_id, source, dir, target_id, speed, motion, person) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
const MOTION_TXT = ['diam', 'berjalan', 'berlari'];

// Kecepatan pada bidang lantai dihitung dari posisi. LD2450 melaporkan kecepatan radial.
function updateMotion(targets, now) {
  for (const id of [1, 2, 3]) {
    const t = targets.find((x) => x.id === id && (!x.state || x.state === 'ok'));
    const m = motion[id];
    if (!t) { motion[id] = null; continue; }
    if (!m || now - m.ts > 1500 || Math.hypot(t.x - m.x, t.y - m.y) > 1500) {
      motion[id] = { x: t.x, y: t.y, ts: now, v: Math.abs(t.speed || 0) };
      continue;
    }
    const dt = (now - m.ts) / 1000;
    if (dt <= 0) continue;
    const inst = Math.hypot(t.x - m.x, t.y - m.y) / 10 / dt; // cm/s
    m.v = m.v * 0.7 + Math.max(inst, Math.abs(t.speed || 0)) * 0.3;
    m.x = t.x; m.y = t.y; m.ts = now;
  }
}
const motionClass = (id) => {
  const m = motion[id];
  if (!m) return null;
  return m.v < STILL_MS ? 0 : m.v < RUN_MS ? 1 : 2;
};

function recordCrossing(ts, dir, source, targetId, speed, mcls, person) {
  const sid = activeSession ? activeSession.id : null;
  insertCrossing.run(ts, sid, source, dir, targetId ?? null, speed ?? null, mcls ?? null, person ?? null);
  if (person) db.prepare(`UPDATE people SET ${dir === 'in' ? 'entered = entered' : 'exited = exited'} + 1 WHERE id = ?`).run(person);
  if (source === 'radar') {
    if (dir === 'in') pendingIn++; else pendingOut++;
    if (activeSession) { if (dir === 'in') activeSession.det_in++; else activeSession.det_out++; }
    logEvent('crossing', `Orang ${targetId} ${dir === 'in' ? 'masuk ke' : 'keluar dari'} ruangan${mcls != null ? ' (' + MOTION_TXT[mcls] + ')' : ''}`);
  }
  if (activeSession) broadcastSession();
}

// jarak bertanda ke zona ruangan terdekat (positif = di dalam), dalam mm
function roomDepth(x, y) {
  let best = -Infinity;
  for (const z of zones) {
    if (z.type !== 'room') continue;
    const dx = Math.max(z.x1 - x, 0, x - z.x2), dy = Math.max(z.y1 - y, 0, y - z.y2);
    const d = dx || dy ? -Math.hypot(dx, dy) : Math.min(x - z.x1, z.x2 - x, y - z.y1, z.y2 - y);
    if (d > best) best = d;
  }
  return best;
}
const CROSS_HYST_MM = 150; // harus melewati batas sejauh ini supaya goyangan posisi tidak dihitung

function detectCrossings(t, now) {
  if (!zones.some((z) => z.type === 'room')) return;
  const all = t.targets || [];
  lostTracks = lostTracks.filter((l) => now - l.ts < LOST_MS);
  for (const id of [1, 2, 3]) {
    const k = cross[id];
    const tg = all.find((x) => x.id === id);
    // Simpan lintasan sebelumnya saat slot dipakai ulang.
    if (!tg || tg.state === 'pending') {
      if (k.zone && k.x != null) lostTracks.push({ zone: k.zone, x: k.x, y: k.y, vx: k.vx || 0, vy: k.vy || 0, ts: k.seen || now, person: k.tr?.id });
      cross[id] = {};
      continue;
    }
    if (tg.state && tg.state !== 'ok') continue;            // anomali: tahan status
    if (!tg.held) {
      // kecepatan dari pengamatan nyata (saat ditahan, posisi dari ESP32 dibekukan)
      const dt = k.seen ? (now - k.seen) / 1000 : 0;
      if (dt > 0.02 && dt < 1) {
        k.vx = (k.vx || 0) + 0.3 * ((tg.x - k.x) / dt - (k.vx || 0));
        k.vy = (k.vy || 0) + 0.3 * ((tg.y - k.y) / dt - (k.vy || 0));
      }
      k.x = tg.x; k.y = tg.y; k.seen = now;
    }
    const d = roomDepth(tg.x, tg.y);
    if (!k.zone) {
      const raw = d >= 0 ? 'in' : 'out';
      let best = -1, bestD = Infinity;
      lostTracks.forEach((l, i) => {
        const dt = (now - l.ts) / 1000, sp = Math.hypot(l.vx, l.vy), f = sp > LOST_MAX_SPEED ? LOST_MAX_SPEED / sp : 1;
        const px = l.x + l.vx * f * dt, py = l.y + l.vy * f * dt;
        const e = Math.hypot(px - tg.x, py - tg.y);
        if (e >= LOST_MM + LOST_MM_PER_S * dt || e >= bestD) return;
        if (l.zone !== raw && (roomDepth(px, py) >= 0 ? 'in' : 'out') !== raw) return;
        best = i; bestD = e;
      });
      const lost = best >= 0 ? lostTracks.splice(best, 1)[0] : null;
      k.zone = lost ? lost.zone : raw;
      k.cand = null;
      k.tr = trackOf(tg, now);
      // dataset: lanjutkan nomor orang yang hilang (bila track baru ini belum punya titik tercatat)
      if (lost?.person && !k.tr.id) k.tr.id = lost.person;
    }
    const z = k.zone === 'out' ? (d > CROSS_HYST_MM ? 'in' : 'out') : (d < -CROSS_HYST_MM ? 'out' : 'in');
    if (z === k.zone) { k.cand = null; continue; }
    if (k.cand !== z) { k.cand = z; k.since = now; continue; }
    if (now - k.since >= CROSS_CONFIRM_MS) {
      k.zone = z; k.cand = null;
      const m = motion[id];
      recordCrossing(now, z, 'radar', id, m ? Math.round(m.v) : Math.abs(tg.speed || 0), motionClass(id), k.tr?.id);
    }
  }
}

// Garis pintu: kejadian masuk/keluar dari ESP32 (telemetri line.ev)
let lineSeq = null; // nomor kejadian terakhir yang sudah dicatat (null = belum sinkron)
function lineCrossings(t, now) {
  const ln = t.line;
  if (!ln) { lineSeq = null; return false; }
  const seq = Number(ln.seq) || 0;
  if (lineSeq === null) lineSeq = seq;     // baru tersambung: kejadian lama tidak diulang
  else if (seq < lineSeq) lineSeq = 0;     // ESP32 restart: nomor mulai lagi dari 1
  const evs = (Array.isArray(ln.ev) ? ln.ev : []).filter((e) => Array.isArray(e) && e[0] > lineSeq).sort((a, b) => a[0] - b[0]);
  for (const [, dir, id, pid] of evs) {
    const m = motion[id];
    const tr = pid != null ? tracks.get(pid) : slotTrack[id];
    recordCrossing(now, dir > 0 ? 'in' : 'out', 'radar', id, m ? Math.round(m.v) : null, motionClass(id), tr?.id);
  }
  lineSeq = Math.max(lineSeq, seq);
  return true;
}

// Dataset lintasan orang (untuk melatih prediksi masuk/keluar)
// pid menghubungkan track_points dengan kejadian di crossings. Abaikan target tanpa konfirmasi.
const tracks = new Map();          // pid ESP32 -> { id, buf, seen, n, side, last }
const slotTrack = {};              // nomor target 1..3 -> track pada telemetri terakhir
let lastUptime = -1, synthPid = 0, synthSlot = {}; // nomor sementara untuk firmware lama tanpa pid
const insertPerson = db.prepare('INSERT INTO people (first_ts, last_ts, start_side, end_side, session_id, scenario) VALUES (?, ?, ?, ?, ?, ?)');
const insertPoint = db.prepare('INSERT INTO track_points (person, ts, x, y, speed, door_mm, side) VALUES (?, ?, ?, ?, ?, ?, ?)');
const updatePerson = db.prepare('UPDATE people SET last_ts = MAX(last_ts, ?), points = points + ?, end_side = ? WHERE id = ?');
let pointQueue = [];
const dirtyPeople = new Set();

// jarak bertanda (mm) ke garis pintu, + = sisi dalam (kanan A->B, sama dengan LineCounter.h).
// Tanpa garis pintu: jarak ke batas zona ruangan terdekat. null bila tidak ada keduanya.
function doorMm(x, y) {
  const L = zones.find((z) => z.type === 'line');
  if (L) {
    const dx = L.x2 - L.x1, dy = L.y2 - L.y1, len = Math.hypot(dx, dy) || 1;
    return Math.round((dy * (x - L.x1) - dx * (y - L.y1)) / len);
  }
  const d = roomDepth(x, y);
  return Number.isFinite(d) ? Math.round(d) : null;
}

function trackOf(tg, now) {
  let tr = tracks.get(tg.pid);
  if (!tr) { tr = { id: null, buf: [], n: 0, side: null, last: now, lastPt: now }; tracks.set(tg.pid, tr); }
  return tr;
}

// dijalankan paling awal tiap telemetri: deteksi ESP32 restart & nomor untuk firmware lama
function prepTracks(t) {
  const up = Number(t.uptime);
  if (Number.isFinite(up)) {
    if (up + 5 < lastUptime) tracks.clear(); // ESP32 restart: nomor pid mulai lagi dari 1
    lastUptime = up;
  }
  const slots = {};
  for (const tg of t.targets || []) {
    if (tg.pid != null) continue;
    tg.pid = slots[tg.id] = synthSlot[tg.id] ?? 's' + ++synthPid; // satu nomor per kemunculan di slot
  }
  synthSlot = slots;
}

function trackFrame(t, now) {
  const present = {};
  for (const tg of t.targets || []) {
    if (tg.state === 'blocked' || tg.x == null) continue; // anomali tidak masuk dataset
    const tr = trackOf(tg, now);
    present[tg.id] = tr;
    tr.last = now;
    if (tg.held) continue;                                 // posisi dibekukan ESP32, bukan pengamatan nyata
    const side = tg.zone === 'in' ? 1 : -1;
    const pt = [now, Math.round(tg.x), Math.round(tg.y), tg.speed ?? null, doorMm(tg.x, tg.y), side];
    if (tg.state === 'pending') { if (tr.buf.length < 30) tr.buf.push(pt); continue; }
    if (!tr.id) {
      const first = tr.buf[0] || pt;
      tr.id = Number(insertPerson.run(first[0], now, first[5], side, activeSession?.id ?? null, activeSession?.scenario ?? null).lastInsertRowid);
    }
    for (const b of tr.buf) pointQueue.push([tr.id, ...b]);
    pointQueue.push([tr.id, ...pt]);
    tr.n += tr.buf.length + 1; tr.buf = []; tr.side = side; tr.lastPt = now;
    dirtyPeople.add(tr);
  }
  for (const id of [1, 2, 3]) slotTrack[id] = present[id];
  for (const [k, tr] of tracks) if (now - tr.last > 15000) tracks.delete(k);
  if (pointQueue.length > 600) flushTracks();
}

// tulis titik ke database sekali per detik dalam satu transaksi (bukan 10 tulisan per detik)
function flushTracks() {
  if (!pointQueue.length && !dirtyPeople.size) return;
  const pts = pointQueue, ppl = [...dirtyPeople];
  pointQueue = []; dirtyPeople.clear();
  try {
    db.exec('BEGIN');
    for (const r of pts) insertPoint.run(...r);
    for (const tr of ppl) { updatePerson.run(tr.lastPt, tr.n, tr.side, tr.id); tr.n = 0; }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error('Gagal menyimpan lintasan:', e.message);
  }
}
setInterval(flushTracks, 1000);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flushTracks(); process.exit(0); });

// Sesi pengujian
let activeSession = db.prepare('SELECT * FROM sessions WHERE ended IS NULL ORDER BY id DESC LIMIT 1').get() || null;
const truthInside = (ss) => (ss.start_inside || 0) + (ss.truth_in || 0) - (ss.truth_out || 0);

// cocokkan tanda manual dengan lintasan radar (±MATCH_MS, arah sama = benar)
function directionScore(sid) {
  const rows = db.prepare('SELECT ts, source, dir FROM crossings WHERE session_id = ? ORDER BY ts').all(sid);
  const manual = rows.filter((r) => r.source === 'manual');
  const radar = rows.filter((r) => r.source === 'radar').map((r) => ({ ...r, used: false }));
  let correct = 0, wrong = 0, missed = 0;
  for (const m of manual) {
    let best = null;
    for (const r of radar) {
      if (r.used || Math.abs(r.ts - m.ts) > MATCH_MS) continue;
      const better = !best || (r.dir === m.dir && best.dir !== m.dir) ||
        ((r.dir === m.dir) === (best.dir === m.dir) && Math.abs(r.ts - m.ts) < Math.abs(best.ts - m.ts));
      if (better) best = r;
    }
    if (!best) { missed++; continue; }
    best.used = true;
    if (best.dir === m.dir) correct++; else wrong++;
  }
  return { correct, wrong, missed, extra: radar.filter((r) => !r.used).length, manual: manual.length };
}

function countScore(sid) {
  const r = db.prepare(`SELECT COUNT(in_count) n, AVG(CASE WHEN in_count IS NULL THEN NULL WHEN ${PEOPLE_SQL} = truth_inside THEN 1.0 ELSE 0 END) exact,
    AVG(ABS(${PEOPLE_SQL} - truth_inside)) mae, MAX(${PEOPLE_SQL}) maxd, MIN(temp) tmin, MAX(temp) tmax
    FROM samples WHERE session_id = ? AND truth_inside IS NOT NULL`).get(sid);
  return r;
}

function sessionSummary(ss, live) {
  if (!ss) return null;
  const out = { ...ss };
  out.truth_inside = truthInside(ss);
  if (live) {
    const c = countScore(ss.id), d = directionScore(ss.id);
    Object.assign(out, {
      temp_now: devices.frame('control')?.env?.temp ?? null,
      detected_inside: peopleOf(radarFrame()),
      count_exact: c.n ? c.exact : null, count_mae: c.n ? c.mae : null, samples: c.n,
      temp_min: c.tmin, temp_max: c.tmax,
      dir_correct: d.correct, dir_wrong: d.wrong, dir_missed: d.missed, dir_extra: d.extra,
      recent: db.prepare('SELECT ts, source, dir, target_id, speed, motion FROM crossings WHERE session_id = ? ORDER BY ts DESC LIMIT 30').all(ss.id),
      elapsed_s: Math.round((Date.now() - ss.started) / 1000),
    });
  }
  return out;
}
function broadcastSession() { broadcast({ type: 'session', session: sessionSummary(activeSession, true) }); }

function stopSession(body = {}, reason = 'manual') {
  const ss = activeSession;
  if (!ss) return null;
  const now = Date.now();
  const c = countScore(ss.id), d = directionScore(ss.id);
  const finalTruth = Number.isFinite(Number(body.final_truth)) && body.final_truth !== '' && body.final_truth !== null
    ? Math.max(0, Math.round(Number(body.final_truth))) : truthInside(ss);
  db.prepare(`UPDATE sessions SET ended = ?, temp_end = ?, temp_min = ?, temp_max = ?, truth_in = ?, truth_out = ?,
      det_in = ?, det_out = ?, final_truth = ?, final_detected = ?, max_detected = ?, count_exact = ?, count_mae = ?,
      dir_correct = ?, dir_wrong = ?, dir_missed = ?, dir_extra = ?, notes = COALESCE(?, notes) WHERE id = ?`).run(
    now, devices.frame('control')?.env?.temp ?? null, c.tmin ?? null, c.tmax ?? null, ss.truth_in, ss.truth_out, ss.det_in, ss.det_out,
    finalTruth, peopleOf(radarFrame()), c.maxd ?? null, c.n ? c.exact : null, c.n ? c.mae : null,
    d.correct, d.wrong, d.missed, d.extra, body.notes ? String(body.notes).slice(0, 500) : null, ss.id);
  activeSession = null;
  logEvent('session', `Sesi uji #${ss.id} selesai${reason === 'timer' ? ' (durasi tercapai)' : ''}`);
  broadcast({ type: 'session', session: null });
  return db.prepare('SELECT * FROM sessions WHERE id = ?').get(ss.id);
}
setInterval(() => {
  if (activeSession?.duration_min && Date.now() - activeSession.started >= activeSession.duration_min * 60000) stopSession({}, 'timer');
}, 1000);

function logEvent(type, detail) {
  const ts = Date.now();
  insertEvent.run(ts, type, detail ?? null);
  broadcast({ type: 'event', event: { ts, type, detail } });
}

function radarFrame() {
  const t = devices.frame('radar');
  return t?.radarOk === false ? null : t;
}

function statePayload() {
  return {
    type: 'state', demo: process.env.GB_DEMO === '1', ...devices.status(), energyWh, zones,
    data: devices.room(), session: sessionSummary(activeSession, true),
  };
}

function onTelemetry(role, t, prev) {
  const now = t.ts;
  if (role === 'radar') {
    if (t.radarOk !== false) updateRadar(t, prev, now);
  } else updateControl(t, prev, now);

  // Kirim perubahan okupansi segera dan segarkan data untuk TFT/otomasi tiap 0,5 detik.
  if (now - lastPeer[role] >= 500 || (role === 'radar' && t.occupancy !== prev?.occupancy)) {
    const peer = peerMessage(role, t);
    if (peer && devices.send(role === 'radar' ? 'control' : 'radar', peer)) lastPeer[role] = now;
  }
  broadcast(statePayload());
}

function updateRadar(t, prev, now) {
  updateMotion(t.targets || [], now);
  prepTracks(t);
  // Proses zona sebelum garis agar titik terbaru tercatat sebelum kejadian pintu.
  if (t.line) { trackFrame(t, now); lineCrossings(t, now); }
  else { lineCrossings(t, now); detectCrossings(t, now); trackFrame(t, now); }

  if (prev) {
    if (!!prev.presence !== !!t.presence)
      logEvent(t.presence ? 'presence_on' : 'presence_off', t.presence ? `${peopleOf(t) ?? t.targets?.length ?? 0} orang di dalam ruangan` : 'Ruangan kosong');
    const pb = prev.counts?.blocked || 0, nb = t.counts?.blocked || 0;
    if (!pb && nb) {
      const why = { zone: 'di area diblokir', static: 'karena diam terlalu lama', range: 'di luar jangkauan' };
      const r = [...new Set((t.targets || []).filter((x) => x.state === 'blocked').map((x) => why[x.reason] || x.reason))].join(', ');
      logEvent('anomaly', `Titik anomali disaring ${r}`);
    }
  }
}

function updateControl(t, prev, now) {
  const pmw = t.power?.power;
  if (lastPowerTs && Number.isFinite(pmw)) energyWh += pmw * (now - lastPowerTs) / 3.6e9;
  lastPowerTs = Number.isFinite(pmw) ? now : 0;
  if (prev) {
    if (prev.lamp?.on !== t.lamp?.on)
      logEvent('lamp', `Lampu ${t.lamp?.on ? 'menyala' : 'mati'} (${t.lamp?.mode === 'auto' ? 'otomatis' : 'manual'})`);
    const po = prev.env?.override ?? null, no = t.env?.override ?? null;
    if ((po === null) !== (no === null))
      logEvent('temp', no === null ? 'Kipas kembali memakai suhu sensor' : `Kipas memakai suhu uji ${no} °C`);
    if (prev.fan?.speed !== t.fan?.speed && (!prev.fan?.speed || !t.fan?.speed))
      logEvent('fan', `Kipas ${t.fan?.speed ? 'berputar ' + t.fan.speed + '%' : 'mati'} (${t.fan?.mode === 'auto' ? 'otomatis' : 'manual'})`);
  }
}

// Simpan satu baris gabungan. Nilai yang tidak tersedia tetap NULL, termasuk boolean.
setInterval(() => {
  const t = devices.room();
  if (!t) return;
  const radar = !!radarFrame();
  // hanya target yang valid (bukan hantu/blokir/belum terkonfirmasi) masuk dataset
  const good = (radar && t.targets || []).filter((x) => !x.state || x.state === 'ok');
  const tg = [1, 2, 3].map((id) => good.find((x) => x.id === id));
  const cIn = t.counts ? t.counts.in : good.length;
  const cOut = t.counts ? t.counts.out : 0;
  const num = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
  insertSample.run(
    Date.now(),
    num(t.env?.temp), num(t.env?.override),
    num(t.power?.voltage), num(t.power?.current), t.sensors?.ina219 === false ? null : num(t.power?.power),
    Math.round(energyWh * 1e6) / 1e6,
    radar ? num(t.presence) : null, radar ? good.length : null,
    radar ? cIn : null, radar ? cOut : null, radar ? t.counts?.blocked ?? 0 : null,
    radar ? num(t.occupancy) : null, radar && t.line ? num(t.line.count) : null,
    ...tg.flatMap((g) => (g ? [num(g.x), num(g.y), num(g.speed), g.zone === 'out' ? 0 : 1] : [null, null, null, null])),
    num(t.lamp?.on), t.lamp ? num(t.lamp.mode === 'auto') : null,
    num(t.fan?.speed), t.fan ? num(t.fan.mode === 'auto') : null,
    num(t.rssi),
    activeSession ? activeSession.id : null, activeSession ? activeSession.scenario : null,
    activeSession ? truthInside(activeSession) : null,
    radar || pendingIn ? pendingIn : null, radar || pendingOut ? pendingOut : null,
    ...[1, 2, 3].map((id) => (tg[id - 1] ? motionClass(id) : null)), num(t.controlRssi)
  );
  pendingIn = 0; pendingOut = 0;
}, SAMPLE_MS);

// Perintah ke ESP32
const chimeActions = ['hentikan bel', 'uji melodi bel', 'uji pola bel aktif', 'uji melodi tinggi', 'uji melodi sangat tinggi'];
const validChimeMode = n => Number.isInteger(n) && n >= 0 && n < chimeActions.length;
function sanitizeCommand(body) {
  const cmd = { type: 'cmd' };
  if (typeof body.lcdTest === 'boolean') cmd.lcdTest = body.lcdTest;
  if (validChimeMode(body.chimeTest)) cmd.chimeTest = body.chimeTest;
  if (body.lamp && typeof body.lamp === 'object') {
    cmd.lamp = {};
    if (['auto', 'manual'].includes(body.lamp.mode)) cmd.lamp.mode = body.lamp.mode;
    if (typeof body.lamp.on === 'boolean') cmd.lamp.on = body.lamp.on;
  }
  if (body.fan && typeof body.fan === 'object') {
    cmd.fan = {};
    if (['auto', 'manual'].includes(body.fan.mode)) cmd.fan.mode = body.fan.mode;
    if (Number.isFinite(body.fan.speed)) cmd.fan.speed = Math.max(0, Math.min(100, Math.round(body.fan.speed)));
  }
  // koreksi hitungan garis pintu: {"count":{"set":0}} atau {"count":{"add":1}}
  if (body.count && typeof body.count === 'object') {
    if (Number.isFinite(body.count.set)) cmd.count = { set: Math.max(0, Math.min(99, Math.round(body.count.set))) };
    else if (Number.isFinite(body.count.add)) cmd.count = { add: Math.max(-99, Math.min(99, Math.round(body.count.add))) };
  }
  // suhu uji: {"temp":{"value":30}} dipakai algoritma kipas, {"temp":{"mode":"sensor"}} kembali ke sensor
  if (body.temp && typeof body.temp === 'object') {
    if (Number.isFinite(body.temp.value)) cmd.temp = { value: Math.round(Math.max(0, Math.min(60, body.temp.value)) * 10) / 10 };
    else if (body.temp.mode === 'sensor') cmd.temp = { mode: 'sensor' };
  }
  if (body.settings && typeof body.settings === 'object') {
    const s = body.settings, o = {};
    if (Number.isFinite(s.lcdBrightness)) o.lcdBrightness = Math.max(20, Math.min(100, Math.round(s.lcdBrightness)));
    if (typeof s.lcdInvert === 'boolean') o.lcdInvert = s.lcdInvert;
    if (validChimeMode(s.chimeMode)) o.chimeMode = s.chimeMode;
    if (Number.isFinite(s.lampTimeout)) o.lampTimeout = Math.max(0, Math.min(3600, Math.round(s.lampTimeout)));
    if (Number.isFinite(s.fanTempOn)) o.fanTempOn = s.fanTempOn;
    if (Number.isFinite(s.crowdCount)) o.crowdCount = Math.max(1, Math.min(50, Math.round(s.crowdCount)));
    if (Number.isFinite(s.emptyResetMin)) o.emptyResetMin = Math.max(0, Math.min(1440, Math.round(s.emptyResetMin)));
    for (const k of ['fanSlow', 'fanMid', 'fanFast']) if (Number.isFinite(s[k])) o[k] = Math.max(0, Math.min(100, Math.round(s[k])));
    if (Number.isFinite(s.maxRange)) o.maxRange = Math.round(s.maxRange);
    if (Number.isFinite(s.confirmMs)) o.confirmMs = Math.round(s.confirmMs);
    if (Number.isFinite(s.staticGhostS)) o.staticGhostS = Math.round(s.staticGhostS);
    cmd.settings = o;
  }
  return cmd;
}

function describeCmd(cmd, source) {
  const parts = [];
  if (typeof cmd.lcdTest === 'boolean') parts.push(cmd.lcdTest ? 'mulai uji LCD' : 'hentikan uji LCD');
  if (cmd.chimeTest != null) parts.push(chimeActions[cmd.chimeTest]);
  if (cmd.lamp?.mode) parts.push(`lampu ${cmd.lamp.mode === 'auto' ? 'otomatis' : 'manual'}`);
  if (typeof cmd.lamp?.on === 'boolean') parts.push(`lampu ${cmd.lamp.on ? 'dinyalakan' : 'dimatikan'}`);
  if (cmd.fan?.mode) parts.push(`kipas ${cmd.fan.mode === 'auto' ? 'otomatis' : 'manual'}`);
  if (Number.isFinite(cmd.fan?.speed)) parts.push(`kipas ${cmd.fan.speed}%`);
  if (cmd.count) parts.push(cmd.count.set != null ? `jumlah orang diatur ke ${cmd.count.set}` : `jumlah orang ${cmd.count.add > 0 ? '+' : ''}${cmd.count.add}`);
  if (cmd.temp) parts.push(cmd.temp.mode === 'sensor' ? 'suhu kembali ke sensor' : `suhu uji ${cmd.temp.value} °C`);
  if (cmd.settings) parts.push('pengaturan diubah');
  return `Dari ${source.toLowerCase()}: ${parts.join(', ') || 'perintah dikirim'}`;
}

function sendCommand(body, source) {
  const cmd = sanitizeCommand(body || {});
  const parts = Object.entries(commandsFor(cmd));
  if (!parts.length) return { ok: false, error: 'Perintah kosong' };
  // Jangan kirim separuh pengaturan jika salah satu tujuan offline.
  for (const [role] of parts) {
    if (!devices.online(role)) return { ok: false, error: LABEL[role] + ' offline' };
  }
  for (const [role, part] of parts) {
    if (!devices.send(role, part)) return { ok: false, error: 'Gagal mengirim ke ' + LABEL[role] };
  }
  logEvent('command', describeCmd(cmd, source));
  return { ok: true, sent: cmd };
}

// HTTP / REST
const app = express();
app.use(express.json({ limit: '32kb' }));
app.use(express.static(process.env.GB_PUBLIC_DIR || path.join(__dirname, 'public'), { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

function parseRange(q) {
  const now = Date.now();
  const toMs = (v, d) => {
    if (v === undefined || v === '') return d;
    if (/^\d+$/.test(v)) return Number(v);
    const p = Date.parse(v);
    return Number.isNaN(p) ? d : p;
  };
  const to = toMs(q.to, now);
  const from = toMs(q.from, to - 3600 * 1000);
  return { from, to };
}

app.get('/api/state', (req, res) => res.json(statePayload()));

// Inferensi tetap berjalan tanpa internet. Simulator memakai jalur Firebase terpisah.
const klasifikasi = process.env.GB_DEMO === '1' ? null : require('./klasifikasi').buatKlasifikasi(db);
function hasilLokal(s) {
  if (!klasifikasi) return null;
  try { return klasifikasi(s); }
  catch (e) {
    console.error('[ML] Klasifikasi gagal', e.code || e.name);
    return null;
  }
}

// Firebase: salin kondisi dan prediksi lokal, baca contoh hanya di emulator
// Paket tanpa folder firebase (zip web, exe) tetap berjalan, hanya tanpa Firebase.
let firebaseLink;
try {
  firebaseLink = require('../firebase/dashboard')(statePayload, PORT, () => broadcast(prediksiPayload()), hasilLokal);
} catch (e) {
  if (e.code !== 'MODULE_NOT_FOUND') throw e;
  const mati = { mode: 'off', last: null, ok: false, message: 'Penghubung Firebase tidak ada di paket ini' };
  firebaseLink = { start() {}, status: () => mati, prediksi: () => null };
}
function prediksiPayload() {
  const prediksi = klasifikasi ? { mesin: 'backend', ...hasilLokal(statePayload()) } : firebaseLink.prediksi();
  return { type: 'prediksi', prediksi };
}
app.get('/api/firebase/status', (req, res) => {
  res.set('Cache-Control', 'no-store').json(firebaseLink.status());
});
app.get('/api/prediksi', (req, res) => {
  res.set('Cache-Control', 'no-store').json(prediksiPayload());
});

app.get('/api/history', (req, res) => {
  const { from, to } = parseRange(req.query);
  const span = to - from;
  const bucket = Math.max(SAMPLE_MS, Math.ceil(span / 600)); // maks ~600 titik
  const rows = db.prepare(`
    SELECT (ts / ?) * ? AS t,
           AVG(temp) temp, MAX(${PEOPLE_SQL}) in_count, MAX(out_count) out_count,
           AVG(voltage) voltage, AVG(current_ma) current_ma, AVG(power_mw) power_mw,
           MAX(target_count) targets, AVG(presence) presence,
           AVG(fan_speed) fan_speed, AVG(lamp_on) lamp_on
    FROM samples WHERE ts BETWEEN ? AND ?
    GROUP BY t ORDER BY t`).all(bucket, bucket, from, to);
  res.json({ from, to, bucket, rows });
});

app.get('/api/stats', (req, res) => {
  const r = db.prepare('SELECT COUNT(*) n, MIN(ts) first, MAX(ts) last FROM samples').get();
  let size = 0;
  for (const f of [DB_PATH, DB_PATH + '-wal']) if (fs.existsSync(f)) size += fs.statSync(f).size;
  const tp = db.prepare('SELECT COALESCE(MAX(rowid), 0) n FROM track_points').get().n, pp = db.prepare('SELECT COUNT(*) n, SUM(entered + exited > 0) crossed FROM people').get();
  res.json({ samples: r.n, first: r.first, last: r.last, dbBytes: size, sampleMs: SAMPLE_MS, columns: SAMPLE_COLS,
    people: pp.n, peopleCrossed: pp.crossed || 0, trackPoints: tp });
});

app.get('/api/events', (req, res) => {
  const limit = Math.min(500, Number(req.query.limit) || 50);
  res.json(db.prepare('SELECT ts, type, detail FROM events ORDER BY ts DESC LIMIT ?').all(limit));
});

// Cakupan data yang diunduh: rentang from/to, satu sesi uji (session=<nomor>), atau semua sesi uji (session=all).
// null = sesi tidak ada / belum ada sesi sama sekali.
function dataScope(q) {
  if (q.session === 'all') {
    const r = db.prepare('SELECT COUNT(*) n, MIN(started) a, MAX(COALESCE(ended, ?)) b FROM sessions').get(Date.now());
    return r.n ? { from: r.a, to: r.b, sid: 0, all: true } : null;
  }
  const sid = Number(q.session) || 0;
  if (sid) {
    const ss = db.prepare('SELECT started, ended FROM sessions WHERE id = ?').get(sid);
    return ss ? { from: ss.started, to: ss.ended || Date.now(), sid, all: false } : null;
  }
  return { ...parseRange(q), sid: 0, all: false };
}
const scopeSql = (s) => (s.sid ? ' AND session_id = ?' : s.all ? ' AND session_id IS NOT NULL' : '');
const scopeArgs = (s) => (s.sid ? [s.from, s.to, s.sid] : [s.from, s.to]);
const scopeTag = (s) => (s.sid ? `sesi${s.sid}_` : s.all ? 'semua-sesi_' : '');
const stampOf = (ms) => new Date(ms).toISOString().slice(0, 16).replace(/[:T]/g, '-');
const isoOf = (ms) => new Date(Number(ms)).toISOString();
const csvCell = (v) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);

// sampel sensor (dipakai /api/export dan unduhan ZIP); write menerima potongan teks
function writeSamples(s, q, format, write) {
  const bucketS = Math.max(0, Number(q.bucket) || 0);
  let cols = SAMPLE_COLS;
  if (q.cols) {
    const want = String(q.cols).split(',').filter((c) => SAMPLE_COLS.includes(c));
    cols = ['ts', ...want.filter((c) => c !== 'ts')];
  }
  let sql;
  if (bucketS > 0) {
    const b = bucketS * 1000;
    const agg = cols.filter((c) => c !== 'ts').map((c) =>
      ['target_count', 'energy_wh', 'session_id', 'scenario', 't1_motion', 't2_motion', 't3_motion'].includes(c) ? `MAX(${c}) AS ${c}` :
      ['entered', 'exited'].includes(c) ? `SUM(${c}) AS ${c}` :
      `ROUND(AVG(${c}), 4) AS ${c}`);
    sql = `SELECT (ts / ${b}) * ${b} AS ts${agg.length ? ', ' + agg.join(', ') : ''}
           FROM samples WHERE ts BETWEEN ? AND ?${scopeSql(s)} GROUP BY 1 ORDER BY 1`;
  } else {
    sql = `SELECT ${cols.join(', ')} FROM samples WHERE ts BETWEEN ? AND ?${scopeSql(s)} ORDER BY ts`;
  }
  const params = scopeArgs(s);
  const limit = Math.max(0, Math.floor(Number(q.limit) || 0));
  if (limit) { sql += ' LIMIT ?'; params.push(limit); }
  const stmt = db.prepare(sql);
  let n = 0;
  if (format === 'json') {
    write('[');
    for (const row of stmt.iterate(...params)) {
      row.datetime = isoOf(row.ts);
      write((n++ ? ',\n' : '') + JSON.stringify(row));
    }
    write(']\n');
  } else {
    write(['datetime', ...cols].join(',') + '\n');
    for (const row of stmt.iterate(...params)) { write([isoOf(row.ts), ...cols.map((c) => (row[c] ?? ''))].join(',') + '\n'); n++; }
  }
  return n;
}

// Ekspor dataset: /api/export?from=...&to=...|session=<nomor>|session=all&format=csv|json&bucket=detik&cols=a,b,c
app.get('/api/export', (req, res) => {
  const s = dataScope(req.query);
  if (!s) return res.status(404).json({ error: 'Sesi tidak ditemukan' });
  const format = req.query.format === 'json' ? 'json' : 'csv';
  const bucketS = Math.max(0, Number(req.query.bucket) || 0);
  const name = `greenbuilding_${scopeTag(s)}${stampOf(s.from)}${bucketS ? `_${bucketS}s` : ''}.${format}`;
  if (!req.query.preview) res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Content-Type', format === 'json' ? 'application/json' : 'text/csv; charset=utf-8');
  writeSamples(s, req.query, format, (t) => res.write(t));
  res.end();
});

// Dataset lintasan orang
// Orang yang terlihat pada rentang waktu (atau sesi), lintasannya diambil utuh.
function peopleQuery(q) {
  const s = dataScope(q);
  if (!s) return null;
  const limit = Math.max(0, Math.floor(Number(q.limit) || 0));
  flushTracks();
  // Sertakan orang yang sudah terlihat sebelum sesi dimulai.
  const now = Date.now();
  const rows = db.prepare(`SELECT * FROM people WHERE last_ts >= ? AND first_ts <= ?
    ${s.all ? 'AND EXISTS (SELECT 1 FROM sessions x WHERE people.last_ts >= x.started AND people.first_ts <= COALESCE(x.ended, ?))' : ''}
    ${q.crossed === '1' ? 'AND entered + exited > 0' : ''} ORDER BY id${limit ? ' DESC LIMIT ' + limit : ''}`).all(...(s.all ? [s.from, s.to, now] : [s.from, s.to]));
  if (limit) rows.reverse();
  const sess = sessionsIn(s);
  for (const r of rows) {
    if (r.session_id != null) continue;
    const m = sess.find((x) => r.last_ts >= x.started && r.first_ts <= (x.ended ?? now));
    if (m) { r.session_id = m.id; r.scenario = m.scenario; }
  }
  const cr = new Map(rows.map((r) => [r.id, []]));
  if (rows.length) {
    for (const c of db.prepare(`SELECT person, ts, dir FROM crossings WHERE source = 'radar' AND person BETWEEN ? AND ? ORDER BY ts`).iterate(rows[0].id, rows[rows.length - 1].id))
      cr.get(c.person)?.push({ ts: c.ts, dir: c.dir });
  }
  for (const r of rows) {
    r.crossings = cr.get(r.id);
    r.outcome = r.crossings.length ? r.crossings.map((c) => c.dir).join('>') : 'none';
  }
  return { ...s, rows };
}

// ESP32 mencatat lintasan setelah dikonfirmasi (sekitar 0,3-0,5 detik sesudah orang melewati garis).
// Saat sebenarnya dicari dari titik lintasan: door_mm berganti tanda ke arah lintasan (diinterpolasi).
function refineCrossings(pts, crossings) {
  let prev = -Infinity;
  return crossings.map((c) => {
    const want = c.dir === 'in' ? 1 : -1;
    let at = c.ts;
    for (let i = pts.length - 1; i > 0; i--) {
      const a = pts[i - 1], b = pts[i];
      if (b.ts > c.ts + 500) continue;
      if (b.ts < c.ts - LOST_MS || a.ts <= prev) break;
      if (a.door_mm == null || b.door_mm == null || !(a.door_mm * want <= 0 && b.door_mm * want > 0)) continue;
      const f = a.door_mm === b.door_mm ? 1 : -a.door_mm / (b.door_mm - a.door_mm);
      at = Math.round(a.ts + f * (b.ts - a.ts));
      break;
    }
    prev = at;
    return { ts: at, dir: c.dir, logged: c.ts };
  });
}

function personPoints(id) {
  return db.prepare('SELECT ts, x, y, speed, door_mm, side FROM track_points WHERE person = ? ORDER BY ts').all(id);
}

// ringkasan per orang: /api/people?from&to|session&crossed=1&limit&format=json|csv
const PEOPLE_COLS = ['person', 'first_ts', 'last_ts', 'duration_ms', 'points', 'start_side', 'end_side', 'entered', 'exited', 'outcome', 'first_cross_ts', 'session_id', 'scenario'];
const peopleOut = (r) => r.rows.map((p) => ({ ...p, person: p.id, duration_ms: p.last_ts - p.first_ts, first_cross_ts: p.crossings[0]?.ts ?? null }));
function writePeopleCsv(r, write) {
  write(['datetime', ...PEOPLE_COLS].join(',') + '\n');
  for (const p of peopleOut(r)) write([isoOf(p.first_ts), ...PEOPLE_COLS.map((c) => p[c] ?? '')].join(',') + '\n');
  return r.rows.length;
}
app.get('/api/people', (req, res) => {
  const r = peopleQuery(req.query);
  if (!r) return res.status(404).json({ error: 'Sesi tidak ditemukan' });
  if (req.query.format !== 'csv') return res.json(peopleOut(r));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="orang_${scopeTag(r)}${stampOf(r.from)}.csv"`);
  writePeopleCsv(r, (t) => res.write(t));
  res.end();
});

app.get('/api/people/:id', (req, res) => {
  flushTracks();
  const p = db.prepare('SELECT * FROM people WHERE id = ?').get(Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'Orang tidak ditemukan' });
  const pts = personPoints(p.id);
  const raw = db.prepare(`SELECT ts, dir FROM crossings WHERE source = 'radar' AND person = ? ORDER BY ts`).all(p.id);
  res.json({ person: p, points: pts, crossings: refineCrossings(pts, raw) });
});

// Titik lintasan berlabel untuk melatih model: /api/tracks?from&to|session&crossed=1&format=csv|json
//   next_cross        : lintasan berikutnya orang ini (in = masuk, out = keluar, none = tidak lewat lagi)
//   time_to_cross_ms  : berapa ms lagi sampai lintasan itu (kosong bila none)
const TRACK_COLS = ['ts', 'person', 't_ms', 'x', 'y', 'speed', 'vx', 'vy', 'door_mm', 'side', 'next_cross', 'time_to_cross_ms', 'outcome', 'session_id', 'scenario'];
function writeTracks(r, format, write, maxRows = 0) {
  write(format === 'json' ? '[' : ['datetime', ...TRACK_COLS].join(',') + '\n');
  let n = 0;
  for (const p of r.rows) {
    const pts = personPoints(p.id);
    const cr = refineCrossings(pts, p.crossings);
    let j = 0, prev = null;
    for (const q of pts) {
      if (maxRows && n >= maxRows) break;
      while (j < cr.length && cr[j].ts <= q.ts) j++;
      const dt = prev ? q.ts - prev.ts : 0;
      const row = {
        ts: q.ts, person: p.id, t_ms: q.ts - p.first_ts, x: q.x, y: q.y, speed: q.speed,
        vx: dt > 0 && dt <= 1000 ? Math.round(((q.x - prev.x) / dt) * 1000) : null,
        vy: dt > 0 && dt <= 1000 ? Math.round(((q.y - prev.y) / dt) * 1000) : null,
        door_mm: q.door_mm, side: q.side,
        next_cross: cr[j] ? cr[j].dir : 'none', time_to_cross_ms: cr[j] ? cr[j].ts - q.ts : null,
        outcome: p.outcome, session_id: p.session_id, scenario: p.scenario,
      };
      prev = q;
      if (format === 'json') write((n ? ',\n' : '') + JSON.stringify({ datetime: isoOf(q.ts), ...row }));
      else write([isoOf(q.ts), ...TRACK_COLS.map((c) => row[c] ?? '')].join(',') + '\n');
      n++;
    }
    if (maxRows && n >= maxRows) break;
  }
  if (format === 'json') write(']\n');
  return n;
}
app.get('/api/tracks', (req, res) => {
  const r = peopleQuery(req.query);
  if (!r) return res.status(404).json({ error: 'Sesi tidak ditemukan' });
  const format = req.query.format === 'json' ? 'json' : 'csv';
  if (!req.query.preview) res.setHeader('Content-Disposition', `attachment; filename="lintasan_${scopeTag(r)}${stampOf(r.from)}.${format}"`);
  res.setHeader('Content-Type', format === 'json' ? 'application/json' : 'text/csv; charset=utf-8');
  writeTracks(r, format, (t) => res.write(t), Math.max(0, Math.floor(Number(req.query.limit_rows) || 0)));
  res.end();
});

app.get('/api/zones', (req, res) => res.json(zones));

app.put('/api/zones', (req, res) => {
  try {
    zones = sanitizeZones(req.body?.zones ?? req.body);
  } catch (e) {
    return res.status(400).json({ ok: false, error: e.message });
  }
  setConfig.run('zones', JSON.stringify(zones));
  const c = { room: 0, block: 0, blind: 0 };
  zones.forEach((z) => c[z.type]++);
  logEvent('zones', `Zona diperbarui: ${c.room} ruangan, ${c.block} area diblokir, ${c.blind} blind spot`);
  const synced = devices.send('radar', { type: 'cmd', zones: deviceZones() });
  broadcast(statePayload());
  res.json({ ok: true, zones, synced });
});

// REST sesi pengujian
const ACTIVITIES = ['jalan', 'lari', 'bersamaan', 'diam', 'bergantian', 'akurasi', 'suhu', 'bebas'];
app.get('/api/sessions', (req, res) => {
  res.json({ active: sessionSummary(activeSession, true), sessions: db.prepare('SELECT * FROM sessions ORDER BY id DESC').all() });
});
app.post('/api/sessions', (req, res) => {
  if (activeSession) return res.status(409).json({ error: `Sesi #${activeSession.id} masih berjalan` });
  const b = req.body || {};
  const int = (v, lo, hi) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.max(lo, Math.min(hi, Math.round(Number(v)))));
  const real = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
  const row = {
    scenario: int(b.scenario, 1, 99),
    title: String(b.title || '').slice(0, 80),
    time_of_day: ['siang', 'malam'].includes(b.time_of_day) ? b.time_of_day : null,
    room_size: ['kecil', 'luas'].includes(b.room_size) ? b.room_size : null,
    people: int(b.people, 0, 50),
    activity: ACTIVITIES.includes(b.activity) ? b.activity : 'bebas',
    duration_min: int(b.duration_min, 1, 240),
    start_inside: int(b.start_inside, 0, 50) || 0,
    temp_start: devices.frame('control')?.env?.temp ?? null,
    temp_manual: real(b.temp_manual),
    started: Date.now(),
    notes: b.notes ? String(b.notes).slice(0, 500) : null,
  };
  const r = db.prepare(`INSERT INTO sessions (scenario, title, time_of_day, room_size, people, activity, duration_min, start_inside,
      temp_start, temp_manual, started, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    row.scenario, row.title, row.time_of_day, row.room_size, row.people, row.activity, row.duration_min, row.start_inside,
    row.temp_start, row.temp_manual, row.started, row.notes);
  activeSession = db.prepare('SELECT * FROM sessions WHERE id = ?').get(Number(r.lastInsertRowid));
  // mulai dari keadaan bersih supaya lintasan pertama terhitung benar
  for (const id of [1, 2, 3]) cross[id] = {};
  lostTracks = [];
  logEvent('session', `Sesi uji #${activeSession.id} dimulai${row.title ? ': ' + row.title : ''}`);
  broadcastSession();
  res.json({ ok: true, session: sessionSummary(activeSession, true) });
});
app.post('/api/sessions/mark', (req, res) => {
  if (!activeSession) return res.status(409).json({ error: 'Tidak ada sesi yang berjalan' });
  const dir = req.body?.dir;
  if (dir === 'undo') {
    const last = db.prepare("SELECT id, dir FROM crossings WHERE session_id = ? AND source = 'manual' ORDER BY ts DESC LIMIT 1").get(activeSession.id);
    if (!last) return res.status(400).json({ error: 'Belum ada tanda manual' });
    db.prepare('DELETE FROM crossings WHERE id = ?').run(last.id);
    if (last.dir === 'in') activeSession.truth_in--; else activeSession.truth_out--;
  } else if (dir === 'in' || dir === 'out') {
    recordCrossing(Date.now(), dir, 'manual', null, null, null);
    if (dir === 'in') activeSession.truth_in++; else activeSession.truth_out++;
  } else return res.status(400).json({ error: 'dir harus in, out, atau undo' });
  db.prepare('UPDATE sessions SET truth_in = ?, truth_out = ? WHERE id = ?').run(activeSession.truth_in, activeSession.truth_out, activeSession.id);
  broadcastSession();
  res.json({ ok: true, session: sessionSummary(activeSession, true) });
});
app.post('/api/sessions/stop', (req, res) => {
  const r = stopSession(req.body || {});
  if (!r) return res.status(409).json({ error: 'Tidak ada sesi yang berjalan' });
  res.json({ ok: true, session: r });
});
app.delete('/api/sessions/:id', (req, res) => {
  const id = Number(req.params.id);
  if (activeSession?.id === id) return res.status(409).json({ error: 'Hentikan sesi dulu' });
  db.prepare('UPDATE samples SET session_id = NULL, scenario = NULL, truth_inside = NULL WHERE session_id = ?').run(id);
  db.prepare('DELETE FROM crossings WHERE session_id = ?').run(id);
  const r = db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  if (!r.changes) return res.status(404).json({ error: 'Sesi tidak ditemukan' });
  logEvent('session', `Sesi uji #${id} dihapus`);
  res.json({ ok: true });
});
const SESSION_COLS = ['id', 'scenario', 'title', 'time_of_day', 'room_size', 'people', 'activity', 'duration_min', 'start_inside',
  'temp_manual', 'temp_start', 'temp_end', 'temp_min', 'temp_max', 'truth_in', 'det_in', 'truth_out', 'det_out',
  'final_truth', 'final_detected', 'max_detected', 'count_exact', 'count_mae', 'dir_correct', 'dir_wrong', 'dir_missed', 'dir_extra', 'notes'];
function writeSessionsCsv(rows, write) {
  write(['mulai', 'selesai', ...SESSION_COLS].join(',') + '\n');
  for (const r of rows) write([isoOf(r.started), r.ended ? isoOf(r.ended) : '', ...SESSION_COLS.map((c) => csvCell(r[c]))].join(',') + '\n');
  return rows.length;
}
// sesi yang termasuk cakupan: satu sesi, semua sesi, atau yang beririsan dengan rentang waktu
function sessionsIn(s) {
  if (s.sid) return db.prepare('SELECT * FROM sessions WHERE id = ?').all(s.sid);
  if (s.all) return db.prepare('SELECT * FROM sessions ORDER BY id').all();
  return db.prepare('SELECT * FROM sessions WHERE started <= ? AND COALESCE(ended, ?) >= ? ORDER BY id').all(s.to, Date.now(), s.from);
}
// Cocokkan kejadian radar dengan tanda manual operator.
function writeCrossingsCsv(s, write) {
  write('datetime,ts,source,dir,target_id,person,speed_cms,motion,session_id\n');
  let n = 0;
  for (const r of db.prepare(`SELECT ts, source, dir, target_id, person, speed, motion, session_id FROM crossings
      WHERE ts BETWEEN ? AND ?${scopeSql(s)} ORDER BY ts`).iterate(...scopeArgs(s))) {
    write([isoOf(r.ts), r.ts, r.source, r.dir, r.target_id ?? '', r.person ?? '', r.speed ?? '', r.motion ?? '', r.session_id ?? ''].join(',') + '\n');
    n++;
  }
  return n;
}
app.get('/api/sessions.csv', (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="greenbuilding_sesi_uji.csv"');
  writeSessionsCsv(db.prepare('SELECT * FROM sessions WHERE ended IS NOT NULL ORDER BY id').all(), (t) => res.write(t));
  res.end();
});
app.get('/api/sessions/:id/crossings.csv', (req, res) => {
  const id = Number(req.params.id);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="greenbuilding_sesi${id}_lintasan.csv"`);
  writeCrossingsCsv({ from: 0, to: Number.MAX_SAFE_INTEGER, sid: id }, (t) => res.write(t));
  res.end();
});

// Semua data sekaligus dalam satu ZIP
// ZIP sederhana tanpa modul tambahan: tiap file dikompres deflate (dikerjakan di luar thread utama)
async function makeZip(files) {
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const deflate = require('util').promisify(zlib.deflateRaw);
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const comp = await deflate(f.data);
    const crc = zlib.crc32(f.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    parts.push(h, name, comp);
    central.push(c, name);
    offset += h.length + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10);
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, e]);
}

// /api/bundle?from&to | session=<nomor> | session=all  (&bucket&cols&crossed=1 seperti unduhan satuan)
app.get('/api/bundle', async (req, res) => {
  try {
    const s = dataScope(req.query);
    if (!s) return res.status(404).json({ error: req.query.session === 'all' ? 'Belum ada sesi uji' : 'Sesi tidak ditemukan' });
    const ppl = peopleQuery(req.query);
    const files = [], count = {};
    const add = (name, fill) => {
      const out = [];
      count[name] = fill((t) => out.push(t));
      files.push({ name, data: Buffer.from(out.join(''), 'utf8') });
    };
    add('dataset_sensor.csv', (w) => writeSamples(s, { bucket: req.query.bucket, cols: req.query.cols }, 'csv', w));
    add('lintasan_berlabel.csv', (w) => writeTracks(ppl, 'csv', w));
    add('orang.csv', (w) => writePeopleCsv(ppl, w));
    add('lintasan_pintu.csv', (w) => writeCrossingsCsv(s, w));
    add('sesi_uji.csv', (w) => writeSessionsCsv(sessionsIn(s), w));

    const wib = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ') + ' WIB';
    const bucketS = Math.max(0, Number(req.query.bucket) || 0);
    const scope = s.sid ? `Sesi uji #${s.sid}` : s.all ? 'Semua sesi uji' : 'Rentang waktu';
    const readme = `GREEN BUILDING TIM 03 - DATASET
================================
Cakupan  : ${scope}, ${wib(s.from)} s/d ${wib(s.to)}
Diunduh  : ${wib(Date.now())}

Isi ZIP ini
1. dataset_sensor.csv     ${count['dataset_sensor.csv']} baris. Data sensor (suhu, daya, radar, lampu, kipas, jumlah orang),
                          ${bucketS ? `rata-rata per ${bucketS} detik` : 'setiap sampel'}.
2. lintasan_berlabel.csv  ${count['lintasan_berlabel.csv']} baris. Posisi tiap orang 10x per detik dengan label untuk
                          memprediksi masuk/keluar${req.query.crossed === '1' ? ' (hanya orang yang lewat pintu)' : ''}:
                            next_cross        lintasan berikutnya: in = masuk, out = keluar, none = tidak lewat lagi
                            time_to_cross_ms  berapa ms lagi sampai lintasan itu (kosong bila none)
                            door_mm           jarak ke garis pintu (+ = di dalam, - = di luar)
                            x, y, vx, vy      posisi (mm) dan kecepatan (mm/detik) di denah radar
3. orang.csv              ${count['orang.csv']} orang. Ringkasan tiap orang: kapan terlihat, lewat pintu atau tidak (outcome).
4. lintasan_pintu.csv     ${count['lintasan_pintu.csv']} baris. Setiap kali orang melewati pintu:
                          source radar = terdeteksi radar, manual = ditandai operator saat pengujian (kebenaran).
5. sesi_uji.csv           ${count['sesi_uji.csv']} sesi. Pengaturan skenario dan hasil akurasinya.

Penghubung antar file
- person      : nomor orang di lintasan_berlabel, orang, dan lintasan_pintu
- session_id  : nomor sesi di semua file = kolom id di sesi_uji
- ts          : waktu dalam milidetik (epoch). Kolom datetime/mulai/selesai dalam UTC (WIB = UTC+7).
`.replace(/\n/g, '\r\n');
    files.unshift({ name: 'BACA-DULU.txt', data: Buffer.from(readme, 'utf8') });

    const zip = await makeZip(files);
    const name = `greenbuilding_${s.sid ? `sesi${s.sid}` : s.all ? 'semua-sesi-uji' : 'semua'}_${stampOf(s.from)}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Content-Length', zip.length);
    res.end(zip);
  } catch (e) {
    console.error('Gagal membuat ZIP:', e);
    if (!res.headersSent) res.status(500).json({ error: 'Gagal membuat ZIP: ' + e.message });
  }
});

app.post('/api/control', (req, res) => {
  const r = sendCommand(req.body, 'REST');
  res.status(r.ok ? 200 : 503).json(r);
});

// WebSocket
const server = http.createServer(app);
const wssDevice = new WebSocketServer({ noServer: true });
const wssUi = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/device') {
    if (url.searchParams.get('token') !== DEVICE_TOKEN) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    const role = url.searchParams.get('role');
    if (!ROLES.includes(role)) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      return socket.destroy();
    }
    wssDevice.handleUpgrade(req, socket, head, (ws) => wssDevice.emit('connection', ws, req, role));
  } else if (url.pathname === '/ws') {
    wssUi.handleUpgrade(req, socket, head, (ws) => wssUi.emit('connection', ws, req));
  } else {
    socket.destroy();
  }
});

const sockets = new Map();
wssDevice.on('connection', (ws, req, role) => {
  const prev = sockets.get(role);
  sockets.set(role, ws);
  if (prev) prev.terminate();
  const transport = {
    link: 'wifi', name: 'WiFi (' + req.socket.remoteAddress + ')',
    send(s) { if (ws.readyState !== 1) return false; ws.send(s); return true; },
  };
  ws.on('message', (buf) => {
    if (sockets.get(role) !== ws) return;
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    devices.receive(role, transport, msg);
  });
  ws.on('error', () => ws.terminate());
  ws.on('close', () => {
    if (sockets.get(role) === ws) sockets.delete(role);
    devices.disconnect(transport);
  });
});

// Mode USB: setiap port mengenalkan perannya lewat telemetry.role.
const SERIAL_PORT = (process.env.SERIAL_PORT || 'auto').trim();
const SERIAL_BAUD = Number(process.env.SERIAL_BAUD || 460800);
const USB_VIDS = ['10c4', '1a86', '0403', '303a'];
const ports = new Map();
function openUsb(lib, path) {
  if (ports.has(path)) return;
  const port = new lib.SerialPort({ path, baudRate: SERIAL_BAUD, autoOpen: false, hupcl: false });
  ports.set(path, port);
  let timer, role;
  const transport = {
    link: 'usb', name: 'USB (' + path + ')',
    send(s) { if (!port.isOpen) return false; port.write(s + '\n'); return true; },
  };
  function closed() {
    if (ports.get(path) !== port) return;
    clearInterval(timer);
    ports.delete(path);
    devices.disconnect(transport);
    if (port.isOpen) port.close(() => {});
  }
  port.on('close', closed);
  port.on('error', closed);
  port.open((e) => {
    if (e) {
      if (SERIAL_PORT.toLowerCase() !== 'auto') console.warn(`USB: gagal membuka ${path}: ${e.message}`);
      closed();
      return;
    }
    console.log(`USB: membuka ${path} @ ${SERIAL_BAUD}`);
    port.set({ dtr: false, rts: false }, () => {});
    const lines = port.pipe(new lib.ReadlineParser({ delimiter: '\n' }));
    lines.on('data', (line) => {
      if (ports.get(path) !== port) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.type !== 'telemetry' || !ROLES.includes(msg.role)) return;
      role ||= msg.role;
      devices.receive(role, transport, msg);
    });
    const hello = () => transport.send('{"type":"hello"}');
    hello();
    timer = setInterval(hello, 2000);
  });
}

if (SERIAL_PORT.toLowerCase() !== 'off') {
  try {
    const lib = require('serialport');
    async function scanUsb() {
      try {
        const paths = SERIAL_PORT.toLowerCase() === 'auto'
          ? (await lib.SerialPort.list()).filter(p => USB_VIDS.includes(p.vendorId?.toLowerCase())).map(p => p.path)
          : SERIAL_PORT.split(',').map(s => s.trim()).filter(Boolean);
        for (const path of paths) openUsb(lib, path);
      } catch (e) { console.log('Pencarian ESP32 USB gagal:', e.message); }
    }
    scanUsb();
    setInterval(scanUsb, 3000);
  } catch (e) { console.log('Mode USB tidak aktif:', e.message); }
}

function broadcast(obj) {
  const s = JSON.stringify(obj);
  for (const c of wssUi.clients) if (c.readyState === 1) c.send(s);
}

wssUi.on('connection', (ws) => {
  ws.send(JSON.stringify(statePayload()));
  ws.send(JSON.stringify(prediksiPayload()));
  ws.on('message', (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    if (msg.type === 'cmd') {
      const r = sendCommand(msg, 'Dashboard');
      if (!r.ok) ws.send(JSON.stringify({ type: 'error', error: r.error }));
    }
  });
});

// status online/offline tetap dikirim walau tidak ada telemetri
setInterval(devices.expire, 500);
if (klasifikasi) setInterval(() => broadcast(prediksiPayload()), 1000).unref();
setInterval(() => broadcast({ type: 'heartbeat', ...devices.status() }), 2000);

// Penemuan otomatis: umumkan backend ini ke ESP32 di jaringan yang sama
// UDP broadcast "GBBACKEND <port>" tiap 2 detik ke port 41234. ESP32 yang tidak bisa menghubungi
// BACKEND_HOST-nya pindah ke sini, jadi laptop mana pun bisa dipakai tanpa mengubah IP di firmware.
// Matikan dengan DISCOVERY=off di .env.
const DISCOVERY_PORT = 41234;
function startDiscovery() {
  if (String(process.env.DISCOVERY || '').toLowerCase() === 'off') return;
  const os = require('os');
  const sock = require('dgram').createSocket('udp4');
  sock.on('error', (e) => { console.log('Penemuan otomatis tidak aktif:', e.message); sock.close(); });
  sock.bind(0, () => {
    sock.setBroadcast(true);
    const msg = Buffer.from(`GBBACKEND ${PORT}`);
    const send = () => {
      const to = new Set(['255.255.255.255']);
      for (const list of Object.values(os.networkInterfaces())) {
        for (const a of list || []) {
          if (a.family !== 'IPv4' || a.internal) continue;
          const ip = a.address.split('.').map(Number), m = a.netmask.split('.').map(Number);
          to.add(ip.map((b, i) => (b & m[i]) | (~m[i] & 255)).join('.')); // broadcast per jaringan
        }
      }
      for (const t of to) sock.send(msg, DISCOVERY_PORT, t, () => {});
    };
    send();
    setInterval(send, 2000);
  });
}

// Alamat laptop ini untuk dibuka dari HP/laptop lain. Adapter virtual (WSL, VirtualBox, VMware,
// Hyper-V, Bluetooth, hotspot Windows, VPN) diabaikan supaya yang tampil alamat WiFi yang benar.
const VIRTUAL_IF = /vEthernet|VirtualBox|^vboxnet|VMware|^vmnet|Hyper-V|WSL|^docker|^br-|^bridge|^utun|^awdl|^llw|Loopback|Bluetooth|Local Area Connection\*|ZeroTier|Tailscale|^(tun|tap)\d/i;
function lanAddrs(ifs = require('os').networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(ifs)) {
    if (VIRTUAL_IF.test(name)) continue;
    for (const a of list || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || a.address.startsWith('169.254.')) continue;
      out.push({ name, address: a.address });
    }
  }
  const wifi = (n) => (/wi-?fi|wlan|wireless|^en0$/i.test(n) ? 0 : 1);
  return out.sort((a, b) => wifi(a.name) - wifi(b.name));
}
function watchLan() {
  let last = null;
  const check = () => {
    const list = lanAddrs();
    const key = list.map((a) => a.address).join(',');
    if (key === last) return;
    const head = last === null ? '' : `\n[${new Date().toLocaleTimeString('id-ID')}] Alamat laptop berubah (WiFi berganti).\n`;
    last = key;
    console.log(head + (list.length
      ? 'Buka dashboard dari HP/laptop lain di WiFi yang sama:\n' + list.map((a) => `  http://${a.address}:${PORT}   (${a.name})`).join('\n')
      : 'Laptop ini belum tersambung ke WiFi (dashboard hanya bisa dibuka di laptop ini).'));
  };
  check();
  setInterval(check, 3000).unref();
}

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE'
    ? `Port ${PORT} sudah dipakai. Backend Green Building mungkin sudah berjalan di jendela lain.`
    : `Server gagal berjalan: ${e.message}`);
  process.exit(1);
});
server.listen(PORT, process.env.GB_DEMO === '1' ? '127.0.0.1' : process.env.GB_BIND_HOST || undefined, () => {
  firebaseLink.start();
  startDiscovery();
  console.log(`Green Building backend berjalan di http://localhost:${PORT}`);
  console.log(`ESP32 -> ws://<ip-komputer>:${PORT}/device?role=radar|control&token=${DEVICE_TOKEN === 'ganti-token-rahasia' ? DEVICE_TOKEN + '  (GANTI TOKEN INI!)' : '***'}`);
  console.log(`Database: ${DB_PATH} (1 sampel / ${SAMPLE_MS} ms)`);
  if (process.env.GB_DEMO !== '1') watchLan();
});
