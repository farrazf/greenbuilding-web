'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {konfigurasi,ringkas,kirim} = require('./sinkron');
const state = {type:'state',demo:true,devices:{radar:{online:true},control:{online:true}},
  energyWh:12.5,session:{id:42},zones:[{}],data:{occupancy:0,targets:[{x:123}],
    env:{temp:26.9, override:28},power:{power:200},lamp:{on:false,mode:'auto'},fan:{speed:0}}};
const env = {FIREBASE_DATABASE_URL:'https://example-test-default-rtdb.asia-southeast1.firebasedatabase.app/',
  FIREBASE_PROJECT_ID:'example-test',SUMBER:'simulasi',PORT_BACKEND:'3103'};
test('Kirim hanya ringkasan, pertahankan nol dan suhu uji',()=>{
  assert.deepEqual(ringkas(state,'simulasi',5),{sumber:'simulasi',sinkron_ms:5,
    radar_online:true,kontrol_online:true,jumlah_orang:0,suhu_sensor_c:26.9,
    suhu_kontrol_c:28,suhu_uji:true,daya_mw:200,energi_kumulatif_wh:12.5,
    lampu_nyala:false,mode_lampu:'auto',kipas_pct:0});
});
test('Hapus pembacaan lama ketika salah satu papan hilang',()=>{
  const s=structuredClone(state);
  s.devices.control.online=false;
  assert.equal(ringkas(s,'simulasi').kipas_pct,undefined);
  assert.equal(ringkas(s,'simulasi').jumlah_orang,0);
  s.devices.radar.online=false;
  assert.equal(ringkas(s,'simulasi').jumlah_orang,undefined);
  assert.throws(()=>ringkas(state,'alat'));
});
test('Pisahkan emulator dan proyek cloud',()=>{
  assert.equal(konfigurasi('emulator',env).projectId,'demo-greenbuilding');
  assert.equal(konfigurasi('sekali',env).databaseURL,env.FIREBASE_DATABASE_URL.slice(0,-1));
  assert.throws(()=>konfigurasi('sinkron',{...env,FIREBASE_PROJECT_ID:'project-lain'}));
  assert.throws(()=>konfigurasi('sinkron',{...env,FIREBASE_DATABASE_EMULATOR_HOST:'localhost:9000'}));
  assert.throws(()=>konfigurasi('sinkron',{...env,FIREBASE_DATABASE_URL:''}));
});
test('Tulis hanya ke node terkini yang dipilih',async()=>{
  const c=konfigurasi('sekali',env), data=ringkas(state,'simulasi');
  const writes=[];
  const db={ref:k=>({set:async v=>writes.push([k,v])})};
  await kirim(db,c,data);
  await assert.rejects(kirim(db,{...c,tujuan:'/'},data));
  assert.deepEqual(writes,[['greenbuilding/tim03/simulasi/terkini',data]]);
});
test('Tulis tertunda diberi kode waktu habis tanpa tanda sukses',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const c=konfigurasi('sekali',env), data=ringkas(state,'simulasi');
  const db={ref:()=>({set:()=>new Promise(()=>{})})};
  const hasil=assert.rejects(kirim(db,c,data),{code:'FIREBASE_TIMEOUT'});
  t.mock.timers.tick(20000);
  await hasil;
});
test('Kondisi, pengukuran aktual dan tren 24 jam dikirim bersama ke jalur terpisah', async()=>{
  const c = konfigurasi('sinkron',{...env,SUMBER:'alat'});
  const payload = ringkas({...state,demo:false},'alat');
  const writes = [];
  const db = {ref:k=>({update:async v=>writes.push([k,v])})};
  const p = {kipas:{mode:'lapangan',kipas_pct:70},energi_aktual:{mode:'lapangan',hari_ini_wh:0.1},tren_energi:{mode:'lapangan',horizon_jam:24,prediksi:'Naik'}};
  // Skenario lokal tidak boleh ikut tersalin ke cabang alat.
  await kirim(db,c,payload,{...p,simulasi_energi:{mode:'simulasi',skenario:[{prediksi:'Turun'}]}});
  assert.deepEqual(writes,[['greenbuilding/tim03/alat',
    {terkini:payload,'prediksi/kipas':p.kipas,'prediksi/tren_energi':p.tren_energi,energi_aktual:p.energi_aktual}]]);
  await assert.rejects(kirim(db,c,payload,{...p,tren_energi:{mode:'lapangan',horizon_jam:1}}));
  await assert.rejects(kirim(db,c,payload,{...p,kipas:{mode:'simulasi'}}));
  await assert.rejects(kirim(db,konfigurasi('emulator'),ringkas(state,'simulasi'),p));
  assert.equal(writes.length,1);
});
