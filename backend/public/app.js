(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const css = (v) => getComputedStyle(document.body).getPropertyValue(v).trim();
  const C = {
    amber: css('--amber'), slate: css('--slate'), teal: css('--teal'), red: css('--red'),
    ink: css('--ink'), ink2: css('--ink-2'), rule: css('--rule'), sheet: css('--sheet'), green: '#3fa45b', blue: '#3b8eea',
  };
  const SHOW_GRID = false;
  const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(+v) ? '–' : (+v).toFixed(d));
  const timeStr = (ms) => new Date(ms).toLocaleTimeString('id-ID', { hour12: false });
  const dateStr = (ms) => new Date(ms).toLocaleString('id-ID', { hour12: false });

  let state = { online: false, data: null, energyWh: 0 };
  let ws;

  // Tabs
  $$('.tab').forEach((b) => b.addEventListener('click', () => {
    $$('.tab').forEach((x) => { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', x === b); });
    $$('.tabpane').forEach((p) => (p.hidden = p.id !== 'tab-' + b.dataset.tab));
    if (b.dataset.tab === 'data') loadStats();
    else resizeRadar();
  }));

  function toast(msg, err) {
    const t = $('#toast');
    t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
    clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 2500);
  }

  // Websocket
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'state') { state = m; render(); window.dispatchEvent(new CustomEvent('gb:state', { detail: m })); }
      else if (m.type === 'session') window.dispatchEvent(new CustomEvent('gb:session', { detail: m.session }));
      else if (m.type === 'prediksi') window.dispatchEvent(new CustomEvent('gb:prediksi', { detail: m }));
      else if (m.type === 'heartbeat') { state.devices = m.devices; renderStatus(); }
      else if (m.type === 'event') addEvent(m.event, true);
      else if (m.type === 'error') toast(m.error, true);
    };
    ws.onclose = () => {
      state = { ...state, online: false, devices: {}, data: null };
      render();
      window.dispatchEvent(new CustomEvent('gb:state', { detail: state }));
      setTimeout(connect, 2000);
    };
  }

  const online = (role) => !!state.devices?.[role]?.online;
  const radarReady = () => online('radar') && state.data?.radarOk !== false;
  const boardName = (role) => role === 'radar' ? 'ESP32 1' : 'ESP32 2';
  function send(cmd, role = cmd.count ? 'radar' : 'control') {
    if (!online(role) || ws?.readyState !== WebSocket.OPEN) {
      toast(boardName(role) + ' offline', true);
      return false;
    }
    ws.send(JSON.stringify({ type: 'cmd', ...cmd }));
    return true;
  }

  // Render
  const adviceLinks = {
    lampBox: 'Lihat lampu', fanBox: 'Lihat kipas', connections: 'Lihat koneksi',
    linePanel: 'Lihat hitungan', settingsBox: 'Lihat pengaturan', historyBox: 'Lihat grafik', readings: 'Lihat sensor',
  };
  const adviceRows = $$('.advice-row');
  function renderAdvice() {
    const advice = roomRecommendations(state);
    const levels = Object.values(advice).map(item => item.level);
    const count = levels.filter(level => level === 'suggest' || level === 'check').length;
    const level = levels.includes('check') ? 'check' : count ? 'suggest' : levels.includes('pending') ? 'pending' : 'ok';
    const summary = count ? `${count} hal perlu perhatian` : level === 'pending' ? 'Menunggu data' : '';
    const badge = $('#adviceSummary'), jump = $('#adviceJump');
    // Telemetri tiba berkali-kali per detik. Jaga fokus tautan dan bacakan hanya perubahan ringkasan.
    if (badge.textContent !== summary || badge.dataset.level !== level) {
      badge.textContent = summary;
      badge.hidden = !summary;
      badge.dataset.level = jump.dataset.level = level;
      $('span', jump).textContent = count ? `Lihat ${count} saran` : 'Lihat saran';
    }
    for (const row of adviceRows) {
      const item = advice[row.dataset.topic];
      const title = $('strong', row), detail = $('p', row), link = $('a', row);
      if (row.dataset.level !== item.level) row.dataset.level = item.level;
      if (title.textContent !== item.title) title.textContent = item.title;
      if (detail.textContent !== item.detail) detail.textContent = item.detail;
      if (item.link && link.hash !== '#' + item.link) {
        link.href = '#' + item.link;
        link.textContent = adviceLinks[item.link];
      }
      const hideLink = !item.link;
      if (link.hidden !== hideLink) link.hidden = hideLink;
    }
  }
  $('#rekomendasi').addEventListener('click', e => {
    if (e.target.closest('a')?.hash === '#settingsBox') $('#settingsBox').open = true;
  });
  function renderStatus() {
    renderAdvice();
    for (const role of ['radar', 'control']) {
      const dev = state.devices?.[role], up = online(role);
      const el = $('#' + role + 'Status');
      const link = dev?.link === 'usb' ? 'USB' : 'WiFi';
      const signal = link === 'WiFi' && dev?.rssi != null ? ' · ' + dev.rssi + ' dBm' : '';
      const warning = role === 'radar'
        ? (up && !radarReady() ? 'Cek LD2450' : '')
        : (missingSensors(state).length ? 'Cek I²C' : '');
      el.classList.toggle('on', up);
      el.classList.toggle('warn', !!warning);
      el.title = !up && dev?.lastSeen ? 'Terakhir terhubung pukul ' + timeStr(dev.lastSeen) : '';
      $('.meta', el).textContent = !up ? 'Offline' : warning ? link + ' · ' + warning : link + signal;
      for (const group of $$(':is(.board, .settings) [data-role="' + role + '"]')) {
        group.classList.toggle('offline', !up);
        for (const control of $$('button, input, select', group)) control.disabled = !up;
      }
    }
  }

  let lastRadarTs;
  function render() {
    renderStatus();
    const d = state.data || {};
    const hasRadar = radarReady(), hasControl = online('control');
    const lcdTest = $('#lcdTest');
    lcdTest.hidden = !online('radar') || !d.lcdPhase;
    lcdTest.textContent = d.lcdPhase === 'black' ? 'Hentikan uji layar hitam'
      : d.lcdPhase === 'colors' ? 'Hentikan uji warna' : 'Uji layar LCD (24 detik)';
    const c = countsOf(d);
    // mode garis pintu: jumlah orang = masuk - keluar (minimal yang terlihat di sisi dalam)
    const ln = hasRadar && d.line;
    const people = ln ? Math.max(ln.count, c.in) : c.in;
    $('.occupancy').classList.toggle('waiting', !hasRadar);
    $('#kIn').textContent = hasRadar ? people : '–';
    $('#kDetails').hidden = !hasRadar;
    $('#kOut').textContent = c.out;
    $('#kBlocked').textContent = c.blocked;
    $('#kPresence').textContent = !online('radar') ? 'Menunggu data dari ESP32 1.'
      : !hasRadar ? 'ESP32 1 terhubung. Periksa sambungan radar LD2450.'
      : !d.presence ? 'Ruangan kosong.' : people ? 'Ruangan terisi.' : 'Baru saja kosong, lampu menunggu.';
    $('#kRoomHint').textContent = !hasRadar || ln || (state.zones || []).some((z) => z.type === 'room') ? ''
      : 'Gambar garis pintu atau zona ruangan di denah supaya orang yang masuk & keluar bisa dihitung.';
    $('#linePanel').hidden = !ln;
    if (ln) {
      $('#lEnter').textContent = ln.entered;
      $('#lExit').textContent = ln.exited;
      $('#lSeen').textContent = `${c.in} terlihat di dalam`;
    }
    $('#kTemp').textContent = fmt(d.env?.temp);
    const ov = d.env?.override ?? null;          // suhu uji (null = kipas memakai sensor)
    const ctrlT = ov ?? d.env?.temp;
    $('#kTempSub').textContent = ov === null ? '' : `kipas memakai suhu uji ${fmt(ov)} °C`;
    $('#kPower').textContent = d.power?.power == null ? '–' : fmt(d.power.power / 1000, 2);
    $('#kVI').textContent = d.power?.voltage == null && d.power?.current == null ? '' : `${fmt(d.power?.voltage, 1)} V, ${fmt(d.power?.current, 0)} mA`;
    $('#kEnergy').textContent = fmt(state.energyWh, 2);
    const missing = missingSensors(state);
    $('#sensorNote').hidden = !missing.length;
    $('#sensorList').textContent = missing.join(', ');
    $('#sensorHint').textContent = d.sensors?.i2cBus && d.sensors.i2cBus !== 'ok'
      ? 'Periksa jalur SDA dan SCL di ESP32 2.' : 'Belum terdeteksi oleh ESP32 2';

    const lamp = d.lamp || {};
    const waiting = hasControl && d.radarLinked === false;
    $('#lampRule').hidden = waiting || !hasRadar;
    $('#lampState').textContent = !hasControl ? 'ESP32 2 offline'
      : waiting && lamp.mode === 'auto' ? 'Menunggu radar' : lamp.on ? 'Menyala' : 'Mati';
    $('#lampState').className = 'state' + (lamp.on ? ' on' : '');
    $('.auto-switch input[data-dev="lamp"]').checked = lamp.mode === 'auto';
    $('#lampBox').classList.toggle('is-auto', lamp.mode === 'auto');
    $('#lampOn').classList.toggle('on', lamp.mode === 'manual' && !!lamp.on);
    $('#lampOff').classList.toggle('on', lamp.mode === 'manual' && !lamp.on);
    const fan = d.fan || {};
    $('#fanState').textContent = !hasControl ? 'ESP32 2 offline' : fan.speed ? `Berputar ${fan.speed}%` : 'Mati';
    $('#fanState').className = 'state' + (fan.speed ? ' fan-on' : '');
    $('.auto-switch input[data-dev="fan"]').checked = fan.mode === 'auto';
    $('#fanBox').classList.toggle('is-auto', fan.mode === 'auto');
    if (!hasControl) {
      fanDragging = false;
      clearTimeout(tempSendTimer);
      tempLocalUntil = 0;
    }
    if (!fanDragging) { $('#fanSlider').value = fan.speed || 0; $('#fanVal').textContent = fan.speed || 0; paintSlider(); }

    const s = d.settings || {};
    $('#noteTimeout').textContent = s.lampTimeout ?? '–';
    $$('#fanRules .nCrowd').forEach((el) => (el.textContent = s.crowdCount ?? 3));
    $$('#fanRules .nHot').forEach((el) => (el.textContent = s.fanTempOn ?? 28));
    if (s.fanSlow != null) { $('#rSlow').textContent = s.fanSlow + '%'; $('#rMid').textContent = s.fanMid + '%'; $('#rFast').textContent = s.fanFast + '%'; }
    const rule = fan.rule || '';
    $$('#fanRules td').forEach((td) => td.classList.toggle('on', td.dataset.rule === rule));
    $('#fanRuleNote').textContent = waiting ? 'ESP32 2 menunggu data radar. Kontrol manual tetap tersedia.'
      : !hasRadar && d.radarLinked ? 'ESP32 2 masih menerima data radar.'
      : !hasRadar ? 'Menunggu data radar.'
      : rule === 'kosong' ? 'Ruangan kosong, kipas mati.'
      : `${d.occupancy ?? c.in} orang di dalam, suhu ${fmt(ctrlT)}°C${ov === null ? '' : ' (suhu uji)'}.`;
    renderTempTest(ov, d.env?.temp, s);
    for (const field of $$('.settings input, .settings select')) {
      if (s[field.name] == null) {
        field.value = '';
        delete field.dataset.dirty;
      } else if (!field.dataset.dirty && document.activeElement !== field) {
        field.value = s[field.name];
      }
    }
    const supportsChime = online('radar') && s.chimeMode != null;
    $('#chimeControls').hidden = !supportsChime;
    $('#chimeMode').disabled = !supportsChime;
    for (const option of $('#chimeMode').options) {
      option.hidden = option.disabled = +option.value > (d.chimeMaxMode ?? 2);
    }
    showChimeTest();
    radarMaxRange = s.maxRange || 6000;
    if (!zonesDirty) { draftZones = clone(state.zones || []); renderZoneTable(); }
    if (!hasRadar) {
      current = [];
      trails.forEach(trail => { trail.length = 0; });
      pop.hidden = tip.hidden = true;
      lastRadarTs = null;
    } else if (lastRadarTs !== d.radarTs) {
      pushTargets(d.targets || []);
      lastRadarTs = d.radarTs;
    }
    renderTargetTable(current);
  }
  // firmware lama tidak mengirim state/zona -> anggap semua target valid & di dalam
  const stOf = (t) => t.state || 'ok';
  function countsOf(d) {
    if (d.counts) return d.counts;
    const n = (d.targets || []).length;
    return { in: n, out: 0, blocked: 0 };
  }

  // Kontrol
  $$('.auto-switch input[data-dev]').forEach((i) => i.addEventListener('change', () => {
    send({ [i.dataset.dev]: { mode: i.checked ? 'auto' : 'manual' } });
  }));
  function paintSlider() { const el = $('#fanSlider'); el.style.setProperty('--val', el.value + '%'); }
  $('#lampOn').onclick = () => send({ lamp: { on: true } });
  $('#lampOff').onclick = () => send({ lamp: { on: false } });
  $('#lcdTest').onclick = () => send({ lcdTest: state.data?.lcdPhase === 'radar' }, 'radar');
  function showChimeTest() {
    const playing = !!state.data?.chimePlaying;
    $('#chimeTest').hidden = !playing && !Number($('#chimeMode').value);
    $('#chimeTest').textContent = playing ? 'Hentikan bel' : 'Uji bel sekali';
  }
  $('#chimeMode').onchange = showChimeTest;
  $('#chimeTest').onclick = () => {
    const mode = state.data?.chimePlaying ? 0 : Number($('#chimeMode').value);
    send({ chimeTest: mode }, 'radar');
  };
  let fanDragging = false;
  const slider = $('#fanSlider');
  slider.addEventListener('input', () => { fanDragging = true; $('#fanVal').textContent = slider.value; paintSlider(); });
  slider.addEventListener('change', () => { fanDragging = false; send({ fan: { speed: +slider.value } }); });
  // Koreksi hitungan garis pintu
  $$('#linePanel [data-add]').forEach((b) => (b.onclick = () => send({ count: { add: +b.dataset.add } })));
  $('#countZero').onclick = () => send({ count: { set: 0 } });

  // Suhu uji: suhu buatan yang dipakai algoritma kipas (tidak masuk kolom temp dataset)
  const tt = { box: $('#tempTest'), on: $('#tempTestOn'), val: $('#tempTestVal'), note: $('#tempTestNote') };
  let tempTouched = false, tempLocalUntil = 0, tempSendTimer = 0;
  const tempValue = () => {
    const v = parseFloat(tt.val.value);
    return Number.isFinite(v) ? Math.round(Math.max(0, Math.min(60, v)) * 10) / 10 : null;
  };
  function sendTemp() {
    const v = tempValue();
    if (v === null) { tt.on.checked = false; return toast('Isi suhu uji dulu', true); }
    tt.val.value = v.toFixed(1);
    tempLocalUntil = Date.now() + 1500; // jangan ditimpa telemetri lama sebelum ESP32 menjawab
    send({ temp: { value: v } });
  }
  tt.on.addEventListener('change', () => {
    tempLocalUntil = Date.now() + 1500;
    if (tt.on.checked) sendTemp(); else send({ temp: { mode: 'sensor' } });
  });
  tt.val.addEventListener('input', () => { tempTouched = true; });
  tt.val.addEventListener('change', () => { tempTouched = true; if (tt.on.checked) sendTemp(); });
  tt.val.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); tt.on.checked = true; sendTemp(); } });
  $$('.stepper button', tt.box).forEach((b) => b.addEventListener('click', () => {
    const v = Math.max(0, Math.min(60, (tempValue() ?? 28) + +b.dataset.step));
    tt.val.value = v.toFixed(1);
    tempTouched = true;
    tempLocalUntil = Date.now() + 1500;
    clearTimeout(tempSendTimer);
    if (tt.on.checked) tempSendTimer = setTimeout(sendTemp, 350); // klik beruntun dikirim sekali
  }));
  function renderTempTest(ov, sensorT, s) {
    const mine = Date.now() < tempLocalUntil;
    if (!mine) tt.on.checked = ov !== null;
    tt.box.classList.toggle('on', tt.on.checked);
    if (ov !== null) {
      if (!mine && document.activeElement !== tt.val) tt.val.value = (+ov).toFixed(1);
      tempTouched = true; // nilai terakhir tetap tersimpan setelah kembali ke sensor
    } else if (!tempTouched && document.activeElement !== tt.val) {
      tt.val.value = (+(s.fanTempOn ?? 28)).toFixed(1); // awal: tepat di ambang panas
    }
    tt.note.textContent = ov !== null
      ? `Aturan kipas memakai ${fmt(ov)} °C, bukan sensor (${fmt(sensorT)} °C). Kembali ke sensor bila ESP32 2 restart.`
      : 'Pakai suhu buatan untuk menguji aturan kipas tanpa memanaskan ruangan.';
  }

  for (const form of $$('.settings form')) {
    form.addEventListener('input', (e) => { e.target.dataset.dirty = '1'; });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const role = form.dataset.role, settings = {};
      for (const [key, value] of new FormData(form)) if (value !== '') settings[key] = +value;
      if (settings.fanSlow > settings.fanMid || settings.fanMid > settings.fanFast) return toast('Urutan kipas harus pelan ≤ sedang ≤ cepat', true);
      if (send({ settings }, role)) {
        for (const field of $$('input, select', form)) delete field.dataset.dirty;
        toast('Pengaturan dikirim ke ' + boardName(role));
      }
    });
  }

  // Radar
  const canvas = $('#radar');
  const ctx = canvas.getContext('2d');
  const RANGE = 6000, FOV = 60 * Math.PI / 180;
  let radarMaxRange = 6000;
  const trails = [[], [], []];
  let current = [];
  const disp = {};
  let lastDraw = performance.now();
  function dispPos(t, dt) {
    const key = t.id + ':' + stOf(t), d = disp[t.id];
    if (!d || d.key !== key || Math.hypot(t.x - d.x, t.y - d.y) > 1500) { disp[t.id] = { x: t.x, y: t.y, key }; return disp[t.id]; }
    const k = 1 - Math.exp(-dt / 70); // ~70 ms konstanta waktu
    d.x += (t.x - d.x) * k; d.y += (t.y - d.y) * k;
    return d;
  }
  let geo = { w: 0, h: 0, cx: 0, cy: 0, scale: 1 };

  // Proyeksi radar dengan sudut pandang ±60°.
  const RC = {
    sector: '#1a1f27', grid: '#2c323b', label: '#7d8590', edge: '#323944', text: '#f2f2f2',
    ids: ['#3b8eea', '#e8743b', '#3fb27f'], blk: '#e5534b', room: '#9b8cf0', blind: '#7d8590', line: '#ec6cc0',
  };
  const idColor = (id) => RC.ids[(id - 1) % 3];
  $('#radarLegend').innerHTML =
    RC.ids.map((c, i) => `<li><i style="background:${c}"></i>Target ${i + 1}</li>`).join('') +
    `<li><i style="background:none;border:2px solid ${RC.label}"></i>Di luar ruangan</li>` +
    `<li><i class="sq" style="background:none;border:2px solid ${RC.room}"></i>Zona ruangan</li>` +
    `<li><i class="bar" style="background:${RC.line}"></i>Garis pintu</li>` +
    `<li><i class="sq" style="background:none;border:2px solid ${RC.blk}"></i>Diblokir</li>` +
    `<li><i class="sq" style="background:none;border:2px dashed ${RC.blind}"></i>Blind spot</li>`;
  $('#editZones').addEventListener('click', (e) => {
    const on = !$('.room > .sheet').classList.contains('editing');
    $('.room > .sheet').classList.toggle('editing', on);
    e.target.setAttribute('aria-expanded', on);
    e.target.textContent = on ? 'Selesai' : 'Atur zona';
    if (!on) $('#zoneTools button[data-tool=""]').click();
  });

  function resizeRadar() {
    const r = canvas.getBoundingClientRect();
    if (r.width < 120 || r.height < 120) return; // kanvas tersembunyi / belum punya ukuran
    const dpr = window.devicePixelRatio || 1;
    canvas.width = r.width * dpr; canvas.height = r.height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pad = 34;
    const scale = Math.min((r.height - pad - 24) / RANGE, (r.width / 2 - pad) / (RANGE * Math.sin(FOV)));
    geo = { w: r.width, h: r.height, cx: r.width / 2, cy: r.height - 24, scale };
    patterns = null;
  }
  window.addEventListener('resize', () => { resizeRadar(); clearTimeout(resizeRadar.h); resizeRadar.h = setTimeout(loadHistory, 300); });

  function pushTargets(targets) {
    const now = performance.now();
    current = targets;
    for (const t of targets) if (stOf(t) === 'ok') trails[t.id - 1].push({ x: t.x, y: t.y, t: now, zone: t.zone });
  }
  // Balik sumbu X juga saat memetakan klik kembali ke koordinat sensor.
  const viewX = x => -x;
  const toPx = (x, y) => [geo.cx + viewX(x) * geo.scale, geo.cy - y * geo.scale];
  const toMm = (px, py) => [Math.round(viewX(px - geo.cx) / geo.scale), Math.round((geo.cy - py) / geo.scale)];
  const viewAngle = t => (Math.atan2(viewX(t.x), t.y) * 180 / Math.PI).toFixed(0);

  function zoneRect(z, project) {
    const [a, top] = project(z.x1, z.y2), [b, bottom] = project(z.x2, z.y1);
    return [Math.min(a, b), top, Math.abs(b - a), bottom - top];
  }

  function entryDirection(z) {
    // Normal masuk di sensor (dy, -dx). Sumbu Y piksel mengarah ke bawah.
    const dx = z.x2 - z.x1, dy = z.y2 - z.y1;
    const len = Math.hypot(dx, dy) || 1;
    return [viewX(dy) / len, dx / len];
  }

  const ZSTYLE = {
    room: { stroke: RC.room, fill: 'rgba(155,140,240,0.06)', label: 'Ruangan', hatch: false, width: 1.5 },
    block: { stroke: RC.blk, fill: 'rgba(229,83,75,0.08)', label: 'Diblokir', hatch: true, width: 1.5 },
    blind: { stroke: RC.blind, fill: 'rgba(125,133,144,0.08)', label: 'Blind spot', hatch: true, width: 1.2 },
    line: { stroke: RC.line, fill: 'rgba(236,108,192,0.25)', label: 'Garis pintu' },
  };
  function hatchPattern(color, alpha = 0.45) {
    const c = document.createElement('canvas'); c.width = c.height = 8;
    const g = c.getContext('2d'); g.strokeStyle = color; g.globalAlpha = alpha; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, 8); g.lineTo(8, 0); g.stroke();
    return ctx.createPattern(c, 'repeat');
  }
  let patterns = null;

  function drawLine(z, preview) {
    const [ax, ay] = toPx(z.x1, z.y1), [bx, by] = toPx(z.x2, z.y2);
    const [nx, ny] = entryDirection(z);
    const mx = (ax + bx) / 2, my = (ay + by) / 2, A = 30;
    ctx.save();
    ctx.strokeStyle = RC.line; ctx.fillStyle = RC.line; ctx.lineCap = 'round';
    ctx.lineWidth = z.id === hoverZone ? 5 : 3.5;
    ctx.setLineDash(preview ? [8, 6] : []);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    ctx.setLineDash([]);
    const fx = mx - nx * A, fy = my - ny * A, tx = mx + nx * A, ty = my + ny * A, h = 9;
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(fx, fy); ctx.lineTo(tx, ty); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(tx, ty);
    ctx.lineTo(tx - nx * h - ny * h * 0.6, ty - ny * h + nx * h * 0.6);
    ctx.lineTo(tx - nx * h + ny * h * 0.6, ty - ny * h - nx * h * 0.6); ctx.closePath(); ctx.fill();
    ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'left';
    const lw = ctx.measureText('MASUK').width, lx = nx >= 0 ? tx + nx * 8 : tx + nx * 8 - lw, ly = ty + ny * 8 + 4;
    ctx.fillStyle = RC.sector; ctx.fillRect(lx - 3, ly - 11, lw + 6, 15); // latar supaya tidak menimpa label jarak
    ctx.fillStyle = RC.line; ctx.fillText('MASUK', lx, ly);
    ctx.font = '11px system-ui, sans-serif'; ctx.globalAlpha = 0.85; ctx.textAlign = nx >= 0 ? 'right' : 'left';
    ctx.fillText('keluar', fx - nx * 8, fy - ny * 8 + 4);
    ctx.globalAlpha = 1; ctx.textAlign = 'left';
    if (z.name) ctx.fillText(z.name, Math.max(ax, bx) + 8, Math.min(ay, by) + 4);
    ctx.restore();
  }
  // Garis baru mengarah masuk ke kanan layar atau mendekati sensor.
  function orientLine(z) {
    const [nx, ny] = entryDirection(z);
    const flip = Math.abs(nx) >= Math.abs(ny) ? nx < 0 : ny < 0;
    return flip ? { ...z, x1: z.x2, y1: z.y2, x2: z.x1, y2: z.y1 } : z;
  }

  function drawZone(z, preview) {
    if (z.type === 'line') return drawLine(preview ? orientLine(z) : z, preview);
    const st = ZSTYLE[z.type];
    const [x1, y1, w, h] = zoneRect(z, toPx);
    ctx.fillStyle = st.fill; ctx.fillRect(x1, y1, w, h);
    if (st.hatch) { ctx.fillStyle = patterns[z.type]; ctx.fillRect(x1, y1, w, h); }
    ctx.lineWidth = st.width + (z.id === hoverZone ? 1.5 : 0); ctx.strokeStyle = st.stroke;
    ctx.setLineDash(preview ? [6, 4] : z.type === 'blind' ? [4, 3] : []);
    ctx.strokeRect(x1, y1, w, h); ctx.setLineDash([]);
    ctx.font = '12px system-ui, sans-serif'; ctx.fillStyle = st.stroke; ctx.textAlign = 'left';
    if (w > 30 && h > 14) ctx.fillText(z.name || st.label, x1 + 6, y1 + 15, w - 10);
  }

  const editing = () => $('.room > .sheet').classList.contains('editing');
  function targetLabel(text, x, y, gap) {
    const left = x + gap + ctx.measureText(text).width > geo.w;
    ctx.textAlign = left ? 'right' : 'left';
    ctx.fillText(text, x + (left ? -gap : gap), y);
  }
  function drawRadar() {
    try { if (geo.scale > 0) drawRadarFrame(); } catch (e) { console.error(e); }
    requestAnimationFrame(drawRadar);
  }
  function drawRadarFrame() {
    const { w, h, cx, cy, scale } = geo;
    const R = RANGE * scale, a0 = -Math.PI / 2 - FOV, a1 = -Math.PI / 2 + FOV;
    const now = performance.now();
    if (!patterns) patterns = { block: hatchPattern(RC.blk), blind: hatchPattern(RC.blind, 0.4), fov: hatchPattern('#3a3f47', 0.35) };
    ctx.clearRect(0, 0, w, h);

    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, w, cy + 1);
    ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a1, a0, true); ctx.closePath();
    ctx.fillStyle = patterns.fov; ctx.fill('evenodd');
    ctx.restore();

    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a1); ctx.closePath();
    ctx.fillStyle = RC.sector; ctx.fill();

    // cincin jarak tiap 1 m
    ctx.lineWidth = 1; ctx.strokeStyle = RC.grid;
    for (let mm = 1000; mm <= RANGE; mm += 1000) { ctx.beginPath(); ctx.arc(cx, cy, mm * scale, a0, a1); ctx.stroke(); }
    // garis sudut tiap 20°
    for (let deg = -60; deg <= 60; deg += 20) {
      const a = -Math.PI / 2 + deg * Math.PI / 180;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + R * Math.cos(a), cy + R * Math.sin(a)); ctx.stroke();
    }
    // garis bantu tiap 0,5 m (tipis)
    ctx.setLineDash([2, 4]); ctx.strokeStyle = '#252a32';
    for (let mm = 500; mm < RANGE; mm += 1000) { ctx.beginPath(); ctx.arc(cx, cy, mm * scale, a0, a1); ctx.stroke(); }
    ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0, a1); ctx.closePath();
    ctx.strokeStyle = RC.edge; ctx.lineWidth = 1; ctx.stroke();
    ctx.font = '11px system-ui, sans-serif'; ctx.fillStyle = RC.label;
    for (let deg = -60; deg <= 60; deg += 20) {
      const a = -Math.PI / 2 + deg * Math.PI / 180, rr = R + (Math.abs(deg) === 60 ? 8 : 14);
      ctx.textAlign = deg < 0 ? 'right' : deg > 0 ? 'left' : 'center';
      ctx.fillText(`${deg > 0 ? '+' : ''}${deg}°`, cx + rr * Math.cos(a), cy + rr * Math.sin(a) + (deg === 0 ? -2 : 4));
    }
    ctx.textAlign = 'left';
    for (let m = 1; m <= RANGE / 1000; m++) ctx.fillText(`${m} m`, cx + 5, cy - m * 1000 * scale + 13);
    ctx.fillStyle = '#5c636d'; ctx.textAlign = 'left';
    ctx.fillText('Di luar jangkauan sensor', 10, cy - 4);

    if (radarMaxRange < RANGE) {
      ctx.setLineDash([5, 5]); ctx.strokeStyle = RC.label;
      ctx.beginPath(); ctx.arc(cx, cy, radarMaxRange * scale, a0, a1); ctx.stroke(); ctx.setLineDash([]);
    }

    for (const type of ['room', 'blind', 'block', 'line']) for (const z of draftZones) if (z.type === type) drawZone(z);
    if (dragRect) drawZone(dragRect, true);

    // jejak 3 detik terakhir
    trails.forEach((tr, i) => {
      while (tr.length && now - tr[0].t > 3000) tr.shift();
      if (tr.length < 2) return;
      ctx.beginPath();
      tr.forEach((p, k) => { const [x, y] = toPx(p.x, p.y); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.globalAlpha = 0.55; ctx.strokeStyle = RC.ids[i]; ctx.lineWidth = 1.5; ctx.stroke(); ctx.globalAlpha = 1;
    });

    const live = radarReady() ? current : [];
    const dt = Math.min(200, now - lastDraw); lastDraw = now;
    for (const id of Object.keys(disp)) if (!live.some((t) => String(t.id) === id)) delete disp[id];
    for (const t of live) {
      const dp = dispPos(t, dt);
      const [px, py] = toPx(dp.x, dp.y), s = stOf(t);
      if (s === 'ok') {
        const c = idColor(t.id), out = t.zone === 'out';
        ctx.beginPath(); ctx.arc(px, py, 12, 0, 2 * Math.PI);
        ctx.globalAlpha = out ? 0.12 : 0.25; ctx.fillStyle = c; ctx.fill(); ctx.globalAlpha = 1;
        ctx.beginPath(); ctx.arc(px, py, 6, 0, 2 * Math.PI);
        if (out) { ctx.lineWidth = 2; ctx.strokeStyle = c; ctx.stroke(); }
        else { ctx.fillStyle = c; ctx.fill(); }
        ctx.fillStyle = RC.text; ctx.font = '600 12px system-ui, sans-serif';
        targetLabel(`T${t.id} · ${(Math.hypot(t.x, t.y) / 1000).toFixed(2)} m${out ? ' · luar' : ''}`, px, py - 6, 16);
      } else if (showAnom) {
        ctx.strokeStyle = s === 'blocked' ? RC.blk : RC.label; ctx.lineWidth = 1.5;
        ctx.setLineDash(s === 'pending' ? [3, 3] : []);
        ctx.beginPath(); ctx.arc(px, py, 6, 0, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
        if (s === 'blocked') { ctx.beginPath(); ctx.moveTo(px - 3.5, py - 3.5); ctx.lineTo(px + 3.5, py + 3.5); ctx.moveTo(px + 3.5, py - 3.5); ctx.lineTo(px - 3.5, py + 3.5); ctx.stroke(); }
        ctx.fillStyle = ctx.strokeStyle; ctx.font = '11px system-ui, sans-serif';
        targetLabel(s === 'blocked' ? `Anomali (${REASON[t.reason] || t.reason})` : 'Belum dipastikan', px, py + 4, 12);
      }
    }

    ctx.beginPath(); ctx.moveTo(cx, cy - 7); ctx.lineTo(cx - 7, cy + 5); ctx.lineTo(cx + 7, cy + 5); ctx.closePath();
    ctx.fillStyle = RC.ids[0]; ctx.fill();
    ctx.fillStyle = RC.label; ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('HLK-LD2450', cx, cy + 17);
    if (!radarReady()) { ctx.fillStyle = RC.label; ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'right'; ctx.fillText('Tidak ada data', w - 10, 16); }
    ctx.textAlign = 'left';
  }
  const REASON = { zone: 'zona blokir', static: 'diam terlalu lama', range: 'di luar jangkauan' };

  // Editor zona
  const clone = (o) => JSON.parse(JSON.stringify(o));
  let draftZones = [], zonesDirty = false, tool = '', dragStart = null, dragRect = null, hoverZone = null, showAnom = false;
  const TOOL_HINT = {
    '': 'Klik titik orang di denah untuk memblokirnya jika itu anomali.',
    room: 'Seret di denah untuk menggambar batas ruangan. Orang di luar batas ini dihitung di luar ruangan.',
    block: 'Seret di denah di sekitar sumber pantulan seperti AC, kipas, kaca, atau logam. Titik di area ini disembunyikan dan tidak dicatat.',
    blind: 'Seret di denah untuk menandai area yang tidak terlihat radar, misalnya di balik lemari.',
    line: 'Seret di denah melintasi pintu untuk membuat garis hitung. Orang yang menyeberang searah panah dihitung MASUK, '
      + 'arah sebaliknya KELUAR. Bawaannya: dari kiri ke kanan = masuk. Bila terbalik, klik Balik arah di tabel zona.',
  };
  $('#showAnom').addEventListener('change', (e) => { showAnom = e.target.checked; renderTargetTable(current); });
  $$('#zoneTools button').forEach((b) => b.addEventListener('click', () => {
    tool = b.dataset.tool;
    $$('#zoneTools button').forEach((x) => x.classList.toggle('on', x === b));
    canvas.classList.toggle('drawing', !!tool);
    $('#toolHint').textContent = TOOL_HINT[tool];
    $('#targetPop').hidden = true;
  }));
  function canvasXY(e) { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  canvas.addEventListener('mousedown', (e) => {
    if (!tool) return;
    dragStart = toMm(...canvasXY(e));
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragStart) return;
    const [x, y] = toMm(...canvasXY(e));
    if (tool === 'line') { dragRect = { type: 'line', x1: dragStart[0], y1: Math.max(0, dragStart[1]), x2: x, y2: Math.max(0, y) }; return; }
    dragRect = { type: tool, x1: Math.min(dragStart[0], x), x2: Math.max(dragStart[0], x), y1: Math.max(0, Math.min(dragStart[1], y)), y2: Math.max(dragStart[1], y) };
  });
  window.addEventListener('mouseup', () => {
    if (!dragStart) return;
    const z = dragRect; dragStart = null; dragRect = null;
    if (z && z.type === 'line') {
      if (Math.hypot(z.x2 - z.x1, z.y2 - z.y1) < 300) return toast('Garis pintu terlalu pendek (minimal 30 cm)', true);
      return addZone(orientLine(z));
    }
    if (!z || z.x2 - z.x1 < 100 || z.y2 - z.y1 < 100) return;
    addZone(z);
  });
  function addZone(z) {
    const devCount = draftZones.filter((x) => x.type !== 'blind').length;
    if (z.type === 'line') draftZones = draftZones.filter((x) => x.type !== 'line'); // hanya satu garis pintu
    else if (z.type !== 'blind' && devCount >= 10) return toast('Maksimal 10 zona ruangan + blokir + garis pintu', true);
    draftZones.push({ id: Math.random().toString(36).slice(2, 9), name: '', ...z });
    markDirty();
  }
  function markDirty() { zonesDirty = true; renderZoneTable(); }
  function renderZoneTable() {
    const t = $('#zoneTbl');
    const c = { room: 0, block: 0, blind: 0, line: 0 };
    draftZones.forEach((z) => c[z.type]++);
    $('#zoneSummary').textContent = `${c.room} ruangan, ${c.block} area diblokir, ${c.blind} blind spot` + (c.line ? ', garis pintu' : '') + (zonesDirty ? ', belum disimpan' : '');
    $('#zoneSave').hidden = $('#zoneCancel').hidden = !zonesDirty;
    if (!draftZones.length) {
      t.innerHTML = '<tbody><tr><td class="muted">Belum ada zona. Pilih Gambar ruangan, lalu seret di denah untuk menandai batas ruangan.</td></tr></tbody>';
      return;
    }
    t.innerHTML = '<thead><tr><th>Jenis</th><th>Nama</th><th>Lebar (m)</th><th>Jarak dari radar (m)</th><th></th></tr></thead><tbody>' +
      draftZones.map((z, i) => {
        const st = ZSTYLE[z.type], line = z.type === 'line';
        const width = line ? Math.hypot(z.x2 - z.x1, z.y2 - z.y1) : z.x2 - z.x1;
        const yLo = Math.min(z.y1, z.y2), yHi = Math.max(z.y1, z.y2);
        return `<tr data-i="${i}" data-id="${z.id}"><td><span class="zswatch" style="border-color:${st.stroke};background:${st.fill}"></span>${st.label}</td>` +
          `<td><input data-i="${i}" maxlength="32" placeholder="mis. ${z.type === 'room' ? 'Ruang kelas' : z.type === 'block' ? 'AC' : line ? 'Pintu depan' : 'Lemari'}" value="${(z.name || '').replace(/"/g, '&quot;')}"></td>` +
          `<td>${(width / 1000).toFixed(1)}</td><td>${(yLo / 1000).toFixed(1)} sampai ${(yHi / 1000).toFixed(1)}</td>` +
          `<td>${line ? `<button data-flip="${i}">Balik arah</button> ` : ''}<button data-del="${i}">Hapus</button></td></tr>`;
      }).join('') + '</tbody>';
  }
  $('#zoneTbl').addEventListener('input', (e) => { if (e.target.dataset.i) { draftZones[+e.target.dataset.i].name = e.target.value; zonesDirty = true; $('#zoneSave').hidden = $('#zoneCancel').hidden = false; } });
  $('#zoneTbl').addEventListener('click', (e) => {
    const { del, flip } = e.target.dataset;
    if (del !== undefined) { draftZones.splice(+del, 1); markDirty(); }
    if (flip !== undefined) { const z = draftZones[+flip]; Object.assign(z, { x1: z.x2, y1: z.y2, x2: z.x1, y2: z.y1 }); markDirty(); }
  });
  $('#zoneTbl').addEventListener('mouseover', (e) => { hoverZone = e.target.closest('tr')?.dataset.id || null; });
  $('#zoneTbl').addEventListener('mouseleave', () => (hoverZone = null));
  $('#zoneCancel').onclick = () => { draftZones = clone(state.zones || []); zonesDirty = false; renderZoneTable(); };
  $('#zoneSave').onclick = saveZones;
  async function saveZones() {
    const r = await fetch('/api/zones', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ zones: draftZones }) })
      .then((x) => x.json()).catch(() => ({ ok: false, error: 'Gagal menghubungi server' }));
    if (!r.ok) return toast(r.error, true);
    state.zones = r.zones; draftZones = clone(r.zones); zonesDirty = false; renderZoneTable();
    toast(r.synced ? 'Zona tersimpan dan dikirim ke ESP32 1' : 'Zona tersimpan. Dikirim saat ESP32 1 tersambung');
  }

  function placeTargetInfo(el, x, y) {
    el.hidden = false;
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = Math.max(0, x + 14 + w <= geo.w ? x + 14 : x - 14 - w) + 'px';
    el.style.top = Math.max(0, y + 14 + h <= geo.h ? y + 14 : y - 14 - h) + 'px';
  }

  // klik target -> blokir area anomali
  const pop = $('#targetPop');
  canvas.addEventListener('click', (e) => {
    if (tool) return;
    const [mx, my] = canvasXY(e);
    const hit = current.find((t) => (stOf(t) === 'ok' || showAnom) && (() => { const q = disp[t.id] || t; const [px, py] = toPx(q.x, q.y); return Math.hypot(px - mx, py - my) < 16; })());
    if (!hit || !radarReady()) { pop.hidden = true; return; }
    const blocked = stOf(hit) === 'blocked';
    pop.innerHTML = `<b>Orang ${hit.id}, ${hit.zone === 'out' ? 'di luar' : 'di dalam'} ruangan</b>${(Math.hypot(hit.x, hit.y) / 1000).toFixed(2)} m dari radar` +
      (blocked ? `<br><span class="muted">Sudah disaring karena ${REASON[hit.reason] || hit.reason}</span>` :
        `<div class="row"><button class="btn danger small" id="blockHere">Blokir area ini</button></div><p class="muted" style="margin-top:8px">Bukan orang? Area 0,8 × 0,8 m di sekitar titik ini akan diabaikan dan tidak dicatat.</p>`);
    tip.hidden = true;
    placeTargetInfo(pop, mx, my);
    const b = $('#blockHere');
    if (b) b.onclick = () => {
      addZone({ type: 'block', name: `Pantulan di ${(Math.hypot(hit.x, hit.y) / 1000).toFixed(1)} m`, x1: hit.x - 400, x2: hit.x + 400, y1: Math.max(0, hit.y - 400), y2: hit.y + 400 });
      pop.hidden = true; saveZones();
    };
  });
  document.addEventListener('click', (e) => { if (!pop.contains(e.target) && e.target !== canvas) pop.hidden = true; });

  const tip = $('#radarTip');
  canvas.addEventListener('mousemove', (e) => {
    if (tool || !pop.hidden) { tip.hidden = true; return; }
    const [mx, my] = canvasXY(e);
    const hit = current.find((t) => (stOf(t) === 'ok' || showAnom) && (() => { const q = disp[t.id] || t; const [px, py] = toPx(q.x, q.y); return Math.hypot(px - mx, py - my) < 16; })());
    canvas.style.cursor = hit ? 'pointer' : '';
    if (!hit || !radarReady()) { tip.hidden = true; return; }
    tip.innerHTML = targetTip(hit);
    placeTargetInfo(tip, mx, my);
  });
  canvas.addEventListener('mouseleave', () => (tip.hidden = true));
  function targetTip(t) {
    return `<b>Orang ${t.id}, ${t.zone === 'out' ? 'di luar' : 'di dalam'} ruangan</b>X ${(viewX(t.x) / 1000).toFixed(2)} m, Y ${(t.y / 1000).toFixed(2)} m<br>` +
      `Sudut ${viewAngle(t)}°, ${Math.abs(t.speed)} cm/s<br>Klik untuk memblokir jika bukan orang`;
  }

  function renderTargetTable(targets) {
    const tb = $('#targetTbl tbody');
    if (!radarReady()) { tb.innerHTML = '<tr><td colspan="7" class="muted">Menunggu data radar</td></tr>'; return; }
    const rows = targets.filter((t) => stOf(t) === 'ok' || (showAnom && stOf(t) !== 'none'));
    if (!rows.length) { tb.innerHTML = '<tr><td colspan="7" class="muted">Tidak ada orang terdeteksi</td></tr>'; return; }
    tb.innerHTML = rows.map((t) => {
      const s = stOf(t);
      const dir = t.speed < 0 ? 'mendekat' : t.speed > 0 ? 'menjauh' : 'diam';
      const cls = s === 'ok' ? (t.zone === 'out' ? 'out' : 'in') : 'anom';
      const zone = s === 'blocked' ? `Anomali, ${REASON[t.reason] || t.reason}` : s === 'pending' ? 'Belum dipastikan' : t.zone === 'out' ? 'Di luar' : 'Di dalam';
      return `<tr class="${s === 'ok' ? '' : 'anom'}"><td><span class="pin ${cls}">${t.id}</span></td><td><span class="pos ${cls}">${zone}</span></td>` +
        `<td>${(viewX(t.x) / 1000).toFixed(2)} m</td><td>${(t.y / 1000).toFixed(2)} m</td>` +
        `<td>${(Math.hypot(t.x, t.y) / 1000).toFixed(2)} m</td>` +
        `<td>${viewAngle(t)}°</td>` +
        `<td>${Math.abs(t.speed)} cm/s ${dir}</td></tr>`;
    }).join('');
  }

  // Grafik SVG
  let histMinutes = 60;
  $$('#histRange button').forEach((b) => b.addEventListener('click', () => {
    $$('#histRange button').forEach((x) => x.classList.toggle('on', x === b));
    histMinutes = +b.dataset.min; loadHistory();
  }));

  async function loadHistory() {
    const to = Date.now(), from = to - histMinutes * 60000;
    const r = await fetch(`/api/history?from=${from}&to=${to}`).then((x) => x.json()).catch(() => null);
    if (!r) return;
    $$('.chart').forEach((fig) => drawChart(fig, r.rows, from, to));
  }

  function niceTicks(min, max, n = 4) {
    if (min === max) { min -= 1; max += 1; }
    const raw = (max - min) / n, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    const out = []; for (let v = lo; v <= hi + step / 2; v += step) out.push(+v.toFixed(6));
    return out;
  }

  function drawChart(fig, rows, from, to) {
    const key = fig.dataset.key, k = +(fig.dataset.scale || 1), unit = fig.dataset.unit;
    const pts = rows.filter((r) => r[key] !== null).map((r) => ({ t: r.t, v: r[key] * k }));
    const svgW = fig.clientWidth;
    const isLast = true;
    const W = Math.max(260, Math.round(svgW || 600)), H = fig.dataset.step ? 64 : 96, L = 36, R = 8, T = 6, B = isLast ? 20 : 6;
    const color = C[fig.dataset.color] || C.ink;
    const last = pts.length ? pts[pts.length - 1].v : null;
    const dec = fig.dataset.step ? 0 : 1;
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${fig.dataset.title}">`;
    if (!pts.length) {
      svg += `<text class="empty" x="${W / 2}" y="${H / 2}" text-anchor="middle">Belum ada data di rentang ini</text></svg>`;
    } else {
      const vs = pts.map((p) => p.v);
      const ticks = fig.dataset.step
        ? Array.from({ length: Math.max(1, Math.ceil(Math.max(...vs))) + 1 }, (_, i) => i)
        : niceTicks(Math.min(...vs), Math.max(...vs));
      const y0 = ticks[0], y1 = ticks[ticks.length - 1];
      const X = (t) => L + (t - from) / (to - from) * (W - L - R);
      const Y = (v) => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);
      svg += '<g class="grid">' + ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/>`).join('') + '</g>';
      svg += '<g class="axis">' + ticks.map((v) => `<text x="${L - 6}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`).join('');
      for (let i = 0; isLast && i <= 4; i++) {
        const t = from + (to - from) * i / 4;
        svg += `<text x="${X(t)}" y="${H - 4}" text-anchor="${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}">${new Date(t).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</text>`;
      }
      svg += '</g>';
      // putus garis bila ada celah data
      const gap = Math.max(5000, (to - from) / 150);
      let d = '', a = '', seg = [];
      const stepped = !!fig.dataset.step;
      const pathOf = (sg) => sg.map((p, i) => {
        const xy = `${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`;
        return i && stepped ? `H${X(p.t).toFixed(1)}V${Y(p.v).toFixed(1)}` : (i ? 'L' : '') + xy;
      }).join('');
      const flush = () => {
        if (!seg.length) return;
        d += 'M' + pathOf(seg);
        a += `M${X(seg[0].t).toFixed(1)},${Y(y0)}L` + pathOf(seg) + `L${X(seg[seg.length - 1].t).toFixed(1)},${Y(y0)}Z`;
        seg = [];
      };
      pts.forEach((p, i) => { if (i && p.t - pts[i - 1].t > gap) flush(); seg.push(p); });
      flush();
      svg += `<path class="area" d="${a}" fill="${color}"/><path class="line" d="${d}" stroke="${color}"/>`;
      svg += `<line class="cross" y1="${T}" y2="${H - B}" visibility="hidden"/>`;
      svg += `<rect x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent" class="hit"/></svg>`;
      fig._chart = { pts, X, Y, L, R, W };
    }
    fig.innerHTML = `<figcaption><span>${fig.dataset.title}</span><b>${last === null ? '–' : last.toFixed(dec + (k < 1 ? 1 : 0)) + ' ' + unit}</b></figcaption><div class="plot">${svg}<div class="tooltip" hidden></div></div>`;
    const s = $('svg', fig), hit = $('.hit', fig);
    if (!hit) return;
    const cross = $('.cross', fig), tipEl = $('.tooltip', fig);
    hit.addEventListener('mousemove', (e) => {
      const { pts, X, L, R, W } = fig._chart, r = s.getBoundingClientRect();
      const sx = (e.clientX - r.left) / r.width * W;
      let best = pts[0];
      for (const p of pts) if (Math.abs(X(p.t) - sx) < Math.abs(X(best.t) - sx)) best = p;
      const bx = X(best.t);
      cross.setAttribute('x1', bx); cross.setAttribute('x2', bx); cross.setAttribute('visibility', 'visible');
      tipEl.innerHTML = `<b>${best.v.toFixed(dec + (k < 1 ? 2 : 0))} ${unit}</b>${dateStr(best.t)}`;
      tipEl.hidden = false;
      const px = bx / W * r.width;
      tipEl.style.left = Math.min(px + 12, r.width - 150) + 'px'; tipEl.style.top = '24px';
    });
    hit.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); tipEl.hidden = true; });
  }

  // Events
  function addEvent(ev, prepend) {
    const li = document.createElement('li');
    li.innerHTML = `<time>${timeStr(ev.ts)}</time><span class="ev ${ev.type}"></span><span></span>`;
    li.lastChild.textContent = ev.detail || ev.type;
    const ul = $('#events');
    prepend ? ul.prepend(li) : ul.append(li);
    while (ul.children.length > 200) ul.lastChild.remove();
  }
  async function loadEvents() {
    const evs = await fetch('/api/events?limit=100').then((r) => r.json()).catch(() => []);
    $('#events').innerHTML = ''; evs.forEach((e) => addEvent(e, false));
  }

  // Dataset
  const DICT = {
    ts: ['ms', 'Waktu sampel (epoch milidetik, UTC)'],
    temp: ['°C', 'Suhu ruangan (AHT20; BMP280 bila AHT20 tidak ada). Selalu suhu sensor'],
    temp_override: ['°C', 'Suhu uji dari dashboard yang dipakai algoritma kipas. Kosong = algoritma memakai suhu sensor'],
    voltage: ['V', 'Tegangan jalur lampu 12V (INA219)'],
    current_ma: ['mA', 'Arus lampu (INA219)'],
    power_mw: ['mW', 'Daya lampu (INA219)'],
    energy_wh: ['Wh', 'Energi lampu kumulatif (integrasi daya di backend)'],
    presence: ['0/1', 'Ruangan terisi (termasuk masa tunggu timeout lampu)'],
    target_count: ['orang', 'Jumlah target valid (dalam + luar). Target anomali/blokir tidak dihitung'],
    in_count: ['orang', 'Jumlah orang di dalam zona ruangan'],
    out_count: ['orang', 'Jumlah orang di luar zona ruangan'],
    occupancy: ['orang', 'Jumlah orang yang dipakai algoritma lampu/kipas (bertahan selama jeda kosong)'],
    line_count: ['orang', 'Hitungan garis pintu: masuk dikurangi keluar. Kosong bila tidak ada garis pintu'],
    blocked_count: ['target', 'Jumlah target anomali yang disaring (zona blokir, diam terlalu lama, di luar jangkauan)'],
    t1_x: ['mm', 'Posisi X asli sensor. Nilai negatif tampil di kanan denah. Kosong bila target anomali'],
    t1_y: ['mm', 'Target 1 posisi Y (jarak ke depan sensor)'],
    t1_speed: ['cm/s', 'Target 1 kecepatan radial (negatif = mendekat)'],
    t1_zone: ['0/1', 'Target 1: 1 = di dalam ruangan, 0 = di luar'],
    t2_x: ['mm', 'Target 2 posisi X'], t2_y: ['mm', 'Target 2 posisi Y'], t2_speed: ['cm/s', 'Target 2 kecepatan'], t2_zone: ['0/1', 'Target 2 dalam/luar'],
    t3_x: ['mm', 'Target 3 posisi X'], t3_y: ['mm', 'Target 3 posisi Y'], t3_speed: ['cm/s', 'Target 3 kecepatan'], t3_zone: ['0/1', 'Target 3 dalam/luar'],
    lamp_on: ['0/1', 'Status relay lampu'],
    lamp_auto: ['0/1', '1 = mode otomatis, 0 = manual'],
    fan_speed: ['%', 'Kecepatan kipas (PWM)'],
    fan_auto: ['0/1', '1 = mode otomatis, 0 = manual'],
    rssi: ['dBm', 'Kekuatan sinyal WiFi ESP32 1 (radar)'],
    control_rssi: ['dBm', 'Kekuatan sinyal WiFi ESP32 2 (kontrol)'],
    session_id: ['id', 'Nomor sesi pengujian (kosong bila di luar sesi)'],
    scenario: ['1..10', 'Nomor skenario pengujian'],
    truth_inside: ['orang', 'Jumlah orang sebenarnya di dalam menurut hitungan operator (label kebenaran)'],
    entered: ['orang', 'Jumlah orang yang terdeteksi masuk ruangan sejak sampel sebelumnya'],
    exited: ['orang', 'Jumlah orang yang terdeteksi keluar ruangan sejak sampel sebelumnya'],
    t1_motion: ['0/1/2', 'Gerak target 1: 0 diam, 1 berjalan, 2 berlari'],
    t2_motion: ['0/1/2', 'Gerak target 2: 0 diam, 1 berjalan, 2 berlari'],
    t3_motion: ['0/1/2', 'Gerak target 3: 0 diam, 1 berjalan, 2 berlari'],
  };
  const DEFAULT_COLS = ['temp', 'temp_override', 'voltage', 'current_ma', 'power_mw', 'energy_wh', 'presence', 'target_count', 'in_count', 'out_count', 'occupancy', 'line_count',
    't1_x', 't1_y', 't1_speed', 't1_zone', 't2_x', 't2_y', 't2_speed', 't2_zone', 't3_x', 't3_y', 't3_speed', 't3_zone', 'lamp_on', 'fan_speed',
    'session_id', 'scenario', 'truth_inside', 'entered', 'exited', 't1_motion', 't2_motion', 't3_motion'];
  let stats = null;

  const COL_GROUPS = [
    ['Lingkungan & daya', ['temp', 'temp_override', 'voltage', 'current_ma', 'power_mw', 'energy_wh']],
    ['Orang', ['presence', 'target_count', 'in_count', 'out_count', 'blocked_count', 'occupancy', 'line_count']],
    ['Target 1', ['t1_x', 't1_y', 't1_speed', 't1_zone', 't1_motion']],
    ['Target 2', ['t2_x', 't2_y', 't2_speed', 't2_zone', 't2_motion']],
    ['Target 3', ['t3_x', 't3_y', 't3_speed', 't3_zone', 't3_motion']],
    ['Perangkat', ['lamp_on', 'lamp_auto', 'fan_speed', 'fan_auto', 'rssi', 'control_rssi']],
    ['Label pengujian', ['session_id', 'scenario', 'truth_inside', 'entered', 'exited']],
  ];
  const ALL_COLS = Object.keys(DICT).filter((c) => c !== 'ts');
  const grouped = new Set(COL_GROUPS.flatMap((g) => g[1]));
  const extraCols = ALL_COLS.filter((c) => !grouped.has(c));
  if (extraCols.length) COL_GROUPS.push(['Lainnya', extraCols]);
  const chipName = (c) => (/^t[123]_/.test(c) ? c.slice(3) : c);
  $('#colBoxes').innerHTML =
    `<div class="col-bar"><span id="colCount"></span><span class="spacer"></span>` +
    `<button type="button" data-colset="default">Rekomendasi</button><button type="button" data-colset="all">Semua</button><button type="button" data-colset="none">Kosongkan</button></div>` +
    '<div class="col-groups">' + COL_GROUPS.map(([name, cols]) =>
      `<div class="col-group"><div class="col-group-h"><b>${name}</b><button type="button" class="col-toggle">semua</button></div><div class="chips">` +
      cols.filter((c) => DICT[c]).map((c) => `<label class="chip" title="${c}: ${DICT[c][1]}"><input type="checkbox" value="${c}" ${DEFAULT_COLS.includes(c) ? 'checked' : ''}><span>${chipName(c)}</span></label>`).join('') +
      '</div></div>').join('') + '</div>';
  function refreshCols() {
    const boxes = $$('#colBoxes input');
    $('#colCount').textContent = `${boxes.filter((b) => b.checked).length} dari ${boxes.length} kolom dipilih`;
    $$('#colBoxes .col-group').forEach((g) => {
      const ins = $$('input', g), on = ins.filter((i) => i.checked).length;
      $('.col-toggle', g).textContent = on === ins.length ? 'kosongkan' : 'semua';
    });
    const f = $('#exportForm');
    if (f.from.value) $('#apiUrl').textContent = location.origin + exportUrl();
  }
  $('#colBoxes').addEventListener('click', (e) => {
    const set = e.target.dataset ? e.target.dataset.colset : null;
    if (set) $$('#colBoxes input').forEach((i) => (i.checked = set === 'all' || (set === 'default' && DEFAULT_COLS.includes(i.value))));
    else if (e.target.classList.contains('col-toggle')) {
      const ins = $$('input', e.target.closest('.col-group'));
      const all = ins.every((i) => i.checked);
      ins.forEach((i) => (i.checked = !all));
    } else return;
    refreshCols();
  });
  $('#colBoxes').addEventListener('change', refreshCols);

  $('#dictTbl').innerHTML = '<thead><tr><th>Kolom</th><th>Satuan</th><th>Keterangan</th></tr></thead><tbody>' +
    '<tr><td><code>datetime</code></td><td>ISO 8601</td><td>Waktu sampel dalam UTC (hanya di ekspor)</td></tr>' +
    Object.entries(DICT).map(([k, [u, d]]) => `<tr><td><code>${k}</code></td><td>${u}</td><td>${d}</td></tr>`).join('') + '</tbody>';

  const toLocalInput = (ms) => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 19); };
  const ef = $('#exportForm');
  function setRange(h) {
    const to = Date.now();
    ef.to.value = toLocalInput(to);
    ef.from.value = toLocalInput(h === 'all' ? (stats?.first || to - 86400000) : to - h * 3600000);
    updateApiUrl();
  }
  $$('.presets button').forEach((b) => b.addEventListener('click', () => setRange(b.dataset.h === 'all' ? 'all' : +b.dataset.h)));
  ef.addEventListener('input', updateApiUrl);

  function exportUrl(extra = {}) {
    const p = new URLSearchParams({
      from: new Date(ef.from.value).getTime(),
      to: new Date(ef.to.value).getTime(),
      format: ef.format.value,
      bucket: ef.bucket.value,
      cols: $$('#colBoxes input:checked').map((i) => i.value).join(','),
      ...extra,
    });
    return `/api/export?${p}`;
  }
  function updateApiUrl() { if (ef.from.value) $('#apiUrl').textContent = location.origin + exportUrl(); }
  refreshCols();

  ef.addEventListener('submit', (e) => { e.preventDefault(); location.href = exportUrl(); });
  $('#bundleDl').onclick = () => {
    if (!ef.from.value) return;
    const p = new URLSearchParams({ from: new Date(ef.from.value).getTime(), to: new Date(ef.to.value).getTime(), bucket: ef.bucket.value,
      cols: $$('#colBoxes input:checked').map((i) => i.value).join(',') });
    if ($('#trkCrossed').checked) p.set('crossed', '1');
    location.href = `/api/bundle?${p}`;
  };
  $('#previewBtn').onclick = async () => {
    const rows = await fetch(exportUrl({ format: 'json', limit: 20, preview: 1 })).then((r) => r.json());
    const t = $('#previewTbl');
    if (!rows.length) { t.innerHTML = '<tbody><tr><td class="muted">Tidak ada data pada rentang ini</td></tr></tbody>'; return; }
    const cols = ['datetime', ...Object.keys(rows[0]).filter((c) => c !== 'datetime' && c !== 'ts')];
    t.innerHTML = `<thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>` +
      rows.map((r) => `<tr>${cols.map((c) => `<td>${c === 'datetime' ? dateStr(r.ts) : (r[c] ?? '')}</td>`).join('')}</tr>`).join('') + '</tbody>';
  };

  async function loadStats() {
    stats = await fetch('/api/stats').then((r) => r.json()).catch(() => null);
    if (!stats) return;
    $('#dRows').textContent = stats.samples.toLocaleString('id-ID');
    $('#dRate').textContent = stats.sampleMs === 1000 ? "satu sampel per detik" : `satu sampel per ${stats.sampleMs / 1000} detik`;
    $('#dFirst').textContent = stats.first ? dateStr(stats.first) : '–';
    $('#dLast').textContent = stats.last ? dateStr(stats.last) : '–';
    const mb = stats.dbBytes / 1048576;
    $('#dSize').textContent = mb >= 1 ? mb.toFixed(1) + ' MB' : (stats.dbBytes / 1024).toFixed(0) + ' KB';
    if (!ef.from.value) setRange(24);
    $('#trkStats').textContent = stats.people != null
      ? `${stats.people.toLocaleString('id-ID')} orang tercatat, ${stats.peopleCrossed.toLocaleString('id-ID')} lewat pintu, ${stats.trackPoints.toLocaleString('id-ID')} titik posisi` : '';
    loadPeople();
  }

  // Lintasan orang (prediksi masuk/keluar)
  const TRK = { in: '#3fb27f', out: '#e8743b', none: '#7d8590' };
  const TRK_DICT = {
    datetime: ['ISO 8601', 'Waktu titik dalam UTC'],
    ts: ['ms', 'Waktu titik (epoch milidetik, UTC)'],
    person: ['id', 'Nomor orang, unik dan tidak dipakai ulang. Satu nomor = satu lintasan orang'],
    t_ms: ['ms', 'Waktu sejak orang ini pertama terlihat radar'],
    x: ['mm', 'Posisi X asli sensor. Nilai negatif tampil di kanan denah'],
    y: ['mm', 'Posisi Y (jarak ke depan sensor)'],
    speed: ['cm/s', 'Kecepatan radial dari radar (negatif = mendekat)'],
    vx: ['mm/s', 'Kecepatan arah X dari titik sebelumnya (kosong di titik pertama atau setelah jeda > 1 detik)'],
    vy: ['mm/s', 'Kecepatan arah Y dari titik sebelumnya'],
    door_mm: ['mm', 'Jarak ke garis pintu (tanpa garis: ke batas zona ruangan). Positif = sisi dalam, negatif = sisi luar'],
    side: ['1 / -1', 'Sisi menurut pelacak ESP32: 1 dalam, -1 luar'],
    next_cross: ['in / out / none', 'LABEL. Lintasan berikutnya orang ini: in = akan masuk, out = akan keluar, none = tidak lewat pintu lagi'],
    time_to_cross_ms: ['ms', 'LABEL. Sisa waktu sampai orang tepat di garis pintu. Kosong bila none'],
    outcome: ['teks', 'Semua lintasan orang ini berurutan, mis. in>out = masuk lalu keluar, none = tidak pernah lewat'],
    session_id: ['id', 'Nomor sesi pengujian (kosong bila di luar sesi)'],
    scenario: ['1..10', 'Nomor skenario pengujian'],
  };
  $('#trkDict').innerHTML = '<thead><tr><th>Kolom</th><th>Satuan</th><th>Keterangan</th></tr></thead><tbody>' +
    Object.entries(TRK_DICT).map(([k, [u, d]]) => `<tr><td><code>${k}</code></td><td>${u}</td><td>${d}</td></tr>`).join('') + '</tbody>';
  const dirTxt = { in: 'masuk', out: 'keluar' };
  const outcomeHtml = (o) => {
    if (o === 'none') return '<span class="oc">Tidak lewat</span>';
    const d = o.split('>'), cls = d.every((x) => x === d[0]) ? d[0] : 'both';
    const t = d.map((x) => dirTxt[x]).join(' lalu ');
    return `<span class="oc ${cls}">${t[0].toUpperCase() + t.slice(1)}</span>`;
  };
  const secs = (ms) => (ms / 1000).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' dtk';
  const meters = (mm) => (mm / 1000).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' m';
  const clock = (ms) => timeStr(ms) + ',' + Math.floor((ms % 1000) / 100);
  function trkUrl(path, extra = {}) {
    const p = new URLSearchParams({ from: new Date(ef.from.value).getTime(), to: new Date(ef.to.value).getTime(), ...extra });
    if ($('#trkCrossed').checked) p.set('crossed', '1');
    return `${path}?${p}`;
  }
  const updateTrkApi = () => { if (ef.from.value) $('#trkApi').textContent = location.origin + trkUrl('/api/tracks', { format: ef.format.value }); };
  ef.addEventListener('input', updateTrkApi);
  $('#trkCrossed').addEventListener('change', () => { updateTrkApi(); loadPeople(); });
  $('#trkLoad').onclick = loadPeople;
  $$('.presets button').forEach((b) => b.addEventListener('click', () => loadPeople()));
  $('#trkDl').onclick = () => { location.href = trkUrl('/api/tracks', { format: ef.format.value }); };
  $('#trkPeopleDl').onclick = () => { location.href = trkUrl('/api/people', { format: 'csv' }); };

  let trkSel = null, trk = null, trkIdx = 0, trkTimer = null;
  async function loadPeople() {
    if (!ef.from.value) return;
    updateTrkApi();
    const LIMIT = 300;
    const rows = await fetch(trkUrl('/api/people', { limit: LIMIT })).then((r) => r.json()).catch(() => []);
    const t = $('#trkTbl');
    if (!rows.length) {
      t.innerHTML = '';
      $('#trkNote').textContent = $('#trkCrossed').checked ? 'Belum ada orang yang lewat pintu pada rentang ini.' : 'Belum ada orang terlihat pada rentang ini.';
      return;
    }
    const multiDay = rows[rows.length - 1].first_ts - rows[0].first_ts > 86400000;
    t.innerHTML = '<thead><tr><th>Orang</th><th>Terlihat</th><th>Lama</th><th>Titik</th><th>Hasil</th></tr></thead><tbody>' +
      rows.slice().reverse().map((p) => `<tr data-id="${p.person}"${p.person === trkSel ? ' class="sel"' : ''}><td class="num">#${p.person}</td>` +
        `<td class="num">${multiDay ? dateStr(p.first_ts) : timeStr(p.first_ts)}</td><td class="num">${secs(p.duration_ms)}</td>` +
        `<td class="num">${p.points}</td><td>${outcomeHtml(p.outcome)}</td></tr>`).join('') + '</tbody>';
    $('#trkNote').textContent = rows.length >= LIMIT ? `Menampilkan ${LIMIT} orang terbaru. File unduhan berisi semua orang pada rentang ini.` : '';
  }
  $('#trkTbl').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    $$('#trkTbl tr.sel').forEach((x) => x.classList.remove('sel'));
    tr.classList.add('sel');
    showPerson(+tr.dataset.id);
  });

  async function showPerson(id) {
    trkStop();
    const d = await fetch(`/api/people/${id}`).then((r) => r.json()).catch(() => null);
    if (!d || !d.points?.length) return toast('Lintasan orang ini tidak ditemukan', true);
    trkSel = id;
    // label tiap titik: lintasan berikutnya (sama dengan kolom next_cross di file unduhan)
    let j = 0;
    d.points.forEach((p) => { while (j < d.crossings.length && d.crossings[j].ts <= p.ts) j++; p.next = d.crossings[j] || null; });
    trk = d;
    $('#trkEmpty').hidden = true; $('#trkBody').hidden = false;
    $('#trkTitle').textContent = `Orang #${id}`;
    const p0 = d.person;
    $('#trkSub').textContent = `${dateStr(p0.first_ts)} · ${secs(p0.last_ts - p0.first_ts)} · ${d.points.length} titik` +
      (d.crossings.length ? ' · ' + d.crossings.map((c) => `${dirTxt[c.dir]} ${clock(c.ts)}`).join(', ') : ' · tidak lewat pintu');
    const sl = $('#trkSlider');
    sl.max = d.points.length - 1;
    // mulai 2 detik sebelum lintasan pertama, supaya langsung terlihat saat prediksi dibutuhkan
    const c0 = d.crossings[0];
    trkIdx = c0 ? Math.max(0, d.points.findIndex((p) => p.ts >= c0.ts - 2000)) : 0;
    sl.value = trkIdx;
    drawTrack();
  }
  $('#trkSlider').addEventListener('input', (e) => { trkStop(); trkIdx = +e.target.value; drawTrack(); });
  function trkStop() { clearInterval(trkTimer); trkTimer = null; $('#trkPlay').textContent = 'Putar'; }
  $('#trkPlay').onclick = () => {
    if (!trk) return;
    if (trkTimer) return trkStop();
    if (trkIdx >= trk.points.length - 1) trkIdx = 0;
    let t = trk.points[trkIdx].ts;
    $('#trkPlay').textContent = 'Jeda';
    trkTimer = setInterval(() => {
      t += 100; // waktu nyata
      while (trkIdx < trk.points.length - 1 && trk.points[trkIdx + 1].ts <= t) trkIdx++;
      $('#trkSlider').value = trkIdx;
      drawTrack();
      if (trkIdx >= trk.points.length - 1) trkStop();
    }, 100);
  };
  window.addEventListener('resize', () => { if (trk && !$('#tab-data').hidden) drawTrack(); });

  function drawTrack() {
    const cv = $('#trkCanvas'), pts = trk.points, cur = pts[trkIdx];
    const W = cv.clientWidth, H = Math.round(W * 0.62), dpr = window.devicePixelRatio || 1;
    if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; cv.style.height = H + 'px'; }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = RC.sector; g.fillRect(0, 0, W, H);
    const zs = (state.zones || []).filter((z) => z.type === 'line' || z.type === 'room');
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const grow = (x, y) => { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
    pts.forEach((p) => grow(p.x, p.y));
    zs.filter((z) => z.type === 'line').forEach((z) => { grow(z.x1, z.y1); grow(z.x2, z.y2); });
    const span = Math.max(x1 - x0, (y1 - y0) / 0.62, 2500) * 1.15, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const sc = W / span;
    const P = (x, y) => [W / 2 + viewX(x - cx) * sc, H / 2 - (y - cy) * sc];
    // label tidak boleh saling menimpa: geser ke bawah/atas sampai menemukan tempat kosong
    const used = [];
    const place = (x, y, w, h) => {
      const hit = (yy) => used.some((r) => x < r.x + r.w && x + w > r.x && yy < r.y + r.h && yy + h > r.y);
      let yy = y;
      for (let k = 1; k <= 8 && hit(yy); k++) yy = y + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (h + 3);
      used.push({ x, y: yy, w, h });
      return yy;
    };
    g.strokeStyle = RC.grid; g.lineWidth = 1; g.fillStyle = RC.label; g.font = '11px system-ui, sans-serif';
    const gx0 = Math.ceil((cx - W / 2 / sc) / 1000), gx1 = Math.floor((cx + W / 2 / sc) / 1000);
    const gy0 = Math.ceil((cy - H / 2 / sc) / 1000), gy1 = Math.floor((cy + H / 2 / sc) / 1000);
    for (let i = gx0; i <= gx1; i++) { const [px] = P(i * 1000, 0); g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.stroke(); g.fillText(`x ${viewX(i)} m`, px + 3, H - 6); }
    for (let i = gy0; i <= gy1; i++) { const [, py] = P(0, i * 1000); g.beginPath(); g.moveTo(0, py); g.lineTo(W, py); g.stroke(); g.fillText(`y ${i} m`, 4, py - 3); }
    for (const z of zs) {
      if (z.type === 'room') {
        g.setLineDash([6, 5]); g.strokeStyle = RC.room; g.lineWidth = 1.5; g.strokeRect(...zoneRect(z, P)); g.setLineDash([]);
        continue;
      }
      const [ax, ay] = P(z.x1, z.y1), [bx, by] = P(z.x2, z.y2);
      const [nx, ny] = entryDirection(z), mx = (ax + bx) / 2, my = (ay + by) / 2;
      g.strokeStyle = g.fillStyle = RC.line; g.lineWidth = 3; g.lineCap = 'round';
      g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
      g.lineWidth = 2; g.beginPath(); g.moveTo(mx - nx * 22, my - ny * 22); g.lineTo(mx + nx * 22, my + ny * 22); g.stroke();
      g.font = '600 11px system-ui, sans-serif';
      const mw = g.measureText('MASUK').width, lx = nx >= 0 ? mx + nx * 28 : mx + nx * 28 - mw;
      g.fillText('MASUK', lx, my + ny * 28 + 4);
      used.push({ x: lx - 2, y: my + ny * 28 - 8, w: mw + 4, h: 15 });
    }
    // Warna lintasan mengikuti kelas penyeberangan berikutnya.
    g.lineCap = 'round'; g.lineWidth = 3;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], [ax, ay] = P(a.x, a.y), [bx, by] = P(b.x, b.y);
      g.globalAlpha = i <= trkIdx ? 1 : 0.28;
      g.strokeStyle = TRK[a.next ? a.next.dir : 'none'];
      g.setLineDash(b.ts - a.ts > 800 ? [4, 5] : []);
      g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
    }
    g.setLineDash([]); g.globalAlpha = 1;
    const [sx, sy] = P(pts[0].x, pts[0].y);
    g.fillStyle = RC.label; g.beginPath(); g.arc(sx, sy, 4, 0, 7); g.fill();
    g.font = '11px system-ui, sans-serif';
    g.fillText('mulai', sx - 12, place(sx - 14, sy + 8, 34, 14) + 11);
    // titik lintasan (posisi tepat saat melewati garis, diinterpolasi)
    for (const c of trk.crossings) {
      const k = pts.findIndex((p) => p.ts >= c.ts);
      if (k < 0) continue;
      const a = pts[Math.max(0, k - 1)], b = pts[k], f = b.ts > a.ts ? (c.ts - a.ts) / (b.ts - a.ts) : 1;
      const [px, py] = P(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f);
      g.strokeStyle = TRK[c.dir]; g.lineWidth = 2; g.beginPath(); g.arc(px, py, 8, 0, 7); g.stroke();
      const txt = `${dirTxt[c.dir]} ${clock(c.ts)}`;
      g.font = '600 11.5px system-ui, sans-serif';
      const tw = g.measureText(txt).width;
      const lx = px + tw + 26 < W ? px + 10 : px - tw - 18, ly = place(lx, py - 20, tw + 8, 16);
      g.fillStyle = RC.sector; g.fillRect(lx, ly, tw + 8, 16);
      g.fillStyle = TRK[c.dir]; g.fillText(txt, lx + 4, ly + 12);
    }
    const [qx, qy] = P(cur.x, cur.y);
    g.fillStyle = 'rgba(255,255,255,.18)'; g.beginPath(); g.arc(qx, qy, 13, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(qx, qy, 6, 0, 7); g.fill();

    const lbl = cur.next
      ? `<span style="color:${TRK[cur.next.dir]}">Akan ${dirTxt[cur.next.dir]}</span> dalam ${secs(cur.next.ts - cur.ts)}`
      : '<span class="muted">Tidak lewat pintu lagi</span>';
    const door = cur.door_mm == null ? '–' : `${meters(Math.abs(cur.door_mm))} di ${cur.door_mm > 0 ? 'dalam' : 'luar'}`;
    $('#trkRead').innerHTML =
      `<div><dt>Waktu</dt><dd>${clock(cur.ts)}</dd></div>` +
      `<div><dt>Sejak terlihat</dt><dd>${secs(cur.ts - pts[0].ts)}</dd></div>` +
      `<div><dt>Posisi (x, y)</dt><dd>${meters(viewX(cur.x))}, ${meters(cur.y)}</dd></div>` +
      `<div><dt>Dari garis pintu</dt><dd>${door}</dd></div>` +
      `<div class="lbl" style="grid-column:1/-1"><dt>Label untuk model pada titik ini</dt><dd>${lbl}</dd></div>`;
  }

  // Start
  if (location.hash === '#data') $('.tab[data-tab="data"]').click();
  resizeRadar();
  requestAnimationFrame(drawRadar);
  render();
  connect();
  loadHistory(); loadEvents();
  setInterval(loadHistory, 10000);
})();
