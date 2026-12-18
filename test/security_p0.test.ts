import test from 'node:test';
import assert from 'node:assert';
import type { AddressInfo } from 'net';
import app from '../server/index.ts';
import { platformConfigService } from '../server/services/platform/PlatformConfigService.ts';
import { platformWebhookService } from '../server/services/platform/PlatformWebhookService.ts';

const ADMIN_TOKEN = 'test-admin-token-panjang-1234567890';

async function withServer(fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('P0-1 health publik, endpoint lain wajib token admin', async () => {
  process.env.ADMIN_API_TOKEN = ADMIN_TOKEN;
  delete process.env.ALLOW_INSECURE_DEV;
  await withServer(async (base) => {
    const health = await fetch(`${base}/api/health`);
    assert.strictEqual(health.status, 200);

    const noToken = await fetch(`${base}/api/products`);
    assert.strictEqual(noToken.status, 401);

    const wrong = await fetch(`${base}/api/products`, {
      headers: { Authorization: 'Bearer token-salah' }
    });
    assert.strictEqual(wrong.status, 401);

    const ok = await fetch(`${base}/api/products`, {
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` }
    });
    assert.strictEqual(ok.status, 200);
  });
});

test('P0-2 fail-closed bila ADMIN_API_TOKEN tidak diset', async () => {
  delete process.env.ADMIN_API_TOKEN;
  delete process.env.ALLOW_INSECURE_DEV;
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/products`);
    assert.strictEqual(res.status, 503);
    const health = await fetch(`${base}/api/health`);
    assert.strictEqual(health.status, 200);
  });
  process.env.ADMIN_API_TOKEN = ADMIN_TOKEN;
});

test('P0-3 CORS origin asing ditolak, allowlist diterima', async () => {
  process.env.ADMIN_API_TOKEN = ADMIN_TOKEN;
  process.env.ALLOWED_ORIGINS = 'https://dashboard.example.com';
  await withServer(async (base) => {
    const foreign = await fetch(`${base}/api/health`, {
      headers: { Origin: 'https://evil.example.com' }
    });
    assert.strictEqual(foreign.headers.get('access-control-allow-origin'), null);

    const allowed = await fetch(`${base}/api/health`, {
      headers: { Origin: 'https://dashboard.example.com' }
    });
    assert.strictEqual(allowed.headers.get('access-control-allow-origin'), 'https://dashboard.example.com');
  });
  delete process.env.ALLOWED_ORIGINS;
});

test('P0-4 signature mock_valid ditolak di production', () => {
  platformConfigService.setConfigOverride('TIKTOK_CLIENT_KEY', 'client_test');
  platformConfigService.setConfigOverride('TIKTOK_CLIENT_SECRET', 'secret_test_webhook');
  platformConfigService.setConfigOverride('PLATFORM_ENV', 'PRODUCTION');
  try {
    const result = platformWebhookService.verifyWebhookRequest(
      'TIKTOK',
      { event_id: 'evt-p0', type: 'ORDER_CREATED' },
      'mock_valid_tiktok'
    );
    assert.strictEqual(result.valid, false);
    assert.strictEqual(result.reason, 'SIGNATURE_MISMATCH');
  } finally {
    platformConfigService.clearOverrides();
  }
});

test('P0-5 security headers terpasang', async () => {
  process.env.ADMIN_API_TOKEN = ADMIN_TOKEN;
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/health`);
    assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
    assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
    assert.strictEqual(res.headers.get('referrer-policy'), 'no-referrer');
  });
});
