'use strict';
// Inferensi lokal. Berkas model berisi pohon dan probabilitas daun hasil greenbuilding-ml/ekspor_demo.py.
const { readFileSync } = require('node:fs');
const { gunzipSync } = require('node:zlib');
const { join } = require('node:path');
const model = JSON.parse(gunzipSync(readFileSync(join(__dirname, 'model-demo.json.gz'))));
const JAM = 3600000, HARI = 24 * JAM, WIB = 7 * JAM;
const LIMA_MENIT = 300000, BATAS_JEDA = 5000;
const awalWib = ms => Math.floor((ms + WIB) / HARI) * HARI - WIB;
const isoWib = ms => new Date(ms + WIB).toISOString().slice(0, 10) + 'T00:00:00+07:00';

function pilih(nama, x) {
  const { kelas, fitur, pohon } = model[nama];
  if (x.length !== fitur.length || !x.every(Number.isFinite)) throw Error('Fitur tidak valid');
  // scikit-learn mengubah fitur menjadi float32 sebelum menelusuri setiap pohon.
  const nilai = x.map(Math.fround);
  const jumlah = kelas.map(() => 0);
  for (const tree of pohon) {
    let n = tree[0];
    while (n.length === 4) n = tree[nilai[n[0]] <= n[1] ? n[2] : n[3]];
    for (let i = 0; i < jumlah.length; i++) jumlah[i] += n[0][i];
  }
  return kelas[jumlah.indexOf(Math.max(...jumlah))];
}

const orangValid = x => Number.isInteger(x) && x >= 0 && x <= 5;
const suhuValid = x => Number.isFinite(x) && x >= 20 && x <= 40;
const dayaValid = x => Number.isFinite(x) && x >= 0;

function kendala(s, now) {
  if (s.demo !== false) return 'simulasi';
  for (const role of ['radar', 'control']) {
    const d = s.devices?.[role];
    if (!d?.online || !Number.isFinite(d.lastSeen) || d.lastSeen > now || now - d.lastSeen >= 5000)
      return 'papan_offline';
  }
  const d = s.data;
  if (d?.radarOk !== true) return 'radar';
  if (d.env?.override != null) return 'suhu_uji';
  if (!Number.isFinite(d.env?.temp)) return 'suhu';
  if (!orangValid(d.occupancy) || !suhuValid(d.env.temp)) return 'luar_rentang';
  return null;
}

function saranKipas(s, now) {
  const alasan = kendala(s, now);
  const k = { model: 'Random Forest kipas', mode: 'lapangan', dibuat_ms: now };
  if (alasan) return { ...k, status: 'menunggu', alasan };
  const d = s.data;
  return { ...k, status: 'ok', suhu_c: d.env.temp, jumlah_orang: d.occupancy,
    kipas_pct: pilih('kipas', [d.env.temp, d.occupancy]),
    radar_ms: s.devices.radar.lastSeen, kontrol_ms: s.devices.control.lastSeen };
}

function hariKosong() {
  return { mWms: 0, durasi: 0, perJam: Array(24).fill(0) };
}

function catat(hari, awal, a, b, mw) {
  // Potong interval di batas jam WIB untuk mengukur cakupan masing-masing jam.
  while (a < b) {
    const jam = Math.floor((a - awal) / JAM);
    const akhir = Math.min(b, awal + (jam + 1) * JAM);
    hari.perJam[jam] += akhir - a;
    hari.durasi += akhir - a;
    hari.mWms += mw * (akhir - a);
    a = akhir;
  }
}

function kelasHarian(awal, wh) {
  const hari = (new Date(awal + WIB).getUTCDay() + 6) % 7; // Senin = 0, sama dengan pandas
  return { hari, sebelumnya_wh: wh, prediksi: pilih('harian', [hari, wh]),
    batas_bawah_wh: 0.9 * wh, batas_atas_wh: 1.1 * wh };
}

function simulasiEnergi(tren) {
  // Rata-rata INA219, kondisi 0_0 dan 1_0 di greenbuilding-ml/tren_energi/kalibrasi.json.
  // Kipas mati pada semua skenario. Tidak ada pengisian celah rekaman alat.
  const mati = 215.2972972972973, menyala = 1826.056338028169;
  const skenario = [4, 12, 16, 20].map(jam => {
    const wh = (jam * menyala + (24 - jam) * mati) / 1000;
    return { lampu_jam: jam, ...kelasHarian(tren.mulai_ms, wh) };
  });
  return { mode: 'simulasi', model: tren.model, horizon_jam: 24,
    mulai_ms: tren.mulai_ms, sampai_ms: tren.sampai_ms, skenario };
}

function prakiraan(awal, kemarin, now) {
  const jam = kemarin.perJam.filter(v => v === JAM).length;
  const dasar = {
    model: 'Random Forest 24 jam tanpa kalender', mode: 'lapangan', dibuat_ms: now,
    mulai: isoWib(awal), sampai_eksklusif: isoWib(awal + HARI), zona: 'Asia/Jakarta',
    mulai_ms: awal, sampai_ms: awal + HARI, horizon_jam: 24,
    jam_lengkap: jam, cakupan_kemarin_ms: kemarin.durasi,
  };
  if (jam !== 24) return { ...dasar, status: 'riwayat_belum_lengkap', prediksi: null };
  return { ...dasar, status: 'ok', ...kelasHarian(awal, kemarin.mWms / 3.6e9) };
}

// Muat kemarin dan hari ini sekali, kemudian hanya baca sampel baru.
// Daya awal berlaku hingga bacaan berikutnya, maksimal 5 detik. Jangan
// mengisi waktu mati, menambah meter kumulatif atau memakai daya masa depan.
function buatKlasifikasi(db) {
  const query = db.prepare('SELECT ts, power_mw FROM samples WHERE ts > ? AND ts <= ? ORDER BY ts');
  let awal, kemarin, kini, sebelum, tren, simulasi, terakhir, pendek;
  return function hitung(s, now = Date.now()) {
    if (s.demo !== false) return null;
    const hari = awalWib(now);
    if (awal !== hari || now < terakhir) {
      awal = hari;
      kemarin = hariKosong();
      kini = hariKosong();
      pendek = [];
      tren = sebelum = null;
    }
    terakhir = now;
    const batas = sebelum?.ts ?? awal - HARI - BATAS_JEDA - 1;
    const lama = kemarin.durasi;
    for (const r of query.iterate(batas, now)) {
      if (sebelum && r.ts - sebelum.ts <= BATAS_JEDA &&
          dayaValid(r.power_mw) && dayaValid(sebelum.power_mw)) {
        const a = sebelum.ts, b = r.ts, mw = sebelum.power_mw;
        if (a < awal) catat(kemarin, awal - HARI, Math.max(a, awal-HARI), Math.min(b, awal), mw);
        if (b > awal) catat(kini, awal, Math.max(a, awal), b, mw);
        if (b > now - LIMA_MENIT - BATAS_JEDA) pendek.push({a, b, mw});
      }
      sebelum = r;
    }
    if (!tren || lama !== kemarin.durasi) {
      tren = prakiraan(awal, kemarin, now);
      simulasi = tren.status === 'riwayat_belum_lengkap' ? simulasiEnergi(tren) : null;
    }
    const control = s.devices?.control;
    const daya = s.data?.power?.power;
    const aktif = control?.online === true && Number.isFinite(control.lastSeen) &&
      control.lastSeen <= now && now - control.lastSeen < BATAS_JEDA &&
      s.data?.sensors?.ina219 !== false && dayaValid(daya);
    const akhir = sebelum?.ts;
    const sejak = (akhir ?? now) - LIMA_MENIT;
    while (pendek.length && pendek[0].b <= sejak) pendek.shift();
    let durasi = 0, energi = 0;
    if (aktif && now - akhir < BATAS_JEDA) {
      for (const v of pendek) {
        const dt = v.b - Math.max(v.a, sejak);
        durasi += dt;
        energi += dt * v.mw;
      }
    }
    const aktual = {
      mode: 'lapangan', status: aktif ? 'ok' : 'menunggu', mulai_ms: awal,
      sensor_ms: aktif ? control.lastSeen : null, daya_mw: aktif ? daya : null,
      hari_ini_wh: kini.durasi ? kini.mWms / 3.6e9 : null, cakupan_ms: kini.durasi,
      per_jam_ms: kini.perJam.slice(), akhir_sampel_ms: akhir ?? null,
      lima_menit_wh: durasi === LIMA_MENIT ? energi / 3.6e9 : null,
    };
    const hasil = { kipas: saranKipas(s, now), energi_aktual: aktual, tren_energi: tren };
    if (simulasi) hasil.simulasi_energi = simulasi;
    return hasil;
  };
}

module.exports = { buatKlasifikasi, pilih, awalWib };
