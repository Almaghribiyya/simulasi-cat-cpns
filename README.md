# simulasi-cat-cpns
Simulasi pribadi CAT SKD CPNS 2026 berbasis web dengan 110 soal TWK, TIU, dan TKP per paket, timer 100 menit, penilaian otomatis, serta pembahasan.

## Jalankan di Windows

Buka PowerShell di folder proyek dan jalankan `py -3 -m http.server 8000 --bind 127.0.0.1`. Buka [aplikasi di localhost](http://127.0.0.1:8000/).

## Terbitkan dengan Cloudflare Workers Free

Jika menerima tautan klaim deployment sementara, masuk ke Cloudflare melalui tautan tersebut dan selesaikan klaim dalam 60 menit sejak akun sementara dibuat. Setelah itu, gunakan `login` dan `deploy` untuk pembaruan. [Panduan klaim deployment](https://developers.cloudflare.com/workers/platform/claim-deployments/)

Untuk menerbitkan langsung dari akun Cloudflare Anda, ikuti langkah berikut.

1. Buat akun atau masuk ke [Cloudflare](https://dash.cloudflare.com/). Di **Workers & Pages**, daftarkan subdomain `workers.dev` bila diminta. Gunakan nama yang tersedia, misalnya `latihan-cpns`. [Panduan subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)
2. Pastikan Python 3 dan Node.js LTS terpasang. Jalankan perintah berikut dari folder proyek.

   ```powershell
   py -3 tools/validate.py
   py -3 tools/build-deploy.py
   npx.cmd --yes wrangler@4 login
   npx.cmd --yes wrangler@4 deploy
   ```

   Lanjutkan ke perintah berikutnya setelah perintah sebelumnya berhasil. Pada saat login, pilih akun di browser dan setujui permintaan akses Wrangler. Buka URL yang dicetak setelah deploy berhasil. Bentuknya `https://simulasi-cat-cpns.<subdomain-akun>.workers.dev`. [Panduan deployment statis](https://developers.cloudflare.com/workers/static-assets/get-started/)

3. Buka Paket 01 dari URL tersebut, pilih jawaban, lalu muat ulang untuk memastikan jawaban tersimpan. Akhiri simulasi dan periksa hasil serta pembahasan melalui **Riwayat**.

`wrangler.jsonc` sudah berisi nama Worker `simulasi-cat-cpns` dan folder unggahan `./dist`. Jika nama tersebut sudah dipakai oleh Worker lain di akun Anda, ubah nilai `name` ke nama pilihan Anda sebelum deploy. API key, file `.env`, database, dan pengaturan **Variables and Secrets** tidak diperlukan. Untuk pembaruan, jalankan ulang validasi, persiapan berkas, dan `deploy`. Jalankan `login` kembali jika sesi Wrangler telah berakhir.

Skrip persiapan membuat ulang `dist/` dan menyertakan versi terdahulu dari paket aktif agar riwayat pada alamat yang sama tetap bisa dibuka. URL publik memberi pengunjung akses ke bank soal, kunci, dan pembahasan. Riwayat disimpan di browser per alamat situs, sehingga riwayat localhost tidak ikut tampil di URL Cloudflare.
