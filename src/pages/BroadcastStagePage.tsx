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
  ShieldCheck
} from 'lucide-react';
import { BroadcastSession, ProductItem } from '../types';
import { liveSpeechPlayer } from '../utils/liveSpeech';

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
  engine: string;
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
  const [currentStep, setCurrentStep] = useState<string>('STANDBY');
  const [subtitle, setSubtitle] = useState<string>(
    'Klik "Mulai Selling Loop" atau ketik pertanyaan di bawah — Sari AI Host akan langsung menjawab dengan suara Bahasa Indonesia (100% Gratis).'
  );
  const [activeQuestion, setActiveQuestion] = useState<StageQuestion | null>(null);
  const [viewerInput, setViewerInput] = useState('');
  const [viewerName, setViewerName] = useState('Kak Rina');
  const [history, setHistory] = useState<StageQuestion[]>([]);

  const autoLoopRef = useRef(false);
  const answeringRef = useRef(false);
  const mutedRef = useRef(isMuted);

  useEffect(() => {
    mutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    return () => {
      autoLoopRef.current = false;
      liveSpeechPlayer.stop();
    };
  }, []);

  const speakText = async (text: string) => {
    const engine = await liveSpeechPlayer.speak(text, {
      voice: 'id-ID-GadisNeural',
      muted: mutedRef.current,
      onStart: () => setIsSpeaking(true),
      onEnd: () => setIsSpeaking(false)
    });
    setVoiceEngine(engine);
  };

  const runSingleSellingStep = async () => {
    if (answeringRef.current) return;
    try {
      const res = await fetch('/api/selling-loop/step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skipDelay: true })
      });
      const data = await res.json();
      if (data.success && data.result) {
        const spoken = data.result.spokenText;
        setCurrentStep(`${data.result.sku} • ${data.result.stepName}`);
        setActiveQuestion(null);
        setSubtitle(spoken);
        await speakText(spoken);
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
      await new Promise(resolve => setTimeout(resolve, 1800));
    }
  };

  const handleAskQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = viewerInput.trim();
    if (!q) return;

    setViewerInput('');
    answeringRef.current = true;
    setIsAnswering(true);
    liveSpeechPlayer.stop();

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: q,
          author: viewerName || 'Viewer',
          handle: `@${(viewerName || 'viewer').toLowerCase().replace(/\s+/g, '')}`,
          platform: 'TikTok',
          sku: currentProduct.sku,
          skipTtsDelay: true
        })
      });
      const data = await res.json();
      const reply =
        data.data?.generatedResponse ||
        data.data?.response ||
        `Halo ${viewerName}, untuk ${currentProduct.title} harganya Rp${currentProduct.basePrice.toLocaleString('id-ID')} dan stok ready ${currentProduct.totalStock} pcs ya kak!`;
      const intent = data.data?.detectedIntent || 'LIVE_QUESTION';

      setCurrentStep('ANSWERING VIEWER');
      setSubtitle(reply);

      const entry: StageQuestion = {
        author: viewerName || 'Viewer',
        question: q,
        reply,
        intent,
        engine: isMuted ? 'MUTED' : 'EDGE_NEURAL'
      };
      setActiveQuestion(entry);
      setHistory(prev => [entry, ...prev].slice(0, 8));

      await speakText(reply);
    } catch (err) {
      console.error('[BroadcastStage] Live Q&A error:', err);
    } finally {
      answeringRef.current = false;
      setIsAnswering(false);
    }
  };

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
            <span>Web Live Broadcast Stage (100% Free Cloud)</span>
          </h2>
          <p className="text-xs text-slate-400">
            AI Avatar bersuara & menjawab pertanyaan live langsung di Chrome (HP / Desktop) — tanpa OBS, tanpa biaya API.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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

      {/* Main Grid: Stage + Live Q&A Controls */}
      <div className="grid grid-cols-12 gap-6 items-start">
        {/* LEFT: AI Avatar Broadcast Canvas */}
        <div className="col-span-12 lg:col-span-6 flex justify-center">
          <div
            className={`relative w-full overflow-hidden rounded-2xl border-2 bg-slate-950 shadow-2xl transition-all ${
              isSpeaking ? 'border-cyan-400 shadow-cyan-500/20' : 'border-[#1E293B]'
            } ${aspect === '9:16' ? 'max-w-[380px] aspect-[9/16]' : 'aspect-video'}`}
          >
            {/* Avatar Image with Speaking Pulse */}
            <img
              src="https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=900&auto=format&fit=crop&q=85"
              alt="Sari AI Live Host"
              className={`w-full h-full object-cover transition-transform duration-500 ${
                isSpeaking ? 'scale-[1.03]' : 'scale-100 opacity-90'
              }`}
            />

            {/* Gradient Overlay */}
            <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-black/50" />

            {/* Top Live Badges */}
            <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="px-2.5 py-1 rounded-full bg-red-600 text-white text-[11px] font-bold flex items-center gap-1.5 shadow">
                  <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                  {isAutoLoop || session.isLive ? 'LIVE' : 'STAGE'}
                </span>
                <span className="px-2 py-1 rounded-full bg-black/60 backdrop-blur border border-white/10 text-[10px] font-mono text-cyan-300">
                  {currentStep}
                </span>
              </div>
              <span className="px-2 py-1 rounded-full bg-black/60 backdrop-blur border border-white/10 text-[10px] font-mono text-emerald-300">
                VOICE: {voiceEngine}
              </span>
            </div>

            {/* Speaking Waveform Visualizer */}
            {isSpeaking && (
              <div className="absolute top-14 left-3 flex items-end gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/20 backdrop-blur border border-cyan-400/40">
                <Sparkles className="w-3.5 h-3.5 text-cyan-300 mr-1" />
                {[12, 20, 14, 24, 16, 22, 10].map((h, i) => (
                  <span
                    key={i}
                    style={{ height: `${h}px`, animationDelay: `${i * 90}ms` }}
                    className="w-1 bg-cyan-300 rounded-full animate-pulse"
                  />
                ))}
                <span className="text-[10px] font-mono text-cyan-200 ml-1">SPEAKING</span>
              </div>
            )}

            {/* Active Viewer Question Popup */}
            {activeQuestion && (
              <div className="absolute bottom-40 left-3 right-3 bg-amber-500/20 backdrop-blur-md border border-amber-400/40 rounded-xl p-2.5 text-xs">
                <div className="text-[10px] font-mono text-amber-300 uppercase">
                  Menjawab {activeQuestion.author} ({activeQuestion.intent})
                </div>
                <div className="text-white font-medium mt-0.5">"{activeQuestion.question}"</div>
              </div>
            )}

            {/* Live Subtitle + Pinned Product */}
            <div className="absolute bottom-3 left-3 right-3 space-y-2.5">
              {/* Subtitle */}
              <div className="bg-black/75 backdrop-blur-md border border-white/10 rounded-xl p-3">
                <p className="text-xs sm:text-sm text-slate-100 leading-relaxed font-medium">
                  "{subtitle}"
                </p>
              </div>

              {/* Pinned Product Card */}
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

        {/* RIGHT: Mobile-Friendly Live Controls & Interactive Viewer Q&A */}
        <div className="col-span-12 lg:col-span-6 space-y-4">
          {/* Broadcast Playback Controls */}
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                Kontrol AI Host Live
              </h3>
              <span className="text-[11px] font-mono text-emerald-400">Rp0 Free-Only Active</span>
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
                <span>{isAutoLoop ? 'Stop Selling Loop' : 'Mulai Selling Loop'}</span>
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

          {/* Live Viewer Question Box */}
          <div className="bg-[#111827] border border-[#1E293B] rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-cyan-400 uppercase tracking-wider">
                Tanya AI Avatar Secara Live
              </h3>
              <span className="flex items-center gap-1 text-[11px] text-emerald-400">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>BPOM & Fact Grounded</span>
              </span>
            </div>

            {/* Quick question chips */}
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

            <form onSubmit={handleAskQuestion} className="space-y-2.5">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={viewerName}
                  onChange={(e) => setViewerName(e.target.value)}
                  placeholder="Nama viewer"
                  className="w-32 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none focus:border-cyan-500"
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
              </div>
            </form>

            {/* Recent Q&A History */}
            {history.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-800 max-h-56 overflow-y-auto">
                {history.map((item, idx) => (
                  <div key={idx} className="p-3 rounded-xl bg-slate-900/70 border border-slate-800 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-amber-300">{item.author}: "{item.question}"</span>
                      <span className="text-[10px] font-mono text-cyan-400">{item.intent}</span>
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
