import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Maximize2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api } from '../../api/client';
import type { Paragraph, Provider, ReaderPreferences } from '../../types';
import { ParagraphCard } from './ParagraphCard';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNum: number;
  scale: number;
  shouldRender: boolean;
  defaultSize: { width: number; height: number };
}

const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNum,
  scale,
  shouldRender,
  defaultSize,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    if (!shouldRender || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const renderPage = async () => {
      const safePage = Math.max(1, Math.min(pdfDoc.numPages, pageNum));
      const page = await pdfDoc.getPage(safePage);
      if (cancelled) return;

      const cssViewport = page.getViewport({ scale });
      const cssW = Math.floor(cssViewport.width);
      const cssH = Math.floor(cssViewport.height);
      const outputScale = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);

      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      canvas.width = Math.floor(cssW * outputScale);
      canvas.height = Math.floor(cssH * outputScale);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      ctx.setTransform(1, 0, 0, 1, 0, 0);

      setPageSize({ width: cssW, height: cssH });

      const transform = [outputScale, 0, 0, outputScale, 0, 0];
      renderTask = page.render({
        canvas,
        canvasContext: ctx,
        viewport: cssViewport,
        transform,
      });
      await renderTask.promise;
    };

    renderPage().catch(() => undefined);
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNum, scale, shouldRender]);

  const estW = pageSize?.width ?? Math.floor(defaultSize.width * scale);
  const estH = pageSize?.height ?? Math.floor(defaultSize.height * scale);

  return (
    <div
      id={`pf-pdf-page-${pageNum}`}
      data-pdf-page={pageNum}
      className="mx-auto mb-5 scroll-mt-3 inline-flex flex-col items-center"
    >
      <div
        className="relative overflow-hidden bg-white shadow-md ring-1 ring-black/10"
        style={{ minWidth: estW, minHeight: estH }}
      >
        {shouldRender ? (
          <canvas ref={canvasRef} className="block" />
        ) : (
          <div
            className="flex items-center justify-center bg-slate-50 text-xs text-slate-400"
            style={{ width: estW, height: estH }}
          >
            第 {pageNum} 页
          </div>
        )}
      </div>
      <div className="mt-1.5 text-[10px] font-medium text-slate-500">
        {pageNum} / {pdfDoc.numPages}
      </div>
    </div>
  );
};

interface PdfSyncViewProps {
  paperId: string;
  pageCount: number;
  currentPage: number;
  paragraphs: Paragraph[];
  aiProcessed: boolean;
  prefs: ReaderPreferences;
  providers: Provider[];
  activeProviderId?: string;
  paraStates: Record<string, { loading: boolean; text: string; error?: string }>;
  searchQuery?: string;
  highlightedParaId?: string | null;
  pageJumpNonce?: number;
  onPageChange: (page: number, fromScroll?: boolean) => void;
  onTranslate: (paragraphId: string, providerId?: string) => void;
  onUpdateParagraph: (
    paragraphId: string,
    payload: Partial<{ note: string; is_bookmarked: boolean }>
  ) => Promise<void>;
  onTriggerAiPage: () => void;
}

export const PdfSyncView: React.FC<PdfSyncViewProps> = ({
  paperId,
  pageCount,
  currentPage,
  paragraphs,
  aiProcessed,
  prefs,
  providers,
  activeProviderId,
  paraStates,
  searchQuery,
  highlightedParaId,
  pageJumpNonce = 0,
  onPageChange,
  onTranslate,
  onUpdateParagraph,
  onTriggerAiPage,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const rightPaneRef = useRef<HTMLDivElement>(null);
  const ignoreObserverUntilRef = useRef<number>(0);
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const autoFittedPaperRef = useRef<string>('');
  const didInitialPdfScrollRef = useRef<string>('');
  const lastJumpNonceRef = useRef<number>(0);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [defaultSize, setDefaultSize] = useState<{ width: number; height: number }>({
    width: 612,
    height: 792,
  });
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [pdfError, setPdfError] = useState('');
  const [scale, setScale] = useState(1.2);
  const [mobilePane, setMobilePane] = useState<'pdf' | 'bilingual'>('pdf');

  useEffect(() => {
    let cancelled = false;
    let activeTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    setLoadingPdf(true);
    setPdfError('');
    setPdfDoc(null);

    api
      .getPdfBytes(paperId)
      .then((bytes) => {
        if (cancelled) return;
        activeTask = pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) });
        return activeTask.promise;
      })
      .then(async (doc) => {
        if (!cancelled && doc) {
          try {
            const p1 = await doc.getPage(1);
            const baseVp = p1.getViewport({ scale: 1 });
            if (!cancelled) {
              setDefaultSize({ width: baseVp.width, height: baseVp.height });
              if (autoFittedPaperRef.current !== paperId) {
                autoFittedPaperRef.current = paperId;
                const availW = containerRef.current?.clientWidth || 720;
                const fit = Math.max(0.85, Math.min(1.85, (availW - 40) / baseVp.width));
                setScale(Number(fit.toFixed(2)));
              }
            }
          } catch {
            // keep default size
          }
          if (!cancelled) {
            setPdfDoc(doc);
            setLoadingPdf(false);
          }
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPdfError(err instanceof Error ? err.message : 'PDF 加载失败');
          setLoadingPdf(false);
        }
      });

    return () => {
      cancelled = true;
      if (activeTask) void activeTask.destroy();
    };
  }, [paperId]);

  // Continuous PDF scroll tracking via rAF-throttled monotonic reading anchor line
  useEffect(() => {
    const root = containerRef.current;
    if (!pdfDoc || !root) return;

    let rafId = 0;
    const clearIgnore = () => {
      ignoreObserverUntilRef.current = 0;
    };

    const detectPage = () => {
      rafId = 0;
      if (Date.now() < ignoreObserverUntilRef.current) return;
      const rootRect = root.getBoundingClientRect();
      const anchorY = rootRect.top + Math.min(120, rootRect.height * 0.22);
      const nodes = root.querySelectorAll<HTMLElement>('[data-pdf-page]');
      let bestPage = 1;
      for (const node of nodes) {
        const pg = Number(node.dataset.pdfPage);
        if (!pg) continue;
        if (node.getBoundingClientRect().top <= anchorY) {
          bestPage = pg;
        } else {
          break;
        }
      }
      if (bestPage > 0 && bestPage !== currentPageRef.current) {
        onPageChangeRef.current(bestPage, true);
      }
    };

    const onScroll = () => {
      if (!rafId) rafId = requestAnimationFrame(detectPage);
    };

    root.addEventListener('scroll', onScroll, { passive: true });
    root.addEventListener('wheel', clearIgnore, { passive: true });
    root.addEventListener('touchstart', clearIgnore, { passive: true });
    root.addEventListener('pointerdown', clearIgnore, { passive: true });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      root.removeEventListener('scroll', onScroll);
      root.removeEventListener('wheel', clearIgnore);
      root.removeEventListener('touchstart', clearIgnore);
      root.removeEventListener('pointerdown', clearIgnore);
    };
  }, [pdfDoc, scale]);

  // Initial scroll once per loaded PDF document (never re-runs on scroll-driven currentPage updates)
  useEffect(() => {
    if (!pdfDoc || !containerRef.current) return;
    if (didInitialPdfScrollRef.current === paperId) return;
    didInitialPdfScrollRef.current = paperId;

    const targetPage = currentPageRef.current;
    if (targetPage <= 1) return;

    ignoreObserverUntilRef.current = Date.now() + 500;
    const container = containerRef.current;
    const raf = requestAnimationFrame(() => {
      const target = container.querySelector<HTMLElement>(`#pf-pdf-page-${targetPage}`);
      if (target) {
        const delta =
          target.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTo({
          top: Math.max(0, container.scrollTop + delta - 12),
          behavior: 'auto',
        });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [pdfDoc, paperId]);

  // Explicit programmatic jump ONLY when pageJumpNonce increments
  useEffect(() => {
    if (!pdfDoc || !containerRef.current) return;
    if (pageJumpNonce === 0 || lastJumpNonceRef.current === pageJumpNonce) return;
    lastJumpNonceRef.current = pageJumpNonce;

    const targetPage = currentPageRef.current;
    ignoreObserverUntilRef.current = Date.now() + 550;
    const container = containerRef.current;
    const raf = requestAnimationFrame(() => {
      const target = container.querySelector<HTMLElement>(`#pf-pdf-page-${targetPage}`);
      if (target) {
        const delta =
          target.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTo({
          top: Math.max(0, container.scrollTop + delta - 12),
          behavior: 'smooth',
        });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [pdfDoc, pageJumpNonce]);

  // Reset right bilingual pane scrollTop when currentPage changes (never touches PDF container)
  useEffect(() => {
    if (rightPaneRef.current && !highlightedParaId) {
      rightPaneRef.current.scrollTop = 0;
    }
  }, [currentPage, highlightedParaId]);

  // Scroll right bilingual pane to highlighted paragraph when jumping from search/outline/notes
  useEffect(() => {
    if (!highlightedParaId || !rightPaneRef.current) return;
    const raf = requestAnimationFrame(() => {
      const target = rightPaneRef.current?.querySelector<HTMLElement>(
        `[data-paragraph-id="${CSS.escape(highlightedParaId)}"]`
      );
      if (target) {
        setMobilePane('bilingual');
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [highlightedParaId, currentPage, paragraphs.length]);

  const handleFitWidth = async () => {
    if (!pdfDoc || !containerRef.current) return;
    const page = await pdfDoc.getPage(Math.max(1, Math.min(pdfDoc.numPages, currentPage)));
    const baseVp = page.getViewport({ scale: 1 });
    const availW = Math.max(280, containerRef.current.clientWidth - 40);
    setScale(Number(Math.max(0.6, Math.min(2.6, availW / baseVp.width)).toFixed(2)));
  };

  const totalPages = pdfDoc?.numPages || pageCount || 1;

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex border-b border-[var(--r-border)] bg-[var(--r-paper)] lg:hidden">
        <button
          type="button"
          onClick={() => setMobilePane('pdf')}
          className={`flex-1 py-2 text-xs font-medium ${
            mobilePane === 'pdf'
              ? 'border-b-2 border-[var(--r-accent)] text-[var(--r-accent)]'
              : 'text-[var(--r-muted)]'
          }`}
        >
          原版 PDF（第 {currentPage} 页）
        </button>
        <button
          type="button"
          onClick={() => setMobilePane('bilingual')}
          className={`flex-1 py-2 text-xs font-medium ${
            mobilePane === 'bilingual'
              ? 'border-b-2 border-[var(--r-accent)] text-[var(--r-accent)]'
              : 'text-[var(--r-muted)]'
          }`}
        >
          本页 1:1 译文（{paragraphs.length} 段）
        </button>
      </div>

      <div className="flex flex-1 overflow-hidden">
        <div
          className={`${
            mobilePane === 'pdf' ? 'flex' : 'hidden'
          } h-full min-w-0 flex-1 flex-col border-r border-[var(--r-border)] bg-slate-200/70 lg:flex`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--r-border)] bg-[var(--r-paper)] px-3 py-1.5 text-xs">
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={currentPage <= 1}
                onClick={() => onPageChange(currentPage - 1, false)}
                className="rounded p-1 hover:bg-black/5 disabled:opacity-30"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="px-1 text-xs">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => onPageChange(currentPage + 1, false)}
                className="rounded p-1 hover:bg-black/5 disabled:opacity-30"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setScale((s) => Math.max(0.5, Number((s - 0.15).toFixed(2))))}
                className="rounded p-1 hover:bg-black/5"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="w-11 text-center text-[11px] text-[var(--r-muted)]">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setScale((s) => Math.min(2.8, Number((s + 0.15).toFixed(2))))}
                className="rounded p-1 hover:bg-black/5"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void handleFitWidth()}
                className="rounded p-1 hover:bg-black/5"
                title="适应宽度"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div ref={containerRef} className="flex-1 overflow-auto p-4 text-center">
            {loadingPdf ? (
              <div className="flex h-64 items-center justify-center gap-2 text-xs text-slate-600">
                <Loader2 className="h-4 w-4 animate-spin" />正在加载 PDF 原件...
              </div>
            ) : pdfError ? (
              <div className="p-6 text-xs text-rose-600">{pdfError}</div>
            ) : pdfDoc ? (
              <div className="flex flex-col items-center">
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((pg) => (
                  <PdfPageCanvas
                    key={pg}
                    pdfDoc={pdfDoc}
                    pageNum={pg}
                    scale={scale}
                    shouldRender={Math.abs(pg - currentPage) <= 3}
                    defaultSize={defaultSize}
                  />
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <div
          ref={rightPaneRef}
          className={`${
            mobilePane === 'bilingual' ? 'flex' : 'hidden'
          } h-full w-full flex-col overflow-y-auto bg-[var(--r-paper)] p-4 lg:flex lg:w-[44%] lg:max-w-xl safe-bottom`}
        >
          <div className="mb-3 flex items-center justify-between text-xs text-[var(--r-muted)]">
            <span className="font-medium">第 {currentPage} 页 · AI 拆分译文</span>
            <span>{paragraphs.length} 段</span>
          </div>

          {!aiProcessed && paragraphs.length === 0 ? (
            <div className="space-y-3 rounded-2xl border border-dashed border-[var(--r-border)] p-6 text-center text-xs text-[var(--r-muted)]">
              <p>本页尚未由 AI 拆分翻译。你可以先浏览左侧 PDF，需要翻译时点击下方按钮。</p>
              <button
                type="button"
                onClick={onTriggerAiPage}
                className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                AI 拆分并翻译本页
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {paragraphs.map((p) => {
                const st = paraStates[p.id];
                return (
                  <ParagraphCard
                    key={p.id}
                    paperId={paperId}
                    paragraph={p}
                    prefs={prefs}
                    providers={providers}
                    activeProviderId={activeProviderId}
                    translating={st?.loading}
                    streamingText={st?.text}
                    error={st?.error}
                    searchQuery={searchQuery}
                    highlighted={highlightedParaId === p.id}
                    onTranslate={onTranslate}
                    onUpdateParagraph={onUpdateParagraph}
                  />
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
