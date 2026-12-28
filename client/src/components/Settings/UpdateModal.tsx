import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api, streamSSE, type UpdateCheckResponse } from '../../api/client';
import { CopilotMarkdown } from '../CopilotMarkdown';

interface UpdateModalProps {
  open: boolean;
  initialInfo?: UpdateCheckResponse | null;
  onClose: () => void;
  onUpdateInfo?: (info: UpdateCheckResponse) => void;
}

type Phase = 'idle' | 'checking' | 'ready' | 'updating' | 'restarting' | 'done' | 'error';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

async function clearPwaCaches(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  try {
    const keys = await window.caches.keys();
    await Promise.all(
      keys.filter((k) => k.startsWith('paperflow-')).map((k) => window.caches.delete(k))
    );
  } catch {
    // ignore
  }
}

const DOCKER_UPGRADE_CMD = `docker compose pull && docker compose up -d --build`;

export const UpdateModal: React.FC<UpdateModalProps> = ({ open, initialInfo, onClose, onUpdateInfo }) => {
  const [phase, setPhase] = useState<Phase>('idle');
  const [info, setInfo] = useState<UpdateCheckResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [showProxy, setShowProxy] = useState(false);
  const [proxyUrl, setProxyUrl] = useState('');
  const [progress, setProgress] = useState(0);
  const [currentStepMsg, setCurrentStepMsg] = useState('');
  const [logs, setLogs] = useState<string[]>([]);
  const [backupName, setBackupName] = useState('');
  const [copiedDocker, setCopiedDocker] = useState(false);
  const [restartedVersion, setRestartedVersion] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const runCheck = useCallback(
    async (force = false, customProxy?: string) => {
      stopPolling();
      setPhase('checking');
      setErrorMsg('');
      try {
        const res = await api.checkSystemUpdate({
          force,
          proxyUrl: (customProxy ?? proxyUrl).trim() || undefined,
        });
        setInfo(res);
        onUpdateInfo?.(res);
        setPhase('ready');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setPhase('error');
      }
    },
    [proxyUrl, onUpdateInfo]
  );

  useEffect(() => {
    if (!open) {
      stopPolling();
      return;
    }
    if (phase === 'idle') {
      if (initialInfo) {
        setInfo(initialInfo);
        setPhase('ready');
      } else {
        void runCheck(false);
      }
    }
  }, [open, phase, initialInfo, runCheck]);

  useEffect(() => {
    return () => {
      stopPolling();
      abortRef.current?.abort();
    };
  }, []);

  if (!open) return null;

  const busy = phase === 'checking' || phase === 'updating' || phase === 'restarting';

  const startRestartPolling = (expectedVersion: string) => {
    setPhase('restarting');
    setProgress(98);
    setCurrentStepMsg('服务正在重启，等待新版本上线...');
    setLogs((prev) => [...prev, '正在等待新版本服务健康检查通过...']);
    const startedAt = Date.now();
    stopPolling();
    pollTimerRef.current = window.setInterval(async () => {
      const elapsed = Date.now() - startedAt;
      if (elapsed > 45000) {
        stopPolling();
        setPhase('error');
        setErrorMsg(
          '等待服务重启超时（可能仍在使用手动终端重启）。若终端窗口已重启，请直接刷新浏览器。'
        );
        return;
      }
      try {
        const h = await api.getHealth();
        if (h.ok) {
          stopPolling();
          await clearPwaCaches();
          setRestartedVersion(h.version || expectedVersion);
          setProgress(100);
          setCurrentStepMsg(`已成功更新并上线至 v${h.version || expectedVersion}！`);
          setLogs((prev) => [...prev, `新版本健康检查通过：v${h.version || expectedVersion}`]);
          setPhase('done');
        }
      } catch {
        // Expected while server is restarting
      }
    }, 1200);
  };

  const handleApplyUpdate = async (force = false) => {
    if (!info || busy) return;
    if (!info.env.canSelfUpdate) return;
    if (
      !window.confirm(
        `确定要将 PaperFlow 从 v${info.currentVersion} 热更新至 v${info.latestVersion} 吗？\n\n系统会先自动备份 SQLite 数据库，保留 .env、所有论文 PDF、批注与笔记，更新后自动重启服务。`
      )
    ) {
      return;
    }

    setPhase('updating');
    setErrorMsg('');
    setProgress(5);
    setBackupName('');
    setCurrentStepMsg('正在发起热更新任务...');
    setLogs([]);

    const controller = new AbortController();
    abortRef.current = controller;

    let donePayload: { targetVersion: string; restarting: boolean; backupPath?: string } | null = null;
    try {
      await streamSSE(
        '/api/system/update/apply',
        {
          targetTag: info.latestTag || undefined,
          force,
          proxyUrl: proxyUrl.trim() || '',
        },
        (ev) => {
          if (ev.type === 'step') {
            const msg = String(ev.message || '');
            const pct = Number(ev.progress || 0);
            setProgress(pct);
            setCurrentStepMsg(msg);
            setLogs((prev) => (prev[prev.length - 1] === msg ? prev : [...prev, msg]));
          } else if (ev.type === 'done') {
            donePayload = {
              targetVersion: String(ev.targetVersion || info.latestVersion),
              restarting: Boolean(ev.restarting),
              backupPath: String(ev.backupPath || ''),
            };
            if (donePayload.backupPath) setBackupName(donePayload.backupPath);
          } else if (ev.type === 'error') {
            throw new Error(String(ev.message || '热更新失败'));
          }
        },
        controller.signal
      );

      if (donePayload) {
        if ((donePayload as { restarting: boolean }).restarting) {
          startRestartPolling((donePayload as { targetVersion: string }).targetVersion);
        } else {
          await clearPwaCaches();
          setRestartedVersion((donePayload as { targetVersion: string }).targetVersion);
          setProgress(100);
          setPhase('done');
        }
      }
    } catch (err) {
      // If connection dropped right after server entered restart step, start polling anyway
      const msg = err instanceof Error ? err.message : String(err);
      if (/network|failed to fetch|aborted/i.test(msg) && progress >= 90) {
        startRestartPolling(info.latestVersion);
        return;
      }
      setErrorMsg(msg);
      setPhase('error');
    } finally {
      abortRef.current = null;
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-3 backdrop-blur-xs sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="检查更新与热更新"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <ArrowUpCircle className="h-5 w-5 text-blue-600" />
            <h2 className="text-base font-semibold text-slate-900">检查更新与热更新</h2>
          </div>
          <button
            type="button"
            disabled={phase === 'updating' || phase === 'restarting'}
            onClick={onClose}
            aria-label="关闭检查更新窗口"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs text-slate-700">
          {/* Safety banner */}
          <div className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 text-emerald-900">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <p className="leading-relaxed">
              更新前自动备份 SQLite 数据库并校验 <code>SHA256</code> 完整性，<strong>严格保留</strong>{' '}
              <code>.env</code>、所有论文 PDF、批注与学习笔记，完成后自动重启服务。
            </p>
          </div>

          {phase === 'checking' && (
            <div className="flex flex-col items-center justify-center gap-2 py-10 text-slate-500">
              <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
              <span>正在查询 GitHub 最新 Release 版本...</span>
            </div>
          )}

          {info && phase !== 'checking' && (
            <>
              {/* Version comparison card */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 p-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-slate-200 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                      当前 v{info.currentVersion}
                    </span>
                    <span className="text-slate-400">→</span>
                    <span
                      className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold ${
                        info.hasUpdate
                          ? 'bg-blue-600 text-white'
                          : 'bg-emerald-100 text-emerald-700'
                      }`}
                    >
                      最新 v{info.latestVersion}
                    </span>
                    {info.hasUpdate ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                        发现新版本
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                        <CheckCircle2 className="h-3 w-3" />
                        已是最新
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    仓库：{info.env.githubRepo}
                    {info.publishedAt ? ` · 发布于 ${formatDate(info.publishedAt)}` : ''}
                    {info.assetSize > 0 ? ` · 包大小 ${formatBytes(info.assetSize)}` : ''}
                  </div>
                </div>
                <a
                  href={info.releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600"
                >
                  查看 Release
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>

              {/* Docker warning */}
              {info.env.inDocker && (
                <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-amber-900">
                  <div className="font-semibold">当前运行在 Docker 容器环境中</div>
                  <p className="text-[11px] leading-relaxed">
                    容器内不支持自覆盖更新，请在宿主机执行以下命令升级：
                  </p>
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-900 px-3 py-2 font-mono text-[11px] text-slate-100">
                    <span className="truncate">{DOCKER_UPGRADE_CMD}</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(DOCKER_UPGRADE_CMD);
                        setCopiedDocker(true);
                        setTimeout(() => setCopiedDocker(false), 1800);
                      }}
                      className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-700 px-2 py-0.5 text-[10px] hover:bg-slate-600"
                    >
                      <Copy className="h-3 w-3" />
                      {copiedDocker ? '已复制' : '复制'}
                    </button>
                  </div>
                </div>
              )}

              {/* Release Notes */}
              {info.releaseNotes && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-slate-500">
                    {info.releaseTitle || `v${info.latestVersion} 更新说明`}
                  </div>
                  <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/50 p-3.5">
                    <CopilotMarkdown content={info.releaseNotes} />
                  </div>
                </div>
              )}
            </>
          )}

          {/* Optional proxy toggle */}
          <div className="rounded-xl border border-slate-200 p-3">
            <button
              type="button"
              onClick={() => setShowProxy((v) => !v)}
              className="flex w-full items-center justify-between text-[11px] font-medium text-slate-600 hover:text-slate-900"
            >
              <span>网络受限？填写临时 HTTP 代理（可选，不保存）</span>
              {showProxy ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
            {showProxy && (
              <div className="mt-2 flex gap-2">
                <input
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="http://127.0.0.1:7897"
                  disabled={busy}
                  className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500 disabled:bg-slate-100"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runCheck(true, proxyUrl)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  用代理检查
                </button>
              </div>
            )}
          </div>

          {/* Progress panel */}
          {(phase === 'updating' || phase === 'restarting' || phase === 'done') && (
            <div className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/50 p-3.5">
              <div className="flex items-center justify-between text-[11px] font-medium text-blue-900">
                <span className="inline-flex items-center gap-1.5">
                  {phase === 'done' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
                  )}
                  {currentStepMsg}
                </span>
                <span className="font-mono">{progress}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-blue-100">
                <div
                  className={`h-full transition-all duration-300 ${
                    phase === 'done' ? 'bg-emerald-500' : 'bg-blue-600'
                  }`}
                  style={{ width: `${progress}%` }}
                />
              </div>
              {logs.length > 0 && (
                <div className="max-h-28 space-y-0.5 overflow-y-auto rounded-lg bg-white/80 p-2 font-mono text-[10px] text-slate-600">
                  {logs.map((line, i) => (
                    <div key={i}>• {line}</div>
                  ))}
                </div>
              )}
              {backupName && (
                <div className="text-[10px] text-slate-500">
                  已备份数据库：<code>backups/{backupName}</code>
                </div>
              )}
            </div>
          )}

          {/* Error banner */}
          {phase === 'error' && errorMsg && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="leading-relaxed">{errorMsg}</div>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => void runCheck(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${phase === 'checking' ? 'animate-spin' : ''}`} />
            重新检查
          </button>

          <div className="flex items-center gap-2">
            {phase === 'done' ? (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                立即刷新页面{restartedVersion ? ` (v${restartedVersion})` : ''}
              </button>
            ) : info && info.env.canSelfUpdate && info.assetName ? (
              info.hasUpdate ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleApplyUpdate(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  一键热更新至 v{info.latestVersion}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleApplyUpdate(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重新安装 v{info.latestVersion}
                </button>
              )
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
};
