'use strict';
const { AsyncLocalStorage } = require('node:async_hooks');
const dns = require('node:dns');
const https = require('node:https');
const { isIP } = require('node:net');

const koneksi = new AsyncLocalStorage();
let terpasang = false;

// Alamat resolver saja yang tetap. TLS tetap memeriksa nama dns.google.
// Kueri hanya berisi nama host, tanpa path data, isi sensor atau autentikasi.
function tanya(host, family) {
  const type = family === 6 ? 28 : 1;
  return new Promise((resolve, reject) => {
    const req = https.get({
      hostname: '8.8.8.8', servername: 'dns.google', headers: { Host: 'dns.google' },
      path: '/resolve?name=' + encodeURIComponent(host) + '&type=' + type,
      signal: AbortSignal.timeout(3500),
    }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('error', reject);
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (res.statusCode !== 200 || data.Status !== 0) return resolve([]);
          resolve((data.Answer || []).filter(a => a.type === type && isIP(a.data) === family)
            .map(a => ({address:a.data, family})));
        } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
  });
}

function buatLookup(lokal, cari = tanya, tunggu = 1500) {
  const tertunda = new Set();
  return function lookup(host, opts, cb) {
    const tujuan = koneksi.getStore();
    if (!tujuan || (host !== tujuan && host !== 'oauth2.googleapis.com' &&
        !/^s-[a-z0-9-]+\.asia-southeast1\.firebasedatabase\.app$/.test(host))) {
      return lokal.apply(this, arguments);
    }
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    const family = typeof opts === 'number' ? opts : opts?.family;
    const families = family === 4 || family === 6 ? [family] : [6,4];
    let selesai = false, mencoba = false;
    const timer = setTimeout(() => {
      if (!mencoba) {
        tertunda.add(host);
        void cadangan();
      }
    }, tunggu);
    function jawab(...args) {
      if (selesai) return;
      selesai = true;
      clearTimeout(timer);
      cb(...args);
    }
    async function cadangan(err) {
      if (selesai || mencoba) return;
      mencoba = true;
      const hasil = await Promise.allSettled(families.map(f => cari(host, f)));
      const ips = hasil.flatMap(r => r.status === 'fulfilled' ? r.value : []);
      if (selesai) return;
      if (!ips.length) return jawab(err || Object.assign(Error('DNS tidak merespons'), {code:'EAI_AGAIN'}));
      console.log('[Firebase] Menggunakan DNS cadangan untuk', host);
      if (opts?.all) jawab(null, ips);
      else jawab(null, ips[0].address, ips[0].family);
    }
    // lookup sistem yang macet dapat menahan satu thread sampai puluhan detik.
    // Jangan menumpuknya saat SDK menyambung ulang ke host yang sama.
    if (tertunda.has(host)) return void cadangan();
    return lokal(host, opts, (err, ...result) => {
      tertunda.delete(host);
      if (err && ['EAI_AGAIN','ETIMEOUT','ETIMEDOUT','ESERVFAIL'].includes(err.code)) return void cadangan(err);
      jawab(err, ...result);
    });
  };
}

// SDK Realtime Database membuka WebSocket sendiri tanpa opsi lookup.
// Batasi cadangan ke tugas asinkron SDK, termasuk ketika ia menyambung ulang.
function denganDnsCadangan(databaseURL, mulai) {
  if (!terpasang) {
    dns.lookup = buatLookup(dns.lookup);
    terpasang = true;
  }
  return koneksi.run(new URL(databaseURL).hostname, mulai);
}
module.exports = { denganDnsCadangan, buatLookup };
