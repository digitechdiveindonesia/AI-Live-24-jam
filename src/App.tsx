import React, { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { OverviewPage } from './pages/OverviewPage';
import { LiveControlPage } from './pages/LiveControlPage';
import { LiveChatPage } from './pages/LiveChatPage';
import { ProductsPage } from './pages/ProductsPage';
import { AiHostPage } from './pages/AiHostPage';
import { KnowledgePage } from './pages/KnowledgePage';
import { PlatformPage } from './pages/PlatformPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { SystemPage } from './pages/SystemPage';
import { BroadcastStagePage } from './pages/BroadcastStagePage';
import { BroadcastSession, ProductItem, LiveChatMessage } from './types';
import { apiFetch, getAdminToken, setAdminToken, clearAdminToken, AUTH_REQUIRED_EVENT } from './utils/api';

// Bootstrap session baseline reset for REAL TEST MODE (zero baseline metrics)
const BOOTSTRAP_SESSION: BroadcastSession = {
  id: 'LIVE-REAL-TEST-001',
  title: 'Sari Glow Live Broadcast (REAL TEST MODE)',
  runtime: '00:00:00',
  viewers: 0,
  gmv: 'Rp0',
  orders: 0,
  isLive: false,
  isAiHostOn: true,
  isMuted: false,
  isPaused: false,
  isMicTakeover: false,
  activeState: 'IDLE',
  liveTranscript: 'Sistem siap dalam REAL TEST MODE. Menunggu broadcast dimulai...',
  chatActivityPerMin: 0,
  aiHandledRate: 0,
  isRealTestMode: true
};

const BOOTSTRAP_PRODUCTS: ProductItem[] = [
  {
    id: 'prod-001',
    sku: 'SKU-001',
    title: 'Serum X – Brightening Booster',
    brand: 'Sari Glow Official',
    category: 'Skincare',
    basePrice: 79000,
    strikePrice: 99000,
    promoBadge: '20% OFF',
    totalStock: 23,
    isLowStock: false,
    isOutOfStock: false,
    isOnAir: true,
    variants: [{ name: '20ml Travel Size', stock: 15 }, { name: '50ml Jumbo', stock: 8 }],
    bpomNumber: 'NA18231900452',
    imageUrl: 'https://images.unsplash.com/photo-1620916566398-39f1143ab7be?w=500&auto=format&fit=crop&q=60',
    syncStatus: 'SYNCED'
  }
];

export const App: React.FC = () => {
  const [session, setSession] = useState<BroadcastSession>(BOOTSTRAP_SESSION);
  const [products, setProducts] = useState<ProductItem[]>(BOOTSTRAP_PRODUCTS);
  const [selectedProduct, setSelectedProduct] = useState<ProductItem>(BOOTSTRAP_PRODUCTS[0]);
  const [chatMessages, setChatMessages] = useState<LiveChatMessage[]>([]);
  const [scriptBlocks, setScriptBlocks] = useState<any[]>([]);
  const [recentEvents, setRecentEvents] = useState<any[]>([]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [authenticated, setAuthenticated] = useState<boolean>(() => Boolean(getAdminToken()));
  const [loginToken, setLoginToken] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);

  useEffect(() => {
    const onAuthRequired = () => setAuthenticated(false);
    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError('');
    setAdminToken(loginToken);
    try {
      const res = await apiFetch('/api/session/status');
      if (res.ok) {
        setAuthenticated(true);
        setLoginToken('');
      } else if (res.status === 503) {
        clearAdminToken();
        setLoginError('Server belum dikonfigurasi: set env ADMIN_API_TOKEN di Vercel lalu redeploy.');
      } else {
        clearAdminToken();
        setLoginError('Token admin salah. Coba lagi.');
      }
    } catch {
      clearAdminToken();
      setLoginError('Tidak bisa menghubungi server.');
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = () => {
    clearAdminToken();
    setAuthenticated(false);
  };

  // 1. Fetch Real Backend Data on Mount
  useEffect(() => {
    if (!authenticated) return;
    // A. Fetch Authoritative Products
    apiFetch('/api/products')
      .then(res => res.json())
      .then(data => {
        if (data.success && data.products && data.products.length > 0) {
          const mapped: ProductItem[] = data.products.map((p: any, idx: number) => ({
            id: p.sku || `prod-${idx}`,
            sku: p.sku,
            title: p.name,
            brand: p.brand || 'Sari Glow Official',
            category: p.category,
            basePrice: p.salePrice || p.basePrice,
            strikePrice: p.salePrice < p.basePrice ? p.basePrice : undefined,
            promoBadge: p.promoTitle || (p.discountPercent > 0 ? `${p.discountPercent}% OFF` : undefined),
            totalStock: p.totalStock ?? 0,
            isLowStock: p.isLowStock ?? false,
            isOutOfStock: p.isOutOfStock ?? false,
            isOnAir: idx === 0,
            variants: (p.variants || []).map((v: any) => ({ name: v.variant_name || v.name, stock: v.stock })),
            bpomNumber: p.bpomNumber || '',
            imageUrl: p.imageUrl || 'https://images.unsplash.com/photo-1620916566398-39f1143ab7be?w=500&auto=format&fit=crop&q=60',
            syncStatus: 'SYNCED'
          }));
          setProducts(mapped);
          setSelectedProduct(mapped[0]);
        }
      })
      .catch(err => console.warn('[App] Could not load products:', err));

    // B. Fetch Live Session State
    apiFetch('/api/session/status')
      .then(res => res.json())
      .then(data => {
        if (data.success && data.session) {
          const s = data.session;
          setSession(prev => ({
            ...prev,
            id: s.id || prev.id,
            title: s.title || prev.title,
            isLive: s.status === 'RUNNING' || s.status === 'LIVE',
            isAiHostOn: s.is_ai_host_on ?? prev.isAiHostOn,
            isPaused: s.is_paused ?? prev.isPaused,
            isMicTakeover: s.is_mic_takeover ?? prev.isMicTakeover,
            activeState: s.current_host_state || prev.activeState,
            viewers: s.viewers !== undefined ? s.viewers : prev.viewers,
            orders: s.orders !== undefined ? s.orders : prev.orders,
            gmv: s.gmv !== undefined ? s.gmv : prev.gmv
          }));
        }
      })
      .catch(err => console.warn('[App] Could not load session status:', err));

    // C. Fetch Conversations
    apiFetch('/api/conversations')
      .then(res => res.json())
      .then(data => {
        if (data.success && data.conversations) {
          const msgs: LiveChatMessage[] = [];
          data.conversations.forEach((conv: any) => {
            const recent = conv.recentMessages || [];
            for (let i = 0; i < recent.length; i++) {
              const m = recent[i];
              if (m.role === 'AI') continue;
              const nextMsg = recent[i + 1];
              const pairedAi = nextMsg && nextMsg.role === 'AI' ? nextMsg : undefined;
              msgs.push({
                id: m.message_id || `msg-${conv.conversation_id}-${i}`,
                author: conv.customer_name || 'Viewer',
                handle: conv.handle || '@viewer',
                platform: conv.platform || 'TikTok',
                text: m.content || '',
                time: 'Baru saja',
                intent: m.metadata?.intent || pairedAi?.metadata?.intent || 'GENERAL_QUESTION',
                intentConfidence: 0.95,
                verifiedSku: m.metadata?.productId || pairedAi?.metadata?.productId || 'SKU-001',
                guardrailStatus: pairedAi?.metadata?.guardrailStatus || m.metadata?.guardrailStatus || 'APPROVED',
                aiReply: pairedAi?.content,
                latencyMs: pairedAi?.metadata?.latencyMs || m.metadata?.latencyMs || 350
              });
            }
          });
          if (msgs.length > 0) setChatMessages(msgs);
        }
      })
      .catch(err => console.warn('[App] Could not load conversations:', err));

    // D. Fetch Selling Scripts
    apiFetch('/api/scripts')
      .then(res => res.json())
      .then(data => {
        if (data.success && data.scriptBlocks) {
          const blocks = data.scriptBlocks.map((sb: any) => ({
            id: sb.id,
            step: sb.step_name,
            content: sb.content,
            durationSec: sb.duration_sec,
            isActive: sb.is_active
          }));
          setScriptBlocks(blocks);
        }
      })
      .catch(err => console.warn('[App] Could not load scripts:', err));

    // E. Fetch Events
    const fetchEvents = () => {
      apiFetch('/api/events')
        .then(res => res.json())
        .then(data => {
          if (data.auditLogs) {
            const evts = data.auditLogs.map((log: any) => ({
              id: log.id,
              time: new Date(log.timestamp).toLocaleTimeString('id-ID'),
              text: `${log.action}: ${log.target}`,
              type: log.operator === 'SYSTEM' ? 'SYSTEM' : 'AI'
            }));
            setRecentEvents(evts);
          }
        })
        .catch(err => console.warn('[App] Could not load events:', err));
    };
    fetchEvents();

    // Periodic Real-Time Sync Loop
    const syncTimer = setInterval(() => {
      apiFetch('/api/session/status')
        .then(res => res.json())
        .then(data => {
          if (data.success && data.session) {
            const s = data.session;
            setSession(prev => ({
              ...prev,
              id: s.id || prev.id,
              title: s.title || prev.title,
              isLive: s.status === 'RUNNING' || s.status === 'LIVE',
              isAiHostOn: s.is_ai_host_on ?? prev.isAiHostOn,
              isPaused: s.is_paused ?? prev.isPaused,
              isMicTakeover: s.is_mic_takeover ?? prev.isMicTakeover,
              activeState: s.current_host_state || prev.activeState,
              viewers: s.viewers !== undefined ? s.viewers : prev.viewers,
              orders: s.orders !== undefined ? s.orders : prev.orders,
              gmv: s.gmv !== undefined ? s.gmv : prev.gmv
            }));
          }
        })
        .catch(() => {});
      fetchEvents();
    }, 4000);

    return () => clearInterval(syncTimer);
  }, [authenticated]);

  const handleStartLive = async () => {
    try {
      const res = await apiFetch('/api/session/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionCode: 'SES-LIVE-PROD-01',
          title: 'Sari Glow Live Broadcast (REAL TEST MODE)'
        })
      });
      const data = await res.json();
      if (data.success && data.session) {
        setSession(prev => ({
          ...prev,
          id: data.session.id || prev.id,
          isLive: true,
          isAiHostOn: true,
          activeState: data.session.current_host_state || 'PRODUCT_INTRO'
        }));
      }
    } catch (err) {
      console.error('[App] Start Live error:', err);
    }
  };

  const handleStopLive = async () => {
    try {
      const res = await apiFetch('/api/session/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'OPERATOR_STOP' })
      });
      const data = await res.json();
      if (data.success) {
        setSession(prev => ({
          ...prev,
          isLive: false,
          isAiHostOn: false,
          activeState: 'OFFLINE'
        }));
      }
    } catch (err) {
      console.error('[App] Stop Live error:', err);
    }
  };

  const handleToggleAi = async () => {
    try {
      const res = await apiFetch('/api/host/toggle', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        setSession(prev => ({
          ...prev,
          isAiHostOn: data.isAiHostOn,
          activeState: data.state
        }));
      }
    } catch {
      setSession(prev => ({ ...prev, isAiHostOn: !prev.isAiHostOn }));
    }
  };

  const handleTogglePause = async () => {
    const isPaused = session.isPaused;
    const endpoint = isPaused ? '/api/session/resume' : '/api/session/pause';
    try {
      const res = await apiFetch(endpoint, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        setSession(prev => ({ ...prev, isPaused: !isPaused }));
      }
    } catch {
      setSession(prev => ({ ...prev, isPaused: !isPaused }));
    }
  };

  const handleToggleMic = async () => {
    try {
      const res = await apiFetch('/api/host/takeover', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        setSession(prev => ({
          ...prev,
          isMicTakeover: data.isMicTakeover,
          activeState: data.state
        }));
      }
    } catch {
      setSession(prev => ({ ...prev, isMicTakeover: !prev.isMicTakeover }));
    }
  };

  const handleEmergencyStop = async () => {
    try {
      await apiFetch('/api/session/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'EMERGENCY_HALT', cancelCurrentResponse: true })
      });
    } catch (err) {
      console.error('Stop error:', err);
    }
    setSession(prev => ({
      ...prev,
      isLive: false,
      isAiHostOn: false,
      activeState: 'IDLE'
    }));
  };

  const handleSendMessage = async (text: string) => {
    try {
      const res = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          author: 'Operator Test',
          handle: '@operator',
          platform: 'TikTok',
          sku: selectedProduct.sku,
          skipTtsDelay: true
        })
      });
      const data = await res.json();

      const newMsg: LiveChatMessage = {
        id: `msg-${Date.now()}`,
        author: 'Operator Test',
        handle: '@operator',
        platform: 'TikTok',
        text,
        time: 'Baru saja',
        intent: data.data?.detectedIntent || data.data?.intent || 'GENERAL_QUESTION',
        intentConfidence: data.data?.intentConfidence ?? data.data?.confidence ?? 0.95,
        verifiedSku: data.data?.matchedSku || selectedProduct.sku,
        guardrailStatus: data.data?.guardrailStatus || 'APPROVED',
        aiReply: data.data?.generatedResponse || data.data?.response || `Menjawab untuk ${selectedProduct.title}: Produk siap checkout di keranjang kuning ya kak!`,
        latencyMs: data.data?.executionLatencyMs || data.data?.latencyMs || 340
      };
      setChatMessages(prev => [newMsg, ...prev]);
    } catch (err) {
      console.error('Chat error:', err);
    }
  };

  const handleUpdateStock = async (sku: string, newStock: number) => {
    try {
      await apiFetch(`/api/products/${sku}/stock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newStock })
      });
    } catch (err) {
      console.warn('Could not persist stock:', err);
    }

    setProducts(prev => prev.map(p => (p.sku === sku ? {
      ...p,
      totalStock: newStock,
      isLowStock: newStock <= 10,
      isOutOfStock: newStock <= 0
    } : p)));
    if (selectedProduct.sku === sku) {
      setSelectedProduct(prev => ({
        ...prev,
        totalStock: newStock,
        isLowStock: newStock <= 10,
        isOutOfStock: newStock <= 0
      }));
    }
  };

  const handleSelectScriptBlock = (id: string) => {
    const target = scriptBlocks.find(b => b.id === id);
    setScriptBlocks(prev => prev.map(b => ({ ...b, isActive: b.id === id })));
    if (target?.step) {
      apiFetch('/api/host/step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ step: target.step })
      }).catch(() => {});
    }
  };

  if (!authenticated) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0B0F19] text-[#F1F5F9] px-4">
        <form onSubmit={handleLogin} className="w-full max-w-sm bg-[#111827] border border-slate-700 rounded-2xl p-6 space-y-4">
          <div>
            <h1 className="text-lg font-bold">AI Live Commerce</h1>
            <p className="text-xs text-slate-400 mt-1">Masukkan token admin untuk membuka dashboard. Token disimpan hanya selama tab ini terbuka.</p>
          </div>
          <input
            type="password"
            value={loginToken}
            onChange={(e) => setLoginToken(e.target.value)}
            placeholder="Token admin (ADMIN_API_TOKEN)"
            autoComplete="current-password"
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2.5 text-sm text-slate-200"
          />
          {loginError && <p className="text-xs text-rose-300">{loginError}</p>}
          <button type="submit" disabled={loginBusy || !loginToken.trim()} className="w-full bg-cyan-500 text-slate-950 font-semibold rounded-lg px-3 py-2.5 text-sm disabled:opacity-50">
            {loginBusy ? 'Memeriksa...' : 'Masuk'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <BrowserRouter>
      <div className="flex h-screen w-screen overflow-hidden bg-[#0B0F19] text-[#F1F5F9]">
        {/* Responsive Sidebar (Desktop fixed + Mobile Drawer) */}
        <Sidebar isOpen={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)} />

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
          {/* Global Compact Header */}
          <Header
            isLive={session.isLive}
            sessionId={session.id}
            platform="TikTok + Shopee"
            isAiHostOn={session.isAiHostOn}
            isPaused={session.isPaused}
            isMicTakeover={session.isMicTakeover}
            onOpenMenu={() => setMobileMenuOpen(true)}
            onStartLive={handleStartLive}
            onStopLive={handleStopLive}
            onToggleAi={handleToggleAi}
            onTogglePause={handleTogglePause}
            onToggleMic={handleToggleMic}
            onEmergencyStop={handleEmergencyStop}
            onLogout={handleLogout}
          />

          {/* Views */}
          <main className="flex-1 overflow-y-auto">
            <Routes>
              <Route
                path="/"
                element={
                  <OverviewPage
                    session={session}
                    currentProduct={selectedProduct}
                    recentEvents={recentEvents}
                  />
                }
              />
              <Route
                path="/stage"
                element={
                  <BroadcastStagePage
                    session={session}
                    products={products}
                    currentProduct={selectedProduct}
                    onSelectProduct={setSelectedProduct}
                    onStartLive={handleStartLive}
                    onStopLive={handleStopLive}
                  />
                }
              />
              <Route
                path="/live-control"
                element={
                  <LiveControlPage
                    session={session}
                    currentProduct={selectedProduct}
                    scriptBlocks={scriptBlocks}
                    onStartLive={handleStartLive}
                    onStopLive={handleStopLive}
                    onToggleAi={handleToggleAi}
                    onToggleTakeover={handleToggleMic}
                    onSelectScriptBlock={handleSelectScriptBlock}
                  />
                }
              />
              <Route
                path="/live-chat"
                element={
                  <LiveChatPage
                    messages={chatMessages}
                    currentProduct={selectedProduct}
                    onSendMessage={handleSendMessage}
                  />
                }
              />
              <Route
                path="/products"
                element={
                  <ProductsPage
                    products={products}
                    onSelectProduct={setSelectedProduct}
                    onUpdateStock={handleUpdateStock}
                  />
                }
              />
              <Route
                path="/ai-host"
                element={
                  <AiHostPage
                    session={session}
                    onToggleAi={handleToggleAi}
                  />
                }
              />
              <Route path="/knowledge" element={<KnowledgePage />} />
              <Route path="/platform" element={<PlatformPage />} />
              <Route path="/analytics" element={<AnalyticsPage session={session} />} />
              <Route path="/system" element={<SystemPage onEmergencyStop={handleEmergencyStop} />} />
            </Routes>
          </main>
        </div>
      </div>
    </BrowserRouter>
  );
};

export default App;
