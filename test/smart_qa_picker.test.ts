import { test } from 'node:test';
import assert from 'node:assert/strict';
import { smartQaPickerService } from '../server/services/SmartQaPickerService';
import { geminiCostProtection } from '../server/services/GeminiService';

test('Smart Q&A Picker & Gemini Quota Video-Loop Fallback Suite', async (t) => {
  t.beforeEach(() => {
    smartQaPickerService.reset();
    geminiCostProtection.reset();
  });

  await t.test('1. Filters spam/emoji/noise and prioritizes high-conversion buying questions', () => {
    const res = smartQaPickerService.simulateBurst();
    assert.strictEqual(res.received, 8);
    // "p", "🔥🔥🔥", "tes", "halo kak" (or short/spam) should be filtered
    assert.ok(res.filteredSpam >= 3, `Expected >= 3 spam filtered, got ${res.filteredSpam}`);
    assert.ok(res.accepted >= 3);

    const status = smartQaPickerService.getStatus();
    assert.strictEqual(status.pendingTop[0].category, 'HIGH_CONVERSION');
    assert.strictEqual(status.pendingTop[0].score, 100);
  });

  await t.test('2. Picks top-1 question, merges duplicate questions, and enforces cooldown', async () => {
    smartQaPickerService.simulateBurst();

    const first = await smartQaPickerService.pickBestAndAnswer({ force: true });
    assert.strictEqual(first.answered, true);
    assert.ok(first.reply && first.reply.length > 10);
    assert.strictEqual(first.winner?.category, 'HIGH_CONVERSION');
    // Both price questions merged into 1 answer
    assert.ok(first.mergedDuplicates >= 1, `Expected mergedDuplicates >= 1, got ${first.mergedDuplicates}`);

    // Immediate second call without force should respect cooldown
    const second = await smartQaPickerService.pickBestAndAnswer();
    assert.strictEqual(second.answered, false);
    assert.strictEqual(second.mode, 'COOLDOWN');
    assert.ok(second.nextEligibleInSec > 0);
  });

  await t.test('3. Rejects recently answered duplicate questions within dedup window', async () => {
    smartQaPickerService.enqueueComments([
      { author: 'Rina', text: 'Harganya berapa kak Serum X?' }
    ]);
    await smartQaPickerService.pickBestAndAnswer({ force: true });

    const repeat = smartQaPickerService.enqueueComments([
      { author: 'Budi', text: 'Kak berapa harganya?' }
    ]);
    assert.strictEqual(repeat.accepted, 0);
    assert.strictEqual(repeat.filteredDuplicate, 1);
  });

  await t.test('4. Automatically switches to VIDEO_LOOP_ONLY when Gemini free-tier quota is exhausted', async () => {
    smartQaPickerService.updateConfig({ quotaFallbackMode: 'VIDEO_LOOP_ONLY' });
    smartQaPickerService.enqueueComments([
      { author: 'Siti', text: 'Aman buat kulit sensitif gak kak?' }
    ]);

    smartQaPickerService.setSimulatedQuotaExhausted(true);
    const status = smartQaPickerService.getStatus();
    assert.strictEqual(status.activeAiMode, 'VIDEO_LOOP_ONLY');
    assert.strictEqual(status.geminiQuota.freeTierLimitReached, true);

    const result = await smartQaPickerService.pickBestAndAnswer({ force: true });
    assert.strictEqual(result.answered, false);
    assert.strictEqual(result.mode, 'VIDEO_LOOP_ONLY');

    // Resetting quota returns to answering normally
    smartQaPickerService.setSimulatedQuotaExhausted(false);
    const recovered = await smartQaPickerService.pickBestAndAnswer({ force: true });
    assert.strictEqual(recovered.answered, true);
  });
});
