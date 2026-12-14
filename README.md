# Green Building Tim 03

Dashboard pemantauan ruangan untuk dua ESP32. Papan radar menghitung orang yang melewati pintu. Papan kontrol membaca suhu dan daya serta mengatur lampu dan kipas. Backend menyatukan telemetri kedua papan dan menyimpan riwayat di SQLite.

## Menjalankan simulator

Gunakan Node.js 24 dan npm. Jalankan dari direktori repositori ini.

```sh
npm ci --prefix backend
npm run demo --prefix backend
```

Buka [dashboard lokal](http://127.0.0.1:3103). Dua perangkat virtual memakai database `backend/data/demo.db`. Untuk menghentikan simulator, tekan Ctrl+C.

## Menghubungkan perangkat

1. Salin `backend/.env.example` ke `backend/.env`. Buat `DEVICE_TOKEN` acak untuk kedua papan.
2. Siapkan [firmware ESP32](https://github.com/farrazf/greenbuilding-firmware) dan samakan token serta port. Lewat WiFi, gunakan jaringan lokal tepercaya. Dashboard memiliki akses kontrol perangkat.
3. Jalankan `npm start --prefix backend` lalu buka [dashboard perangkat](http://127.0.0.1:3000). Periksa status radar, kontrol, suhu, serta INA219.
4. Aktifkan [Firebase Realtime Database](01-INTEGRASI-FIREBASE.md) bila perlu. Pengaturan awal menonaktifkan sinkronisasi.

## Alur data

| Modul | Tugas |
|---|---|
| [backend/server.js](backend/server.js) | Menerima telemetri melalui USB atau WebSocket `/device`, menyimpan sampel, dan melayani API |
| [backend/public](backend/public) | Menampilkan radar, grafik, pengujian hitungan, dan ekspor data. Dashboard memakai WebSocket `/ws` |
| [backend/klasifikasi.js](backend/klasifikasi.js) | Menjalankan model Random Forest dan menghitung energi dari daya serta waktu |
| [firebase](firebase) | Menyalin status terbaru ke Realtime Database melalui Admin SDK |

## Energi dan kipas

INA219 mengukur jalur lampu. Panel menampilkan daya saat ini dalam W serta konsumsi hari ini dan lima menit terakhir dalam Wh. Waktu yang tidak tercatat dibiarkan kosong.

Model harian menggunakan hari dalam minggu dan total Wh kemarin. Kelas **Stabil** mencakup perubahan hingga ±10%. Jika kemarin belum terekam penuh, kartu menampilkan contoh bertanda **Simulasi**. Contoh tersebut dipisahkan dari data alat di SQLite dan Firebase.

Saran kecepatan kipas memakai suhu dan jumlah orang. Firmware menjalankan aturan kontrol otomatis atau perintah manual. Lihat [kontrak keluaran](firebase/PREDIKSI.md) dan [eksperimen ML](https://github.com/farrazf/greenbuilding-ml).

## Pengujian

```sh
node --test backend/test/klasifikasi.test.js backend/test/prediksi.test.js
node --test firebase/sinkron.test.js
```

## Paket lokal

`buat-zip.sh` mencari direktori `greenbuilding-firmware` di samping repositori ini. `buat-exe.sh` membuat paket Windows dari macOS. Hasil build EXE dapat memuat token dan nama jaringan lokal. Simpan hasilnya di luar repositori publik.
