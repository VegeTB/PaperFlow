import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Server, AlertCircle } from 'lucide-react';
import {
  DEFAULT_APK_SERVER_URL,
  api,
  getServerUrl,
  isNativeApp,
  onUnauthorized,
  setServerUrl,
} from './api/client';
import type { Paper, Provider } from './types';
import { AuthGate } from './components/AuthGate';
import { LibraryView } from './components/Library/LibraryView';
import { ReaderView } from './components/Reader/ReaderView';
import { SettingsModal, type SettingsTab } from './components/Settings/SettingsModal';

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [connError, setConnError] = useState('');
  const [serverDraft, setServerDraft] = useState(getServerUrl() || DEFAULT_APK_SERVER_URL);

  const [providers, setProviders] = useState<Provider[]>([]);
  const [activePaper, setActivePaper] = useState<Paper | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('providers');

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

  const openSettings = (tab: SettingsTab = 'providers') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  };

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
      {activePaper ? (
        <ReaderView
          paper={activePaper}
          providers={providers}
          onBack={() => setActivePaper(null)}
          onOpenSettings={openSettings}
        />
      ) : (
        <LibraryView
          providers={providers}
          onOpenReader={(paper) => setActivePaper(paper)}
          onOpenSettings={() => openSettings('providers')}
        />
      )}

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        paperId={activePaper?.id}
        providers={providers}
        onClose={() => setSettingsOpen(false)}
        onRefreshProviders={refreshProviders}
        onLoggedOut={() => {
          setSettingsOpen(false);
          setActivePaper(null);
          setNeedsAuth(true);
        }}
      />
    </>
  );
}
