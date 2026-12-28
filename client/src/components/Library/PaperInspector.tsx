import React, { useEffect, useRef, useState } from 'react';
import {
  BookMarked,
  BookOpen,
  Check,
  CloudDownload,
  Compass,
  Copy,
  Download,
  Loader2,
  PlayCircle,
  Plus,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../../api/client';
import type { Folder, Paper, ReadStatus, TranslationJob } from '../../types';
import {
  copyRichBibliography,
  formatCitation,
  loadSavedCitationStyle,
} from '../../utils/citations';

interface PaperInspectorProps {
  paper: Paper | null;
  folders: Folder[];
  hasProvider: boolean;
  activeJob?: TranslationJob;
  onPaperUpdated: (paper: Paper) => void;
  onPaperDeleted: (paperId: string) => void;
  onOpenReader: (paper: Paper) => void;
  onOpenSettings: () => void;
  onOpenGuide?: () => void;
  onStartFullJob: (paper: Paper) => void;
  onCancelJob: (paperId: string) => void;
  onOpenCitation: (papers: Paper[]) => void;
  onCloseMobile?: () => void;
  width?: number;
}

export const PaperInspector: React.FC<PaperInspectorProps> = ({
  paper,
  folders,
  hasProvider,
  activeJob,
  onPaperUpdated,
  onPaperDeleted,
  onOpenReader,
  onOpenSettings,
  onOpenGuide,
  onStartFullJob,
  onCancelJob,
  onOpenCitation,
  onCloseMobile,
  width,
}) => {
  const attachRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [authors, setAuthors] = useState('');
  const [year, setYear] = useState('');
  const [venue, setVenue] = useState('');
  const [doi, setDoi] = useState('');
  const [abstract, setAbstract] = useState('');
  const [notes, setNotes] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [fetchingPdf, setFetchingPdf] = useState(false);
  const [copiedCite, setCopiedCite] = useState(false);
  const [infoMsg, setInfoMsg] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!paper) return;
    setTitle(paper.title || '');
    setAuthors(paper.authors || '');
    setYear(paper.year || '');
    setVenue(paper.venue || '');
    setDoi(paper.doi || '');
    setAbstract(paper.abstract || '');
    setNotes(paper.notes || '');
    setError('');
    setInfoMsg('');
    setSavedFlag(false);
  }, [paper?.id, paper?.updated_at]);

  if (!paper) {
    return (
      <aside
        style={width ? { width: `${width}px` } : undefined}
        className={`hidden h-full ${width ? '' : 'w-80'} shrink-0 flex-col justify-between border-l border-slate-200/90 bg-slate-50/70 p-5 xl:flex`}
      >
        <div className="space-y-5 pt-4">
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-50 to-indigo-50 text-blue-600 ring-1 ring-blue-100">
              <Compass className="h-6 w-6" />
            </div>
            <h2 className="text-sm font-bold text-slate-800">开始使用 PaperFlow</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              点击左侧文献查看详情、补全 OA PDF 或进入 1:1 双语阅读器
            </p>
          </div>

          <div className="space-y-2 rounded-2xl border border-slate-200/80 bg-white p-3.5 text-[11px] text-slate-600 shadow-2xs">
            <div className="font-semibold text-slate-800">三步高效读论文</div>
            <div className="flex items-start gap-2">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-blue-100 text-[10px] font-bold text-blue-700">1</span>
              <span>配置 AI 接口或免费 <b>Google / Bing</b> 翻译源</span>
            </div>
            <div className="flex items-start gap-2">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-[10px] font-bold text-indigo-700">2</span>
              <span>导入 PDF / RIS / DOI，缺原文可一键 <b>补全 OA PDF</b></span>
            </div>
            <div className="flex items-start gap-2">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-teal-100 text-[10px] font-bold text-teal-700">3</span>
              <span>双栏精读、气泡批注、Copilot 答疑并导出 <b>Word 笔记</b></span>
            </div>
          </div>

          <div className="flex flex-wrap justify-center gap-1.5 text-[10px] text-slate-500">
            <span className="rounded-full bg-white px-2 py-0.5 ring-1 ring-slate-200">双击文献直接阅读</span>
            <span className="rounded-full bg-white px-2 py-0.5 ring-1 ring-slate-200">拖拽边缘调整栏宽</span>
            <span className="rounded-full bg-white px-2 py-0.5 ring-1 ring-slate-200">Ctrl+F 全文检索</span>
            <span className="rounded-full bg-white px-2 py-0.5 ring-1 ring-slate-200">严格手动触发</span>
          </div>

          {onOpenGuide && (
            <button
              type="button"
              onClick={onOpenGuide}
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 py-2 text-xs font-medium text-indigo-700 transition hover:bg-indigo-100"
            >
              <Compass className="h-3.5 w-3.5" />
              打开完整功能指南
            </button>
          )}
        </div>
        <p className="text-center text-[10px] text-slate-400">数据保存在你的本机 / 私有服务器</p>
      </aside>
    );
  }

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      const updated = await api.updatePaper(paper.id, {
        title: title.trim() || paper.title,
        authors,
        year,
        venue,
        doi,
        abstract,
        notes,
      });
      onPaperUpdated(updated);
      setSavedFlag(true);
      setTimeout(() => setSavedFlag(false), 1800);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleAttachPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAttaching(true);
    setError('');
    try {
      const updated = await api.attachPdf(paper.id, file);
      onPaperUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传 PDF 失败');
    } finally {
      setAttaching(false);
    }
  };

  const handleAutoFetchPdf = async () => {
    if (!paper) return;
    setFetchingPdf(true);
    setError('');
    setInfoMsg('');
    try {
      const res = await api.autoFetchPdf(paper.id);
      onPaperUpdated(res.paper);
      if (res.ok) {
        setInfoMsg(res.message);
      } else {
        setError(res.message);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '自动查找失败');
    } finally {
      setFetchingPdf(false);
    }
  };

  const handleToggleFolder = async (folderId: string) => {
    const exists = paper.folders.some((f) => f.id === folderId);
    const nextIds = exists
      ? paper.folders.filter((f) => f.id !== folderId).map((f) => f.id)
      : [...paper.folders.map((f) => f.id), folderId];
    const updated = await api.updatePaper(paper.id, { folderIds: nextIds });
    onPaperUpdated(updated);
  };

  const handleAddTag = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = tagInput.trim();
    if (!t || paper.tags.includes(t)) {
      setTagInput('');
      return;
    }
    const updated = await api.updatePaper(paper.id, { tags: [...paper.tags, t] });
    onPaperUpdated(updated);
    setTagInput('');
  };

  const handleRemoveTag = async (tag: string) => {
    const updated = await api.updatePaper(paper.id, {
      tags: paper.tags.filter((t) => t !== tag),
    });
    onPaperUpdated(updated);
  };

  const handleStatusChange = async (status: ReadStatus) => {
    const updated = await api.updatePaper(paper.id, { read_status: status });
    onPaperUpdated(updated);
  };

  const handleAiMeta = async () => {
    if (!hasProvider) {
      onOpenSettings();
      return;
    }
    setAiLoading(true);
    setError('');
    try {
      const updated = await api.extractAiMetadata(paper.id);
      onPaperUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 识别失败');
    } finally {
      setAiLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!confirm(`确定删除文献「${paper.title}」吗？`)) return;
    await api.deletePaper(paper.id);
    onPaperDeleted(paper.id);
  };

  return (
    <aside
      style={width ? { width: `${width}px` } : undefined}
      className={`flex h-full w-full ${width ? '' : 'sm:w-84'} shrink-0 flex-col border-l border-slate-200 bg-slate-50/70 safe-top safe-bottom`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-4 py-3">
        <span className="text-xs font-bold text-slate-800">文献详情</span>
        <div className="flex items-center gap-1.5">
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-[10px] font-medium">
            {(
              [
                { id: 'unread', label: '未读', activeCls: 'bg-white text-blue-700 shadow-2xs' },
                { id: 'reading', label: '在读', activeCls: 'bg-white text-amber-700 shadow-2xs' },
                { id: 'done', label: '已读', activeCls: 'bg-white text-emerald-700 shadow-2xs' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => void handleStatusChange(opt.id)}
                className={`rounded-md px-2 py-0.5 transition ${
                  paper.read_status === opt.id
                    ? opt.activeCls
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 xl:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Primary Action */}
      <div className="border-b border-slate-200 bg-white p-3.5 space-y-2">
        {paper.has_pdf ? (
          <>
            <button
              type="button"
              onClick={() => onOpenReader(paper)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-blue-500/20 transition hover:from-blue-700 hover:to-indigo-700"
            >
              <BookOpen className="h-4.5 w-4.5" />
              打开 1:1 双语阅读器
            </button>
            {activeJob?.status === 'running' ? (
              <button
                type="button"
                onClick={() => onCancelJob(paper.id)}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-rose-600 py-2.5 text-xs font-semibold text-white shadow-2xs hover:bg-rose-700"
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                终止后台翻译（{activeJob.completed_pages}/{activeJob.total_pages} 页）
                <Square className="h-2.5 w-2.5 fill-white" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onStartFullJob(paper)}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-indigo-700"
              >
                <PlayCircle className="h-4 w-4" />
                后台整篇翻译（退出仍继续）
              </button>
            )}
          </>
        ) : (
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => void handleAutoFetchPdf()}
              disabled={fetchingPdf || attaching}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 py-3 text-sm font-semibold text-white shadow-sm shadow-blue-500/20 transition hover:from-blue-700 hover:to-indigo-700 disabled:opacity-50"
            >
              {fetchingPdf ? <Loader2 className="h-4 w-4 animate-spin" /> : <CloudDownload className="h-4 w-4" />}
              自动查找并下载 OA PDF
            </button>
            <button
              type="button"
              onClick={() => attachRef.current?.click()}
              disabled={attaching || fetchingPdf}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 py-2.5 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 disabled:opacity-50"
            >
              {attaching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              手动上传本地 PDF
            </button>
          </div>
        )}
        <input
          ref={attachRef}
          type="file"
          accept=".pdf,application/pdf"
          className="hidden"
          onChange={handleAttachPdf}
        />

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleAiMeta()}
            disabled={aiLoading || !paper.has_pdf}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:opacity-40"
          >
            {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-indigo-500" />}
            AI 补全题录
          </button>
          <button
            type="button"
            onClick={() => void api.exportBilingualMarkdown(paper.id, paper.title).catch((err) => setError(err instanceof Error ? err.message : '导出失败'))}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
          >
            <Download className="h-3.5 w-3.5" />
            导出双语 MD
          </button>
          <button
            type="button"
            onClick={async () => {
              const style = loadSavedCitationStyle();
              const formatted = formatCitation(paper, style, 1);
              try {
                await copyRichBibliography([formatted]);
                setCopiedCite(true);
                setTimeout(() => setCopiedCite(false), 1800);
              } catch {
                setError('复制引用失败，请检查剪贴板权限');
              }
            }}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-2.5 py-2 text-xs font-medium text-teal-800 transition hover:bg-teal-100"
            title="按上次选用的格式复制带斜体与缩进的引用（可直接粘贴至 Word）"
          >
            {copiedCite ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copiedCite ? '已复制引用' : '复制引用'}
          </button>
          <button
            type="button"
            onClick={() => onOpenCitation([paper])}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
          >
            <BookMarked className="h-3.5 w-3.5 text-teal-600" />
            多格式 / 导出
          </button>
        </div>
        {infoMsg && <p className="text-xs text-emerald-700">{infoMsg}</p>}
        {error && <p className="text-xs text-rose-600">{error}</p>}
      </div>

      {/* Metadata Editor */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="space-y-2.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-500">标题</label>
            <textarea rows={2} value={title} onChange={(e) => setTitle(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-500">作者</label>
            <input type="text" value={authors} onChange={(e) => setAuthors(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-500">年份</label>
              <input type="text" value={year} onChange={(e) => setYear(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-500">期刊 / 会议</label>
              <input type="text" value={venue} onChange={(e) => setVenue(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-blue-500" />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-500">DOI</label>
            <input type="text" value={doi} onChange={(e) => setDoi(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-blue-500" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-500">摘要</label>
            <textarea rows={4} value={abstract} onChange={(e) => setAbstract(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs leading-relaxed outline-none focus:border-blue-500" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-500">阅读总笔记</label>
            <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="记录核心创新、实验结论与灵感..." className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs leading-relaxed outline-none focus:border-blue-500" />
          </div>
          <div className="flex items-center justify-end gap-2">
            {savedFlag && (
              <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600">
                <Check className="h-3 w-3" />已保存
              </span>
            )}
            <button type="button" onClick={() => void handleSave()} disabled={saving} className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50">
              {saving && <Loader2 className="h-3 w-3 animate-spin" />}
              保存修改
            </button>
          </div>
        </div>

        {/* Folders */}
        {folders.length > 0 && (
          <div className="border-t border-slate-200 pt-3">
            <div className="mb-2 text-[11px] font-semibold text-slate-500">分类文件夹</div>
            <div className="space-y-1">
              {folders.map((f) => {
                const checked = paper.folders.some((pf) => pf.id === f.id);
                return (
                  <label key={f.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-xs text-slate-700 hover:bg-white">
                    <input type="checkbox" checked={checked} onChange={() => void handleToggleFolder(f.id)} className="rounded border-slate-300 text-blue-600" />
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: f.color }} />
                    <span className="truncate">{f.name}</span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Tags */}
        <div className="border-t border-slate-200 pt-3">
          <div className="mb-2 text-[11px] font-semibold text-slate-500">标签</div>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {paper.tags.map((tag) => (
              <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-medium text-blue-700">
                #{tag}
                <button type="button" onClick={() => void handleRemoveTag(tag)} className="text-blue-400 hover:text-blue-700">
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <form onSubmit={handleAddTag} className="flex gap-1.5">
            <input type="text" value={tagInput} onChange={(e) => setTagInput(e.target.value)} placeholder="新增标签..." className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs outline-none focus:border-blue-500" />
            <button type="submit" className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-600 hover:bg-slate-100">
              <Plus className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>

        {/* File info & Actions */}
        <div className="border-t border-slate-200 pt-3 text-[11px] text-slate-400 space-y-2">
          {paper.has_pdf ? (
            <>
              <div className="break-all">文件：{paper.filename}</div>
              <div>大小：{(paper.file_size / 1024 / 1024).toFixed(2)} MB · {paper.page_count} 页 · AI 已拆分 {paper.ai_pages_count} 页</div>
            </>
          ) : (
            <div>尚未关联 PDF 原件</div>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {paper.has_pdf > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => void api.downloadOriginalPdf(paper.id, paper.filename || `${paper.title}.pdf`).catch((err) => setError(err instanceof Error ? err.message : '下载失败'))}
                  className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] text-blue-700 hover:bg-blue-100"
                >
                  <Download className="h-3 w-3" />
                  下载原版 PDF
                </button>
                <button
                  type="button"
                  onClick={() => { if (window.confirm('替换 PDF 会清除旧原件的翻译、段落批注和 PDF 选区标记，整理笔记会保留。确定替换？')) attachRef.current?.click(); }}
                  disabled={attaching}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] text-slate-600 hover:bg-slate-100"
                >
                  <Upload className="h-3 w-3" />
                  替换 PDF
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => void handleDelete()}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-600 hover:bg-rose-100"
            >
              <Trash2 className="h-3 w-3" />
              删除文献
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
};
