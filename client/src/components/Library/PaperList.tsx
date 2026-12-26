import React, { useRef, useState } from 'react';
import {
  BookMarked,
  BookOpen,
  Bot,
  CheckSquare,
  CloudDownload,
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
      className="relative flex h-full min-w-0 flex-1 flex-col bg-white safe-top"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
      onDrop={handleDrop}
    >
      {/* Top Bar */}
      <div className="border-b border-slate-200 px-4 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={onOpenSidebarMobile}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              title="打开菜单"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="truncate text-base font-semibold text-slate-900">{heading}</h1>
            <button
              type="button"
              aria-label="打开 Copilot"
              aria-pressed={copilotOpen}
              title={copilotOpen ? '收起 Copilot' : '打开 Copilot'}
              onClick={onOpenCopilot}
              className={`relative inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
                copilotOpen
                  ? 'bg-teal-600 text-white shadow-2xs'
                  : 'text-teal-700 hover:bg-teal-50'
              }`}
            >
              <Bot size={15} />
              <span className="hidden sm:inline">Copilot</span>
              {copilotStreaming && !copilotOpen && (
                <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" title="回复生成中" />
              )}
            </button>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">
              {papers.length}
            </span>
          </div>

          {/* Library import & citation buttons */}
          <div className="flex flex-wrap items-center gap-1.5">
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
                className="inline-flex items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-100"
                title="按国标/期刊格式生成可粘贴的参考文献表"
              >
                <BookMarked className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">引用</span>
              </button>
            )}
            {noPdfCount > 0 && !batchFetchStatus?.running && (
              <button
                type="button"
                onClick={() => onBatchFetchPdf()}
                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                title="自动从 arXiv / OpenAlex / Unpaywall / Semantic Scholar 查找并下载缺失的开放获取 PDF"
              >
                <CloudDownload className="h-3.5 w-3.5" />
                <span className="hidden md:inline">补全 OA PDF ({noPdfCount})</span>
                <span className="md:hidden">补 PDF</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => openModal('ris')}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              title="批量导入 RIS 题录文件"
            >
              <FilePlus2 className="h-3.5 w-3.5 text-indigo-500" />
              RIS
            </button>
            <button
              type="button"
              onClick={() => openModal('doi')}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              title="通过 DOI 号导入单篇文献"
            >
              <span className="text-[11px] font-bold text-emerald-600">DOI</span>
            </button>
            <button
              type="button"
              onClick={() => openModal('url')}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              title="arXiv / PDF 直链"
            >
              <Link2 className="h-3.5 w-3.5 text-sky-600" />
              <span className="hidden sm:inline">arXiv</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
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

        {/* Search, Sort & Batch toggle */}
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索标题、作者、DOI、期刊、标签或笔记..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-8 text-xs text-slate-800 outline-none transition focus:border-blue-500 focus:bg-white"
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
            className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs text-slate-700 outline-none focus:border-blue-500"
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
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              batchMode
                ? 'border-blue-300 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
            }`}
            title="批量多选分类"
          >
            <CheckSquare className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">多选</span>
          </button>
        </div>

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
      <div className="flex-1 overflow-y-auto safe-bottom">
        {papers.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center px-6 py-12 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
              <FileText className="h-7 w-7" />
            </div>
            <p className="text-sm font-medium text-slate-700">
              {searchQuery ? '没有找到匹配的文献' : '文献库还是空的'}
            </p>
            <p className="mt-1 max-w-sm text-xs text-slate-500">
              支持拖入 PDF / .ris 文件，或点击右上角导入 RIS 批量题录、DOI 单篇文献、arXiv 链接。导入后不会自动翻译，完全由你按需点击触发。
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {papers.map((paper) => {
              const selected = selectedPaperId === paper.id;
              const checked = checkedIds.includes(paper.id);
              const badge = READ_BADGE[paper.read_status] || READ_BADGE.unread;
              return (
                <div
                  key={paper.id}
                  onClick={() => (batchMode ? toggleChecked(paper.id) : onSelectPaper(paper))}
                  onDoubleClick={() => { if (!batchMode) onOpenReader(paper); }}
                  className={`group cursor-pointer px-4 py-3.5 transition ${
                    selected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start gap-2.5">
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
                        className={`mt-2 block h-2 w-2 shrink-0 rounded-full ${badge.cls}`}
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
                          className="shrink-0 rounded p-1 text-slate-300 hover:bg-slate-200/60 hover:text-amber-500"
                        >
                          <Star className={`h-4 w-4 ${paper.is_starred ? 'fill-amber-400 text-amber-400' : ''}`} />
                        </button>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        {paper.authors && <span className="line-clamp-1 max-w-md">{paper.authors}</span>}
                        {paper.year && (
                          <span className="rounded bg-slate-100 px-1.5 text-[11px] font-medium text-slate-600">
                            {paper.year}
                          </span>
                        )}
                        {paper.venue && <span className="text-[11px] text-slate-400">{paper.venue}</span>}
                        {paper.doi && <span className="font-mono text-[10px] text-slate-400">DOI: {paper.doi}</span>}
                      </div>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {!paper.has_pdf ? (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                              仅题录 · 待传 PDF
                            </span>
                          ) : paper.is_scanned ? (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                              疑似扫描版
                            </span>
                          ) : null}
                          {paper.folders.slice(0, 2).map((f) => (
                            <span key={f.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] text-slate-600">
                              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: f.color }} />
                              {f.name}
                            </span>
                          ))}
                          {paper.tags.slice(0, 3).map((tag) => (
                            <span key={tag} className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] text-blue-700">
                              #{tag}
                            </span>
                          ))}
                        </div>

                        <div className="flex items-center gap-2">
                          {activeJobsByPaper[paper.id] ? (
                            <span
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-700"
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
                            <span className="text-[11px] text-slate-400">
                              AI 已译 {paper.ai_pages_count}/{paper.page_count} 页
                            </span>
                          ) : null}
                          {paper.has_pdf > 0 && (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); onOpenReader(paper); }}
                              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-blue-600"
                            >
                              <BookOpen className="h-3 w-3" />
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
