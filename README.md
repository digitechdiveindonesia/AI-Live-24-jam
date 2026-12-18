# AI Live Commerce (AI-Live-24-jam)

Dashboard + API AI live commerce (Vite + React + Express TypeScript), deploy di Vercel.

## Keamanan dashboard & API (P0)

Sejak perbaikan P0, dashboard dan seluruh endpoint API wajib login token admin.
Tanpa konfigurasi, API **menolak** request (fail-closed) kecuali health check,
webhook platform (verifikasi signature), OAuth callback platform (state
anti-replay), dan scheduler trigger (token scheduler sendiri).

### Setup di Vercel (wajib sebelum deploy)

1. Buka Vercel → project `ai-live-24-jam` → **Settings → Environment Variables**.
2. Tambahkan untuk environment **Production** (dan Preview bila perlu):
   - `ADMIN_API_TOKEN` — string acak panjang, minimal 32 karakter. Ini kata
     sandi login dashboard. Jangan commit ke GitHub, jangan kirim lewat chat.
   - `SCHEDULER_SECRET_TOKEN` — token acak panjang untuk cron scheduler.
   - `GEMINI_API_KEY`, `HF_TOKEN`, `VIDEO_GEN_WEBHOOK_URL` — secret provider,
     hanya di server. Browser tidak lagi menerima/menyimpan kunci apa pun.
   - `ALLOWED_ORIGINS` — opsional; kosong berarti same-origin saja. Isi hanya
     bila dashboard diakses dari domain lain, pisahkan dengan koma.
3. **Redeploy** agar env baru terbaca.
4. Buka dashboard, masukkan nilai `ADMIN_API_TOKEN` di layar login. Token
   disimpan hanya di `sessionStorage` (hilang saat tab ditutup). Tombol
   logout ada di header.

> ⚠️ Urutan penting: set `ADMIN_API_TOKEN` di Vercel **sebelum** men-deploy
> versi ini. Bila deploy duluan tanpa env, API membalas 503 dan dashboard
> tidak bisa login sampai env diset + redeploy.

### Development lokal

```bash
cp .env.example .env   # isi ADMIN_API_TOKEN, atau untuk dev cepat:
# ALLOW_INSECURE_DEV=true  (hanya lokal, ditolak di production)
npm ci
npm run dev
npm test
npm run build
```

## Catatan

- Auth token admin ini interim sebelum Supabase Auth + multi-tenant (P1).
- CORS default same-origin; rate limit dasar per IP (`RATE_LIMIT_PER_MINUTE`,
  default 600/menit).
- Live AI ke TikTok/Shopee tetap menunggu izin tertulis platform; mode sesi
  bergantian satu platform, bukan simulcast bersamaan.

## Pipeline Komentar (P1)

Semua komentar masuk lewat satu pintu `CommentPipelineService.ingestComment`:
webhook platform, `/api/chat`, qa-picker enqueue, dan form tes dashboard.

- **Lapis 1 (rule, 0-token):** link/URL, nomor WA/telepon, ajakan transaksi
  luar platform, kata kasar (perluas via env `COMMENT_PROFANITY_EXTRA`),
  emoji-only, sapaan kosong, dedup viewer+teks 10 detik, flooding per viewer.
- **Lapis 2 (intent rule-based):** `TRYON_VISUAL_REQUEST` (+ nomor etalase),
  `GENERAL_QA`, `NOISE`. Belum memanggil LLM eksternal.
- **FAQ cache 0-token:** harga/stok/ukuran/warna dijawab dari katalog;
  produk tak dikenal masuk antre host, tidak dikarang.

**Cara live test:** login dashboard → halaman Live Chat → panel
"Pipeline Komentar (Filter 2 Lapis)" → pilih platform, isi nama + komentar
tes (mis. `kak coba etalase 2`, `harga etalase 1 berapa`, atau spam link)
→ Kirim Tes. Log + statistik tampil di panel yang sama
(`GET /api/comments/pipeline-log`, wajib auth admin).

Catatan jujur: adapter TikTok/Shopee masih **mock** dan izin API platform
belum ada, jadi komentar asli dari TikTok/Shopee belum mengalir. Pipeline
sudah siap menerima begitu izin API turun; yang teruji sekarang adalah
webhook mock, chat manual, dan form tes dashboard.

## Panggung Model Demo + Avatar (arah Ferry, P1)

Halaman **Live Stage** (`/stage`) sekarang memakai model demo
`ai-live-commerce-demo`, menimpa BroadcastStage lama sebagai tampilan utama:
panggung vertikal 9:16, host Nara, grid etalase + pin produk aktif,
komentar penonton mengalir, keranjang kuning (simulasi; checkout asli
native platform), panel operator komentar tes, panel sistem pipeline.
Katalog dari `/api/products` repo; bila kosong tampil 8 etalase contoh demo
berlabel contoh.

Dua mode host:
- **Avatar 3D Bergerak (default):** model manusia GLB `public/avatar-sari.glb`
  (dibuat Google Antigravity; rig humanoid 52 joints + morph wajah
  jawOpen/mouthSmile/kedip/viseme, tekstur PBR ter-embed) dirender real-time
  three.js di `src/components/GlbAvatar.tsx`. Gerakan prosedural dari rig+morph:
  idle napas/kedip, sapa melambai, spin+glitter try-on, tunjuk keranjang,
  angguk/geleng, mulut+gestur bicara — digerakkan hasil pipeline komentar.
  Try-on etalase saat ini tint warna material `outfit_top`; ganti mesh
  pakaian per produk butuh aset pakaian per SKU. Bila GLB/WebGL gagal dimuat,
  fallback ke avatar canvas lama (`HumanAvatar`).
  Cara ganti model: timpa `public/avatar-sari.glb` dengan GLB baru yang
  nama tulang/morph-nya sama (hips/spine/chest/neck/head, left/right
  Arm/ForeArm/Hand, morph jawOpen dkk, mesh `outfit_top`), tanpa ubah kode.
- **Foto Realistis:** foto host Nara pre-render (data URI `src/assets-nara-host.ts`);
  try-on photorealistic per etalase butuh pre-render foto per produk.

Komentar tes dari panel operator menggerakkan avatar: try-on etalase →
spin+glitter+ganti outfit+pin; tanya harga → tunjuk keranjang + jawaban FAQ;
spam → avatar mengabaikan, tercatat ditolak di panel sistem/log.
