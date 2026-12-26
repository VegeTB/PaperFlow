import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  Image as ImageIcon,
  List,
  Loader2,
  MessageSquare,
  Search,
  X,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, type PdfMark } from '../../api/client';
import type { PageSummary, Paragraph } from '../../types';
import { getMarkColorMeta } from './PdfAnnotationBubble';
import { renderHighlightedText } from './highlightText';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export type SidebarTab = 'outline' | 'thumbnails' | 'notes';

interface ThumbnailCardProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  pageNum: number;
  isCurrent: boolean;
  isAiDone: boolean;
  paragraphCount: number;
  onClick: () => void;
}

const ThumbnailCard: React.FC<ThumbnailCardProps> = ({
  pdfDoc,
  pageNum,
  isCurrent,
  isAiDone,
  paragraphCount,
  onClick,
}) => {
  const wrapperRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [renderedFor, setRenderedFor] = useState<pdfjsLib.PDFDocumentProxy | null>(null);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
        }
      },
      { rootMargin: '180px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !pdfDoc || renderedFor === pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const run = async () => {
      try {
        const safePage = Math.max(1, Math.min(pdfDoc.numPages, pageNum));
        const page = await pdfDoc.getPage(safePage);
        if (cancelled) return;
        const cssViewport = page.getViewport({ scale: 0.3 });
        const cssW = Math.floor(cssViewport.width);
        const cssH = Math.floor(cssViewport.height);
        const outputScale = Math.min(Math.max(window.devicePixelRatio || 1, 2), 2.5);
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        canvas.width = Math.floor(cssW * outputScale);
        canvas.height = Math.floor(cssH * outputScale);
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        renderTask = page.render({
          canvas,
          canvasContext: ctx,
          viewport: cssViewport,
          transform: [outputScale, 0, 0, outputScale, 0, 0],
        });
        await renderTask.promise;
        if (!cancelled) setRenderedFor(pdfDoc);
      } catch {
        // ignore cancelled render
      }
    };
    void run();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [visible, pdfDoc, pageNum, renderedFor]);

  return (
    <button
      ref={wrapperRef}
      type="button"
      onClick={onClick}
      className={`group flex flex-col items-center gap-1.5 rounded-xl border p-2 text-left transition ${
        isCurrent
          ? 'border-blue-500 bg-blue-50/70 ring-2 ring-blue-500/25'
          : 'border-[var(--r-border)] bg-[var(--r-paper)] hover:border-[var(--r-accent)]/60'
      }`}
    >
      <div className="relative flex min-h-[120px] w-full items-center justify-center overflow-hidden rounded-lg border border-black/10 bg-white shadow-2xs">
        <canvas ref={canvasRef} className="block max-w-full" />
        {renderedFor !== pdfDoc && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-50 text-[10px] text-slate-400">
            {pdfDoc ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : `P${pageNum}`}
          </div>
        )}
        {isAiDone && (
          <span
            className="absolute right-1.5 top-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-white shadow-xs"
            title={`已完成 AI 拆分（${paragraphCount} 段）`}
          >
            <Check className="h-2.5 w-2.5 stroke-[3]" />
          </span>
        )}
      </div>
      <div className="flex w-full items-center justify-between px-0.5 text-[11px]">
        <span className={`font-medium ${isCurrent ? 'text-blue-600' : 'text-[var(--r-text)]'}`}>
          第 {pageNum} 页
        </span>
        {isAiDone ? (
          <span className="text-[10px] text-emerald-600">{paragraphCount} 段</span>
        ) : (
          <span className="text-[10px] text-[var(--r-muted)]">未拆分</span>
        )}
      </div>
    </button>
  );
};

interface ReaderSidebarProps {
  open: boolean;
  activeTab: SidebarTab;
  paperId: string;
  totalPages: number;
  currentPage: number;
  hasPdf: boolean;
  pagesSummary: PageSummary[];
  allParagraphs: Paragraph[];
  pdfMarks: PdfMark[];
  onTabChange: (tab: SidebarTab) => void;
  onClose: () => void;
  onJumpToPage: (page: number) => void;
  onJumpToParagraph: (page: number, paragraphId: string) => void;
  onJumpToPdfMark: (mark: PdfMark) => void;
  width?: number;
}

export const ReaderSidebar: React.FC<ReaderSidebarProps> = ({
  open,
  activeTab,
  paperId,
  totalPages,
  currentPage,
  hasPdf,
  pagesSummary,
  allParagraphs,
  pdfMarks,
  onTabChange,
  onClose,
  onJumpToPage,
  onJumpToParagraph,
  onJumpToPdfMark,
  width,
}) => {
  const [noteFilter, setNoteFilter] = useState('');
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfErr, setPdfErr] = useState('');
  // Lazy-load PDF ONLY when the user opens the thumbnails tab
  useEffect(() => {
    if (!open || activeTab !== 'thumbnails' || !hasPdf) return;

    let cancelled = false;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setPdfDoc(null);
    setLoadingPdf(true);
    setPdfErr('');

    api
      .getPdfBytes(paperId)
      .then((bytes) => {
        if (cancelled) return;
        activeTask = pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) });
        return activeTask.promise;
      })
      .then((doc) => {
        if (!cancelled && doc) {
          setPdfDoc(doc);
          setLoadingPdf(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPdfErr(err instanceof Error ? err.message : 'PDF 缩略图加载失败');
          setLoadingPdf(false);
        }
      });

    return () => {
      cancelled = true;
      if (activeTask) void activeTask.destroy().catch(() => undefined);
    };
  }, [open, activeTab, paperId, hasPdf]);

  const outlineItems = useMemo(
    () =>
      allParagraphs.filter(
        (p) => p.kind === 'title' || p.kind === 'heading' || p.is_bookmarked > 0
      ),
    [allParagraphs]
  );

  const noteItems = useMemo(() => {
    const q = noteFilter.trim().toLowerCase();
    const paraMatches = allParagraphs
      .filter((p) => {
        const note = (p.note || '').trim();
        if (!note) return false;
        if (!q) return true;
        return (
          note.toLowerCase().includes(q) ||
          (p.source_text || '').toLowerCase().includes(q) ||
          (p.translated_text || '').toLowerCase().includes(q)
        );
      })
      .map((p) => ({ type: 'paragraph' as const, page: p.page, order: p.idx, paragraph: p }));

    const markMatches = pdfMarks
      .filter((m) => {
        if (!q) return true;
        return (
          (m.note || '').toLowerCase().includes(q) ||
          (m.quote || '').toLowerCase().includes(q)
        );
      })
      .map((m, i) => ({ type: 'pdf_mark' as const, page: m.page, order: -1000 + i, mark: m }));

    return [...markMatches, ...paraMatches].sort((a, b) =>
      a.page !== b.page ? a.page - b.page : a.order - b.order
    );
  }, [allParagraphs, pdfMarks, noteFilter]);

  const totalNotesCount = useMemo(
    () =>
      pdfMarks.length +
      allParagraphs.filter((p) => (p.note || '').trim().length > 0).length,
    [allParagraphs, pdfMarks]
  );

  const summaryMap = useMemo(() => {
    const m = new Map<number, PageSummary>();
    for (const s of pagesSummary) m.set(s.page, s);
    return m;
  }, [pagesSummary]);

  if (!open) return null;

  const panelContent = (
    <aside
      style={width ? { width: `${width}px` } : undefined}
      className={`flex h-full ${width ? '' : 'w-72'} shrink-0 flex-col border-r border-[var(--r-border)] bg-[var(--r-paper)] text-[var(--r-text)] shadow-xl lg:shadow-none`}
    >
      {/* Header Tabs */}
      <div className="flex items-center justify-between border-b border-[var(--r-border)] px-2 py-2">
        <div className="flex flex-1 items-center gap-0.5 rounded-lg bg-black/[0.05] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => onTabChange('outline')}
            className={`inline-flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1.5 font-medium transition ${
              activeTab === 'outline'
                ? 'bg-[var(--r-paper)] text-[var(--r-accent)] shadow-2xs'
                : 'text-[var(--r-muted)] hover:text-[var(--r-text)]'
            }`}
          >
            <List className="h-3.5 w-3.5" />
            大纲
          </button>
          <button
            type="button"
            onClick={() => onTabChange('thumbnails')}
            className={`inline-flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1.5 font-medium transition ${
              activeTab === 'thumbnails'
                ? 'bg-[var(--r-paper)] text-[var(--r-accent)] shadow-2xs'
                : 'text-[var(--r-muted)] hover:text-[var(--r-text)]'
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            缩略图
          </button>
          <button
            type="button"
            onClick={() => onTabChange('notes')}
            className={`inline-flex flex-1 items-center justify-center gap-1 rounded-md px-1.5 py-1.5 font-medium transition ${
              activeTab === 'notes'
                ? 'bg-[var(--r-paper)] text-[var(--r-accent)] shadow-2xs'
                : 'text-[var(--r-muted)] hover:text-[var(--r-text)]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            批注
            {totalNotesCount > 0 && (
              <span className="rounded-full bg-amber-100 px-1 text-[9px] font-semibold text-amber-700">
                {totalNotesCount}
              </span>
            )}
          </button>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="ml-1 rounded-lg p-1.5 text-[var(--r-muted)] hover:bg-black/5 hover:text-[var(--r-text)]"
          title="收起侧栏"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-3">
        {activeTab === 'outline' && (
          <div className="space-y-1.5">
            {outlineItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--r-border)] p-5 text-center text-xs leading-relaxed text-[var(--r-muted)]">
                暂无大纲或书签条目。
                <br />
                AI 拆分章节标题后，或在阅读时点击段落书签，这里会自动汇总。
              </div>
            ) : (
              outlineItems.map((p) => {
                const label = (p.translated_text || p.source_text || '').trim();
                const isTitle = p.kind === 'title';
                const isHeading = p.kind === 'heading';
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onJumpToParagraph(p.page, p.id)}
                    className={`flex w-full flex-col gap-1 rounded-lg border px-2.5 py-2 text-left transition ${
                      p.page === currentPage
                        ? 'border-blue-400/60 bg-blue-50/50'
                        : 'border-transparent hover:border-[var(--r-border)] hover:bg-black/[0.03]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="inline-flex items-center gap-1 rounded bg-black/[0.06] px-1.5 py-0.5 font-mono text-[var(--r-muted)]">
                        P{p.page}
                      </span>
                      {p.is_bookmarked > 0 && (
                        <Bookmark className="h-3 w-3 fill-amber-400 text-amber-500" />
                      )}
                    </div>
                    <div
                      className={`line-clamp-2 leading-snug ${
                        isTitle
                          ? 'text-xs font-bold text-[var(--r-text)]'
                          : isHeading
                            ? 'text-xs font-semibold text-[var(--r-text)]'
                            : 'text-[11px] text-[var(--r-muted)]'
                      }`}
                    >
                      {label}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'thumbnails' && (
          <div className="space-y-2.5">
            {!hasPdf ? (
              <div className="rounded-xl border border-dashed border-[var(--r-border)] p-5 text-center text-xs text-[var(--r-muted)]">
                当前文献暂无 PDF 原件，无法生成缩略图。
              </div>
            ) : (
              <>
                {loadingPdf && (
                  <div className="flex items-center justify-center gap-1.5 py-2 text-[11px] text-[var(--r-muted)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    正在加载 PDF 缩略图...
                  </div>
                )}
                {pdfErr && (
                  <div className="rounded-lg bg-rose-50 px-3 py-2 text-[11px] text-rose-600">
                    {pdfErr}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2.5">
                  {Array.from({ length: totalPages }, (_, i) => i + 1).map((pg) => {
                    const s = summaryMap.get(pg);
                    return (
                      <ThumbnailCard
                        key={pg}
                        pdfDoc={pdfDoc}
                        pageNum={pg}
                        isCurrent={pg === currentPage}
                        isAiDone={Boolean(s && s.ai_processed > 0)}
                        paragraphCount={s?.paragraph_count || 0}
                        onClick={() => onJumpToPage(pg)}
                      />
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'notes' && (
          <div className="space-y-3">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--r-muted)]" />
              <input
                type="text"
                value={noteFilter}
                onChange={(e) => setNoteFilter(e.target.value)}
                placeholder="搜索本文批注..."
                className="w-full rounded-lg border border-[var(--r-border)] bg-[var(--r-bg)] py-1.5 pl-8 pr-7 text-xs outline-none focus:border-blue-500"
              />
              {noteFilter && (
                <button
                  type="button"
                  onClick={() => setNoteFilter('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--r-muted)] hover:text-[var(--r-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {noteItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--r-border)] p-5 text-center text-xs text-[var(--r-muted)]">
                {totalNotesCount === 0
                  ? '还没有在本文中做过 PDF 标记或段落批注。'
                  : '没有匹配该关键词的批注。'}
              </div>
            ) : (
              <div className="space-y-2">
                {noteItems.map((item) => {
                  if (item.type === 'pdf_mark') {
                    const m = item.mark;
                    const colorMeta = getMarkColorMeta(m.color);
                    const kindLabel =
                      m.kind === 'underline' ? '下划线' : m.kind === 'comment' ? '批注' : '荧光笔';
                    return (
                      <button
                        key={`mark-${m.id}`}
                        type="button"
                        onClick={() => onJumpToPdfMark(m)}
                        className="flex w-full flex-col gap-1.5 rounded-xl border border-[var(--r-border)] bg-[var(--r-paper)] p-2.5 text-left transition hover:border-teal-400 hover:bg-teal-50/30"
                      >
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${colorMeta.swatchClass}`} />
                            <span className="rounded bg-black/[0.06] px-1.5 py-0.5 font-mono">
                              第 {m.page} 页
                            </span>
                            <span className="text-[var(--r-muted)]">{kindLabel}</span>
                          </span>
                        </div>
                        {m.note.trim() && (
                          <div className="line-clamp-3 text-xs font-medium leading-relaxed text-[var(--r-text)]">
                            {renderHighlightedText(m.note, noteFilter)}
                          </div>
                        )}
                        <div className="line-clamp-2 border-l-2 border-slate-300 pl-2 text-[11px] text-[var(--r-muted)]">
                          {renderHighlightedText(m.quote, noteFilter)}
                        </div>
                      </button>
                    );
                  }
                  const p = item.paragraph;
                  return (
                    <button
                      key={`para-${p.id}`}
                      type="button"
                      onClick={() => onJumpToParagraph(p.page, p.id)}
                      className="flex w-full flex-col gap-1.5 rounded-xl border border-amber-200/80 bg-amber-50/60 p-2.5 text-left transition hover:border-amber-400"
                    >
                      <div className="flex items-center justify-between text-[10px] text-amber-800">
                        <span className="rounded bg-amber-200/60 px-1.5 py-0.5 font-mono font-semibold">
                          第 {p.page} 页 · ¶{p.idx + 1}
                        </span>
                      </div>
                      <div className="line-clamp-3 text-xs font-medium leading-relaxed text-amber-950">
                        {renderHighlightedText(p.note, noteFilter)}
                      </div>
                      <div className="line-clamp-2 border-l-2 border-amber-300 pl-2 text-[11px] text-slate-600">
                        {renderHighlightedText(p.translated_text || p.source_text, noteFilter)}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop docked panel */}
      <div className="hidden h-full lg:flex">{panelContent}</div>
      {/* Tablet / Mobile slide-over drawer */}
      <div className="fixed inset-0 z-40 flex lg:hidden">
        <div
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
          onClick={onClose}
        />
        <div className="relative z-10 flex h-full">{panelContent}</div>
      </div>
    </>
  );
};
