import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Server, AlertCircle } from 'lucide-react';
import {
  DEFAULT_APK_SERVER_URL,
  api,
  getServerUrl,
  isNativeApp,
  onUnauthorized,
  setServerUrl,
  type UpdateCheckResponse,
} from './api/client';
import type { Paper, Provider } from './types';
import { AuthGate } from './components/AuthGate';
import { LibraryView } from './components/Library/LibraryView';
import { ReaderView } from './components/Reader/ReaderView';
import { SettingsModal, type SettingsTab } from './components/Settings/SettingsModal';
import { UpdateModal } from './components/Settings/UpdateModal';
import { QuickGuideModal } from './components/QuickGuideModal';
import {
  CopilotDialog,
  type CopilotContext,
  type CopilotQuote,
} from './components/CopilotDialog';
import { SplitHandle } from './components/SplitHandle';

const LS_COPILOT_W = 'paperflow_layout_copilot_w';
function loadCopilotW(): number {
  try {
    const v = Number(localStorage.getItem(LS_COPILOT_W));
    if (Number.isFinite(v) && v >= 280 && v <= 680) return v;
  } catch {}
  return 380;
}

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [connError, setConnError] = useState('');
  const [serverDraft, setServerDraft] = useState(getServerUrl() || DEFAULT_APK_SERVER_URL);

  const [providers, setProviders] = useState<Provider[]>([]);
  const [activePaper, setActivePaper] = useState<Paper | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('providers');
  const [updateOpen, setUpdateOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResponse | null>(null);
  const [updateBannerDismissedTag, setUpdateBannerDismissedTag] = useState<string>(() => {
    try {
      return sessionStorage.getItem('paperflow_update_banner_dismissed_tag') || '';
    } catch {
      return '';
    }
  });
  const didAutoCheckUpdateRef = useRef(false);
  const updateAvailableVersion = updateInfo?.hasUpdate ? updateInfo.latestVersion : '';
  const showUpdateBanner = Boolean(
    updateInfo?.hasUpdate && updateBannerDismissedTag !== updateInfo.latestTag
  );

  // Persistent non-blocking docked Copilot state (shared across Library & all Papers)
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [copilotContext, setCopilotContext] = useState<CopilotContext | null>(null);
  const [pendingQuote, setPendingQuote] = useState<CopilotQuote | null>(null);
  const [copilotStreaming, setCopilotStreaming] = useState(false);
  const [copilotWidth, setCopilotWidth] = useState<number>(() => loadCopilotW());
  const noteInsertSeqRef = useRef(0);
  const [pendingNoteInsert, setPendingNoteInsert] = useState<{
    id: number;
    paperId: string;
    markdown: string;
  } | null>(null);

  useEffect(() => {
    try { localStorage.setItem(LS_COPILOT_W, String(copilotWidth)); } catch {}
  }, [copilotWidth]);

  const refreshProviders = useCallback(async () => {
    try {
      const list = await api.listProviders();
      setProviders(list);
    } catch {
      // handled by auth handler
    }
  }, []);

  const checkAuthAndLoad = useCallback(async () => {
    setConnError('');
    try {
      const st = await api.authStatus();
      if (st.authRequired && !st.authenticated) {
        setNeedsAuth(true);
      } else {
        setNeedsAuth(false);
        await refreshProviders();
      }
    } catch (err) {
      if (isNativeApp()) {
        setConnError(err instanceof Error ? err.message : '无法连接到服务器');
      } else {
        setNeedsAuth(false);
      }
    } finally {
      setAuthChecked(true);
    }
  }, [refreshProviders]);

  useEffect(() => {
    onUnauthorized(() => setNeedsAuth(true));
    void checkAuthAndLoad();
  }, [checkAuthAndLoad]);

  // Silent, non-blocking background update check once per Web UI visit (GitHub Releases only)
  useEffect(() => {
    if (!authChecked || needsAuth || connError || didAutoCheckUpdateRef.current) return;
    didAutoCheckUpdateRef.current = true;
    void api
      .checkSystemUpdate({ force: false })
      .then((res) => {
        setUpdateInfo(res);
      })
      .catch(() => {
        // Ignore offline / rate-limit errors silently
      });
  }, [authChecked, needsAuth, connError]);

  const handleDismissUpdateBanner = useCallback(() => {
    const tag = updateInfo?.latestTag || updateInfo?.latestVersion || 'dismissed';
    setUpdateBannerDismissedTag(tag);
    try {
      sessionStorage.setItem('paperflow_update_banner_dismissed_tag', tag);
    } catch {}
  }, [updateInfo]);

  const openSettings = (tab: SettingsTab = 'providers') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

  const handleOpenCopilot = useCallback((ctx: CopilotContext) => {
    setCopilotContext(ctx);
    setCopilotOpen(true);
  }, []);

  const handleToggleCopilot = useCallback((ctx: CopilotContext) => {
    setCopilotContext(ctx);
    setCopilotOpen((prev) => !prev);
  }, []);

  const handleAskCopilotQuote = useCallback((quote: CopilotQuote, ctx?: CopilotContext) => {
    if (ctx) setCopilotContext(ctx);
    setPendingQuote(quote);
    setCopilotOpen(true);
  }, []);

  if (!authChecked) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 text-slate-500">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        正在连接 PaperFlow 服务...
      </div>
    );
  }

  if (connError) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-sm space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-lg">
          <div className="flex items-start gap-2.5 text-rose-600">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <h2 className="text-sm font-semibold">无法连接到 PaperFlow 服务器</h2>
              <p className="mt-1 text-xs text-slate-600">{connError}</p>
            </div>
          </div>
          <div className="space-y-2">
            <label className="block text-[11px] font-medium text-slate-600">
              服务器地址
            </label>
            <input
              type="text"
              value={serverDraft}
              onChange={(e) => setServerDraft(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:border-blue-500"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setServerUrl(serverDraft);
              setAuthChecked(false);
              void checkAuthAndLoad();
            }}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-blue-600 py-2.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            <Server className="h-4 w-4" />
            保存并重试连接
          </button>
          <p className="text-[11px] leading-relaxed text-slate-400">
            提示：若平板开了 VPN/代理，请尝试关闭或将你的 PaperFlow 服务器域名加入直连规则。
          </p>
        </div>
      </div>
    );
  }

  if (needsAuth) {
    return (
      <AuthGate
        onSuccess={() => {
          setNeedsAuth(false);
          void refreshProviders();
        }}
      />
    );
  }

  return (
    <>
      <div className="flex h-full w-full overflow-hidden">
        <div className="flex h-full min-w-0 flex-1 overflow-hidden">
          {activePaper ? (
            <ReaderView
              paper={activePaper}
              providers={providers}
              copilotOpen={copilotOpen}
              copilotStreaming={copilotStreaming}
              onBack={() => {
                setPendingNoteInsert(null);
                setActivePaper(null);
              }}
              onOpenSettings={openSettings}
              onOpenGuide={() => setGuideOpen(true)}
              onOpenUpdate={() => setUpdateOpen(true)}
              updateBadge={updateAvailableVersion}
              onOpenCopilot={handleOpenCopilot}
              onToggleCopilot={handleToggleCopilot}
              onSyncCopilotContext={setCopilotContext}
              onAskCopilotQuote={handleAskCopilotQuote}
              externalNoteInsert={pendingNoteInsert}
              onConsumeExternalNoteInsert={() => setPendingNoteInsert(null)}
            />
          ) : (
            <LibraryView
              providers={providers}
              copilotOpen={copilotOpen}
              copilotStreaming={copilotStreaming}
              onOpenReader={(paper) => {
                setPendingNoteInsert(null);
                setActivePaper(paper);
              }}
              onOpenSettings={() => openSettings('providers')}
              onOpenGuide={() => setGuideOpen(true)}
              onOpenUpdate={() => setUpdateOpen(true)}
              updateBadge={updateAvailableVersion}
              updateInfo={updateInfo}
              showUpdateBanner={showUpdateBanner}
              onDismissUpdateBanner={handleDismissUpdateBanner}
              onOpenCopilot={handleOpenCopilot}
              onToggleCopilot={handleToggleCopilot}
              onSyncCopilotContext={setCopilotContext}
            />
          )}
        </div>

        {copilotOpen && (
          <SplitHandle
            orientation="vertical"
            className="hidden lg:block"
            title="拖动调整 Copilot 宽度（双击恢复默认）"
            onResize={(dx) =>
              setCopilotWidth((w) => Math.max(280, Math.min(680, w - dx)))
            }
            onReset={() => setCopilotWidth(380)}
          />
        )}

        <CopilotDialog
          open={copilotOpen}
          width={copilotWidth}
          context={copilotContext}
          providers={providers}
          pendingQuote={pendingQuote}
          onClearPendingQuote={() => setPendingQuote(null)}
          onRestorePendingQuote={setPendingQuote}
          onInsertReplyToNote={
            activePaper
              ? (markdown) =>
                  setPendingNoteInsert({
                    id: ++noteInsertSeqRef.current,
                    paperId: activePaper.id,
                    markdown,
                  })
              : undefined
          }
          onClose={() => setCopilotOpen(false)}
          onSettings={() => openSettings('providers')}
          onStreamingChange={setCopilotStreaming}
        />
      </div>

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        paperId={activePaper?.id}
        providers={providers}
        onClose={() => setSettingsOpen(false)}
        onRefreshProviders={refreshProviders}
        onOpenUpdate={() => setUpdateOpen(true)}
        updateBadge={updateAvailableVersion}
        onLoggedOut={() => {
          setSettingsOpen(false);
          setUpdateOpen(false);
          setActivePaper(null);
          setCopilotOpen(false);
          setPendingQuote(null);
          setPendingNoteInsert(null);
          setNeedsAuth(true);
        }}
      />

      <UpdateModal
        open={updateOpen}
        initialInfo={updateInfo}
        onClose={() => setUpdateOpen(false)}
        onUpdateInfo={(info) => {
          setUpdateInfo(info);
        }}
      />

      <QuickGuideModal
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        onOpenSettings={() => openSettings('providers')}
        onOpenUpdate={() => setUpdateOpen(true)}
      />
    </>
  );
}
