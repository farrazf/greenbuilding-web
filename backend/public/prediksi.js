'use strict';

// Status sinkronisasi Firebase terpisah dari hasil lokal melalui WebSocket.
const KIPAS_BASI_MS = 2 * 60 * 1000; // tanpa kiriman baru selama ini, prediksi kipas dianggap tertinggal

function predictionView(prediksi, state, fb, now = Date.now()) {
  const angka = (n, d = 1) => Number(n).toLocaleString('id-ID', { maximumFractionDigits: d });
  const wib = (ms, opts) => new Date(ms).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false, ...opts });
  const jam = (ms) => wib(ms, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const tanggal = (ms) => wib(ms, { day: 'numeric', month: 'long' });
  const lalu = (ms) => {
    const s = Math.max(0, Math.round((now - ms) / 1000));
    return s < 60 ? `${s} detik lalu` : s < 3600 ? `${Math.floor(s / 60)} menit lalu` : `${Math.floor(s / 3600)} jam lalu`;
  };
  const cabang = fb?.prediksiPath;
  const lokal = prediksi?.mesin === 'backend';
  const pesan = {
    papan_offline: 'Pastikan ESP32 radar dan kontrol sama-sama terhubung.',
    radar: 'Menunggu pembacaan jumlah orang dari radar.',
    suhu: 'Menunggu suhu dari sensor ruangan.',
    suhu_uji: 'Suhu uji sedang aktif. Kembalikan ke suhu sensor untuk melanjutkan.',
    luar_rentang: 'Model hanya digunakan pada suhu 20–40 °C dan 0–5 orang.',
    simulasi: 'Menunggu masukan dari alat fisik.',
  };
  function jeda(p, umur) {
    const putus = state && (!state.devices?.radar?.online || !state.devices?.control?.online);
    const alasan = putus ? 'papan_offline' : state?.data?.env?.override != null ? 'suhu_uji'
      : state?.data?.radarOk === false ? 'radar' : p?.alasan;
    if (alasan || !p) return {
      level: 'empty', title: 'Klasifikasi dijeda',
      detail: pesan[alasan] || 'Menunggu hasil model dari backend lokal.',
    };
    if (now - p.dibuat_ms > umur) return {
      level: 'stale', title: 'Menunggu hasil baru',
      detail: 'Periksa sambungan dashboard ke backend lokal.',
    };
    return null;
  }

  // Status cloud tidak menentukan ketersediaan pengukuran atau prediksi lokal.
  const note = lokal ? (fb?.ok ? 'Model lokal · Tersinkron ke Firebase'
    : fb?.mode === 'off' ? 'Model lokal · Firebase nonaktif' : 'Model lokal · Sinkronisasi Firebase tertunda')
    : !fb ? 'Memeriksa sambungan Firebase.'
    : fb.mode === 'off' ? 'Firebase belum diaktifkan di server ini, jadi prediksi belum bisa diterima. Langkah mengaktifkannya ada di 01-INTEGRASI-FIREBASE.md.'
    : !fb.ok ? `Firebase belum tersambung (${fb.message}). Prediksi baru belum bisa diterima.`
    : null;

  function kipas() {
    const k = prediksi?.kipas;
    if (lokal) {
      const tunggu = jeda(k, 5000);
      if (tunggu) return tunggu;
    }
    if (!k) return {
      level: 'empty', title: 'Belum ada prediksi kipas',
      detail: 'Model belum mengirim hasil ke Firebase.' + (cabang ? ` Cabang yang dibaca: ${cabang}/kipas` : ''),
    };
    const fan = state?.devices?.control?.online ? state.data?.fan?.speed : null;
    const basi = now - k.dibuat_ms > KIPAS_BASI_MS;
    const dari = k.suhu_c !== null && k.jumlah_orang !== null ? `Dihitung dari ${angka(k.suhu_c, 2)} °C dan ${k.jumlah_orang} orang. ` : '';
    const banding = !Number.isFinite(fan) ? 'Kecepatan kipas sekarang belum diketahui.'
      : fan === k.kipas_pct ? 'Kipas sudah sama dengan saran model.'
      : `Kipas berbeda ${Math.abs(fan - k.kipas_pct)} poin dari saran model.`;
    return {
      level: basi ? 'stale' : 'ok', simulasi: k.mode === 'simulasi',
      want: k.kipas_pct, now: Number.isFinite(fan) ? fan : null,
      title: k.kipas_pct ? `Model menyarankan kipas ${k.kipas_pct}%` : 'Model menyarankan kipas mati',
      detail: dari + banding,
      meta: lokal ? `Sensor langsung · ${jam(k.dibuat_ms)} WIB · Random Forest dilatih dengan data alat dan simulasi.`
        : (basi ? `Belum ada prediksi baru sejak pukul ${jam(k.dibuat_ms)} WIB.` : `Dikirim pukul ${jam(k.dibuat_ms)} WIB, ${lalu(k.dibuat_ms)}.`)
        + (k.model ? ` Model: ${k.model}.` : ''),
    };
  }

  function durasi(ms) {
    const menit = Math.floor(ms / 60000);
    return menit < 1 ? (ms ? 'kurang dari semenit' : '0 menit') :
      menit < 60 ? menit + ' menit' : Math.floor(menit / 60) + ' jam ' + menit % 60 + ' menit';
  }

  function pengukuran() {
    const e = prediksi?.energi_aktual;
    if (!lokal || !e) return null;
    const hidup = e.status === 'ok' && state?.devices?.control?.online &&
      Number.isFinite(e.daya_mw) && now - e.sensor_ms < 5000;
    const wh = nilai => Number.isFinite(nilai) ? angka(nilai, 3) + ' Wh' : '–';
    const lengkap = hidup && Number.isFinite(e.akhir_sampel_ms) && e.cakupan_ms > 0 &&
      e.akhir_sampel_ms - e.mulai_ms === e.cakupan_ms;
    return {
      hidup, sensor: hidup ? 'INA219 aktif' : 'INA219 terputus',
      daya: hidup ? angka(e.daya_mw / 1000, 3) + ' W' : '–',
      hari: wh(e.hari_ini_wh), terakhir: hidup ? wh(e.lima_menit_wh) : '–',
      jam: e.per_jam_ms,
      cakupan: (lengkap ? 'Terekam sejak 00.00 WIB' : 'Data sebagian') + ' · ' +
        durasi(e.cakupan_ms) + ' pengukuran hari ini.',
      waktu: hidup ? 'Diperbarui pukul ' + jam(e.sensor_ms) + ' WIB.' +
        (e.lima_menit_wh === null ? ' Menunggu 5 menit bacaan berurutan.' : '')
        : 'Periksa ESP32 kontrol dan sensor daya. Angka hari ini hanya mencakup waktu yang terekam.',
    };
  }

  function tren() {
    const t = prediksi?.tren_energi;
    if (lokal && (!t || t.mode !== 'lapangan' || t.horizon_jam !== 24)) return {
      level: 'empty', title: 'Menunggu model harian', detail: 'Periksa sambungan ke backend lokal.',
    };
    if (!t) return {
      level: 'empty', title: 'Belum ada prediksi tren energi',
      detail: 'Model membuat prediksi sekali sehari pada pukul 00.00 WIB dan belum mengirim hasil ke Firebase.'
        + (cabang ? ` Cabang yang dibaca: ${cabang}/tren_energi` : ''),
    };
    const hari = tanggal(t.mulai_ms), lewat = now >= t.sampai_ms, simulasi = t.mode === 'simulasi';
    if (lewat) return {
      level: 'stale', simulasi, title: 'Prediksi hari ini belum diterima',
      detail: `Prediksi terakhir berlaku untuk ${hari}` + (t.status === 'ok' ? ` (${t.prediksi}).` : '.'),
    };
    const contoh = prediksi?.simulasi_energi;
    if (lokal && t.status === 'riwayat_belum_lengkap' && now >= t.mulai_ms &&
        contoh?.mode === 'simulasi' && contoh.horizon_jam === 24 &&
        contoh.mulai_ms === t.mulai_ms && contoh.sampai_ms === t.sampai_ms &&
        Array.isArray(contoh.skenario)) {
      const sk = contoh.skenario.find(s => s?.lampu_jam === 12 &&
        ['Naik','Stabil','Turun'].includes(s.prediksi) &&
        [s.sebelumnya_wh, s.batas_bawah_wh, s.batas_atas_wh].every(Number.isFinite));
      if (sk) {
        const batas = sk.prediksi === 'Naik' ? 'di atas ' + angka(sk.batas_atas_wh, 2)
          : sk.prediksi === 'Turun' ? 'di bawah ' + angka(sk.batas_bawah_wh, 2)
          : 'antara ' + angka(sk.batas_bawah_wh, 2) + ' dan ' + angka(sk.batas_atas_wh, 2);
        return {
          level: 'ok', simulasi: true, trend: sk.prediksi,
          title: 'Tren ' + hari + ' dibanding kemarin',
          detail: 'Acuan simulasi ' + angka(sk.sebelumnya_wh, 2) + ' Wh. Konsumsi hari ini diperkirakan ' + batas + ' Wh.',
        };
      }
    }
    if (lokal && t.status !== 'ok') return {
      level: 'empty', title: 'Riwayat kemarin belum lengkap',
      detail: 'Pada ' + tanggal(t.mulai_ms - 1) + ' hanya ' + durasi(t.cakupan_kemarin_ms)
        + ' yang terekam. Prediksi memerlukan satu hari penuh dari pukul 00.00 hingga 00.00 WIB.',
      meta: 'Random Forest tanpa kalender · Dilatih dengan simulasi. Hasil muncul setelah satu hari lengkap.',
    };
    if (t.status !== 'ok') return {
      level: 'empty', simulasi, title: 'Menunggu data energi satu hari penuh',
      detail: `Prediksi untuk ${hari} belum bisa dibuat karena data energi hari sebelumnya belum lengkap.`,
    };
    if (lokal) return {
      level: 'ok', trend: t.prediksi, title: 'Tren ' + hari + ' dibanding kemarin',
      detail: 'Kemarin ' + angka(t.sebelumnya_wh, 3) + ' Wh. Kisaran stabil ' +
        angka(t.batas_bawah_wh, 3) + '–' + angka(t.batas_atas_wh, 3) + ' Wh (±10%).',
      meta: 'Random Forest tanpa kalender · Dilatih dengan simulasi. Berlaku sampai ' +
        tanggal(t.sampai_ms) + ' pukul 00.00 WIB.',
    };
    const mulai = now >= t.mulai_ms;
    const batas = t.batas_bawah_wh !== null && t.batas_atas_wh !== null
      ? ` Disebut stabil bila ${angka(t.batas_bawah_wh)} sampai ${angka(t.batas_atas_wh)} Wh.` : '';
    const waktu = { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
    return {
      level: 'ok', simulasi, trend: t.prediksi,
      title: mulai ? 'Tren hari ini dibanding kemarin' : `Tren ${hari} dibanding hari sebelumnya`,
      detail: (t.sebelumnya_wh !== null ? `${mulai ? 'Kemarin' : 'Hari sebelumnya'} ${angka(t.sebelumnya_wh)} Wh.` : '') + batas,
      meta: `Berlaku ${wib(t.mulai_ms, waktu)} sampai ${wib(t.sampai_ms, waktu)} WIB.` + (t.model ? ` Model: ${t.model}.` : ''),
    };
  }

  return { note, kipas: kipas(), tren: tren(), aktual: pengukuran() };
}

if (typeof module !== 'undefined') module.exports = { predictionView };

if (typeof document !== 'undefined') (() => {
  const panel = document.getElementById('prediksiAI');
  if (!panel) return;
  const $ = (s, r = panel) => r.querySelector(s);
  let prediksi = null, state = null, fb = null;

  const set = (el, text) => { if (el.textContent !== (text || '')) el.textContent = text || ''; el.hidden = !text; };
  function card(name, v) {
    const el = $(`[data-topic="${name}"]`);
    if (el.dataset.level !== v.level) el.dataset.level = v.level;
    $('.tag', el).hidden = !v.simulasi;
    set($('strong', el), v.title);
    set($('.ai-detail', el), v.detail);
    set($('.ai-meta', el), v.meta);
    return el;
  }
  const jamData = Array.from({length:24}, () => $('#aiHours').appendChild(document.createElement('i')));
  function renderAktual(v) {
    $('#aiAktual').hidden = !v;
    panel.classList.toggle('ai-lokal', !!v);
    if (!v) return;
    set($('#aiWh'), v.hari);
    set($('#aiWatt'), v.daya);
    set($('#aiLast'), v.terakhir);
    set($('#aiSensor'), v.sensor);
    $('#aiSensor').classList.toggle('aktif', !!v.hidup);
    set($('#aiCoverage'), v.cakupan);
    set($('#aiTime'), v.waktu);
    jamData.forEach((el, i) => {
      const pct = (100 * v.jam[i] / 3600000).toFixed(1) + '%';
      if (el.style.getPropertyValue('--isi') !== pct) el.style.setProperty('--isi', pct);
    });
  }
  function render() {
    const v = predictionView(prediksi, state, fb);
    set($('#aiNote'), v.note);

    const k = card('kipas', v.kipas), bar = $('.ai-bar', k);
    bar.hidden = v.kipas.want == null;
    if (!bar.hidden) {
      bar.style.setProperty('--want', v.kipas.want + '%');
      bar.style.setProperty('--now', (v.kipas.now ?? 0) + '%');
      $('.now', bar).hidden = !v.kipas.now; // kipas mati atau belum diketahui: batang kosong
      set($('.ai-bar-now', k), v.kipas.now === null ? 'Kipas sekarang –' : `Kipas sekarang ${v.kipas.now}%`);
      set($('.ai-bar-want', k), `Saran model ${v.kipas.want}%`);
    }
    $('.ai-bar-key', k).hidden = bar.hidden;

    const t = card('tren', v.tren), word = $('.ai-trend', t);
    renderAktual(v.aktual);
    word.hidden = !v.tren.trend;
    if (v.tren.trend) { word.dataset.trend = v.tren.trend; set($('b', word), v.tren.trend); }
  }

  window.addEventListener('gb:prediksi', (e) => { prediksi = e.detail.prediksi; render(); });
  window.addEventListener('gb:state', (e) => { state = e.detail; render(); });
  window.addEventListener('gb:firebase', (e) => { fb = e.detail; render(); });
  setInterval(render, 1000); // umur prediksi ("12 detik lalu") ikut berjalan
  render();
})();
