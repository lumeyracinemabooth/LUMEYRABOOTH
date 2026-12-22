# LUMEYRA CINEMA — Auto Frame & Google Drive

Aplikasi web lokal untuk memantau folder foto dari PC (kamera tethering), menggabungkan banyak foto sekaligus secara cepat dan otomatis dengan frame PNG tanpa tambahan teks/logo, lalu menyimpannya ke folder yang tersinkron dengan Google Drive — dilengkapi sistem **Login Terpadu** untuk **Admin** dan **Penyewa (1–7 Hari)**.

[© 2026 PT Ultimate Film Creative. All Rights Reserved.](https://www.ultimatefilmcreative.online/)

## Cara Menjalankan

1. Pastikan **Node.js** sudah terpasang di PC.
2. Klik 2x `start.bat` atau jalankan di terminal:
   ```bash
   node server.js
   ```
3. Buka `http://localhost:4173` di **Google Chrome** atau **Microsoft Edge**:
   - **Login Admin:** gunakan kode admin (`Operator@ultimate6661.com`, bisa diubah lewat `ADMIN_PASSWORD`) untuk memakai seluruh fitur aplikasi sekaligus membuka tombol **Kelola Kode Sewa** (buat kode 1–7 hari).
   - **Login Penyewa:** masukkan kode sewa (misal `LUM-1D-...`) untuk menggunakan aplikasi sesuai durasi sewa tanpa akses pembuatan kode.
