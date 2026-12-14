'use strict';
// Validasi contoh eksternal untuk emulator. Pada alat, server menghitung dan mengirim
// hasil lokal sendiri melalui backend/klasifikasi.js. Lihat PREDIKSI.md.
const root = 'greenbuilding/tim03';
const TREN = ['Naik', 'Stabil', 'Turun'];
const AWAL = Date.UTC(2024, 0, 1);

const cabang = (sumber) => root + '/' + sumber + '/prediksi';
const teks = (v, max = 60) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const angka = (v, min, max) => (Number.isFinite(v) && v >= min && v <= max ? v : null);
const mode = (v) => (v === 'simulasi' || v === 'lapangan' ? v : null);
// Jam pembuat prediksi boleh sedikit lebih cepat dari jam server, tetapi tidak sampai berhari-hari.
const dibuat = (v, now) => (Number.isFinite(v) && v > AWAL && v < now + 3600e3 ? Math.round(v) : null);
const iso = (v) => {
  const ms = typeof v === 'string' && v.length <= 40 ? Date.parse(v) : NaN;
  return Number.isFinite(ms) && ms > AWAL ? ms : null;
};

function kipas(k, now) {
  if (!k || typeof k !== 'object') return null;
  const pct = angka(k.kipas_pct, 0, 100), ts = dibuat(k.dibuat_ms, now);
  if (pct === null || ts === null) return null;
  const orang = angka(k.jumlah_orang, 0, 50);
  return {
    kipas_pct: Math.round(pct), dibuat_ms: ts, model: teks(k.model), mode: mode(k.mode),
    suhu_c: angka(k.suhu_c, -20, 80), jumlah_orang: Number.isInteger(orang) ? orang : null,
  };
}

// Keluaran model tren energi mengikuti ml/kontrak.md, ditambah dibuat_ms.
function trenEnergi(t, now) {
  if (!t || typeof t !== 'object') return null;
  const mulai = iso(t.mulai), sampai = iso(t.sampai_eksklusif);
  if (mulai === null || sampai === null || sampai <= mulai) return null;
  const dasar = { mulai_ms: mulai, sampai_ms: sampai, dibuat_ms: dibuat(t.dibuat_ms, now), mode: mode(t.mode) };
  if (t.status === 'riwayat_belum_lengkap') return { status: t.status, ...dasar };
  if (t.status !== 'ok' || !TREN.includes(t.prediksi)) return null;
  return {
    status: 'ok', prediksi: t.prediksi, ...dasar, model: teks(t.model),
    sebelumnya_wh: angka(t.sebelumnya_wh, 0, 1e7),
    batas_bawah_wh: angka(t.batas_bawah_wh, 0, 1e7), batas_atas_wh: angka(t.batas_atas_wh, 0, 1e7),
  };
}

function rapikan(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const hasil = {};
  const k = kipas(raw.kipas, now), t = trenEnergi(raw.tren_energi, now);
  if (k) hasil.kipas = k;
  if (t) hasil.tren_energi = t;
  return k || t ? hasil : null;
}

module.exports = { cabang, rapikan };
