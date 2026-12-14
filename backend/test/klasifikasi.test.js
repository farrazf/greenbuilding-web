'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { buatKlasifikasi, pilih, awalWib } = require('../klasifikasi');
const { predictionView } = require('../public/prediksi');
const now = Date.parse('2026-12-14T13:00:00+07:00');

function alat() {
  return { demo: false, devices: { radar: { online: true, lastSeen: now-180 },
    control: { online: true, lastSeen: now-500 } }, data: {
    radarOk: true, occupancy: 2, env: { temp: 29, override: null }, power: { power: 2300 },
    fan: { speed: 70 }, lamp: { on: true }, sensors: { ina219: true } } };
}
function siapkan(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE samples(ts INTEGER PRIMARY KEY, power_mw, occupancy, temp, temp_override, lamp_on, fan_speed)');
  const isi = db.prepare('INSERT INTO samples VALUES (?, 2300, 2, 29, NULL, 1, 70)');
  for (let i = 0; i < 300; i++) isi.run(now - i * 1000);
  return { db, hitung: buatKlasifikasi(db) };
}

test('RF menghasilkan empat kelas termasuk batas 28 °C dan mengabaikan speed aktual untuk saran', t => {
  assert.deepEqual([[25,1],[25,3],[28,1],[28,3],[29,0]].map(x => pilih('kipas', x)), [0,40,70,100,0]);
  const { hitung } = siapkan(t);
  const s = alat();
  s.data.fan.speed = 0;
  assert.equal(hitung(s, now).kipas.kipas_pct, 70);
  s.data.occupancy = 3;
  assert.equal(hitung(s, now).kipas.kipas_pct, 100);
});

const HARI = 86400000;
const awal = Date.parse('2026-12-14T00:00:00+07:00');
function isiHari(db, mw = 1000) {
  db.exec('DELETE FROM samples');
  // Tiap 5 detik, termasuk kedua batas hari.
  db.prepare(`WITH RECURSIVE s(t) AS (VALUES(?) UNION ALL SELECT t+5000 FROM s WHERE t < ?)
    INSERT INTO samples(ts,power_mw) SELECT t,? FROM s`).run(awal-HARI, awal, mw);
}

test('Tahan saran kipas untuk kondisi tak layak, energi tetap independen dari radar', t => {
  const { hitung } = siapkan(t);
  assert.equal(hitung({...alat(),demo:true},now),null);
  for (const ubah of [s => s.devices.radar.online = false, s => s.data.radarOk = false,
    s => s.data.env.override = 30, s => s.data.env.temp = null, s => s.data.env.temp = 41,
    s => s.data.occupancy = 6, s => s.data.occupancy = 1.5]) {
    const s = alat();
    ubah(s);
    const p = hitung(s, now);
    assert.equal(p.kipas.status,'menunggu');
    assert.equal(p.kipas.kipas_pct,undefined);
    assert.equal(p.energi_aktual.daya_mw,2300);
  }
});

test('Pengukuran parsial dan lima menit memakai integral waktu tanpa memprediksi sensor yang hilang', t => {
  const { db, hitung } = siapkan(t);
  const s = alat();
  db.prepare('INSERT INTO samples(ts,power_mw) VALUES(?,2300)').run(now-300000);
  db.prepare('INSERT INTO samples(ts,power_mw) VALUES(?,9900)').run(now+2000);
  const p = hitung(s, now);
  assert.equal(p.energi_aktual.hari_ini_wh, 2300*300000/3.6e9);
  assert.equal(p.energi_aktual.lima_menit_wh, p.energi_aktual.hari_ini_wh);
  assert.equal(p.energi_aktual.cakupan_ms,300000);
  assert.equal(p.tren_energi.status,'riwayat_belum_lengkap');
  assert.equal(p.tren_energi.prediksi,null);
  assert.ok(!('tren_5menit' in p));
  assert.equal(hitung(s,now+2000).energi_aktual.hari_ini_wh,2300*302000/3.6e9);
  s.data.sensors.ina219=false;
  const q = hitung(s,now+2000);
  assert.equal(q.energi_aktual.daya_mw,null);
  assert.equal(q.energi_aktual.lima_menit_wh,null);
  assert.equal(q.kipas.status,'ok');
});

test('00.00 WIB memakai hanya Wh kemarin, tetap satu hasil saat daya hari ini berubah', t => {
  const { db, hitung } = siapkan(t);
  isiHari(db);
  db.prepare('UPDATE samples SET power_mw=2222 WHERE ts=?').run(awal);
  db.prepare('INSERT INTO samples(ts,power_mw) VALUES(?,3000)').run(awal+1000);
  assert.equal(awalWib(awal-1),awal-HARI);
  assert.equal(hitung(alat(),awal-1).tren_energi.status,'riwayat_belum_lengkap');
  const p = hitung(alat(), awal);
  const f = p.tren_energi;
  assert.equal(f.status,'ok');
  assert.equal(f.jam_lengkap,24);
  assert.equal(f.hari,0);
  assert.equal(f.sebelumnya_wh,24);
  assert.equal(f.prediksi,pilih('harian',[0,24]));
  assert.equal(f.mulai,'2026-12-14T00:00:00+07:00');
  assert.equal(f.sampai_eksklusif,'2026-12-15T00:00:00+07:00');
  const q = hitung(alat(),awal+1000);
  assert.equal(q.energi_aktual.hari_ini_wh,2222/3600000);
  assert.equal(q.tren_energi.dibuat_ms,f.dibuat_ms);
  assert.equal(q.tren_energi.sebelumnya_wh,24);
  assert.equal(hitung(alat(),awal+HARI).tren_energi.prediksi,null);
});

test('Pisah energi di tengah malam, abaikan jeda dan tahan klasifikasi bila satu interval hilang', t => {
  const { db } = siapkan(t);
  isiHari(db);
  db.exec('UPDATE samples SET ts=ts-2000');
  const hitung = buatKlasifikasi(db);
  assert.equal(hitung(alat(),awal).tren_energi.prediksi,null);
  db.prepare('INSERT INTO samples(ts,power_mw) VALUES(?,9000)').run(awal+3000);
  const p = hitung(alat(),awal+3000);
  assert.equal(p.tren_energi.sebelumnya_wh,24);
  assert.equal(p.energi_aktual.cakupan_ms,3000);
  assert.equal(p.energi_aktual.hari_ini_wh,3000/3600000);
  for (const sql of ['UPDATE samples SET power_mw=NULL WHERE ts=?', 'DELETE FROM samples WHERE ts=?']) {
    db.prepare(sql).run(awal-7000);
    const f = buatKlasifikasi(db)(alat(),awal+3000).tren_energi;
    assert.equal(f.jam_lengkap,23);
    assert.equal(f.prediksi,null);
    assert.equal(f.cakupan_kemarin_ms,HARI-10000);
  }
});

test('Tampilan menandai data sebagian, memisahkan prakiraan hari ini dan menyembunyikan daya lama', t => {
  const { db, hitung } = siapkan(t);
  isiHari(db);
  const s = alat();
  const p = { mesin:'backend', ...hitung(s,now) };
  const tampilan = (umur = 0) => predictionView(p,s,{mode:'cloud',ok:false},now+umur);
  assert.equal(tampilan().kipas.want,70);
  assert.equal(tampilan().tren.trend,p.tren_energi.prediksi);
  assert.equal(tampilan().aktual.daya,'2,3 W');
  assert.match(tampilan().aktual.cakupan,/Data sebagian/);
  assert.match(tampilan().note,/tertunda/);
  assert.equal(tampilan(6000).aktual.daya,'–');
  assert.equal(tampilan(6000).kipas.want,undefined);
  assert.equal(tampilan(HARI).tren.trend,undefined);
  p.tren_energi.mode='simulasi';
  assert.equal(tampilan().tren.trend,undefined);
});

test('Kartu memakai satu hasil simulasi tanpa pilihan durasi atau penjelasan riwayat', t => {
  const {db,hitung} = siapkan(t);
  const s = alat(), p = { mesin: 'backend', ...hitung(s,now) };
  const sim = p.simulasi_energi;
  assert.equal(sim.mode,'simulasi');
  assert.equal(sim.horizon_jam,24);
  assert.equal(sim.model,p.tren_energi.model);
  assert.equal(p.tren_energi.prediksi,null);
  assert.equal(p.tren_energi.mode,'lapangan');
  assert.deepEqual(sim.skenario.map(v=>v.lampu_jam),[4,12,16,20]);
  const profil = require('./fixtures/kalibrasi.json').kondisi;
  const wh = 12 * (profil['1_0'].rata_mw + profil['0_0'].rata_mw) / 1000;
  const v = predictionView(p,s,null,now);
  assert.equal(v.tren.simulasi,true);
  assert.equal(v.tren.trend,pilih('harian',[0,wh]));
  assert.match(v.tren.detail,/Acuan simulasi 24,5 Wh/);
  assert.equal(v.tren.pilihan,undefined);
  assert.equal(v.tren.meta,undefined);
  const tanpa = predictionView({...p,simulasi_energi:undefined},s,null,now);
  assert.deepEqual(v.aktual,tanpa.aktual);
  assert.deepEqual(v.kipas,tanpa.kipas);
  for (const sk of sim.skenario) {
    const energi = (sk.lampu_jam*profil['1_0'].rata_mw + (24-sk.lampu_jam)*profil['0_0'].rata_mw)/1000;
    assert.equal(sk.sebelumnya_wh,energi);
    assert.equal(sk.prediksi,pilih('harian',[0,energi]));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM samples').get().n,300);
  assert.equal(predictionView(p,s,null,now+HARI).tren.trend,undefined);
  assert.equal(predictionView({...p,simulasi_energi:{...sim,mode:'lapangan'}},s,null,now).tren.trend,undefined);
});

test('Saat seluruh hari tersedia, sembunyikan simulasi dan prioritaskan data fisik', t => {
  const {db,hitung}=siapkan(t);
  isiHari(db);
  db.prepare('DELETE FROM samples WHERE ts=?').run(awal);
  const s=alat();
  const p={mesin:'backend',...hitung(s,awal)};
  assert.equal(predictionView(p,s,null,awal).tren.simulasi,true);
  db.prepare('INSERT INTO samples(ts,power_mw) VALUES(?, 1000)').run(awal);
  const q={mesin:'backend',...hitung(s,awal+1000)};
  assert.equal(q.simulasi_energi,undefined);
  assert.equal(q.tren_energi.status,'ok');
  const v=predictionView({...q,simulasi_energi:p.simulasi_energi},s,null,awal+1000);
  assert.equal(v.tren.trend,q.tren_energi.prediksi);
  assert.equal(v.tren.pilihan,undefined);
  assert.ok(!v.tren.simulasi);
});
