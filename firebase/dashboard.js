'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {parseEnv} = require('node:util');
const {konfigurasi, ringkas, kirim} = require('./sinkron');
const {cabang, rapikan} = require('./prediksi');

module.exports = function dashboard(state, port, onPrediksi = () => {}, hasilLokal = null) {
  const file = path.join(__dirname, '.env');
  const env = {...(fs.existsSync(file) ? parseEnv(fs.readFileSync(file,'utf8')) : {}), ...process.env};
  const mode = env.GB_FIREBASE || 'off';
  const status = {mode, last:null, ok:false, message:'Nonaktif'};
  let cfg, db, app, sdk, busy = false, seen = false;
  // Prediksi model dibaca dari cabang terpisah. Firebase mengabari setiap kali isinya berubah.
  let prediksi = null, sidik = 'null';
  function terima(raw) {
    const baru = rapikan(raw), s = JSON.stringify(baru);
    if (s === sidik) return;
    prediksi = baru;
    sidik = s;
    onPrediksi();
  }
  function notify(message, ok=false) {
    if (status.message !== message) console.log('[Firebase]',message);
    Object.assign(status,{ok,message});
  }
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const snapshot = state();
      const data = ringkas(snapshot,cfg.sumber);
      if (!seen && !data.radar_online && !data.kontrol_online && !(hasilLokal && cfg.sumber === 'alat')) {
        notify('Menunggu perangkat');
        return;
      }
      const lokal = cfg.sumber === 'alat' && hasilLokal ? hasilLokal(snapshot) : null;
      await kirim(db,cfg,data,lokal);
      seen = true;
      status.last = data.sinkron_ms;
      notify('Tersimpan',true);
    } catch (err) {
      if (err.code === 'FIREBASE_TIMEOUT') notify('Koneksi lambat · mencoba lagi');
      else if (err.code === 'PERMISSION_DENIED') notify('Akses Firebase ditolak');
      else notify('Gagal sinkronisasi · mencoba lagi');
      // Buang koneksi dan antrean tulis yang belum diakui.
      if (app) await sdk.deleteApp(app).catch(()=>{});
      app = null;
      db = null;
    } finally { busy = false; }
  }
  function connect() {
    if (busy) return;
    try {
      if (!db) {
        const options = {projectId:cfg.projectId, databaseURL:cfg.databaseURL};
        if (cfg.cloud) options.credential = sdk.applicationDefault();
        app = sdk.initializeApp(options,'dashboard');
        db = require('firebase-admin/database').getDatabase(app);
        // Pendengar ikut hilang bersama app saat sambungan dibuang, jadi dipasang lagi di sini.
        if (cfg.sumber !== 'alat' || !hasilLokal) {
          db.ref(cabang(cfg.sumber)).on('value', snap => terima(snap.val()), () => terima(null));
        }
      }
      void tick();
    } catch { notify('Periksa konfigurasi'); }
  }
  function start() {
    if (mode === 'off') return;
    const demo = process.env.GB_DEMO === '1';
    if (mode === 'emulator' && demo) {
      process.env.FIREBASE_DATABASE_EMULATOR_HOST = '127.0.0.1:9000';
      cfg = konfigurasi('emulator');
      cfg.detik = 5;
    } else if (mode === 'cloud' && !demo && env.SUMBER === 'alat') {
      if (!env.DEVICE_TOKEN || env.DEVICE_TOKEN === 'ganti-token-rahasia')
        return notify('Ganti token ESP32');
      try {
        cfg = konfigurasi('sinkron',{...env,PORT_BACKEND:port});
        if (cfg.databaseURL !== env.FIREBASE_ALLOWED_DATABASE_URL)
          return notify('Periksa tujuan Firebase');
        if (env.GOOGLE_APPLICATION_CREDENTIALS)
          process.env.GOOGLE_APPLICATION_CREDENTIALS = env.GOOGLE_APPLICATION_CREDENTIALS;
      } catch { return notify('Periksa konfigurasi'); }
    } else return notify('Mode tidak cocok');
    status.path = cfg.tujuan;
    status.prediksiPath = cabang(cfg.sumber);
    try { sdk = require('firebase-admin/app'); }
    catch { return notify('Instal firebase-admin'); }
    notify('Menghubungkan…');
    function mulai() {
      connect();
      setInterval(connect,cfg.detik * 1000).unref();
    }
    if (cfg.cloud && env.FIREBASE_DNS_FALLBACK !== 'off') {
      return require('./dns-cadangan').denganDnsCadangan(cfg.databaseURL, mulai);
    }
    mulai();
  }
  return {start,status:()=>({...status}),prediksi:()=>prediksi};
};
