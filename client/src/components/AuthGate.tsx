import React, { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Loader2,
  Lock,
  Server,
  AlertCircle,
} from 'lucide-react';
import {
  DEFAULT_APK_SERVER_URL,
  api,
  getServerUrl,
  isNativeApp,
  setServerUrl,
  testServerHealth,
} from '../api/client';

interface AuthGateProps {
  onSuccess: () => void;
}

export const AuthGate: React.FC<AuthGateProps> = ({ onSuccess }) => {
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [showServerCfg, setShowServerCfg] = useState(isNativeApp());
  const [serverInput, setServerInput] = useState(getServerUrl() || DEFAULT_APK_SERVER_URL);
  const [pingStatus, setPingStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [pinging, setPinging] = useState(false);

  const handleTest = async () => {
    setPinging(true);
    setPingStatus(null);
    const url = serverInput.trim();
    const res = await testServerHealth(url);
    setPinging(false);
    if (res.ok) {
      setServerUrl(url);
      setPingStatus({ ok: true, msg: `连接成功 (${res.latencyMs}ms)` });
    } else {
      setPingStatus({ ok: false, msg: `无法连接：${res.error || '超时'}` });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    if (showServerCfg && serverInput.trim()) {
      setServerUrl(serverInput.trim());
    }
    setLoading(true);
    setError('');
    try {
      await api.login(password);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full items-center justify-center bg-gradient-to-br from-slate-50 via-blue-50/45 to-indigo-50/55 px-4">
      <div className="pf-fade-in w-full max-w-md rounded-3xl border border-slate-200/80 bg-white/95 p-8 shadow-xl backdrop-blur-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3.5 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-500/20">
            <BookOpen className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">PaperFlow</h1>
          <p className="mt-1 text-xs text-slate-500">自托管 AI 学术文献库 &amp; 1:1 双语阅读工作台</p>
          <div className="mt-3.5 flex flex-wrap justify-center gap-1.5 text-[10px] font-medium text-slate-600">
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5">双栏 1:1 翻译</span>
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5">PDF 气泡批注</span>
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5">Word 笔记导出</span>
            <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5">多会话 Copilot</span>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="relative">
            <Lock className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入访问口令"
              autoFocus
              className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 pl-10 pr-4 text-sm text-slate-900 outline-none transition focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/20"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowServerCfg((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-blue-600"
          >
            <Server className="h-3.5 w-3.5" />
            {showServerCfg ? '隐藏服务器地址设置' : '配置服务器地址'}
          </button>

          {showServerCfg && (
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <label className="block text-[11px] font-medium text-slate-600">
                服务器地址（Web 留空自动用当前域名）
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={serverInput}
                  onChange={(e) => setServerInput(e.target.value)}
                  placeholder={DEFAULT_APK_SERVER_URL}
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => void handleTest()}
                  disabled={pinging}
                  className="shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  {pinging ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '测试'}
                </button>
              </div>
              {pingStatus && (
                <div
                  className={`flex items-center gap-1 text-[11px] ${
                    pingStatus.ok ? 'text-emerald-600' : 'text-rose-600'
                  }`}
                >
                  {pingStatus.ok ? (
                    <CheckCircle2 className="h-3 w-3 shrink-0" />
                  ) : (
                    <AlertCircle className="h-3 w-3 shrink-0" />
                  )}
                  <span className="truncate">{pingStatus.msg}</span>
                </div>
              )}
            </div>
          )}

          {error && <p className="text-xs text-rose-600">{error}</p>}

          <button
            type="submit"
            disabled={loading || !password.trim()}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-2.5 text-sm font-medium text-white transition hover:bg-blue-700 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
            登录文献库
          </button>
        </form>
      </div>
    </div>
  );
};
