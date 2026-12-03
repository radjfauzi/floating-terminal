# Floating Terminal

Terminal melayang (always-on-top) untuk Windows 10 2004+ / Windows 11 yang **tidak ikut tertangkap saat share screen / screenshot**. Secara default langsung menjalankan `claude` (Claude Code, pakai login subscription Anda).

## Tab, agent, dan dua tampilan

Setiap **tab** adalah satu percakapan dengan sebuah agent, atau satu terminal biasa. Tab baru lewat tombol **＋** di bar tab (atau `Ctrl+Shift+T`, atau tray → *New tab*):

- **Chat · Claude Code** / **Chat · Antigravity**
- **Terminal · Claude Code** / **Terminal · Antigravity**
- **Terminal · PowerShell** / **Command Prompt** (dan profil lain dari `terminalProfiles`)

Tab agent bisa ditampilkan sebagai **Chat** atau **Terminal** (tombol *Chat / Term* di title bar, `` Ctrl+` ``, atau double-click tab). **Percakapannya tetap sama**: saat berpindah, proses yang satu ditutup lalu proses lain melanjutkan sesi yang sama (Claude: `--resume <id>`, Antigravity: `agy --conversation <id>` / ACP `session/load`). Di Chat, riwayat sebelumnya ditampilkan lagi, termasuk yang terjadi di Terminal. Berpindah butuh 1–3 detik untuk menjalankan prosesnya.

Tab dan percakapannya diingat: saat aplikasi dibuka lagi, setiap tab melanjutkan percakapannya.

**Chat** berjalan di atas CLI resmi masing-masing agent (Claude Code headless stream-json; Antigravity lewat `agy acp`), jadi login akun masing-masing yang dipakai, tanpa API key. Jawaban dirender sebagai markdown (code block ada tombol *Copy*), tool call tampil sebagai kartu, permintaan izin muncul sebagai tombol (*Allow / Deny*, dst.). `■` atau `Esc` menghentikan agent; `＋ New` / `Ctrl+N` memulai percakapan baru di tab itu.

Bar di atas Chat:

- **Model** dan **effort**: berlaku langsung dan diingat untuk percakapan berikutnya dengan agent itu. Untuk Claude, `/model x` / `/effort x` yang diketik juga bisa (hanya untuk sesi itu; pilihan di bar ikut menyesuaikan).
- **Mode izin**: klik atau `Shift+Tab` (*Ask → Accept edits → Plan → Auto*). Diingat per tab dan ikut dibawa saat pindah ke Terminal.
- Ketik `/` untuk daftar command dan skill milik sesi itu (`↑`/`↓` pilih, `Tab` lengkapi, `Enter` kirim). Command bertanda *Term only* hanya berfungsi di Terminal.

Skill, plugin, subagent, dan MCP dimuat sama seperti CLI agent itu di terminal (dari folder user dan dari project di `cwd`).

Pertama kali sebuah agent dibuka di Terminal pada folder yang belum pernah dipakai, CLI-nya bisa menanyakan apakah folder itu dipercaya (*trust*); jawab sekali di Terminal.

## Membuka di folder project

- **Klik kanan di Explorer → *Open in Floating Terminal*** (pada folder, atau area kosong di dalam folder). Aktifkan dulu lewat tray → *Add "Open in Floating Terminal" to Explorer*. Di Windows 11, menu ini ada di *Show more options* (atau `Shift`+klik kanan).
- **Command line**: `"Floating Terminal.exe" "C:\path\project"`.

Keduanya membuka **tab terminal baru** (profil pertama di `terminalProfiles`, default PowerShell) di folder itu, juga saat aplikasi sudah berjalan. Tab diberi nama folder, misalnya `PowerShell · my-project`, dan folder-nya diingat saat aplikasi dibuka lagi. Tab lain tetap memakai `cwd` dari config.

## Instalasi (untuk pengguna)

Jalankan `FloatingTerminal-Setup-<versi>.exe`. Tidak perlu Node.js. Yang dibutuhkan hanya Claude Code (`claude`) yang sudah terpasang dan login dengan akun masing-masing. Antigravity CLI (`agy`) opsional.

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
| `` Ctrl+` `` / double-click tab | Percakapan yang sama: Chat ↔ Terminal |
| `Ctrl+Shift+T` / `＋` | Tab baru (pilih agent atau terminal) |
| `Ctrl+Shift+W` / klik tengah | Tutup tab |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Tab berikutnya / sebelumnya |
| `Ctrl+1` … `Ctrl+9` | Ke tab ke-n |
| `F1` atau tombol `?` | Tampilkan daftar hotkey di dalam aplikasi |
| `Enter` / `Shift+Enter` (Chat) | Kirim / baris baru |
| `Esc` (Chat) | Hentikan agent yang sedang bekerja |
| `Ctrl+N` (Chat) | Percakapan baru di tab ini |
| `Shift+Tab` (Chat) | Mode izin berikutnya |
| `/` (Chat) | Daftar command & skill |
| `Ctrl+Shift+↑ / ↓` | Opacity naik / turun |
| `Ctrl+C` (ada seleksi) / `Ctrl+Shift+C` (Terminal) | Copy |
| `Ctrl+V` / `Ctrl+Shift+V` (Terminal) | Paste |
| Klik kanan (Terminal) | Copy jika ada seleksi, selain itu paste |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | Ukuran font |

Jendela selalu muncul vertikal di kanan bawah layar (di atas taskbar). Tombol `✕` menutup aplikasi sepenuhnya; `—` hanya menyembunyikan.

## Konfigurasi

File: `%APPDATA%\floating-terminal\config.json` (bisa dibuka dari menu tray → *Open config file*). Restart aplikasi setelah mengubah.

- `shortcut` — shortcut global (format Electron accelerator)
- `hideFromCapture` — sembunyikan dari share screen (bisa di-toggle dari title bar / tray)
- `monochrome` — teks terminal polos putih tanpa warna (default `false`). Paling mudah diganti dari menu tray → *Monochrome*; terminal yang terbuka langsung dimulai ulang (terminal agent melanjutkan percakapannya, shell biasa mulai baru).
- `startWithWindows` — jalankan otomatis saat login Windows (default `false`; bisa di-toggle dari tray → *Start with Windows*)
- `explorerMenu` — menu klik kanan *Open in Floating Terminal* di Explorer (default `false`; toggle dari tray). Menunjuk ke exe yang sedang dipakai saat diaktifkan (versi terinstal atau `launch.vbs`).
- `terminalProfiles` — profil untuk menu *Terminal* di ＋: `[{ "name": "PowerShell", "command": "" }, { "name": "Command Prompt", "shell": "cmd.exe", "shellArgs": [], "command": "" }]`. `command` dijalankan saat start (kosong = shell biasa); `shell`/`shellArgs` opsional. Contoh: `{ "name": "Codex", "command": "codex" }`.
- `startupTabs` — tab yang dibuka saat belum ada tab tersimpan (default `[{ "agent": "claude", "view": "chat" }]`). Tab yang sedang terbuka disimpan di `%APPDATA%\floating-terminal\tabs.json`.
- Claude Code: `claudeCommand` (default `claude`; boleh path lengkap ke `claude.exe`/`claude.cmd`), `chatModel` (mis. `"opus"`, kosong = default), `chatEffort` (`low`…`max`, kosong = default model), `chatPermissionMode` (mode awal percakapan baru: `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions`)
- Antigravity: `agyCommand` (default `agy`), `agyModel` (mis. `"gemini-4-neon"`), `agyEffort` (thinking level), `agyMode` (`default`, `accept-edits`, `auto`, `plan`)
- `shell`, `shellArgs`, `cwd`, `fontFamily`, `fontSize`, `opacity`, `alwaysOnTop`, `skipTaskbar`

## Catatan

Penyembunyian memakai `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`. Bekerja untuk Zoom, Teams, Meet, OBS, Snipping Tool, dll., tetapi tidak dijamin untuk semua alat capture, dan tentu tidak terhadap kamera yang diarahkan ke layar.
