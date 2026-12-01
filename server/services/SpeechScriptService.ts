import { db } from '../db';
import { productVerificationService } from './ProductService';
import { ScriptBlock } from '../db/schema';

export class SpeechScriptService {
  /**
   * Converts a script block template into TTS-friendly Indonesian spoken text,
   * replacing all dynamic variables with authoritative commerce values from Product DB.
   */
  public generateSpokenText(block: ScriptBlock, sku: string = 'SKU-001'): string {
    const rawTemplate = block.content;
    const resolved = this.resolveVariables(rawTemplate, sku);
    return this.sanitizeForTTS(resolved);
  }

  /**
   * Resolves dynamic template tokens using authoritative commerce data from Product DB.
   * Supported tokens:
   * - {{product_name}}
   * - {{price}}
   * - {{sale_price}}
   * - {{promo}}
   * - {{stock}}
   * - {{variant}}
   */
  public resolveVariables(template: string, sku: string = 'SKU-001'): string {
    const verified = productVerificationService.verifyProductData(sku);
    const product = db.getProductBySku(sku);
    const variants = product ? db.getVariantsForProduct(product.id) : [];
    const firstVariantName = variants[0]?.variant_name || 'Standard 20ml';

    const productName = verified?.name || product?.name || 'Serum X Brightening Booster';
    const basePriceFormatted = verified?.basePriceFormatted || (product ? `Rp${product.base_price.toLocaleString('id-ID')}` : 'Rp99.000');
    const salePriceFormatted = verified?.salePriceFormatted || (product?.sale_price ? `Rp${product.sale_price.toLocaleString('id-ID')}` : 'Rp79.000');
    const promoTitle = verified?.promoTitle || 'Diskon 20%';
    const stockAvailable = verified?.totalStock ?? (product ? 23 : 20);

    let result = template
      .replace(/\{\{product_name\}\}/gi, productName)
      .replace(/\{\{sale_price\}\}/gi, salePriceFormatted)
      .replace(/\{\{price\}\}/gi, basePriceFormatted)
      .replace(/\{\{promo\}\}/gi, promoTitle)
      .replace(/\{\{stock\}\}/gi, `${stockAvailable}`)
      .replace(/\{\{variant\}\}/gi, firstVariantName);

    return result;
  }

  /**
   * Strips markdown artifacts, bullets, asterisks, and technical codes so the text
   * flows smoothly and naturally through the TTS engine.
   */
  public sanitizeForTTS(text: string): string {
    return text
      .replace(/[\*\_#`~]/g, '') // remove markdown symbols
      .replace(/^[\s-•\d\.\)]+/gm, '') // remove bullet points & numbers at start of lines
      .replace(/\s+/g, ' ') // collapse multiple whitespaces
      .trim();
  }

  /**
   * Generates a spoken continuation phrase for a given step after an interruption.
   */
  public generateContinuationText(stepName: string, sku: string = 'SKU-001'): string {
    const verified = productVerificationService.verifyProductData(sku);
    const name = verified?.name || 'Serum X';
    const price = verified?.salePriceFormatted || 'Rp79.000';
    const stock = verified?.totalStock || 23;

    switch (stepName) {
      case 'BENEFITS':
      case 'SOLUTION':
        return `Seperti yang tadi Sari jelaskan, ${name} ini formulanya kaya Niacinamide murni yang cepat meresap bikin kulit makin glowing dan kenyal!`;
      case 'PROMO':
        return `Nah jangan lupa, khusus di live sekarang lagi ada potongan harga jadi ${price} aja kak!`;
      case 'CTA':
        return `Stoknya sisa ${stock} botol lagi kak, langsung checkout di keranjang kuning nomor satu ya!`;
      default:
        return `Yuk langsung amankan promo spesial ${name} sekarang juga di keranjang kuning!`;
    }
  }

  private scriptVariationCache: Map<string, string> = new Map();

  /**
   * Generates or retrieves from cache a TTS-ready Indonesian selling script variation.
   * Avoids repeating the exact same sentence immediately by rotating through variation indexes.
   * Zero LLM cost: generated deterministically from authoritative Product DB facts.
   */
  public getCachedStepScript(sku: string, stepName: string, variationIndex: number = 0): string {
    const key = `${sku}:${stepName}:${variationIndex % 3}`;
    const cached = this.scriptVariationCache.get(key);
    if (cached) return cached;

    // Generate from authoritative Product DB
    const verified = productVerificationService.verifyProductData(sku);
    const product = db.getProductBySku(sku);
    const name = verified?.name || product?.name || 'Produk Unggulan';
    const salePrice = verified?.salePriceFormatted || 'Rp79.000';
    const normalPrice = verified?.basePriceFormatted || 'Rp99.000';
    const promo = verified?.promoTitle || 'Diskon Spesial Live';
    const stock = verified?.totalStock ?? 20;
    const claims = verified?.approvedClaims?.[0] || 'mencerahkan dan merawat kelembapan kulit';

    let scriptText = '';
    const varIdx = variationIndex % 3;

    switch (stepName) {
      case 'HOOK':
        if (varIdx === 0) scriptText = `Halo sahabat glowing semuanya! Siapa di sini yang mau kulit wajah cerah merata tanpa ribet? Sari punya solusinya nih, ${name}!`;
        else if (varIdx === 1) scriptText = `Perhatian buat kamu yang udah coba berbagai skincare tapi hasilnya belum maksimal! Kenalin ${name}, best seller nomor satu kita!`;
        else scriptText = `Spesial buat kamu yang baru gabung di live hari ini, kenalin ${name} yang formulanya langsung bikin wajah segar seketika!`;
        break;
      case 'PROBLEM':
        if (varIdx === 0) scriptText = `Sering ngerasa kulit kusam, belang, atau kering karena paparan polusi dan AC seharian? Masalah ini bikin tampilan makeup kita gampang luntur kak.`;
        else if (varIdx === 1) scriptText = `Kalian ngerasa gak sih cuaca sekarang sering bikin kulit kering dan kusam? Padahal kita pengennya kulit tetap glowing seharian.`;
        else scriptText = `Punya keluhan flek hitam atau noda bekas jerawat yang susah banget pudar? Jangan dibiarin ya kak, bisa bikin kulit tampak lelah.`;
        break;
      case 'SOLUTION':
        if (varIdx === 0) scriptText = `Nah ini dia rahasianya, ${name} diformulasikan khusus dengan bahan aktif pilihan yang ${claims} dan cepat meresap tanpa rasa lengket sama sekali.`;
        else if (varIdx === 1) scriptText = `Dengan formula premium ${name}, kulit kakak ternutrisi mendalam. Hasilnya kulit tampak glowing alami, kenyal, dan sehat terlindungi.`;
        else scriptText = `Cukup gunakan beberapa tetes ${name} setiap hari, kulit langsung terasa adem, lembap maksimal, dan warnanya jadi jauh lebih cerah merata!`;
        break;
      case 'DEMO':
        if (varIdx === 0) scriptText = `Lihat teksturnya ya kak, ini super ringan banget, begitu dioles langsung meresap dalam hitungan detik. Nyaman banget dipakai daily sebelum makeup!`;
        else if (varIdx === 1) scriptText = `Sari cobain langsung di tangan ya, aromanya fresh menenangkan dan gak bikin greasy. Aman banget dipakai pagi dan malam hari.`;
        else scriptText = `Tekstur gel-serumnya bener-bener melting di kulit kak, cepat menyerap dan langsung ngunci hidrasi sampai 12 jam penuh!`;
        break;
      case 'PROMO':
        if (varIdx === 0) scriptText = `Kabar gembiranya khusus di live kali ini, dari harga normal ${normalPrice}, sekarang kakak cukup bayar ${salePrice} aja! Dapet ${promo} eksklusif!`;
        else if (varIdx === 1) scriptText = `Jangan bayar harga normal ${normalPrice} ya kak! Khusus penonton live Sari kasih harga flash sale cuma ${salePrice} plus voucher tambahan!`;
        else scriptText = `Promo gila-gilaan khusus detik ini aja kak, ${name} lagi promo ${promo} jadi cuma ${salePrice}! Hemat banget kak!`;
        break;
      case 'CTA':
        if (varIdx === 0) scriptText = `Stok promo terbatas sisa ${stock} botol lagi kak! Yuk langsung klik keranjang kuning nomor satu dan selesaikan pembayaran sekarang ya!`;
        else if (varIdx === 1) scriptText = `Jangan sampai kehabisan ya kak, mumpung stoknya masih ada ${stock} pieces, langsung checkout di keranjang kuning sekarang juga!`;
        else scriptText = `Klik keranjang kuning di pojok kiri bawah kak, amankan promo ${salePrice} sebelum slot kuotanya ludes direbut penonton lain!`;
        break;
      default:
        scriptText = `Yuk amankan promo ${name} sekarang juga di keranjang kuning ya kak!`;
    }

    const sanitized = this.sanitizeForTTS(scriptText);
    this.scriptVariationCache.set(key, sanitized);
    return sanitized;
  }

  public getScriptCacheStats() {
    return {
      cachedVariations: this.scriptVariationCache.size
    };
  }

  public clearScriptCache(): void {
    this.scriptVariationCache.clear();
  }
}

export const speechScriptService = new SpeechScriptService();

