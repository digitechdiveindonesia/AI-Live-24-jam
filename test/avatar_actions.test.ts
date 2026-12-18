import test from 'node:test';
import assert from 'node:assert';
import { avatarActionForPipeline, outfitForEtalase } from '../src/utils/avatarActions.ts';

test('intent pipeline -> aksi avatar', () => {
  assert.strictEqual(avatarActionForPipeline({ verdict: 'REJECTED', rejectReason: 'LINK' }), 'IGNORE');
  assert.strictEqual(avatarActionForPipeline({ verdict: 'ACCEPTED', intent: 'TRYON_VISUAL_REQUEST', etalaseNo: 2 }), 'SPIN_TRYON');
  assert.strictEqual(avatarActionForPipeline({ verdict: 'ACCEPTED', intent: 'GENERAL_QA', faqIntent: 'PRICE', text: 'harga berapa' }), 'POINT_BASKET');
  assert.strictEqual(avatarActionForPipeline({ verdict: 'ACCEPTED', intent: 'GENERAL_QA', faqIntent: 'STOCK', answer: 'stok ready 10' }), 'NOD');
  assert.strictEqual(avatarActionForPipeline({ verdict: 'ACCEPTED', intent: 'GENERAL_QA', faqIntent: 'STOCK', answer: 'stok habis' }), 'SHAKE');
  assert.strictEqual(avatarActionForPipeline({ verdict: 'ACCEPTED', intent: 'NOISE', text: 'halo semua' }), 'WAVE');
});

test('outfit etalase berputar aman', () => {
  assert.strictEqual(outfitForEtalase(1).name, 'Dress Satin Merah');
  assert.strictEqual(outfitForEtalase(9).name, 'Dress Satin Merah');
  assert.ok(outfitForEtalase(null).top);
});
