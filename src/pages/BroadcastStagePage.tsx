import React, { useState, useEffect, useRef } from 'react';
import {
  Volume2,
  VolumeX,
  Play,
  Square,
  SkipForward,
  Send,
  Radio,
  Smartphone,
  Monitor,
  ShieldCheck,
  Film,
  Upload,
  Filter,
  Zap,
  AlertTriangle,
  KeyRound,
  Camera,
  Cpu,
  Package,
  Box,
  RotateCcw,
  Shirt
} from 'lucide-react';
import { BroadcastSession, ProductItem } from '../types';
import { liveSpeechPlayer } from '../utils/liveSpeech';
import {
  saveLocalVideoBlob,
  loadLocalVideoBlobUrl,
  deleteLocalVideoBlob,
  clearLocalVideoBlobs
} from '../utils/localVideoStore';
import { apiFetch } from '../utils/api';
import {
  Avatar3DStage,
  CameraPreset,
  AvatarOutfitVisibility,
  Avatar3DDiagnostics
} from '../components/Avatar3DStage';

interface BroadcastStagePageProps {
  session: BroadcastSession;
  products: ProductItem[];
  currentProduct: ProductItem;
  onSelectProduct: (product: ProductItem) => void;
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
  replyMode?: string;
}

const STAGE_MODE_STORAGE_KEY = 'sarai_stage_mode_v1';
const AVATAR_GLB_STORAGE_KEY = 'sarai_avatar_glb_url_v1';
const AVATAR_GLB_BLOB_SLOT = 'avatar:glb';
const DEFAULT_AVATAR_GLB = '/models/sari_host_avatar.glb';

const PRODUCT_VIDEOS_STORAGE_KEY = 'sarai_product_videos_v1';
const CLOUD_ENGINE_STORAGE_KEY = 'sarai_cloud_video_engine_v1';
// Kunci lama yang pernah disimpan di browser dibersihkan; secret kini hanya di server.
try {
  localStorage.removeItem('sarai_hf_token_local');
  localStorage.removeItem('sarai_gemini_api_key_local');
  localStorage.removeItem('sarai_cloud_video_api_v1');
} catch { /* ignore */ }
const DEFAULT_LOOP_VIDEO = '/sari-idle.mp4';

function normalizeVideoUrl(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('dropbox.com') && trimmed.includes('dl=0')) {
    return trimmed.replace('dl=0', 'raw=1');
  }
  return trimmed;
}

function supportsAnonymousCors(url: string): boolean {
  if (!url) return false;
  return (
    url.startsWith('/') ||
    url.startsWith('blob:') ||
    url.startsWith('data:') ||
    url.includes('cloudinary.com') ||
    url.includes('supabase.co') ||
    url.includes('r2.dev') ||
    url.includes('githubusercontent.com')
  );
}

export const BroadcastStagePage: React.FC<BroadcastStagePageProps> = ({
  session,
  products,
  currentProduct,
  onSelectProduct,
  onStartLive,
  onStopLive
}) => {
  const [stageMode, setStageMode] = useState<'avatar3d' | 'mp4'>(() => {
    try {
      const saved = localStorage.getItem(STAGE_MODE_STORAGE_KEY);
      if (saved === 'mp4' || saved === 'avatar3d') return saved;
    } catch {
      // ignore
    }
    return 'avatar3d';
  });

  // Hot-swappable 3D Avatar GLB state (default: /models/sari_host_avatar.glb, replaceable via Cloud URL or .glb upload)
  const [avatarGlbUrl, setAvatarGlbUrl] = useState<string>(() => {
    try {
      return localStorage.getItem(AVATAR_GLB_STORAGE_KEY) || DEFAULT_AVATAR_GLB;
    } catch {
      return DEFAULT_AVATAR_GLB;
    }
  });
  const [avatarGlbLabel, setAvatarGlbLabel] = useState<string>('sari_host_avatar.glb (Default)');
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('half');
  const [outfitVisibility, setOutfitVisibility] = useState<AvatarOutfitVisibility>({
    outfit_top: true,
    outfit_bottom: true,
    shoes: true,
    hair: true
  });
  const [topTintHex, setTopTintHex] = useState<string | null>(null);
  const [testExpression, setTestExpression] = useState<'neutral' | 'smile' | 'blink' | 'talk'>('neutral');
  const [avatarDiag, setAvatarDiag] = useState<Avatar3DDiagnostics | null>(null);
  const [showAvatarPanel, setShowAvatarPanel] = useState(false);

  const [aspect, setAspect] = useState<'9:16' | '16:9'>('9:16');
  const [isMuted, setIsMuted] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isAutoLoop, setIsAutoLoop] = useState(false);
  const [isAnswering, setIsAnswering] = useState(false);
  const [isGeneratingVideo, setIsGeneratingVideo] = useState(false);
  const [voiceEngine, setVoiceEngine] = useState<string>('READY');
  const [lastAiSource, setLastAiSource] = useState<string>('READY');
  const [currentStep, setCurrentStep] = useState<string>('3D AVATAR LIVE');
  const [videoNeedsTap, setVideoNeedsTap] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [subtitle, setSubtitle] = useState<string>(
    'Halo kak! Selamat datang di live kita hari ini. Avatar 3D ini sudah aktif 24 jam Rp0 dengan lip-sync suara AI langsung di browser — dan file .glb bisa diganti kapan saja dalam 1 klik!'
  );
  const [activeQuestion, setActiveQuestion] = useState<StageQuestion | null>(null);
  const [viewerInput, setViewerInput] = useState('');
  const [viewerName, setViewerName] = useState('Kak Rina');
  const [history, setHistory] = useState<StageQuestion[]>([]);

  // Per-Product MP4 Map: { 'SKU-001': 'https://res.cloudinary.com/...', ... }
  const [productVideoMap, setProductVideoMap] = useState<Record<string, string>>(() => {
    try {
      const saved = localStorage.getItem(PRODUCT_VIDEOS_STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return {};
  });

  // 100% Full-Cloud Last-Scene Video Engine
  const [cloudVideoEngine, setCloudVideoEngine] = useState<string>(() => {
    try {
      return localStorage.getItem(CLOUD_ENGINE_STORAGE_KEY) || 'huggingface_longcat';
    } catch {
      return 'huggingface_longcat';
    }
  });

  const [cloudStatus, setCloudStatus] = useState<{ hfTokenConfigured?: boolean; customWebhookConfigured?: boolean } | null>(null);

  // Last-Scene Capture + Generated Reply Video overlay state
  const [capturedLastFrame, setCapturedLastFrame] = useState<string | null>(null);
  const [pausedTimestamp, setPausedTimestamp] = useState<number>(0);
  const [generatedReplyVideoUrl, setGeneratedReplyVideoUrl] = useState<string | null>(null);
  const [isLoopPausedForQa, setIsLoopPausedForQa] = useState(false);

  const [showKeyPanel, setShowKeyPanel] = useState(false);
  const [showVideoPanel, setShowVideoPanel] = useState(false);

  // Smart Q&A Picker & Gemini Quota state
  const [qaStatus, setQaStatus] = useState<any | null>(null);
  const [qaBanner, setQaBanner] = useState<string | null>(null);

  const autoLoopRef = useRef(false);
  const answeringRef = useRef(false);
  const mutedRef = useRef(isMuted);
  const stageModeRef = useRef(stageMode);
  const loopVideoRef = useRef<HTMLVideoElement | null>(null);
  const replyVideoRef = useRef<HTMLVideoElement | null>(null);
  const savedLoopTimeRef = useRef<number>(0);

  const activeProductVideoUrl = productVideoMap[currentProduct.sku] || DEFAULT_LOOP_VIDEO;
  const hasCustomProductVideo = Boolean(productVideoMap[currentProduct.sku]);

  useEffect(() => {
    mutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    stageModeRef.current = stageMode;
    try {
      localStorage.setItem(STAGE_MODE_STORAGE_KEY, stageMode);
    } catch {
      // ignore
    }
  }, [stageMode]);

  // Hydrate custom uploaded .GLB from IndexedDB (if user uploaded one locally and no Cloud GLB URL overrides it)
  useEffect(() => {
    const savedCloudUrl = (() => {
      try { return localStorage.getItem(AVATAR_GLB_STORAGE_KEY) || ''; } catch { return ''; }
    })();
    if (savedCloudUrl && savedCloudUrl !== DEFAULT_AVATAR_GLB) {
      setAvatarGlbLabel('Cloud GLB URL');
      return;
    }
    loadLocalVideoBlobUrl(AVATAR_GLB_BLOB_SLOT)
      .then((blobUrl) => {
        if (blobUrl) {
          setAvatarGlbUrl(blobUrl);
          setAvatarGlbLabel('Custom .GLB (IndexedDB)');
        }
      })
      .catch(() => {});
  }, []);

  // Hydrate per-SKU local MP4 blobs from IndexedDB on mount
  useEffect(() => {
    const skus = products.map(p => p.sku);
    if (skus.length === 0) return;
    Promise.all(skus.map(async (sku) => ({ sku, url: await loadLocalVideoBlobUrl(`sku:${sku}`) })))
      .then((results) => {
        const restored: Record<string, string> = {};
        results.forEach(({ sku, url }) => {
          if (url) restored[sku] = url;
        });
        if (Object.keys(restored).length > 0) {
          setProductVideoMap(prev => {
            const merged = { ...prev };
            Object.entries(restored).forEach(([sku, url]) => {
              if (!merged[sku]) merged[sku] = url;
            });
            return merged;
          });
        }
      })
      .catch(() => {});
  }, [products.length]);

  // Force autoplay whenever active product or its MP4 changes (fixes React 18 muted autoplay bug)
  useEffect(() => {
    savedLoopTimeRef.current = 0;
    setPausedTimestamp(0);
    setCapturedLastFrame(null);
    const el = loopVideoRef.current;
    if (!el || isLoopPausedForQa) return;
    setVideoError(null);
    el.defaultMuted = true;
    el.muted = true;
    el.playsInline = true;
    el.load();
    el.play()
      .then(() => setVideoNeedsTap(false))
      .catch(() => setVideoNeedsTap(true));
  }, [activeProductVideoUrl, currentProduct.sku]);

  const forcePlayLoop = () => {
    setVideoError(null);
    const el = loopVideoRef.current;
    if (!el) return;
    el.defaultMuted = true;
    el.muted = true;
    el.playsInline = true;
    el.play()
      .then(() => setVideoNeedsTap(false))
      .catch(() => setVideoNeedsTap(true));
  };

  // Capture exact current frame from paused product loop <video>
  const captureLastSceneFromVideo = (): string | null => {
    const el = loopVideoRef.current;
    if (!el || el.videoWidth === 0 || el.videoHeight === 0) return null;
    try {
      const canvas = document.createElement('canvas');
      const targetW = Math.min(el.videoWidth, 540);
      const scale = targetW / el.videoWidth;
      canvas.width = targetW;
      canvas.height = Math.round(el.videoHeight * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.85);
    } catch {
      // Cross-origin video without CORS headers can't be drawn to canvas; gracefully return null
      return null;
    }
  };

  const pauseLoopAtLastScene = (): string | null => {
    const el = loopVideoRef.current;
    if (el) {
      el.pause();
      savedLoopTimeRef.current = el.currentTime || 0;
      setPausedTimestamp(savedLoopTimeRef.current);
    }
    setIsLoopPausedForQa(true);
    const frame = captureLastSceneFromVideo();
    setCapturedLastFrame(frame);
    return frame;
  };

  const resumeLoopFromLastScene = () => {
    setGeneratedReplyVideoUrl(null);
    setIsLoopPausedForQa(false);
    const el = loopVideoRef.current;
    if (el) {
      try {
        if (Number.isFinite(savedLoopTimeRef.current) && savedLoopTimeRef.current > 0 && savedLoopTimeRef.current < (el.duration || 999)) {
          el.currentTime = savedLoopTimeRef.current;
        }
      } catch {
        // ignore seek error
      }
      el.muted = true;
      el.play().catch(() => setVideoNeedsTap(true));
    }
  };

  const fetchQaStatus = () => {
    apiFetch('/api/qa-picker/status')
      .then(res => res.json())
      .then(data => {
        if (data.success) setQaStatus(data);
      })
      .catch(() => {});
  };

  useEffect(() => {
    fetchQaStatus();
    apiFetch('/api/avatar/cloud-status')
      .then(res => res.json())
      .then(data => {
        if (data.success) setCloudStatus(data);
      })
      .catch(() => {});
    const timer = setInterval(fetchQaStatus, 4000);
    return () => {
      clearInterval(timer);
      autoLoopRef.current = false;
      liveSpeechPlayer.stop();
    };
  }, []);

  const persistProductVideoUrl = (sku: string, rawUrl: string) => {
    const normalized = normalizeVideoUrl(rawUrl);
    setVideoError(null);
    setProductVideoMap(prev => {
      const next = { ...prev };
      if (normalized) next[sku] = normalized;
      else delete next[sku];

      try {
        const persistable: Record<string, string> = {};
        Object.entries(next).forEach(([k, v]) => {
          if (v && !v.startsWith('blob:')) persistable[k] = v;
        });
        localStorage.setItem(PRODUCT_VIDEOS_STORAGE_KEY, JSON.stringify(persistable));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleLocalProductVideoFile = async (sku: string, file?: File | null) => {
    if (!file) return;
    const blobUrl = URL.createObjectURL(file);
    persistProductVideoUrl(sku, blobUrl);
    await saveLocalVideoBlob(`sku:${sku}`, file);
    setQaBanner(`MP4 untuk ${sku} (${file.name}) siap diputar. Untuk sinkron lintas HP & Cloud, tempel link Cloudinary / Supabase Storage.`);
  };

  const handleResetAllVideos = async () => {
    await clearLocalVideoBlobs();
    setProductVideoMap({});
    try {
      localStorage.removeItem(PRODUCT_VIDEOS_STORAGE_KEY);
    } catch {
      // ignore
    }
    setQaBanner('Semua slot video produk direset ke default.');
  };

  const handleSaveCloudEngine = (val: string) => {
    setCloudVideoEngine(val);
    try {
      localStorage.setItem(CLOUD_ENGINE_STORAGE_KEY, val);
    } catch {
      // ignore
    }
  };

  const handleUploadGlbFile = async (file?: File | null) => {
    if (!file) return;
    const blobUrl = URL.createObjectURL(file);
    try {
      localStorage.removeItem(AVATAR_GLB_STORAGE_KEY);
    } catch {
      // ignore
    }
    await saveLocalVideoBlob(AVATAR_GLB_BLOB_SLOT, file);
    setAvatarGlbUrl(blobUrl);
    setAvatarGlbLabel(file.name);
    setStageMode('avatar3d');
    setQaBanner(`Model 3D baru "${file.name}" aktif langsung di stage & tersimpan di browser! Tidak suka? Upload lagi atau klik Reset Default kapan saja.`);
  };

  const handleSaveGlbUrl = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      await handleResetGlb();
      return;
    }
    await deleteLocalVideoBlob(AVATAR_GLB_BLOB_SLOT);
    try {
      localStorage.setItem(AVATAR_GLB_STORAGE_KEY, trimmed);
    } catch {
      // ignore
    }
    setAvatarGlbUrl(trimmed);
    setAvatarGlbLabel('Cloud GLB URL');
    setStageMode('avatar3d');
  };

  const handleResetGlb = async () => {
    await deleteLocalVideoBlob(AVATAR_GLB_BLOB_SLOT);
    try {
      localStorage.removeItem(AVATAR_GLB_STORAGE_KEY);
    } catch {
      // ignore
    }
    setAvatarGlbUrl(DEFAULT_AVATAR_GLB);
    setAvatarGlbLabel('sari_host_avatar.glb (Default)');
    setTopTintHex(null);
    setOutfitVisibility({ outfit_top: true, outfit_bottom: true, shoes: true, hair: true });
    setQaBanner('Avatar 3D dikembalikan ke model default (/models/sari_host_avatar.glb).');
  };

  const speakText = async (text: string) => {
    const engine = await liveSpeechPlayer.speak(text, {
      voice: 'id-ID-GadisNeural',
      muted: mutedRef.current,
      onStart: () => setIsSpeaking(true),
      onEnd: () => setIsSpeaking(false)
    });
    setVoiceEngine(engine);
  };

  const playGeneratedReplyVideo = (url: string): Promise<void> => {
    return new Promise((resolve) => {
      setGeneratedReplyVideoUrl(url);
      setTimeout(() => {
        const el = replyVideoRef.current;
        if (!el) {
          resolve();
          return;
        }
        el.muted = mutedRef.current;
        el.onended = () => resolve();
        el.onerror = () => resolve();
        el.play().catch(() => resolve());
      }, 60);
    });
  };

  const executeLastSceneReplyFlow = async (winner: { author: string; text: string; category: string }, reply: string, mergedCount: number, aiSource?: string) => {
    answeringRef.current = true;
    setIsAnswering(true);
    setSubtitle(reply);

    const entry: StageQuestion = {
      author: winner.author,
      question: winner.text,
      reply,
      intent: winner.category,
      mergedCount,
      aiSource
    };
    setActiveQuestion(entry);
    setHistory(prev => [entry, ...prev].slice(0, 8));

    // Mode Avatar 3D: langsung lip-sync 60fps real-time di browser (Rp0, 0 detik tunggu GPU!)
    if (stageModeRef.current === 'avatar3d') {
      setCurrentStep('3D AVATAR LIP-SYNC LIVE');
      await speakText(reply);
      setCurrentStep(`3D LIVE • ${currentProduct.sku}`);
      answeringRef.current = false;
      setIsAnswering(false);
      return;
    }

    // Mode MP4: 1. STOP/PAUSE Product MP4 Loop tepat di scene terakhir & capture Last Frame
    const lastFrame = pauseLoopAtLastScene();
    setCurrentStep(`LAST SCENE PAUSED (${savedLoopTimeRef.current.toFixed(1)}s)`);

    // 2. Render video lip-sync otomatis dari Last Scene di 100% Full-Cloud GPU (HuggingFace ZeroGPU Free / Cloud HTTPS API)
    let usedGeneratedVideo = false;
    try {
      setIsGeneratingVideo(true);
      const genHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
      const genRes = await apiFetch('/api/avatar/generate-reply', {
        method: 'POST',
        headers: genHeaders,
        body: JSON.stringify({
          sku: currentProduct.sku,
          lastFrameDataUrl: lastFrame,
          replyText: reply,
          engine: cloudVideoEngine,
        })
      });
      const genData = await genRes.json();

      let finalVideoUrl: string | null = genData.generatedVideoUrl || null;
      let statusMsg: string | null = genData.message || null;

      // Poll HuggingFace ZeroGPU Cloud SSE job across short Vercel-safe slices
      if (genData.success && genData.mode === 'CLOUD_GPU_PENDING' && genData.job) {
        setCurrentStep('RENDERING CLOUD ZEROGPU...');
        setQaBanner(genData.message || 'Rendering video Last Scene di HuggingFace ZeroGPU Cloud...');
        for (let attempt = 0; attempt < 5; attempt++) {
          const pollRes = await apiFetch('/api/avatar/generate-reply/poll', {
            method: 'POST',
            headers: genHeaders,
            body: JSON.stringify(genData.job)
          });
          const pollData = await pollRes.json();
          if (pollData.status === 'COMPLETE' && pollData.generatedVideoUrl) {
            finalVideoUrl = pollData.generatedVideoUrl;
            statusMsg = pollData.message;
            break;
          }
          if (pollData.status === 'FALLBACK') {
            statusMsg = pollData.message;
            break;
          }
        }
      }

      setIsGeneratingVideo(false);

      if (finalVideoUrl) {
        usedGeneratedVideo = true;
        setCurrentStep('PLAYING CLOUD LIP-SYNC MP4');
        setQaBanner(statusMsg || `Video lip-sync dari Last Scene (${savedLoopTimeRef.current.toFixed(1)}s) selesai dirender di Cloud GPU!`);
        await playGeneratedReplyVideo(finalVideoUrl);
      } else if (statusMsg) {
        setQaBanner(statusMsg);
      }
    } catch {
      setIsGeneratingVideo(false);
    }

    // 3. Jika mode Instan atau ZeroGPU fallback, tahan Last Scene + putar suara Neural TTS jawaban Gemini Live
    if (!usedGeneratedVideo) {
      setCurrentStep(`ANSWERING ON LAST SCENE (${savedLoopTimeRef.current.toFixed(1)}s)`);
      await speakText(reply);
    }

    // 4. Selesai jawab → otomatis lanjutkan Product MP4 Loop tepat dari detik terakhir saat pause!
    resumeLoopFromLastScene();
    setCurrentStep(`RESUMED ${currentProduct.sku} LOOP`);
    answeringRef.current = false;
    setIsAnswering(false);
  };

  const tryAnswerQueuedBestQuestion = async (force: boolean = false): Promise<boolean> => {
    if (answeringRef.current) return false;
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const res = await apiFetch('/api/qa-picker/pick', {
        method: 'POST',
        headers,
        body: JSON.stringify({ sku: currentProduct.sku, force })
      });
      const data = await res.json();
      if (data.status) setQaStatus({ success: true, ...data.status });
      if (data.aiSource) setLastAiSource(data.aiModel ? `${data.aiSource} (${data.aiModel})` : data.aiSource);

      if (data.result?.mode === 'VIDEO_LOOP_ONLY') {
        setCurrentStep(`${currentProduct.sku} MP4 LOOP SAFE`);
        setActiveQuestion(null);
        setSubtitle(data.result.reason);
        setQaBanner('Limit gratis harian Gemini mentok → otomatis lanjut looping MP4 produk tanpa jeda (Rp0).');
        resumeLoopFromLastScene();
        return false;
      }

      if (data.result?.answered && data.result.winner && data.result.reply) {
        await executeLastSceneReplyFlow(
          data.result.winner,
          data.result.reply,
          data.result.mergedDuplicates || 0,
          data.aiSource
        );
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

    if (qaStatus?.pendingCount > 0 && qaStatus?.config?.enabled) {
      const answered = await tryAnswerQueuedBestQuestion(false);
      if (answered) return;
    }

    if (qaStatus?.activeAiMode === 'VIDEO_LOOP_ONLY') {
      setCurrentStep(`${currentProduct.sku} MP4 LOOP (QUOTA SAFE)`);
      setActiveQuestion(null);
      setSubtitle(`Mode Hemat Kuota Aktif: memutar MP4 produk ${currentProduct.title} secara terus-menerus (Rp0).`);
      await new Promise(resolve => setTimeout(resolve, 4500));
      return;
    }

    try {
      const res = await apiFetch('/api/selling-loop/step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skipDelay: true, forceSku: currentProduct.sku })
      });
      const data = await res.json();
      if (data.success && data.result) {
        // Sync active product if selling loop rotated to next SKU
        const nextSku = data.result.sku;
        const matched = products.find(p => p.sku === nextSku);
        if (matched && matched.sku !== currentProduct.sku) {
          onSelectProduct(matched);
        }
        setCurrentStep(`${data.result.sku} • ${data.result.stepName}`);
        setActiveQuestion(null);
        setSubtitle(data.result.spokenText);
        await speakText(data.result.spokenText);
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
      resumeLoopFromLastScene();
      return;
    }

    autoLoopRef.current = true;
    setIsAutoLoop(true);
    if (!session.isLive) onStartLive();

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
    try {
      const enq = await apiFetch('/api/qa-picker/enqueue', {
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
      const res = await apiFetch('/api/qa-picker/simulate-burst', { method: 'POST' });
      const data = await res.json();
      if (data.status) setQaStatus({ success: true, ...data.status });
      if (data.result) {
        setQaBanner(
          `8 chat masuk → ${data.result.filteredSpam} spam dibuang, ${data.result.accepted} lolos. Pause MP4 di Last Scene & menjawab Top 1...`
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
      const res = await apiFetch('/api/qa-picker/simulate-quota-limit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exhausted: nextExhausted })
      });
      const data = await res.json();
      if (data.status) setQaStatus({ success: true, ...data.status });
      if (nextExhausted) {
        liveSpeechPlayer.stop();
        setIsSpeaking(false);
        resumeLoopFromLastScene();
        setCurrentStep(`${currentProduct.sku} MP4 LOOP FALLBACK`);
        setSubtitle('Limit gratis harian Gemini mentok → otomatis lanjut looping MP4 produk tanpa error (Rp0).');
        setQaBanner('Simulasi Limit Harian Mentok AKTIF: Q&A dijeda & video MP4 produk terus looping gratis.');
      } else {
        setQaBanner('Kuota gratis kembali normal — Smart Q&A Picker aktif kembali.');
      }
    } catch {
      // ignore
    }
  };

  const handleUpdateQaConfig = async (patch: Record<string, any>) => {
    try {
      const res = await apiFetch('/api/qa-picker/config', {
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
            <span>
              {stageMode === 'avatar3d'
                ? 'Live Stage — Avatar 3D Real-Time Lip-Sync (Rp0 24 Jam)'
                : 'Live Stage — Per-Product MP4 + Last-Scene Auto Reply'}
            </span>
          </h2>
          <p className="text-xs text-slate-400">
            {stageMode === 'avatar3d'
              ? '100% Full Cloud WebGL: Avatar 3D hidup otomatis (napas, kedip, senyum, lip-sync suara Gemini Live) & file .glb bisa diganti 1 klik kapan saja!'
              : '100% Full Cloud: Ganti produk → MP4 otomatis ikut berganti. Ada pertanyaan → MP4 pause & capture Last Scene → render di Cloud ZeroGPU Free / Audio Gemini Live → lanjut tepat dari detik terakhir!'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Primary Stage Mode Toggle: Avatar 3D WebGL vs Video MP4 */}
          <div className="flex bg-slate-900 border border-slate-700 rounded-lg p-0.5 text-xs">
            <button
              onClick={() => {
                setStageMode('avatar3d');
                setShowVideoPanel(false);
                setCurrentStep(`3D LIVE • ${currentProduct.sku}`);
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md transition-colors ${
                stageMode === 'avatar3d'
                  ? 'bg-emerald-500 text-slate-950 font-bold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Box className="w-3.5 h-3.5" />
              <span>Avatar 3D</span>
            </button>
            <button
              onClick={() => {
                setStageMode('mp4');
                setShowAvatarPanel(false);
                setCurrentStep(`${currentProduct.sku} MP4 LOOP`);
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md transition-colors ${
                stageMode === 'mp4'
                  ? 'bg-cyan-500 text-slate-950 font-bold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Film className="w-3.5 h-3.5" />
              <span>Video MP4</span>
            </button>
          </div>

          {stageMode === 'avatar3d' ? (
            <button
              onClick={() => setShowAvatarPanel(!showAvatarPanel)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                showAvatarPanel
                  ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                  : 'bg-slate-900 text-cyan-300 border-slate-700 hover:bg-slate-800'
              }`}
            >
              <Shirt className="w-3.5 h-3.5" />
              <span>Ganti .GLB & Outfit</span>
            </button>
          ) : (
            <button
              onClick={() => setShowVideoPanel(!showVideoPanel)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                showVideoPanel
                  ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                  : 'bg-slate-900 text-cyan-300 border-slate-700 hover:bg-slate-800'
              }`}
            >
              <Film className="w-3.5 h-3.5" />
              <span>MP4 per Produk & Cloud GPU</span>
            </button>
          )}

          <button
            onClick={() => setShowKeyPanel(!showKeyPanel)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border ${
              qaStatus?.geminiQuota?.configured
                ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                : 'bg-slate-900 text-amber-300 border-slate-700'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{qaStatus?.geminiQuota?.configured ? 'Gemini Live ON' : 'Gemini Key'}</span>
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

      {/* Collapsible Avatar 3D (.GLB) Hot-Swap, Camera & Outfit Panel */}
      {showAvatarPanel && stageMode === 'avatar3d' && (
        <div className="bg-[#111827] border border-emerald-500/30 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-emerald-300 uppercase tracking-wider flex items-center gap-1.5">
                <Box className="w-4 h-4" />
                <span>Avatar 3D (.GLB) — Ganti Model 1 Klik, Kamera & Outfit</span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Bisa langsung ganti file <code>.glb</code> baru dari perangkat (tersimpan otomatis di browser) atau tempel link Cloud <code>https://.../*.glb</code> tanpa ubah kode sama sekali. Drag di layar avatar untuk memutar, double-click untuk reset posisi.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {avatarDiag?.loaded && (
                <span className="text-[10px] font-mono px-2 py-1 rounded bg-slate-900 border border-slate-700 text-cyan-300">
                  {avatarDiag.boneCount} bones • {avatarDiag.blendshapeNames.length} morphs • {avatarDiag.triangleCount.toLocaleString('id-ID')} tris • {avatarDiag.heightMeters}m
                </span>
              )}
              <button
                onClick={handleResetGlb}
                className="flex items-center gap-1 text-[11px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Default</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
            {/* 1. Hot-swap GLB file or Cloud URL */}
            <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-slate-200">File 3D Aktif</span>
                <span className="font-mono text-emerald-300 truncate max-w-[170px]">{avatarGlbLabel}</span>
              </div>
              <input
                type="text"
                value={avatarGlbUrl.startsWith('blob:') || avatarGlbUrl === DEFAULT_AVATAR_GLB ? '' : avatarGlbUrl}
                onChange={(e) => handleSaveGlbUrl(e.target.value)}
                placeholder="https://.../avatar-baru.glb (opsional Cloud URL)"
                className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-200 font-mono"
              />
              <label className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>Upload / Ganti File .GLB Baru</span>
                <input
                  type="file"
                  accept=".glb,.gltf,model/gltf-binary"
                  className="hidden"
                  onChange={(e) => {
                    handleUploadGlbFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>

            {/* 2. Camera Framing & Expression Test */}
            <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-200">Framing Kamera</span>
                <div className="grid grid-cols-3 gap-1.5">
                  {([
                    ['half', 'Half-Body'],
                    ['closeup', 'Close-Up'],
                    ['full', 'Full Body']
                  ] as [CameraPreset, string][]).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setCameraPreset(key)}
                      className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold border ${
                        cameraPreset === key
                          ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                          : 'bg-slate-950 text-slate-300 border-slate-700 hover:bg-slate-800'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-200">Tes Blendshape Wajah</span>
                <div className="grid grid-cols-4 gap-1">
                  {([
                    ['neutral', 'Normal'],
                    ['smile', 'Senyum'],
                    ['blink', 'Kedip'],
                    ['talk', 'Bicara']
                  ] as ['neutral' | 'smile' | 'blink' | 'talk', string][]).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setTestExpression(key)}
                      className={`py-1 px-1.5 rounded-lg text-[10px] font-semibold border ${
                        testExpression === key
                          ? 'bg-amber-500 text-slate-950 border-amber-400'
                          : 'bg-slate-950 text-slate-300 border-slate-700 hover:bg-slate-800'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 3. Separate Mesh Outfit Controls & Top Blouse Color */}
            <div className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 space-y-2.5">
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-slate-200">Mesh Terpisah (Toggle)</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {([
                    ['outfit_top', 'outfit_top'],
                    ['outfit_bottom', 'outfit_bottom'],
                    ['shoes', 'shoes'],
                    ['hair', 'hair']
                  ] as [keyof AvatarOutfitVisibility, string][]).map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setOutfitVisibility(prev => ({ ...prev, [key]: !prev[key] }))}
                      className={`py-1 px-2 rounded-lg text-[10px] font-mono border ${
                        outfitVisibility[key]
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                          : 'bg-slate-950 text-slate-500 border-slate-800 line-through'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <span className="text-[11px] font-semibold text-slate-200">Tint Warna Blouse (`outfit_top`)</span>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: 'Merah Asli', hex: null, swatch: '#9b0f20' },
                    { label: 'Navy', hex: '#28457a', swatch: '#28457a' },
                    { label: 'Emerald', hex: '#1d6f5a', swatch: '#1d6f5a' },
                    { label: 'Gold', hex: '#c89b3c', swatch: '#c89b3c' },
                    { label: 'Hitam', hex: '#383840', swatch: '#26262c' }
                  ].map((c) => (
                    <button
                      key={c.label}
                      onClick={() => setTopTintHex(c.hex)}
                      title={c.label}
                      className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10px] border ${
                        topTintHex === c.hex
                          ? 'border-cyan-400 bg-cyan-500/20 text-white font-semibold'
                          : 'border-slate-700 bg-slate-950 text-slate-300'
                      }`}
                    >
                      <span className="w-2.5 h-2.5 rounded-full border border-white/30" style={{ backgroundColor: c.swatch }} />
                      <span>{c.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Collapsible Gemini Key Panel */}
      {showKeyPanel && (
        <div className="bg-[#111827] border border-emerald-500/30 rounded-2xl p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-emerald-300 uppercase tracking-wider flex items-center gap-1.5">
                <KeyRound className="w-4 h-4" />
                <span>Status Gemini Live ({qaStatus?.geminiQuota?.configured ? 'Diatur di server' : 'Belum diatur di server'})</span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {qaStatus?.geminiQuota?.configured
                  ? 'GEMINI_API_KEY sudah aktif permanen di Server Vercel (semua HP/PC otomatis tersambung).'
                  : 'GEMINI_API_KEY belum diatur. Set di Vercel Environment Variables lalu redeploy — kunci tidak pernah dimasukkan lewat browser.'}
              </p>
            </div>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-cyan-300">
              AI Source: {lastAiSource}
            </span>
          </div>
        </div>
      )}

      {/* Collapsible Per-Product MP4 Studio + GPU Last-Scene Worker */}
      {showVideoPanel && (
        <div className="bg-[#111827] border border-cyan-500/30 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-cyan-300 uppercase tracking-wider flex items-center gap-1.5">
                <Film className="w-4 h-4" />
                <span>Per-Product MP4 Library (Auto-Switch Saat Ganti Produk)</span>
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Pilih file MP4 langsung dari HP/PC (tersimpan di IndexedDB gratis) ATAU paste URL direct MP4 dari <strong>Cloudinary Free / Supabase Storage Free</strong> agar sinkron di semua device.
              </p>
            </div>
            <button
              onClick={handleResetAllVideos}
              className="text-[11px] px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
            >
              Reset Semua Slot
            </button>
          </div>

          {/* Per-SKU MP4 Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            {products.map((prod) => {
              const url = productVideoMap[prod.sku] || '';
              const isSelected = prod.sku === currentProduct.sku;
              return (
                <div
                  key={prod.sku}
                  className={`p-3 rounded-xl border space-y-2 ${
                    isSelected
                      ? 'bg-cyan-950/30 border-cyan-500/50'
                      : 'bg-slate-900/70 border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-xs">
                    <span className="font-bold text-slate-100 truncate">{prod.sku}</span>
                    <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                      url ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800 text-slate-400'
                    }`}>
                      {url ? (url.startsWith('blob:') ? 'LOCAL MP4' : 'CLOUD URL') : 'DEFAULT'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">{prod.title}</div>
                  <input
                    type="text"
                    value={url.startsWith('blob:') ? '' : url}
                    onChange={(e) => persistProductVideoUrl(prod.sku, e.target.value)}
                    placeholder="https://res.cloudinary.com/.../sku.mp4"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-200"
                  />
                  <div className="flex gap-1.5">
                    <label className="flex-1 flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 text-[11px] font-semibold cursor-pointer">
                      <Upload className="w-3 h-3" />
                      <span>Pilih MP4</span>
                      <input
                        type="file"
                        accept="video/*"
                        className="hidden"
                        onChange={(e) => {
                          handleLocalProductVideoFile(prod.sku, e.target.files?.[0]);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {!isSelected && (
                      <button
                        onClick={() => onSelectProduct(prod)}
                        className="px-2 py-1.5 rounded-lg bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 text-[11px] font-semibold"
                      >
                        Pakai
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 100% Full-Cloud Last-Scene Video Generator (HuggingFace ZeroGPU Free) */}
          <div className="p-3.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                <Cpu className="w-4 h-4" />
                <span>Full-Cloud Last-Scene Video Generator (100% Cloud — Rp0, Tanpa Hardware Lokal)</span>
              </div>
              <span className={`text-[10px] font-mono px-2 py-0.5 rounded ${
                cloudVideoEngine === 'audio_last_scene'
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : (cloudStatus?.hfTokenConfigured || (cloudVideoEngine === 'custom_cloud_webhook' && cloudStatus?.customWebhookConfigured))
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-amber-500/15 text-amber-300'
              }`}>
                {cloudVideoEngine === 'audio_last_scene'
                  ? 'CLOUD INSTAN (AUDIO + LAST SCENE)'
                  : cloudStatus?.hfTokenConfigured
                    ? 'HF ZEROGPU CLOUD READY'
                    : (cloudVideoEngine === 'custom_cloud_webhook' && cloudStatus?.customWebhookConfigured)
                      ? 'CUSTOM CLOUD API READY'
                      : 'BUTUH HF_TOKEN GRATIS (FALLBACK AUDIO)'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">Engine Cloud Video Balasan:</label>
                <select
                  value={cloudVideoEngine}
                  onChange={(e) => handleSaveCloudEngine(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-cyan-300 font-medium"
                >
                  <option value="huggingface_longcat">LongCat-Avatar 1.5 — HuggingFace ZeroGPU Free (Cepat, Rp0)</option>
                  <option value="huggingface_echomimic">EchoMimic — HuggingFace ZeroGPU Free (Rp0)</option>
                  <option value="audio_last_scene">Last Scene + Gemini Live Audio (Instan, Rp0)</option>
                  <option value="custom_cloud_webhook">Custom Cloud HTTPS API (Replicate / Modal / HF Space)</option>
                </select>
              </div>

              <div className="flex items-center text-[11px] text-slate-400 pt-4">
                {cloudVideoEngine === 'audio_last_scene'
                  ? 'Langsung tahan Last Scene + suara Gemini Live tanpa jeda render (Rp0).'
                  : cloudVideoEngine === 'custom_cloud_webhook'
                    ? (cloudStatus?.customWebhookConfigured ? 'VIDEO_GEN_WEBHOOK_URL sudah diatur di server.' : 'VIDEO_GEN_WEBHOOK_URL belum diatur di server (Vercel Environment Variables).')
                    : (cloudStatus?.hfTokenConfigured ? 'HF_TOKEN sudah diatur di server.' : 'HF_TOKEN belum diatur di server (Vercel Environment Variables).')}
              </div>
            </div>

            <p className="text-[11px] text-slate-400">
              100% Cloud: saat pertanyaan masuk, Vercel mengirim <span className="font-mono text-slate-300">Last Scene JPEG + Audio MP3 Sari</span> langsung ke <strong>HuggingFace ZeroGPU Cloud</strong> (atau otomatis fallback ke Last Scene + suara Gemini Live jika kuota harian ZeroGPU habis).
            </p>
          </div>
        </div>
      )}

      {/* Quick Per-Product Auto-Switch Strip */}
      <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-3 flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider flex items-center gap-1.5 px-1">
          <Package className="w-3.5 h-3.5 text-cyan-400" />
          <span>Ganti Produk (Auto-Switch MP4):</span>
        </span>
        {products.map((prod) => {
          const active = prod.sku === currentProduct.sku;
          const hasCustom = Boolean(productVideoMap[prod.sku]);
          return (
            <button
              key={prod.sku}
              onClick={() => {
                onSelectProduct(prod);
                if (stageMode === 'avatar3d') {
                  setCurrentStep(`3D LIVE • ${prod.sku}`);
                  setQaBanner(`Produk aktif diganti ke ${prod.title} (${prod.sku}) — konteks Gemini Live & keranjang kuning otomatis ter-update.`);
                } else {
                  setCurrentStep(`${prod.sku} MP4 ACTIVE`);
                  setQaBanner(`Pindah ke ${prod.title} (${prod.sku}) → otomatis memilih MP4 ${hasCustom ? 'khusus produk ini' : 'default'}.`);
                }
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all flex items-center gap-1.5 ${
                active
                  ? 'bg-cyan-500 text-slate-950 border-cyan-400 shadow'
                  : 'bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-700'
              }`}
            >
              <span>{prod.sku}</span>
              <span className="hidden sm:inline font-normal opacity-80">• {prod.title.split('–')[0].trim()}</span>
              {hasCustom && (
                <span className={`w-1.5 h-1.5 rounded-full ${active ? 'bg-slate-950' : 'bg-emerald-400'}`} />
              )}
            </button>
          );
        })}
      </div>

      {/* Banners */}
      {qaBanner && (
        <div className="p-3 rounded-xl bg-cyan-950/40 border border-cyan-500/30 text-xs text-cyan-200 flex items-center justify-between gap-2">
          <span>{qaBanner}</span>
          <button onClick={() => setQaBanner(null)} className="text-cyan-400 hover:text-cyan-200 text-[11px] shrink-0">
            Tutup
          </button>
        </div>
      )}

      {videoError && (
        <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-xs text-rose-200 flex items-center justify-between gap-2">
          <span>{videoError}</span>
          <button
            onClick={() => persistProductVideoUrl(currentProduct.sku, '')}
            className="px-2.5 py-1 rounded bg-rose-800/80 text-white text-[11px] shrink-0"
          >
            Pakai Default
          </button>
        </div>
      )}

      {/* Main Grid: Stage + Live Controls */}
      <div className="grid grid-cols-12 gap-6 items-start">
        {/* LEFT: Avatar 3D WebGL (Default Rp0 24h) OR Per-Product MP4 Loop */}
        <div className="col-span-12 lg:col-span-5 flex justify-center">
          <div
            onClick={stageMode === 'mp4' ? forcePlayLoop : undefined}
            className={`relative w-full overflow-hidden rounded-2xl border-2 bg-slate-950 shadow-2xl transition-all ${
              stageMode === 'mp4' ? 'cursor-pointer' : ''
            } ${
              isLoopPausedForQa
                ? 'border-amber-400 shadow-amber-500/20'
                : isSpeaking
                  ? 'border-cyan-400 shadow-cyan-500/20'
                  : 'border-[#1E293B]'
            } ${aspect === '9:16' ? 'max-w-[380px] aspect-[9/16]' : 'aspect-video'}`}
          >
            {stageMode === 'avatar3d' ? (
              <Avatar3DStage
                glbUrl={avatarGlbUrl}
                isSpeaking={isSpeaking}
                isAnswering={isAnswering}
                cameraPreset={cameraPreset}
                outfitVisibility={outfitVisibility}
                topTintHex={topTintHex}
                testExpression={testExpression}
                onDiagnostics={setAvatarDiag}
              />
            ) : (
              <>
                {/* Primary Per-Product Looping MP4 */}
                <video
                  ref={loopVideoRef}
                  src={activeProductVideoUrl}
                  crossOrigin={supportsAnonymousCors(activeProductVideoUrl) ? 'anonymous' : undefined}
                  autoPlay
                  loop
                  muted
                  playsInline
                  preload="auto"
                  onCanPlay={(e) => {
                    if (isLoopPausedForQa) return;
                    const el = e.currentTarget;
                    el.muted = true;
                    el.play().then(() => setVideoNeedsTap(false)).catch(() => setVideoNeedsTap(true));
                  }}
                  onError={() =>
                    setVideoError(`Gagal memutar video untuk ${currentProduct.sku}. Pastikan link adalah file .mp4 langsung (Cloudinary / Supabase Storage) atau pilih file dari HP/PC.`)
                  }
                  className="absolute inset-0 w-full h-full object-cover"
                />

                {/* Generated Last-Scene Lip-Sync Reply MP4 Overlay (when GPU worker returns a rendered MP4) */}
                {generatedReplyVideoUrl && (
                  <video
                    ref={replyVideoRef}
                    src={generatedReplyVideoUrl}
                    playsInline
                    className="absolute inset-0 z-10 w-full h-full object-cover"
                  />
                )}

                {/* Tap-to-Play Overlay if Mobile Browser Blocked Autoplay */}
                {videoNeedsTap && !isLoopPausedForQa && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/45 backdrop-blur-[2px]">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        forcePlayLoop();
                      }}
                      className="flex items-center gap-2 px-5 py-3 rounded-full bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-sm shadow-xl"
                    >
                      <Play className="w-5 h-5 fill-current" />
                      <span>Tap untuk Play Video</span>
                    </button>
                  </div>
                )}
              </>
            )}

            {/* Gradient Overlay (pointer-events-none so 3D drag orbit works smoothly) */}
            <div className="absolute inset-0 z-10 bg-gradient-to-t from-black/85 via-transparent to-black/45 pointer-events-none" />

            {/* Top Badges */}
            <div className="absolute top-3 left-3 right-3 z-20 flex items-center justify-between gap-2 pointer-events-none">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="px-2.5 py-1 rounded-full bg-red-600 text-white text-[11px] font-bold flex items-center gap-1.5 shadow">
                  <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                  {isAutoLoop || session.isLive ? 'LIVE' : 'STAGE'}
                </span>
                <span className="px-2 py-1 rounded-full bg-black/60 backdrop-blur border border-white/10 text-[10px] font-mono text-cyan-300">
                  {currentStep}
                </span>
              </div>
              <span className="px-2 py-1 rounded-full bg-black/60 backdrop-blur border border-white/10 text-[10px] font-mono text-emerald-300">
                {stageMode === 'avatar3d'
                  ? (avatarDiag?.loaded ? `3D:${avatarDiag.blendshapeNames.length}M` : '3D:GLB')
                  : (hasCustomProductVideo ? `MP4:${currentProduct.sku}` : 'MP4:DEFAULT')}
              </span>
            </div>

            {/* Last-Scene Capture / Speaking / GPU Rendering Indicator */}
            {(isLoopPausedForQa || isSpeaking || isGeneratingVideo) && (
              <div className="absolute top-14 left-3 z-20 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-black/70 backdrop-blur border border-cyan-400/40 pointer-events-none">
                {capturedLastFrame && isLoopPausedForQa && stageMode === 'mp4' && (
                  <img
                    src={capturedLastFrame}
                    alt="Last Scene"
                    className="w-6 h-8 rounded object-cover border border-amber-400"
                  />
                )}
                <div className="text-[10px] font-mono">
                  <div className="text-amber-300 flex items-center gap-1">
                    <Camera className="w-3 h-3" />
                    <span>
                      {isGeneratingVideo
                        ? 'RENDERING LAST-SCENE VIDEO...'
                        : isLoopPausedForQa && stageMode === 'mp4'
                          ? `PAUSED @ ${pausedTimestamp.toFixed(1)}s (LAST SCENE)`
                          : `LIP-SYNC (${voiceEngine})`}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Active Viewer Question Popup */}
            {activeQuestion && (
              <div className="absolute bottom-40 left-3 right-3 z-20 bg-amber-500/20 backdrop-blur-md border border-amber-400/40 rounded-xl p-2.5 text-xs">
                <div className="flex items-center justify-between text-[10px] font-mono text-amber-300 uppercase">
                  <span>Menjawab {activeQuestion.author}</span>
                  {activeQuestion.mergedCount && activeQuestion.mergedCount > 0 ? (
                    <span>+{activeQuestion.mergedCount} chat serupa digabung</span>
                  ) : (
                    <span>{activeQuestion.aiSource || activeQuestion.intent}</span>
                  )}
                </div>
                <div className="text-white font-medium mt-0.5">"{activeQuestion.question}"</div>
              </div>
            )}

            {/* Subtitle + Pinned Product */}
            <div className="absolute bottom-3 left-3 right-3 z-20 space-y-2.5">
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

        {/* RIGHT: Controls + Smart Q&A Picker + Manual Q&A */}
        <div className="col-span-12 lg:col-span-7 space-y-4">
          {/* 1. Broadcast Controls */}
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
                MODE: {qaStatus?.activeAiMode || 'GEMINI_FREE_TIER'}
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

          {/* 2. Smart Q&A Picker & Quota Guardrail */}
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
                  <option value="VIDEO_LOOP_ONLY">Loop MP4 Produk (Rp0)</option>
                  <option value="RAG_CACHE_FALLBACK">Cache RAG Lokal (Rp0)</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                onClick={handleSimulateBurst}
                disabled={isAnswering}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>Simulasi Banjir 8 Chat (Pause → Jawab → Resume)</span>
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
                Tanya AI Sekarang (Pause MP4 → Last Scene → Jawab → Resume)
              </h3>
              <span className="flex items-center gap-1 text-[11px] text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Gemini Live + BPOM</span>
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
                placeholder="Ketik pertanyaan viewer (MP4 stop di last scene & AI jawab)..."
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
                      <span className="text-[10px] font-mono text-cyan-400 shrink-0">{item.aiSource || item.intent}</span>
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
