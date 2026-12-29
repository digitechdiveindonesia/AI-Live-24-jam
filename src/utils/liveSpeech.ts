import { apiFetch } from './api';
/**
 * Free Indonesian Live Speech Engine for Chrome Mobile & Desktop.
 * 1. Primary: Backend Edge Neural TTS (/api/tts/speak -> id-ID-GadisNeural MP3, cached, Rp0).
 * 2. Fallback: Browser Web Speech API (window.speechSynthesis, id-ID, Rp0).
 * 3. Real-time Audio Energy & Vowel Band Telemetry for 60fps 3D Avatar Lip-Sync.
 */

export interface SpeakOptions {
  voice?: string;
  rate?: number;
  muted?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (err: string) => void;
}

export interface SpeechTelemetry {
  speaking: boolean;
  energy: number;
  lowBand: number;
  midBand: number;
  highBand: number;
  currentText: string;
}

class LiveSpeechPlayer {
  private currentAudio: HTMLAudioElement | null = null;
  private isSpeakingNow: boolean = false;
  private currentText: string = '';
  private speechStartedAt: number = 0;
  private audioUrlCache: Map<string, string> = new Map();

  // Web Audio real-time analyser for accurate MP3 lip-sync
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private isUsingAnalyser: boolean = false;

  public isSpeaking(): boolean {
    return this.isSpeakingNow;
  }

  public getSpeechTelemetry(): SpeechTelemetry {
    if (!this.isSpeakingNow) {
      return { speaking: false, energy: 0, lowBand: 0, midBand: 0, highBand: 0, currentText: '' };
    }

    if (this.isUsingAnalyser && this.analyser && this.freqData) {
      try {
        this.analyser.getByteFrequencyData(this.freqData);
        const len = this.freqData.length;
        // Sample vocal frequency bands (bins 1..48 out of 128 at 48kHz ~ 180Hz-9kHz)
        let low = 0;
        let mid = 0;
        let high = 0;
        const lowEnd = Math.min(8, len);
        const midEnd = Math.min(24, len);
        const highEnd = Math.min(48, len);
        for (let i = 1; i < lowEnd; i++) low += this.freqData[i];
        for (let i = lowEnd; i < midEnd; i++) mid += this.freqData[i];
        for (let i = midEnd; i < highEnd; i++) high += this.freqData[i];

        const lowN = Math.min(1, (low / Math.max(1, lowEnd - 1)) / 165);
        const midN = Math.min(1, (mid / Math.max(1, midEnd - lowEnd)) / 145);
        const highN = Math.min(1, (high / Math.max(1, highEnd - midEnd)) / 120);
        const energy = Math.min(1, lowN * 0.42 + midN * 0.43 + highN * 0.15);
        return {
          speaking: true,
          energy,
          lowBand: lowN,
          midBand: midN,
          highBand: highN,
          currentText: this.currentText
        };
      } catch {
        // Fall through to cadence envelope
      }
    }

    // Natural Indonesian syllable cadence envelope fallback (Web Speech API / muted mode)
    const t = (performance.now() - this.speechStartedAt) / 1000;
    const text = this.currentText.toLowerCase();
    const charIdx = Math.floor(t * 14) % Math.max(1, text.length);
    const ch = text[charIdx] || 'a';
    const pulse = 0.5 + 0.5 * Math.sin(t * 18.5) * Math.cos(t * 7.3);
    const pauseGate = Math.sin(t * 2.4) > -0.65 ? 1.0 : 0.15;
    const energy = Math.min(1, (0.22 + 0.65 * pulse) * pauseGate);

    const isA = ch === 'a';
    const isE = ch === 'e' || ch === 'i';
    const isO = ch === 'o' || ch === 'u';
    return {
      speaking: true,
      energy,
      lowBand: energy * (isO ? 1.0 : 0.45),
      midBand: energy * (isA ? 1.0 : 0.65),
      highBand: energy * (isE ? 1.0 : 0.4),
      currentText: this.currentText
    };
  }

  private detachAudioGraph(): void {
    this.isUsingAnalyser = false;
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
  }

  private attachAudioAnalyser(audio: HTMLAudioElement): void {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.audioCtx) {
        this.audioCtx = new AudioCtx();
      }
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }
      if (!this.analyser) {
        this.analyser = this.audioCtx.createAnalyser();
        this.analyser.fftSize = 256;
        this.analyser.smoothingTimeConstant = 0.55;
        this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      }
      this.detachAudioGraph();
      this.sourceNode = this.audioCtx.createMediaElementSource(audio);
      this.sourceNode.connect(this.analyser);
      this.analyser.connect(this.audioCtx.destination);
      this.isUsingAnalyser = true;
    } catch {
      this.isUsingAnalyser = false;
    }
  }

  public stop(): void {
    this.detachAudioGraph();
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
      } catch {
        // ignore
      }
      this.currentAudio = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    this.isSpeakingNow = false;
    this.currentText = '';
  }

  public async speak(text: string, options: SpeakOptions = {}): Promise<'EDGE_NEURAL' | 'WEB_SPEECH' | 'MUTED'> {
    const cleanText = (text || '').trim();
    if (!cleanText) return 'MUTED';

    this.stop();
    this.currentText = cleanText;
    this.speechStartedAt = performance.now();

    if (options.muted) {
      this.isSpeakingNow = true;
      options.onStart?.();
      const simulatedMs = Math.min(Math.max(cleanText.length * 45, 1800), 6500);
      await new Promise(resolve => setTimeout(resolve, simulatedMs));
      this.isSpeakingNow = false;
      this.currentText = '';
      options.onEnd?.();
      return 'MUTED';
    }

    const voice = options.voice || 'id-ID-GadisNeural';
    const cacheKey = `${voice}:${cleanText}`;

    // Try Edge Neural TTS MP3 from backend first
    try {
      let audioUrl = this.audioUrlCache.get(cacheKey);
      if (!audioUrl) {
        const res = await apiFetch('/api/tts/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: cleanText, voice })
        });
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('audio')) {
          const blob = await res.blob();
          audioUrl = URL.createObjectURL(blob);
          this.audioUrlCache.set(cacheKey, audioUrl);
        }
      }

      if (audioUrl) {
        await this.playAudioUrl(audioUrl, options);
        return 'EDGE_NEURAL';
      }
    } catch {
      // Fall back to Browser Web Speech API below
    }

    // Fallback: Browser Web Speech API (100% Free, works offline/mobile Chrome)
    const usedWebSpeech = await this.speakWithWebSpeech(cleanText, options);
    if (usedWebSpeech) {
      return 'WEB_SPEECH';
    }

    // Final silent timing fallback so avatar animation still completes cleanly
    this.isSpeakingNow = true;
    this.speechStartedAt = performance.now();
    options.onStart?.();
    await new Promise(resolve => setTimeout(resolve, Math.min(Math.max(cleanText.length * 45, 1500), 5000)));
    this.isSpeakingNow = false;
    this.currentText = '';
    options.onEnd?.();
    return 'MUTED';
  }

  private playAudioUrl(url: string, options: SpeakOptions): Promise<void> {
    return new Promise((resolve, reject) => {
      const audio = new Audio(url);
      audio.crossOrigin = 'anonymous';
      this.currentAudio = audio;
      audio.playbackRate = options.rate || 1.0;

      this.attachAudioAnalyser(audio);

      audio.onplay = () => {
        this.isSpeakingNow = true;
        this.speechStartedAt = performance.now();
        options.onStart?.();
      };

      audio.onended = () => {
        this.detachAudioGraph();
        this.isSpeakingNow = false;
        this.currentText = '';
        this.currentAudio = null;
        options.onEnd?.();
        resolve();
      };

      audio.onerror = () => {
        this.detachAudioGraph();
        this.isSpeakingNow = false;
        this.currentText = '';
        this.currentAudio = null;
        reject(new Error('Audio playback failed'));
      };

      audio.play().catch((err) => {
        this.detachAudioGraph();
        this.isSpeakingNow = false;
        this.currentText = '';
        this.currentAudio = null;
        reject(err);
      });
    });
  }

  private speakWithWebSpeech(text: string, options: SpeakOptions): Promise<boolean> {
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resolve(false);
        return;
      }

      try {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = 'id-ID';
        utterance.rate = options.rate || 1.02;
        utterance.pitch = 1.05;

        const voices = window.speechSynthesis.getVoices();
        const idVoice = voices.find(v => v.lang.toLowerCase().startsWith('id'));
        if (idVoice) utterance.voice = idVoice;

        utterance.onstart = () => {
          this.isSpeakingNow = true;
          this.speechStartedAt = performance.now();
          options.onStart?.();
        };

        utterance.onend = () => {
          this.isSpeakingNow = false;
          this.currentText = '';
          options.onEnd?.();
          resolve(true);
        };

        utterance.onerror = () => {
          this.isSpeakingNow = false;
          this.currentText = '';
          options.onEnd?.();
          resolve(false);
        };

        window.speechSynthesis.speak(utterance);
      } catch {
        resolve(false);
      }
    });
  }
}

export const liveSpeechPlayer = new LiveSpeechPlayer();
