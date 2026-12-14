# Teduh: peta jalan kaki yang tidak kepanasan

**Coba langsung:** https://teduh-navy.vercel.app

> Jalan di sisi yang teduh.

Teduh adalah aplikasi web SIG (Sistem Informasi Geografis) yang **mensimulasikan bayangan setiap gedung dan pohon, jam demi jam**, lalu mencarikan rute jalan kaki yang paling sedikit terpapar matahari — **di mana pun di Indonesia**. Tiga kawasan unggulan sudah diolah dan dikalibrasi (Sudirman–Thamrin Jakarta, Malioboro Yogyakarta, Braga–Asia Afrika Bandung); lokasi lain dipetakan otomatis dari OpenStreetMap saat dicari.

Contoh hasil (dihitung, bukan ilustrasi): di Malioboro pukul 15.30, rute terteduh dari Stasiun Tugu ke Titik Nol hanya **4 m lebih panjang** daripada rute tercepat, tetapi keteduhannya naik dari **29% ke 82%**.

## Menjalankan

Butuh **Node.js ≥ 22.13** (memakai `node:sqlite` bawaan). **Tanpa `npm install`** untuk menjalankannya secara lokal; dependensi di `package.json` hanya dipakai di Vercel dan untuk uji mode awan.

```powershell
npm start
```

Lalu buka <http://localhost:3000>. Data OSM yang sudah diolah ada di `data/areas/`, jadi aplikasi langsung jalan.

| Perintah | Fungsi |
|---|---|
| `npm start` | Jalankan server (port 3000, ubah dengan `PORT=`) |
| `npm run dev` | Server dengan auto-restart |
| `npm test` | 46 uji unit + integrasi API |
| `npm run fetch` | Unduh ulang data mentah OSM via Overpass |
| `npm run build:data` | Olah data mentah → graf jalan, tinggi bangunan, pohon |
| `npm run calibrate` | Validasi silang estimasi tinggi bangunan (leave-one-out) |

Menambah kota baru: tambahkan entri (id, bbox, zona waktu) di `data/areas.config.json`, lalu jalankan `npm run fetch -- <id>`, `npm run build:data -- <id>`, dan `npm run calibrate`.

## Deploy ke Vercel

Halaman dan aset disajikan CDN, sedangkan `/api/*` dilayani satu fungsi Node (`api/index.js`) yang memakai aplikasi yang sama dengan server lokal.

1. Impor repositori ini di Vercel. Pengaturannya sudah ada di `vercel.json`.
2. Di tab **Storage**, sambungkan database Postgres (Neon) ke proyek. Vercel mengisi `DATABASE_URL` sendiri, dan tabelnya dibuat otomatis saat pertama jalan.
3. Deploy ulang supaya variabelnya terbaca.

Postgres menyimpan laporan warga, area jelajah baru, dan status pekerjaan antar-instance (`server/cloud.js`). Tanpa `DATABASE_URL` situs tetap jalan, tetapi data itu hilang saat instance berganti. Server lokal tidak membutuhkan dependensi atau database ini.

## Halaman

- **`/`**: beranda. Semua angkanya dihitung saat dibuka: kota 3D Sudirman dari pagi sampai petang, jawaban nyata untuk lima pertanyaan sehari-hari di Malioboro, panjang bayangan hari ini, dan hari tanpa bayangan.
- **`/peta`**: aplikasi utama. Cari tempat mana pun di Indonesia (atau tombol *Petakan keteduhan di sini*). Fiturnya: slider jam + animasi satu hari, bayangan 3D, pewarnaan paparan tiap ruas jalan, perbandingan rute tercepat vs terteduh, grafik *kapan sebaiknya berangkat*, mode kualitas data, dan laporan warga. Status (kawasan, tanggal, jam, titik A/B) tersimpan di URL sehingga bisa dibagikan. Fitur lanjutan:
  - **Pemandu sisi trotoar**: petunjuk kiri/kanan dan kapan menyeberang, dipilih dengan *dynamic programming* supaya teriknya paling sedikit tanpa bolak-balik menyeberang. Bisa diunduh sebagai GPX.
  - **Hujan**: prakiraan 7 hari per 15 menit (mulai, puncak, reda, jendela kering), peringatan dini BMKG, jam berangkat supaya tetap kering, rute paling terlindung menurut arah angin, perkiraan seberapa basah dengan/tanpa payung, tempat berteduh terdekat, pemberitahuan sebelum hujan, dan laporan hujan serta genangan dari warga.
  - **Parkir teduh**: tempat parkir motor tepi jalan yang tetap teduh selama ditinggal 1–8 jam, lengkap dengan garis waktu teduh/terik dan perkiraan jok adem, hangat, atau panas.
  - **Titik temu**: tempat bertemu dua orang yang meminimalkan terik orang yang paling kepanasan (minimaks), dibandingkan dengan titik tengah jarak.
  - **Tanam pohon**: lokasi terbaik untuk 1–20 pohon di sepanjang rute (*greedy maximum coverage*), langsung tumbuh di peta 3D; hasilnya bisa diunduh sebagai GeoJSON.
  - **Cari dengan alamat**: titik A, B, tujuan parkir, lensa langit, jangkauan, dan laporan bisa diketik (`Jl. Tunjungan 65`, nama gedung, atau koordinat yang ditempel), tanpa mengeklik model 3D. Nama jalan dan gedung di kawasan terbuka muncul seketika, disusul hasil dari seluruh Indonesia. Bila A dan B tidak muat di satu kawasan, area baru yang memuat keduanya dipetakan otomatis (maksimal 3 km).
  - **Kota 3D di seluruh Indonesia**: geser peta ke mana saja dan gedung di sana langsung dibangun dari ubin vektor OpenStreetMap (OpenFreeMap) oleh Web Worker, tanpa menunggu pemetaan. Rute dan persen teduh tetap memerlukan pengolahan sel ±1,3 km.
  - **Kota 3D berwarna**: fasad, atap genteng, kubah, jendela yang menyala malam hari, dan bayangan antar-gedung. Warna dari tag OSM, disusun manual untuk bangunan terkenal, atau perkiraan menurut jenisnya; sumbernya disebut di kotak info tiap gedung.
  - **Simulasi jalan 3D**: dua model pejalan kaki (three.js, custom layer MapLibre) berangkat bersamaan di rute tercepat dan rute teduh. Jam maju sesuai langkah (75 m/menit), bayangan dihitung ulang tiap menit, dan detik di bawah terik dihitung per pejalan.
  - **Lensa Langit**: diagram fisheye ekuidistan dari satu titik: siluet gedung & pohon, lintasan matahari, *Sky View Factor*, jam terik, dan isovist (batas pandang) di peta.
  - **Jangkauan teduh**: isokron jaringan berbobot paparan (5/10/15 menit), ruas diwarnai menurut akumulasi meter di bawah terik.
  - **Kalender teduh**: 156 simulasi (12 bulan × 13 jam) keteduhan rute.
  - **Atmosfer mengikuti matahari**: arah & warna cahaya 3D, langit, dan suasana fajar/senja/malam dari posisi matahari sebenarnya; pohon 3D low-poly.
- **`/metode`**: metodologi, rumus, tabel validasi, keterbatasan, dan dokumentasi API.

## Analisis SIG yang dilakukan

1. **Posisi matahari**: algoritma astronomi (deklinasi, sudut jam) → ketinggian α & azimut A.
2. **Estimasi tinggi bangunan**: tag `height` → `building:levels` → **imputasi spasial** (median tetangga bertag ≤ 200 m dengan luas tapak mirip; hukum Tobler) → tipologi. Jenis seperti stasiun, masjid, dan sekolah tidak ikut meninggi karena tetangganya, dan tinggi imputasi dibatasi 4× lebar tapak. Divalidasi dengan leave-one-out; di Yogyakarta MAE turun dari 2,6 m ke 1,7 m.
3. **Proyeksi bayangan**: `L = h / tan α`, poligon bayangan = convex hull(tapak ∪ tapak tergeser). Pohon = lingkaran tajuk tergeser.
4. **Overlay titik-dalam-poligon**: setiap ruas jalan dicuplik tiap 4 m di posisi trotoar kiri/kanan, diuji terhadap bayangan dengan indeks grid.
5. **Analisis jaringan**: Dijkstra dengan biaya `ℓ · (1 + k · (1 − teduh) · intensitas)`.
6. **Profil temporal**: % teduh rute tiap 30 menit dari terbit sampai terbenam.
7. **Data partisipatif (PPGIS)**: pohon/kanopi laporan warga langsung masuk ke model bayangan.
8. **Analisis cakrawala**: 180 sinar per titik → elevasi penghalang β = atan(h/d), SVF = 1 − (1/N)Σ sin²β (Oke 1981), isovist, dan garis waktu matahari terlihat/terhalang.
9. **Isokron berbobot paparan**: Dijkstra dibatasi jarak jalan kaki nyata, biaya terik α tinggi; dicatat meter terik kumulatif per ruas.
10. **Variasi musiman**: bayangan dihitung ulang untuk tanggal 15 tiap bulan, hanya untuk bangunan dalam radius bayangan maksimum dari rute.
11. **Jelajah on-demand**: titik di Indonesia → sel ±1,3 km (grid 0,012°) → Overpass (mirror + backoff) → pipeline yang sama → cache disk + LRU memori. Zona waktu WIB/WITA/WIT ditentukan dari bujur; nama tempat dari reverse geocoding Nominatim (dibatasi 1 permintaan/detik, di-cache).
12. **Pencarian alamat** (`shared/address.js`): singkatan (Jl., Gg., Jend.), nomor rumah, RT/RW, dan kode pos diurai dulu; hasil Photon diperingkat menurut kecocokan kata, nomor, dan jarak dari yang sedang dilihat. Bila Photon gagal, Nominatim dipakai sebagai cadangan. Teks yang diketik dikirim server ke layanan tersebut. Nomor rumah yang belum ada di OSM ditandai, dan titiknya jatuh di jalannya.
13. **Perlindungan dari hujan** (`shared/rain.js`, `server/domain/rain.js`): angin memiringkan hujan, jadi hujan diperlakukan sebagai sinar dengan ketinggian `90° − atan(angin / kecepatan jatuh)` dan azimut arah angin, lalu memakai mesin bayangan yang sama. Dijkstra meminimalkan jarak tanpa pelindung dan titik genangan.

## Arsitektur

```
shared/            ← kode SIG isomorfik: dipakai server DAN browser
  solar.js           posisi matahari, terbit/terbenam, hari tanpa bayangan
  geo.js             proyeksi lokal, convex hull, point-in-polygon, indeks grid
  shadow.js          proyeksi bayangan bangunan & pohon
  horizon.js         cakrawala, Sky View Factor, isovist, garis waktu matahari
  buildings.js       jenis, warna, dan bentuk atap bangunan
  heights.js         estimasi tinggi bangunan (tag, imputasi, tipologi)
  region.js          batas Indonesia, zona waktu, grid sel jelajah, area dua titik
  address.js         urai alamat Indonesia, koordinat tempelan, peringkat hasil
  rain.js            kelas & cerita hujan, kemiringan, air yang mengenai badan
server/
  index.js           bootstrap, graceful shutdown
  app.js             rute API, validasi input, header keamanan (CSP, dll.)
  db.js              SQLite (node:sqlite) — laporan warga, IP di-hash bergaram
  domain/area.js     model kawasan: graf, titik sampel trotoar, cache LRU
  domain/analysis.js paparan, Dijkstra, profil harian, jangkauan, matriks tahunan
  domain/ideas.js    pemandu sisi, parkir teduh, titik temu, tanam pohon
  domain/rain.js     perlindungan hujan, rute terlindung, tempat berteduh
  lib/weather.js     Open-Meteo dan peringatan dini BMKG (cache, cadangan)
  cloud.js           penyimpanan Postgres untuk Vercel (laporan, sel, pekerjaan)
  domain/registry.js kawasan unggulan + sel jelajah on-demand (antrean, cache)
  pipeline/          Overpass, pembangun graf (dipakai CLI & server)
  lib/               router & static server minimal, min-heap, LRU, geocoder
scripts/           ← CLI: fetch OSM → build → kalibrasi kawasan unggulan
public/            ← frontend vanilla ES modules + MapLibre GL (tanpa build step)
  js/map/city-*.js   mesh kota + shader WebGL2
  js/map/world-*.js  kota 3D tanpa batas: pengatur petak + Web Worker
  js/map/mvt.js      pembaca ubin vektor tanpa dependensi
  js/ui/cast.js      bayangan panel mengikuti matahari simulasi
test/              ← node:test
```

Keputusan desain:

- **Satu sumber kebenaran geometri.** Modul di `shared/` dijalankan di kedua sisi, sehingga bayangan yang dianimasikan di browser identik dengan yang dipakai server untuk merutekan.
- **Bayangan dihitung di klien, rute di server.** Animasi slider berjalan mulus tanpa bolak-balik jaringan. Perhitungan berat (overlay seluruh jaringan + Dijkstra) dilakukan di server dan di-cache per slot 5 menit.
- **Tanpa dependensi.** Server memakai `node:http`, `node:sqlite`, dan `node:zlib`. Payload geometri dikompres gzip sekali saat startup dan diberi ETag.
- **Jujur soal data.** Setiap bangunan membawa sumber tingginya, dan UI bisa mewarnai peta menurut kualitas data.

## Keamanan & privasi

CSP ketat, `X-Content-Type-Options`, perlindungan path traversal pada file statis, batas ukuran body, validasi semua input, rate limit per IP (API umum dan penulisan), dan alamat IP yang hanya disimpan sebagai hash SHA-256 bergaram.

## Atribusi

Data © kontributor [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL), diambil lewat Overpass API, Nominatim, dan [Photon](https://photon.komoot.io). Peta dasar © [OpenFreeMap](https://openfreemap.org) / OpenMapTiles. Prakiraan cuaca oleh [Open-Meteo](https://open-meteo.com) (CC BY 4.0; API gratisnya untuk pemakaian nonkomersial), peringatan dini oleh [BMKG](https://www.bmkg.go.id). Rendering: [MapLibre GL JS](https://maplibre.org) dan [three.js](https://threejs.org) (model 3D). Rumus posisi matahari mengikuti *Astronomy Answers* (Strous) seperti pada pustaka SunCalc.
