(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(+v) ? '–' : (+v).toFixed(d));
  const pct = (v) => (v === null || v === undefined ? '–' : Math.round(v * 100) + '%');
  const mmss = (s) => { s = Math.max(0, Math.round(s)); const m = Math.floor(s / 60); return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const when = (ms) => new Date(ms).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const clock = (ms) => new Date(ms).toLocaleTimeString('id-ID', { hour12: false });

  const PRESET = {
    1: ['siang', 'kecil', 1], 2: ['siang', 'kecil', 5], 3: ['siang', 'luas', 1], 4: ['siang', 'luas', 5],
    5: ['malam', 'kecil', 1], 6: ['malam', 'kecil', 5], 7: ['malam', 'luas', 1], 8: ['malam', 'luas', 5],
    9: ['siang', 'kecil', 3, 20, 'suhu'], 10: ['malam', 'luas', 3, 20, 'suhu'],
  };
  const ACT = {
    jalan: 'Berjalan biasa', lari: 'Berlari', bersamaan: 'Dua orang bersamaan', diam: 'Diam di area sensor',
    bergantian: 'Masuk-keluar bergantian', akurasi: 'Akurasi jumlah & arah', suhu: 'Perubahan suhu', bebas: 'Lainnya',
  };
  const MOTION = ['diam', 'berjalan', 'berlari'];

  let session = null, tempNow = null;
  const form = $('#sessionForm');

  function toast(msg, err) {
    const t = $('#toast');
    t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false;
    clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 2500);
  }
  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }

  // Formulir: isi otomatis dari skenario
  function applyPreset() {
    const p = PRESET[form.scenario.value];
    if (!p) return;
    form.time_of_day.value = p[0]; form.room_size.value = p[1]; form.people.value = p[2];
    form.duration_min.value = p[3] || '';
    if (p[4]) form.activity.value = p[4];
    else if (form.activity.value === 'suhu') form.activity.value = 'jalan';
  }
  form.scenario.addEventListener('change', applyPreset);
  applyPreset();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const sc = f.scenario ? `Skenario ${f.scenario}` : 'Sesi bebas';
    f.title = `${sc} · ${ACT[f.activity] || f.activity}`;
    try {
      const r = await api('POST', '/api/sessions', f);
      session = r.session; render();
      toast('Sesi dimulai');
    } catch (err) { toast(err.message, true); }
  });

  // Tanda manual
  async function mark(dir) {
    if (!session) return;
    try { const r = await api('POST', '/api/sessions/mark', { dir }); session = r.session; render(); }
    catch (err) { toast(err.message, true); }
  }
  $('#markIn').onclick = () => mark('in');
  $('#markOut').onclick = () => mark('out');
  $('#markUndo').onclick = () => mark('undo');
  document.addEventListener('keydown', (e) => {
    if (!session || $('#tab-test').hidden || e.target.closest('input, select, textarea')) return;
    if (e.key === 'ArrowUp') { e.preventDefault(); mark('in'); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); mark('out'); }
  });

  $('#stopForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = e.target.final_truth.value;
    try {
      await api('POST', '/api/sessions/stop', { final_truth: v === '' ? null : Number(v) });
      session = null; render(); loadList();
      toast('Sesi selesai dan tersimpan');
    } catch (err) { toast(err.message, true); }
  });

  // Tampilan sesi berjalan
  function render() {
    $('#testSetup').hidden = !!session;
    $('#testLive').hidden = !session;
    $('#tempNow').textContent = fmt(tempNow);
    if (!session) return;
    const s = session;
    $('#liveTitle').textContent = `#${s.id} ${s.title || ''}`;
    $('#liveMeta').textContent = [s.time_of_day && s.time_of_day[0].toUpperCase() + s.time_of_day.slice(1), s.room_size && `ruangan ${s.room_size}`,
      s.people != null && `${s.people} orang`, `mulai ${clock(s.started)}`].filter(Boolean).join(' · ');
    $('#cTruthIn').textContent = s.truth_in; $('#cDetIn').textContent = s.det_in;
    $('#cTruthOut').textContent = s.truth_out; $('#cDetOut').textContent = s.det_out;
    $('#cTruthNow').textContent = s.truth_inside;
    $('#cDetNow').textContent = s.detected_inside ?? '–';
    $('#cDetNow').classList.toggle('off', s.detected_inside != null && s.detected_inside !== s.truth_inside);
    $('#tStart').textContent = s.temp_start == null ? '–' : fmt(s.temp_start) + ' °C';
    $('#tManual').textContent = s.temp_manual == null ? 'sensor' : `termometer ${fmt(s.temp_manual)} °C`;
    const now = s.temp_now ?? tempNow;
    $('#tNow').textContent = now == null ? '–' : fmt(now) + ' °C';
    const d = now != null && s.temp_start != null ? now - s.temp_start : null;
    $('#tDelta').textContent = d == null ? '' : `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(1)} °C sejak mulai`;
    $('#aCount').textContent = pct(s.count_exact);
    $('#aCountSub').textContent = s.count_mae == null ? 'belum ada data' : `rata-rata selisih ${fmt(s.count_mae, 2)} orang`;
    const manual = (s.dir_correct || 0) + (s.dir_wrong || 0) + (s.dir_missed || 0);
    $('#aDir').textContent = manual ? pct(s.dir_correct / manual) : '–';
    $('#aDirSub').textContent = manual
      ? `${s.dir_correct} dari ${manual}${s.dir_wrong ? `, ${s.dir_wrong} terbalik` : ''}${s.dir_extra ? `, ${s.dir_extra} lebih` : ''}`
      : 'tandai orang yang lewat';
    const rows = (s.recent || []).slice(0, 8);
    $('#crossTbl').innerHTML = rows.length
      ? '<thead><tr><th>Waktu</th><th>Sumber</th><th>Arah</th><th>Orang</th><th>Gerak</th></tr></thead><tbody>' +
        rows.map((r) => `<tr><td>${clock(r.ts)}</td><td>${r.source === 'radar' ? 'Radar' : 'Operator'}</td>` +
          `<td><span class="dir ${r.dir}">${r.dir === 'in' ? 'Masuk' : 'Keluar'}</span></td>` +
          `<td>${r.target_id ? 'T' + r.target_id : ''}</td>` +
          `<td>${r.motion != null ? MOTION[r.motion] + (r.speed != null ? ` · ${r.speed} cm/s` : '') : ''}</td></tr>`).join('') + '</tbody>'
      : '<tbody><tr><td class="muted">Belum ada orang yang lewat garis pintu atau batas zona ruangan.</td></tr></tbody>';
    const sf = $('#stopForm').final_truth;
    if (document.activeElement !== sf) sf.placeholder = String(s.truth_inside);
    tick();
  }
  function tick() {
    if (!session) return;
    const el = (Date.now() - session.started) / 1000;
    if (session.duration_min) {
      $('#liveTimer').textContent = mmss(session.duration_min * 60 - el);
      $('#liveTimerNote').textContent = `sisa dari ${session.duration_min} menit`;
    } else {
      $('#liveTimer').textContent = mmss(el);
      $('#liveTimerNote').textContent = 'berjalan';
    }
  }
  setInterval(tick, 1000);

  // Daftar hasil
  async function loadList() {
    let d;
    try { d = await api('GET', '/api/sessions'); } catch { return; }
    session = d.active; render();
    const list = d.sessions.filter((s) => s.ended);
    const t = $('#sessionTbl');
    if (!list.length) { t.innerHTML = '<tbody><tr><td class="muted">Belum ada sesi yang selesai.</td></tr></tbody>'; return; }
    t.innerHTML = '<thead><tr><th>#</th><th>Skenario</th><th>Kondisi</th><th>Gerakan</th><th>Waktu</th><th>Suhu</th>' +
      '<th>Masuk<br><small>op / radar</small></th><th>Keluar<br><small>op / radar</small></th><th>Jumlah tepat</th><th>Arah benar</th><th>Unduh</th><th></th></tr></thead><tbody>' +
      list.map((s) => {
        const dur = Math.round((s.ended - s.started) / 60000);
        const manual = (s.dir_correct || 0) + (s.dir_wrong || 0) + (s.dir_missed || 0);
        const dt = s.temp_end != null && s.temp_start != null ? s.temp_end - s.temp_start : null;
        return `<tr><td>${s.id}</td><td>${s.scenario ?? '–'}</td>` +
          `<td>${[s.time_of_day, s.room_size, s.people != null ? s.people + ' org' : null].filter(Boolean).join(' · ')}</td>` +
          `<td>${ACT[s.activity] || s.activity || ''}</td>` +
          `<td>${when(s.started)}<br><small class="muted">${dur} menit</small></td>` +
          `<td>${fmt(s.temp_start)} → ${fmt(s.temp_end)}${dt != null ? `<br><small class="muted">${dt >= 0 ? '+' : '−'}${Math.abs(dt).toFixed(1)} °C</small>` : ''}</td>` +
          `<td>${s.truth_in} / ${s.det_in}</td><td>${s.truth_out} / ${s.det_out}</td>` +
          `<td>${pct(s.count_exact)}${s.count_mae != null ? `<br><small class="muted">selisih ${fmt(s.count_mae, 2)}</small>` : ''}</td>` +
          `<td>${manual ? pct(s.dir_correct / manual) + `<br><small class="muted">${s.dir_correct}/${manual}</small>` : '–'}</td>` +
          `<td class="dl"><a href="/api/bundle?session=${s.id}" download><b>Semua (ZIP)</b></a><br><small><a href="/api/export?session=${s.id}&format=csv" download>Data</a> · <a href="/api/sessions/${s.id}/crossings.csv" download>Lintasan</a></small></td>` +
          `<td><button class="link-del" data-del="${s.id}">Hapus</button></td></tr>`;
      }).join('') + '</tbody>';
  }
  $('#sessionTbl').addEventListener('click', async (e) => {
    const id = e.target.dataset?.del;
    if (!id) return;
    if (!confirm(`Hapus sesi #${id}? Label sesi di dataset juga dihapus (data sensornya tetap ada).`)) return;
    try { await api('DELETE', `/api/sessions/${id}`); loadList(); } catch (err) { toast(err.message, true); }
  });

  // Data langsung dari dashboard
  window.addEventListener('gb:state', (e) => {
    tempNow = e.detail.data?.env?.temp ?? null;
    const had = !!session;
    session = e.detail.session || null;
    if (had && !session) loadList();
    render();
  });
  window.addEventListener('gb:session', (e) => {
    const had = !!session;
    session = e.detail;
    if (had && !session) loadList();
    render();
  });
  document.querySelector('.tab[data-tab="test"]').addEventListener('click', loadList);
  loadList();
  if (location.hash === '#test') document.querySelector('.tab[data-tab="test"]').click();
})();
