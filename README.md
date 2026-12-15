# Seleraku: API dan database MySQL

## Menjalankan lokal

1. Pasang Node.js 18+ dan MySQL 8+.
2. Buat tabel dan database baru:
   ```powershell
   Get-Content -Raw .\database.sql | mysql -u root -p
   ```
   Untuk database yang sudah dipakai versi sebelumnya, jalankan migrasi berikut. Aman dijalankan ulang; ini juga menambahkan kolom akun yang diperlukan untuk pendaftaran:
   ```powershell
   Get-Content -Raw .\database-migrate.sql | mysql -u root -p
   ```
3. Salin `.env.example` menjadi `.env`, lalu isi kredensial MySQL. Di PowerShell:
   ```powershell
   Copy-Item .env.example .env
   ```
   Ganti `JWT_SECRET` dan `SEED_KEY` dengan nilai acak minimal 32 karakter.
4. Pasang dependensi dan jalankan API:
   ```powershell
   npm install
   npm start
   ```
5. Di terminal lain, jalankan `npm run seed` untuk mengisi katalog awal yang sudah ada di `1.html` ke MySQL.
6. Backend dan frontend menggunakan port `3000`; buka `http://localhost:3000`. Jangan membuka halaman langsung melalui `file://` jika ingin memakai API.

## Moderasi dan admin

Akun baru otomatis berperan sebagai `user`. Setelah akun calon admin dibuat, tetapkan perannya secara manual di MySQL:

```sql
UPDATE accounts SET `role` = 'admin' WHERE email = 'admin@example.com';
```

Jangan memberikan role admin melalui form pendaftaran. Resep bawaan katalog disetujui saat seed; resep pengguna baru dan setiap perubahan resep masuk ke status `pending`. Admin dapat menyetujui atau menolak unggahan dari Panel Moderasi Admin. Alasan penolakan disimpan dan dapat dilihat pemilik resep. Resep yang ditolak tidak ditampilkan ke pengguna lain; pemilik dapat memperbaiki dan mengirim ulang.

Pengguna yang masuk dapat melaporkan resep yang disetujui. Admin dapat menandai laporan selesai atau mengabaikannya. Sistem menolak pengiriman ulang resep yang memiliki judul-negara sama atau fingerprint judul, negara, dan bahan yang sama. Riwayat mencatat pembuatan, perubahan, keputusan moderasi, dan penghapusan resep; penghapusan dilakukan secara lunak supaya riwayat tetap tersedia.

## API utama

- `POST /api/auth/register` dan `POST /api/auth/login` — akun dengan password yang di-hash serta token sesi.
- `GET /api/recipes` — katalog disetujui; pengguna masuk juga melihat resep miliknya yang menunggu/ditolak.
- `GET /api/countries` dan `GET /api/categories` — negara dan kategori yang digunakan katalog.
- `POST /api/recipes`, `PUT /api/recipes/:id`, `DELETE /api/recipes/:id` — buat dan kelola resep milik akun yang masuk.
- `POST /api/recipes/:id/reports` — laporkan resep (wajib masuk).
- `GET /api/recipes/:id/history` — riwayat untuk pemilik resep atau admin.
- `GET /api/admin/recipes?status=pending` dan `PATCH /api/admin/recipes/:id/status` — antrean serta keputusan admin.
- `GET /api/admin/reports?status=pending` dan `PATCH /api/admin/reports/:id` — antrean dan penanganan laporan.
- `GET /api/health` — status koneksi MySQL.

Negara dan kategori dibuat otomatis saat resep masuk. Sebelum pindah dari versi lama, unduh backup JSON untuk menyimpan resep buatan lokal; akun lama yang hanya ada di `localStorage` harus mendaftar ulang dan resep lokal perlu diunggah ulang.

Gunakan HTTPS, secret yang kuat, backup database, dan pengaturan CORS terbatas sebelum dipublikasikan. Verifikasi alamat email belum disediakan.
