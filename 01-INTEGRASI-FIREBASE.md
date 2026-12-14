# Integrasi Firebase Realtime Database

## Demo di Windows

1. Siapkan Node.js 24 dengan npm dan npx serta JDK 21. Jika Java tidak terdeteksi, arahkan JAVA_HOME ke direktori JDK. Internet diperlukan untuk mengunduh paket dan emulator pada pemakaian pertama.
2. Jalankan Mulai-Demo.cmd dari folder utama. Biarkan terminal terbuka. Gunakan satu demo saja agar port 3103 dan 9000 bebas saat mulai.
3. Buka http://127.0.0.1:3103 setelah kedua simulator terhubung. Tunggu indikator **Firebase lokal** menampilkan **Tersimpan** dan jam. Waktu diperbarui tiap sekitar lima detik.
4. Dari terminal lain di folder utama, jalankan `node firebase/cek-dashboard.js`. Uji membaca dua kiriman, memeriksa nilai sensor, cabang alat yang kosong dan penolakan akses tanpa autentikasi. Untuk uji fungsi jalankan `node --test firebase/sinkron.test.js`.
5. Tekan Ctrl+C untuk berhenti. Data emulator sementara. Riwayat demo lokal di backend/data/demo.db terpisah dari data alat.

## Alur data

Backend menerima data dua ESP32 dan memperbarui website melalui WebSocket. Backend juga mengirim satu salinan kondisi terbaru ke Realtime Database. Perintah kontrol tetap melalui backend. Website memeriksa hasil pengiriman melalui /api/firebase/status. Riwayat tetap di SQLite.

| Sumber | Lokasi data |
|---|---|
| Emulator | greenbuilding/tim03/simulasi/terkini |
| ESP32 dan cloud | greenbuilding/tim03/alat/terkini |
| Saran kipas | greenbuilding/tim03/alat/prediksi/kipas |
| Energi terukur | greenbuilding/tim03/alat/energi_aktual |
| Tren energi 24 jam | greenbuilding/tim03/alat/prediksi/tren_energi |

Pada mode alat, [kedua model](firebase/PREDIKSI.md) berjalan di Node.js dan hasilnya dikirim lewat WebSocket. Kedua kartu menampilkan data terbaru tanpa perlu menunggu Firebase. Model 24 jam menggunakan hari dan Wh kemarin jika seluruh hari terekam. Konsumsi lima menit terakhir berasal dari pengukuran.

Periksa jumlah_orang, suhu_sensor_c (°C), suhu_kontrol_c (termasuk pengaturan uji), kipas_pct (0–100), radar_online, kontrol_online dan sinkron_ms (Unix milidetik). Data dari papan yang terputus dihilangkan saat pembaruan berikutnya. Jangan menaruh data tambahan di dalam terkini karena seluruh isinya diganti setiap kali pengiriman berhasil.

## Mengaktifkan cloud setelah kredensial tersedia

1. Hentikan demo. Jika paket belum terpasang, jalankan `npm ci --prefix backend` dan `npm ci --prefix firebase` dari folder utama.
2. Salin backend/.env.example menjadi backend/.env. Ganti DEVICE_TOKEN dengan nilai acak rahasia yang sama dengan konfigurasi kedua papan. Gunakan jaringan tepercaya dan jangan publikasikan port backend.
3. Salin firebase/.env.example menjadi firebase/.env. Isi `FIREBASE_PROJECT_ID` dan `FIREBASE_DATABASE_URL` dari konsol. Setelah memeriksa database tujuan, isi `FIREBASE_ALLOWED_DATABASE_URL` dengan URL root yang diizinkan tanpa garis miring di akhir. Server menolak tujuan yang berbeda. Atur GB_FIREBASE=cloud, SUMBER=alat, PORT_BACKEND=3000, INTERVAL_DETIK=10. Isi GOOGLE_APPLICATION_CREDENTIALS dengan lokasi absolut berkas JSON akun layanan yang memiliki akses tulis ke database tujuan, misalnya C:/Rahasia/greenbuilding.json. Simpan berkas di luar proyek. Jangan mengunggah kunci ke website, firmware, Git atau ZIP.
4. Jalankan `node backend/server.js` dan sambungkan ESP32. Buka http://localhost:3000 dan cocokkan waktu pada indikator dengan cabang alat di [Realtime Database](https://console.firebase.google.com/). Jangan menjalankan sinkronisasi manual bersamaan. Akses publik dapat tetap ditutup.
5. Untuk mematikan pengiriman, ubah GB_FIREBASE menjadi off lalu mulai ulang backend.

## Jika sinkronisasi terputus

Dalam mode cloud, backend memakai DNS sistem terlebih dahulu. Jika pencarian alamat Firebase atau layanan autentikasi Google melewati 1,5 detik atau terjadi galat DNS sementara, backend mencoba Google Public DNS lewat HTTPS. Kueri cadangan hanya mengirim nama host. Pengaturan DNS komputer, koneksi ESP32 dan emulator tetap sama. Untuk memakai DNS sistem saja, tambahkan `FIREBASE_DNS_FALLBACK=off` di `firebase/.env` lalu mulai ulang backend.

Periksa waktu **Tersimpan** di dashboard. Waktu itu berubah setelah Firebase mengonfirmasi penulisan. Setelah jaringan pulih, backend mengirim kondisi terbaru. Riwayat selama backend aktif tetap ada di SQLite. Sampel lama tidak dikirim ulang ke cabang `terkini`.
