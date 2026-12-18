/**
 * Pemetaan hasil pipeline komentar -> aksi avatar panggung demo.
 * Modul murni (tanpa DOM) supaya bisa di-test.
 */
export type AvatarAction =
  | 'IDLE'
  | 'WAVE'
  | 'SPIN_TRYON'
  | 'POINT_BASKET'
  | 'NOD'
  | 'SHAKE'
  | 'TALK'
  | 'IGNORE';

export interface PipelineResultLike {
  verdict: string;
  rejectReason?: string | null;
  intent?: string | null;
  etalaseNo?: number | null;
  faqCacheHit?: boolean;
  faqIntent?: string | null;
  status?: string;
  answer?: string | null;
  text?: string;
}

export function avatarActionForPipeline(p: PipelineResultLike): AvatarAction {
  if (p.verdict === 'REJECTED') return 'IGNORE';
  if (p.intent === 'TRYON_VISUAL_REQUEST') return 'SPIN_TRYON';
  if (p.intent === 'GENERAL_QA') {
    if (p.faqIntent === 'PRICE' || /harga|promo|checkout|keranjang/i.test(p.text || '')) {
      return 'POINT_BASKET';
    }
    if (p.faqIntent === 'STOCK') {
      return p.answer && /habis/i.test(p.answer) ? 'SHAKE' : 'NOD';
    }
    return 'TALK';
  }
  if (/halo|hai|hello/i.test(p.text || '')) return 'WAVE';
  return 'IDLE';
}

/** Warna outfit per etalase (1-based), mengikuti katalog contoh demo. */
export const ETALASE_OUTFITS: { name: string; top: string; bottom: string; accent: string }[] = [
  { name: 'Dress Satin Merah', top: '#c81e3a', bottom: '#8f1228', accent: '#f6c453' },
  { name: 'Blazer Hitam', top: '#1f2430', bottom: '#11141c', accent: '#e5e7eb' },
  { name: 'Blouse Sage', top: '#9db89a', bottom: '#5f7a5c', accent: '#fef3c7' },
  { name: 'Tas Krem', top: '#e8dcc8', bottom: '#b8a888', accent: '#92400e' },
  { name: 'Kacamata Hitam', top: '#334155', bottom: '#1e293b', accent: '#0f172a' },
  { name: 'Sneakers Putih', top: '#f8fafc', bottom: '#cbd5e1', accent: '#38bdf8' },
  { name: 'Lipstik Rose', top: '#e11d63', bottom: '#9d174d', accent: '#fda4af' },
  { name: 'Hoodie Lilac', top: '#c4b5fd', bottom: '#8b7cc8', accent: '#ede9fe' }
];

export function outfitForEtalase(etalaseNo: number | null | undefined) {
  const idx = ((etalaseNo ?? 1) - 1) % ETALASE_OUTFITS.length;
  return ETALASE_OUTFITS[(idx + ETALASE_OUTFITS.length) % ETALASE_OUTFITS.length];
}
