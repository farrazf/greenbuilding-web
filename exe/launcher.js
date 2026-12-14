// Peluncur GreenBuilding.exe (Node.js single executable application).
// Isi exe: Node.js + backend + dashboard + modul (express, ws, serialport). Saat dijalankan:
//  1. file aplikasi dikeluarkan sekali ke %LOCALAPPDATA%\GreenBuilding\app-<versi>
//  2. data (database) disimpan di folder GreenBuilding-data di samping exe
//  3. backend dijalankan, browser dibuka ke dashboard
// Pengaturan bisa diubah tanpa membuat exe baru: buat file GreenBuilding.env di samping exe
// (format sama dengan backend/.env, mis. PORT=3001 atau DEVICE_TOKEN=...).
const sea = require('node:sea');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { createRequire } = require('node:module');
const { spawn, spawnSync } = require('node:child_process');

const WIN = process.platform === 'win32';
process.title = 'Green Building Tim 03';

// jendela tidak langsung tertutup bila ada error, supaya pesannya bisa dibaca
process.on('exit', (code) => {
  if (code && WIN && process.stdin.isTTY) { console.log('\nTekan tombol apa saja untuk menutup.'); spawnSync('cmd', ['/c', 'pause >nul'], { stdio: 'inherit', windowsVerbatimArguments: true }); }
});
process.on('uncaughtException', (e) => { console.error('\nTerjadi error:', e && e.stack ? e.stack : e); process.exit(1); });

const manifest = JSON.parse(sea.getAsset('manifest.json', 'utf8'));
const exeDir = path.dirname(process.execPath);

// 1. keluarkan file aplikasi (sekali per versi)
const appRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.greenbuilding'), 'GreenBuilding');
const appDir = path.join(appRoot, 'app-' + manifest.version);
if (!fs.existsSync(path.join(appDir, '.lengkap'))) {
  console.log('Menyiapkan aplikasi (hanya saat pertama kali)...');
  for (const f of manifest.files) {
    const dst = path.join(appDir, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, Buffer.from(sea.getRawAsset('f:' + f)));
  }
  fs.writeFileSync(path.join(appDir, '.lengkap'), manifest.version);
  // hapus versi lama
  for (const d of fs.readdirSync(appRoot)) {
    if (d.startsWith('app-') && d !== path.basename(appDir)) fs.rmSync(path.join(appRoot, d), { recursive: true, force: true });
  }
}

// 2. folder data: di samping exe, atau di AppData bila folder exe tidak bisa ditulis
function writable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const t = path.join(dir, '.cek-tulis');
    fs.writeFileSync(t, '');
    fs.rmSync(t);
    return true;
  } catch { return false; }
}
let dataDir = path.join(exeDir, 'GreenBuilding-data');
if (!writable(dataDir)) dataDir = path.join(appRoot, 'data');

// 3. pengaturan: bawaan exe < GreenBuilding.env < variabel lingkungan
const conf = { ...manifest.config, DB_PATH: path.join(dataDir, 'greenbuilding.db') };
const envFile = path.join(exeDir, 'GreenBuilding.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) conf[m[1]] = m[2];
  }
}
for (const [k, v] of Object.entries(conf)) if (process.env[k] === undefined) process.env[k] = String(v);
const PORT = Number(process.env.PORT);

const line = '='.repeat(64);
console.log(`${line}
  GREEN BUILDING TIM 03 - backend & dashboard
${line}
  Dashboard     : http://localhost:${PORT}   (dibuka otomatis di browser)
  Dari HP/laptop lain: lihat alamat di bawah. Alamat itu ditulis ulang
                  otomatis bila WiFi laptop ini berganti.
  Data disimpan : ${dataDir}

  ESP32 1 = radar dan layar. ESP32 2 = sensor, lampu dan kipas.
  ESP32 lewat WiFi : sambungkan laptop ini ke WiFi "${manifest.wifi}" (sama dengan ESP32).
                     ESP32 menemukan laptop ini sendiri dalam +-10 detik.
  ESP32 lewat USB  : colok satu atau kedua ESP32 ke laptop ini.

  JANGAN tutup jendela ini selama dashboard dipakai.
${line}
`);

// 4. jalankan backend
createRequire(path.join(appDir, 'server.js'))('./server.js');

// 5. buka dashboard setelah server siap
if (!process.env.GB_NO_BROWSER) {
  const url = `http://localhost:${PORT}`;
  let tries = 0;
  const poll = () => {
    http.get(url + '/api/stats', (res) => {
      res.resume();
      // verbatim: cmd menerima persis  start "" http://localhost:3000  (tanpa kutip tambahan dari Node)
      if (WIN) spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
      else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }).on('error', () => { if (++tries < 40) setTimeout(poll, 250); });
  };
  setTimeout(poll, 300);
}
