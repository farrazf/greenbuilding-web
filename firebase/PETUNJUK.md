# Menyiapkan Realtime Database untuk GreenBuilding

Untuk mode otomatis gunakan [panduan integrasi](../01-INTEGRASI-FIREBASE.md).
Petunjuk di bawah untuk proses terpisah. Jangan menjalankan keduanya bersamaan.

Jalankan `npm ci --prefix backend` dan `npm ci --prefix firebase` dari folder utama. Di terminal pertama jalankan `npm run demo --prefix backend`. Di terminal kedua, masuk ke folder `firebase` dan jalankan perintah berikut sesuai kebutuhan.

**Alur data**
Dua ESP32 atau simulator → backend Node.js → `GET /api/state` → `sinkron.js` → Firebase Realtime Database.

Dashboard tetap terhubung ke server lokal melalui WebSocket. Backend dan penghubung berjalan sebagai dua proses terpisah. Firebase tidak mengendalikan relay atau kipas. SQLite menyimpan riwayat. Penghubung hanya menulis keadaan terbaru ke satu cabang yang dipilih. Setiap penulisan mengganti isi cabang `terkini`. Jangan taruh pengaturan atau histori lain di dalam cabang itu.

## A. Uji tanpa akun Firebase

Cukup gunakan `npm run preview` untuk melihat ringkasan lokal. Untuk menguji pembacaan dan penulisan melalui Firebase Emulator Suite, gunakan Node.js 24 dan Java 21 atau lebih baru. Pastikan port 3103 dan 9000 tersedia sebelum memulai demo dan emulator. Biarkan demo menyala. Perintah di bawah mengunduh Firebase CLI dan emulator pada penggunaan pertama.

```sh
npm test
npx --yes firebase-tools@15.39.0 emulators:exec --only database --project demo-greenbuilding "node uji-emulator.js"
```

Uji ini menjalankan emulator di 127.0.0.1, menulis satu ringkasan simulasi, membacanya kembali, memeriksa cabang alat dan penolakan akses publik, lalu menutup emulator. ID `demo-greenbuilding` khusus untuk uji lokal. Jika gagal karena dua papan belum aktif, tunggu dashboard menampilkan keduanya lalu ulangi perintah uji.

## B. Buat database di cloud

1. Buka [Firebase Console](https://console.firebase.google.com/) dan pilih proyek yang Anda kelola.
2. Buka **Databases & Storage → Realtime Database**. Jika database sudah ada, periksa URL dan aturan yang berlaku. Jangan mengganti aturan atau data tim tanpa koordinasi. Jika belum ada, pilih **Create Database**. Untuk tim di Indonesia, lokasi yang disarankan adalah **Singapore (asia-southeast1)**. Tentukan lokasi bersama pemilik proyek sebelum mengaktifkannya.
3. Pilih **Start in locked mode** dan **Enable**. Periksa tab **Rules**. File `database.rules.json` menunjukkan aturan terkunci untuk database baru dan digunakan emulator. Jangan membuka akses baca atau tulis publik. Tidak perlu melakukan deploy Firebase Hosting untuk menjalankan paket ini.
4. Di tab **Data**, salin URL root database persis dari konsol. Catat pula **Project ID** pada Project settings. URL dashboard Firebase, alamat website Hosting dan nama tampilan proyek berbeda dari URL root database.
5. Di folder `firebase`, salin `.env.example` menjadi `.env`. Gunakan `cp .env.example .env` pada macOS atau Linux dan `Copy-Item .env.example .env` pada Windows PowerShell. Bila file sudah ada, edit langsung tanpa menimpanya.

Isian awal untuk demonstrasi cloud dengan backend demo yang telah berjalan

```ini
FIREBASE_PROJECT_ID=ID_PROYEK
FIREBASE_DATABASE_URL=GANTI_DENGAN_URL_ROOT_DARI_TAB_DATA
SUMBER=simulasi
PORT_BACKEND=3103
INTERVAL_DETIK=10
```

Isi kedua nilai Firebase dari konsol. Penghubung mendukung URL default database Firebase dengan ID proyek yang sesuai. Salin alamat HTTPS dari konsol tanpa menambahkan path, parameter atau akhiran `.json`.

### Izin backend

Penghubung memakai **Firebase Admin SDK** dan **Application Default Credentials** di sisi server. Gunakan identitas server yang diizinkan menulis ke Realtime Database tujuan. Akses konsol melalui browser saja belum mengautentikasi proses Node.js.

- Jika lingkungan server sudah menyediakan kredensial aplikasi dengan izin yang diperlukan, biarkan `GOOGLE_APPLICATION_CREDENTIALS` kosong.
- Jika pengelola proyek sudah menyiapkan file akun layanan khusus untuk backend, simpan file di luar folder yang dibagikan. Isi `GOOGLE_APPLICATION_CREDENTIALS` di `firebase/.env` dengan lokasi absolut file itu. Gunakan garis miring biasa di Windows, misalnya `C:/FirebaseLokal/akun-server.json`.
- Jangan menaruh kunci di `backend/public`, firmware, Git, ZIP, atau chat. Jangan memasukkan isi JSON ke file konfigurasi web. Kredensial admin bisa memiliki hak yang luas meskipun aturan klien terkunci. Pilih izin minimum yang sesuai.
- Tidak perlu mengubah konfigurasi aplikasi web Firebase untuk penghubung ini.

### Uji satu kali sebelum menyalakan sinkronisasi

Pastikan lingkungan cloud yang dituju benar. Jalankan perintah berikut hanya jika ringkasan simulasi memang boleh ditulis ke proyek tersebut.

```sh
npm run sync:once
```

Periksa tab **Data** pada `greenbuilding/tim03/simulasi/terkini`. Cocokkan waktu dan status kedua papan. Bila sudah sesuai dan pembaruan berkala diinginkan, gunakan `npm run sync`. Hentikan dengan Ctrl+C. Interval bawaan 10 detik. Pembaruan berkala memakai kuota database. Jika terjadi kegagalan, periksa pesan terminal dan jalankan kembali setelah memperbaiki penyebabnya.

## C. Beralih ke ESP32 fisik

1. Hentikan demo dan penghubung. Di folder `backend`, salin `.env.example` menjadi `.env`. Buat token perangkat dan samakan dengan definisi di `firmware/include/secrets.h`. Jika memakai papan yang sudah diprogram, cocokkan dengan konfigurasi yang disepakati tim. Jangan memakai token contoh.
2. Baca [petunjuk firmware](https://github.com/farrazf/greenbuilding-firmware/blob/main/CARA-FLASH.txt). Gunakan file contoh pengaturan WiFi hanya sebagai templat. Jalankan `npm start` dari folder `backend`, lalu buka http://localhost:3000. Jalankan di jaringan lokal tepercaya. Dashboard kontrol lokal tidak dirancang untuk diekspos langsung ke internet.
3. Periksa status papan dan bacaan sensor di dashboard. Jangan menjalankan `npm run sim` pada server perangkat asli. Gunakan `npm run demo` untuk simulasi yang terpisah.
4. Di `firebase/.env`, ubah `SUMBER=alat` dan `PORT_BACKEND=3000` sesuai port yang dipakai. Jalankan `npm run sync:once` dari folder `firebase`. Verifikasi `greenbuilding/tim03/alat/terkini` sebelum memakai sinkronisasi berkala.

## D. Isi data

| Kolom | Makna |
|---|---|
| sumber | `alat` atau `simulasi` |
| sinkron_ms | Waktu pengambilan keadaan dalam epoch milidetik. Cek umur data untuk menghindari pembacaan lama saat penghubung berhenti. |
| radar_online, kontrol_online | Status masing-masing papan saat pengambilan |
| radar_ms, kontrol_ms | Waktu terakhir data papan diterima backend |
| jumlah_orang | Nilai occupancy yang digunakan pengendali ketika radar aktif |
| suhu_sensor_c, suhu_kontrol_c, suhu_uji | Suhu sensor, suhu efektif dalam °C dan penanda suhu uji |
| tegangan_v, arus_ma, daya_mw | Pembacaan jalur ukur INA219 dalam V, mA dan mW |
| energi_kumulatif_wh | Energi kumulatif lokal dalam Wh. Jangan jumlahkan nilai kumulatif antarwaktu. |
| lampu_nyala, kipas_pct | Status lampu dan perintah kecepatan kipas dalam persen |
| mode_lampu, mode_kipas | `auto` atau `manual` |

Jika salah satu papan tidak aktif, pembacaan yang tidak tersedia dihilangkan dari ringkasan baru. Jika seluruh backend berhenti, nilai terakhir tetap tersimpan, sehingga pembaca perlu memeriksa `sinkron_ms`. Koordinat radar, jejak individu, zona, token dan informasi sesi pengujian tidak dikirim. Pada mode alat, penghubung otomatis juga mengirim hasil model lokal ke `alat/prediksi/kipas` dan `alat/prediksi/tren_energi`, serta pengukuran ke `alat/energi_aktual`. Data latih tetap lokal. Lihat [kontrak prediksi](PREDIKSI.md).

## E. Jika ada kendala

| Gejala | Pemeriksaan |
|---|---|
| Backend tidak dapat dihubungi | Pastikan demo berjalan di port 3103 atau server alat di port yang disetel. |
| Mode backend berbeda | Pakai server dari paket ini dan cocokkan SUMBER. |
| Izin ditolak atau tidak ada kredensial | Periksa identitas backend, proyek, URL dan hak akses dengan pemilik. Biarkan aturan klien terkunci. |
| Alamat tidak cocok | Salin ulang URL database default dari tab Data di proyek yang sama. |
| Tidak ada data saat preview | Preview hanya mencetak ke terminal. Pakai pengujian emulator atau sync:once sesuai tujuan. |

Rujukan resmi tersedia pada [pembuatan Realtime Database](https://firebase.google.com/docs/database/web/start), [pilihan lokasi](https://firebase.google.com/docs/database/locations), [konfigurasi Admin SDK](https://firebase.google.com/docs/admin/setup), [hak akses server](https://firebase.google.com/docs/database/admin/start) dan [pengujian dengan emulator](https://firebase.google.com/docs/emulator-suite/connect_rtdb).
