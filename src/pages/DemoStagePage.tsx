import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ShoppingBasket,
  Sparkles,
  Send,
  ShieldAlert,
  Upload,
  RotateCcw,
  Box,
  Volume2,
  VolumeX
} from 'lucide-react';
import { apiFetch } from '../utils/api';
import { GlbAvatar, GlbDiagnostics } from '../components/GlbAvatar';
import { NARA_HOST_PHOTO } from '../assets-nara-host';
import { AvatarAction, avatarActionForPipeline, outfitForEtalase } from '../utils/avatarActions';
import { liveSpeechPlayer } from '../utils/liveSpeech';
import {
  saveLocalVideoBlob,
  loadLocalVideoBlobUrl,
  deleteLocalVideoBlob
} from '../utils/localVideoStore';

/**
 * Panggung Live utama (/stage):
 * - Avatar 3D GLB permanen dengan ganti file .glb 1 klik (upload lokal IndexedDB / Cloud URL / reset default).
 * - Otak komentar = pipeline P1 server (filter 2 lapis + FAQ cache).
 * - Suara real-time Indonesia Neural TTS (id-ID-GadisNeural, Rp0) + Web Audio lip-sync 60fps.
 * - Katalog: produk repo via /api/products; bila kosong, 8 etalase contoh demo.
 */

const DEFAULT_GLB_URL = '/avatar-sari.glb';
const GLB_URL_STORAGE_KEY = 'sarai_stage_glb_url_v1';
const GLB_BLOB_SLOT = 'avatar:glb';

interface EtalaseItem {
  etalaseNo: number;
  sku: string;
  name: string;
  price: number;
  stock: number | null;
  contoh: boolean;
}

const DEMO_ETALASE: EtalaseItem[] = [
  'Dress Satin Merah', 'Blazer Hitam', 'Blouse Sage', 'Tas Krem',
  'Kacamata Hitam', 'Sneakers Putih', 'Lipstik Rose', 'Hoodie Lilac'
].map((name, i) => ({
  etalaseNo: i + 1, sku: `DEMO-00${i + 1}`, name,
  price: [189000, 249000, 129000, 159000, 89000, 299000, 59000, 179000][i],
  stock: 20 - i, contoh: true
}));

interface FeedComment {
  id: string; viewer: string; text: string; verdict: string;
  intent: string | null; rejectReason: string | null; answer: string | null;
}

const rupiah = (n: number) => 'Rp' + n.toLocaleString('id-ID');

export const DemoStagePage: React.FC = () => {
  const [mode, setMode] = useState<'avatar3d' | 'foto'>('avatar3d');
  const [glbUrl, setGlbUrl] = useState<string>(() => {
    try {
      return localStorage.getItem(GLB_URL_STORAGE_KEY) || DEFAULT_GLB_URL;
    } catch {
      return DEFAULT_GLB_URL;
    }
  });
  const [glbLabel, setGlbLabel] = useState<string>('avatar-sari.glb (Default)');
  const [glbDiag, setGlbDiag] = useState<GlbDiagnostics | null>(null);
  const [showGlbPanel, setShowGlbPanel] = useState(false);
  const [glbNotice, setGlbNotice] = useState<string | null>(null);
  const [audioMuted, setAudioMuted] = useState(false);

  const [items, setItems] = useState<EtalaseItem[]>(DEMO_ETALASE);
  const [catalogSource, setCatalogSource] = useState<'repo' | 'contoh'>('contoh');
  const [pinned, setPinned] = useState(1);
  const [action, setAction] = useState<AvatarAction>('IDLE');
  const [nonce, setNonce] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [hostLine, setHostLine] = useState('Halo kak! Selamat datang di live. Mau aku cobain etalase berapa?');
  const [feed, setFeed] = useState<FeedComment[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [platform, setPlatform] = useState('TikTok');
  const [viewerName, setViewerName] = useState('Ferry Tester');
  const [text, setText] = useState('');
  const [basketMsg, setBasketMsg] = useState('');
  const audioMutedRef = useRef(audioMuted);

  useEffect(() => {
    audioMutedRef.current = audioMuted;
    if (audioMuted) liveSpeechPlayer.stop();
  }, [audioMuted]);

  useEffect(() => {
    return () => {
      liveSpeechPlayer.stop();
    };
  }, []);

  // Hydrate custom uploaded .glb from IndexedDB (when no Cloud URL override is set)
  useEffect(() => {
    const savedUrl = (() => {
      try { return localStorage.getItem(GLB_URL_STORAGE_KEY) || ''; } catch { return ''; }
    })();
    if (savedUrl && savedUrl !== DEFAULT_GLB_URL) {
      setGlbLabel('Cloud .GLB URL');
      return;
    }
    loadLocalVideoBlobUrl(GLB_BLOB_SLOT)
      .then(blobUrl => {
        if (blobUrl) {
          setGlbUrl(blobUrl);
          setGlbLabel('Custom .GLB (Tersimpan)');
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiFetch('/api/products');
        const data = await res.json();
        const products = data.products || data.data || [];
        if (Array.isArray(products) && products.length > 0) {
          setItems(products.slice(0, 8).map((p: any, i: number) => ({
            etalaseNo: i + 1,
            sku: p.sku,
            name: p.name,
            price: p.salePrice ?? p.sale_price ?? p.basePrice ?? p.base_price ?? 0,
            stock: p.totalStock ?? p.stock ?? null,
            contoh: false
          })));
          setCatalogSource('repo');
        }
      } catch { /* fallback etalase contoh */ }
    })();
  }, []);

  const refreshStats = useCallback(async () => {
    try {
      const res = await apiFetch('/api/comments/pipeline-log?limit=1');
      const data = await res.json();
      if (data.success) setStats(data.stats);
    } catch { /* non-kritis */ }
  }, []);
  useEffect(() => { refreshStats(); }, [refreshStats]);

  const handleUploadGlb = async (file?: File | null) => {
    if (!file) return;
    const blobUrl = URL.createObjectURL(file);
    try { localStorage.removeItem(GLB_URL_STORAGE_KEY); } catch { /* ignore */ }
    await saveLocalVideoBlob(GLB_BLOB_SLOT, file);
    setGlbUrl(blobUrl);
    setGlbLabel(file.name);
    setMode('avatar3d');
    setGlbNotice(`File 3D "${file.name}" langsung aktif & tersimpan di browser! Kalau mau ganti lagi tinggal upload .glb baru atau klik Reset Default.`);
  };

  const handleCloudGlbUrl = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      await handleResetGlb();
      return;
    }
    await deleteLocalVideoBlob(GLB_BLOB_SLOT);
    try { localStorage.setItem(GLB_URL_STORAGE_KEY, trimmed); } catch { /* ignore */ }
    setGlbUrl(trimmed);
    setGlbLabel('Cloud .GLB URL');
    setMode('avatar3d');
    setGlbNotice('Avatar 3D dimuat dari Cloud URL (.glb).');
  };

  const handleResetGlb = async () => {
    await deleteLocalVideoBlob(GLB_BLOB_SLOT);
    try { localStorage.removeItem(GLB_URL_STORAGE_KEY); } catch { /* ignore */ }
    setGlbUrl(DEFAULT_GLB_URL);
    setGlbLabel('avatar-sari.glb (Default)');
    setGlbNotice('Avatar 3D dikembalikan ke model default.');
  };

  const speak = (line: string) => {
    setHostLine(line);
    liveSpeechPlayer.speak(line, {
      voice: 'id-ID-GadisNeural',
      muted: audioMutedRef.current,
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false)
    }).catch(() => setSpeaking(false));
  };

  const sendComment = async (rawText: string, viewer = viewerName, plat = platform) => {
    const res = await apiFetch('/api/comments/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: plat, viewerName: viewer, text: rawText })
    });
    const data = await res.json();
    if (!data.success) return;
    const p = data.pipeline;
    setStats(data.stats);
    setFeed(prev => [{
      id: p.id, viewer, text: rawText, verdict: p.verdict,
      intent: p.intent, rejectReason: p.rejectReason, answer: p.answer
    }, ...prev].slice(0, 30));

    const act = avatarActionForPipeline(p);
    setAction(act);
    setNonce(n => n + 1);
    if (p.verdict === 'REJECTED') {
      return;
    }
    if (p.intent === 'TRYON_VISUAL_REQUEST' && p.etalaseNo) {
      setPinned(p.etalaseNo);
      speak(p.answer || `Siap kak, etalase ${p.etalaseNo} aku tampilkan ya!`);
    } else if (p.answer) {
      speak(p.answer);
    } else if (p.status === 'QUEUED_FOR_HOST') {
      speak('Sebentar ya kak, pertanyaanmu aku cek dulu ke katalog biar nggak salah info.');
    }
  };

  const pinnedItem = items.find(i => i.etalaseNo === pinned) || items[0];

  return (
    <div className="p-6 max-w-[1440px] mx-auto flex flex-col gap-5">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h2 className="text-lg font-bold text-slate-100">Panggung Live — Avatar 3D Permanen</h2>
        <div className="flex items-center flex-wrap gap-2 text-xs">
          <span className="text-amber-400 font-mono flex items-center gap-1">
            <ShieldAlert size={14} /> Adapter TikTok/Shopee mock — izin API belum ada
          </span>
          <button
            onClick={() => setAudioMuted(m => !m)}
            className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 border ${
              audioMuted
                ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
            }`}
          >
            {audioMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            <span>{audioMuted ? 'Muted' : 'Suara AI ON'}</span>
          </button>
          <button
            onClick={() => setShowGlbPanel(s => !s)}
            className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 border ${
              showGlbPanel
                ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                : 'bg-slate-800 hover:bg-slate-700 text-emerald-300 border-slate-700'
            }`}
          >
            <Box size={14} />
            <span>Ganti File .GLB</span>
          </button>
          <button onClick={() => setMode('avatar3d')}
            className={`px-3 py-1.5 rounded-lg font-semibold ${mode === 'avatar3d' ? 'bg-cyan-500 text-slate-900' : 'bg-slate-800 text-slate-300'}`}>
            Avatar 3D Bergerak
          </button>
          <button onClick={() => setMode('foto')}
            className={`px-3 py-1.5 rounded-lg font-semibold ${mode === 'foto' ? 'bg-cyan-500 text-slate-900' : 'bg-slate-800 text-slate-300'}`}>
            Foto Realistis
          </button>
        </div>
      </div>

      {/* Panel Ganti File .GLB 1 Klik (Upload Lokal / Cloud URL / Reset Default) */}
      {showGlbPanel && (
        <div className="bg-[#111827] border border-emerald-500/30 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-emerald-300 uppercase tracking-wider flex items-center gap-1.5">
                <Box size={14} />
                <span>Hot-Swap Model 3D (.GLB) — Ganti Avatar Kapan Saja Tanpa Ubah Kode</span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Upload file <code>.glb</code> baru dari perangkat (tersimpan otomatis di browser) atau tempel direct URL Cloud <code>https://.../*.glb</code>. Bisa juga ganti permanen di repo lewat <code>public/models/sari_host_avatar.glb</code>. Drag di avatar untuk memutar, double-click untuk reset arah.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {glbDiag && (
                <span className="text-[11px] font-mono px-2.5 py-1 rounded bg-slate-900 border border-slate-700 text-cyan-300">
                  {glbDiag.boneCount} tulang · {glbDiag.blendshapeCount} morph · {glbDiag.triangleCount.toLocaleString('id-ID')} tris
                </span>
              )}
              <button
                onClick={handleResetGlb}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs"
              >
                <RotateCcw size={13} />
                <span>Reset Default</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-center text-xs">
            <div className="md:col-span-3 flex items-center justify-between bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
              <span className="text-slate-400">Aktif:</span>
              <span className="font-mono text-emerald-300 truncate max-w-[160px]">{glbLabel}</span>
            </div>
            <input
              type="text"
              value={glbUrl.startsWith('blob:') || glbUrl === DEFAULT_GLB_URL ? '' : glbUrl}
              onChange={e => handleCloudGlbUrl(e.target.value)}
              placeholder="https://.../avatar-baru.glb (opsional Cloud URL)"
              className="md:col-span-6 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200 font-mono"
            />
            <label className="md:col-span-3 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer">
              <Upload size={14} />
              <span>Upload .GLB Baru</span>
              <input
                type="file"
                accept=".glb,.gltf,model/gltf-binary"
                className="hidden"
                onChange={e => {
                  handleUploadGlb(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
          {glbNotice && <p className="text-[11px] text-cyan-300">{glbNotice}</p>}
        </div>
      )}

      <div className="grid grid-cols-12 gap-5">
        {/* PANGGUNG VERTIKAL */}
        <div className="col-span-12 md:col-span-4">
          <div className="relative mx-auto w-full max-w-[360px] aspect-[9/16] rounded-3xl overflow-hidden border border-slate-700 bg-gradient-to-b from-rose-100 via-amber-50 to-rose-200">
            <div className="absolute top-3 left-3 right-3 z-10 flex items-center justify-between gap-2 pointer-events-none">
              <div className="flex items-center gap-2">
                <span className="bg-rose-600 text-white text-[11px] font-bold px-2 py-0.5 rounded">LIVE</span>
                <span className="bg-black/50 text-white text-[11px] px-2 py-0.5 rounded">Host AI: Sari</span>
              </div>
              {mode === 'avatar3d' && glbDiag && (
                <span className="bg-black/50 text-emerald-300 text-[10px] font-mono px-2 py-0.5 rounded">
                  3D · {glbDiag.blendshapeCount}M
                </span>
              )}
            </div>
            {mode === 'avatar3d' ? (
              <GlbAvatar
                action={action}
                actionNonce={nonce}
                etalaseNo={pinned}
                speaking={speaking}
                glbUrl={glbUrl}
                onDiagnostics={setGlbDiag}
              />
            ) : (
              <img src={NARA_HOST_PHOTO} alt="Host Sari foto realistis (pre-render)"
                className={`absolute inset-0 w-full h-full object-cover transition-transform duration-1000 ${speaking ? 'scale-105' : 'scale-100'}`} />
            )}
            {/* Pin produk aktif + keranjang kuning */}
            <div className="absolute bottom-3 left-3 right-3 z-10 bg-white/95 rounded-2xl p-3 flex items-center gap-3 shadow">
              <div className="w-11 h-11 rounded-xl flex items-center justify-center text-white font-bold"
                style={{ background: outfitForEtalase(pinned).top }}>
                {pinned}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-slate-800 truncate">
                  Etalase {pinnedItem.etalaseNo}: {pinnedItem.name}{pinnedItem.contoh ? ' (contoh)' : ''}
                </p>
                <p className="text-sm font-extrabold text-rose-600">{rupiah(pinnedItem.price)}
                  {pinnedItem.stock !== null && <span className="text-[11px] text-slate-500 font-normal"> · stok {pinnedItem.stock}</span>}
                </p>
              </div>
              <button
                onClick={() => setBasketMsg(`Keranjang kuning: etalase ${pinned} masuk keranjang (simulasi — checkout asli native di ${platform}).`)}
                className="bg-amber-400 hover:bg-amber-300 text-slate-900 rounded-xl px-3 py-2 text-xs font-bold flex items-center gap-1">
                <ShoppingBasket size={15} /> Keranjang
              </button>
            </div>
          </div>
          <div className="mt-3 bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
            <p className="text-[11px] uppercase tracking-wider text-cyan-400 font-semibold flex items-center gap-1">
              <Sparkles size={13} /> Sari {speaking ? '· bicara…' : ''}
            </p>
            <p className="text-sm text-slate-100 mt-1">“{hostLine}”</p>
            {basketMsg && <p className="text-xs text-amber-300 mt-2">{basketMsg}</p>}
            <p className="text-[11px] text-slate-500 mt-2">
              {mode === 'avatar3d'
                ? 'Avatar manusia 3D real-time (.glb) dengan suara Indonesia Neural TTS & lip-sync Web Audio (Rp0). Klik "Ganti File .GLB" di atas kapan saja untuk menukar model 3D baru.'
                : 'Foto realistis pre-render host; try-on per etalase butuh foto per produk.'}
            </p>
          </div>
        </div>

        {/* ETALASE + KOMENTAR */}
        <div className="col-span-12 md:col-span-4 flex flex-col gap-5">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
            <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider mb-3">
              Etalase {catalogSource === 'repo' ? '(katalog repo)' : '(8 contoh demo)'}
            </h3>
            <div className="grid grid-cols-2 gap-2">
              {items.map(item => (
                <button key={item.etalaseNo}
                  onClick={() => { setPinned(item.etalaseNo); setAction('SPIN_TRYON'); setNonce(n => n + 1); speak(`Etalase ${item.etalaseNo}, ${item.name}, ${rupiah(item.price)} kak!`); }}
                  className={`text-left rounded-xl border p-2.5 ${pinned === item.etalaseNo ? 'border-cyan-400 bg-slate-800' : 'border-slate-800 bg-slate-900/60'}`}>
                  <span className="inline-block w-6 h-6 rounded-md text-white text-[11px] font-bold text-center leading-6"
                    style={{ background: outfitForEtalase(item.etalaseNo).top }}>{item.etalaseNo}</span>
                  <p className="text-xs font-semibold text-slate-200 mt-1 truncate">{item.name}</p>
                  <p className="text-[11px] text-rose-400 font-bold">{rupiah(item.price)}</p>
                </button>
              ))}
            </div>
          </div>

          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4 flex-1 flex flex-col">
            <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider mb-3">Komentar Penonton</h3>
            <div className="flex-1 overflow-y-auto space-y-1.5 max-h-72 min-h-[120px]">
              {feed.length === 0 && <p className="text-xs text-slate-500">Kirim komentar tes di panel operator — avatar langsung bereaksi.</p>}
              {feed.map(c => (
                <div key={c.id} className="text-xs bg-slate-900/60 border border-slate-800 rounded-lg px-3 py-2">
                  <span className="font-bold text-slate-200">{c.viewer}</span>{' '}
                  <span className="text-slate-300">{c.text}</span>
                  <span className={`ml-2 font-mono text-[10px] ${c.verdict === 'REJECTED' ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {c.verdict === 'REJECTED' ? `DITOLAK/${c.rejectReason}` : c.intent}
                  </span>
                  {c.answer && <p className="text-cyan-300 mt-0.5">↳ {c.answer}</p>}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* PANEL OPERATOR / SISTEM */}
        <div className="col-span-12 md:col-span-4 flex flex-col gap-5">
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
            <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider mb-3">Panel Operator — Komentar Tes</h3>
            <form onSubmit={e => { e.preventDefault(); if (text.trim()) { sendComment(text.trim()); setText(''); } }}
              className="flex flex-col gap-2">
              <div className="flex gap-2">
                <select value={platform} onChange={e => setPlatform(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-2 text-xs text-slate-200">
                  <option>TikTok</option><option>Shopee</option>
                </select>
                <input value={viewerName} onChange={e => setViewerName(e.target.value)} placeholder="Nama viewer"
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200" />
              </div>
              <div className="flex gap-2">
                <input value={text} onChange={e => setText(e.target.value)}
                  placeholder='mis. "kak coba etalase 2"'
                  className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-500" />
                <button type="submit" className="p-2 bg-cyan-500 hover:bg-cyan-600 text-slate-900 rounded-lg"><Send size={16} /></button>
              </div>
            </form>
            <div className="flex flex-wrap gap-1.5 mt-3">
              {['kak coba etalase 2', 'harga etalase 1 berapa kak?', 'stok etalase 3 ready?', 'promo di https://spam.example.com', '🔥🔥🔥'].map(q => (
                <button key={q} onClick={() => sendComment(q)}
                  className="text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-full px-2.5 py-1">{q}</button>
              ))}
            </div>
          </div>

          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4">
            <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider mb-3">Panel Sistem — Pipeline</h3>
            {stats ? (
              <div className="text-xs font-mono text-slate-300 space-y-1">
                <p>Masuk {stats.total} · Lolos <span className="text-emerald-400">{stats.accepted}</span> · Ditolak <span className="text-rose-400">{stats.rejected}</span></p>
                <p>FAQ cache hit (0 token): <span className="text-cyan-400">{stats.faqCacheHits}</span> · Antre host: {stats.queuedForHost}</p>
                {Object.entries(stats.byRejectReason || {}).map(([k, v]: any) => <p key={k}>Tolak {k}: {v}</p>)}
                {Object.entries(stats.byIntent || {}).map(([k, v]: any) => <p key={k}>Intent {k}: {v}</p>)}
              </div>
            ) : <p className="text-xs text-slate-500">Memuat statistik…</p>}
            <p className="text-[11px] text-slate-500 mt-3">
              Log lengkap per komentar ada di halaman Live Chat (panel Pipeline Komentar).
              Antrean render try-on & pin atomic menyusul P2.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
