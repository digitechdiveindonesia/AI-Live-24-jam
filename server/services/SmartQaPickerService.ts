import { db } from '../db';
import { conversationOrchestrator, OrchestrationResult } from './ConversationOrchestrator';
import { geminiCostProtection, geminiService } from './GeminiService';

export type QuotaFallbackMode = 'VIDEO_LOOP_ONLY' | 'RAG_CACHE_FALLBACK';

export interface IncomingLiveComment {
  author: string;
  handle?: string;
  text: string;
  platform?: 'TikTok' | 'Shopee' | 'YouTube' | 'Instagram' | 'Custom';
  receivedAt?: number;
}

export interface ScoredComment extends IncomingLiveComment {
  id: string;
  normalizedKey: string;
  category: 'HIGH_CONVERSION' | 'PRODUCT_TRUST' | 'GENERAL_INQUIRY' | 'LOW_PRIORITY';
  score: number;
  receivedAt: number;
}

export interface SmartQaConfig {
  enabled: boolean;
  cooldownSec: number;
  dedupWindowSec: number;
  quotaFallbackMode: QuotaFallbackMode;
}

export interface EnqueueResult {
  received: number;
  accepted: number;
  filteredSpam: number;
  filteredDuplicate: number;
  pendingCount: number;
  acceptedPreview: ScoredComment[];
}

export interface PickAnswerResult {
  answered: boolean;
  mode: 'GEMINI_FREE_TIER' | 'LOCAL_RAG_FALLBACK' | 'VIDEO_LOOP_ONLY' | 'COOLDOWN' | 'EMPTY_QUEUE';
  reason: string;
  winner?: ScoredComment;
  mergedDuplicates: number;
  reply?: string;
  orchestration?: OrchestrationResult;
  nextEligibleInSec: number;
}

const SPAM_PATTERNS = new Set([
  'p', 'pp', 'ppp', 'tes', 'test', 'cek', 'hadir', 'up', 'halo', 'hallo', 'hai', 'hi',
  'hello', 'wkwk', 'wkwkwk', 'haha', 'mantap', 'keren', 'ok', 'oke', 'sip', 'gas', 'first'
]);

const HIGH_CONVERSION_KEYWORDS = [
  'harga', 'berapa', 'diskon', 'promo', 'voucher', 'ongkir', 'cod', 'stok', 'stock',
  'ready', 'varian', 'ukuran', 'ml', 'keranjang', 'checkout', 'co', 'beli', 'order', 'murah', 'flash'
];

const PRODUCT_TRUST_KEYWORDS = [
  'bpom', 'halal', 'aman', 'sensitif', 'bumil', 'busui', 'jerawat', 'acne', 'flek',
  'kulit', 'kering', 'berminyak', 'cara pakai', 'pakai', 'tekstur', 'lengket', 'hasil', 'efek', 'kandungan', 'niacinamide', 'ceramide', 'spf'
];

const QUESTION_WORDS = ['?', 'apa', 'gimana', 'bagaimana', 'berapa', 'bisa', 'cocok', 'kapan', 'dimana', 'kenapa', 'boleh'];

/**
 * Smart Q&A Picker Service (100% Free-Tier Optimized)
 * - Filters spam, emojis, and repeated questions.
 * - Scores comments by buying intent so AI answers high-conversion questions first.
 * - Enforces cooldown (e.g., 1 answer every 20s) to preserve Gemini Free-Tier quota.
 * - Gracefully degrades to VIDEO_LOOP_ONLY (looping AI MP4) when daily free quota is reached.
 */
export class SmartQaPickerService {
  private static instance: SmartQaPickerService;

  private config: SmartQaConfig = {
    enabled: true,
    cooldownSec: 20,
    dedupWindowSec: 180,
    quotaFallbackMode: 'VIDEO_LOOP_ONLY'
  };

  private queue: ScoredComment[] = [];
  private recentlyAnswered: Map<string, number> = new Map();
  private lastAnsweredAt: number = 0;
  private simulatedQuotaExhausted: boolean = false;

  // Counters
  private totalReceived: number = 0;
  private totalFilteredSpam: number = 0;
  private totalFilteredDuplicate: number = 0;
  private totalAnswered: number = 0;
  private totalMergedDuplicates: number = 0;

  public static getInstance(): SmartQaPickerService {
    if (!SmartQaPickerService.instance) {
      SmartQaPickerService.instance = new SmartQaPickerService();
    }
    return SmartQaPickerService.instance;
  }

  public getConfig(): SmartQaConfig {
    return { ...this.config };
  }

  public updateConfig(partial: Partial<SmartQaConfig>): SmartQaConfig {
    if (typeof partial.enabled === 'boolean') this.config.enabled = partial.enabled;
    if (typeof partial.cooldownSec === 'number' && !Number.isNaN(partial.cooldownSec)) {
      this.config.cooldownSec = Math.min(Math.max(Math.round(partial.cooldownSec), 5), 120);
    }
    if (typeof partial.dedupWindowSec === 'number' && !Number.isNaN(partial.dedupWindowSec)) {
      this.config.dedupWindowSec = Math.min(Math.max(Math.round(partial.dedupWindowSec), 30), 600);
    }
    if (partial.quotaFallbackMode === 'VIDEO_LOOP_ONLY' || partial.quotaFallbackMode === 'RAG_CACHE_FALLBACK') {
      this.config.quotaFallbackMode = partial.quotaFallbackMode;
    }
    return this.getConfig();
  }

  public setSimulatedQuotaExhausted(exhausted: boolean): void {
    this.simulatedQuotaExhausted = Boolean(exhausted);
  }

  public isQuotaExhausted(): boolean {
    return this.simulatedQuotaExhausted || geminiCostProtection.isFreeTierLimitReached();
  }

  private normalizeQuestionKey(text: string): string {
    const clean = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\b(kak|kakak|min|sis|gan|bang|dong|nih|ya|yah|sih|nya|gak|ga|nggak|enggak|kah|buat|untuk)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // Canonical buckets so "harga berapa kak" and "berapa harganya" merge cleanly
    if (clean.includes('harga') || (clean.includes('berapa') && !clean.includes('ml') && !clean.includes('hari'))) {
      return 'bucket:price';
    }
    if (clean.includes('stok') || clean.includes('stock') || clean.includes('ready')) {
      return 'bucket:stock';
    }
    if (clean.includes('bpom') || clean.includes('halal')) {
      return 'bucket:bpom';
    }
    if (clean.includes('sensitif') || clean.includes('bumil') || clean.includes('busui')) {
      return 'bucket:safety_skin';
    }
    if (clean.includes('cara pakai') || clean.includes('pakai')) {
      return 'bucket:usage';
    }
    return clean.slice(0, 64);
  }

  private isSpam(text: string): boolean {
    const alphaNum = text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
    if (alphaNum.length < 4) return true;
    if (SPAM_PATTERNS.has(alphaNum)) return true;
    // Repeated single character like "aaaaaa"
    if (/^(.)\1+$/.test(alphaNum)) return true;
    return false;
  }

  private scoreComment(text: string): { score: number; category: ScoredComment['category'] } {
    const lower = text.toLowerCase();
    if (HIGH_CONVERSION_KEYWORDS.some(k => lower.includes(k))) {
      return { score: 100, category: 'HIGH_CONVERSION' };
    }
    if (PRODUCT_TRUST_KEYWORDS.some(k => lower.includes(k))) {
      return { score: 75, category: 'PRODUCT_TRUST' };
    }
    if (QUESTION_WORDS.some(k => lower.includes(k))) {
      return { score: 40, category: 'GENERAL_INQUIRY' };
    }
    return { score: 15, category: 'LOW_PRIORITY' };
  }

  private pruneRecentlyAnswered(now: number): void {
    const windowMs = this.config.dedupWindowSec * 1000;
    for (const [key, ts] of this.recentlyAnswered.entries()) {
      if (now - ts > windowMs) {
        this.recentlyAnswered.delete(key);
      }
    }
  }

  public enqueueComments(comments: IncomingLiveComment[]): EnqueueResult {
    const now = Date.now();
    this.pruneRecentlyAnswered(now);

    let accepted = 0;
    let filteredSpam = 0;
    let filteredDuplicate = 0;
    const acceptedPreview: ScoredComment[] = [];

    for (const raw of comments) {
      const text = (raw?.text || '').trim();
      this.totalReceived++;

      if (!text || this.isSpam(text)) {
        filteredSpam++;
        this.totalFilteredSpam++;
        continue;
      }

      const normalizedKey = this.normalizeQuestionKey(text);
      if (!normalizedKey) {
        filteredSpam++;
        this.totalFilteredSpam++;
        continue;
      }

      if (this.recentlyAnswered.has(normalizedKey)) {
        filteredDuplicate++;
        this.totalFilteredDuplicate++;
        continue;
      }

      const { score, category } = this.scoreComment(text);
      const item: ScoredComment = {
        id: `qa-${now}-${Math.random().toString(36).slice(2, 7)}`,
        author: (raw.author || 'Viewer').trim() || 'Viewer',
        handle: raw.handle || `@${(raw.author || 'viewer').toLowerCase().replace(/\s+/g, '')}`,
        text,
        platform: raw.platform || 'TikTok',
        normalizedKey,
        category,
        score,
        receivedAt: raw.receivedAt || now
      };

      this.queue.push(item);
      accepted++;
      acceptedPreview.push(item);
    }

    // Keep highest-priority items bounded to 50
    this.queue.sort((a, b) => b.score - a.score || a.receivedAt - b.receivedAt);
    if (this.queue.length > 50) {
      this.queue = this.queue.slice(0, 50);
    }

    return {
      received: comments.length,
      accepted,
      filteredSpam,
      filteredDuplicate,
      pendingCount: this.queue.length,
      acceptedPreview
    };
  }

  public async pickBestAndAnswer(options?: { sku?: string; force?: boolean; apiKeyOverride?: string }): Promise<PickAnswerResult> {
    const now = Date.now();
    this.pruneRecentlyAnswered(now);

    const quotaExhausted = this.isQuotaExhausted();
    if (quotaExhausted && this.config.quotaFallbackMode === 'VIDEO_LOOP_ONLY') {
      return {
        answered: false,
        mode: 'VIDEO_LOOP_ONLY',
        reason: 'Limit gratis harian Gemini tercapai — otomatis lanjut looping video MP4 AI host (Rp0, tanpa error).',
        mergedDuplicates: 0,
        nextEligibleInSec: this.config.cooldownSec
      };
    }

    const elapsedSec = Math.floor((now - this.lastAnsweredAt) / 1000);
    if (!options?.force && this.lastAnsweredAt > 0 && elapsedSec < this.config.cooldownSec) {
      return {
        answered: false,
        mode: 'COOLDOWN',
        reason: `Cooldown aktif (${this.config.cooldownSec - elapsedSec} detik lagi) untuk menghemat kuota gratis.`,
        mergedDuplicates: 0,
        nextEligibleInSec: this.config.cooldownSec - elapsedSec
      };
    }

    if (this.queue.length === 0) {
      return {
        answered: false,
        mode: 'EMPTY_QUEUE',
        reason: 'Belum ada pertanyaan berkualitas di antrean. Lanjut menjual di selling loop.',
        mergedDuplicates: 0,
        nextEligibleInSec: 0
      };
    }

    // Re-sort by priority score desc, then oldest first
    this.queue.sort((a, b) => b.score - a.score || a.receivedAt - b.receivedAt);
    const winner = this.queue.shift()!;

    // Merge & remove pending duplicates sharing the same normalized bucket
    const beforeLen = this.queue.length;
    this.queue = this.queue.filter(item => item.normalizedKey !== winner.normalizedKey);
    const mergedDuplicates = beforeLen - this.queue.length;
    this.totalMergedDuplicates += mergedDuplicates;

    // Record dedup lock
    this.recentlyAnswered.set(winner.normalizedKey, now);
    this.lastAnsweredAt = now;
    this.totalAnswered++;

    const orchestration = await conversationOrchestrator.handleCustomerMessage(
      db.session.id,
      {
        text: winner.text,
        author: winner.author,
        handle: winner.handle || '@viewer',
        customerId: `cust-${(winner.handle || winner.author).replace('@', '').toLowerCase()}`,
        platform: (winner.platform === 'Shopee' ? 'Shopee' : 'TikTok'),
        sku: options?.sku || db.session.current_sku || 'SKU-001',
        skipTtsDelay: true,
        apiKeyOverride: options?.apiKeyOverride
      }
    );

    const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim() || options?.apiKeyOverride?.trim());
    const mode = (geminiService.lastCallSource === 'GEMINI_LIVE' || (hasGeminiKey && !quotaExhausted))
      ? 'GEMINI_FREE_TIER'
      : 'LOCAL_RAG_FALLBACK';

    return {
      answered: true,
      mode,
      reason: mergedDuplicates > 0
        ? `Dipilih skor tertinggi (${winner.score}) & menggabungkan ${mergedDuplicates} pertanyaan serupa.`
        : `Dipilih skor tertinggi (${winner.score} — ${winner.category}).`,
      winner,
      mergedDuplicates,
      reply: orchestration.generatedResponse,
      orchestration,
      nextEligibleInSec: this.config.cooldownSec
    };
  }

  public simulateBurst(): EnqueueResult {
    const sampleComments: IncomingLiveComment[] = [
      { author: 'User123', text: 'p', platform: 'TikTok' },
      { author: 'Ani', text: '🔥🔥🔥', platform: 'TikTok' },
      { author: 'Budi', text: 'tes', platform: 'Shopee' },
      { author: 'Kak Rina', text: 'Harganya berapa kak untuk Serum X? Lagi promo gak?', platform: 'TikTok' },
      { author: 'Dewi', text: 'Kak berapa harganya serumnya?', platform: 'Shopee' },
      { author: 'Siti', text: 'Aman buat kulit sensitif dan bumil gak kak?', platform: 'TikTok' },
      { author: 'Nadia', text: 'Stok masih ready kak?', platform: 'Shopee' },
      { author: 'Rizky', text: 'halo kak', platform: 'TikTok' }
    ];
    return this.enqueueComments(sampleComments);
  }

  public getStatus() {
    const now = Date.now();
    this.pruneRecentlyAnswered(now);
    const costStats = geminiCostProtection.getStats();
    const quotaExhausted = this.isQuotaExhausted();
    const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY);

    let activeAiMode: 'GEMINI_FREE_TIER' | 'VIDEO_LOOP_ONLY' | 'LOCAL_RAG_FALLBACK';
    if (quotaExhausted && this.config.quotaFallbackMode === 'VIDEO_LOOP_ONLY') {
      activeAiMode = 'VIDEO_LOOP_ONLY';
    } else if (hasGeminiKey && !quotaExhausted) {
      activeAiMode = 'GEMINI_FREE_TIER';
    } else {
      activeAiMode = 'LOCAL_RAG_FALLBACK';
    }

    const elapsedSec = this.lastAnsweredAt > 0 ? Math.floor((now - this.lastAnsweredAt) / 1000) : this.config.cooldownSec;
    const nextEligibleInSec = Math.max(0, this.config.cooldownSec - elapsedSec);

    return {
      config: this.getConfig(),
      activeAiMode,
      pendingCount: this.queue.length,
      pendingTop: this.queue.slice(0, 6),
      nextEligibleInSec,
      stats: {
        totalReceived: this.totalReceived,
        totalFilteredSpam: this.totalFilteredSpam,
        totalFilteredDuplicate: this.totalFilteredDuplicate,
        totalAnswered: this.totalAnswered,
        totalMergedDuplicates: this.totalMergedDuplicates
      },
      geminiQuota: {
        configured: hasGeminiKey,
        callsToday: costStats.callsToday,
        dailyBudget: geminiCostProtection.dailyBudget,
        callsInCurrentMinute: costStats.callsInCurrentMinute,
        maxCallsPerMinute: costStats.maxCallsPerMinute,
        freeTierLimitReached: quotaExhausted,
        simulatedExhausted: this.simulatedQuotaExhausted,
        cachedResponseHits: costStats.cachedResponseHits
      }
    };
  }

  public reset(): void {
    this.queue = [];
    this.recentlyAnswered.clear();
    this.lastAnsweredAt = 0;
    this.simulatedQuotaExhausted = false;
    this.totalReceived = 0;
    this.totalFilteredSpam = 0;
    this.totalFilteredDuplicate = 0;
    this.totalAnswered = 0;
    this.totalMergedDuplicates = 0;
    this.config = {
      enabled: true,
      cooldownSec: 20,
      dedupWindowSec: 180,
      quotaFallbackMode: 'VIDEO_LOOP_ONLY'
    };
  }
}

export const smartQaPickerService = SmartQaPickerService.getInstance();
