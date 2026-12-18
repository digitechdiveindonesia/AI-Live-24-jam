import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * P0 security layer (interim sebelum Supabase Auth):
 * - Admin token server-side dari env ADMIN_API_TOKEN (Bearer, timing-safe).
 * - Fail-closed: tanpa token terkonfigurasi, API menolak kecuali
 *   ALLOW_INSECURE_DEV=true di non-production.
 * - CORS allowlist dari ALLOWED_ORIGINS (default: same-origin saja).
 * - Rate limit in-memory per IP + security headers dasar.
 * Env dibaca per-request agar dapat diuji dan diubah tanpa rebuild.
 */

export function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest();
  const digestB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
}

export function isInsecureDevAllowed(): boolean {
  return process.env.ALLOW_INSECURE_DEV === 'true' && !isProduction();
}

/** Endpoint yang boleh diakses tanpa admin token (tetap dengan proteksi masing-masing). */
export function isPublicApiPath(method: string, path: string): boolean {
  if (method === 'GET' && path === '/api/health') return true;
  // Webhook platform: wajib lolos verifikasi signature HMAC di service.
  if (method === 'POST' && /^\/api\/(platform\/webhook|webhooks)\/[^/]+$/.test(path)) return true;
  // OAuth callback platform: dilindungi state anti-replay sekali pakai.
  if (method === 'GET' && (path === '/api/platforms/tiktok-shop/callback' || path === '/api/tiktok-shop/callback' || path === '/api/platforms/shopee/callback')) return true;
  if (method === 'POST' && /^\/api\/platform\/[^/]+\/auth\/callback$/.test(path)) return true;
  // Scheduler: dilindungi SCHEDULER_SECRET_TOKEN sendiri di handler.
  if (method === 'POST' && path === '/api/scheduler/trigger') return true;
  return false;
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.path.startsWith('/api/') || isPublicApiPath(req.method, req.path)) {
    next();
    return;
  }
  const configured = process.env.ADMIN_API_TOKEN?.trim();
  if (!configured) {
    if (isInsecureDevAllowed()) {
      next();
      return;
    }
    res.status(503).json({
      success: false,
      error: 'ADMIN_API_TOKEN belum diset di server. Set env ADMIN_API_TOKEN (atau ALLOW_INSECURE_DEV=true khusus development lokal).'
    });
    return;
  }
  const header = req.headers.authorization || '';
  const presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!presented || !timingSafeStringEqual(presented, configured)) {
    res.status(401).json({ success: false, error: 'Unauthorized: admin token tidak valid.' });
    return;
  }
  next();
}

export function isOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true; // same-origin / non-browser client; auth tetap berlaku
  const allowlist = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (allowlist.includes(origin)) return true;
  if (isInsecureDevAllowed()) {
    try {
      const { hostname } = new URL(origin);
      if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function corsOrigin(origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void): void {
  callback(null, isOriginAllowed(origin));
}

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  next();
}

interface RateBucket {
  count: number;
  resetAt: number;
}
const rateBuckets = new Map<string, RateBucket>();

export function rateLimit(req: Request, res: Response, next: NextFunction): void {
  if (!req.path.startsWith('/api/')) {
    next();
    return;
  }
  const limit = Number(process.env.RATE_LIMIT_PER_MINUTE) > 0 ? Number(process.env.RATE_LIMIT_PER_MINUTE) : 600;
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + 60_000 };
    rateBuckets.set(key, bucket);
    if (rateBuckets.size > 10_000) {
      for (const [k, v] of rateBuckets) if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
    res.status(429).json({ success: false, error: 'Terlalu banyak request. Coba lagi sebentar.' });
    return;
  }
  next();
}
