'use strict';

// Aturan baca-saja. Gunakan sumber masing-masing papan, termasuk saat salah satunya putus.
function missingSensors(state) {
  const sensors = state.data?.sensors;
  if (!state.devices?.control?.online || !sensors) return [];
  return ['aht20', 'bmp280', 'ina219'].filter(key => sensors[key] === false).map(key => key.toUpperCase());
}

function roomRecommendations(state) {
  const d = state.data || {};
  const { lamp, fan } = d;
  const s = d.settings || {}, sensors = d.sensors || {};
  const radar = state.devices?.radar?.online;
  const control = state.devices?.control?.online;
  const visible = d.counts?.in;
  const hasCount = radar && d.radarOk !== false && Number.isInteger(visible) && visible >= 0;
  const people = hasCount ? Math.max(visible, d.line?.count ?? 0) : null;
  const doorOnly = people > 0 && visible === 0;
  const waiting = people === 0 && (d.presence || d.occupancy > 0);
  const empty = people === 0 && !waiting && (d.presence === false || d.occupancy === 0);
  const linked = control && hasCount && d.radarLinked === true;
  const temp = control ? d.env?.temp : null;
  const test = control && Number.isFinite(d.env?.override);
  const busError = sensors.i2cBus && sensors.i2cBus !== 'ok';
  // Di luar rentang suhu uji proyek, minta verifikasi sebelum menyarankan kecepatan.
  const unusual = Number.isFinite(temp) && (temp < 0 || temp > 60);
  const noThermometer = sensors.aht20 === false && sensors.bmp280 === false;
  const hasTemp = Number.isFinite(temp) && !unusual && !busError && !noThermometer;
  const hasPower = control && !busError && sensors.ina219 !== false && Number.isFinite(d.power?.power);
  const hasOutputs = control && typeof lamp?.on === 'boolean' && Number.isFinite(fan?.speed);
  const format = n => String(n).replace('.', ',');
  const reading = hasTemp ? `${format(temp)} °C` : '';
  const hot = temp >= s.fanTempOn;
  const busy = people >= s.crowdCount;

  function fanTarget() {
    if (!hasTemp || !Number.isFinite(s.fanTempOn) || !Number.isInteger(s.crowdCount) ||
        !people || doorOnly || test) return null;
    // Sama dengan autoFanPct dan batas minimum setFan di control.cpp.
    const pct = hot ? (busy ? s.fanFast : s.fanMid) : (busy ? s.fanSlow : 0);
    if (!Number.isFinite(pct)) return null;
    return pct > 0 ? Math.max(35, pct) : 0;
  }
  const target = fanTarget();
  const checkSpeed = target === 0 && (hot || busy);
  const note = (level, title, detail, link) => ({ level, title, detail, link });

  function room() {
    if (test) return note('suggest', 'Suhu uji aktif',
      `${reading ? 'Sensor membaca ' + reading + '. ' : ''}Nonaktifkan suhu uji (${format(d.env.override)} °C) setelah pengujian agar kipas otomatis mengikuti sensor.`, 'fanBox');
    if (!hasCount) return note('pending', 'Jumlah orang belum diketahui',
      `${reading ? 'Suhu ' + reading + '. ' : ''}Tunggu data radar sebelum menilai kondisi ruangan.`);
    if (doorOnly) return note('suggest', 'Cocokkan hitungan pintu',
      `Hitungan pintu masih ${people} orang. Radar belum melihat siapa pun di dalam. Periksa ruangan sebelum mengoreksi hitungan.`, 'linePanel');
    if (waiting) return note('pending', 'Jeda setelah orang keluar',
      `Tunggu hingga jeda${s.lampTimeout != null ? ' ' + s.lampTimeout + ' detik' : ''} selesai. Radar masih mempertahankan status terisi.`);
    if (empty) return note('ok', 'Ruangan kosong',
      `${reading ? 'Suhu ' + reading + '. ' : ''}Radar tidak mendeteksi orang di dalam. Jeda sudah berakhir.`);
    if (target === null) return note('pending', people ? `${people} orang di dalam` : 'Menunggu data ruangan',
      unusual ? `Konfirmasi pembacaan ${format(temp)} °C dengan termometer lain.`
        : 'Menunggu data suhu dan pengaturan kipas untuk menentukan kecepatan.');
    const title = hot ? (busy ? 'Ruangan ramai dan panas' : 'Suhu mencapai ambang panas')
      : (busy ? 'Ruangan ramai' : 'Suhu di bawah ambang panas');
    const context = `${people} orang, ${reading}. Ambang panas ${format(s.fanTempOn)} °C${busy ? ', ambang ramai ' + s.crowdCount + ' orang' : ''}.`;
    if (hasOutputs && fan.speed < target) {
      if (!linked && fan.mode === 'auto')
        return note('pending', title, `${context} Pulihkan koneksi radar agar kipas otomatis bisa berfungsi.`, 'connections');
      if (fan.mode === 'manual')
        return note('suggest', title, `${context} Pertimbangkan mengatur kipas ke ${target}% (sekarang ${fan.speed}%).`, 'fanBox');
    }
    if (checkSpeed)
      return note('suggest', title, `${context} Periksa pengaturan kipas karena kecepatan untuk kondisi ini 0%.`, 'settingsBox');
    return note('ok', title, `${context} ${target ? 'Acuan kipas ' + target + '%.' : 'Kipas belum diperlukan sesuai pengaturan.'}`);
  }

  function energy() {
    if (!hasOutputs) return note('pending', 'Menunggu ESP32 2', 'Status lampu dan kipas belum tersedia.');
    if (!lamp.on && fan.speed === 0) return note('ok', 'Lampu dan kipas disetel mati',
      target > 0 ? 'Biarkan lampu mati jika cahaya alami cukup.' : 'Pertahankan jika cahaya dan sirkulasi udara sudah cukup.');
    if (!hasCount || doorOnly || waiting || (!people && !empty)) return note('pending', 'Tunggu kepastian jumlah orang',
      'Periksa kondisi ruangan sebelum mematikan lampu atau kipas.');
    if (empty) {
      const manual = [];
      if (lamp.on && lamp.mode === 'manual') manual.push('lampu');
      if (fan.speed > 0 && fan.mode === 'manual') manual.push('kipas');
      if (manual.length) {
        const watts = hasPower && manual.includes('lampu') ? ` Daya lampu ${format(+(d.power.power / 1000).toFixed(2))} W.` : '';
        const canUseAuto = linked && (!manual.includes('kipas') || (hasTemp && !test));
        return note('suggest', `Matikan ${manual.join(' dan ')}`,
          `Mode manual masih aktif di ruangan kosong.${watts}${canUseAuto ? ' Gunakan mode Otomatis agar mengikuti radar.' : ''}`,
          manual[0] === 'lampu' ? 'lampBox' : 'fanBox');
      }
      return note('pending', 'Periksa status otomatis', 'Jika perangkat tetap aktif, cek koneksi kedua ESP32 dan hitungan radar.', 'connections');
    }
    if (target !== null && !checkSpeed && fan.mode === 'manual' && fan.speed > target)
      return note('suggest', target ? `Turunkan kipas ke ${target}%` : 'Pertimbangkan mematikan kipas',
        `Kipas manual di ${fan.speed}%. Jika ruangan nyaman, sesuaikan dengan aturan suhu dan jumlah orang.`, 'fanBox');
    if (lamp.on && lamp.mode === 'manual') return note('suggest', 'Cek kebutuhan lampu',
      linked ? 'Bila cahaya alami cukup, matikan lampu. Mode Otomatis dapat mematikannya saat ruangan kosong.'
        : 'Matikan lampu bila cahaya alami cukup atau saat meninggalkan ruangan.', 'lampBox');
    if (fan.speed > 0 && fan.mode === 'manual' && linked && fan.speed === target)
      return note('suggest', 'Hindari kipas menyala terus', 'Pilih Otomatis agar kipas ikut mati setelah ruangan kosong.', 'fanBox');
    return note('ok', 'Pantau penggunaan energi', 'Grafik daya hanya mencakup lampu. Cek apakah pemakaian turun saat ruangan kosong.', 'historyBox');
  }

  function devices() {
    if (!state.devices?.radar && !state.devices?.control)
      return note('pending', 'Menunggu koneksi dashboard', 'Jika koneksi belum pulih, periksa server lokal.');
    if (!radar && !control) return note('check', 'Kedua ESP32 offline',
      'Periksa daya dan koneksi WiFi atau USB masing-masing papan.', 'connections');
    const issues = [];
    if (!radar) issues.push('ESP32 1 offline. Periksa koneksi radar ke dashboard.');
    else if (d.radarOk === false) issues.push('ESP32 1 tidak menerima data LD2450. Periksa daya dan sambungan radar.');
    else if (!hasCount) issues.push('Tunggu hitungan dari ESP32 1.');
    else if (control && d.radarLinked === false) issues.push('ESP32 2 belum menerima data radar. Cek koneksi antar-ESP32 sebelum memakai mode Otomatis.');
    const connectionIssue = issues.length > 0 || !control;
    if (!control) issues.push('ESP32 2 offline. Periksa daya dan koneksi WiFi atau USB papan kontrol.');
    else {
      const missing = missingSensors(state);
      if (busError) issues.push('Jalur I²C bermasalah. Periksa sambungan SDA dan SCL di ESP32 2.');
      else {
        if (missing.length) issues.push(`${missing.join(', ')} belum terdeteksi. Cek sambungannya ke ESP32 2.`);
        if (unusual) issues.push(`Suhu ${format(temp)} °C di luar rentang uji 0–60 °C. Verifikasi sensor suhu.`);
        else if (!hasTemp && !noThermometer)
          issues.push('Suhu belum terbaca. Periksa AHT20 dan BMP280.');
        if (!hasPower && sensors.ina219 !== false) issues.push('Daya belum terbaca. Periksa INA219.');
      }
      if (!hasOutputs) issues.push('Tunggu status lampu dan kipas dari ESP32 2.');
    }
    if (connectionIssue) return note('check', 'Koneksi perlu diperiksa', issues.join(' '), 'connections');
    if (issues.length) return note('check', 'Periksa data ESP32 2', issues.join(' '), 'readings');
    if (!linked) return note('pending', 'Menunggu koneksi antar-ESP32', 'Pastikan ESP32 2 menerima data radar.');
    return note('ok', 'Kedua ESP32 terhubung', 'Data radar, suhu, dan daya lampu tersedia. Tidak perlu tindakan.');
  }
  return { room: room(), energy: energy(), devices: devices() };
}

if (typeof module !== 'undefined') module.exports = { roomRecommendations };
