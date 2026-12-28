import React, { useRef, useState } from 'react';
import {
  ArrowUpCircle,
  BookMarked,
  BookOpen,
  Bot,
  CheckSquare,
  CloudDownload,
  Compass,
  FilePlus2,
  FileText,
  FolderInput,
  Link2,
  Loader2,
  Menu,
  Search,
  Square,
  Star,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { UpdateCheckResponse } from '../../api/client';
import type { Folder, Paper, ReadStatus, TranslationJob } from '../../types';

interface PaperListProps {
  papers: Paper[];
  folders: Folder[];
  selectedPaperId: string | null;
  searchQuery: string;
  sortBy: string;
  uploading: boolean;
  heading: string;
  activeFolderId: string;
  noPdfCount: number;
  providerCount?: number;
  batchFetchStatus: { running: boolean; text: string } | null;
  activeJobsByPaper: Record<string, TranslationJob>;
  onSearchChange: (q: string) => void;
  onSortChange: (sort: string) => void;
  onSelectPaper: (paper: Paper) => void;
  onOpenReader: (paper: Paper) => void;
  onOpenCopilot: () => void;
  copilotOpen?: boolean;
  copilotStreaming?: boolean;
  onToggleStar: (paper: Paper) => void;
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onImportRis: (params: { file?: File; risText?: string; folderId?: string }) => Promise<void>;
  onImportDoi: (doi: string, folderId?: string, downloadOaPdf?: boolean) => Promise<void>;
  onImportUrl: (url: string, folderId?: string) => Promise<void>;
  onBatchAction: (ids: string[], action: 'add_folder' | 'add_tag' | 'set_read_status' | 'delete', value?: string) => Promise<void>;
  onBatchFetchPdf: (paperIds?: string[]) => void;
  onStopBatchFetchPdf: () => void;
  onCancelJob: (paperId: string) => void;
  onOpenCitation: (papers: Paper[]) => void;
  onOpenSettings?: () => void;
  onOpenGuide?: () => void;
  onOpenUpdate?: () => void;
  updateInfo?: UpdateCheckResponse | null;
  showUpdateBanner?: boolean;
  onDismissUpdateBanner?: () => void;
  onOpenSidebarMobile: () => void;
}

const READ_BADGE: Record<ReadStatus, { label: string; cls: string }> = {
  unread: { label: '未读', cls: 'bg-blue-500' },
  reading: { label: '在读', cls: 'bg-amber-400' },
  done: { label: '已读', cls: 'bg-emerald-500' },
};

export const PaperList: React.FC<PaperListProps> = ({
  papers,
  folders,
  selectedPaperId,
  searchQuery,
  sortBy,
  uploading,
  heading,
  activeFolderId,
  noPdfCount,
  providerCount = 1,
  batchFetchStatus,
  activeJobsByPaper,
  onSearchChange,
  onSortChange,
  onSelectPaper,
  onOpenReader,
  onOpenCopilot,
  copilotOpen = false,
  copilotStreaming = false,
  onToggleStar,
  onUploadFiles,
  onImportRis,
  onImportDoi,
  onImportUrl,
  onBatchAction,
  onBatchFetchPdf,
  onStopBatchFetchPdf,
  onCancelJob,
  onOpenCitation,
  onOpenSettings,
  onOpenGuide,
  onOpenUpdate,
  updateInfo,
  showUpdateBanner = false,
  onDismissUpdateBanner,
  onOpenSidebarMobile,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const risFileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  // Batch multi-select
  const [batchMode, setBatchMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [batchFolderId, setBatchFolderId] = useState('');
  const [batchTag, setBatchTag] = useState('');

  // Import modals
  const [modal, setModal] = useState<'none' | 'ris' | 'doi' | 'url'>('none');
  const [targetFolderId, setTargetFolderId] = useState(activeFolderId || '');
  const [risText, setRisText] = useState('');
  const [risFile, setRisFile] = useState<File | null>(null);
  const [doiInput, setDoiInput] = useState('');
  const [downloadOa, setDownloadOa] = useState(true);
  const [urlInput, setUrlInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [modalError, setModalError] = useState('');
  const [guideDismissed, setGuideDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('paperflow_onboarding_dismissed_v1') === '1';
    } catch {
      return false;
    }
  });
  const showOnboarding = !guideDismissed && (providerCount === 0 || papers.length === 0);
  const dismissOnboarding = () => {
    setGuideDismissed(true);
    try {
      localStorage.setItem('paperflow_onboarding_dismissed_v1', '1');
    } catch {}
  };

  const openModal = (kind: 'ris' | 'doi' | 'url') => {
    setTargetFolderId(activeFolderId || '');
    setModalError('');
    setModal(kind);
  };

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer.files || []);
    const pdfs = files.filter((f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf');
    const risFiles = files.filter((f) => f.name.toLowerCase().endsWith('.ris'));
    if (pdfs.length > 0) await onUploadFiles(pdfs);
    for (const rf of risFiles) {
      await onImportRis({ file: rf, folderId: activeFolderId || undefined });
    }
  };

  const submitRis = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!risFile && !risText.trim()) {
      setModalError('请选择 .ris 文件或粘贴 RIS 文本');
      return;
    }
    setSubmitting(true);
    setModalError('');
    try {
      await onImportRis({
        file: risFile || undefined,
        risText: risFile ? undefined : risText,
        folderId: targetFolderId || undefined,
      });
      setRisFile(null);
      setRisText('');
      setModal('none');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setSubmitting(false);
    }
  };

  const submitDoi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!doiInput.trim()) return;
    setSubmitting(true);
    setModalError('');
    try {
      await onImportDoi(doiInput.trim(), targetFolderId || undefined, downloadOa);
      setDoiInput('');
      setModal('none');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '查询失败');
    } finally {
      setSubmitting(false);
    }
  };

  const submitUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    setSubmitting(true);
    setModalError('');
    try {
      await onImportUrl(urlInput.trim(), targetFolderId || undefined);
      setUrlInput('');
      setModal('none');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      className="relative flex h-full min-w-0 flex-1 flex-col bg-slate-50/50 safe-top"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
      onDrop={handleDrop}
    >
      {/* Top Bar */}
      <div className="border-b border-slate-200/90 bg-white/95 px-4 py-3.5 shadow-2xs backdrop-blur-xs space-y-3">
        {/* Prominent Cohesive Update Notification Banner */}
        {showUpdateBanner && updateInfo?.hasUpdate && onOpenUpdate && (
          <div
            role="status"
            aria-live="polite"
            className="pf-fade-in flex flex-col gap-2.5 rounded-2xl border border-blue-300/90 bg-gradient-to-r from-blue-50 via-indigo-50/90 to-sky-50/80 px-3.5 py-2.5 shadow-sm ring-1 ring-blue-500/10 sm:flex-row sm:items-center sm:justify-between sm:px-4"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-500 opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-blue-600" />
              </span>
              <ArrowUpCircle className="h-4.5 w-4.5 shrink-0 text-blue-600" />
              <div className="min-w-0 flex-1 text-xs leading-snug text-slate-800">
                <span className="font-bold text-blue-800">发现新版本 v{updateInfo.latestVersion}</span>
                <span className="ml-1 whitespace-nowrap text-slate-500">（当前 v{updateInfo.currentVersion}）</span>
                {updateInfo.releaseTitle && (
                  <span className="ml-2 hidden truncate text-slate-600 md:inline">
                    · {updateInfo.releaseTitle}
                  </span>
                )}
              </div>
              {onDismissUpdateBanner && (
                <button
                  type="button"
                  onClick={onDismissUpdateBanner}
                  aria-label="暂不提醒本次更新"
                  title="本次访问暂不显示横幅（左侧按钮仍保留角标）"
                  className="shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-white/80 hover:text-slate-600 sm:hidden"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <div className="flex shrink-0 items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={onOpenUpdate}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:from-blue-700 hover:to-indigo-700 sm:w-auto sm:py-1.5"
              >
                <ArrowUpCircle className="h-3.5 w-3.5" />
                立即查看并热更新
              </button>
              {onDismissUpdateBanner && (
                <button
                  type="button"
                  onClick={onDismissUpdateBanner}
                  aria-label="暂不提醒本次更新"
                  title="本次访问暂不显示横幅（左侧按钮仍保留角标）"
                  className="hidden shrink-0 rounded-lg p-1.5 text-slate-400 transition hover:bg-white/80 hover:text-slate-600 sm:inline-flex"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onOpenSidebarMobile}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              title="打开菜单"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate text-lg font-bold tracking-tight text-slate-900">{heading}</h1>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-600">
              {papers.length} 篇
            </span>
          </div>

          {/* Prominent Workspace Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-label="打开 Copilot"
              aria-pressed={copilotOpen}
              title={copilotOpen ? '收起 Copilot' : '打开 Copilot'}
              onClick={onOpenCopilot}
              className={`relative inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold shadow-2xs transition ${
                copilotOpen
                  ? 'border-teal-600 bg-teal-600 text-white shadow-xs'
                  : 'border-teal-200/90 bg-teal-50/90 text-teal-800 hover:bg-teal-100'
              }`}
            >
              <Bot size={16} />
              <span>Copilot</span>
              {copilotStreaming && !copilotOpen && (
                <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" title="回复生成中" />
              )}
            </button>
            {papers.length > 0 && (
              <button
                type="button"
                aria-label="生成参考文献"
                onClick={() => {
                  const chosen =
                    batchMode && checkedIds.length > 0
                      ? papers.filter((p) => checkedIds.includes(p.id))
                      : papers;
                  onOpenCitation(chosen);
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-teal-200/80 bg-white px-3.5 py-2 text-xs font-semibold text-teal-800 shadow-2xs transition hover:border-teal-300 hover:bg-teal-50/70"
                title="按国标/期刊格式生成可粘贴的参考文献表"
              >
                <BookMarked className="h-4 w-4 text-teal-600" />
                <span className="hidden sm:inline">生成引用</span>
              </button>
            )}
            {noPdfCount > 0 && !batchFetchStatus?.running && (
              <button
                type="button"
                onClick={() => onBatchFetchPdf()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-700 shadow-2xs transition hover:bg-blue-100"
                title="自动从 Europe PMC / NCBI PMC / OpenAlex / Unpaywall 查找并下载缺失的开放获取 PDF"
              >
                <CloudDownload className="h-4 w-4" />
                <span className="hidden md:inline">补全 OA PDF ({noPdfCount})</span>
                <span className="md:hidden">补 PDF ({noPdfCount})</span>
              </button>
            )}
            {onOpenGuide && (
              <button
                type="button"
                onClick={onOpenGuide}
                className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/80 px-3 py-2 text-xs font-semibold text-indigo-700 shadow-2xs transition hover:bg-indigo-100"
                title="查看功能总览与快速上手指南"
              >
                <Compass className="h-4 w-4" />
                <span className="hidden sm:inline">指南</span>
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Search / Sort / Multi-select + Import Actions */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索标题、作者、DOI、期刊、标签或笔记..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-8 text-xs text-slate-800 outline-none transition focus:border-blue-500 focus:bg-white focus:ring-2 focus:ring-blue-500/10"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <select
            value={sortBy}
            onChange={(e) => onSortChange(e.target.value)}
            className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-blue-500"
          >
            <option value="updated">最近更新</option>
            <option value="opened">最近打开</option>
            <option value="created">添加时间</option>
            <option value="year">发表年份</option>
            <option value="title">标题 A-Z</option>
          </select>
          <button
            type="button"
            onClick={() => {
              setBatchMode((v) => !v);
              setCheckedIds([]);
            }}
            className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-medium transition ${
              batchMode
                ? 'border-blue-300 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
            title="批量多选分类"
          >
            <CheckSquare className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">多选</span>
          </button>

          {/* Grouped Import Controls */}
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center gap-0.5 rounded-xl border border-slate-200 bg-slate-50/90 p-0.5">
              <button
                type="button"
                onClick={() => openModal('ris')}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-white hover:shadow-2xs"
                title="批量导入 RIS 题录文件"
              >
                <FilePlus2 className="h-3.5 w-3.5 text-indigo-500" />
                RIS
              </button>
              <button
                type="button"
                onClick={() => openModal('doi')}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-white hover:shadow-2xs"
                title="通过 DOI 号导入单篇文献"
              >
                <span className="text-[11px] font-bold text-emerald-600">DOI</span>
              </button>
              <button
                type="button"
                onClick={() => openModal('url')}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-white hover:shadow-2xs"
                title="arXiv / PDF 直链"
              >
                <Link2 className="h-3.5 w-3.5 text-sky-600" />
                <span className="hidden sm:inline">arXiv</span>
              </button>
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs shadow-blue-500/20 transition hover:from-blue-700 hover:to-indigo-700 disabled:opacity-60"
            >
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
              上传 PDF
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,application/pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) {
                  void onUploadFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
          </div>
        </div>

        {/* Dismissible First-Time / No-Provider Onboarding Cards */}
        {showOnboarding && (
          <div className="pf-fade-in rounded-2xl border border-blue-200/80 bg-gradient-to-r from-blue-50/90 via-indigo-50/50 to-teal-50/60 p-3 text-xs">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-slate-800">
                <Compass className="h-4 w-4 text-blue-600" />
                <span>快速上手 · 三步开启双语精读</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {onOpenGuide && (
                  <button
                    type="button"
                    onClick={onOpenGuide}
                    className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 transition hover:bg-blue-50"
                  >
                    查看完整指南
                  </button>
                )}
                <button
                  type="button"
                  onClick={dismissOnboarding}
                  aria-label="收起新手引导"
                  className="rounded-md p-1 text-slate-400 hover:bg-white/80 hover:text-slate-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <button
                type="button"
                onClick={() => onOpenSettings?.()}
                className="flex items-start gap-2.5 rounded-xl border border-blue-200/70 bg-white/90 p-2.5 text-left shadow-2xs transition hover:border-blue-400 hover:bg-white"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white">1</span>
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900">配置翻译引擎</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">
                    {providerCount === 0 ? '点此接入 AI 接口或免费翻译源' : `已就绪 ${providerCount} 个引擎，可随时切换`}
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-start gap-2.5 rounded-xl border border-indigo-200/70 bg-white/90 p-2.5 text-left shadow-2xs transition hover:border-indigo-400 hover:bg-white"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white">2</span>
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900">导入或补全文献</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">拖入 PDF/RIS、输 DOI 或补全 OA</div>
                </div>
              </button>
              <button
                type="button"
                onClick={() => onOpenGuide?.()}
                className="flex items-start gap-2.5 rounded-xl border border-teal-200/70 bg-white/90 p-2.5 text-left shadow-2xs transition hover:border-teal-400 hover:bg-white"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-teal-600 text-[11px] font-bold text-white">3</span>
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900">精读批注与导 Word</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">双栏对照、气泡批注、Copilot 答疑</div>
                </div>
              </button>
            </div>
          </div>
        )}

        {/* Live batch OA PDF fetch progress bar */}
        {batchFetchStatus && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/80 px-3 py-2 text-xs text-blue-900">
            <span className="inline-flex items-center gap-2 truncate">
              {batchFetchStatus.running && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />}
              <span className="truncate">{batchFetchStatus.text}</span>
            </span>
            {batchFetchStatus.running && (
              <button
                type="button"
                onClick={onStopBatchFetchPdf}
                className="shrink-0 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-700"
              >
                停止
              </button>
            )}
          </div>
        )}

        {/* Batch Action Bar */}
        {batchMode && checkedIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs">
            <span className="font-semibold text-blue-800">已选 {checkedIds.length} 篇</span>
            <div className="flex items-center gap-1">
              <select
                value={batchFolderId}
                onChange={(e) => setBatchFolderId(e.target.value)}
                className="rounded border border-blue-200 bg-white px-2 py-1 text-[11px]"
              >
                <option value="">移入文件夹...</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </select>
              <button
                type="button"
                disabled={!batchFolderId}
                onClick={async () => {
                  await onBatchAction(checkedIds, 'add_folder', batchFolderId);
                  setBatchFolderId('');
                }}
                className="rounded bg-blue-600 px-2 py-1 text-[11px] text-white disabled:opacity-40"
              >
                <FolderInput className="h-3 w-3" />
              </button>
            </div>
            <div className="flex items-center gap-1">
              <input
                type="text"
                value={batchTag}
                onChange={(e) => setBatchTag(e.target.value)}
                placeholder="批量加标签"
                className="w-24 rounded border border-blue-200 bg-white px-2 py-1 text-[11px]"
              />
              <button
                type="button"
                disabled={!batchTag.trim()}
                onClick={async () => {
                  await onBatchAction(checkedIds, 'add_tag', batchTag.trim());
                  setBatchTag('');
                }}
                className="rounded bg-slate-800 px-2 py-1 text-[11px] text-white disabled:opacity-40"
              >
                <Tag className="h-3 w-3" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => onOpenCitation(papers.filter((p) => checkedIds.includes(p.id)))}
              className="inline-flex items-center gap-1 rounded border border-teal-300 bg-white px-2 py-1 text-[11px] text-teal-800 hover:bg-teal-50"
            >
              <BookMarked className="h-3 w-3" />
              生成参考文献
            </button>
            <button
              type="button"
              onClick={() => onBatchFetchPdf(checkedIds)}
              className="inline-flex items-center gap-1 rounded border border-blue-300 bg-white px-2 py-1 text-[11px] text-blue-700 hover:bg-blue-50"
            >
              <CloudDownload className="h-3 w-3" />
              找 OA PDF
            </button>
            <button
              type="button"
              onClick={async () => {
                await onBatchAction(checkedIds, 'set_read_status', 'done');
              }}
              className="rounded border border-emerald-200 bg-white px-2 py-1 text-[11px] text-emerald-700"
            >
              标为已读
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!confirm(`确定删除选中的 ${checkedIds.length} 篇文献吗？`)) return;
                await onBatchAction(checkedIds, 'delete');
                setCheckedIds([]);
              }}
              className="ml-auto inline-flex items-center gap-1 rounded bg-rose-600 px-2 py-1 text-[11px] text-white"
            >
              <Trash2 className="h-3 w-3" />
              删除
            </button>
          </div>
        )}
      </div>

      {/* Paper List */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-4 safe-bottom">
        {papers.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 py-12 text-center">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-50 to-indigo-50 text-blue-500 ring-1 ring-blue-100">
              <FileText className="h-8 w-8" />
            </div>
            <p className="text-base font-semibold text-slate-800">
              {searchQuery ? '没有找到匹配的文献' : '开始构建你的双语文献库'}
            </p>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
              {searchQuery
                ? '试试更换关键词、清空筛选条件，或前往其他文件夹查看。'
                : '可以直接拖入 PDF / .ris 文件到此处，或选择下方任意方式导入。所有翻译均严格由你手动触发，绝不误耗 Token。'}
            </p>
            {!searchQuery && (
              <div className="mt-6 grid w-full max-w-lg grid-cols-2 gap-2.5 sm:grid-cols-4">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="pf-card-hover flex flex-col items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50/70 px-3 py-3 text-xs font-medium text-blue-800"
                >
                  <Upload className="h-5 w-5 text-blue-600" />
                  上传 PDF
                </button>
                <button
                  type="button"
                  onClick={() => openModal('ris')}
                  className="pf-card-hover flex flex-col items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-3 text-xs font-medium text-slate-700"
                >
                  <FilePlus2 className="h-5 w-5 text-indigo-500" />
                  批量 RIS
                </button>
                <button
                  type="button"
                  onClick={() => openModal('doi')}
                  className="pf-card-hover flex flex-col items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-3 text-xs font-medium text-slate-700"
                >
                  <span className="text-sm font-bold text-emerald-600">DOI</span>
                  输入 DOI
                </button>
                <button
                  type="button"
                  onClick={() => openModal('url')}
                  className="pf-card-hover flex flex-col items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-3 text-xs font-medium text-slate-700"
                >
                  <Link2 className="h-5 w-5 text-sky-600" />
                  arXiv 直链
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {papers.map((paper) => {
              const selected = selectedPaperId === paper.id;
              const checked = checkedIds.includes(paper.id);
              const badge = READ_BADGE[paper.read_status] || READ_BADGE.unread;
              const pct =
                paper.page_count > 0
                  ? Math.min(100, Math.round((paper.ai_pages_count / paper.page_count) * 100))
                  : 0;
              return (
                <div
                  key={paper.id}
                  onClick={() => (batchMode ? toggleChecked(paper.id) : onSelectPaper(paper))}
                  onDoubleClick={() => { if (!batchMode) onOpenReader(paper); }}
                  className={`pf-card-hover group cursor-pointer rounded-xl border px-4 py-3.5 ${
                    selected
                      ? 'border-blue-300 bg-blue-50/70 ring-1 ring-blue-200/80'
                      : 'border-slate-200/80 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {batchMode ? (
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); toggleChecked(paper.id); }}
                        className="mt-0.5 shrink-0 text-slate-400 hover:text-blue-600"
                      >
                        {checked ? <CheckSquare className="h-4 w-4 text-blue-600" /> : <Square className="h-4 w-4" />}
                      </button>
                    ) : (
                      <span
                        className={`mt-2 block h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white ${badge.cls}`}
                        title={badge.label}
                      />
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-semibold leading-snug text-slate-900">
                          {paper.title}
                        </h3>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); onToggleStar(paper); }}
                          className="shrink-0 rounded-lg p-1 text-slate-300 transition hover:bg-slate-100 hover:text-amber-500"
                        >
                          <Star className={`h-4 w-4 ${paper.is_starred ? 'fill-amber-400 text-amber-400' : ''}`} />
                        </button>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        {paper.authors && <span className="line-clamp-1 max-w-md">{paper.authors}</span>}
                        {paper.year && (
                          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                            {paper.year}
                          </span>
                        )}
                        {paper.venue && <span className="text-[11px] text-slate-400">{paper.venue}</span>}
                        {paper.doi && <span className="font-mono text-[10px] text-slate-400">DOI: {paper.doi}</span>}
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {!paper.has_pdf ? (
                            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                              仅题录 · 待传 PDF
                            </span>
                          ) : paper.is_scanned ? (
                            <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                              疑似扫描版
                            </span>
                          ) : null}
                          {paper.folders.slice(0, 2).map((f) => (
                            <span key={f.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: f.color }} />
                              {f.name}
                            </span>
                          ))}
                          {paper.tags.slice(0, 3).map((tag) => (
                            <span key={tag} className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-medium text-blue-700">
                              #{tag}
                            </span>
                          ))}
                        </div>

                        <div className="flex items-center gap-2.5">
                          {activeJobsByPaper[paper.id] ? (
                            <span
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2.5 py-0.5 text-[10px] font-medium text-indigo-700 ring-1 ring-indigo-200"
                            >
                              <Loader2 className="h-3 w-3 animate-spin" />
                              后台 {activeJobsByPaper[paper.id].completed_pages}/{activeJobsByPaper[paper.id].total_pages} 页
                              <button
                                type="button"
                                onClick={() => onCancelJob(paper.id)}
                                className="rounded bg-rose-600 px-1.5 py-0.2 text-[10px] text-white hover:bg-rose-700"
                              >
                                终止
                              </button>
                            </span>
                          ) : paper.has_pdf > 0 ? (
                            <div className="flex items-center gap-1.5" title={`翻译进度：${paper.ai_pages_count}/${paper.page_count} 页`}>
                              <div className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-slate-200 sm:block">
                                <div
                                  className={`h-full transition-all ${pct === 100 ? 'bg-emerald-500' : 'bg-blue-500'}`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <span className="text-[11px] font-medium text-slate-500">
                                {paper.ai_pages_count}/{paper.page_count} 页
                              </span>
                            </div>
                          ) : null}
                          {paper.has_pdf > 0 && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); onOpenReader(paper); }}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:from-blue-700 hover:to-indigo-700"
                            >
                              <BookOpen className="h-3.5 w-3.5" />
                              阅读
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Drag Overlay */}
      {dragging && (
        <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-blue-500 bg-blue-50/90 text-blue-700">
          <Upload className="mb-2 h-10 w-10" />
          <p className="text-sm font-semibold">松开即可导入 PDF 或 .ris 文献文件</p>
        </div>
      )}

      {/* RIS Batch Import Modal */}
      {modal === 'ris' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
          <form onSubmit={submitRis} className="w-full max-w-lg space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">批量导入 RIS 文献文件</h3>
              <button type="button" onClick={() => setModal('none')} className="rounded p-1 text-slate-400 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500">
              从知网、Web of Science、Scopus、IEEE、PubMed 或任意支持 RIS 标准的文献工具导出的 <code>.ris</code> 文件，可一次录入多篇文献并自动按 DOI 去重（导入后可随时为某篇补充 PDF）。
            </p>
            <div>
              <button
                type="button"
                onClick={() => risFileRef.current?.click()}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 py-3 text-xs font-medium text-slate-700 hover:border-blue-400 hover:bg-blue-50/50"
              >
                <FilePlus2 className="h-4 w-4 text-indigo-500" />
                {risFile ? `已选择：${risFile.name}` : '点击选择 .ris 文件'}
              </button>
              <input
                ref={risFileRef}
                type="file"
                accept=".ris,text/plain"
                className="hidden"
                onChange={(e) => setRisFile(e.target.files?.[0] || null)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-600">或直接粘贴 RIS 文本：</label>
              <textarea
                rows={4}
                value={risText}
                onChange={(e) => setRisText(e.target.value)}
                placeholder={'TY  - JOUR\nTI  - Paper Title\nAU  - Smith, John\nPY  - 2024\nDO  - 10.1000/xyz\nER  -'}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-[11px] outline-none focus:border-blue-500"
              />
            </div>
            {folders.length > 0 && (
              <div>
                <label className="mb-1 block text-xs text-slate-600">导入到分类文件夹（可选）：</label>
                <select
                  value={targetFolderId}
                  onChange={(e) => setTargetFolderId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-blue-500"
                >
                  <option value="">不指定（全部文献）</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
            )}
            {modalError && <p className="text-xs text-rose-600">{modalError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setModal('none')} className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs text-slate-600">取消</button>
              <button type="submit" disabled={submitting} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                开始批量导入
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DOI Import Modal */}
      {modal === 'doi' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
          <form onSubmit={submitDoi} className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">通过 DOI 导入单篇文献</h3>
              <button type="button" onClick={() => setModal('none')} className="rounded p-1 text-slate-400 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-600">
                输入 DOI 号或完整链接（自动通过 Crossref + OpenAlex 抓取题录）：
              </label>
              <input
                type="text"
                autoFocus
                value={doiInput}
                onChange={(e) => setDoiInput(e.target.value)}
                placeholder="10.1038/s41586-021-03819-2"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:border-blue-500"
              />
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={downloadOa}
                onChange={(e) => setDownloadOa(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              若存在开放获取（OA）PDF 则自动尝试下载挂接
            </label>
            {folders.length > 0 && (
              <div>
                <label className="mb-1 block text-xs text-slate-600">导入到分类文件夹（可选）：</label>
                <select
                  value={targetFolderId}
                  onChange={(e) => setTargetFolderId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-blue-500"
                >
                  <option value="">不指定</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
            )}
            {modalError && <p className="text-xs text-rose-600">{modalError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setModal('none')} className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs text-slate-600">取消</button>
              <button type="submit" disabled={submitting || !doiInput.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                查询并导入
              </button>
            </div>
          </form>
        </div>
      )}

      {/* arXiv / URL Import Modal */}
      {modal === 'url' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-xs">
          <form onSubmit={submitUrl} className="w-full max-w-md space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">导入 arXiv / PDF 链接</h3>
              <button type="button" onClick={() => setModal('none')} className="rounded p-1 text-slate-400 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-600">
                支持 arXiv 编号（如 <code>1706.03762</code>）、arXiv 网页链接或 PDF 直链：
              </label>
              <input
                type="text"
                autoFocus
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://arxiv.org/abs/1706.03762"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </div>
            {folders.length > 0 && (
              <div>
                <label className="mb-1 block text-xs text-slate-600">导入到分类文件夹（可选）：</label>
                <select
                  value={targetFolderId}
                  onChange={(e) => setTargetFolderId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-blue-500"
                >
                  <option value="">不指定</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              </div>
            )}
            {modalError && <p className="text-xs text-rose-600">{modalError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setModal('none')} className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs text-slate-600">取消</button>
              <button type="submit" disabled={submitting || !urlInput.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                下载入库（不自动翻译）
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
};
