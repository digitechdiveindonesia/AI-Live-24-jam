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
