# Pokecrut+AI (Chrome Extension MV3 · v2.0)

Ekstensi taktis **real-time 20Hz** untuk [Pokecrut](https://pokecrut.web.id/) dengan **Super Ketat S-PRIORITAS + Gold Lock**, tombol 1-klik kapan saja, **Pokeball Hunt Radar**, dan **Multi-Provider Free AI Coach**:

1. **👑 Super Ketat S-PRIORITAS + Gold Lock + 📌 AI Auto-Pin**:
   - **Anti-Upgrade Merata**: Hanya memprioritaskan maksimal **1–2 Hyper-Carry terbaik**, **1 Aura**, **1 Main Tank**, dan **jalur Trade menguntungkan (`-t`)**.
   - **Unit B/Filler 100% Di-skip**: Unit filler tidak akan pernah menguras gold/bunga, baik di rekomendasi maupun saat Auto Upgrade menyala.
   - **Gold Lock & Evolusi Berantai**: Mengunci sisa gold agar Hyper-Carry #1 cepat mencapai evolusi puncak + menjaga bracket bunga (`interest`). Pin otomatis ikut bermigrasi saat unit berevolusi!
2. **⚡ Smart Real-Time 20Hz (Adaptif 1x/2x/4x & Lockstep)**:
   - Sinkronisasi tick presisi tinggi dengan loop simulasi 20Hz (`1x`=20Hz, `2x`=40Hz, `4x`=80Hz, serta deteksi room Multiplayer Lockstep).
   - **Tombol 1-Klik `[⚡ Upgrade / Catch / Trade]`** langsung dari HUD kapan saja (bahkan saat wave berjalan, upgrade & trade dapat diantrikan 1-klik `⏳ Antri Jeda` agar dieksekusi otomatis di milidetik pertama jeda).
   - **🔴 Pokeball Hunt Alert & Auto-Claim**: Deteksi lokasi spawn Pokeball secara real-time + tombol `[⚡ Klaim]` di header/HUD + toggle Auto-Claim (**aktif default di Solo/Bot**, opsional di Multiplayer).
3. **🤖 Free AI Token Router + Hybrid IQ & Simple I/O**:
   - Langsung jalan **tanpa API key** melalui *Keyless Cloud Free* (`Pollinations OpenAI-compatible`).
   - Mendukung injeksi beberapa token gratis sekaligus dengan deteksi prefix & rotasi otomatis anti-429: **NVIDIA NIM (`nvapi-...`)**, **Groq (`gsk_...`)**, **Google Gemini Free (`AIza...`)**, **OpenRouter `:free` (`sk-or-...`)**, dan **Cerebras (`csk-...`)**.
   - **Per-Model Hybrid Dynamic IQ & Simple I/O**: Melacak rata-rata latensi (`ms`), token in/out, serta skor **IQ dinamis** (baseline benchmark + hasil wave/match live) yang dipakai Auto Smart Routing.
4. **📚 Auto-Save Match & Wave Knowledge (Maks 50 Match)**:
   - Otomatis menyimpan ringkasan tiap match (~1–2KB: komposisi carry, trade, wave bocor, & menang/kalah) ke `chrome.storage.local` sebagai konteks tambahan `Pokecrut+AI` + dapat di-export ke JSON atau dibaca via CLI.
5. **🛠️ CLI-Anything Companion (`pokecrut-extension/cli.js`)**:
   - Harness CLI agen-native berstandar [CLI-Anything](https://clianything.cc/): `node pokecrut-extension/cli.js --json audit | wave-sim | matchup | economy | knowledge | coach`.

## Cara Pasang Ekstensi (Chrome / Edge / Brave)

1. Buka `chrome://extensions`
2. Aktifkan **Developer mode** (pojok kanan atas)
3. Klik **Load unpacked** dan pilih folder `e:\webhaus\infra\clients\pokecrut\pokecrut-extension`
4. Buka `https://pokecrut.web.id/` dan tekan **Alt + X** (atau klik **Open** pada pill `Pokecrut+AI` di kiri atas).
