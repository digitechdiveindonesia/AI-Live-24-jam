import dotenv from 'dotenv';
if (process.env.NODE_ENV !== 'test') {
  dotenv.config();
}
import express, { Request, Response } from 'express';
import cors from 'cors';
import { corsOrigin, isInsecureDevAllowed, rateLimit, requireAdminAuth, securityHeaders, timingSafeStringEqual } from './security';
import { db } from './db';
import { responseService } from './services/ResponseService';
import { hostStateMachineService } from './services/HostStateMachineService';
import { productVerificationService } from './services/ProductService';
import { retrievalService } from './services/RetrievalService';
import { eventService } from './services/EventService';
import { supabaseManager } from './db/supabaseClient';
import {
  productRepository,
  inventoryRepository,
  promotionRepository,
  knowledgeRepository,
  liveSessionRepository,
  conversationRepository
} from './repositories';
import { inventoryService } from './services/InventoryService';
import { promotionService } from './services/PromotionService';
import { commerceDataService } from './services/CommerceDataService';
import { commentPipelineService } from './services/CommentPipelineService';

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);
app.use(securityHeaders);
app.use(cors({ origin: corsOrigin }));
app.use(express.json({ limit: '10mb' }));
app.use(rateLimit);
app.use(requireAdminAuth);

// 0. Database Status & Connectivity Diagnostic (Never leaks secrets)
app.get('/api/db/status', async (req: Request, res: Response) => {
  const status = await supabaseManager.checkConnectivity();
  res.json({ success: true, ...status });
});

// 1. Health check & System Topology
app.get('/api/health', (req: Request, res: Response) => {
  res.json({ status: 'ONLINE', version: '2.4.0', timestamp: new Date().toISOString() });
});

import { conversationOrchestrator } from './services/ConversationOrchestrator';
import { questionQueue } from './services/QuestionQueue';
import { interruptionEngine } from './services/InterruptionEngine';
import { conversationContextService } from './services/ConversationContextService';

// 2. Chat Ingestion & Real-Time Conversation Orchestrator
app.post('/api/chat', async (req: Request, res: Response) => {
  try {
    const { message, author, handle, platform, sku, customerId, skipTtsDelay } = req.body;
    if (!message) {
      return res.status(400).json({ error: 'message is required' });
    }

    // P1: /api/chat TIDAK bypass filter lagi — semua lewat pipeline komentar.
    const pipeline = commentPipelineService.ingestComment({
      platform: platform || 'TikTok',
      viewerId: customerId || handle || author || 'viewer',
      viewerName: author || handle || 'Viewer',
      text: message,
      sessionId: db.session.id,
      source: 'chat'
    });
    if (pipeline.verdict === 'REJECTED') {
      return res.json({ success: true, filtered: true, pipeline, data: null });
    }
    if (pipeline.status === 'FAQ_ANSWERED') {
      // Jawaban FAQ cache 0-token dari katalog, tanpa LLM.
      return res.json({
        success: true,
        filtered: false,
        pipeline,
        data: { reply: pipeline.answer, source: 'FAQ_CACHE' },
        aiSource: 'FAQ_CACHE_0_TOKEN'
      });
    }

    const result = await conversationOrchestrator.handleCustomerMessage(
      db.session.id,
      {
        text: message,
        author: author || 'Viewer',
        handle: handle || '@viewer',
        customerId: customerId || `cust-${(handle || 'viewer').replace('@', '')}`,
        platform: platform || 'TikTok',
        sku: sku || db.session.current_sku,
        skipTtsDelay: skipTtsDelay ?? true,
      }
    );

    res.json({
      success: true,
      filtered: false,
      pipeline,
      data: result,
      aiSource: geminiService.lastCallSource,
      aiModel: geminiService.lastModelUsed || geminiService.getModelName()
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 2.1 Customer Conversations & History
app.get('/api/conversations', (req: Request, res: Response) => {
  const conversations = db.conversations.map(c => ({
    ...c,
    recentMessages: db.getRecentConversationMessages(c.conversation_id, 4)
  }));
  res.json({ success: true, conversations });
});

app.get('/api/conversations/:id', async (req: Request, res: Response) => {
  const { id } = req.params;
  const conversation = await conversationRepository.getConversation(id);
  if (!conversation) {
    return res.status(404).json({ success: false, error: `Conversation ${id} not found` });
  }
  const messages = await conversationRepository.getMessages(id, 20);
  res.json({ success: true, conversation: { ...conversation, messages } });
});

app.get('/api/conversations/:id/messages', (req: Request, res: Response) => {
  const { id } = req.params;
  const messages = db.getRecentConversationMessages(id, 20);
  res.json({ success: true, conversationId: id, messages });
});

// 2.2 Question Queue Management
app.get('/api/queue', (req: Request, res: Response) => {
  res.json({
    success: true,
    total: questionQueue.getAll().length,
    queued: questionQueue.peek(),
    items: questionQueue.getAll()
  });
});

app.post('/api/queue/dequeue', (req: Request, res: Response) => {
  const item = questionQueue.dequeue();
  res.json({ success: true, item: item || null });
});

app.post('/api/queue/clear', (req: Request, res: Response) => {
  questionQueue.clear();
  res.json({ success: true, message: 'Question queue cleared' });
});

// 2.3 Interruption & Script Engine State
app.get('/api/interruption/state', (req: Request, res: Response) => {
  res.json({
    success: true,
    engineState: interruptionEngine.getState(),
    hostState: hostStateMachineService.getState(),
    preservedPosition: interruptionEngine.getPreservedPosition()
  });
});

// 3. Authoritative Products, Inventory & Promotions (Supabase PostgreSQL backed)
app.get('/api/products', async (req: Request, res: Response) => {
  try {
    const rawProducts = await productRepository.getAll();
    const products = rawProducts.map(p => {
      const verified = productVerificationService.verifyProductData(p.sku);
      return verified || {
        sku: p.sku,
        name: p.name,
        category: p.category,
        brand: p.brand,
        basePrice: p.base_price,
        salePrice: p.sale_price || p.base_price,
        currency: p.currency,
        basePriceFormatted: `Rp${p.base_price.toLocaleString('id-ID')}`,
        salePriceFormatted: `Rp${(p.sale_price || p.base_price).toLocaleString('id-ID')}`,
        discountPercent: 0,
        totalStock: 0,
        availableStock: 0,
        isLowStock: false,
        isOutOfStock: true,
        promoTitle: 'Standard Price',
        variants: [],
        bpomNumber: p.metadata?.bpom_number || '',
        approvedClaims: p.metadata?.claims_approved || [],
        restrictedClaims: p.metadata?.claims_restricted || []
      };
    });
    res.json({ success: true, products, isConfigured: supabaseManager.isConfigured() });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/products/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const product = (await productRepository.getBySku(id)) || (await productRepository.getById(id));
    if (!product) {
      return res.status(404).json({ success: false, error: `Product ${id} not found` });
    }
    const verified = productVerificationService.verifyProductData(product.sku);
    res.json({ success: true, product, verifiedFacts: verified });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/products', async (req: Request, res: Response) => {
  try {
    const { name, sku, base_price, category } = req.body;
    if (!name || !sku || base_price === undefined) {
      return res.status(400).json({ success: false, error: 'name, sku, and base_price are required' });
    }
    const created = await productRepository.create(req.body);
    const initialStock = req.body.initial_stock ?? req.body.total_stock ?? 0;
    await inventoryRepository.update(created.sku, initialStock);
    res.status(201).json({ success: true, product: created });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch('/api/products/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const updated = await productRepository.update(id, req.body);
    if (!updated) {
      return res.status(404).json({ success: false, error: `Product ${id} not found` });
    }
    res.json({ success: true, product: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Legacy and convenience stock update endpoint
app.post('/api/products/:sku/stock', async (req: Request, res: Response) => {
  const { sku } = req.params;
  const { newStock } = req.body;
  if (typeof newStock !== 'number') {
    return res.status(400).json({ error: 'newStock must be a number' });
  }
  const updated = await inventoryService.updateStock(sku, newStock);
  res.json({ success: true, sku, updatedStock: updated.total_stock });
});

// 3.1 Inventory Endpoints
app.get('/api/inventory', async (req: Request, res: Response) => {
  try {
    const inventory = await inventoryService.getAllStock();
    res.json({ success: true, inventory });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch('/api/inventory/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { total_stock, newStock } = req.body;
    const stockToSet = typeof newStock === 'number' ? newStock : (typeof total_stock === 'number' ? total_stock : null);
    if (stockToSet === null) {
      return res.status(400).json({ success: false, error: 'total_stock or newStock must be a number' });
    }
    const updated = await inventoryService.updateStock(id, stockToSet);
    res.json({ success: true, inventory: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.2 Promotions Endpoints
app.get('/api/promotions', async (req: Request, res: Response) => {
  try {
    const promotions = await promotionService.getPromotions();
    res.json({ success: true, promotions });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/promotions', async (req: Request, res: Response) => {
  try {
    const { sku, title, discount_percent } = req.body;
    if (!sku || !title || discount_percent === undefined) {
      return res.status(400).json({ success: false, error: 'sku, title, and discount_percent are required' });
    }
    const created = await promotionService.createPromotion(req.body);
    res.status(201).json({ success: true, promotion: created });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch('/api/promotions/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const updated = await promotionService.updatePromotion(id, req.body);
    if (!updated) {
      return res.status(404).json({ success: false, error: `Promotion ${id} not found` });
    }
    res.json({ success: true, promotion: updated });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.3 Effective Commerce Context (Single Authoritative Context for AI)
app.get('/api/commerce/effective/:sku', async (req: Request, res: Response) => {
  try {
    const { sku } = req.params;
    const { variantId } = req.query;
    const context = await commerceDataService.getEffectiveCommerceData(sku, variantId as string);
    res.json({ success: true, context });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Host Controls
app.get('/api/host/state', (req: Request, res: Response) => {
  res.json({
    state: hostStateMachineService.getState(),
    previousSellingState: hostStateMachineService.getPreviousSellingState(),
    currentSku: db.session.current_sku,
    session: db.session
  });
});

import { voiceOrchestrator } from './services/VoiceOrchestrator';
import { liveSessionOrchestrator } from './services/LiveSessionOrchestrator';
import { ttsProviderFactory } from './services/TTSProvider';
import { avatarProviderFactory } from './services/AvatarProvider';
import { speechScriptService } from './services/SpeechScriptService';

app.post('/api/host/toggle', async (req: Request, res: Response) => {
  if (db.session.is_ai_host_on) {
    await liveSessionOrchestrator.pauseAi();
  } else {
    await liveSessionOrchestrator.resumeAi();
  }
  res.json({ success: true, isAiHostOn: db.session.is_ai_host_on, state: hostStateMachineService.getState() });
});

app.post('/api/host/takeover', async (req: Request, res: Response) => {
  if (db.session.is_mic_takeover) {
    await liveSessionOrchestrator.releaseMic();
  } else {
    await liveSessionOrchestrator.takeoverMic();
  }
  res.json({ success: true, isMicTakeover: db.session.is_mic_takeover, state: hostStateMachineService.getState() });
});

// 4.1 Autonomous Selling Step Execution
app.post('/api/host/step', async (req: Request, res: Response) => {
  try {
    const { sku, forceStep, skipDelay } = req.body;
    const result = await liveSessionOrchestrator.executeAutonomousStep(sku || db.session.current_sku, {
      skipDelay: skipDelay ?? true,
      forceStep
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4.2 Voice & Avatar Testing Endpoints
app.post('/api/voice/speak', async (req: Request, res: Response) => {
  try {
    const { text, sku, priority, skipDelay } = req.body;
    if (!text) return res.status(400).json({ error: 'text is required' });

    const result = await voiceOrchestrator.speakResponse(text, {
      sku: sku || db.session.current_sku,
      priority,
      skipDelay: skipDelay ?? true
    });
    res.json({ success: true, data: result });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/voice/interrupt', async (req: Request, res: Response) => {
  const { reason } = req.body;
  const resumeContext = await voiceOrchestrator.interrupt(reason || 'MANUAL_INTERRUPT');
  res.json({ success: true, interrupted: true, resumeContext });
});

app.get('/api/voice/telemetry', (req: Request, res: Response) => {
  res.json({
    success: true,
    telemetries: db.voiceTelemetries.slice(0, 15),
    ttsProvider: ttsProviderFactory.getCurrentProviderMode(),
    avatarProvider: avatarProviderFactory.getCurrentProviderMode(),
    avatarSession: avatarProviderFactory.getProvider().getSession()
  });
});

app.get('/api/avatar/session', (req: Request, res: Response) => {
  const session = avatarProviderFactory.getProvider().getSession();
  res.json({ success: true, session });
});

// 4.2.1 Free Indonesian Neural TTS Audio Stream (Edge-TTS, Rp0, cached)
const edgeTtsAudioCache = new Map<string, Buffer>();
app.post('/api/tts/speak', async (req: Request, res: Response) => {
  try {
    const rawText = String(req.body?.text || '').trim();
    const voice = String(req.body?.voice || 'id-ID-GadisNeural').trim();
    if (!rawText) {
      return res.status(400).json({ success: false, error: 'text is required' });
    }
    const text = rawText.slice(0, 600);
    const cacheKey = `${voice}:${text}`;
    const cached = edgeTtsAudioCache.get(cacheKey);
    if (cached) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('X-TTS-Cache', 'HIT');
      return res.send(cached);
    }

    const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts');
    const tts = new MsEdgeTTS();
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(text);
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Edge-TTS timeout')), 8000);
      audioStream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      audioStream.on('end', () => {
        clearTimeout(timeout);
        resolve();
      });
      audioStream.on('error', (err: Error) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    const audioBuffer = Buffer.concat(chunks);
    if (audioBuffer.length === 0) {
      return res.status(200).json({ success: true, fallback: 'WEB_SPEECH', message: 'Empty audio buffer, use browser Web Speech API' });
    }
    if (edgeTtsAudioCache.size > 120) {
      const oldestKey = edgeTtsAudioCache.keys().next().value;
      if (oldestKey) edgeTtsAudioCache.delete(oldestKey);
    }
    edgeTtsAudioCache.set(cacheKey, audioBuffer);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('X-TTS-Cache', 'MISS');
    return res.send(audioBuffer);
  } catch (err: any) {
    return res.status(200).json({
      success: true,
      fallback: 'WEB_SPEECH',
      message: `Edge-TTS unavailable (${err?.message || 'network'}), falling back to browser Web Speech API`
    });
  }
});

// 4.2.2 100% Full-Cloud Last-Scene-to-Video Engine (HuggingFace ZeroGPU Free: LongCat-Avatar 1.5 / EchoMimic / HTTPS Cloud Webhook)
const CLOUD_GPU_SPACES: Record<string, { spaceBase: string; endpointName: string; label: string }> = {
  huggingface_longcat: {
    spaceBase: 'https://victor-longcat-video-avatar-1-5.hf.space',
    endpointName: 'generate',
    label: 'LongCat-Avatar 1.5 (HF ZeroGPU Free)'
  },
  huggingface_echomimic: {
    spaceBase: 'https://fffiloni-echomimic.hf.space',
    endpointName: 'generate_video',
    label: 'EchoMimic (HF ZeroGPU Free)'
  }
};

async function synthesizeIndonesianSpeechBuffer(replyText: string): Promise<Buffer | null> {
  if (!replyText) return null;
  try {
    const cleanText = String(replyText).trim().slice(0, 450);
    const cacheKey = `id-ID-GadisNeural:${cleanText}`;
    let audioBuffer = edgeTtsAudioCache.get(cacheKey);
    if (!audioBuffer) {
      const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts');
      const tts = new MsEdgeTTS();
      await tts.setMetadata('id-ID-GadisNeural', OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(cleanText);
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Edge-TTS timeout')), 7000);
        audioStream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        audioStream.on('end', () => { clearTimeout(timeout); resolve(); });
        audioStream.on('error', (e: Error) => { clearTimeout(timeout); reject(e); });
      });
      audioBuffer = Buffer.concat(chunks);
      if (audioBuffer.length > 0) edgeTtsAudioCache.set(cacheKey, audioBuffer);
    }
    return audioBuffer && audioBuffer.length > 0 ? audioBuffer : null;
  } catch {
    return null;
  }
}

app.get('/api/avatar/cloud-status', (_req: Request, res: Response) => {
  res.json({
    success: true,
    fullCloudOnly: true,
    hfTokenConfigured: Boolean(process.env.HF_TOKEN?.trim()),
    customWebhookConfigured: Boolean(process.env.VIDEO_GEN_WEBHOOK_URL?.trim()),
    engines: [
      { id: 'huggingface_longcat', label: CLOUD_GPU_SPACES.huggingface_longcat.label, cost: 'Rp0 (HF ZeroGPU Free)' },
      { id: 'huggingface_echomimic', label: CLOUD_GPU_SPACES.huggingface_echomimic.label, cost: 'Rp0 (HF ZeroGPU Free)' },
      { id: 'custom_cloud_webhook', label: 'Custom Cloud HTTPS API', cost: 'Cloud Only' },
      { id: 'audio_last_scene', label: 'Last Scene + Gemini Live Audio (Instan)', cost: 'Rp0 (Instan)' }
    ]
  });
});

app.post('/api/avatar/generate-reply', async (req: Request, res: Response) => {
  try {
    const { lastFrameDataUrl, replyText, sku, engine } = req.body || {};
    const hfToken = process.env.HF_TOKEN?.trim() || '';
    const selectedEngine = typeof engine === 'string' && engine.trim()
      ? engine.trim()
      : (hfToken ? 'huggingface_longcat' : (process.env.VIDEO_GEN_WEBHOOK_URL?.trim() ? 'custom_cloud_webhook' : 'audio_last_scene'));

    if (selectedEngine === 'audio_last_scene') {
      return res.json({
        success: true,
        mode: 'LAST_FRAME_AUDIO_FALLBACK',
        generatedVideoUrl: null,
        message: 'Mode Instan Full-Cloud: menahan Last Scene + memutar suara Gemini Live (Rp0).'
      });
    }

    // 1. Native Full-Cloud HuggingFace ZeroGPU Spaces (LongCat-Avatar 1.5 / EchoMimic)
    if (selectedEngine === 'huggingface_longcat' || selectedEngine === 'huggingface_echomimic') {
      if (!hfToken) {
        return res.json({
          success: true,
          mode: 'LAST_FRAME_AUDIO_FALLBACK',
          generatedVideoUrl: null,
          needsHfToken: true,
          message: 'Pasang HF_TOKEN gratis (huggingface.co/settings/tokens) untuk render video lip-sync di HuggingFace ZeroGPU Cloud — sementara menahan Last Scene + suara Gemini Live (Rp0).'
        });
      }

      if (!lastFrameDataUrl || typeof lastFrameDataUrl !== 'string' || !lastFrameDataUrl.startsWith('data:image/')) {
        return res.json({
          success: true,
          mode: 'LAST_FRAME_AUDIO_FALLBACK',
          generatedVideoUrl: null,
          message: 'Last Scene frame belum terbaca (pastikan MP4 di Cloudinary / Supabase Storage) — menahan Last Scene + suara Gemini Live.'
        });
      }

      const audioBuffer = await synthesizeIndonesianSpeechBuffer(replyText || '');
      if (!audioBuffer) {
        return res.json({
          success: true,
          mode: 'LAST_FRAME_AUDIO_FALLBACK',
          generatedVideoUrl: null,
          message: 'Audio TTS tidak tersedia untuk lip-sync — fallback ke suara browser.'
        });
      }

      const space = CLOUD_GPU_SPACES[selectedEngine];
      const base64Img = lastFrameDataUrl.split(',')[1] || '';
      const imgBuffer = Buffer.from(base64Img, 'base64');
      const authHeaders: Record<string, string> = { Authorization: `Bearer ${hfToken}` };

      const form = new FormData();
      form.append('files', new Blob([new Uint8Array(imgBuffer)], { type: 'image/jpeg' }), 'last_scene.jpg');
      form.append('files', new Blob([new Uint8Array(audioBuffer)], { type: 'audio/mpeg' }), 'reply.mp3');

      const uploadResp = await fetch(`${space.spaceBase}/gradio_api/upload`, {
        method: 'POST',
        headers: authHeaders,
        body: form
      });
      if (!uploadResp.ok) {
        return res.json({
          success: true,
          mode: 'LAST_FRAME_AUDIO_FALLBACK',
          generatedVideoUrl: null,
          message: `HuggingFace Cloud Space upload HTTP ${uploadResp.status} — fallback ke Last Scene + suara Gemini Live.`
        });
      }
      const uploadedPaths: string[] = await uploadResp.json();
      const imgFileData = { path: uploadedPaths[0], meta: { _type: 'gradio.FileData' } };
      const audioFileData = { path: uploadedPaths[1], meta: { _type: 'gradio.FileData' } };

      const payloadData = selectedEngine === 'huggingface_longcat'
        ? [
            imgFileData,
            audioFileData,
            'A friendly Indonesian live commerce host speaking naturally and clearly to the camera while presenting a product.',
            '480p',
            42,
            'Clean speech (fast)',
            'DBCache faster'
          ]
        : [
            imgFileData,
            audioFileData,
            512, 512, 1200, 420, 0.1, 0.5, 12, 3, 2.5, 15, 16000, 24, 'cuda'
          ];

      const callResp = await fetch(`${space.spaceBase}/gradio_api/call/${space.endpointName}`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: payloadData })
      });
      const callJson: any = await callResp.json().catch(() => ({}));
      if (!callResp.ok || !callJson.event_id) {
        return res.json({
          success: true,
          mode: 'LAST_FRAME_AUDIO_FALLBACK',
          generatedVideoUrl: null,
          message: `HuggingFace ZeroGPU sibuk (${callResp.status}) — fallback ke Last Scene + suara Gemini Live.`
        });
      }

      return res.json({
        success: true,
        mode: 'CLOUD_GPU_PENDING',
        job: {
          engine: selectedEngine,
          spaceBase: space.spaceBase,
          endpointName: space.endpointName,
          eventId: callJson.event_id
        },
        message: `Rendering video Last Scene di ${space.label} (100% Cloud)...`
      });
    }

    // 2. Custom Cloud HTTPS Webhook (Full Cloud Only — strictly https://)
    const targetWorker = process.env.VIDEO_GEN_WEBHOOK_URL?.trim() || '';

    if (!targetWorker) {
      return res.json({
        success: true,
        mode: 'LAST_FRAME_AUDIO_FALLBACK',
        generatedVideoUrl: null,
        message: 'Cloud video endpoint belum diisi — menahan Last Scene + memutar suara Gemini Live (Rp0).'
      });
    }

    if (!targetWorker.startsWith('https://')) {
      return res.status(400).json({
        success: false,
        error: 'Full-Cloud Only: Cloud video API harus menggunakan https:// (tidak menggunakan localhost/hardware lokal).'
      });
    }

    const audioBuffer = await synthesizeIndonesianSpeechBuffer(replyText || '');
    const audioBase64 = audioBuffer ? `data:audio/mpeg;base64,${audioBuffer.toString('base64')}` : null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const workerResp = await fetch(targetWorker, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku: sku || db.session.current_sku || 'SKU-001',
          lastFrameDataUrl: lastFrameDataUrl || null,
          replyText: replyText || '',
          audioBase64
        }),
        signal: controller.signal
      });
      clearTimeout(timer);

      if (!workerResp.ok) {
        return res.json({
          success: true,
          mode: 'LAST_FRAME_AUDIO_FALLBACK',
          generatedVideoUrl: null,
          message: `Cloud video API HTTP ${workerResp.status} — fallback ke Last Scene + suara Gemini Live.`
        });
      }

      const ct = workerResp.headers.get('content-type') || '';
      if (ct.includes('video/')) {
        const arr = Buffer.from(await workerResp.arrayBuffer());
        return res.json({
          success: true,
          mode: 'GENERATED_LIPSYNC_VIDEO',
          generatedVideoUrl: `data:${ct.split(';')[0]};base64,${arr.toString('base64')}`,
          message: 'Video balasan lip-sync dari Last Scene selesai dirender di Cloud!'
        });
      }

      const data: any = await workerResp.json().catch(() => ({}));
      const generatedUrl = data.videoUrl || data.generatedVideoUrl || data.url || null;
      return res.json({
        success: true,
        mode: generatedUrl ? 'GENERATED_LIPSYNC_VIDEO' : 'LAST_FRAME_AUDIO_FALLBACK',
        generatedVideoUrl: generatedUrl,
        message: generatedUrl
          ? 'Video balasan lip-sync dari Last Scene siap diputar!'
          : (data.message || 'Cloud API tidak mengembalikan videoUrl — fallback ke Last Scene + suara Gemini Live.')
      });
    } catch (workerErr: any) {
      clearTimeout(timer);
      return res.json({
        success: true,
        mode: 'LAST_FRAME_AUDIO_FALLBACK',
        generatedVideoUrl: null,
        message: `Cloud video API timeout (${workerErr?.message || 'timeout'}) — fallback ke Last Scene + suara Gemini Live.`
      });
    }
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Poll HuggingFace ZeroGPU Cloud Gradio SSE Job safely within Vercel serverless window
app.post('/api/avatar/generate-reply/poll', async (req: Request, res: Response) => {
  try {
    const { spaceBase, endpointName, eventId } = req.body || {};
    const hfToken = process.env.HF_TOKEN?.trim() || '';

    const allowedSpaces = Object.values(CLOUD_GPU_SPACES).map(s => s.spaceBase);
    if (!allowedSpaces.includes(spaceBase) || !endpointName || !eventId) {
      return res.status(400).json({ success: false, error: 'Invalid cloud GPU job descriptor' });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7500);
    let rawChunk = '';

    try {
      const sseResp = await fetch(`${spaceBase}/gradio_api/call/${encodeURIComponent(endpointName)}/${encodeURIComponent(eventId)}`, {
        headers: hfToken ? { Authorization: `Bearer ${hfToken}` } : {},
        signal: controller.signal
      });
      if (!sseResp.ok || !sseResp.body) {
        clearTimeout(timer);
        return res.json({ success: true, status: 'FALLBACK', generatedVideoUrl: null, message: `Cloud GPU HTTP ${sseResp.status} — fallback ke Last Scene + suara AI.` });
      }

      const reader = sseResp.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        rawChunk += decoder.decode(value, { stream: true });
        if (rawChunk.includes('event: complete') || rawChunk.includes('event: error')) {
          controller.abort();
          break;
        }
      }
    } catch {
      // Expected when 7.5s poll slice aborts cleanly while still generating
    } finally {
      clearTimeout(timer);
    }

    if (rawChunk.includes('event: error')) {
      const isQuota = rawChunk.toLowerCase().includes('quota');
      return res.json({
        success: true,
        status: 'FALLBACK',
        generatedVideoUrl: null,
        message: isQuota
          ? 'Kuota gratis ZeroGPU HuggingFace harian habis — otomatis fallback ke Last Scene + suara Gemini Live (Rp0).'
          : 'Cloud GPU gagal merender — otomatis fallback ke Last Scene + suara Gemini Live (Rp0).'
      });
    }

    if (rawChunk.includes('event: complete')) {
      const dataLine = rawChunk.split('\n').find(l => l.startsWith('data: '));
      if (dataLine) {
        try {
          const parsed = JSON.parse(dataLine.slice(6));
          const first = Array.isArray(parsed) ? parsed[0] : parsed;
          const videoObj = first?.video || first;
          const videoUrl = videoObj?.url || (videoObj?.path ? `${spaceBase}/gradio_api/file=${videoObj.path}` : null);
          if (videoUrl) {
            return res.json({
              success: true,
              status: 'COMPLETE',
              generatedVideoUrl: videoUrl,
              message: 'Video balasan lip-sync dari Last Scene selesai dirender di HuggingFace ZeroGPU Cloud!'
            });
          }
        } catch {
          // fall through
        }
      }
      return res.json({
        success: true,
        status: 'FALLBACK',
        generatedVideoUrl: null,
        message: 'Output Cloud GPU tidak memuat video URL — fallback ke Last Scene + suara Gemini Live.'
      });
    }

    return res.json({
      success: true,
      status: 'PENDING',
      generatedVideoUrl: null
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4.3 Configuration-Driven Provider Switching
app.post('/api/providers/tts', (req: Request, res: Response) => {
  const { mode } = req.body;
  if (!['MOCK', 'GEMINI', 'EXTERNAL'].includes(mode)) {
    return res.status(400).json({ error: 'mode must be MOCK, GEMINI, or EXTERNAL' });
  }
  ttsProviderFactory.setProvider(mode);
  res.json({
    success: true,
    currentTtsProvider: ttsProviderFactory.getCurrentProviderMode(),
    requestedProvider: mode
  });
});

app.post('/api/providers/avatar', (req: Request, res: Response) => {
  const { mode } = req.body;
  if (!['MOCK', 'EXTERNAL'].includes(mode)) {
    return res.status(400).json({ error: 'mode must be MOCK or EXTERNAL' });
  }
  avatarProviderFactory.setProvider(mode);
  res.json({
    success: true,
    currentAvatarProvider: avatarProviderFactory.getCurrentProviderMode(),
    requestedProvider: mode
  });
});

// 5. Knowledge & Grounding Engine (Supabase backed)
app.get('/api/knowledge', async (req: Request, res: Response) => {
  try {
    const docs = await knowledgeRepository.getDocuments();
    const faqs = await knowledgeRepository.getFaqs();
    const rules = await knowledgeRepository.getRules();
    res.json({
      success: true,
      documents: docs,
      faqs,
      rules,
      searchEngine: 'LEXICAL_SEARCH',
      isConfigured: supabaseManager.isConfigured()
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/scripts', (req: Request, res: Response) => {
  res.json({
    success: true,
    scripts: db.scripts,
    scriptBlocks: db.scriptBlocks
  });
});

app.post('/api/knowledge/retrieve', async (req: Request, res: Response) => {
  const { query, sku } = req.body;
  const result = await retrievalService.retrieveContextAsync(query || '', sku || 'SKU-001');
  res.json({ success: true, result });
});

// 5.1 Live Sessions REST Endpoints
app.get('/api/live-sessions', async (req: Request, res: Response) => {
  try {
    const sessions = await liveSessionRepository.getAllSessions();
    res.json({ success: true, sessions });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/live-sessions', async (req: Request, res: Response) => {
  try {
    const session = await liveSessionRepository.createSession(req.body);
    res.status(201).json({ success: true, session });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/live-sessions/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const session = await liveSessionRepository.getSession(id);
    if (!session) {
      return res.status(404).json({ success: false, error: `Live session ${id} not found` });
    }
    res.json({ success: true, session });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Audit & Telemetry Events
app.get('/api/events', (req: Request, res: Response) => {
  res.json({
    hostEvents: eventService.getHostEvents().slice(0, 10),
    systemEvents: eventService.getSystemEvents().slice(0, 10),
    auditLogs: eventService.getAuditLogs().slice(0, 10),
    voiceTelemetries: db.voiceTelemetries.slice(0, 10)
  });
});

// 7. Live Session Lifecycle, Heartbeat & Watchdog (Phase 2D)
import { liveSessionService } from './services/LiveSessionService';
import { sessionHeartbeatService } from './services/SessionHeartbeatService';
import { liveSessionWatchdog } from './services/LiveSessionWatchdog';
import { recoveryService } from './services/RecoveryService';

app.post('/api/session/start', async (req: Request, res: Response) => {
  try {
    const { sessionCode, title, sku, allowMultiple, heartbeatIntervalMs } = req.body;
    const session = await liveSessionService.startLiveSession({
      sessionCode,
      title,
      sku,
      allowMultiple,
      heartbeatIntervalMs
    });
    res.json({ success: true, session });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/session/stop', async (req: Request, res: Response) => {
  try {
    const { reason, cancelCurrentResponse } = req.body;
    const session = await liveSessionService.stopLiveSession({
      reason,
      cancelCurrentResponse
    });
    res.json({ success: true, session });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/session/pause', async (req: Request, res: Response) => {
  const session = await liveSessionService.pauseLiveSession();
  res.json({ success: true, session });
});

app.post('/api/session/resume', async (req: Request, res: Response) => {
  const session = await liveSessionService.resumeLiveSession();
  res.json({ success: true, session });
});

app.get('/api/session/status', async (req: Request, res: Response) => {
  const watchdogReport = await liveSessionWatchdog.check();
  res.json({
    success: true,
    session: liveSessionService.getSession(),
    heartbeat: sessionHeartbeatService.getStatus(),
    watchdog: watchdogReport,
    degradedMode: recoveryService.getDegradedMode(),
    recentIncidents: recoveryService.getIncidents().slice(0, 10)
  });
});

app.post('/api/session/heartbeat', async (req: Request, res: Response) => {
  const result = await sessionHeartbeatService.checkHeartbeat();
  res.json({ success: true, result });
});

app.post('/api/session/watchdog/check', async (req: Request, res: Response) => {
  const report = await liveSessionWatchdog.check();
  res.json({ success: true, report });
});

app.post('/api/session/recover', async (req: Request, res: Response) => {
  try {
    const { component, reason } = req.body;
    let incident;
    if (component === 'TTS') {
      incident = await recoveryService.recoverTTS(reason);
    } else if (component === 'AVATAR') {
      incident = await recoveryService.recoverAvatar(reason);
    } else if (component === 'GEMINI') {
      incident = await recoveryService.recoverGemini(reason);
    } else if (component === 'DATABASE') {
      incident = await recoveryService.recoverDatabase(reason);
    } else if (component === 'HOST') {
      incident = await recoveryService.recoverHostStall(reason);
    } else if (component === 'QUEUE') {
      incident = await recoveryService.recoverQueueStall(reason);
    } else {
      incident = recoveryService.requestOperatorIntervention(component || 'SYSTEM', reason || 'Manual intervention request');
    }
    res.json({ success: true, incident });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/session/degraded', (req: Request, res: Response) => {
  const { mode, reason } = req.body;
  if (!['NONE', 'VOICE_ONLY', 'TEXT_ONLY', 'SAFE_FALLBACK', 'READ_ONLY_COMMERCE'].includes(mode)) {
    return res.status(400).json({ error: 'Invalid degraded mode' });
  }
  recoveryService.setDegradedMode(mode, reason);
  res.json({ success: true, currentDegradedMode: mode, session: db.session });
});

// ==========================================
// Phase 3A & 3B: Platform Adapter & Real Connection APIs
// ==========================================
import {
  platformManager,
  platformAuthProvider,
  platformProductSyncService,
  platformWebhookService,
  platformConfigService,
  platformConnectionService,
  connectionVerificationService,
  platformResponseRouter,
  tiktokTokenService,
  tikTokShopAuthProvider,
  shopeeAuthProvider,
  oAuthStateService,
  PlatformType
} from './services/platform';

// 1. Safe connection metadata (strictly no tokens or secrets)
app.get('/api/platform/connections', (req: Request, res: Response) => {
  const connections = platformConnectionService.getAllStatuses();
  res.json({ success: true, connections });
});

// 1.1 Safe configuration metadata
app.get('/api/platform/configs', (req: Request, res: Response) => {
  const configs = platformConfigService.getAllSafeConfigs();
  res.json({ success: true, configs });
});

// 2. Capabilities matrix
app.get('/api/platform/capabilities', (req: Request, res: Response) => {
  const capabilities = platformManager.getAllCapabilities();
  res.json({ success: true, capabilities });
});

// 3. Platform Status, Health & Verification
app.get('/api/platform/:platform/status', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const adapter = platformManager.getAdapter(platform);
  if (!adapter) {
    return res.status(404).json({ success: false, error: `Platform ${platform} not supported` });
  }

  const connection = platformConnectionService.getStatus(platform);
  const capabilities = adapter.getCapabilities();
  const health = await adapter.healthCheck();
  const liveStatus = await adapter.getLiveStatus();
  const telemetry = connectionVerificationService.getTelemetry(platform);

  res.json({
    success: true,
    platform,
    connection,
    capabilities,
    health,
    liveStatus,
    telemetry
  });
});

// 3.1 Strict Connection Verification Test
app.get('/api/platform/:platform/verify', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const isDemo = req.query.demo === 'true';
  const report = await connectionVerificationService.verifyConnection(platform, isDemo);
  res.json({ success: true, report });
});

// 4. Connect & Disconnect (Real & Demo mode aware)
app.post('/api/platform/:platform/connect', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const isDemo = req.body?.isDemo ?? true; // defaults to demo/sandbox if not specified
  const connection = await platformConnectionService.connect(platform, isDemo);
  res.json({ success: connection.connectionStatus === 'CONNECTED', connection });
});

app.post('/api/platform/:platform/disconnect', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const connection = await platformConnectionService.disconnect(platform);
  res.json({ success: true, connection });
});

// 5. Auth abstraction
app.get('/api/platform/:platform/auth/url', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const state = req.query.state as string | undefined;
  const url = await platformAuthProvider.getAuthorizationUrl(platform, state);
  const isConfigured = platformConfigService.isConfigured(platform);
  res.json({ success: true, platform, authUrl: url, isSimulated: !isConfigured });
});

app.post('/api/platform/:platform/auth/callback', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const { code, state } = req.body;
  const result = await platformAuthProvider.handleCallback(platform, code, state);
  if (result.success) {
    await platformConnectionService.connect(platform, result.isSimulated ?? false);
  }
  res.json({ success: result.success, result });
});

// 5.1 Safe Token Metadata
app.get('/api/platform/:platform/tokens', (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  if (platform === 'TIKTOK') {
    res.json({ success: true, tokens: tiktokTokenService.getTokenMetadata() });
  } else {
    res.json({ success: true, tokens: platformAuthProvider.getCredentialsSafeMetadata(platform) });
  }
});

// ==========================================
// Phase 3D.3: Real Platform Authorization & Token Lifecycle Routes
// ==========================================

// TikTok Shop Connect & Dual Callbacks
app.get('/api/platforms/tiktok-shop/connect', async (req: Request, res: Response) => {
  try {
    const isProd = process.env.NODE_ENV === 'production' || process.env.PLATFORM_ENV === 'PRODUCTION';
    // Strict security rule: Do not allow user-supplied arbitrary redirect URLs in production
    const customRedirectUri = isProd ? undefined : (req.query.redirect_uri as string | undefined);
    const state = oAuthStateService.generateState('TIKTOK');
    const url = await tikTokShopAuthProvider.getAuthorizationUrl(state, customRedirectUri);
    if (req.query.redirect === 'true') {
      return res.redirect(url);
    }
    res.json({ success: true, platform: 'TIKTOK', url, state });
  } catch (err: any) {
    res.status(400).json({ success: false, platform: 'TIKTOK', error: err.message });
  }
});

const handleTikTokCallback = async (req: Request, res: Response) => {
  const error = (req.query.error || req.query.error_description) as string | undefined;
  if (error) {
    db.logAudit('PLATFORM_AUTH_DENIED', 'OPERATOR', 'TikTok Shop authorization denied or cancelled by seller');
    return res.status(400).json({
      success: false,
      platform: 'TIKTOK',
      error: 'ACCESS_DENIED',
      message: `TikTok Shop authorization denied or cancelled by seller: ${error}`
    });
  }

  const code = (req.query.code || req.query.auth_code) as string;
  const state = req.query.state as string;

  // Never log raw code or state tokens
  const result = await tikTokShopAuthProvider.handleCallback(code, state);
  const statusCode = result.success ? 200 : (result.message?.includes('state') ? 400 : 502);

  res.status(statusCode).json({
    success: result.success,
    platform: 'TIKTOK',
    message: result.message,
    accountId: result.accountId,
    shopId: result.shopId
  });
};

app.get('/api/platforms/tiktok-shop/callback', handleTikTokCallback);
app.get('/api/tiktok-shop/callback', handleTikTokCallback);

// Shopee Open Platform Connect & Callback
app.get('/api/platforms/shopee/connect', async (req: Request, res: Response) => {
  const customRedirectUri = req.query.redirect_uri as string | undefined;
  const state = oAuthStateService.generateState('SHOPEE');
  const url = await shopeeAuthProvider.getAuthorizationUrl(state, customRedirectUri);
  if (req.query.redirect === 'true') {
    return res.redirect(url);
  }
  res.json({ success: true, platform: 'SHOPEE', url, state });
});

app.get('/api/platforms/shopee/callback', async (req: Request, res: Response) => {
  const code = req.query.code as string;
  const state = req.query.state as string;
  const shopId = (req.query.shop_id || req.query.shopId) as string;
  const result = await shopeeAuthProvider.handleCallback(code, state, shopId);
  res.json({
    success: result.success,
    platform: 'SHOPEE',
    message: result.message,
    accountId: result.accountId,
    shopId: result.shopId
  });
});

// Plural platform endpoints (Phase 3D.3 Section 11)
app.get('/api/platforms/connections', (req: Request, res: Response) => {
  const connections = platformConnectionService.getAllStatuses();
  res.json({ success: true, connections });
});

// Multi-Platform Extensible API Connectors (Tokopedia, Lazada, YouTube Live, Instagram Live, Custom Webhook)
interface CustomPlatformLink {
  id: string;
  name: string;
  category: 'MARKETPLACE' | 'SOCIAL_LIVE' | 'WEBHOOK';
  status: 'CONNECTED' | 'NOT_CONFIGURED';
  endpointUrl: string;
  accountLabel: string;
  hasApiKey: boolean;
  updatedAt: string;
}

const customPlatformLinks = new Map<string, CustomPlatformLink>([
  ['tokopedia', { id: 'tokopedia', name: 'Tokopedia Play / Seller API', category: 'MARKETPLACE', status: 'NOT_CONFIGURED', endpointUrl: 'https://fs.tokopedia.net', accountLabel: '', hasApiKey: false, updatedAt: new Date().toISOString() }],
  ['lazada', { id: 'lazada', name: 'Lazada Open Platform (LazLive)', category: 'MARKETPLACE', status: 'NOT_CONFIGURED', endpointUrl: 'https://api.lazada.co.id/rest', accountLabel: '', hasApiKey: false, updatedAt: new Date().toISOString() }],
  ['youtube', { id: 'youtube', name: 'YouTube Live Chat API', category: 'SOCIAL_LIVE', status: 'NOT_CONFIGURED', endpointUrl: 'https://www.googleapis.com/youtube/v3/liveChat', accountLabel: '', hasApiKey: false, updatedAt: new Date().toISOString() }],
  ['instagram', { id: 'instagram', name: 'Instagram Live / Graph API', category: 'SOCIAL_LIVE', status: 'NOT_CONFIGURED', endpointUrl: 'https://graph.facebook.com/v20.0', accountLabel: '', hasApiKey: false, updatedAt: new Date().toISOString() }],
  ['custom', { id: 'custom', name: 'Custom Webhook / API Bridge', category: 'WEBHOOK', status: 'NOT_CONFIGURED', endpointUrl: '', accountLabel: '', hasApiKey: false, updatedAt: new Date().toISOString() }]
]);

app.get('/api/platforms/custom', (req: Request, res: Response) => {
  res.json({ success: true, platforms: Array.from(customPlatformLinks.values()) });
});

app.post('/api/platforms/custom/:id/connect', (req: Request, res: Response) => {
  const id = req.params.id.toLowerCase();
  const existing = customPlatformLinks.get(id);
  if (!existing) {
    return res.status(404).json({ success: false, error: `Platform ${id} not found` });
  }
  const { endpointUrl, accountLabel, apiKey } = req.body || {};
  const updated: CustomPlatformLink = {
    ...existing,
    endpointUrl: typeof endpointUrl === 'string' && endpointUrl.trim() ? endpointUrl.trim() : existing.endpointUrl,
    accountLabel: typeof accountLabel === 'string' ? accountLabel.trim() : existing.accountLabel,
    hasApiKey: Boolean(apiKey && String(apiKey).trim()) || existing.hasApiKey,
    status: 'CONNECTED',
    updatedAt: new Date().toISOString()
  };
  customPlatformLinks.set(id, updated);
  db.logAudit('PLATFORM_API_LINKED', 'OPERATOR', `${updated.name} linked (${updated.accountLabel || updated.id})`);
  res.json({ success: true, platform: updated });
});

app.post('/api/platforms/custom/:id/disconnect', (req: Request, res: Response) => {
  const id = req.params.id.toLowerCase();
  const existing = customPlatformLinks.get(id);
  if (!existing) {
    return res.status(404).json({ success: false, error: `Platform ${id} not found` });
  }
  const updated: CustomPlatformLink = {
    ...existing,
    status: 'NOT_CONFIGURED',
    hasApiKey: false,
    updatedAt: new Date().toISOString()
  };
  customPlatformLinks.set(id, updated);
  db.logAudit('PLATFORM_API_DISCONNECTED', 'OPERATOR', `${updated.name} disconnected`);
  res.json({ success: true, platform: updated });
});

app.post('/api/platforms/:platform/disconnect', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const connection = await platformConnectionService.disconnect(platform);
  res.json({ success: true, platform, connection });
});

app.post('/api/platforms/:platform/verify', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  let report: any;
  if (platform === 'TIKTOK') {
    report = await tikTokShopAuthProvider.verifyConnection();
  } else if (platform === 'SHOPEE') {
    report = await shopeeAuthProvider.verifyConnection();
  } else {
    report = await connectionVerificationService.verifyConnection(platform, false);
  }
  res.json({ success: report.healthy ?? (report.result === 'PASS'), platform, report });
});

app.post('/api/platforms/:platform/refresh', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const connection = await platformConnectionService.refresh(platform);
  res.json({
    success: connection.connectionStatus === 'CONNECTED',
    platform,
    status: connection.connectionStatus,
    lastHealthCheck: connection.lastHealthCheck,
    error: connection.lastError
  });
});


// 6. Product & Inventory Sync
app.post('/api/platform/:platform/sync/inventory', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const { sku } = req.body;
  if (!sku) {
    return res.status(400).json({ error: 'sku is required' });
  }
  const results = await platformProductSyncService.syncInventory(sku, platform);
  res.json({ success: true, results });
});

app.post('/api/platform/:platform/sync/products', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const results = await platformProductSyncService.syncCatalog(platform);
  res.json({ success: true, results });
});

// 7. Conflict Resolution
app.get('/api/platform/sync/conflicts', (req: Request, res: Response) => {
  const { status } = req.query;
  const conflicts = platformProductSyncService.getConflicts(status as string);
  res.json({ success: true, conflicts });
});

app.post('/api/platform/sync/conflicts/:id/resolve', (req: Request, res: Response) => {
  const { id } = req.params;
  const { resolution, notes } = req.body;
  const resolved = platformProductSyncService.resolveConflict(
    id,
    resolution || 'RESOLVED_INTERNAL',
    notes
  );
  if (!resolved) {
    return res.status(404).json({ error: 'Conflict not found' });
  }
  res.json({ success: true, conflict: resolved });
});

// 8. Platform Response Routing & Operator Queue
app.post('/api/platform/:platform/route-response', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const { conversationId, commentId, responseText, guardrailStatus, author, handle } = req.body;

  const result = await platformResponseRouter.routeResponse({
    platform,
    conversationId,
    commentId,
    responseText,
    guardrailStatus: guardrailStatus || 'APPROVED',
    author,
    handle
  });
  res.json({ success: true, result });
});

app.get('/api/platform/operator-queue', (req: Request, res: Response) => {
  res.json({ success: true, queue: platformResponseRouter.getOperatorQueue() });
});

// 9. Webhooks Receiver with HMAC Verification and Idempotency
app.post('/api/platform/webhook/:platform', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const signature = req.headers['x-platform-signature'] as string | undefined;
  const timestampHeader = req.headers['x-platform-timestamp'] as string | undefined;
  const result = await platformWebhookService.handleWebhook(platform, req.body, signature, timestampHeader);
  res.json(result);
});

// Standardized Webhook Ingestion endpoint (Phase 3D.2 Section 12)
app.post('/api/webhooks/:platform', async (req: Request, res: Response) => {
  const platform = req.params.platform.toUpperCase() as PlatformType;
  const signature = (req.headers['x-platform-signature'] || req.headers['x-signature'] || req.headers['authorization']) as string | undefined;
  const timestampHeader = (req.headers['x-platform-timestamp'] || req.headers['x-timestamp']) as string | undefined;
  const result = await platformWebhookService.handleWebhook(platform, req.body, signature, timestampHeader);
  res.json(result);
});

// ==========================================
// Phase 3D.2: External Commerce Sync & Conflict Resolution APIs
// ==========================================
import {
  productSyncService,
  commerceSyncWorker
} from './services/platform';
import {
  syncConflictRepository,
  externalMappingRepository
} from './repositories';

// 1. Get conflicts (with optional filter by status, platform, entityId)
app.get('/api/sync/conflicts', async (req: Request, res: Response) => {
  const { status, platform, entityId } = req.query;
  const conflicts = await syncConflictRepository.getAll({
    status: status as any,
    platform: platform ? (String(platform).toUpperCase() as PlatformType) : undefined,
    entityId: entityId as string
  });
  res.json({ success: true, count: conflicts.length, conflicts });
});

// 2. Get conflict by ID
app.get('/api/sync/conflicts/:id', async (req: Request, res: Response) => {
  const conflict = await syncConflictRepository.getById(req.params.id);
  if (!conflict) {
    return res.status(404).json({ success: false, error: 'Sync conflict not found' });
  }
  res.json({ success: true, conflict });
});

// 3. Resolve conflict - Local Authoritative
app.post('/api/sync/conflicts/:id/resolve-local', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { operator, notes } = req.body;
  try {
    const result = await productSyncService.resolveLocal(id, operator || 'OPERATOR', notes);
    res.json({ success: true, message: 'Conflict resolved keeping local authoritative data', conflict: result.conflict });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 4. Resolve conflict - External Overwrite
app.post('/api/sync/conflicts/:id/resolve-external', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { operator, notes } = req.body;
  try {
    const result = await productSyncService.resolveExternal(id, operator || 'OPERATOR', notes);
    res.json({
      success: true,
      message: 'Conflict resolved by explicitly applying external snapshot to Supabase',
      conflict: result.conflict,
      updatedEntity: result.updatedEntity
    });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 5. Resolve conflict - Manual Value
app.post('/api/sync/conflicts/:id/resolve-manual', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { value, operator, notes } = req.body;
  if (value === undefined) {
    return res.status(400).json({ success: false, error: 'Manual resolution requires approved "value"' });
  }
  try {
    const result = await productSyncService.resolveManual(id, value, operator || 'OPERATOR', notes);
    res.json({
      success: true,
      message: 'Conflict resolved with operator approved manual value',
      conflict: result.conflict,
      updatedEntity: result.updatedEntity
    });
  } catch (err: any) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 6. Trigger sync run
app.post('/api/sync/run/:platform', async (req: Request, res: Response) => {
  const platformParam = req.params.platform.toUpperCase();
  const { mode, snapshotOverrides } = req.body;

  try {
    if (platformParam === 'ALL') {
      const ttReport = await commerceSyncWorker.runSync('TIKTOK', mode || 'MANUAL', snapshotOverrides);
      const spReport = await commerceSyncWorker.runSync('SHOPEE', mode || 'MANUAL', snapshotOverrides);
      return res.json({ success: true, reports: [ttReport, spReport] });
    }

    const platform = platformParam as PlatformType;
    const report = await commerceSyncWorker.runSync(platform, mode || 'MANUAL', snapshotOverrides);
    res.json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7. Get sync runs history & status
app.get('/api/sync/runs', (req: Request, res: Response) => {
  const { platform } = req.query;
  const runs = db.getSyncRuns(platform ? (String(platform).toUpperCase() as PlatformType) : undefined);
  res.json({ success: true, count: runs.length, runs });
});

// 8. External product mappings
app.get('/api/sync/mappings', async (req: Request, res: Response) => {
  const { platform, productId, externalSku } = req.query;
  const mappings = await externalMappingRepository.getAll({
    platform: platform ? (String(platform).toUpperCase() as PlatformType) : undefined,
    productId: productId as string,
    externalSku: externalSku as string
  });
  res.json({ success: true, count: mappings.length, mappings });
});

app.post('/api/sync/mappings', async (req: Request, res: Response) => {
  const { platform, productId, externalProductId, externalSku, externalVariantId, metadata } = req.body;
  if (!platform || !productId || !externalProductId || !externalSku) {
    return res.status(400).json({ success: false, error: 'platform, productId, externalProductId, externalSku are required' });
  }

  const mapping = await externalMappingRepository.upsert({
    platform: String(platform).toUpperCase() as PlatformType,
    product_id: productId,
    external_product_id: externalProductId,
    external_sku: externalSku,
    external_variant_id: externalVariantId || null,
    metadata: metadata || {},
    last_synced_at: new Date().toISOString()
  });

  res.json({ success: true, mapping });
});


// ==========================================
// Phase 3C: Free Scheduled Cloud Runtime APIs
// ==========================================
import {
  scheduleService,
  cloudRuntimeController,
  usageTelemetryService
} from './services/schedule';

// 1. Schedules Management
app.get('/api/schedules', (req: Request, res: Response) => {
  const schedules = scheduleService.getSchedules();
  const schedulesWithRuns = schedules.map(s => ({
    ...s,
    nextRun: scheduleService.getNextRun(s)
  }));
  res.json({ success: true, schedules: schedulesWithRuns });
});

app.get('/api/schedules/:id', (req: Request, res: Response) => {
  const schedule = scheduleService.getScheduleById(req.params.id);
  if (!schedule) {
    return res.status(404).json({ error: 'Schedule not found' });
  }
  res.json({
    success: true,
    schedule: {
      ...schedule,
      nextRun: scheduleService.getNextRun(schedule)
    }
  });
});

app.post('/api/schedules', (req: Request, res: Response) => {
  const result = scheduleService.createSchedule(req.body);
  if (result.errors) {
    return res.status(400).json({ success: false, errors: result.errors });
  }
  res.status(201).json({ success: true, schedule: result.schedule });
});

app.put('/api/schedules/:id', (req: Request, res: Response) => {
  const result = scheduleService.updateSchedule(req.params.id, req.body);
  if (result.errors) {
    return res.status(400).json({ success: false, errors: result.errors });
  }
  res.json({ success: true, schedule: result.schedule });
});

app.patch('/api/schedules/:id', (req: Request, res: Response) => {
  const result = scheduleService.updateSchedule(req.params.id, req.body);
  if (result.errors) {
    return res.status(400).json({ success: false, errors: result.errors });
  }
  res.json({ success: true, schedule: result.schedule });
});

app.delete('/api/schedules/:id', (req: Request, res: Response) => {
  const deleted = scheduleService.deleteSchedule(req.params.id);
  if (!deleted) {
    return res.status(404).json({ error: 'Schedule not found' });
  }
  res.json({ success: true, message: 'Schedule deleted' });
});

app.post('/api/schedules/:id/enable', (req: Request, res: Response) => {
  const updated = scheduleService.enableSchedule(req.params.id);
  if (!updated) {
    return res.status(404).json({ error: 'Schedule not found' });
  }
  res.json({ success: true, schedule: updated });
});

app.post('/api/schedules/:id/disable', (req: Request, res: Response) => {
  const updated = scheduleService.disableSchedule(req.params.id);
  if (!updated) {
    return res.status(404).json({ error: 'Schedule not found' });
  }
  res.json({ success: true, schedule: updated });
});

app.post('/api/schedules/validate', (req: Request, res: Response) => {
  const result = scheduleService.validateSchedule(req.body, req.body.id);
  res.json({ success: result.valid, result });
});

app.get('/api/schedules/:id/next-run', (req: Request, res: Response) => {
  const schedule = scheduleService.getScheduleById(req.params.id);
  if (!schedule) {
    return res.status(404).json({ error: 'Schedule not found' });
  }
  const nextRun = scheduleService.getNextRun(schedule);
  res.json({ success: true, nextRun });
});

// 2. Cloud Runtime Controller
app.get('/api/runtime/status', (req: Request, res: Response) => {
  const status = cloudRuntimeController.getRuntimeStatus();
  res.json({ success: true, status });
});

app.post('/api/runtime/start', async (req: Request, res: Response) => {
  const isManual = req.body?.isManual ?? true;
  const result = await cloudRuntimeController.startRuntime({ ...req.body, isManual });
  res.json(result);
});

app.post('/api/runtime/stop', async (req: Request, res: Response) => {
  const result = await cloudRuntimeController.stopRuntime(req.body);
  res.json(result);
});

app.post('/api/runtime/restart', async (req: Request, res: Response) => {
  const result = await cloudRuntimeController.requestRestart(req.body?.reason);
  res.json(result);
});

app.post('/api/runtime/recover', async (req: Request, res: Response) => {
  const result = await cloudRuntimeController.recoverRuntime();
  res.json(result);
});

app.get('/api/runtime/health', async (req: Request, res: Response) => {
  const health = await cloudRuntimeController.getRuntimeHealth();
  res.json({ success: true, health });
});

app.post('/api/runtime/simulate-day', async (req: Request, res: Response) => {
  const simulation = await cloudRuntimeController.simulateAcceleratedDay();
  res.json(simulation);
});

// 3. Cloud Scheduler Webhook/Trigger Ingress with Authorization Validation (Section 19)
app.post('/api/scheduler/trigger', async (req: Request, res: Response) => {
  const schedulerSecret = process.env.SCHEDULER_SECRET_TOKEN?.trim();
  const headerToken = req.headers['x-scheduler-token'] || (req.headers['authorization']?.startsWith('Bearer ') ? req.headers['authorization'].substring(7) : null);
  const timestampHeader = req.headers['x-scheduler-timestamp'] as string | undefined;

  // Fail-closed: scheduler secret wajib, kecuali dev lokal eksplisit.
  if (!schedulerSecret && !isInsecureDevAllowed()) {
    return res.status(503).json({
      success: false,
      error: 'CONFIGURATION_ERROR: SCHEDULER_SECRET_TOKEN belum diset di server.'
    });
  }

  // Verify secret authorization (timing-safe)
  if (schedulerSecret && (!headerToken || !timingSafeStringEqual(String(headerToken), schedulerSecret))) {
    return res.status(401).json({ success: false, error: 'UNAUTHORIZED_SCHEDULER_REQUEST: Invalid or missing scheduler token' });
  }

  // Verify replay window if timestamp provided (max 5 minutes)
  if (timestampHeader) {
    const reqTime = parseInt(timestampHeader, 10);
    if (!isNaN(reqTime) && Math.abs(Date.now() - reqTime) > 300000) {
      return res.status(403).json({ success: false, error: 'EXPIRED_SCHEDULER_REQUEST: Replay window exceeded' });
    }
  }

  const { scheduleId, action } = req.body;
  if (action === 'START') {
    const result = await cloudRuntimeController.startRuntime({ scheduleId, isManual: false });
    return res.json({ success: result.success, result });
  } else if (action === 'STOP') {
    const result = await cloudRuntimeController.stopRuntime({ scheduleId, reason: 'SCHEDULE_END' });
    return res.json({ success: result.success, result });
  }
  res.status(400).json({ error: 'Invalid scheduler action. Must be START or STOP.' });
});

// 4. Usage & Free-Tier Budget Telemetry
app.get('/api/runtime/telemetry', (req: Request, res: Response) => {
  const telemetry = usageTelemetryService.getUsage();
  res.json({ success: true, telemetry });
});

app.post('/api/runtime/telemetry/reset', (req: Request, res: Response) => {
  usageTelemetryService.resetUsage();
  res.json({ success: true, message: 'Usage telemetry reset' });
});

// 5. Automated Schedule Evaluation Endpoint
app.post('/api/runtime/evaluate-schedule', async (req: Request, res: Response) => {
  const result = await cloudRuntimeController.evaluateScheduledLifecycle();
  res.json({ success: true, result });
});

import { zeroCostSellingLoopService } from './services/ZeroCostSellingLoopService';
import { ttsCacheManager } from './services/TTSProvider';
import { geminiCostProtection, geminiService } from './services/GeminiService';
import { smartQaPickerService } from './services/SmartQaPickerService';

// 6. Zero-Cost Selling Loop Endpoints
app.get('/api/selling-loop/status', (req: Request, res: Response) => {
  res.json({ success: true, ...zeroCostSellingLoopService.getStatus() });
});

app.post('/api/selling-loop/start', async (req: Request, res: Response) => {
  const { intervalMs, skipDelay } = req.body || {};
  await zeroCostSellingLoopService.startLoop({ intervalMs, skipDelay });
  res.json({ success: true, status: zeroCostSellingLoopService.getStatus() });
});

app.post('/api/selling-loop/stop', async (req: Request, res: Response) => {
  await zeroCostSellingLoopService.stopLoop();
  res.json({ success: true, status: zeroCostSellingLoopService.getStatus() });
});

app.post('/api/selling-loop/step', async (req: Request, res: Response) => {
  const { skipDelay, forceSku, forceStep } = req.body || {};
  const result = await zeroCostSellingLoopService.executeStep({ skipDelay, forceSku, forceStep });
  res.json({ success: true, result, status: zeroCostSellingLoopService.getStatus() });
});

app.post('/api/selling-loop/rotate', (req: Request, res: Response) => {
  const { targetSku } = req.body || {};
  const newSku = zeroCostSellingLoopService.rotateProduct(targetSku);
  res.json({ success: true, newSku, status: zeroCostSellingLoopService.getStatus() });
});

app.post('/api/selling-loop/cache/clear', (req: Request, res: Response) => {
  ttsCacheManager.clear();
  speechScriptService.clearScriptCache();
  geminiCostProtection.reset();
  res.json({ success: true, message: 'All selling loop caches cleared' });
});

// 6.1 Smart Q&A Picker & Gemini Free-Tier Video-Loop Fallback Endpoints
app.get('/api/qa-picker/status', (req: Request, res: Response) => {
  res.json({ success: true, ...smartQaPickerService.getStatus() });
});

app.post('/api/qa-picker/config', (req: Request, res: Response) => {
  const updated = smartQaPickerService.updateConfig(req.body || {});
  res.json({ success: true, config: updated, status: smartQaPickerService.getStatus() });
});

app.post('/api/qa-picker/enqueue', (req: Request, res: Response) => {
  const comments = Array.isArray(req.body?.comments)
    ? req.body.comments
    : req.body?.text
      ? [req.body]
      : [];
  if (comments.length === 0) {
    return res.status(400).json({ success: false, error: 'comments array or text is required' });
  }
  // P1: qa-picker enqueue juga lewat pipeline (filter 2 lapis) dulu;
  // hanya komentar lolos yang diteruskan ke antrean Smart QA Picker.
  const pipelineResults = comments.map((c: any) => commentPipelineService.ingestComment({
    platform: c.platform || 'TikTok',
    viewerId: c.handle || c.author || 'viewer',
    viewerName: c.author || c.handle || 'Viewer',
    text: c.text || '',
    sessionId: db.session.id,
    source: 'qa-picker'
  }));
  const passed = comments.filter((_: any, i: number) => pipelineResults[i].verdict === 'ACCEPTED');
  const result = smartQaPickerService.enqueueComments(passed);
  res.json({ success: true, result, pipeline: pipelineResults, status: smartQaPickerService.getStatus() });
});

app.post('/api/qa-picker/pick', async (req: Request, res: Response) => {
  try {
    const { sku, force } = req.body || {};
    const result = await smartQaPickerService.pickBestAndAnswer({
      sku,
      force: Boolean(force),
    });
    res.json({
      success: true,
      result,
      aiSource: geminiService.lastCallSource,
      aiModel: geminiService.lastModelUsed || geminiService.getModelName(),
      status: smartQaPickerService.getStatus()
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/qa-picker/simulate-burst', (req: Request, res: Response) => {
  const result = smartQaPickerService.simulateBurst();
  res.json({ success: true, result, status: smartQaPickerService.getStatus() });
});

app.post('/api/qa-picker/simulate-quota-limit', (req: Request, res: Response) => {
  const exhausted = Boolean(req.body?.exhausted);
  smartQaPickerService.setSimulatedQuotaExhausted(exhausted);
  res.json({ success: true, exhausted, status: smartQaPickerService.getStatus() });
});

// P1: Log + statistik pipeline komentar (wajib auth admin via middleware global)
app.get('/api/comments/pipeline-log', (req: Request, res: Response) => {
  const limit = parseInt(String(req.query.limit || '50'), 10) || 50;
  res.json({
    success: true,
    stats: commentPipelineService.getStats(),
    log: commentPipelineService.getLog(limit),
    note: 'Adapter TikTok/Shopee masih mock; komentar asli menunggu izin API platform.'
  });
});

// P1: Kirim komentar tes dari dashboard (tetap lewat pipeline yang sama)
app.post('/api/comments/ingest', (req: Request, res: Response) => {
  const { platform, viewerName, viewerId, text } = req.body || {};
  if (!text) {
    return res.status(400).json({ success: false, error: 'text is required' });
  }
  const pipeline = commentPipelineService.ingestComment({
    platform: platform || 'TikTok',
    viewerId: viewerId || viewerName || 'dashboard-tester',
    viewerName: viewerName || 'Tester',
    text,
    sessionId: db.session.id,
    source: 'dashboard-test'
  });
  res.json({ success: true, pipeline, stats: commentPipelineService.getStats() });
});

// Comprehensive System Health & Actionable Diagnostics (Never leaks secrets)
app.get('/api/system/health', async (req: Request, res: Response) => {
  const supabaseConn = await supabaseManager.checkConnectivity();
  const geminiDiag = geminiService.getDiagnostics();
  const geminiConfigured = geminiDiag.configured;
  const costStats = geminiCostProtection.getStats();
  const runtimeStatus = cloudRuntimeController.getRuntimeStatus();
  const tiktokConn = platformConnectionService.getStatus('TIKTOK');
  const shopeeConn = platformConnectionService.getStatus('SHOPEE');

  const credentials = {
    geminiApiKeyConfigured: geminiConfigured,
    supabaseConfigured: supabaseConn.configured,
    cloudRunConfigured: Boolean(process.env.GCP_PROJECT_ID),
    tiktokConfigured: Boolean(process.env.TIKTOK_APP_KEY || process.env.TIKTOK_CLIENT_KEY),
    shopeeConfigured: Boolean(process.env.SHOPEE_PARTNER_ID)
  };

  const services = {
    gemini: {
      name: 'Gemini AI Engine',
      status: !geminiConfigured ? 'STANDBY' : costStats.freeTierLimitReached ? 'DEGRADED' : 'HEALTHY',
      model: geminiDiag.model,
      lastCallSource: geminiDiag.lastCallSource,
      lastError: geminiDiag.lastError,
      details: costStats.freeTierLimitReached
        ? 'Free-tier limit reached (15 RPM / 1500 RPD). Deterministic cached RAG active.'
        : geminiConfigured ? `Connected (${geminiDiag.model} Free Tier, Zero-Cost mode active)` : 'Fallback mode active (No API key set)',
      actionableRecovery: costStats.freeTierLimitReached
        ? 'Requests automatically route to local verified product answers. Zero action required.'
        : !geminiConfigured ? 'Provide GEMINI_API_KEY in environment to enable LLM reasoning.' : 'Operating normally.',
      callsToday: costStats.callsToday,
      rpm: costStats.callsInCurrentMinute
    },
    tts: {
      name: 'Indonesian Neural TTS',
      status: 'HEALTHY',
      details: 'Dual-provider synthesis with local byte cache (0 latency overhead)',
      actionableRecovery: 'Can trigger /api/session/recover with component=TTS'
    },
    avatar: {
      name: 'Neural Avatar Stream',
      status: 'HEALTHY',
      details: '1080p60 WebRTC / HLS video pipeline ready',
      actionableRecovery: 'Can trigger /api/session/recover with component=AVATAR'
    },
    supabase: {
      name: 'Supabase Data & Realtime',
      status: supabaseConn.status === 'CONNECTED' ? 'HEALTHY' : 'STANDBY',
      details: supabaseConn.message || (supabaseConn.configured ? 'Connected to Supabase PostgreSQL' : 'Local transactional store active'),
      actionableRecovery: supabaseConn.status === 'CONNECTED' ? 'Operating normally.' : 'Verify SUPABASE_URL and SUPABASE_SECRET_KEY in environment'
    },
    cloudRun: {
      name: 'Cloud Run Execution Runtime',
      status: runtimeStatus.status,
      details: runtimeStatus.status === 'RUNNING' ? `Active instance: ${runtimeStatus.instanceId || 'inst-01'}` : 'Scaled to zero (min-instances: 0)',
      actionableRecovery: 'Scale up via /api/runtime/start or automatic schedule'
    },
    tiktok: {
      name: 'TikTok Shop Live API',
      status: tiktokConn?.connectionStatus === 'CONNECTED' ? 'HEALTHY' : 'STANDBY',
      details: tiktokConn ? `Status: ${tiktokConn.connectionStatus} (${tiktokConn.accountReference || 'TikTok Shop'})` : 'Awaiting OAuth authorization',
      actionableRecovery: 'Authenticate via /api/platforms/tiktok-shop/connect'
    },
    shopee: {
      name: 'Shopee Live Open Platform',
      status: shopeeConn?.connectionStatus === 'CONNECTED' ? 'HEALTHY' : 'STANDBY',
      details: shopeeConn ? `Status: ${shopeeConn.connectionStatus} (${shopeeConn.accountReference || 'Shopee Live'})` : 'Awaiting partner authorization',
      actionableRecovery: 'Authenticate via /api/platforms/shopee/connect'
    }
  };

  res.json({
    success: true,
    services,
    credentials,
    degradedMode: recoveryService.getDegradedMode(),
    zeroCostPolicy: {
      isZeroCostActive: true,
      freeTierOnly: true,
      paidUpgradeDisabled: true
    }
  });
});

// Startup verification of existing connections and automated schedule loop
if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL) {
  platformConnectionService.verifyExistingConnections().catch((err: any) => {
    console.warn('[PlatformConnectionService] Startup verification non-fatal notice:', err?.message || err);
  });
  cloudRuntimeController.startScheduledEvaluationLoop(30000);
}

if (process.env.NODE_ENV !== 'test' && !process.env.VERCEL && !process.env.VITE_SSR_API && !process.env.SERVER_ENTRY) {
  app.listen(PORT, () => {
    console.log(`[AI Live Commerce Server] Running at http://localhost:${PORT}`);
  });
}

export default app;
