'use strict';
const assert = require('node:assert/strict');
const {setTimeout: wait} = require('node:timers/promises');
const local = 'http://127.0.0.1:3103';
const base = 'http://127.0.0.1:9000/greenbuilding/tim03/';
function read(branch,admin=true) {
  return fetch(base+branch+'/terkini.json?ns=demo-greenbuilding-default-rtdb',{
    redirect:'error',signal:AbortSignal.timeout(4000),
    headers:admin ? {Authorization:'Bearer owner'} : {}
  });
}
async function sample(){
  const status=await (await fetch(local+'/api/firebase/status')).json();
  assert.equal(status.mode,'emulator');
  assert.ok(status.ok,status.message);
  const r=await read('simulasi');
  assert.equal(r.status,200);
  const v=await r.json();
  assert.equal(v.sumber,'simulasi');
  assert.ok(v.radar_online && v.kontrol_online);
  assert.ok(Number.isInteger(v.jumlah_orang) && v.jumlah_orang>=0);
  assert.ok(Number.isFinite(v.suhu_sensor_c));
  assert.ok(Number.isFinite(v.kipas_pct) && v.kipas_pct>=0 && v.kipas_pct<=100);
  assert.ok(v.sinkron_ms >= status.last);
  console.log(v.sinkron_ms, v.suhu_sensor_c,'°C,',v.jumlah_orang,'orang, kipas',v.kipas_pct,'%');
  return v.sinkron_ms;
}
async function main(){
  const html=await (await fetch(local)).text();
  assert.match(html,/firebaseStatus/);
  assert.match(html,/firebase-status\.js/);
  assert.ok((await fetch(local+'/firebase-status.js')).ok);
  const first=await sample();
  await wait(6500);
  assert.ok((await sample())>first);
  assert.equal(await (await read('alat')).json(),null);
  assert.ok([401,403].includes((await read('simulasi',false)).status));
  console.log('Lulus. Data diperbarui, cabang alat kosong, akses publik ditolak.');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
