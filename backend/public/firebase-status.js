(() => {
  const box = document.getElementById('firebaseStatus');
  const label = box.querySelector('.meta');
  async function update() {
    try {
      const r = await fetch('/api/firebase/status', {cache:'no-store',signal:AbortSignal.timeout(4000)});
      if (!r.ok) throw Error();
      const s = await r.json();
      const time = s.last ? new Date(s.last).toLocaleTimeString('id-ID') : '';
      box.querySelector('strong').textContent = s.mode === 'emulator' ? 'Firebase lokal' : 'Firebase';
      box.className = 'conn' + (s.ok ? ' on' : s.mode === 'off' ? '' : ' warn');
      label.textContent = s.ok ? 'Tersimpan ' + time : s.message;
      box.title = [s.path, s.last && 'Terakhir tersimpan ' + time].filter(Boolean).join(' · ');
      window.dispatchEvent(new CustomEvent('gb:firebase', {detail:s})); // panel Prediksi AI ikut memakai status ini
    } catch {
      box.className = 'conn warn';
      label.textContent = 'Server terputus';
      window.dispatchEvent(new CustomEvent('gb:firebase', {detail:{mode:'?',ok:false,message:'server terputus'}}));
    } finally { setTimeout(update, 5000); }
  }
  update();
})();
