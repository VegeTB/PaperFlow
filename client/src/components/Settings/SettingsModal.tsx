import React, { useEffect, useState } from 'react';
import {
  X,
  Cpu,
  BookText,
  Server,
  CheckCircle2,
  AlertCircle,
  ArrowUpCircle,
  Loader2,
  LogOut,
} from 'lucide-react';
import {
  DEFAULT_APK_SERVER_URL,
  api,
  getServerUrl,
  isNativeApp,
  setServerUrl,
  testServerHealth,
} from '../../api/client';
import type { Provider } from '../../types';
import { ProviderManager } from './ProviderManager';
import { GlossaryManager } from './GlossaryManager';

export type SettingsTab = 'providers' | 'glossary' | 'server';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  paperId?: string;
  providers: Provider[];
  onClose: () => void;
  onRefreshProviders: () => Promise<void>;
  onOpenUpdate?: () => void;
  updateBadge?: string;
  onLoggedOut: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialTab = 'providers',
  paperId,
  providers,
  onClose,
  onRefreshProviders,
  onOpenUpdate,
  updateBadge,
  onLoggedOut,
}) => {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [serverDraft, setServerDraft] = useState(getServerUrl() || DEFAULT_APK_SERVER_URL);
  const [pinging, setPinging] = useState(false);
  const [pingRes, setPingRes] = useState<{ ok: boolean; msg: string } | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setServerDraft(getServerUrl() || (isNativeApp() ? DEFAULT_APK_SERVER_URL : ''));
      setPingRes(null);
    }
  }, [open, initialTab]);

  if (!open) return null;

  const handleTestAndSave = async () => {
    setPinging(true);
    setPingRes(null);
    const target = serverDraft.trim() || (isNativeApp() ? DEFAULT_APK_SERVER_URL : window.location.origin);
    const res = await testServerHealth(target);
    setPinging(false);
    if (res.ok) {
      setServerUrl(serverDraft.trim());
      setPingRes({ ok: true, msg: `已保存并连通 (${res.latencyMs}ms)` });
    } else {
      setPingRes({ ok: false, msg: `连接失败：${res.error || '请检查地址或代理设置'}` });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-3 backdrop-blur-xs sm:p-6">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-base font-semibold text-slate-900">设置</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-1 border-b border-slate-200 bg-slate-50 px-4 pt-2">
          <button
            type="button"
            onClick={() => setTab('providers')}
            className={`inline-flex items-center gap-1.5 rounded-t-lg px-3.5 py-2 text-xs font-medium transition ${
              tab === 'providers'
                ? 'border border-b-white border-slate-200 bg-white text-blue-600'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Cpu className="h-3.5 w-3.5" />
            AI 模型接口
          </button>
          <button
            type="button"
            onClick={() => setTab('glossary')}
            className={`inline-flex items-center gap-1.5 rounded-t-lg px-3.5 py-2 text-xs font-medium transition ${
              tab === 'glossary'
                ? 'border border-b-white border-slate-200 bg-white text-blue-600'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <BookText className="h-3.5 w-3.5" />
            提示词与术语表
          </button>
          <button
            type="button"
            onClick={() => setTab('server')}
            className={`inline-flex items-center gap-1.5 rounded-t-lg px-3.5 py-2 text-xs font-medium transition ${
              tab === 'server'
                ? 'border border-b-white border-slate-200 bg-white text-blue-600'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Server className="h-3.5 w-3.5" />
            服务器与账号
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-5">
          {tab === 'providers' && (
            <ProviderManager providers={providers} onRefresh={onRefreshProviders} />
          )}
          {tab === 'glossary' && <GlossaryManager paperId={paperId} />}
          {tab === 'server' && (
            <div className="space-y-5 text-sm text-slate-700">
              <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4">
                <h3 className="font-semibold text-blue-900">多端实时同步架构</h3>
                <p className="mt-1 text-xs leading-relaxed text-blue-800">
                  电脑 Web 端和平板 APK 共享同一个 PaperFlow 云端数据库：文献库、PDF、分类标签、阅读进度、1:1 AI 拆分译文、批注与模型接口配置全部实时同步。
                </p>
              </div>

              <div className="space-y-3 rounded-xl border border-slate-200 p-4">
                <label className="block text-xs font-semibold text-slate-800">
                  当前服务器地址 {isNativeApp() ? '（Android APK 模式）' : '（Web 模式留空则使用当前域名）'}
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={serverDraft}
                    onChange={(e) => setServerDraft(e.target.value)}
                    placeholder={DEFAULT_APK_SERVER_URL}
                    className="min-w-[220px] flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() => void handleTestAndSave()}
                    disabled={pinging}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {pinging && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    测试并保存
                  </button>
                </div>
                {pingRes && (
                  <p
                    className={`inline-flex items-center gap-1.5 text-xs ${
                      pingRes.ok ? 'text-emerald-700' : 'text-rose-600'
                    }`}
                  >
                    {pingRes.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    ) : (
                      <AlertCircle className="h-3.5 w-3.5" />
                    )}
                    {pingRes.msg}
                  </p>
                )}
              </div>

              {onOpenUpdate && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4">
                  <div>
                    <div className="text-xs font-semibold text-slate-900">版本与热更新</div>
                    <div className="text-[11px] text-slate-500">
                      从 GitHub Releases 检查新版本，自动备份数据库后一键热更新。
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenUpdate();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                  >
                    <ArrowUpCircle className="h-3.5 w-3.5" />
                    {updateBadge ? `有新版本 v${updateBadge}` : '检查更新'}
                  </button>
                </div>
              )}

              <div className="flex items-center justify-between rounded-xl border border-slate-200 p-4">
                <div>
                  <div className="text-xs font-semibold text-slate-900">退出当前登录</div>
                  <div className="text-[11px] text-slate-500">清除本机保存的访问令牌，不会删除服务器上的文献数据。</div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await api.logout();
                    onLoggedOut();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-100"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  退出登录
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
