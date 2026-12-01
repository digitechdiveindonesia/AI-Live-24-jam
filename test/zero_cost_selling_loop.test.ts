import test from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../server/db';
import { zeroCostSellingLoopService } from '../server/services/ZeroCostSellingLoopService';
import { speechScriptService } from '../server/services/SpeechScriptService';
import { ttsCacheManager } from '../server/services/TTSProvider';
import { geminiCostProtection, geminiService } from '../server/services/GeminiService';
import { productVerificationService } from '../server/services/ProductService';
import { hostStateMachineService } from '../server/services/HostStateMachineService';

test('Zero-Cost Selling Loop Test Suite', async (t) => {
  // Setup clean state
  zeroCostSellingLoopService.resetLoop();
  ttsCacheManager.clear();
  speechScriptService.clearScriptCache();
  geminiCostProtection.reset();
  db.session.is_ai_host_on = true;
  db.session.is_mic_takeover = false;
  db.session.is_paused = false;

  await t.test('1. Product DB & Authoritative Catalog Discovery', () => {
    zeroCostSellingLoopService.refreshCatalog();
    const catalog = zeroCostSellingLoopService.getCatalog();
    assert.ok(catalog.length >= 3, 'Catalog must contain at least 3 active SKUs');
    assert.ok(catalog.includes('SKU-001'));
    assert.ok(catalog.includes('SKU-002'));
    assert.ok(catalog.includes('SKU-003'));

    const facts = productVerificationService.verifyProductData('SKU-001');
    assert.ok(facts);
    assert.equal(facts.sku, 'SKU-001');
    assert.ok(facts.salePriceFormatted);
    assert.ok(facts.totalStock > 0);
  });

  await t.test('2. Deterministic Script Generation from Product DB & Zero LLM Monologue Cost', () => {
    // Calling script generator directly
    const scriptStep1 = speechScriptService.getCachedStepScript('SKU-001', 'HOOK', 0);
    assert.ok(scriptStep1.includes('Serum X') || scriptStep1.includes('sahabat glowing'));

    // Verify it contains NO markdown or bullets for clean TTS flow
    assert.ok(!scriptStep1.includes('*'));
    assert.ok(!scriptStep1.includes('#'));

    // Check Gemini call count remains 0!
    assert.equal(geminiCostProtection.totalCalls, 0, 'Host narration script generation must NEVER call Gemini');
  });

  await t.test('3. Immediate Repetition Avoidance - Multi-Variation Rotation', () => {
    // Generate step with variation 0, 1, and 2
    const var0 = speechScriptService.getCachedStepScript('SKU-001', 'HOOK', 0);
    const var1 = speechScriptService.getCachedStepScript('SKU-001', 'HOOK', 1);
    const var2 = speechScriptService.getCachedStepScript('SKU-001', 'HOOK', 2);

    assert.notEqual(var0, var1, 'Consecutive cycles must use different phrasing variations');
    assert.notEqual(var1, var2, 'Consecutive cycles must use different phrasing variations');

    // Script cache hit on re-request
    const cachedVar0 = speechScriptService.getCachedStepScript('SKU-001', 'HOOK', 0);
    assert.equal(cachedVar0, var0);
    assert.ok(speechScriptService.getScriptCacheStats().cachedVariations >= 3);
  });

  await t.test('4. TTS Audio Caching - Synthesizes Once and Reuses on Subsequent Cycles', async () => {
    const text = 'Halo sahabat glowing semuanya! Kenalin Serum X Brightening Booster!';
    
    // First synthesis -> Cache Miss
    const tts1 = await zeroCostSellingLoopService.executeStep({
      forceSku: 'SKU-001',
      forceStep: 'HOOK',
      skipDelay: true
    });
    assert.ok(tts1.voiceResult);
    assert.ok(tts1.voiceResult.audioId);

    const initialCacheStats = ttsCacheManager.getStats();
    assert.ok(initialCacheStats.totalCached > 0, 'Audio must be stored in TTSCacheManager');

    // Second execution with same step & variation -> Cache Hit
    const tts2 = await zeroCostSellingLoopService.executeStep({
      forceSku: 'SKU-001',
      forceStep: 'HOOK',
      skipDelay: true
    });

    const secondCacheStats = ttsCacheManager.getStats();
    assert.ok(secondCacheStats.hits >= 1, 'Audio must be served directly from TTS cache on second cycle');
  });

  await t.test('5. Step Progression & Segment Duration (HOOK -> PROBLEM -> SOLUTION -> DEMO -> PROMO -> CTA)', async () => {
    zeroCostSellingLoopService.resetLoop();

    const step1 = await zeroCostSellingLoopService.executeStep({ skipDelay: true });
    assert.equal(step1.stepName, 'HOOK');
    assert.equal(step1.nextStep, 'PROBLEM');

    const step2 = await zeroCostSellingLoopService.executeStep({ skipDelay: true });
    assert.equal(step2.stepName, 'PROBLEM');
    assert.equal(step2.nextStep, 'SOLUTION');

    const step3 = await zeroCostSellingLoopService.executeStep({ skipDelay: true });
    assert.equal(step3.stepName, 'SOLUTION');
    assert.equal(step3.nextStep, 'DEMO');

    const step4 = await zeroCostSellingLoopService.executeStep({ skipDelay: true });
    assert.equal(step4.stepName, 'DEMO');
    assert.equal(step4.nextStep, 'PROMO');

    const step5 = await zeroCostSellingLoopService.executeStep({ skipDelay: true });
    assert.equal(step5.stepName, 'PROMO');
    assert.equal(step5.nextStep, 'CTA');

    // Verify approx segment duration
    assert.equal(step5.segmentDurationSec, 120, 'Each 6-step product segment represents ~120s (1-2 minutes)');
  });

  await t.test('6. Automatic Product Rotation After CTA (SKU-001 -> SKU-002 -> SKU-003 -> SKU-001)', async () => {
    // Current step is at CTA
    assert.equal(zeroCostSellingLoopService.getCurrentStep(), 'CTA');
    const prevSku = zeroCostSellingLoopService.getCurrentSku();
    assert.equal(prevSku, 'SKU-001');

    // Executing CTA step must trigger automatic rotation to next product
    const ctaExecution = await zeroCostSellingLoopService.executeStep({ skipDelay: true });
    assert.equal(ctaExecution.stepName, 'CTA');
    assert.equal(ctaExecution.nextStep, 'HOOK');
    assert.equal(ctaExecution.nextSku, 'SKU-002', 'Must automatically rotate to SKU-002 after SKU-001 CTA');

    // New active SKU is SKU-002
    assert.equal(zeroCostSellingLoopService.getCurrentSku(), 'SKU-002');
    assert.equal(zeroCostSellingLoopService.getCurrentStep(), 'HOOK');

    // Manual rotation test
    const rotated = zeroCostSellingLoopService.rotateProduct();
    assert.equal(rotated, 'SKU-003');
  });

  await t.test('7. Customer Comment Interruption & Non-Restarting Resumption', async () => {
    // Position host at PROMO
    await zeroCostSellingLoopService.executeStep({ forceStep: 'PROMO', skipDelay: true });
    assert.equal(zeroCostSellingLoopService.getCurrentStep(), 'CTA');

    // Viewer sends a price question
    const customerMsg = {
      text: 'Kak harga serumnya diskon berapa ya?',
      author: 'Dewi Lestari',
      handle: '@dewi_cantik',
      platform: 'TikTok',
      skipDelay: true
    };

    const orchestrationResult = await zeroCostSellingLoopService.handleCustomerInterruption(customerMsg);
    assert.ok(orchestrationResult);
    assert.equal(orchestrationResult.interruptionAction, 'INTERRUPTED');
    assert.ok(orchestrationResult.generatedResponse.length > 0);
    assert.ok(orchestrationResult.transitionBridge.length > 0);

    // Host state resumes smoothly at saved selling step without resetting to INTRO
    const hostState = hostStateMachineService.getState();
    assert.ok(['PROMO', 'CTA', 'SELLING', 'PRODUCT_INTRO', 'BENEFITS'].includes(hostState));
  });

  await t.test('8. Safe-Answer Caching for Repeated Customer Questions', async () => {
    const initialHits = geminiCostProtection.cachedHits;

    const verifiedFacts = {
      sku: 'SKU-001',
      name: 'Serum X Brightening Booster',
      price: 'Rp79.000',
      stock: 23,
      promo: 'Diskon 20%',
      usage: 'Gunakan 2-3 tetes pagi dan malam',
      shipping: 'Ready COD ke seluruh Indonesia'
    };

    // First question generates & caches
    const res1 = await geminiService.generateStructuredResponse(
      'Berapa harganya kak?',
      verifiedFacts,
      ['Rule: No unapproved claims']
    );
    assert.ok(res1.response);

    // Identical/equivalent repeated question from another customer -> CACHE HIT
    const res2 = await geminiService.generateStructuredResponse(
      'Harga berapa ya?',
      verifiedFacts,
      ['Rule: No unapproved claims']
    );
    assert.equal(res2.response, res1.response, 'Repeated safe question must be served from cache');
    assert.ok(geminiCostProtection.cachedHits > initialHits, 'Cache hits counter must increment');
  });

  await t.test('9. Cost-Protection & Free-Tier Guardrail (15 RPM / 1500 RPD)', async () => {
    // Artificially simulate 15 calls in the last minute to trigger rate limit protection
    for (let i = 0; i < 16; i++) {
      geminiCostProtection.recordCall();
    }
    assert.equal(geminiCostProtection.isFreeTierLimitReached(), true, 'Must report free tier rate limit reached');

    const verifiedFacts = {
      sku: 'SKU-001',
      name: 'Serum X Brightening Booster',
      price: 'Rp79.000',
      stock: 23,
      promo: 'Diskon 20%',
      usage: 'Gunakan 2-3 tetes pagi dan malam',
      shipping: 'Ready COD ke seluruh Indonesia'
    };

    // Customer asks question when free-tier limit reached
    const protectedRes = await geminiService.generateStructuredResponse(
      'Bisa kirim ke Surabaya?',
      verifiedFacts,
      []
    );
    // Must return safe deterministic grounded answer without throwing or breaking!
    assert.ok(protectedRes.response);
    assert.ok(protectedRes.response.includes('Surabaya') || protectedRes.response.includes('COD') || protectedRes.response.includes('keranjang kuning') || protectedRes.response.includes('Serum X'));

    // Selling loop continues executing with zero cost
    const step = await zeroCostSellingLoopService.executeStep({ skipDelay: true });
    assert.ok(step);
    assert.equal(step.isCachedScript, true);
  });

  await t.test('10. Observability & Zero-Cost Telemetry Endpoint Data', () => {
    const status = zeroCostSellingLoopService.getStatus();
    assert.ok(status.currentSku);
    assert.ok(status.currentProductName);
    assert.ok(status.currentStep);
    assert.equal(status.isZeroCostActive, true);
    assert.ok(status.scriptCacheStats.cachedVariations > 0);
    assert.ok(status.ttsCacheStats.totalCached > 0);
    assert.ok(typeof status.costStats.geminiCalls === 'number');
    assert.ok(typeof status.costStats.cachedResponseHits === 'number');
  });
});
