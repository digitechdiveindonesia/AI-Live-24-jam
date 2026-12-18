import { apiFetch } from './api';
/**
 * Free Indonesian Live Speech Engine for Chrome Mobile & Desktop.
 * 1. Primary: Backend Edge Neural TTS (/api/tts/speak -> id-ID-GadisNeural MP3, cached, Rp0).
 * 2. Fallback: Browser Web Speech API (window.speechSynthesis, id-ID, Rp0).
 */

export interface SpeakOptions {
  voice?: string;
  rate?: number;
  muted?: boolean;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (err: string) => void;
}

class LiveSpeechPlayer {
  private currentAudio: HTMLAudioElement | null = null;
  private isSpeakingNow: boolean = false;
  private audioUrlCache: Map<string, string> = new Map();

  public isSpeaking(): boolean {
    return this.isSpeakingNow;
  }

  public stop(): void {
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
  }

  public async speak(text: string, options: SpeakOptions = {}): Promise<'EDGE_NEURAL' | 'WEB_SPEECH' | 'MUTED'> {
    const cleanText = (text || '').trim();
    if (!cleanText) return 'MUTED';

    this.stop();

    if (options.muted) {
      this.isSpeakingNow = true;
      options.onStart?.();
      const simulatedMs = Math.min(Math.max(cleanText.length * 45, 1800), 6500);
      await new Promise(resolve => setTimeout(resolve, simulatedMs));
      this.isSpeakingNow = false;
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
    options.onStart?.();
    await new Promise(resolve => setTimeout(resolve, Math.min(Math.max(cleanText.length * 45, 1500), 5000)));
    this.isSpeakingNow = false;
    options.onEnd?.();
    return 'MUTED';
  }

  private playAudioUrl(url: string, options: SpeakOptions): Promise<void> {
    return new Promise((resolve, reject) => {
      const audio = new Audio(url);
      this.currentAudio = audio;
      audio.playbackRate = options.rate || 1.0;

      audio.onplay = () => {
        this.isSpeakingNow = true;
        options.onStart?.();
      };

      audio.onended = () => {
        this.isSpeakingNow = false;
        this.currentAudio = null;
        options.onEnd?.();
        resolve();
      };

      audio.onerror = () => {
        this.isSpeakingNow = false;
        this.currentAudio = null;
        reject(new Error('Audio playback failed'));
      };

      audio.play().catch((err) => {
        this.isSpeakingNow = false;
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
          options.onStart?.();
        };

        utterance.onend = () => {
          this.isSpeakingNow = false;
          options.onEnd?.();
          resolve(true);
        };

        utterance.onerror = () => {
          this.isSpeakingNow = false;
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
