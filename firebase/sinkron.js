'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { setTimeout: jeda } = require('node:timers/promises');

const root = 'greenbuilding/tim03';
function konfigurasi(mode, env = {}) {
  if (!['preview','emulator','sekali','sinkron'].includes(mode))
    throw Error('Gunakan npm run preview, emulator, sync:once atau sync.');
  const cloud = mode === 'sekali' || mode === 'sinkron';
  const sumber = cloud ? env.SUMBER : 'simulasi';
  const port = cloud ? Number(env.PORT_BACKEND) : 3103;
  const detik = Number(env.INTERVAL_DETIK || 10);
  if (!['simulasi','alat'].includes(sumber)) throw Error('Pilih SUMBER=simulasi atau SUMBER=alat.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Periksa PORT_BACKEND.');
  if (!Number.isInteger(detik) || detik < 5 || detik > 3600) throw Error('INTERVAL_DETIK harus 5 sampai 3600.');
  const cfg = {mode, cloud, sumber, port, detik, tujuan:root+'/'+sumber+'/terkini'};
  if (mode === 'emulator') {
    cfg.projectId = 'demo-greenbuilding';
    cfg.databaseURL = 'https://demo-greenbuilding-default-rtdb.firebaseio.com';
  }
  if (cloud) {
    const id = env.FIREBASE_PROJECT_ID || '';
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(id)) throw Error('Isi FIREBASE_PROJECT_ID di firebase/.env.');
    if (env.FIREBASE_DATABASE_EMULATOR_HOST) throw Error('Lepaskan pengaturan emulator sebelum memilih cloud.');
    const url = (env.FIREBASE_DATABASE_URL || '').replace(/\/$/, '');
    const allowed = ['.firebaseio.com','.asia-southeast1.firebasedatabase.app','.europe-west1.firebasedatabase.app'];
    if (!allowed.some(end => url === 'https://'+id+'-default-rtdb'+end || url === 'https://'+id+end))
      throw Error('Periksa URL root Realtime Database default dan kecocokan project ID.');
    cfg.projectId=id;
    cfg.databaseURL=url;
  }
  return cfg;
}

function ringkas(state, sumber, now=Date.now()) {
  if (state?.type !== 'state' || !state.devices?.control || !state.devices?.radar)
    throw Error('Respons backend tidak sesuai.');
  if (state.demo !== (sumber === 'simulasi'))
    throw Error('Mode backend berbeda dari SUMBER. Periksa mode backend.');
  const t = state.data || {};
  const radar = state.devices.radar.online === true;
  const control = state.devices.control.online === true;
  const hasil = {sumber, sinkron_ms:now, radar_online:radar, kontrol_online:control};
  function angka(key, val) { if (Number.isFinite(val)) hasil[key]=val; }
  if (radar) {
    angka('radar_ms',state.devices.radar.lastSeen);
    if (t.radarOk !== false && Number.isInteger(t.occupancy) && t.occupancy >= 0)
      hasil.jumlah_orang = t.occupancy;
  }
  if (control) {
    angka('kontrol_ms',state.devices.control.lastSeen);
    angka('suhu_sensor_c',t.env?.temp);
    angka('suhu_kontrol_c',t.env?.override ?? t.env?.temp);
    hasil.suhu_uji = Number.isFinite(t.env?.override);
    if (t.sensors?.ina219 !== false) angka('daya_mw',t.power?.power);
    angka('arus_ma',t.power?.current);
    angka('tegangan_v',t.power?.voltage);
    angka('energi_kumulatif_wh',state.energyWh);
    if (typeof t.lamp?.on === 'boolean') hasil.lampu_nyala=t.lamp.on;
    if (Number.isFinite(t.fan?.speed) && t.fan.speed>=0 && t.fan.speed<=100)
      hasil.kipas_pct=t.fan.speed;
    if (['auto','manual'].includes(t.lamp?.mode)) hasil.mode_lampu=t.lamp.mode;
    if (['auto','manual'].includes(t.fan?.mode)) hasil.mode_kipas=t.fan.mode;
  }
  return hasil;
}

async function ambil(c) {
  let r;
  try {
    r = await fetch('http://127.0.0.1:'+c.port+'/api/state',
                    {signal:AbortSignal.timeout(4500), redirect:'error'});
  } catch { throw Error('Backend lokal tidak dapat dihubungi di port '+c.port+'.'); }
  if (!r.ok) throw Error('Backend memberi HTTP '+r.status+'.');
  return ringkas(await r.json(),c.sumber);
}
async function kirim(db,c,payload,prediksi = null) {
  if (!db || !['simulasi','alat'].includes(c.sumber) ||
      c.tujuan !== root+'/'+c.sumber+'/terkini' || c.sumber !== payload.sumber)
    throw Error('Tujuan tidak sesuai.');
  if (prediksi && (c.sumber !== 'alat' || prediksi.kipas?.mode !== 'lapangan' ||
      prediksi.energi_aktual?.mode !== 'lapangan' || prediksi.tren_energi?.mode !== 'lapangan' ||
      prediksi.tren_energi.horizon_jam !== 24)) throw Error('Sumber prediksi tidak sesuai.');
  // Kondisi, energi terukur dan kedua hasil berasal dari satu snapshot lokal.
  const tulis = prediksi ? db.ref(root + '/alat').update({
    terkini: payload, energi_aktual: prediksi.energi_aktual,
    'prediksi/kipas': prediksi.kipas, 'prediksi/tren_energi': prediksi.tren_energi,
  }) : db.ref(c.tujuan).set(payload);
  let timer;
  try {
    await Promise.race([tulis, new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Object.assign(
        Error('Firebase tidak merespons. Periksa izin, URL atau koneksi.'),
        {code:'FIREBASE_TIMEOUT'}
      )),20000);
    })]);
  } finally { clearTimeout(timer); }
}
async function main() {
  const mode=process.argv[2] || 'preview';
  const file=path.join(__dirname,'.env');
  const cloud=mode==='sekali' || mode==='sinkron';
  const env=cloud && fs.existsSync(file) ? parseEnv(fs.readFileSync(file,'utf8')) : {};
  const cfg=konfigurasi(mode,cloud ? {...env,...process.env} : {});
  let payload=await ambil(cfg);
  if (mode==='preview') {
    console.log('Pratinjau lokal. Tidak dikirim ke Firebase.',cfg.tujuan);
    console.log(JSON.stringify(payload,null,2));
    return;
  }
  if (mode==='emulator') process.env.FIREBASE_DATABASE_EMULATOR_HOST='127.0.0.1:9000';
  if (cloud && env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.GOOGLE_APPLICATION_CREDENTIALS)
    process.env.GOOGLE_APPLICATION_CREDENTIALS=env.GOOGLE_APPLICATION_CREDENTIALS;
  const {initializeApp, applicationDefault, deleteApp} = require('firebase-admin/app');
  const {getDatabase} = require('firebase-admin/database');
  const options={projectId:cfg.projectId, databaseURL:cfg.databaseURL};
  if (cloud) options.credential=applicationDefault();
  const app=initializeApp(options);
  const stop=new AbortController();
  const done=()=>stop.abort();
  process.once('SIGINT',done);
  process.once('SIGTERM',done);
  try {
    const db=getDatabase(app);
    console.log(cloud ? 'Cloud' : 'Emulator lokal',cfg.projectId,'/',cfg.tujuan);
    for (;;) {
      await kirim(db,cfg,payload);
      console.log('Tersimpan',new Date(payload.sinkron_ms).toISOString());
      if (mode!=='sinkron' || stop.signal.aborted) break;
      try { await jeda(cfg.detik*1000,undefined,{signal:stop.signal}); }
      catch { break; }
      payload=await ambil(cfg);
    }
  } finally { await deleteApp(app); }
}
module.exports={konfigurasi,ringkas,kirim};
if (require.main===module) main().catch(err=>{
  console.error('Sinkronisasi dihentikan.',String(err.message).split('\n')[0].slice(0,200));
  process.exitCode=1;
});
