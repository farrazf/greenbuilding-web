'use strict';
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const path = require('node:path');
const {initializeApp,deleteApp} = require('firebase-admin/app');
const {getDatabase} = require('firebase-admin/database');
const {konfigurasi} = require('./sinkron');

async function uji() {
  const c=konfigurasi('emulator');
  if(process.env.FIREBASE_DATABASE_EMULATOR_HOST!=='127.0.0.1:9000')
    throw Error('Jalankan melalui emulators:exec sesuai PETUNJUK.md.');
  const app=initializeApp({databaseURL:c.databaseURL,projectId:c.projectId});
  try {
    execFileSync(process.execPath,[path.join(__dirname,'sinkron.js'),'emulator'],
                 {stdio:'inherit',timeout:30000});
    const db=getDatabase(app);
    const snap=await db.ref(c.tujuan).once('value');
    const v=snap.val();
    assert.equal(v.sumber,'simulasi');
    assert.equal(v.radar_online,true);
    assert.equal(v.kontrol_online,true);
    assert.equal(typeof v.jumlah_orang,'number');
    assert.equal(typeof v.kipas_pct,'number');
    assert.equal(typeof v.lampu_nyala,'boolean');
    assert.equal(typeof v.suhu_sensor_c,'number');
    assert.equal(typeof v.energi_kumulatif_wh,'number');
    assert.equal(Object.hasOwn(v,'targets'),false);
    assert.equal((await db.ref('greenbuilding/tim03/alat').once('value')).exists(),false);
    const u='http://127.0.0.1:9000/'+c.tujuan+'.json?ns=demo-greenbuilding-default-rtdb';
    const res=await fetch(u,{redirect:'error'});
    assert.ok([401,403].includes(res.status),'Periksa aturan baca di emulator.');
    const write=await fetch(u.replace('/terkini.json','/cek_izin.json'),
      {method:'PUT',body:'true',redirect:'error'});
    assert.ok([401,403].includes(write.status),'Periksa aturan tulis di emulator.');
    console.log('Lulus. Data simulasi terbaca, cabang alat kosong, akses publik ditolak.');
  } finally { await deleteApp(app); }
}
uji().catch(e=>{console.error(e.message);process.exitCode=1;});
