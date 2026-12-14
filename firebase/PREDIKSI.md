# Pengukuran dan prediksi di dashboard Tim 03

Dalam mode alat, `backend/server.js` menjalankan penghitungan konsumsi, saran kipas dan prakiraan energi 24 jam melalui `backend/klasifikasi.js`. Node.js membaca pohon Random Forest dari `backend/model-demo.json.gz`. Pelatihan menggunakan [ekspor_demo.py](https://github.com/farrazf/greenbuilding-ml/blob/main/ekspor_demo.py) dan resep dari notebook tim. Data latih kipas berasal dari alat serta simulasi. Data latih energi berasal dari simulasi terkalibrasi.

Buka [Prediksi AI](http://127.0.0.1:3000/#prediksiAI) dan [API](http://127.0.0.1:3000/api/prediksi). Periksa `prediksi.mesin=backend` dan status setiap bagian. Perintah ke kipas tetap ditentukan firmware atau operator. Dashboard dan pemrosesan lokal dapat berlanjut jika koneksi internet putus dan LAN aktif.

## Lokasi data

Backend memperbarui empat jalur di bawah `greenbuilding/tim03/alat` dalam satu operasi sekitar setiap 10 detik. Dashboard menerima pembaruan melalui WebSocket tanpa menunggu Firebase.

| Jalur | Isi |
|---|---|
| `terkini` | Keadaan kedua papan dan PWM aktual dari perangkat. |
| `energi_aktual` | `daya_mw`, `sensor_ms`, `hari_ini_wh`, `cakupan_ms`, `per_jam_ms`, `akhir_sampel_ms` dan `lima_menit_wh`. |
| `prediksi/kipas` | Saran 0, 40, 70 atau 100% dari suhu dan okupansi. Status menunggu jika radar, suhu atau jumlah orang tidak valid, termasuk saat suhu uji aktif. |
| `prediksi/tren_energi` | Prakiraan untuk hari WIB yang sedang berjalan atau `riwayat_belum_lengkap`. Hanya hasil `ok` memiliki kelas. |

Kolom `dibuat_ms` mencatat waktu pembuatan hasil. Periksa juga `sinkron_ms` karena cloud dapat menyimpan nilai lama saat koneksi terputus. Nilai null di API sering tidak muncul sebagai kolom di Realtime Database.

## Pengukuran dan prediksi 24 jam

Lima menit terakhir menunjukkan energi yang telah dipakai. Untuk setiap pasangan pembacaan daya valid yang berjarak maksimal 5 detik, gunakan daya awal dikali durasi. Nilai jendela pendek baru muncul setelah 300 detik tercakup. Energi hari ini disertai durasi yang tercatat. Batang per jam menunjukkan cakupan waktu. Pengukuran tetap berfungsi tanpa radar selama daya dari ESP32 kontrol valid.

Model harian menggunakan hari target dan Wh kemarin. Karena jadwal tutup belum tersedia, gunakan RF tanpa kalender. Backend memeriksa 24 jam kemarin pada batas tengah malam WIB dan saat mulai. Jika lengkap, sistem mengklasifikasi tren sebagai Turun, Stabil atau Naik dan mempertahankan hasil pada tanggal target. Jika kurang, lihat `jam_lengkap` dan `cakupan_kemarin_ms`. Kelas lapangan tetap kosong sampai hari acuan lengkap. Lihat [kontrak data](https://github.com/farrazf/greenbuilding-ml/blob/main/kontrak.md).

### Simulasi lokal saat riwayat belum lengkap

Backend menyediakan `prediksi.simulasi_energi` melalui `GET /api/prediksi` dan WebSocket lokal. Kartu menampilkan satu hasil berlabel **Simulasi** untuk tanggal target. Acuan sekitar 24,5 Wh berasal dari profil daya INA219 saat kipas mati dengan lampu menyala 12 jam dan mati 12 jam. Random Forest yang sama menghitung kelasnya. Ketika acuan terukur tersedia, kartu otomatis beralih ke hasil lapangan.

Contoh ini tidak menambah sampel SQLite dan tidak dikirim ke `greenbuilding/tim03/alat`. Firebase tetap menerima status riwayat lapangan dan pengukuran aktual.

## Contoh di emulator

Saat demo emulator aktif, jalankan `node firebase/contoh-prediksi.js` dari root. Contoh ditulis di `greenbuilding/tim03/simulasi/prediksi` dan diberi penanda simulasi. Skrip contoh menolak menulis prediksi pada cabang alat. Dashboard fisik mengabaikan contoh lama di Firebase. Jangan menjalankan simulator di port alat.
