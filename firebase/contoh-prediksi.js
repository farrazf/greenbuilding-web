'use strict';
// Data contoh untuk emulator dan cabang simulasi. Jangan menimpa hasil lapangan.
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { setTimeout: jeda } = require('node:timers/promises');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const { konfigurasi } = require('./sinkron');
const { cabang } = require('./prediksi');
const contoh = require('./contoh_prediksi.json');

const CLOUD = process.argv[2] === 'cloud', HAPUS = CLOUD && process.argv[3] === 'hapus';
const BATAS_CLOUD_MS = 30 * 60e3;

async function kipas(c) {
  // Backend yang sedang mati atau di-restart bukan alasan berhenti: lewati putaran ini, coba lagi nanti.
  let s;
  try {
    const r = await fetch('http://127.0.0.1:' + c.port + '/api/state', { signal: AbortSignal.timeout(4000), redirect: 'error' });
    s = await r.json();
  } catch { console.log(new Date().toLocaleTimeString('id-ID'), 'backend belum menjawab, dicoba lagi'); return null; }
  if (s.demo !== (c.sumber === 'simulasi')) throw Error('Backend di port ' + c.port + ' tidak cocok dengan SUMBER.');
  const d = s.data || {}, st = d.settings || {};
  const suhu = d.env?.override ?? d.env?.temp, orang = d.occupancy;
  if (!Number.isFinite(suhu) || !Number.isInteger(orang)) return null;
  const panas = suhu >= (st.fanTempOn ?? 28), ramai = orang >= (st.crowdCount ?? 3);
  const pct = !orang ? 0 : panas ? (ramai ? st.fanFast ?? 100 : st.fanMid ?? 70) : (ramai ? st.fanSlow ?? 40 : 0);
  return {
    kipas_pct: pct, dibuat_ms: Date.now(), mode: 'simulasi', model: 'Contoh aturan ambang (bukan model)',
    suhu_c: Math.round(suhu * 10) / 10, jumlah_orang: orang,
  };
}

// Contoh pertama dari ml/contoh_prediksi.json, digeser supaya berlaku hari ini (WIB).
function tren() {
  const hari = (ms) => new Date(ms + 7 * 3600e3).toISOString().slice(0, 10);
  const now = Date.now();
  return {
    ...contoh[0].keluaran, dibuat_ms: now,
    mulai: hari(now) + 'T00:00:00+07:00', sampai_eksklusif: hari(now + 86400e3) + 'T00:00:00+07:00',
  };
}

function sambungan() {
  if (!CLOUD) {
    if (process.argv[2]) throw Error('Pilihan yang dikenal hanya: cloud, cloud hapus.');
    process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';
    const c = konfigurasi('emulator');
    return { c, options: { projectId: c.projectId, databaseURL: c.databaseURL } };
  }
  const env = parseEnv(fs.readFileSync(path.join(__dirname, '.env'), 'utf8'));
  const c = konfigurasi('sinkron', env);
  if (c.sumber === 'alat' && !HAPUS) throw Error('Contoh dinonaktifkan untuk alat fisik. Gunakan emulator.');
  if (env.GOOGLE_APPLICATION_CREDENTIALS) process.env.GOOGLE_APPLICATION_CREDENTIALS = env.GOOGLE_APPLICATION_CREDENTIALS;
  const { applicationDefault } = require('firebase-admin/app');
  return { c, options: { projectId: c.projectId, databaseURL: c.databaseURL, credential: applicationDefault() } };
}

async function main() {
  const { c, options } = sambungan();
  const app = initializeApp(options, 'contoh-prediksi');
  let jalan = true;
  process.once('SIGINT', () => { jalan = false; });
  process.once('SIGTERM', () => { jalan = false; });
  try {
    const ref = getDatabase(app).ref(cabang(c.sumber));
    // Tanpa batas waktu, sambungan yang tertahan membuat skrip diam tanpa pesan.
    const batas = jeda(20000, null, { ref: false }).then(() => { throw Error('Firebase tidak menjawab dalam 20 detik. Coba jalankan lagi.'); });
    const ada = (await Promise.race([ref.get(), batas])).val() || {};
    const lapangan = ['kipas', 'tren_energi'].filter((k) => ada[k]?.mode === 'lapangan');
    if (HAPUS) {
      for (const k of ['kipas', 'tren_energi']) if (ada[k]?.mode === 'simulasi') await ref.child(k).remove();
      return console.log('Contoh simulasi dihapus dari', cabang(c.sumber));
    }
    if (lapangan.length) throw Error('Sudah ada prediksi model (' + lapangan.join(', ') + '). Contoh tidak ditulis.');
    await ref.child('tren_energi').set(tren());
    const sampai = CLOUD ? Date.now() + BATAS_CLOUD_MS : Infinity;
    console.log('Contoh prediksi dikirim ke', CLOUD ? 'cloud:' : 'emulator:', cabang(c.sumber),
      CLOUD ? '(berhenti sendiri setelah 30 menit)' : '(Ctrl+C untuk berhenti)');
    while (jalan && Date.now() < sampai) {
      const k = await kipas(c);
      if (k) { await ref.child('kipas').set(k); console.log(new Date().toLocaleTimeString('id-ID'), 'kipas', k.kipas_pct + '%'); }
      await jeda(5000);
    }
  } finally { await deleteApp(app); }
}
main().catch((e) => { console.error('Berhenti.', String(e.message).split('\n')[0]); process.exitCode = 1; });
