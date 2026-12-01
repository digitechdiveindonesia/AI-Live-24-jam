import React, { useState, useEffect, useRef } from 'react';
import {
  Volume2,
  VolumeX,
  Play,
  Square,
  SkipForward,
  Send,
  Radio,
  Sparkles,
  Smartphone,
  Monitor,
  ShieldCheck,
  Film,
  Upload,
  Filter,
  Zap,
  AlertTriangle,
  KeyRound
} from 'lucide-react';
import { BroadcastSession, ProductItem } from '../types';
import { liveSpeechPlayer } from '../utils/liveSpeech';
import { saveLocalVideoBlob, loadLocalVideoBlobUrl, clearLocalVideoBlobs } from '../utils/localVideoStore';

interface BroadcastStagePageProps {
  session: BroadcastSession;
  currentProduct: ProductItem;
  onStartLive: () => void;
  onStopLive: () => void;
}

interface StageQuestion {
  author: string;
  question: string;
  reply: string;
  intent: string;
  mergedCount?: number;
  aiSource?: string;
}

interface AvatarVideos {
  idleUrl: string;
  talkingUrl: string;
  promoUrl: string;
}

const STORAGE_KEY = 'sarai_avatar_videos_v2';
const GEMINI_KEY_STORAGE = 'sarai_gemini_api_key_local';
const DEFAULT_VIDEOS: AvatarVideos = {
  idleUrl: '/sari-idle.mp4',
  talkingUrl: '/sari-talking.mp4',
  promoUrl: '/sari-talking.mp4'
};

function normalizeVideoUrl(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('dropbox.com') && trimmed.includes('dl=0')) {
    return trimmed.replace('dl=0', 'raw=1');
  }
  return trimmed;
}

export const BroadcastStagePage: React.FC<BroadcastStagePageProps> = ({
  session,
  currentProduct,
  onStartLive,
  onStopLive
}) => {
  const [aspect, setAspect] = useState<'9:16' | '16:9'>('9:16');
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isAutoLoop, setIsAutoLoop] = useState(false);
  const [isAnswering, setIsAnswering] = useState(false);
  const [voiceEngine, setVoiceEngine] = useState<string>('READY');
  const [lastAiSource, setLastAiSource] = useState<string>('READY');
  const [currentStep, setCurrentStep] = useState<string>('STANDBY');
  const [avatarState, setAvatarState] = useState<'IDLE' | 'TALKING' | 'PROMO'>('IDLE');
  const [videoNeedsTap, setVideoNeedsTap] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [subtitle, setSubtitle] = useState<string>(
    'Klik "Mulai Selling Loop" atau "Simulasi Banjir 8 Chat" — AI akan menyaring spam, menjawab 1 pertanyaan terbaik dengan video talking + suara Indonesia, dan otomatis lanjut loop MP4 jika kuota gratis harian mentok.'
  );
  const [activeQuestion, setActiveQuestion] = useState<StageQuestion | null>(null);
  const [viewerInput, setViewerInput] = useState('');
  const [viewerName, setViewerName] = useState('Kak Rina');
  const [history, setHistory] = useState<StageQuestion[]>([]);

  // Optional browser-local Gemini API Key (for instant live testing without waiting for Vercel env redeploy)
  const [localGeminiKey, setLocalGeminiKey] = useState<string>(() => {
    try {
      return localStorage.getItem(GEMINI_KEY_STORAGE) || '';
    } catch {
      return '';
    }
  });
  const [showKeyPanel, setShowKeyPanel] = useState(false);

  // Dual-state Video Avatar configuration (defaults to built-in H.264 MP4 studio loops)
  const [videos, setVideos] = useState<AvatarVideos>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          idleUrl: parsed.idleUrl || DEFAULT_VIDEOS.idleUrl,
          talkingUrl: parsed.talkingUrl || DEFAULT_VIDEOS.talkingUrl,
          promoUrl: parsed.promoUrl || DEFAULT_VIDEOS.promoUrl
        };
      }
    } catch {
      // ignore
    }
    return { ...DEFAULT_VIDEOS };
  });
  const [showVideoPanel, setShowVideoPanel] = useState(false);

  // Smart Q&A Picker & Gemini Quota state
  const [qaStatus, setQaStatus] = useState<any | null>(null);
  const [qaBanner, setQaBanner] = useState<string | null>(null);

  const autoLoopRef = useRef(false);
  const answeringRef = useRef(false);
  const mutedRef = useRef(isMuted);
  const idleVideoRef = useRef<HTMLVideoElement | null>(null);
  const talkingVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    mutedRef.current = isMuted;
  }, [isMuted]);

  const forcePlayVideos = () => {
    setVideoError(null);
    const refs = [idleVideoRef.current, talkingVideoRef.current];
    let anyBlocked = false;
    refs.forEach((el) => {
      if (!el) return;
      el.defaultMuted = true;
      el.muted = true;
      el.playsInline = true;
      el.play().catch(() => {
        anyBlocked = true;
        setVideoNeedsTap(true);
      });
    });
    if (!anyBlocked) setVideoNeedsTap(false);
  };

  useEffect(() => {
    const refs = [idleVideoRef.current, talkingVideoRef.current];
    refs.forEach((el) => {
      if (!el) return;
      el.defaultMuted = true;
      el.muted = true;
      el.playsInline = true;
      el.load();
      el.play()
        .then(() => setVideoNeedsTap(false))
        .catch(() => setVideoNeedsTap(true));
    });
  }, [videos.idleUrl, videos.talkingUrl, videos.promoUrl]);

  const fetchQaStatus = () => {
    fetch('/api/qa-picker/status')
      .then(res => res.json())
      .then(data => {
        if (data.success) setQaStatus(data);
      })
      .catch(() => {});
  };

  useEffect(() => {
    fetchQaStatus();
    // Restore user-uploaded MP4 blobs from IndexedDB (persists across refreshes at Rp0)
    Promise.all([
      loadLocalVideoBlobUrl('idleUrl'),
      loadLocalVideoBlobUrl('talkingUrl'),
      loadLocalVideoBlobUrl('promoUrl')
    ]).then(([idleBlob, talkingBlob, promoBlob]) => {
      if (idleBlob || talkingBlob || promoBlob) {
        setVideos(prev => ({
          idleUrl: idleBlob || prev.idleUrl,
          talkingUrl: talkingBlob || prev.talkingUrl,
          promoUrl: promoBlob || prev.promoUrl
        }));
      }
    }).catch(() => {});

    const timer = setInterval(fetchQaStatus, 4000);
    return () => {
      clearInterval(timer);
      autoLoopRef.current = false;
      liveSpeechPlayer.stop();
    };
  }, []);

  const persistVideos = (next: AvatarVideos) => {
    const normalized: AvatarVideos = {
      idleUrl: normalizeVideoUrl(next.idleUrl),
      talkingUrl: normalizeVideoUrl(next.talkingUrl),
      promoUrl: normalizeVideoUrl(next.promoUrl)
    };
    setVideoError(null);
    setVideos(normalized);
    try {
      const toSave: AvatarVideos = {
        idleUrl: normalized.idleUrl.startsWith('blob:') ? '' : normalized.idleUrl,
        talkingUrl: normalized.talkingUrl.startsWith('blob:') ? '' : normalized.talkingUrl,
        promoUrl: normalized.promoUrl.startsWith('blob:') ? '' : normalized.promoUrl
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave));
    } catch {
      // ignore
    }
  };

  const handleResetVideos = async () => {
    await clearLocalVideoBlobs();
    persistVideos({ ...DEFAULT_VIDEOS });
    setQaBanner('Kembali ke video bawaan Sari (studio clean loop).');
  };

  const handleSaveLocalGeminiKey = (val: string) => {
    setLocalGeminiKey(val);
    try {
      if (val.trim()) localStorage.setItem(GEMINI_KEY_STORAGE, val.trim());
      else localStorage.removeItem(GEMINI_KEY_STORAGE);
    } catch {
      // ignore
    }
  };

  const handleLocalVideoFile = async (slot: keyof AvatarVideos, file?: File | null) => {
    if (!file) return;
    const blobUrl = URL.createObjectURL(file);
    persistVideos({ ...videos, [slot]: blobUrl });
    await saveLocalVideoBlob(slot, file);
    setQaBanner(`Video ${slot.replace('Url', '').toUpperCase()} (${file.name}) tersimpan permanen di perangkat ini (IndexedDB, Rp0) — aman meski halaman di-refresh.`);
  };

  const speakText = async (text: string, targetState: 'TALKING' | 'PROMO' = 'TALKING') => {
    const engine = await liveSpeechPlayer.speak(text, {
      voice: 'id-ID-GadisNeural',
      muted: mutedRef.current,
      onStart: () => {
        setIsSpeaking(true);
        setAvatarState(targetState);
      },
      onEnd: () => {
        setIsSpeaking(false);
        setAvatarState('IDLE');
      }
    });
    setVoiceEngine(engine);
  };

  const tryAnswerQueuedBestQuestion = async (force: boolean = false): Promise<boolean> => {
    if (answeringRef.current) return false;
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (localGeminiKey.trim()) {
        headers['x-gemini-api-key'] = localGeminiKey.trim();
      }
      const res = await fetch('/api/qa-picker/pick', {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku: currentProduct.sku, force })
      });
      const data = await res.json();
      if (data.status) setQaStatus({ success: true, ...data.status });
      if (data.aiSource) setLastAiSource(data.aiModel ? `${data.aiSource} (${data.aiModel})` : data.aiSource);

      if (data.result?.mode === 'VIDEO_LOOP_ONLY') {
        setCurrentStep('MP4 VIDEO LOOP FALLBACK');
        setActiveQuestion(null);
        setSubtitle(data.result.reason);
        setQaBanner('Limit gratis harian Gemini mentok → otomatis masuk mode VIDEO LOOP MP4 (Rp0, live tetap jalan lancar).');
        setAvatarState(videos.promoUrl ? 'PROMO' : 'TALKING');
        return false;
      }

      if (data.result?.answered && data.result.winner && data.result.reply) {
        answeringRef.current = true;
        setIsAnswering(true);
        const winner = data.result.winner;
        const reply = data.result.reply;

        setCurrentStep(`Q&A PICKER • ${winner.category}`);
        setSubtitle(reply);
        setQaBanner(data.result.reason);

        const entry: StageQuestion = {
          author: winner.author,
          question: winner.text,
          reply,
          intent: winner.category,
          mergedCount: data.result.mergedDuplicates,
          aiSource: data.aiSource
        };
        setActiveQuestion(entry);
        setHistory(prev => [entry, ...prev].slice(0, 8));

        await speakText(reply, 'TALKING');
        answeringRef.current = false;
        setIsAnswering(false);
        return true;
      }

      if (force && data.result?.reason) {
        setQaBanner(data.result.reason);
      }
      return false;
    } catch (err) {
      console.error('[BroadcastStage] QA pick error:', err);
      answeringRef.current = false;
      setIsAnswering(false);
      return false;
    }
  };

  const runSingleSellingStep = async () => {
    if (answeringRef.current) return;

    // 1. If Smart Q&A has a worthy question ready (and cooldown passed), answer 1 selected question first
    if (qaStatus?.pendingCount > 0 && qaStatus?.config?.enabled) {
      const answered = await tryAnswerQueuedBestQuestion(false);
      if (answered) return;
    }

    // 2. If in VIDEO_LOOP_ONLY quota fallback, loop selling MP4 smoothly without calling Gemini
    if (qaStatus?.activeAiMode === 'VIDEO_LOOP_ONLY') {
      setCurrentStep('MP4 VIDEO LOOP (QUOTA SAFE)');
      setActiveQuestion(null);
      setAvatarState(videos.promoUrl ? 'PROMO' : 'TALKING');
      setSubtitle('Mode Hemat Kuota Aktif: AI sedang memutar loop video MP4 promo produk secara otomatis (0 biaya API).');
      await new Promise(resolve => setTimeout(resolve, 4500));
      return;
    }

    // 3. Normal zero-cost monologue step from authoritative Product DB
    try {
      const res = await fetch('/api/selling-loop/step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skipDelay: true })
      });
      const data = await res.json();
      if (data.success && data.result) {
        const stepName: string = data.result.stepName;
        const spoken: string = data.result.spokenText;
        const videoState = stepName === 'PROMO' || stepName === 'CTA' ? 'PROMO' : 'TALKING';
        setCurrentStep(`${data.result.sku} • ${stepName}`);
        setActiveQuestion(null);
        setSubtitle(spoken);
        await speakText(spoken, videoState);
      }
    } catch (err) {
      console.error('[BroadcastStage] Step error:', err);
    }
  };

  const toggleAutoLoop = async () => {
    if (autoLoopRef.current) {
      autoLoopRef.current = false;
      setIsAutoLoop(false);
      liveSpeechPlayer.stop();
      setIsSpeaking(false);
      setAvatarState('IDLE');
      return;
    }

    autoLoopRef.current = true;
    setIsAutoLoop(true);
    if (!session.isLive) {
      onStartLive();
    }

    while (autoLoopRef.current) {
      if (!answeringRef.current) {
        await runSingleSellingStep();
      }
      if (!autoLoopRef.current) break;
      await new Promise(resolve => setTimeout(resolve, 1600));
    }
  };

  const handleAskQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = viewerInput.trim();
    if (!q) return;

    setViewerInput('');
    // Enqueue into Smart Q&A Picker, then immediately evaluate (or enter VIDEO_LOOP_ONLY if quota hit)
    try {
      const enq = await fetch('/api/qa-picker/enqueue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          comments: [{ author: viewerName || 'Viewer', text: q, platform: 'TikTok' }]
        })
      });
      const enqData = await enq.json();
      if (enqData.status) setQaStatus({ success: true, ...enqData.status });

      if (enqData.result?.accepted === 0) {
        setQaBanner(
          enqData.result.filteredDuplicate > 0
            ? 'Pertanyaan serupa baru saja dijawab — dilewati otomatis untuk hemat kuota.'
            : 'Komentar terdeteksi spam/terlalu pendek — otomatis disaring.'
        );
        return;
      }

      liveSpeechPlayer.stop();
      await tryAnswerQueuedBestQuestion(true);
    } catch (err) {
      console.error('[BroadcastStage] Live Q&A error:', err);
    }
  };

  const handleSimulateBurst = async () => {
    try {
      const res = await fetch('/api/qa-picker/simulate-burst', { method: 'POST' });
      const data = await res.json();
      if (data.status) setQaStatus({ success: true, ...data.status });
      if (data.result) {
        setQaBanner(
          `8 chat masuk → ${data.result.filteredSpam} spam dibuang, ${data.result.accepted} lolos antrean. Memilih 1 pertanyaan skor tertinggi...`
        );
      }
      liveSpeechPlayer.stop();
      await tryAnswerQueuedBestQuestion(true);
    } catch (err) {
      console.error('[BroadcastStage] Simulate burst error:', err);
    }
  };

  const handleToggleSimulatedQuota = async () => {
    const nextExhausted = !qaStatus?.geminiQuota?.simulatedExhausted;
    try {
      const res = await fetch('/api/qa-picker/simulate-quota-limit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exhausted: nextExhausted })
      });
      const data = await res.json();
      if (data.status) setQaStatus({ success: true, ...data.status });
      if (nextExhausted) {
        liveSpeechPlayer.stop();
        setIsSpeaking(false);
        setAvatarState(videos.promoUrl ? 'PROMO' : 'TALKING');
        setCurrentStep('MP4 VIDEO LOOP FALLBACK');
        setSubtitle('Limit gratis harian Gemini mentok → otomatis lanjut looping video MP4 AI Host (Rp0, tanpa error).');
        setQaBanner('Simulasi Limit Harian Mentok AKTIF: Q&A dijeda & video AI MP4 terus looping gratis.');
      } else {
        setAvatarState('IDLE');
        setQaBanner('Kuota gratis kembali normal — Smart Q&A Picker aktif kembali.');
      }
    } catch {
      // ignore
    }
  };

  const handleUpdateQaConfig = async (patch: Record<string, any>) => {
    try {
      const res = await fetch('/api/qa-picker/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      const data = await res.json();
      if (data.status) setQaStatus({ success: true, ...data.status });
    } catch {
      // ignore
    }
  };

  // Resolve active video URL based on current avatar state
  const activeVideoUrl =
    avatarState === 'PROMO'
      ? (videos.promoUrl || videos.talkingUrl || videos.idleUrl)
      : avatarState === 'TALKING'
        ? (videos.talkingUrl || videos.idleUrl)
        : (videos.idleUrl || videos.talkingUrl);

  const isVideoLoopOnly = qaStatus?.activeAiMode === 'VIDEO_LOOP_ONLY';
  const quickQuestions = [
    'Harganya berapa kak?',
    'Aman buat kulit sensitif gak?',
    'Stoknya masih ada kak?',
    'Cara pakainya gimana?'
  ];

  return (
    <div className="p-4 sm:p-6 max-w-[1440px] mx-auto space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base sm:text-lg font-bold text-slate-100 flex items-center gap-2">
            <Radio className="w-5 h-5 text-red-500 animate-pulse" />
            <span>Web Live Stage — Video Avatar + Smart Q&A (Rp0)</span>
          </h2>
          <p className="text-xs text-slate-400">
            Dual-State Video MP4 (Idle/Talking/Promo) + Smart Q&A Picker + otomatis fallback ke Loop MP4 jika kuota harian Gemini mentok.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setShowKeyPanel(!showKeyPanel)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border ${
              localGeminiKey || qaStatus?.geminiQuota?.configured
                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                : showKeyPanel
                  ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                  : 'bg-slate-900 text-amber-300 border-slate-700 hover:bg-slate-800'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{localGeminiKey || qaStatus?.geminiQuota?.configured ? 'Gemini Key Ready' : 'Pasang Gemini Key'}</span>
          </button>

          <button
            onClick={() => setShowVideoPanel(!showVideoPanel)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border ${
              showVideoPanel
                ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                : 'bg-slate-900 text-cyan-300 border-slate-700 hover:bg-slate-800'
            }`}
          >
            <Film className="w-3.5 h-3.5" />
            <span>Video MP4 Avatar</span>
          </button>

          <div className="flex bg-slate-900 border border-slate-700 rounded-lg p-0.5 text-xs">
            <button
              onClick={() => setAspect('9:16')}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md ${
                aspect === '9:16' ? 'bg-cyan-500 text-slate-900 font-semibold' : 'text-slate-400'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span>9:16</span>
            </button>
            <button
              onClick={() => setAspect('16:9')}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md ${
                aspect === '16:9' ? 'bg-cyan-500 text-slate-900 font-semibold' : 'text-slate-400'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>16:9</span>
            </button>
          </div>

          <button
            onClick={() => {
              const next = !isMuted;
              setIsMuted(next);
              if (next) liveSpeechPlayer.stop();
            }}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border ${
              isMuted
                ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
            }`}
          >
            {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            <span>{isMuted ? 'Muted' : 'Audio ON'}</span>
          </button>
        </div>
      </div>

      {/* Collapsible Gemini Free-Tier Key Panel (Browser-local only, sent over HTTPS header) */}
      {showKeyPanel && (
        <div className="bg-[#111827] border border-emerald-500/30 rounded-2xl p-4 sm:p-5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-emerald-300 uppercase tracking-wider flex items-center gap-1.5">
                <KeyRound className="w-4 h-4" />
                <span>Gemini Free-Tier API Key (Langsung Hidup di Browser Ini)</span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Disimpan lokal di browser HP/PC ini saja (tidak disimpan di GitHub) & dikirim lewat HTTPS header untuk mengaktifkan model cepat <span className="font-mono text-cyan-300">gemini-flash-lite-latest</span>. Untuk permanen semua device, pasang juga di Vercel Env <span className="font-mono text-slate-300">GEMINI_API_KEY</span>.
              </p>
            </div>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-cyan-300">
              AI Source: {lastAiSource}
            </span>
          </div>
          <div className="flex gap-2">
            <input
              type="password"
              value={localGeminiKey}
              onChange={(e) => handleSaveLocalGeminiKey(e.target.value)}
              placeholder="Paste Gemini API Key gratis dari Google AI Studio..."
              className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200 font-mono focus:outline-none focus:border-emerald-500"
            />
            {localGeminiKey && (
              <button
                onClick={() => handleSaveLocalGeminiKey('')}
                className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-rose-300 border border-slate-700"
              >
                Hapus
              </button>
            )}
          </div>
        </div>
      )}

      {/* Collapsible Avatar Video Studio (MP4 URL or Local File Upload) */}
      {showVideoPanel && (
        <div className="bg-[#111827] border border-cyan-500/30 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-cyan-300 uppercase tracking-wider flex items-center gap-1.5">
                <Film className="w-4 h-4" />
                <span>Avatar Video Studio (Idle / Talking / Promo MP4)</span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Paste URL MP4 (Supabase Storage / Cloudinary Free) atau pilih langsung file MP4 dari HP/PC — 0 biaya server, otomatis ganti state saat AI berbicara.
              </p>
            </div>
            <button
              onClick={handleResetVideos}
              className="text-[11px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
            >
              Reset ke Video Bawaan Sari
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              { key: 'idleUrl' as const, label: '1. Idle Loop (Saat Jeda)', placeholder: '/sari-idle.mp4 atau https://...' },
              { key: 'talkingUrl' as const, label: '2. Talking Loop (Saat AI Jawab)', placeholder: '/sari-talking.mp4 atau https://...' },
              { key: 'promoUrl' as const, label: '3. Promo / CTA Loop (Opsional)', placeholder: '/sari-talking.mp4 atau https://...' }
            ].map((slot) => (
              <div key={slot.key} className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-200">{slot.label}</span>
                  {videos[slot.key] && (
                    <span className="text-[10px] font-mono text-emerald-400">
                      {videos[slot.key].startsWith('/sari-') ? 'DEFAULT MP4' : 'CUSTOM'}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={videos[slot.key].startsWith('blob:') ? '' : videos[slot.key]}
                  onChange={(e) => persistVideos({ ...videos, [slot.key]: e.target.value })}
                  placeholder={slot.placeholder}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                />
                <label className="flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 text-[11px] font-semibold cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Pilih Video dari HP/PC</span>
                  <input
                    type="file"
                    accept="video/*"
                    className="hidden"
                    onChange={(e) => {
                      handleLocalVideoFile(slot.key, e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Status Notice Banner */}
      {qaBanner && (
        <div className="p-3 rounded-xl bg-cyan-950/40 border border-cyan-500/30 text-xs text-cyan-200 flex items-center justify-between gap-2">
          <span>{qaBanner}</span>
          <button onClick={() => setQaBanner(null)} className="text-cyan-400 hover:text-cyan-200 text-[11px] shrink-0">
            Tutup
          </button>
        </div>
      )}

      {/* Video Error Notice */}
      {videoError && (
        <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-xs text-rose-200 flex items-center justify-between gap-2">
          <span>{videoError}</span>
          <button
            onClick={() => persistVideos({ ...DEFAULT_VIDEOS })}
            className="px-2.5 py-1 rounded bg-rose-800/80 hover:bg-rose-700 text-white text-[11px] shrink-0"
          >
            Pakai Video Default
          </button>
        </div>
      )}

      {/* Main Grid: Stage + Live Controls */}
      <div className="grid grid-cols-12 gap-6 items-start">
        {/* LEFT: Dual-State Zero-Flicker Crossfade Video Avatar Canvas */}
        <div className="col-span-12 lg:col-span-5 flex justify-center">
          <div
            onClick={forcePlayVideos}
            className={`relative w-full overflow-hidden rounded-2xl border-2 bg-slate-950 shadow-2xl transition-all cursor-pointer ${
              isVideoLoopOnly
                ? 'border-amber-400 shadow-amber-500/20'
                : isSpeaking
                  ? 'border-cyan-400 shadow-cyan-500/20'
                  : 'border-[#1E293B]'
            } ${aspect === '9:16' ? 'max-w-[380px] aspect-[9/16]' : 'aspect-video'}`}
          >
            {/* Layer 1: Idle Video Loop */}
            <video
              ref={idleVideoRef}
              src={videos.idleUrl || DEFAULT_VIDEOS.idleUrl}
              autoPlay
              loop
              muted
              playsInline
              preload="auto"
              onCanPlay={(e) => {
                const el = e.currentTarget;
                el.muted = true;
                el.play().then(() => setVideoNeedsTap(false)).catch(() => setVideoNeedsTap(true));
              }}
              onError={() =>
                setVideoError('Gagal memutar URL video Idle (pastikan link MP4 langsung / bukan halaman Google Drive, atau pilih file dari HP/PC).')
              }
              className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${
                avatarState === 'IDLE' ? 'opacity-100' : 'opacity-0'
              }`}
            />

            {/* Layer 2: Talking / Promo Video Loop (instant zero-flicker crossfade) */}
            <video
              ref={talkingVideoRef}
              src={
                avatarState === 'PROMO'
                  ? (videos.promoUrl || videos.talkingUrl || DEFAULT_VIDEOS.talkingUrl)
                  : (videos.talkingUrl || DEFAULT_VIDEOS.talkingUrl)
              }
              autoPlay
              loop
              muted
              playsInline
              preload="auto"
              onCanPlay={(e) => {
                const el = e.currentTarget;
                el.muted = true;
                el.play().then(() => setVideoNeedsTap(false)).catch(() => setVideoNeedsTap(true));
              }}
              onError={() =>
                setVideoError('Gagal memutar URL video Talking/Promo (pastikan format H.264 MP4 / pilih file langsung dari HP/PC).')
              }
              className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${
                avatarState !== 'IDLE' ? 'opacity-100' : 'opacity-0'
              }`}
            />

            {/* Tap-to-Play Overlay if Mobile Browser Battery-Saver Blocked Autoplay */}
            {videoNeedsTap && (
              <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/45 backdrop-blur-[2px]">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    forcePlayVideos();
                  }}
                  className="flex items-center gap-2 px-5 py-3 rounded-full bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-sm shadow-xl"
                >
                  <Play className="w-5 h-5 fill-current" />
                  <span>Tap untuk Play Video</span>
                </button>
              </div>
            )}

            {/* Gradient Overlay */}
            <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-black/50 pointer-events-none" />

            {/* Top Live Badges */}
            <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="px-2.5 py-1 rounded-full bg-red-600 text-white text-[11px] font-bold flex items-center gap-1.5 shadow">
                  <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                  {isAutoLoop || session.isLive ? 'LIVE' : 'STAGE'}
                </span>
                <span className="px-2 py-1 rounded-full bg-black/60 backdrop-blur border border-white/10 text-[10px] font-mono text-cyan-300">
                  {currentStep}
                </span>
              </div>
              <span className={`px-2 py-1 rounded-full bg-black/60 backdrop-blur border text-[10px] font-mono ${
                isVideoLoopOnly
                  ? 'border-amber-400/50 text-amber-300'
                  : 'border-white/10 text-emerald-300'
              }`}>
                MP4:{avatarState}
              </span>
            </div>

            {/* Speaking Waveform / Video Loop Badge */}
            {(isSpeaking || isVideoLoopOnly) && (
              <div className={`absolute top-14 left-3 flex items-end gap-1 px-2.5 py-1.5 rounded-lg backdrop-blur border ${
                isVideoLoopOnly
                  ? 'bg-amber-500/20 border-amber-400/40'
                  : 'bg-cyan-500/20 border-cyan-400/40'
              }`}>
                <Sparkles className={`w-3.5 h-3.5 mr-1 ${isVideoLoopOnly ? 'text-amber-300' : 'text-cyan-300'}`} />
                {[12, 20, 14, 24, 16, 22, 10].map((h, i) => (
                  <span
                    key={i}
                    style={{ height: `${h}px`, animationDelay: `${i * 90}ms` }}
                    className={`w-1 rounded-full animate-pulse ${isVideoLoopOnly ? 'bg-amber-300' : 'bg-cyan-300'}`}
                  />
                ))}
                <span className={`text-[10px] font-mono ml-1 ${isVideoLoopOnly ? 'text-amber-200' : 'text-cyan-200'}`}>
                  {isVideoLoopOnly ? 'MP4 LOOP SAFE' : `SPEAKING (${voiceEngine})`}
                </span>
              </div>
            )}

            {/* Active Viewer Question Popup */}
            {activeQuestion && (
              <div className="absolute bottom-40 left-3 right-3 bg-amber-500/20 backdrop-blur-md border border-amber-400/40 rounded-xl p-2.5 text-xs">
                <div className="flex items-center justify-between text-[10px] font-mono text-amber-300 uppercase">
                  <span>Menjawab {activeQuestion.author}</span>
                  {activeQuestion.mergedCount && activeQuestion.mergedCount > 0 ? (
                    <span>+{activeQuestion.mergedCount} chat serupa digabung</span>
                  ) : (
                    <span>{activeQuestion.intent}</span>
                  )}
                </div>
                <div className="text-white font-medium mt-0.5">"{activeQuestion.question}"</div>
              </div>
            )}

            {/* Live Subtitle + Pinned Product */}
            <div className="absolute bottom-3 left-3 right-3 space-y-2.5">
              <div className="bg-black/75 backdrop-blur-md border border-white/10 rounded-xl p-3">
                <p className="text-xs sm:text-sm text-slate-100 leading-relaxed font-medium">
                  "{subtitle}"
                </p>
              </div>

              <div className="bg-slate-900/90 backdrop-blur-md border border-slate-700/80 rounded-xl p-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <img
                    src={currentProduct.imageUrl}
                    alt={currentProduct.title}
                    className="w-10 h-10 rounded-lg object-cover border border-slate-700 shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-white truncate">{currentProduct.title}</div>
                    <div className="text-[10px] font-mono text-amber-300">
                      Stok: {currentProduct.totalStock} pcs • {currentProduct.sku}
                    </div>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-bold text-emerald-400 font-mono">
                    Rp{currentProduct.basePrice.toLocaleString('id-ID')}
                  </div>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-semibold">
                    Keranjang Kuning
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT: Controls + Smart Q&A Picker + Quota Fallback */}
        <div className="col-span-12 lg:col-span-7 space-y-4">
          {/* 1. Broadcast Playback Controls */}
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                Kontrol AI Host Live
              </h3>
              <span className={`text-[11px] font-mono px-2 py-0.5 rounded border ${
                isVideoLoopOnly
                  ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                  : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
              }`}>
                MODE: {qaStatus?.activeAiMode || 'LOCAL_RAG_FALLBACK'}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                onClick={toggleAutoLoop}
                className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-semibold border transition-all ${
                  isAutoLoop
                    ? 'bg-rose-950/80 hover:bg-rose-900 text-rose-300 border-rose-800'
                    : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 border-emerald-400'
                }`}
              >
                {isAutoLoop ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                <span>{isAutoLoop ? 'Stop Live Loop' : 'Mulai Selling Loop'}</span>
              </button>

              <button
                onClick={runSingleSellingStep}
                disabled={isAnswering}
                className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700"
              >
                <SkipForward className="w-4 h-4" />
                <span>Ucapkan 1 Step</span>
              </button>

              <button
                onClick={() => (session.isLive ? onStopLive() : onStartLive())}
                className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-semibold border ${
                  session.isLive
                    ? 'bg-red-500/10 text-red-400 border-red-500/30'
                    : 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30'
                }`}
              >
                <Radio className="w-4 h-4" />
                <span>{session.isLive ? 'End Session' : 'Start Session'}</span>
              </button>
            </div>
          </div>

          {/* 2. Smart Q&A Picker & Gemini Free-Tier Quota Guardrail */}
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-cyan-400 uppercase tracking-wider flex items-center gap-1.5">
                <Filter className="w-4 h-4" />
                <span>Smart Q&A Picker & Guardrail Kuota Gratis</span>
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                Gemini Free: {qaStatus?.geminiQuota?.callsToday ?? 0}/{qaStatus?.geminiQuota?.dailyBudget ?? 1000} RPD • {qaStatus?.geminiQuota?.callsInCurrentMinute ?? 0}/15 RPM
              </span>
            </div>

            {/* Stats Row */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div className="p-2.5 rounded-xl bg-slate-900/70 border border-slate-800">
                <div className="text-base font-bold font-mono text-cyan-400">{qaStatus?.pendingCount ?? 0}</div>
                <div className="text-[10px] text-slate-400">Antrean Layak</div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-900/70 border border-slate-800">
                <div className="text-base font-bold font-mono text-rose-400">{qaStatus?.stats?.totalFilteredSpam ?? 0}</div>
                <div className="text-[10px] text-slate-400">Spam Dibuang</div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-900/70 border border-slate-800">
                <div className="text-base font-bold font-mono text-amber-400">
                  {(qaStatus?.stats?.totalMergedDuplicates ?? 0) + (qaStatus?.stats?.totalFilteredDuplicate ?? 0)}
                </div>
                <div className="text-[10px] text-slate-400">Duplikat Digabung</div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-900/70 border border-slate-800">
                <div className="text-base font-bold font-mono text-emerald-400">{qaStatus?.stats?.totalAnswered ?? 0}</div>
                <div className="text-[10px] text-slate-400">Dijawab AI</div>
              </div>
            </div>

            {/* Config Controls: Cooldown + Fallback Mode */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 flex items-center justify-between gap-2">
                <span className="text-slate-300">Jawab 1 chat tiap:</span>
                <select
                  value={qaStatus?.config?.cooldownSec ?? 20}
                  onChange={(e) => handleUpdateQaConfig({ cooldownSec: Number(e.target.value) })}
                  className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-cyan-300"
                >
                  <option value={10}>10 detik</option>
                  <option value={20}>20 detik (Ideal)</option>
                  <option value={30}>30 detik</option>
                  <option value={60}>60 detik (Super Hemat)</option>
                </select>
              </div>

              <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 flex items-center justify-between gap-2">
                <span className="text-slate-300">Jika limit mentok:</span>
                <select
                  value={qaStatus?.config?.quotaFallbackMode ?? 'VIDEO_LOOP_ONLY'}
                  onChange={(e) => handleUpdateQaConfig({ quotaFallbackMode: e.target.value })}
                  className="bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs font-mono text-emerald-300"
                >
                  <option value="VIDEO_LOOP_ONLY">Loop MP4 AI (Rp0)</option>
                  <option value="RAG_CACHE_FALLBACK">Cache RAG Lokal (Rp0)</option>
                </select>
              </div>
            </div>

            {/* Action Buttons: Simulate Burst & Test Limit Mentok */}
            <div className="flex flex-wrap gap-2">
              <button
                onClick={handleSimulateBurst}
                disabled={isAnswering}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>Simulasi Banjir 8 Chat (Filter & Jawab Top 1)</span>
              </button>

              <button
                onClick={handleToggleSimulatedQuota}
                className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border ${
                  qaStatus?.geminiQuota?.simulatedExhausted
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border-slate-700'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>
                  {qaStatus?.geminiQuota?.simulatedExhausted
                    ? 'Reset Simulasi Limit'
                    : 'Tes Limit Mentok (Loop MP4)'}
                </span>
              </button>
            </div>
          </div>

          {/* 3. Live Viewer Question Input */}
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                Tes Pertanyaan Manual
              </h3>
              <span className="flex items-center gap-1 text-[11px] text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>BPOM & Fact Grounded</span>
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {quickQuestions.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setViewerInput(q)}
                  className="px-2.5 py-1 rounded-full bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-slate-300"
                >
                  {q}
                </button>
              ))}
            </div>

            <form onSubmit={handleAskQuestion} className="flex gap-2">
              <input
                type="text"
                value={viewerName}
                onChange={(e) => setViewerName(e.target.value)}
                placeholder="Nama viewer"
                className="w-28 sm:w-32 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
              />
              <input
                type="text"
                value={viewerInput}
                onChange={(e) => setViewerInput(e.target.value)}
                placeholder="Ketik pertanyaan viewer (AI langsung jawab bersuara)..."
                className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <button
                type="submit"
                disabled={isAnswering}
                className="px-3.5 py-2 bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold rounded-lg text-xs flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Kirim</span>
              </button>
            </form>

            {history.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-800 max-h-52 overflow-y-auto">
                {history.map((item, idx) => (
                  <div key={idx} className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-amber-300">{item.author}: "{item.question}"</span>
                      <span className="text-[10px] font-mono text-cyan-400 shrink-0">{item.intent}</span>
                    </div>
                    <p className="text-slate-300 leading-relaxed">Sari: "{item.reply}"</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
