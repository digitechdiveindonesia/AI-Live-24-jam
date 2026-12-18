import { db } from '../db';

/**
 * P1 — Pipeline komentar satu pintu (blueprint: filter 2 lapis).
 *
 * Semua ingress (webhook platform, /api/chat manual, qa-picker enqueue,
 * form tes dashboard) WAJIB lewat ingestComment(). Tidak ada jalur bypass.
 *
 * Lapis 1: rule 0-token (link/WA/kata kasar/emoji-only/sapaan kosong/
 *          dedup 10 detik/flooding per viewer).
 * Lapis 2: klasifikasi intent rule-based deterministik (fallback resmi
 *          blueprint — tidak memanggil LLM eksternal di tahap ini):
 *          TRYON_VISUAL_REQUEST / GENERAL_QA / NOISE + ekstrak etalase_no.
 * FAQ cache 0-token: harga/stok/ukuran/warna dijawab dari katalog repo
 *          (db.products/variants/inventory). Produk tak dikenal TIDAK
 *          dikarang — ditandai antre jawaban host/LLM.
 *
 * Catatan jujur: adapter TikTok/Shopee masih mock dan izin API platform
 * belum ada; pipeline ini siap menerima komentar asli begitu izin turun,
 * tetapi saat ini yang mengalir adalah webhook mock/manual/tes dashboard.
 */

export type CommentIntent = 'TRYON_VISUAL_REQUEST' | 'GENERAL_QA' | 'NOISE';
export type PipelineVerdict = 'ACCEPTED' | 'REJECTED';
export type PipelineStatus =
  | 'REJECTED'
  | 'FAQ_ANSWERED'
  | 'QUEUED_FOR_HOST'
  | 'QUEUED_TRYON'
  | 'IGNORED_NOISE';

export interface IngestCommentInput {
  platform: string;
  viewerId?: string;
  viewerName?: string;
  text: string;
  sessionId?: string;
  source?: string; // webhook | chat | qa-picker | dashboard-test
}

export interface PipelineLogEntry {
  id: string;
  receivedAt: string;
  platform: string;
  source: string;
  viewerId: string;
  viewerName: string;
  sessionId?: string;
  text: string;
  verdict: PipelineVerdict;
  rejectReason: string | null;
  intent: CommentIntent | null;
  etalaseNo: number | null;
  faqCacheHit: boolean;
  faqIntent: string | null;
  productSku: string | null;
  answer: string | null;
  status: PipelineStatus;
}

export interface PipelineStats {
  total: number;
  accepted: number;
  rejected: number;
  faqCacheHits: number;
  queuedForHost: number;
  byRejectReason: Record<string, number>;
  byIntent: Record<string, number>;
}

const MAX_TEXT_LENGTH = 500;
const DEDUP_WINDOW_MS = 10_000;
const FLOOD_WINDOW_MS = 10_000;
const FLOOD_MAX_PER_WINDOW = 5;
const LOG_RING_SIZE = 200;

// Daftar dasar kata kasar Indonesia + Inggris. Perluas via env
// COMMENT_PROFANITY_EXTRA="kata1,kata2" tanpa ubah kode.
const BASE_PROFANITY = [
  'anjing', 'bangsat', 'bajingan', 'kontol', 'memek', 'ngentot', 'jancok',
  'asu', 'tolol', 'goblok', 'idiot', 'kampret', 'keparat', 'sialan',
  'fuck', 'fucking', 'shit', 'bitch', 'asshole', 'bastard', 'dickhead'
];

const GREETING_ONLY = new Set([
  'halo', 'hallo', 'hai', 'hi', 'hello', 'hey', 'p', 'pp', 'ppp', 'tes',
  'test', 'cek', 'hadir', 'up', 'first', 'permisi', 'kak', 'min', 'admin',
  'halo kak', 'hai kak', 'halo min', 'pagi', 'siang', 'malam', 'sore'
]);

const TRYON_KEYWORDS = [
  'coba', 'cobain', 'pakai', 'pake', 'lihatkan', 'liatin', 'tunjukin',
  'tunjukkan', 'tampilkan', 'spill', 'review etalase', 'try on', 'tryon',
  'fitting', 'dipakai', 'dijajal', 'jajal'
];

const GENERAL_QA_KEYWORDS = [
  'harga', 'berapa', 'stok', 'stock', 'ready', 'ukuran', 'size', 'warna',
  'color', 'ongkir', 'promo', 'diskon', 'voucher', 'cod', 'kirim',
  'pengiriman', 'garansi', 'bpom', 'halal', 'aman', 'cocok', 'cara pakai',
  'kandungan', 'expired', 'exp', 'varian', 'variant', 'beli', 'checkout',
  'keranjang', 'order', 'flash sale', 'gratis ongkir'
];

function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function formatRupiah(value: number): string {
  return 'Rp' + value.toLocaleString('id-ID');
}

export class CommentPipelineService {
  private static instance: CommentPipelineService;
  private log: PipelineLogEntry[] = [];
  private dedupSeen = new Map<string, number>();
  private viewerHits = new Map<string, number[]>();
  private faqCache = new Map<string, string>();
  private stats: PipelineStats = this.freshStats();
  private seq = 0;

  private constructor() {}

  public static getInstance(): CommentPipelineService {
    if (!CommentPipelineService.instance) {
      CommentPipelineService.instance = new CommentPipelineService();
    }
    return CommentPipelineService.instance;
  }

  private freshStats(): PipelineStats {
    return {
      total: 0, accepted: 0, rejected: 0, faqCacheHits: 0, queuedForHost: 0,
      byRejectReason: {}, byIntent: {}
    };
  }

  /** Untuk test: kosongkan log/statistik/dedup/flood/FAQ cache. */
  public resetForTest(): void {
    this.log = [];
    this.dedupSeen.clear();
    this.viewerHits.clear();
    this.faqCache.clear();
    this.stats = this.freshStats();
  }

  private profanityList(): string[] {
    const extra = (process.env.COMMENT_PROFANITY_EXTRA || '')
      .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    return [...BASE_PROFANITY, ...extra];
  }

  /** Lapis 1 — kembalikan alasan penolakan, atau null bila lolos. */
  private layer1Reject(normalized: string, rawText: string, viewerKey: string, now: number): string | null {
    if (!normalized) return 'EMPTY';
    if (rawText.length > MAX_TEXT_LENGTH) return 'TOO_LONG';

    // Link / URL (termasuk domain tanpa skema dan shortlink umum)
    if (/(https?:\/\/|www\.)\S+/i.test(rawText)
      || /\b[a-z0-9-]+\.(com|net|org|id|co|io|me|ly|link|shop|store|xyz|top|click)\b(\/\S*)?/i.test(normalized)
      || /\b(bit\.ly|tinyurl|wa\.me|t\.me|linktr\.ee)\b/i.test(normalized)) {
      return 'LINK';
    }

    // Nomor WA / telepon Indonesia (08xx, +62, dengan spasi/strip/titik)
    const digitsOnly = rawText.replace(/[^\d+]/g, '');
    if (/(?:\+?62|0)8\d{7,12}/.test(digitsOnly)
      || /\bwa\b\s*[:.]?\s*\+?\d/i.test(normalized)
      || /whatsapp/i.test(normalized)) {
      return 'PHONE_OR_WA';
    }

    // Ajakan transaksi di luar platform
    if (/(transfer|tf)\s+(ke|aja|langsung|pribadi)/i.test(normalized)
      || /(di luar|luar)\s+(aplikasi|platform|tiktok|shopee)/i.test(normalized)
      || /(chat|dm|hubungi|kontak)\s+(saya|aku|admin|penjual)?\s*(di|ke|aja|langsung)/i.test(normalized)
      || /(jangan|gausah|gak usah|tidak usah)\s+(checkout|co|beli)\s+(di|lewat)\s+(sini|aplikasi|tiktok|shopee)/i.test(normalized)) {
      return 'OFF_PLATFORM_TRANSACTION';
    }

    // Kata kasar (word-boundary)
    for (const word of this.profanityList()) {
      if (new RegExp(`\\b${word}\\b`, 'i').test(normalized)) return 'PROFANITY';
    }

    // Emoji-only / simbol-only: tidak ada huruf/angka sama sekali
    if (!/[a-z0-9]/i.test(normalized)) return 'EMOJI_ONLY';

    // Sapaan kosong
    const stripped = normalized.replace(/[!?.…,]+$/g, '').trim();
    if (GREETING_ONLY.has(stripped)) return 'EMPTY_GREETING';

    // Dedup viewer + teks dalam 10 detik
    const dedupKey = `${viewerKey}::${normalized}`;
    const lastSeen = this.dedupSeen.get(dedupKey);
    if (lastSeen && now - lastSeen < DEDUP_WINDOW_MS) return 'DUPLICATE';
    this.dedupSeen.set(dedupKey, now);

    // Flooding per viewer
    const hits = (this.viewerHits.get(viewerKey) || []).filter(t => now - t < FLOOD_WINDOW_MS);
    hits.push(now);
    this.viewerHits.set(viewerKey, hits);
    if (hits.length > FLOOD_MAX_PER_WINDOW) return 'FLOODING';

    return null;
  }

  /** Lapis 2 — intent rule-based + ekstrak nomor etalase. */
  private classify(normalized: string): { intent: CommentIntent; etalaseNo: number | null } {
    const etalaseMatch = normalized.match(/(?:etalase|etalse|etalas|no\.?|nomor|#)\s*(\d{1,3})\b/);
    const etalaseNo = etalaseMatch ? parseInt(etalaseMatch[1], 10) : null;

    const hasTryon = TRYON_KEYWORDS.some(k => normalized.includes(k));
    if (hasTryon && (etalaseNo !== null || /coba|pakai|pake|lihatkan|liatin|tunjuk|tampil|spill|fitting|try/.test(normalized))) {
      return { intent: 'TRYON_VISUAL_REQUEST', etalaseNo };
    }
    if (etalaseNo !== null && !GENERAL_QA_KEYWORDS.some(k => normalized.includes(k))) {
      return { intent: 'TRYON_VISUAL_REQUEST', etalaseNo };
    }
    if (GENERAL_QA_KEYWORDS.some(k => normalized.includes(k)) || normalized.includes('?')) {
      return { intent: 'GENERAL_QA', etalaseNo };
    }
    return { intent: 'NOISE', etalaseNo };
  }

  private resolveProduct(etalaseNo: number | null, normalized: string) {
    const products = db.getAllProducts();
    if (etalaseNo !== null) {
      // Etalase N = urutan katalog (1-based), sama seperti demo etalase.
      return products[etalaseNo - 1] || null;
    }
    const byName = products.find(p =>
      normalized.includes(p.sku.toLowerCase())
      || p.name.toLowerCase().split(/[\s–-]+/).filter(w => w.length > 3)
        .some(w => normalized.includes(w) && ['serum', 'cream', 'micellar', 'sunscreen'].includes(w)));
    if (byName) return byName;
    // Tanpa penyebutan produk: produk yang sedang tampil di live.
    return db.getProductBySku(db.session.current_sku) || null;
  }

  /** FAQ cache 0-token dari katalog. Null = tidak bisa dijawab, antre host. */
  private faqAnswer(normalized: string, etalaseNo: number | null):
    { answer: string; faqIntent: string; sku: string } | null {
    let faqIntent: string | null = null;
    if (/harga|berapa|promo|diskon/.test(normalized)) faqIntent = 'PRICE';
    else if (/stok|stock|ready|habis/.test(normalized)) faqIntent = 'STOCK';
    else if (/ukuran|size|ml|gram|isi/.test(normalized)) faqIntent = 'SIZE';
    else if (/warna|color|shade|varian|variant/.test(normalized)) faqIntent = 'COLOR';
    if (!faqIntent) return null;

    const product = this.resolveProduct(etalaseNo, normalized);
    if (!product) return null; // etalase/produk tak dikenal — jangan mengarang

    const cacheKey = `${product.sku}::${faqIntent}`;
    const cached = this.faqCache.get(cacheKey);
    if (cached) return { answer: cached, faqIntent, sku: product.sku };

    let answer: string | null = null;
    if (faqIntent === 'PRICE') {
      const price = product.sale_price ?? product.base_price;
      answer = product.sale_price && product.sale_price < product.base_price
        ? `Kak, ${product.name} lagi promo ${formatRupiah(price)} dari harga normal ${formatRupiah(product.base_price)}. Langsung checkout di keranjang kuning ya kak!`
        : `Kak, harga ${product.name} ${formatRupiah(price)}. Langsung checkout di keranjang kuning ya kak!`;
    } else if (faqIntent === 'STOCK') {
      const inv = db.getInventory(product.sku);
      if (inv) {
        answer = inv.available_stock > 0
          ? `Stok ${product.name} masih ready ${inv.available_stock} pcs kak, buruan checkout sebelum kehabisan!`
          : `Maaf kak, stok ${product.name} lagi habis. Pantau terus live-nya ya, nanti di-restock.`;
      }
    } else if (faqIntent === 'SIZE' || faqIntent === 'COLOR') {
      const variants = db.getVariantsForProduct(product.id);
      if (variants.length > 0) {
        const names = variants.map(v => v.variant_name).join(', ');
        answer = faqIntent === 'SIZE'
          ? `Pilihan ukuran/varian ${product.name}: ${names}. Tinggal pilih di keranjang kuning ya kak!`
          : `Pilihan warna/varian ${product.name}: ${names}. Tinggal pilih di keranjang kuning ya kak!`;
      }
    }
    if (!answer) return null;
    this.faqCache.set(cacheKey, answer);
    return { answer, faqIntent, sku: product.sku };
  }

  /** Satu pintu masuk semua ingress komentar. */
  public ingestComment(input: IngestCommentInput): PipelineLogEntry {
    const now = Date.now();
    const rawText = String(input.text ?? '');
    const normalized = normalize(rawText);
    const viewerId = input.viewerId || input.viewerName || 'viewer';
    const viewerKey = `${String(input.platform || 'unknown').toLowerCase()}::${viewerId.toLowerCase()}`;

    const entry: PipelineLogEntry = {
      id: `cmt-${++this.seq}`,
      receivedAt: new Date(now).toISOString(),
      platform: String(input.platform || 'unknown'),
      source: input.source || 'unknown',
      viewerId,
      viewerName: input.viewerName || viewerId,
      sessionId: input.sessionId,
      text: rawText.slice(0, MAX_TEXT_LENGTH),
      verdict: 'ACCEPTED',
      rejectReason: null,
      intent: null,
      etalaseNo: null,
      faqCacheHit: false,
      faqIntent: null,
      productSku: null,
      answer: null,
      status: 'QUEUED_FOR_HOST'
    };

    this.stats.total++;
    const rejectReason = this.layer1Reject(normalized, rawText, viewerKey, now);
    if (rejectReason) {
      entry.verdict = 'REJECTED';
      entry.rejectReason = rejectReason;
      entry.status = 'REJECTED';
      this.stats.rejected++;
      this.stats.byRejectReason[rejectReason] = (this.stats.byRejectReason[rejectReason] || 0) + 1;
    } else {
      this.stats.accepted++;
      const { intent, etalaseNo } = this.classify(normalized);
      entry.intent = intent;
      entry.etalaseNo = etalaseNo;
      this.stats.byIntent[intent] = (this.stats.byIntent[intent] || 0) + 1;

      if (intent === 'TRYON_VISUAL_REQUEST') {
        const product = this.resolveProduct(etalaseNo, normalized);
        entry.productSku = product?.sku ?? null;
        entry.status = 'QUEUED_TRYON';
        entry.answer = product
          ? `Siap kak, etalase ${etalaseNo ?? ''} ${product.name} aku tampilkan ya!`.replace(/\s+/g, ' ')
          : null; // etalase tak dikenal: antre operator, jangan mengarang produk
        if (!product) this.stats.queuedForHost++;
      } else if (intent === 'GENERAL_QA') {
        const faq = this.faqAnswer(normalized, etalaseNo);
        if (faq) {
          entry.faqCacheHit = true;
          entry.faqIntent = faq.faqIntent;
          entry.productSku = faq.sku;
          entry.answer = faq.answer;
          entry.status = 'FAQ_ANSWERED';
          this.stats.faqCacheHits++;
        } else {
          entry.status = 'QUEUED_FOR_HOST';
          this.stats.queuedForHost++;
        }
      } else {
        entry.status = 'IGNORED_NOISE';
      }
    }

    this.log.unshift(entry);
    if (this.log.length > LOG_RING_SIZE) this.log.length = LOG_RING_SIZE;
    return entry;
  }

  public getLog(limit = 50): PipelineLogEntry[] {
    return this.log.slice(0, Math.max(1, Math.min(limit, LOG_RING_SIZE)));
  }

  public getStats(): PipelineStats {
    return JSON.parse(JSON.stringify(this.stats));
  }
}

export const commentPipelineService = CommentPipelineService.getInstance();
