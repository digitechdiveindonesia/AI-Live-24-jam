import test from 'node:test';
import assert from 'node:assert';
import type { AddressInfo } from 'net';
import app from '../server/index.ts';
import { commentPipelineService } from '../server/services/CommentPipelineService.ts';

const ADMIN_TOKEN = 'test-admin-token-p1-0123456789abcdef';

function ingest(text: string, viewer = 'viewer-a', platform = 'TikTok') {
  return commentPipelineService.ingestComment({
    platform, viewerId: viewer, viewerName: viewer, text, source: 'test'
  });
}

async function withServer(fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('P1 lapis1: link, WA, kata kasar, emoji-only, sapaan kosong ditolak', () => {
  commentPipelineService.resetForTest();
  assert.strictEqual(ingest('cek promo di https://toko-murah.example.com ya').rejectReason, 'LINK');
  assert.strictEqual(ingest('order via wa.me/6281234567890').rejectReason, 'LINK');
  assert.strictEqual(ingest('hubungi 0812-3456-7890 buat order').rejectReason, 'PHONE_OR_WA');
  assert.strictEqual(ingest('dasar anjing penipu').rejectReason, 'PROFANITY');
  assert.strictEqual(ingest('🔥🔥🔥😍').rejectReason, 'EMOJI_ONLY');
  assert.strictEqual(ingest('halo kak').rejectReason, 'EMPTY_GREETING');
  assert.strictEqual(ingest('transfer langsung aja ke saya, jangan checkout di sini').rejectReason, 'OFF_PLATFORM_TRANSACTION');
  const stats = commentPipelineService.getStats();
  assert.strictEqual(stats.rejected, 7);
  assert.strictEqual(stats.accepted, 0);
});

test('P1 lapis1: dedup 10 detik dan flooding per viewer', () => {
  commentPipelineService.resetForTest();
  assert.strictEqual(ingest('harga serum berapa kak', 'dup-user').verdict, 'ACCEPTED');
  assert.strictEqual(ingest('harga serum berapa kak', 'dup-user').rejectReason, 'DUPLICATE');
  // viewer lain teks sama tidak kena dedup
  assert.strictEqual(ingest('harga serum berapa kak', 'other-user').verdict, 'ACCEPTED');

  commentPipelineService.resetForTest();
  let last: any;
  for (let i = 1; i <= 7; i++) {
    last = ingest(`pertanyaan nomor ${i} soal produk ini kak`, 'flood-user');
  }
  assert.strictEqual(last.rejectReason, 'FLOODING');
});

test('P1 lapis2: try-on etalase terdeteksi intent + nomor', () => {
  commentPipelineService.resetForTest();
  const r = ingest('kak coba etalase 2 dong');
  assert.strictEqual(r.verdict, 'ACCEPTED');
  assert.strictEqual(r.intent, 'TRYON_VISUAL_REQUEST');
  assert.strictEqual(r.etalaseNo, 2);
  assert.strictEqual(r.status, 'QUEUED_TRYON');
  assert.strictEqual(r.productSku, 'SKU-002');
});

test('P1 FAQ cache: tanya harga etalase dikenal dijawab dari katalog 0-token', () => {
  commentPipelineService.resetForTest();
  const r = ingest('harga etalase 1 berapa kak?');
  assert.strictEqual(r.intent, 'GENERAL_QA');
  assert.strictEqual(r.faqCacheHit, true);
  assert.strictEqual(r.status, 'FAQ_ANSWERED');
  assert.ok(r.answer && r.answer.includes('Rp79.000'), `jawaban: ${r.answer}`);
  const stock = ingest('stok etalase 1 masih ready kak?', 'viewer-b');
  assert.strictEqual(stock.faqCacheHit, true);
  assert.ok(stock.answer && /ready|habis/.test(stock.answer));
});

test('P1 FAQ: produk/etalase tak dikenal tidak dikarang, masuk antre host', () => {
  commentPipelineService.resetForTest();
  const r = ingest('harga etalase 99 berapa kak?');
  assert.strictEqual(r.verdict, 'ACCEPTED');
  assert.strictEqual(r.faqCacheHit, false);
  assert.strictEqual(r.answer, null);
  assert.strictEqual(r.status, 'QUEUED_FOR_HOST');
});

test('P1 HTTP: /api/chat melewati filter, log wajib auth', async () => {
  process.env.ADMIN_API_TOKEN = ADMIN_TOKEN;
  delete process.env.ALLOW_INSECURE_DEV;
  commentPipelineService.resetForTest();
  await withServer(async (base) => {
    const auth = { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' };

    const spam = await fetch(`${base}/api/chat`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ message: 'promo gratis di https://spam.example.com', author: 'Spammer', handle: '@spammer' })
    });
    const spamBody: any = await spam.json();
    assert.strictEqual(spamBody.filtered, true);
    assert.strictEqual(spamBody.pipeline.rejectReason, 'LINK');

    const faq = await fetch(`${base}/api/chat`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ message: 'harga etalase 2 berapa kak', author: 'Sari', handle: '@sari' })
    });
    const faqBody: any = await faq.json();
    assert.strictEqual(faqBody.pipeline.status, 'FAQ_ANSWERED');
    assert.ok(faqBody.data.reply.includes('Rp119.000'));

    const noAuth = await fetch(`${base}/api/comments/pipeline-log`);
    assert.strictEqual(noAuth.status, 401);

    const logRes = await fetch(`${base}/api/comments/pipeline-log`, { headers: auth });
    const logBody: any = await logRes.json();
    assert.strictEqual(logRes.status, 200);
    assert.ok(logBody.stats.total >= 2);
    assert.ok(logBody.log.some((e: any) => e.rejectReason === 'LINK'));
  });
});

test('P1 HTTP: webhook komentar masuk pipeline (mock signature mode test)', async () => {
  process.env.ADMIN_API_TOKEN = ADMIN_TOKEN;
  commentPipelineService.resetForTest();
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/platform/webhook/tiktok`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-platform-signature': 'mock_valid_tiktok'
      },
      body: JSON.stringify({
        event_id: `evt-p1-${Date.now()}`,
        event_type: 'LIVE_COMMENT',
        data: { author: 'Budi', handle: '@budi', text: 'kak coba etalase 3' }
      })
    });
    const body: any = await res.json();
    assert.strictEqual(body.handled, true);
    assert.ok(body.pipeline, 'webhook harus mengembalikan hasil pipeline');
    assert.strictEqual(body.pipeline.intent, 'TRYON_VISUAL_REQUEST');
    assert.strictEqual(body.pipeline.etalaseNo, 3);
    assert.strictEqual(body.pipeline.source, 'webhook');
  });
});
