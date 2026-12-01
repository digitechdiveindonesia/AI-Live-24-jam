import { db } from '../db';
import { productVerificationService } from './ProductService';
import { hostStateMachineService, HostState } from './HostStateMachineService';
import { voiceOrchestrator, VoicePlaybackResult } from './VoiceOrchestrator';
import { speechScriptService } from './SpeechScriptService';
import { ttsCacheManager } from './TTSProvider';
import { geminiCostProtection } from './GeminiService';
import { liveSessionOrchestrator } from './LiveSessionOrchestrator';
import { eventService } from './EventService';
import { liveSessionWatchdog } from './LiveSessionWatchdog';
import { OrchestrationResult } from './ConversationOrchestrator';

export type SellingLoopStep = 'HOOK' | 'PROBLEM' | 'SOLUTION' | 'DEMO' | 'PROMO' | 'CTA';

export interface SellingStepExecution {
  sku: string;
  productName: string;
  stepName: SellingLoopStep;
  variationIndex: number;
  spokenText: string;
  voiceResult: VoicePlaybackResult;
  isCachedScript: boolean;
  isCachedAudio: boolean;
  segmentDurationSec: number;
  nextStep: SellingLoopStep;
  nextSku: string;
}

export interface SellingLoopStatus {
  status: 'RUNNING' | 'PAUSED' | 'STOPPED';
  currentSku: string;
  currentProductName: string;
  currentStep: SellingLoopStep;
  stepIndex: number;
  cycleIndex: number;
  productRotationCount: number;
  productRotationCatalog: string[];
  approxSegmentDurationSec: number;
  isZeroCostActive: boolean;
  scriptCacheStats: {
    cachedVariations: number;
  };
  ttsCacheStats: {
    totalCached: number;
    hits: number;
    misses: number;
    hitRate: number;
  };
  costStats: {
    geminiCalls: number;
    cachedResponseHits: number;
    freeTierLimitReached: boolean;
    estimatedCostUSD: number;
  };
}

export class ZeroCostSellingLoopService {
  private static instance: ZeroCostSellingLoopService;

  private isRunning: boolean = false;
  private isPaused: boolean = false;
  private loopTimer: NodeJS.Timeout | null = null;

  private productCatalog: string[] = ['SKU-001', 'SKU-002', 'SKU-003'];
  private currentCatalogIndex: number = 0;
  private currentStepIndex: number = 0;
  private cycleCount: number = 0;
  private rotationCount: number = 0;

  private readonly steps: SellingLoopStep[] = ['HOOK', 'PROBLEM', 'SOLUTION', 'DEMO', 'PROMO', 'CTA'];

  // Host state mapping per selling step
  private readonly hostStateMap: Record<SellingLoopStep, HostState> = {
    HOOK: 'INTRO',
    PROBLEM: 'INTRO',
    SOLUTION: 'PRODUCT_INTRO',
    DEMO: 'BENEFITS',
    PROMO: 'PROMO',
    CTA: 'CTA'
  };

  public static getInstance(): ZeroCostSellingLoopService {
    if (!ZeroCostSellingLoopService.instance) {
      ZeroCostSellingLoopService.instance = new ZeroCostSellingLoopService();
    }
    return ZeroCostSellingLoopService.instance;
  }

  constructor() {
    this.refreshCatalog();
  }

  /**
   * Refreshes active product SKUs from authoritative Product DB.
   */
  public refreshCatalog(): void {
    const prods = db.products.filter(p => p.status === 'ACTIVE');
    if (prods.length > 0) {
      this.productCatalog = prods.map(p => p.sku);
    }
  }

  public getCatalog(): string[] {
    return [...this.productCatalog];
  }

  public getCurrentSku(): string {
    return this.productCatalog[this.currentCatalogIndex] || db.session.current_sku || 'SKU-001';
  }

  public getCurrentStep(): SellingLoopStep {
    return this.steps[this.currentStepIndex];
  }

  /**
   * Starts the continuous zero-cost selling loop.
   */
  public async startLoop(options?: { intervalMs?: number; skipDelay?: boolean }): Promise<void> {
    if (this.isRunning && !this.isPaused) return;

    this.isRunning = true;
    this.isPaused = false;
    db.session.is_ai_host_on = true;
    db.session.is_paused = false;

    eventService.emit('SELLING_LOOP_STARTED', {
      sku: this.getCurrentSku(),
      step: this.getCurrentStep(),
      timestamp: new Date().toISOString()
    });

    // If interval provided and in live browser environment, run recurring timer
    if (options?.intervalMs && options.intervalMs > 0) {
      this.loopTimer = setInterval(async () => {
        if (!this.isRunning || this.isPaused || db.session.is_mic_takeover) return;
        try {
          await this.executeStep({ skipDelay: options?.skipDelay });
        } catch (err: any) {
          console.warn('[ZeroCostSellingLoopService] Step execution error:', err.message);
        }
      }, options.intervalMs);
      this.loopTimer.unref?.();
    }
  }

  /**
   * Stops the selling loop.
   */
  public async stopLoop(): Promise<void> {
    this.isRunning = false;
    this.isPaused = false;
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    await voiceOrchestrator.stop();

    eventService.emit('SELLING_LOOP_STOPPED', {
      timestamp: new Date().toISOString()
    });
  }

  public pauseLoop(): void {
    this.isPaused = true;
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    hostStateMachineService.pauseHost();
    eventService.emit('SELLING_LOOP_PAUSED', { timestamp: new Date().toISOString() });
  }

  public resumeLoop(): void {
    this.isPaused = false;
    hostStateMachineService.resumeHost();
    eventService.emit('SELLING_LOOP_RESUMED', { timestamp: new Date().toISOString() });
  }

  /**
   * Executes a single selling step in the loop:
   * 1. Resolves/reuses cached script variation from Product DB (0 Gemini tokens).
   * 2. Checks/reuses cached TTS audio (0 TTS latency & zero cost).
   * 3. Speaks through VoiceOrchestrator and Avatar.
   * 4. Advances step; automatically rotates to next product after CTA.
   */
  public async executeStep(options?: {
    skipDelay?: boolean;
    forceSku?: string;
    forceStep?: SellingLoopStep;
  }): Promise<SellingStepExecution> {
    if (db.session.is_mic_takeover) {
      throw new Error('Selling loop paused during operator mic takeover');
    }

    liveSessionWatchdog.recordSellingProgress();

    // 1. Identify active SKU and Step
    const activeSku = options?.forceSku || this.getCurrentSku();
    const activeStep = options?.forceStep || this.getCurrentStep();

    db.session.current_sku = activeSku;

    // 2. Transition Host State Machine
    const hostState = this.hostStateMap[activeStep] || 'PROMO';
    hostStateMachineService.transitionTo(hostState, `Zero-cost selling pitch: ${activeStep} for ${activeSku}`);

    // 3. Retrieve or generate cached script variation (avoids repeating exact sentence)
    const variationIdx = this.cycleCount % 3;
    const spokenText = speechScriptService.getCachedStepScript(activeSku, activeStep, variationIdx);

    // 4. Voice execution (TTS Cache automatically resolves previously synthesized audio)
    const voiceResult = await voiceOrchestrator.speakResponse(spokenText, {
      sessionId: db.session.id,
      sku: activeSku,
      source: 'AUTONOMOUS_SCRIPT',
      skipDelay: options?.skipDelay ?? true
    });

    const isAudioFromCache = Boolean(voiceResult.isSimulated || voiceResult.voiceLatencyMs === 0);

    // 5. Advance Step or Rotate Product
    const currentIndex = this.steps.indexOf(activeStep);
    let nextStep: SellingLoopStep;
    let nextSku = activeSku;

    if (currentIndex >= this.steps.length - 1) {
      // Completed full product segment (HOOK through CTA = ~1-2 minutes)
      // Automatically rotate to next product in catalog
      nextStep = this.steps[0];
      this.currentStepIndex = 0;
      this.cycleCount++;

      this.currentCatalogIndex = (this.currentCatalogIndex + 1) % this.productCatalog.length;
      nextSku = this.getCurrentSku();
      db.session.current_sku = nextSku;
      this.rotationCount++;

      eventService.emit('PRODUCT_ROTATED', {
        previousSku: activeSku,
        newSku: nextSku,
        rotationCount: this.rotationCount,
        timestamp: new Date().toISOString()
      });
    } else {
      nextStep = this.steps[currentIndex + 1];
      this.currentStepIndex = currentIndex + 1;
    }

    const verified = productVerificationService.verifyProductData(activeSku);
    const productName = verified?.name || 'Produk Unggulan';

    return {
      sku: activeSku,
      productName,
      stepName: activeStep,
      variationIndex: variationIdx,
      spokenText,
      voiceResult,
      isCachedScript: true,
      isCachedAudio: isAudioFromCache,
      segmentDurationSec: 120, // 6 steps x ~20s = 120s (approx 1-2 min per product)
      nextStep,
      nextSku
    };
  }

  /**
   * Manually or programmatically rotate to next product immediately.
   */
  public rotateProduct(targetSku?: string): string {
    if (targetSku && this.productCatalog.includes(targetSku)) {
      this.currentCatalogIndex = this.productCatalog.indexOf(targetSku);
    } else {
      this.currentCatalogIndex = (this.currentCatalogIndex + 1) % this.productCatalog.length;
    }
    this.currentStepIndex = 0;
    const newSku = this.getCurrentSku();
    db.session.current_sku = newSku;
    this.rotationCount++;

    eventService.emit('PRODUCT_ROTATED', {
      newSku,
      rotationCount: this.rotationCount,
      timestamp: new Date().toISOString()
    });

    return newSku;
  }

  /**
   * Customer comment interrupts the selling loop:
   * 1. Pauses ongoing monologue.
   * 2. Answers customer question (cached response or Gemini if reasoning required).
   * 3. Plays spoken answer.
   * 4. Delivers transition bridge back to saved selling step.
   * 5. Returns seamlessly to the selling loop without restarting product intro.
   */
  public async handleCustomerInterruption(input: {
    text: string;
    author?: string;
    handle?: string;
    platform?: string;
    skipDelay?: boolean;
  }): Promise<OrchestrationResult> {
    const currentSku = this.getCurrentSku();
    const currentStep = this.getCurrentStep();

    eventService.emit('SELLING_LOOP_INTERRUPTED', {
      sku: currentSku,
      interruptedStep: currentStep,
      customerQuestion: input.text,
      timestamp: new Date().toISOString()
    });

    // Execute through LiveSessionOrchestrator pipeline (which handles RAG, answers, guardrails & bridges)
    const result = await liveSessionOrchestrator.handleCustomerInteraction(
      input.text,
      input.author || 'Penonton Live',
      input.handle || '@penonton',
      input.platform || 'TikTok',
      { skipDelay: input.skipDelay ?? true, sku: currentSku }
    );

    // Return safely to the selling loop at the preserved step
    eventService.emit('SELLING_LOOP_RESUMED_AFTER_QUESTION', {
      sku: currentSku,
      resumedStep: this.getCurrentStep(),
      timestamp: new Date().toISOString()
    });

    return result;
  }

  /**
   * Telemetry and observability status for Zero-Cost Selling Loop.
   */
  public getStatus(): SellingLoopStatus {
    const activeSku = this.getCurrentSku();
    const verified = productVerificationService.verifyProductData(activeSku);
    const costStats = geminiCostProtection.getStats();

    return {
      status: this.isRunning ? (this.isPaused ? 'PAUSED' : 'RUNNING') : 'STOPPED',
      currentSku: activeSku,
      currentProductName: verified?.name || 'Serum X Brightening Booster',
      currentStep: this.getCurrentStep(),
      stepIndex: this.currentStepIndex,
      cycleIndex: this.cycleCount,
      productRotationCount: this.rotationCount,
      productRotationCatalog: this.productCatalog,
      approxSegmentDurationSec: 120,
      isZeroCostActive: true,
      scriptCacheStats: speechScriptService.getScriptCacheStats(),
      ttsCacheStats: ttsCacheManager.getStats(),
      costStats: {
        geminiCalls: costStats.totalGeminiCalls,
        cachedResponseHits: costStats.cachedResponseHits,
        freeTierLimitReached: costStats.freeTierLimitReached,
        estimatedCostUSD: costStats.estimatedCostUSD
      }
    };
  }

  /**
   * Resets loop position for clean test runs.
   */
  public resetLoop(): void {
    this.currentCatalogIndex = 0;
    this.currentStepIndex = 0;
    this.cycleCount = 0;
    this.rotationCount = 0;
    this.isRunning = false;
    this.isPaused = false;
    if (this.loopTimer) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }
}

export const zeroCostSellingLoopService = ZeroCostSellingLoopService.getInstance();
