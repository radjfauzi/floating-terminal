# Floating Terminal

Terminal melayang (always-on-top) untuk Windows 10 2004+ / Windows 11 yang **tidak ikut tertangkap saat share screen / screenshot**. Secara default langsung menjalankan `claude` (Claude Code, pakai login subscription Anda).

## Instalasi (untuk pengguna)

Jalankan `FloatingTerminal-Setup-<versi>.exe`. Tidak perlu Node.js. Yang dibutuhkan hanya Claude Code (`claude`) yang sudah terpasang dan login dengan akun masing-masing.

Installer belum ditandatangani (unsigned), jadi Windows SmartScreen mungkin menampilkan peringatan: klik **More info → Run anyway**.

## Menjalankan dari source (developer)

- Double-click `launch.vbs` (tanpa jendela console), atau
- `npm start` dari folder ini.

## Membuat installer

```
npm install
npm run dist
```

Hasilnya ada di `dist\FloatingTerminal-Setup-<versi>.exe`. Naikkan `version` di `package.json` untuk rilis baru.

Aplikasi berjalan di system tray. Menjalankan lagi saat sudah terbuka hanya akan memunculkan jendelanya.

## Shortcut

| Shortcut | Fungsi |
|---|---|
| `Ctrl+Shift+Space` | Tampilkan / sembunyikan (global) |
| `F1` atau tombol `?` | Tampilkan daftar hotkey di dalam aplikasi |
| `Ctrl+Shift+↑ / ↓` | Opacity naik / turun |
| `Ctrl+C` (ada seleksi) / `Ctrl+Shift+C` | Copy |
| `Ctrl+V` / `Ctrl+Shift+V` | Paste |
| Klik kanan | Copy jika ada seleksi, selain itu paste |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Ukuran font |

Jendela selalu muncul vertikal di kanan bawah layar (di atas taskbar). Tombol `✕` menutup aplikasi sepenuhnya; `—` hanya menyembunyikan.

## Konfigurasi

File: `%APPDATA%\floating-terminal\config.json` (bisa dibuka dari menu tray → *Open config file*). Restart aplikasi setelah mengubah.

- `shortcut` — shortcut global (format Electron accelerator)
- `hideFromCapture` — sembunyikan dari share screen (bisa di-toggle dari title bar / tray)
- `startupCommand` — perintah saat start (default `claude`; kosongkan untuk shell biasa)
- `monochrome` — teks terminal polos putih tanpa warna (default `true`). Paling mudah diganti dari menu tray → *Monochrome*; terminal langsung dimulai ulang dengan mode baru (sesi yang sedang berjalan ikut tertutup).
- `startWithWindows` — jalankan otomatis saat login Windows (default `false`; bisa di-toggle dari tray → *Start with Windows*)
- `shell`, `shellArgs`, `cwd`, `fontFamily`, `fontSize`, `opacity`, `alwaysOnTop`, `skipTaskbar`

## Catatan

Penyembunyian memakai `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`. Bekerja untuk Zoom, Teams, Meet, OBS, Snipping Tool, dll., tetapi tidak dijamin untuk semua alat capture, dan tentu tidak terhadap kamera yang diarahkan ke layar.
