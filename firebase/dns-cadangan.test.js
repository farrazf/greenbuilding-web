'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {denganDnsCadangan, buatLookup} = require('./dns-cadangan');

const host = 'demo-test-default-rtdb.asia-southeast1.firebasedatabase.app';
const dalamSDK = fn => denganDnsCadangan('https://' + host, fn);
const ipv4 = {address:'192.0.2.7',family:4};
const ipv6 = {address:'2001:db8::7',family:6};
function semua(lookup, name = host) {
  return new Promise((resolve,reject) => {
    lookup(name, {all:true}, (err, ips)=>err ? reject(err) : resolve(ips));
  });
}
test('DNS normal, host lain serta proses di luar SDK tetap memakai resolver sistem', async () => {
  let dipanggil = 0;
  const lokal = (name,opts,cb) => cb(null, [ipv4]);
  const lookup = buatLookup(lokal, async () => { dipanggil++; return [ipv6]; });
  assert.deepEqual(await dalamSDK(() => semua(lookup)), [ipv4]);
  const gagal = buatLookup((name,opts,cb) => cb(Object.assign(Error(),{code:'EAI_AGAIN'})),
    async () => { dipanggil++; return [ipv6]; });
  await assert.rejects(semua(gagal), {code:'EAI_AGAIN'});
  await assert.rejects(dalamSDK(() => semua(gagal, 'localhost')), {code:'EAI_AGAIN'});
  assert.equal(dipanggil,0);
});
test('DNS sistem terlambat, IPv6 dan IPv4 tersedia dan callback hanya sekali', async () => {
  let lambat;
  const lookup = buatLookup((name,opts,cb) => {
    if (!lambat) lambat = cb;
    else cb(null,[ipv4]);
  },
    async (name,family) => family === 6 ? [ipv6] : [ipv4], 2);
  const hasil = [];
  await dalamSDK(() => new Promise(resolve => {
    lookup(host,{all:true},(err,ips) => { hasil.push([err,ips]); resolve(); });
  }));
  lambat(null,[ipv4]);
  assert.deepEqual(hasil,[[null,[ipv6,ipv4]]]);
  assert.deepEqual(await dalamSDK(() => semua(lookup)),[ipv4]);
});
test('Akses OAuth saat resolver lokal gagal, satu keluarga alamat tetap cukup', async () => {
  const lokal = (name,opts,cb) => cb(Object.assign(Error(),{code:'EAI_AGAIN'}));
  const lookup = buatLookup(lokal, async (name,family) => {
    if (family === 4) throw Error('IPv4 gagal');
    return [ipv6];
  });
  assert.deepEqual(await dalamSDK(() => semua(lookup,'oauth2.googleapis.com')), [ipv6]);
  const gagal = buatLookup(lokal, async () => []);
  await assert.rejects(dalamSDK(() => semua(gagal)), {code:'EAI_AGAIN'});
});
test('Permintaan IPv4 tunggal tetap mengembalikan alamat dan nomor keluarga', async () => {
  const lookup = buatLookup((name,opts,cb) => cb(Object.assign(Error(),{code:'ETIMEDOUT'})),
    async (name,family) => family === 4 ? [ipv4] : []);
  const hasil = await dalamSDK(() => new Promise(resolve => lookup(host,4,(...args)=>resolve(args))));
  assert.deepEqual(hasil,[null,ipv4.address,4]);
});
