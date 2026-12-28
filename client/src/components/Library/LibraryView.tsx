import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, streamSSE, type UpdateCheckResponse } from '../../api/client';
import type { Folder, Paper, Provider, TagCount, TranslationJob } from '../../types';
import { Sidebar, type LibraryFilter } from './Sidebar';
import { PaperList } from './PaperList';
import { PaperInspector } from './PaperInspector';
import { CitationModal } from './CitationModal';
import type { CopilotContext } from '../CopilotDialog';
import { SplitHandle } from '../SplitHandle';

function loadLibW(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    if (Number.isFinite(v) && v >= min && v <= max) return v;
  } catch {}
  return fallback;
}

interface LibraryViewProps {
  providers: Provider[];
  copilotOpen: boolean;
  copilotStreaming: boolean;
  onOpenReader: (paper: Paper) => void;
  onOpenSettings: () => void;
  onOpenGuide?: () => void;
  onOpenUpdate?: () => void;
  updateBadge?: string;
  updateInfo?: UpdateCheckResponse | null;
  showUpdateBanner?: boolean;
  onDismissUpdateBanner?: () => void;
  onOpenCopilot: (context: CopilotContext) => void;
  onToggleCopilot: (context: CopilotContext) => void;
  onSyncCopilotContext: (context: CopilotContext) => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  providers,
  copilotOpen,
  copilotStreaming,
  onOpenReader,
  onOpenSettings,
  onOpenGuide,
  onOpenUpdate,
  updateBadge,
  updateInfo,
  showUpdateBanner,
  onDismissUpdateBanner,
  onToggleCopilot,
  onSyncCopilotContext,
}) => {
  const [papers, setPapers] = useState<Paper[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [noPdfCount, setNoPdfCount] = useState(0);

  const [activeFilter, setActiveFilter] = useState<LibraryFilter>('all');
  const [activeFolderId, setActiveFolderId] = useState('');
  const [activeTag, setActiveTag] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('updated');

  const [selectedPaperId, setSelectedPaperId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; error?: boolean } | null>(null);
  const [batchFetchStatus, setBatchFetchStatus] = useState<{ running: boolean; text: string } | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const [activeJobs, setActiveJobs] = useState<TranslationJob[]>([]);
  const [citationPapers, setCitationPapers] = useState<Paper[] | null>(null);
  const prevActiveCountRef = useRef<number>(0);
  const [sidebarW, setSidebarW] = useState<number>(() => loadLibW('paperflow_layout_lib_left_w', 240, 180, 360));
  const [inspectorW, setInspectorW] = useState<number>(() => loadLibW('paperflow_layout_lib_right_w', 320, 260, 520));

  useEffect(() => {
    try { localStorage.setItem('paperflow_layout_lib_left_w', String(sidebarW)); } catch {}
  }, [sidebarW]);
  useEffect(() => {
    try { localStorage.setItem('paperflow_layout_lib_right_w', String(inspectorW)); } catch {}
  }, [inspectorW]);

  const showToast = (msg: string, error = false) => {
    setToast({ msg, error });
    setTimeout(() => setToast(null), 3600);
  };

  const loadMeta = useCallback(async () => {
    const [f, t, all] = await Promise.all([
      api.listFolders(),
      api.listTags(),
      api.listPapers({ filter: 'all' }),
    ]);
    setFolders(f);
    setTags(t);
    setTotalCount(all.length);
    setNoPdfCount(all.filter((p) => !p.has_pdf).length);
  }, []);

  const loadPapers = useCallback(async () => {
    const list = await api.listPapers({
      q: searchQuery.trim() || undefined,
      folderId: activeFolderId || undefined,
      tag: activeTag || undefined,
      filter: activeFolderId || activeTag ? 'all' : activeFilter,
      sort: sortBy,
    });
    setPapers(list);
  }, [searchQuery, activeFolderId, activeTag, activeFilter, sortBy]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    const timer = setTimeout(() => { void loadPapers(); }, 100);
    return () => clearTimeout(timer);
  }, [loadPapers]);

  const selectedPaper = papers.find((p) => p.id === selectedPaperId) || null;

  const heading = activeFolderId
    ? folders.find((f) => f.id === activeFolderId)?.name || '文件夹'
    : activeTag
      ? `#${activeTag}`
      : ({
          all: '全部文献',
          recent: '最近阅读',
          starred: '星标收藏',
          unread: '未读文献',
          reading: '在读文献',
          done: '已读文献',
          no_pdf: '仅题录（待传 PDF）',
        }[activeFilter] || '全部文献');

  useEffect(() => {
    onSyncCopilotContext({
      label: `${heading} · ${Math.min(papers.length, 40)} 篇题录及文件夹`,
      libraryIds: papers.slice(0, 40).map((paper) => paper.id),
    });
  }, [heading, papers, onSyncCopilotContext]);

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) =>
      f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf'
    );
    if (files.length === 0) {
      showToast('请选择 PDF 文件', true);
      return;
    }
    setUploading(true);
    let ok = 0;
    try {
      for (const file of files) {
        try {
          const created = await api.uploadPaper(file, activeFolderId || undefined);
          ok += 1;
          setSelectedPaperId(created.id);
        } catch (err) {
          showToast(`${file.name} 导入失败：${err instanceof Error ? err.message : String(err)}`, true);
        }
      }
      if (ok > 0) showToast(`已导入 ${ok} 篇 PDF（不会自动翻译，打开阅读后可按需触发）`);
      await Promise.all([loadPapers(), loadMeta()]);
    } finally {
      setUploading(false);
    }
  };

  const handleImportRis = async (params: { file?: File; risText?: string; folderId?: string }) => {
    const res = await api.importRis(params);
    showToast(`RIS 导入完成：新增 ${res.imported} 篇${res.skipped ? `，跳过重复 ${res.skipped} 篇` : ''}`);
    if (res.papers[0]) setSelectedPaperId(res.papers[0].id);
    await Promise.all([loadPapers(), loadMeta()]);
  };

  const handleImportDoi = async (doi: string, folderId?: string, downloadOaPdf?: boolean) => {
    const res = await api.importDoi(doi, folderId, downloadOaPdf);
    setSelectedPaperId(res.paper.id);
    if (res.pdf_status === 'duplicate') {
      showToast(`文献已存在（按 DOI 去重）：${res.paper.title}`);
    } else if (res.pdf_status === 'attached') {
      showToast(`已导入题录并自动挂接开放获取 PDF：${res.paper.title}`);
    } else {
      showToast(`已导入题录（暂无免费 PDF，可在详情栏手动上传）：${res.paper.title}`);
    }
    await Promise.all([loadPapers(), loadMeta()]);
  };

  const handleImportUrl = async (url: string, folderId?: string) => {
    const created = await api.importPaperUrl(url, folderId);
    showToast(`已下载入库：${created.title}`);
    setSelectedPaperId(created.id);
    await Promise.all([loadPapers(), loadMeta()]);
  };

  const handleBatchAction = async (
    ids: string[],
    action: 'add_folder' | 'add_tag' | 'set_read_status' | 'delete',
    value?: string
  ) => {
    await api.batchPapers(ids, action, value);
    showToast(`已对 ${ids.length} 篇文献执行批量操作`);
    await Promise.all([loadPapers(), loadMeta()]);
  };

  const handleBatchFetchPdf = async (paperIds?: string[]) => {
    batchAbortRef.current?.abort();
    const ctrl = new AbortController();
    batchAbortRef.current = ctrl;
    setBatchFetchStatus({ running: true, text: '正在检索开放获取（OA）PDF...' });
    try {
      await streamSSE(
        '/api/papers/batch-fetch-pdf',
        paperIds && paperIds.length > 0 ? { paperIds } : {},
        (ev) => {
          if (ev.type === 'start') {
            setBatchFetchStatus({
              running: true,
              text: ev.total ? `准备自动下载 ${ev.total} 篇文献的 OA PDF...` : '没有待补充 PDF 的文献',
            });
          } else if (ev.type === 'progress') {
            const label = ev.status === 'attached' ? `成功（${ev.source || 'OA'}）` : '未找到免费 OA PDF';
            setBatchFetchStatus({
              running: true,
              text: `进度 ${ev.current}/${ev.total}：${(ev.title || '').slice(0, 24)} → ${label}`,
            });
            if (ev.status === 'attached') {
              void Promise.all([loadPapers(), loadMeta()]);
            }
          } else if (ev.type === 'done') {
            setBatchFetchStatus(null);
            showToast(`OA PDF 补全完成：成功挂接 ${ev.attached || 0} 篇，未找到 ${ev.not_found || 0} 篇`);
            void Promise.all([loadPapers(), loadMeta()]);
          }
        },
        ctrl.signal
      );
    } catch (err) {
      setBatchFetchStatus(null);
      if (!ctrl.signal.aborted) {
        showToast(`批量下载失败：${err instanceof Error ? err.message : String(err)}`, true);
      }
    } finally {
      if (batchAbortRef.current === ctrl) batchAbortRef.current = null;
    }
  };

  const handleStopBatchFetchPdf = () => {
    batchAbortRef.current?.abort();
    batchAbortRef.current = null;
    setBatchFetchStatus(null);
    showToast('已停止自动补全 OA PDF');
  };

  const refreshActiveJobs = useCallback(async () => {
    try {
      const list = await api.listActiveJobs();
      setActiveJobs(list);
      if (prevActiveCountRef.current > 0 && list.length < prevActiveCountRef.current) {
        void Promise.all([loadPapers(), loadMeta()]);
      }
      prevActiveCountRef.current = list.length;
    } catch {
      // ignore
    }
  }, [loadPapers, loadMeta]);

  useEffect(() => {
    void refreshActiveJobs();
  }, [refreshActiveJobs]);

  useEffect(() => {
    if (activeJobs.length === 0) return;
    const timer = window.setInterval(() => {
      void refreshActiveJobs();
    }, 3500);
    return () => window.clearInterval(timer);
  }, [activeJobs.length, refreshActiveJobs]);

  const activeJobsByPaper: Record<string, TranslationJob> = {};
  for (const j of activeJobs) activeJobsByPaper[j.paper_id] = j;

  const handleStartFullJob = async (paper: Paper) => {
    if (providers.length === 0) {
      onOpenSettings();
      return;
    }
    const remaining = Math.max(0, paper.page_count - paper.ai_pages_count);
    let skipExisting = true;
    if (remaining === 0) {
      if (!confirm(`《${paper.title}》全部 ${paper.page_count} 页已完成翻译，是否全部重新后台翻译？`)) return;
      skipExisting = false;
    } else if (
      !confirm(
        `将在服务器后台拆分并 1:1 翻译《${paper.title}》剩余 ${remaining} 页（关闭网页也会继续，随时可终止），确定开始？`
      )
    ) {
      return;
    }
    try {
      const res = await api.startFullTranslateJob(paper.id, { skipExisting });
      if (res.job) {
        showToast(`已在后台启动整篇翻译（${res.job.total_pages} 页）`);
        await refreshActiveJobs();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '启动后台任务失败', true);
    }
  };

  const handleCancelJob = async (paperId: string) => {
    try {
      await api.cancelPaperJob(paperId);
      showToast('已终止后台翻译任务');
      await Promise.all([refreshActiveJobs(), loadPapers(), loadMeta()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '终止任务失败', true);
    }
  };

  const handleToggleStar = async (paper: Paper) => {
    const updated = await api.updatePaper(paper.id, { is_starred: !paper.is_starred });
    setPapers((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  };

  const handlePaperUpdated = (updated: Paper) => {
    setPapers((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    void loadMeta();
  };

  const handlePaperDeleted = (paperId: string) => {
    setPapers((prev) => prev.filter((p) => p.id !== paperId));
    if (selectedPaperId === paperId) setSelectedPaperId(null);
    setMobileInspectorOpen(false);
    void loadMeta();
    showToast('已删除文献');
  };

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-slate-100">
      <div className="hidden h-full lg:block">
        <Sidebar
          activeFilter={activeFilter}
          activeFolderId={activeFolderId}
          activeTag={activeTag}
          folders={folders}
          tags={tags}
          totalCount={totalCount}
          noPdfCount={noPdfCount}
          providerCount={providers.length}
          onSelectFilter={(f) => { setActiveFilter(f); setActiveFolderId(''); setActiveTag(''); }}
          onSelectFolder={(fid) => { setActiveFolderId(fid); setActiveTag(''); }}
          onSelectTag={(t) => { setActiveTag(t); setActiveFolderId(''); }}
          onCreateFolder={async (name, color) => { await api.createFolder(name, color); await loadMeta(); }}
          onDeleteFolder={async (id) => {
            await api.deleteFolder(id);
            if (activeFolderId === id) setActiveFolderId('');
            await Promise.all([loadMeta(), loadPapers()]);
          }}
          onOpenSettings={onOpenSettings}
          onOpenGuide={onOpenGuide}
          onOpenUpdate={onOpenUpdate}
          updateBadge={updateBadge}
          width={sidebarW}
        />
      </div>
      <SplitHandle
        orientation="vertical"
        className="hidden lg:block"
        title="拖动调整左侧菜单栏宽度（双击恢复默认）"
        onResize={(dx) => setSidebarW((w) => Math.max(180, Math.min(360, w + dx)))}
        onReset={() => setSidebarW(240)}
      />

      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="absolute inset-0 bg-slate-900/35" onClick={() => setMobileSidebarOpen(false)} />
          <div className="relative z-10 h-full shadow-2xl">
            <Sidebar
              activeFilter={activeFilter}
              activeFolderId={activeFolderId}
              activeTag={activeTag}
              folders={folders}
              tags={tags}
              totalCount={totalCount}
              noPdfCount={noPdfCount}
              providerCount={providers.length}
              onSelectFilter={(f) => { setActiveFilter(f); setActiveFolderId(''); setActiveTag(''); }}
              onSelectFolder={(fid) => { setActiveFolderId(fid); setActiveTag(''); }}
              onSelectTag={(t) => { setActiveTag(t); setActiveFolderId(''); }}
              onCreateFolder={async (name, color) => { await api.createFolder(name, color); await loadMeta(); }}
              onDeleteFolder={async (id) => {
                await api.deleteFolder(id);
                if (activeFolderId === id) setActiveFolderId('');
                await Promise.all([loadMeta(), loadPapers()]);
              }}
              onOpenSettings={onOpenSettings}
              onOpenGuide={onOpenGuide}
              onOpenUpdate={onOpenUpdate}
              updateBadge={updateBadge}
              onCloseMobile={() => setMobileSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      <PaperList
        copilotOpen={copilotOpen}
        copilotStreaming={copilotStreaming}
        onOpenCopilot={() =>
          onToggleCopilot({
            label: `${heading} · ${Math.min(papers.length, 40)} 篇题录及文件夹`,
            libraryIds: papers.slice(0, 40).map((paper) => paper.id),
          })
        }
        papers={papers}
        folders={folders}
        selectedPaperId={selectedPaperId}
        searchQuery={searchQuery}
        sortBy={sortBy}
        uploading={uploading}
        heading={heading}
        activeFolderId={activeFolderId}
        noPdfCount={noPdfCount}
        providerCount={providers.length}
        batchFetchStatus={batchFetchStatus}
        activeJobsByPaper={activeJobsByPaper}
        onSearchChange={setSearchQuery}
        onSortChange={setSortBy}
        onSelectPaper={(p) => {
          setSelectedPaperId(p.id);
          if (window.innerWidth < 1280) setMobileInspectorOpen(true);
        }}
        onOpenReader={onOpenReader}
        onToggleStar={handleToggleStar}
        onUploadFiles={handleUploadFiles}
        onImportRis={handleImportRis}
        onImportDoi={handleImportDoi}
        onImportUrl={handleImportUrl}
        onBatchAction={handleBatchAction}
        onBatchFetchPdf={(ids) => void handleBatchFetchPdf(ids)}
        onStopBatchFetchPdf={handleStopBatchFetchPdf}
        onCancelJob={(paperId) => void handleCancelJob(paperId)}
        onOpenCitation={(list) => setCitationPapers(list)}
        onOpenSettings={onOpenSettings}
        onOpenGuide={onOpenGuide}
        onOpenUpdate={onOpenUpdate}
        updateInfo={updateInfo}
        showUpdateBanner={showUpdateBanner}
        onDismissUpdateBanner={onDismissUpdateBanner}
        onOpenSidebarMobile={() => setMobileSidebarOpen(true)}
      />

      <SplitHandle
        orientation="vertical"
        className={copilotOpen ? 'hidden 2xl:block' : 'hidden xl:block'}
        title="拖动调整右侧详情栏宽度（双击恢复默认）"
        onResize={(dx) => setInspectorW((w) => Math.max(260, Math.min(520, w - dx)))}
        onReset={() => setInspectorW(320)}
      />
      <div className={`hidden h-full ${copilotOpen ? '2xl:block' : 'xl:block'}`}>
        <PaperInspector
          paper={selectedPaper}
          width={inspectorW}
          folders={folders}
          hasProvider={providers.length > 0}
          activeJob={selectedPaper ? activeJobsByPaper[selectedPaper.id] : undefined}
          onPaperUpdated={handlePaperUpdated}
          onPaperDeleted={handlePaperDeleted}
          onOpenReader={onOpenReader}
          onOpenSettings={onOpenSettings}
          onOpenGuide={onOpenGuide}
          onStartFullJob={(p) => void handleStartFullJob(p)}
          onCancelJob={(paperId) => void handleCancelJob(paperId)}
          onOpenCitation={(list) => setCitationPapers(list)}
        />
      </div>

      {mobileInspectorOpen && selectedPaper && (
        <div className="fixed inset-0 z-40 flex justify-end xl:hidden">
          <div className="absolute inset-0 bg-slate-900/35" onClick={() => setMobileInspectorOpen(false)} />
          <div className="relative z-10 h-full w-full max-w-sm shadow-2xl">
            <PaperInspector
              paper={selectedPaper}
              folders={folders}
              hasProvider={providers.length > 0}
              activeJob={activeJobsByPaper[selectedPaper.id]}
              onPaperUpdated={handlePaperUpdated}
              onPaperDeleted={handlePaperDeleted}
              onOpenReader={onOpenReader}
              onOpenSettings={onOpenSettings}
              onStartFullJob={(p) => void handleStartFullJob(p)}
              onCancelJob={(paperId) => void handleCancelJob(paperId)}
              onOpenCitation={(list) => setCitationPapers(list)}
              onCloseMobile={() => setMobileInspectorOpen(false)}
            />
          </div>
        </div>
      )}

      <CitationModal
        open={citationPapers !== null}
        initialPapers={citationPapers || []}
        allPapers={papers}
        onClose={() => setCitationPapers(null)}
      />

      {toast && (
        <div
          className={`fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-xl px-4 py-2.5 text-xs font-medium text-white shadow-lg ${
            toast.error ? 'bg-rose-600' : 'bg-slate-900'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
};
