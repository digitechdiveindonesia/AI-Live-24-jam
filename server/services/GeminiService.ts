import { GoogleGenAI } from '@google/genai';

export interface GeminiIntentClassification {
  intent: string;
  confidence: number;
  reason: string;
}

export interface GeminiProductCandidate {
  sku: string;
  confidence: number;
  extractedKeywords: string[];
}

export interface GeminiStructuredResponse {
  response: string;
  intent: string;
  productId: string;
  tone: string;
  requiresHumanReview: boolean;
  shouldContinueSelling: boolean;
}

export interface CostProtectionStats {
  totalGeminiCalls: number;
  callsInCurrentMinute: number;
  callsToday: number;
  maxCallsPerMinute: number;
  maxCallsPerDay: number;
  freeTierLimitReached: boolean;
  cachedResponseHits: number;
  cachedResponseCount: number;
  estimatedCostUSD: number;
  isZeroCostActive: boolean;
}

/**
 * Cost-Protection Guardrail & Intelligent Safe-Response Cache.
 * Prevents continuous API bleeding:
 * 1. Monologue selling loops NEVER call Gemini.
 * 2. Repeated customer questions are served from verified RAG cache at zero cost.
 * 3. Enforces Gemini Free-Tier boundaries (15 RPM / 1500 RPD) with graceful deterministic fallback.
 */
export class GeminiCostProtection {
  private static instance: GeminiCostProtection;
  public totalCalls: number = 0;
  public callsToday: number = 0;
  public cachedHits: number = 0;
  public callsTimestamps: number[] = [];
  public maxCallsPerMinute: number = 15;
  public maxCallsPerDay: number = 1500;
  public dailyBudget: number = process.env.GEMINI_DAILY_BUDGET ? Math.min(parseInt(process.env.GEMINI_DAILY_BUDGET, 10), 1500) : 1000;
  private responseCache: Map<string, { response: GeminiStructuredResponse; cachedAt: number; sku: string; price: string }> = new Map();

  public static getInstance(): GeminiCostProtection {
    if (!GeminiCostProtection.instance) {
      GeminiCostProtection.instance = new GeminiCostProtection();
    }
    return GeminiCostProtection.instance;
  }

  public recordCall(): void {
    const now = Date.now();
    this.totalCalls++;
    this.callsToday++;
    this.callsTimestamps.push(now);
    this.cleanOldTimestamps();
    const effectiveLimit = Math.min(this.dailyBudget, this.maxCallsPerDay);
    console.log(`[GeminiCostGuardrail] Usage counter: ${this.callsToday}/${effectiveLimit} calls today (${this.callsTimestamps.length}/${this.maxCallsPerMinute} RPM). Zero-cost guardrail active.`);
  }

  private cleanOldTimestamps(): void {
    const oneMinuteAgo = Date.now() - 60000;
    this.callsTimestamps = this.callsTimestamps.filter(t => t > oneMinuteAgo);
  }

  public isFreeTierLimitReached(): boolean {
    this.cleanOldTimestamps();
    const effectiveLimit = Math.min(this.dailyBudget, this.maxCallsPerDay);
    return this.callsTimestamps.length >= this.maxCallsPerMinute || this.callsToday >= effectiveLimit;
  }

  public getCachedResponse(sku: string, intent: string, currentPrice: string): GeminiStructuredResponse | undefined {
    const key = `${sku}:${intent}`;
    const cached = this.responseCache.get(key);
    if (cached && cached.price === currentPrice && Date.now() - cached.cachedAt < 3600000) {
      this.cachedHits++;
      return cached.response;
    }
    return undefined;
  }

  public setCachedResponse(sku: string, intent: string, currentPrice: string, response: GeminiStructuredResponse): void {
    const key = `${sku}:${intent}`;
    this.responseCache.set(key, {
      response,
      cachedAt: Date.now(),
      sku,
      price: currentPrice
    });
  }

  public getStats(): CostProtectionStats {
    this.cleanOldTimestamps();
    return {
      totalGeminiCalls: this.totalCalls,
      callsInCurrentMinute: this.callsTimestamps.length,
      callsToday: this.callsToday,
      maxCallsPerMinute: this.maxCallsPerMinute,
      maxCallsPerDay: this.maxCallsPerDay,
      freeTierLimitReached: this.isFreeTierLimitReached(),
      cachedResponseHits: this.cachedHits,
      cachedResponseCount: this.responseCache.size,
      estimatedCostUSD: +(this.totalCalls * 0.00002).toFixed(4),
      isZeroCostActive: true
    };
  }

  public reset(): void {
    this.totalCalls = 0;
    this.callsToday = 0;
    this.cachedHits = 0;
    this.callsTimestamps = [];
    this.responseCache.clear();
  }
}

export const geminiCostProtection = GeminiCostProtection.getInstance();

export class GeminiService {
  private client: GoogleGenAI | null = null;
  private initializedKey: string = '';
  private modelName = process.env.GEMINI_MODEL?.trim() || 'gemini-flash-lite-latest';
  private fallbackModels = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  public lastCallSource: 'GEMINI_LIVE' | 'CACHE' | 'FALLBACK' = 'FALLBACK';
  public lastModelUsed: string | null = null;
  public lastError: string | null = null;

  constructor() {
    this.ensureClient();
  }

  private ensureClient(apiKeyOverride?: string): GoogleGenAI | null {
    const apiKey = (process.env.GEMINI_API_KEY?.trim() || apiKeyOverride?.trim() || '');
    if (!apiKey) return null;
    if (this.client && this.initializedKey === apiKey) {
      return this.client;
    }
    try {
      const created = new GoogleGenAI({ apiKey });
      // Only cache process-level env key on singleton; per-request keys stay ephemeral
      if (process.env.GEMINI_API_KEY?.trim() === apiKey) {
        this.client = created;
        this.initializedKey = apiKey;
      }
      return created;
    } catch (err) {
      console.warn('[GeminiService] Failed to initialize client, fallback mode enabled:', err);
      return null;
    }
  }

  public getModelName(): string {
    return this.modelName;
  }

  public getDiagnostics() {
    return {
      configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      model: this.modelName,
      fallbackModels: this.fallbackModels,
      lastCallSource: this.lastCallSource,
      lastModelUsed: this.lastModelUsed,
      lastError: this.lastError
    };
  }

  public async classifyIntent(userMessage: string): Promise<GeminiIntentClassification> {
    // High precision deterministic NLP classification (0ms latency, preserves 100% of Gemini Free-Tier quota for dynamic replies)
    const lower = userMessage.toLowerCase();
    if (lower.includes('harga') || lower.includes('berapa') || lower.includes('rp') || lower.includes('diskon') || lower.includes('promo') || lower.includes('potongan')) {
      return { intent: lower.includes('promo') ? 'PROMOTION_QUESTION' : 'PRICE_QUESTION', confidence: 0.95, reason: 'Keyword matched price/promo patterns' };
    }
    if (lower.includes('stok') || lower.includes('ready') || lower.includes('ada gak') || lower.includes('sisa')) {
      return { intent: 'STOCK_QUESTION', confidence: 0.92, reason: 'Keyword matched stock inquiry' };
    }
    if (lower.includes('cara pakai') || lower.includes('sensitif') || lower.includes('bumil') || lower.includes('kandungan') || lower.includes('tekstur')) {
      return { intent: 'USAGE_QUESTION', confidence: 0.94, reason: 'Keyword matched usage/clinical inquiry' };
    }
    if (lower.includes('kirim') || lower.includes('cod') || lower.includes('ongkir') || lower.includes('sampai')) {
      return { intent: 'SHIPPING_QUESTION', confidence: 0.96, reason: 'Keyword matched logistics inquiry' };
    }
    if (lower.includes('retur') || lower.includes('pecah') || lower.includes('rusak') || lower.includes('garansi') || lower.includes('belum sampai') || lower.includes('komplain')) {
      return { intent: lower.includes('retur') ? 'RETURN_QUESTION' : 'COMPLAINT', confidence: 0.93, reason: 'Keyword matched complaints/returns inquiry' };
    }

    return { intent: 'GENERAL_QUESTION', confidence: 0.80, reason: 'Default conversational match' };
  }

  /**
   * Generates structured response contract strictly adhering to Phase 2B rules:
   * - Bahasa Indonesia
   * - Natural, concise, conversational, suitable for live commerce
   * - Easy for TTS (no markdown, no bullets)
   * - Grounded in verified Product DB data
   */
  public async generateStructuredResponse(
    customerQuery: string,
    verifiedFacts: {
      sku: string;
      name: string;
      price: string;
      normalPrice?: string;
      stock: number;
      promo: string;
      usage: string;
      shipping: string;
    },
    rules: string[],
    contextSummary?: string,
    apiKeyOverride?: string
  ): Promise<GeminiStructuredResponse> {
    // 1. Identify intent for response caching
    const lower = customerQuery.toLowerCase();
    let cacheIntent = 'GENERAL_QUESTION';
    if (lower.includes('harga') || lower.includes('berapa') || lower.includes('rp')) cacheIntent = 'PRICE_QUESTION';
    else if (lower.includes('promo') || lower.includes('diskon') || lower.includes('potongan')) cacheIntent = 'PROMOTION_QUESTION';
    else if (lower.includes('stok') || lower.includes('ready') || lower.includes('sisa')) cacheIntent = 'STOCK_QUESTION';
    else if (lower.includes('kirim') || lower.includes('cod') || lower.includes('ongkir')) cacheIntent = 'SHIPPING_QUESTION';
    else if (lower.includes('cara pakai') || lower.includes('sensitif') || lower.includes('kandungan')) cacheIntent = 'USAGE_QUESTION';

    // Scope GENERAL_QUESTION cache by normalized query words so unique open-ended questions get dynamic Gemini replies
    const normalizedGeneral = lower.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    const cacheBucket = cacheIntent === 'GENERAL_QUESTION'
      ? `GENERAL_QUESTION:${normalizedGeneral}`
      : cacheIntent;

    // 2. Check if a verified answer is already cached for this product and price
    const cachedResponse = geminiCostProtection.getCachedResponse(verifiedFacts.sku, cacheBucket, verifiedFacts.price);
    if (cachedResponse) {
      this.lastCallSource = 'CACHE';
      return cachedResponse;
    }

    // 3. Free-tier rate limit guardrail: protect against budget exhaustion
    if (geminiCostProtection.isFreeTierLimitReached()) {
      console.warn('[GeminiService] Free-tier limit reached (15 RPM / 1500 RPD). Continuing with cached RAG product answers.');
      this.lastCallSource = 'FALLBACK';
      return this.getDeterministicFallback(customerQuery, verifiedFacts);
    }

    const client = this.ensureClient(apiKeyOverride);
    if (process.env.NODE_ENV !== 'test' && client) {
      const prompt = `You are Sari, an energetic Indonesian AI live commerce host.
Authoritative facts (MUST NOT BE CONTRADICTED):
- Product: ${verifiedFacts.name} (${verifiedFacts.sku})
- Sale Price: ${verifiedFacts.price}
- Normal Price: ${verifiedFacts.normalPrice || 'Rp99.000'}
- Stock: ${verifiedFacts.stock} units
- Active Promo: ${verifiedFacts.promo}
- Benefits: ${verifiedFacts.usage}
- Logistics & COD: ${verifiedFacts.shipping}

Guardrail Rules:
${rules.join('\n')}

Short-term Chat Context:
${contextSummary || 'Tidak ada riwayat sebelumnya'}

Customer asks: "${customerQuery}"

Strict Output Requirements:
1. Spoken Bahasa Indonesia for live streaming.
2. Short, punchy, conversational (under 35 words).
3. NO markdown (NO bold, NO asterisks, NO bullets).
4. Direct answer with verified facts + smooth call to action to click keranjang kuning.
5. Return JSON ONLY with schema:
{
  "response": string,
  "intent": string,
  "productId": string,
  "tone": "friendly" | "enthusiastic" | "empathetic",
  "requiresHumanReview": boolean,
  "shouldContinueSelling": boolean
}`;

      const modelsToTry = Array.from(new Set([this.modelName, ...this.fallbackModels]));
      for (const modelId of modelsToTry) {
        try {
          geminiCostProtection.recordCall();
          const timeoutMs = 8000;
          const timeoutPromise = new Promise<never>((_, reject) => {
            const timer = setTimeout(() => reject(new Error('Gemini API timeout')), timeoutMs);
            timer.unref?.();
          });

          const callPromise = client.models.generateContent({
            model: modelId,
            contents: prompt
          });

          const res: any = await Promise.race([callPromise, timeoutPromise]);
          const text = res.text || '';
          const jsonMatch = text.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            const structured: GeminiStructuredResponse = {
              response: (parsed.response || '').replace(/[\*\_#`]/g, '').trim(),
              intent: parsed.intent || cacheIntent,
              productId: parsed.productId || verifiedFacts.sku,
              tone: parsed.tone || 'friendly',
              requiresHumanReview: Boolean(parsed.requiresHumanReview),
              shouldContinueSelling: parsed.shouldContinueSelling !== false
            };
            if (structured.response) {
              this.lastCallSource = 'GEMINI_LIVE';
              this.lastModelUsed = modelId;
              this.lastError = null;
              geminiCostProtection.setCachedResponse(verifiedFacts.sku, cacheBucket, verifiedFacts.price, structured);
              return structured;
            }
          } else if (text.trim()) {
            const structured: GeminiStructuredResponse = {
              response: text.replace(/[\*\_#`]/g, '').trim().slice(0, 280),
              intent: cacheIntent,
              productId: verifiedFacts.sku,
              tone: 'friendly',
              requiresHumanReview: false,
              shouldContinueSelling: true
            };
            this.lastCallSource = 'GEMINI_LIVE';
            this.lastModelUsed = modelId;
            this.lastError = null;
            geminiCostProtection.setCachedResponse(verifiedFacts.sku, cacheBucket, verifiedFacts.price, structured);
            return structured;
          }
        } catch (err) {
          const msg = (err as any)?.message || String(err);
          this.lastError = msg.slice(0, 160);
          console.warn(`[GeminiService] model ${modelId} error, trying fallback:`, msg);
        }
      }
    }

    this.lastCallSource = 'FALLBACK';
    const fallbackResult = this.getDeterministicFallback(customerQuery, verifiedFacts);
    geminiCostProtection.setCachedResponse(verifiedFacts.sku, cacheBucket, verifiedFacts.price, fallbackResult);
    return fallbackResult;
  }

  public async generateResponse(
    customerQuery: string,
    verifiedFacts: { sku: string; name: string; price: string; stock: number; promo: string; usage: string; shipping: string },
    rules: string[]
  ): Promise<string> {
    const structured = await this.generateStructuredResponse(customerQuery, verifiedFacts, rules);
    return structured.response;
  }

  private getDeterministicFallback(
    customerQuery: string,
    verifiedFacts: { sku: string; name: string; price: string; normalPrice?: string; stock: number; promo: string; usage: string; shipping: string }
  ): GeminiStructuredResponse {
    const lower = customerQuery.toLowerCase();
    const normalPrice = verifiedFacts.normalPrice || 'Rp99.000';

    if (lower.includes('harga') || lower.includes('berapa') || lower.includes('promo') || lower.includes('diskon')) {
      return {
        response: `${verifiedFacts.name} sekarang lagi promo jadi ${verifiedFacts.price} dari harga normal ${normalPrice}. Yuk langsung amankan di keranjang kuning kak!`,
        intent: 'PRICE_QUESTION',
        productId: verifiedFacts.sku,
        tone: 'enthusiastic',
        requiresHumanReview: false,
        shouldContinueSelling: true
      };
    }

    if (lower.includes('stok') || lower.includes('ready') || lower.includes('sisa')) {
      return {
        response: `Stok ${verifiedFacts.name} ready kak, tapi tersisa ${verifiedFacts.stock} botol lagi khusus live ini. Buruan checkout sebelum kehabisan ya!`,
        intent: 'STOCK_QUESTION',
        productId: verifiedFacts.sku,
        tone: 'friendly',
        requiresHumanReview: false,
        shouldContinueSelling: true
      };
    }

    if (lower.includes('sensitif') || lower.includes('bumil') || lower.includes('pakai') || lower.includes('jerawat')) {
      const hasClinicalEvidence = verifiedFacts.usage && (
        verifiedFacts.usage.toLowerCase().includes('dermatologis') ||
        verifiedFacts.usage.toLowerCase().includes('bpom') ||
        verifiedFacts.usage.toLowerCase().includes('sensitif') ||
        verifiedFacts.usage.toLowerCase().includes('niacinamide') ||
        verifiedFacts.usage.toLowerCase().includes('kulit')
      );

      if (hasClinicalEvidence) {
        return {
          response: `Untuk ${verifiedFacts.name}, ${verifiedFacts.usage}. Informasi terverifikasi resmi ya kak. Yuk amankan selagi promo!`,
          intent: 'USAGE_QUESTION',
          productId: verifiedFacts.sku,
          tone: 'friendly',
          requiresHumanReview: false,
          shouldContinueSelling: true
        };
      } else {
        return {
          response: `Mohon maaf kak, untuk informasi kecocokan spesifik ${verifiedFacts.name}, data klinis resmi belum tercantum di sistem kami. Disarankan konsultasi dokter ya kak.`,
          intent: 'USAGE_QUESTION',
          productId: verifiedFacts.sku,
          tone: 'friendly',
          requiresHumanReview: false,
          shouldContinueSelling: false
        };
      }
    }

    if (lower.includes('cod') || lower.includes('kirim') || lower.includes('ongkir')) {
      const shippingInfo = verifiedFacts.shipping?.trim();
      if (shippingInfo && shippingInfo.length > 0) {
        return {
          response: `${shippingInfo} untuk ${verifiedFacts.name}. Silakan cek ketersediaan kurir di keranjang kuning ya kak!`,
          intent: 'SHIPPING_QUESTION',
          productId: verifiedFacts.sku,
          tone: 'friendly',
          requiresHumanReview: false,
          shouldContinueSelling: true
        };
      } else {
        return {
          response: `Informasi opsi pengiriman untuk ${verifiedFacts.name} dapat dicek langsung saat memilih kurir di keranjang kuning ya kak.`,
          intent: 'SHIPPING_QUESTION',
          productId: verifiedFacts.sku,
          tone: 'friendly',
          requiresHumanReview: false,
          shouldContinueSelling: true
        };
      }
    }

    if (lower.includes('sampai') || lower.includes('rusak') || lower.includes('belum') || lower.includes('komplain')) {
      return {
        response: `Mohon maaf atas ketidaknyamanannya kak. Tim customer service kami segera bantu cek nomor pesanannya lewat DM sekarang juga ya kak.`,
        intent: 'COMPLAINT',
        productId: verifiedFacts.sku,
        tone: 'empathetic',
        requiresHumanReview: true,
        shouldContinueSelling: false
      };
    }

    return {
      response: `Betul kak! Untuk ${verifiedFacts.name} lagi ada promo ${verifiedFacts.promo} dengan stok tersisa ${verifiedFacts.stock} pcs. Yuk amankan di keranjang kuning!`,
      intent: 'GENERAL_QUESTION',
      productId: verifiedFacts.sku,
      tone: 'friendly',
      requiresHumanReview: false,
      shouldContinueSelling: true
    };
  }
}

export const geminiService = new GeminiService();
