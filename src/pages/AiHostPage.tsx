import React, { useState, useEffect } from 'react';
import { Bot, Volume2, Repeat, Zap, ChevronDown, ChevronUp, Play, Square, SkipForward, RefreshCw } from 'lucide-react';
import { BroadcastSession } from '../types';
import { apiFetch } from '../utils/api';

interface AiHostPageProps {
  session: BroadcastSession;
  onToggleAi: () => void;
}

const SELLING_STEPS = ['HOOK', 'PROBLEM', 'SOLUTION', 'DEMO', 'PROMO', 'CTA'] as const;

export const AiHostPage: React.FC<AiHostPageProps> = ({ session, onToggleAi }) => {
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);
  const [loopStatus, setLoopStatus] = useState<any | null>(null);
  const [lastSpoken, setLastSpoken] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const fetchLoopStatus = () => {
    apiFetch('/api/selling-loop/status')
      .then(res => res.json())
      .then(data => {
        if (data.success) setLoopStatus(data);
      })
      .catch(() => {});
  };

  useEffect(() => {
    fetchLoopStatus();
    const timer = setInterval(fetchLoopStatus, 4000);
    return () => clearInterval(timer);
  }, []);

  const handleLoopAction = async (endpoint: string, body?: Record<string, any>) => {
    setIsBusy(true);
    try {
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
      });
      const data = await res.json();
      if (data.status) setLoopStatus({ success: true, ...data.status });
      if (data.result?.spokenText) setLastSpoken(data.result.spokenText);
    } catch (err) {
      console.error('[AiHostPage] Selling loop action error:', err);
    } finally {
      setIsBusy(false);
    }
  };

  const isLoopRunning = loopStatus?.status === 'RUNNING';
  const activeStep = loopStatus?.currentStep || 'HOOK';

  return (
    <div className="p-8 max-w-[1440px] mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-slate-100">AI Host Persona Engine</h2>
          <p className="text-xs text-slate-400">Zero-Cost Autonomous Selling Loop, Neural Lip-Sync, and Interruption Handling</p>
        </div>
        <button
          onClick={onToggleAi}
          className={`px-4 py-2 rounded-xl text-xs font-semibold border transition-all ${
            session.isAiHostOn
              ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
              : 'bg-cyan-500 hover:bg-cyan-400 text-slate-900 border-cyan-400 font-bold'
          }`}
        >
          {session.isAiHostOn ? 'Pause Autonomous Host' : 'Resume Autonomous Host'}
        </button>
      </div>

      <div className="grid grid-cols-12 gap-6 items-start">
        {/* Avatar Preview */}
        <div className="col-span-12 lg:col-span-5 bg-[#111827] border border-[#1E293B] rounded-2xl overflow-hidden p-6 space-y-4">
          <div className="aspect-[4/5] rounded-xl overflow-hidden relative bg-slate-950 border border-slate-800">
            <img
              src="https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=800&auto=format&fit=crop&q=80"
              alt="Sari Neural Presenter"
              className="w-full h-full object-cover"
            />
            <div className="absolute bottom-3 left-3 right-3 bg-black/70 backdrop-blur p-2.5 rounded-lg border border-white/10 flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200">Sari Neural v4</span>
              <span className="text-[11px] font-mono text-cyan-400">1080p60 WebRTC</span>
            </div>
          </div>
          <div className="text-xs text-slate-400 text-center">
            Zero-latency neural avatar with Indonesian broadcast cadence & active expression tracking.
          </div>
        </div>

        {/* Core Controls: Voice, State, Selling Loop, Interruption */}
        <div className="col-span-12 lg:col-span-7 space-y-4">
          {/* Voice Profile */}
          <div className="p-5 bg-[#111827] border border-[#1E293B] rounded-xl flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
                <Volume2 className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-xs font-semibold text-slate-200 uppercase tracking-wider">Voice Model</h4>
                <p className="text-sm font-bold text-slate-100 mt-0.5">Sari ID Warm Energy (Zero-Cost Cached TTS)</p>
                <span className="text-[11px] text-slate-400">
                  Audio cache: {loopStatus?.ttsCacheStats?.totalCached ?? 0} clips ({Math.round((loopStatus?.ttsCacheStats?.hitRate ?? 0) * 100)}% hit rate)
                </span>
              </div>
            </div>
            <span className="px-2.5 py-1 bg-slate-800 text-emerald-400 rounded text-xs font-mono font-semibold">
              FREE-ONLY SAFE
            </span>
          </div>

          {/* Current State */}
          <div className="p-5 bg-[#111827] border border-[#1E293B] rounded-xl flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                <Bot className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Current Host State</h4>
                <p className="text-base font-bold font-mono text-cyan-400 mt-0.5">{session.activeState}</p>
                <span className="text-[11px] text-slate-400">
                  SKU: {loopStatus?.currentSku || 'SKU-001'} • {loopStatus?.currentProductName || 'Serum X'}
                </span>
              </div>
            </div>
            <span className={`px-2.5 py-1 rounded text-xs font-mono border ${
              isLoopRunning
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-cyan-500/10 border-cyan-500/20 text-cyan-300'
            }`}>
              LOOP: {loopStatus?.status || 'STOPPED'}
            </span>
          </div>

          {/* Zero-Cost Selling Loop Controls */}
          <div className="p-5 bg-[#111827] border border-[#1E293B] rounded-xl space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-300 uppercase tracking-wider">
                <Repeat className="w-4 h-4 text-cyan-400" />
                <span>Zero-Cost Selling Loop (6-Step)</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={isBusy}
                  onClick={() => handleLoopAction(isLoopRunning ? '/api/selling-loop/stop' : '/api/selling-loop/start', { intervalMs: 12000, skipDelay: true })}
                  className={`flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold border transition-colors ${
                    isLoopRunning
                      ? 'bg-rose-950/80 hover:bg-rose-900 text-rose-300 border-rose-800'
                      : 'bg-emerald-950/80 hover:bg-emerald-900 text-emerald-300 border-emerald-800'
                  }`}
                >
                  {isLoopRunning ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  <span>{isLoopRunning ? 'Stop Loop' : 'Start Loop'}</span>
                </button>
                <button
                  disabled={isBusy}
                  onClick={() => handleLoopAction('/api/selling-loop/step', { skipDelay: true })}
                  className="flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700"
                >
                  <SkipForward className="w-3 h-3" />
                  <span>Run Step</span>
                </button>
                <button
                  disabled={isBusy}
                  onClick={() => handleLoopAction('/api/selling-loop/rotate')}
                  className="flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Next SKU</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center text-xs font-mono">
              {SELLING_STEPS.map((step, idx) => (
                <div
                  key={step}
                  className={`p-2 rounded-lg border ${
                    step === activeStep
                      ? 'bg-cyan-500/20 border-cyan-500 text-cyan-300 font-bold'
                      : 'bg-slate-900 border-slate-800 text-slate-400'
                  }`}
                >
                  <div className="text-[10px] text-slate-400 mb-0.5">0{idx + 1}</div>
                  <div>{step}</div>
                </div>
              ))}
            </div>

            {lastSpoken && (
              <div className="text-xs text-slate-300 bg-slate-900/70 p-3 rounded-lg border border-slate-800 leading-relaxed">
                <span className="text-cyan-400 font-mono text-[10px] uppercase mr-1.5">Last Spoken:</span>
                "{lastSpoken}"
              </div>
            )}
          </div>

          {/* Interruption Behavior */}
          <div className="p-5 bg-[#111827] border border-[#1E293B] rounded-xl space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-300 uppercase tracking-wider">
              <Zap className="w-4 h-4 text-amber-400" />
              <span>Interruption Behavior</span>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              When high-priority viewer queries are received, host pauses current pitch block, acknowledges viewer by name, answers grounded in verified facts, and resumes pitch without restarting.
            </p>
          </div>

          {/* Collapsible Advanced Configuration */}
          <div className="bg-[#111827] border border-[#1E293B] rounded-xl overflow-hidden">
            <button
              onClick={() => setIsAdvancedOpen(!isAdvancedOpen)}
              className="w-full p-4 flex items-center justify-between text-xs font-semibold text-slate-300 hover:bg-slate-800/50 transition-colors"
            >
              <span>Advanced Neural, Cache & Cost Guardrail Telemetry</span>
              {isAdvancedOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {isAdvancedOpen && (
              <div className="p-4 border-t border-[#1E293B] space-y-3 text-xs bg-slate-900/40">
                <div className="flex justify-between items-center text-slate-400">
                  <span>Cached Script Variations</span>
                  <span className="font-mono text-slate-200">{loopStatus?.scriptCacheStats?.cachedVariations ?? 0} scripts</span>
                </div>
                <div className="flex justify-between items-center text-slate-400">
                  <span>Gemini Free-Tier Calls Used</span>
                  <span className="font-mono text-emerald-400">{loopStatus?.costStats?.geminiCalls ?? 0} calls (Est. ${(loopStatus?.costStats?.estimatedCostUSD ?? 0).toFixed(2)})</span>
                </div>
                <div className="flex justify-between items-center text-slate-400">
                  <span>Product Rotations Completed</span>
                  <span className="font-mono text-cyan-400">{loopStatus?.productRotationCount ?? 0} rotations</span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
