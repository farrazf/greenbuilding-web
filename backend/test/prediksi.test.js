const test = require('node:test');
const assert = require('node:assert/strict');
const { rapikan, cabang } = require('../../firebase/prediksi');
const { predictionView } = require('../public/prediksi');
const contoh = require('../../firebase/contoh_prediksi.json');

const NOW = Date.parse('2026-12-14T15:00:00+07:00');
const kipas = { kipas_pct: 70, dibuat_ms: NOW - 4000, model: 'Decision Tree', mode: 'lapangan', suhu_c: 29.1, jumlah_orang: 2 };
const tren = {
  ...contoh[0].keluaran, dibuat_ms: NOW - 15 * 3600e3,
  mulai: '2026-12-14T00:00:00+07:00', sampai_eksklusif: '2026-12-15T00:00:00+07:00',
};
const fb = { mode: 'cloud', ok: true, message: 'Tersimpan', prediksiPath: cabang('alat') };
const state = (speed) => ({ devices: { control: { online: true } }, data: { fan: { speed } } });

test('Cabang prediksi terpisah dari terkini', () => {
  assert.equal(cabang('alat'), 'greenbuilding/tim03/alat/prediksi');
});

test('Rapikan menyimpan kolom yang dikenal saja', () => {
  const p = rapikan({ kipas: { ...kipas, token: 'rahasia' }, tren_energi: tren, lain: 1 }, NOW);
  assert.deepEqual(Object.keys(p), ['kipas', 'tren_energi']);
  assert.deepEqual(p.kipas, kipas);
  assert.equal(p.tren_energi.prediksi, 'Naik');
  assert.equal(p.tren_energi.mulai_ms, Date.parse(tren.mulai));
  assert.equal(p.tren_energi.batas_atas_wh, 22);
});

test('Rapikan menolak nilai yang tidak wajar', () => {
  assert.equal(rapikan(null, NOW), null);
  assert.equal(rapikan('teks', NOW), null);
  assert.equal(rapikan({ kipas: { ...kipas, kipas_pct: 140 } }, NOW), null);
  assert.equal(rapikan({ kipas: { ...kipas, kipas_pct: '70' } }, NOW), null);
  assert.equal(rapikan({ kipas: { ...kipas, dibuat_ms: undefined } }, NOW), null);
  assert.equal(rapikan({ kipas: { ...kipas, dibuat_ms: NOW + 86400e3 } }, NOW), null);
  assert.equal(rapikan({ tren_energi: { ...tren, prediksi: 'Melonjak' } }, NOW), null);
  assert.equal(rapikan({ tren_energi: { ...tren, sampai_eksklusif: tren.mulai } }, NOW), null);
  // Kolom pelengkap yang salah dikosongkan, prediksinya tetap dipakai.
  const p = rapikan({ kipas: { ...kipas, suhu_c: 900, jumlah_orang: 2.5, mode: 'acak', model: 'x'.repeat(200) } }, NOW);
  assert.equal(p.kipas.suhu_c, null);
  assert.equal(p.kipas.jumlah_orang, null);
  assert.equal(p.kipas.mode, null);
  assert.equal(p.kipas.model.length, 60);
});

test('Keempat contoh kontrak tren energi diterima', () => {
  for (const { keluaran } of contoh) {
    const p = rapikan({ tren_energi: keluaran }, NOW);
    assert.equal(p.tren_energi.status, keluaran.status);
    assert.equal(p.tren_energi.prediksi, keluaran.prediksi ?? undefined);
    assert.equal(p.tren_energi.mode, 'simulasi');
  }
});

test('Kipas: bandingkan saran model dengan kipas sekarang', () => {
  const p = rapikan({ kipas }, NOW);
  const sama = predictionView(p, state(70), fb, NOW).kipas;
  assert.equal(sama.level, 'ok');
  assert.equal(sama.title, 'Model menyarankan kipas 70%');
  assert.match(sama.detail, /Dihitung dari 29,1 °C dan 2 orang\. Kipas sudah sama/);
  assert.match(sama.meta, /Dikirim pukul 14\.59\.56 WIB, 4 detik lalu\. Model: Decision Tree\./);
  assert.equal(sama.simulasi, false);
  const beda = predictionView(p, state(40), fb, NOW).kipas;
  assert.deepEqual([beda.want, beda.now], [70, 40]);
  assert.match(beda.detail, /berbeda 30 poin/);
  const tanpa = predictionView(p, { devices: { control: { online: false } }, data: { fan: { speed: 40 } } }, fb, NOW).kipas;
  assert.equal(tanpa.now, null);
  assert.match(tanpa.detail, /belum diketahui/);
  assert.equal(predictionView(rapikan({ kipas: { ...kipas, kipas_pct: 0 } }, NOW), state(0), fb, NOW).kipas.title, 'Model menyarankan kipas mati');
});

test('Kipas: prediksi lama ditandai tertinggal', () => {
  const p = rapikan({ kipas: { ...kipas, dibuat_ms: NOW - 10 * 60e3 } }, NOW);
  const v = predictionView(p, state(70), fb, NOW).kipas;
  assert.equal(v.level, 'stale');
  assert.match(v.meta, /Belum ada prediksi baru sejak pukul 14\.50\.00 WIB/);
});

test('Tren energi: berlaku, belum lengkap, dan sudah lewat', () => {
  const p = rapikan({ tren_energi: tren }, NOW);
  const v = predictionView(p, null, fb, NOW).tren;
  assert.equal(v.trend, 'Naik');
  assert.equal(v.simulasi, true);
  assert.equal(v.title, 'Tren hari ini dibanding kemarin');
  assert.match(v.detail, /Kemarin 20 Wh\. Disebut stabil bila 18 sampai 22 Wh\./);
  assert.match(v.meta, /Berlaku 14 Des.* 00\.00 sampai 15 Des.* 00\.00 WIB\. Model: RF dengan kalender\./);

  const kurang = predictionView(rapikan({ tren_energi: { ...contoh[3].keluaran, mulai: tren.mulai, sampai_eksklusif: tren.sampai_eksklusif } }, NOW), null, fb, NOW).tren;
  assert.equal(kurang.title, 'Menunggu data energi satu hari penuh');
  assert.equal(kurang.trend, undefined);

  const besok = predictionView(p, null, fb, NOW + 86400e3).tren;
  assert.equal(besok.level, 'stale');
  assert.equal(besok.trend, undefined);
  assert.match(besok.detail, /berlaku untuk 14 Desember \(Naik\)/);
});

test('Tanpa prediksi: jelaskan penyebabnya', () => {
  const kosong = predictionView(null, null, fb, NOW);
  assert.equal(kosong.note, null);
  assert.equal(kosong.kipas.level, 'empty');
  assert.match(kosong.kipas.detail, /greenbuilding\/tim03\/alat\/prediksi\/kipas/);
  assert.match(kosong.tren.detail, /greenbuilding\/tim03\/alat\/prediksi\/tren_energi/);
  assert.match(predictionView(null, null, { mode: 'off', ok: false, message: 'Nonaktif' }, NOW).note, /belum diaktifkan/);
  assert.match(predictionView(null, null, { mode: 'cloud', ok: false, message: 'Gagal sinkronisasi' }, NOW).note, /Gagal sinkronisasi/);
  assert.match(predictionView(null, null, null, NOW).note, /Memeriksa/);
});
