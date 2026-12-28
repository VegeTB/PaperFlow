import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  Eye,
  EyeOff,
  Link2,
  Loader2,
  Maximize2,
  Rows2,
  Scissors,
  ZoomIn,
  ZoomOut,
  LocateFixed,
  Quote,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, type PdfMark, type PdfMarkColor, type PdfRect } from '../../api/client';
import type { Paragraph, Provider, ReaderPreferences } from '../../types';
import type { CopilotQuote } from '../CopilotDialog';
import { SplitHandle } from '../SplitHandle';
import { ParagraphCard } from './ParagraphCard';
import {
  PdfAnnotationBubble,
  computeBubbleAnchor,
  getMarkColorMeta,
} from './PdfAnnotationBubble';
import { findMatchingParagraphId, findPdfSource, rangeRects } from './pdfSelection';
import type { NoteInsertCommand } from './StudyNoteEditor';
import {
  findFirstBodyParagraph,
  findLastBodyParagraph,
  looksLikeCrossPageBreak,
} from '../../utils/crossPage';

const StudyNoteEditor = lazy(() =>
  import('./StudyNoteEditor').then((module) => ({ default: module.StudyNoteEditor }))
);

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

const LS_2COL_KEY = 'paperflow_layout_pdf_2col_pct';
const LS_3COL_KEY = 'paperflow_layout_notes_3col';
const LS_NOTES_LAYOUT_KEY = 'paperflow_layout_notes_mode';
const LS_MARK_COLOR_KEY = 'paperflow_pdf_mark_color';

function loadMarkColor(): PdfMarkColor {
  try {
    const v = localStorage.getItem(LS_MARK_COLOR_KEY);
    if (v === 'amber' || v === 'emerald' || v === 'sky' || v === 'rose' || v === 'violet') {
      return v;
    }
  } catch {}
  return 'amber';
}

function loadNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    if (Number.isFinite(v) && v >= min && v <= max) return v;
  } catch {}
  return fallback;
}

function load3Col(): [number, number, number] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_3COL_KEY) || '');
    if (
      Array.isArray(raw) &&
      raw.length === 3 &&
      raw.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 15)
    ) {
      const sum = raw[0] + raw[1] + raw[2];
      return [(raw[0] / sum) * 100, (raw[1] / sum) * 100, (raw[2] / sum) * 100];
    }
  } catch {}
  return [38, 28, 34];
}

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNum: number;
  scale: number;
  shouldRender: boolean;
  defaultSize: { width: number; height: number };
  marks: PdfMark[];
  activeMarkId: string | null;
  onClickMark: (mark: PdfMark) => void;
  onClearInteraction: () => void;
  bubbleSpec?: {
    mode: 'selection' | 'mark';
    rects: PdfRect[];
    render: (anchorPos: ReturnType<typeof computeBubbleAnchor>) => React.ReactNode;
  } | null;
  source?: string;
  locateNonce: number;
  onLocate: (found: boolean) => void;
  pane: string;
  snipMode: boolean;
  onSnipCapture: (pageNum: number, blob: Blob) => void;
}

const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNum,
  scale,
  shouldRender,
  defaultSize,
  marks,
  activeMarkId,
  onClickMark,
  onClearInteraction,
  bubbleSpec,
  source,
  locateNonce,
  onLocate,
  pane,
  snipMode,
  onSnipCapture,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const pageBoxRef = useRef<HTMLDivElement>(null);
  const downPosRef = useRef<{ x: number; y: number } | null>(null);
  const lastScrolledNonceRef = useRef<number>(0);
  const [textReady, setTextReady] = useState(false);
  const [sourceRects, setSourceRects] = useState<PdfRect[]>([]);
  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null);
  const [hoveringMark, setHoveringMark] = useState(false);

  // Region screenshot snipping drag state (normalized 0..1 coords)
  const snipStartRef = useRef<{ x: number; y: number } | null>(null);
  const [snipRect, setSnipRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  useEffect(() => {
    if (!shouldRender || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    let textTask: pdfjsLib.TextLayer | null = null;
    const layer = layerRef.current;
    setTextReady(false);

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
      if (layer) {
        layer.style.setProperty('--total-scale-factor', String(cssViewport.scale * page.userUnit));
        textTask = new pdfjsLib.TextLayer({
          textContentSource: page.streamTextContent(),
          container: layer,
          viewport: cssViewport,
        });
        void textTask
          .render()
          .then(() => {
            if (!cancelled) setTextReady(true);
          })
          .catch(() => undefined);
      }
      await renderTask.promise;
    };

    renderPage().catch(() => undefined);
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textTask?.cancel();
      layer?.replaceChildren();
    };
  }, [pdfDoc, pageNum, scale, shouldRender]);

  // Highlight matching source text; ONLY auto-scroll ONCE per explicit locateNonce increment!
  useEffect(() => {
    const layer = layerRef.current;
    if (!source || !layer || !textReady || !shouldRender || !layer.offsetWidth) {
      setSourceRects([]);
      return;
    }
    const rects = findPdfSource(layer, source);
    setSourceRects(rects);
    onLocate(rects.length > 0);
    if (rects.length && locateNonce > 0 && lastScrolledNonceRef.current !== locateNonce) {
      lastScrolledNonceRef.current = locateNonce;
      const scroll = layer.closest<HTMLElement>('[data-pdf-scroll]');
      if (scroll) {
        const a = layer.getBoundingClientRect();
        const b = scroll.getBoundingClientRect();
        const y = a.top + rects[0][1] * a.height;
        if (y < b.top || y > b.bottom - 32) {
          scroll.scrollTop += y - b.top - b.height * 0.25;
        }
      }
    }
  }, [source, textReady, shouldRender, scale, onLocate, pane, locateNonce]);

  const finishSnip = (rect: { x: number; y: number; w: number; h: number }) => {
    const srcCanvas = canvasRef.current;
    if (!srcCanvas || rect.w < 0.015 || rect.h < 0.015) return;
    const sx = Math.floor(rect.x * srcCanvas.width);
    const sy = Math.floor(rect.y * srcCanvas.height);
    const sw = Math.max(4, Math.floor(rect.w * srcCanvas.width));
    const sh = Math.max(4, Math.floor(rect.h * srcCanvas.height));
    const out = document.createElement('canvas');
    out.width = sw;
    out.height = sh;
    const octx = out.getContext('2d');
    if (!octx) return;
    octx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    out.toBlob((blob) => {
      if (blob) onSnipCapture(pageNum, blob);
    }, 'image/png');
  };

  const overlay = (
    rects: PdfRect[],
    style: string,
    key: string,
    extraAttrs?: Record<string, string>
  ) =>
    rects.map(([x, y, w, h], i) => (
      <span
        key={`${key}-${i}`}
        className={`absolute ${style}`}
        style={{
          left: `${x * 100}%`,
          top: `${y * 100}%`,
          width: `${w * 100}%`,
          height: `${h * 100}%`,
        }}
        {...extraAttrs}
      />
    ));

  const hitTestMark = (clientX: number, clientY: number): PdfMark | null => {
    const box = pageBoxRef.current;
    if (!box || marks.length === 0) return null;
    const rect = box.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    const padX = 4 / rect.width;
    const padY = 4 / rect.height;
    let best: { mark: PdfMark; area: number } | null = null;
    for (const m of marks) {
      for (const [rx, ry, rw, rh] of m.rects) {
        if (nx >= rx - padX && nx <= rx + rw + padX && ny >= ry - padY && ny <= ry + rh + padY) {
          const area = rw * rh;
          if (!best || area < best.area) {
            best = { mark: m, area };
          }
        }
      }
    }
    return best ? best.mark : null;
  };

  const estW = pageSize?.width ?? Math.floor(defaultSize.width * scale);
  const estH = pageSize?.height ?? Math.floor(defaultSize.height * scale);

  return (
    <div
      id={`pf-pdf-page-${pageNum}`}
      data-pdf-page={pageNum}
      className="mx-auto mb-5 scroll-mt-3 inline-flex flex-col items-center"
    >
      <div className="relative">
        <div
          ref={pageBoxRef}
          className={`relative overflow-hidden bg-white shadow-md ring-1 ring-black/10 ${
            hoveringMark && !snipMode ? 'cursor-pointer' : ''
          }`}
          style={{ minWidth: estW, minHeight: estH }}
          onPointerDown={(e) => {
            downPosRef.current = { x: e.clientX, y: e.clientY };
          }}
          onMouseMove={(e) => {
            if (snipMode || marks.length === 0) {
              if (hoveringMark) setHoveringMark(false);
              return;
            }
            const hit = hitTestMark(e.clientX, e.clientY);
            const next = Boolean(hit);
            if (next !== hoveringMark) setHoveringMark(next);
          }}
          onMouseLeave={() => {
            if (hoveringMark) setHoveringMark(false);
          }}
          onClick={(e) => {
            if (snipMode) return;
            const down = downPosRef.current;
            downPosRef.current = null;
            if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
            const hit = hitTestMark(e.clientX, e.clientY);
            if (hit) {
              e.stopPropagation();
              onClickMark(hit);
            } else {
              onClearInteraction();
            }
          }}
        >
          {shouldRender ? (
            <>
              <canvas ref={canvasRef} className="block" />
              <div aria-hidden="true" className="pointer-events-none absolute inset-0">
                {marks.map((mark) => {
                  const meta = getMarkColorMeta(mark.color);
                  const baseStyle =
                    mark.kind === 'underline'
                      ? meta.underlineClass
                      : mark.kind === 'comment'
                        ? meta.commentClass
                        : meta.highlightClass;
                  const activeRing = activeMarkId === mark.id ? ' ring-1 ring-slate-700/50' : '';
                  const lastRect = mark.rects[mark.rects.length - 1];
                  return (
                    <React.Fragment key={mark.id}>
                      {overlay(mark.rects, `${baseStyle}${activeRing}`, mark.id, {
                        'data-pdf-mark-id': mark.id,
                        'data-pdf-mark-color': mark.color || 'amber',
                      })}
                      {mark.note.trim().length > 0 && lastRect && (
                        <span
                          className={`absolute h-2 w-2 rounded-full ${meta.dotClass} ring-1 ring-white`}
                          style={{
                            left: `calc(${(lastRect[0] + lastRect[2]) * 100}% - 3px)`,
                            top: `calc(${lastRect[1] * 100}% - 3px)`,
                          }}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
                {overlay(sourceRects, 'bg-sky-300/30 mix-blend-multiply rounded-[2px]', 'source', {
                  'data-pdf-source-highlight': '1',
                })}
              </div>
              <div
                ref={layerRef}
                className={`textLayer pf-text-layer ${hoveringMark && !snipMode ? 'pf-mark-hover' : ''}`}
                data-pdf-text={pageNum}
              />
            {snipMode && (
              <div
                className="absolute inset-0 z-20 cursor-crosshair touch-none bg-teal-900/10"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.preventDefault();
                  const bounds = e.currentTarget.getBoundingClientRect();
                  const x = Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width));
                  const y = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
                  snipStartRef.current = { x, y };
                  setSnipRect({ x, y, w: 0, h: 0 });
                  e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  const st = snipStartRef.current;
                  if (!st) return;
                  const bounds = e.currentTarget.getBoundingClientRect();
                  const x2 = Math.max(0, Math.min(1, (e.clientX - bounds.left) / bounds.width));
                  const y2 = Math.max(0, Math.min(1, (e.clientY - bounds.top) / bounds.height));
                  setSnipRect({
                    x: Math.min(st.x, x2),
                    y: Math.min(st.y, y2),
                    w: Math.abs(x2 - st.x),
                    h: Math.abs(y2 - st.y),
                  });
                }}
                onPointerUp={(e) => {
                  if (!snipStartRef.current) return;
                  const finalRect = snipRect;
                  snipStartRef.current = null;
                  setSnipRect(null);
                  try {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  } catch {}
                  if (finalRect) finishSnip(finalRect);
                }}
                onPointerCancel={() => {
                  snipStartRef.current = null;
                  setSnipRect(null);
                }}
              >
                {snipRect && (
                  <div
                    className="pointer-events-none absolute border-2 border-dashed border-teal-600 bg-teal-400/20"
                    style={{
                      left: `${snipRect.x * 100}%`,
                      top: `${snipRect.y * 100}%`,
                      width: `${snipRect.w * 100}%`,
                      height: `${snipRect.h * 100}%`,
                    }}
                  />
                )}
              </div>
            )}
          </>
        ) : (
          <div
            className="flex items-center justify-center bg-slate-50 text-xs text-slate-400"
            style={{ width: estW, height: estH }}
          >
            第 {pageNum} 页
          </div>
        )}
        </div>
        {bubbleSpec && bubbleSpec.render(computeBubbleAnchor(bubbleSpec.rects, estW, estH))}
      </div>
      <div className="mt-1.5 text-[10px] font-medium text-slate-500">
        {pageNum} / {pdfDoc.numPages}
      </div>
    </div>
  );
};

interface PdfSyncViewProps {
  paperId: string;
  paperTitle?: string;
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
  marks: PdfMark[];
  onMarksChange: React.Dispatch<React.SetStateAction<PdfMark[]>>;
  focusedMark?: { id: string; nonce: number } | null;
  onPageChange: (page: number, fromScroll?: boolean) => void;
  onTranslate: (paragraphId: string, providerId?: string) => void;
  onUpdateParagraph: (
    paragraphId: string,
    payload: Partial<{ note: string; is_bookmarked: boolean }>
  ) => Promise<void>;
  onTriggerAiPage: () => void;
  prevPageLastBody?: Paragraph | null;
  nextPageFirstBody?: Paragraph | null;
  mergingPairKey?: string | null;
  onMergeCrossPage?: (first: Paragraph, second: Paragraph) => void;
  notesMode?: boolean;
  externalNoteInsert?: { id: number; markdown: string } | null;
  onConsumeExternalNoteInsert?: () => void;
  onNoteDirty: (dirty: boolean) => void;
  onAskCopilot?: (quote: CopilotQuote) => void;
}

export const PdfSyncView: React.FC<PdfSyncViewProps> = ({
  paperId,
  paperTitle,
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
  marks,
  onMarksChange,
  focusedMark,
  onPageChange,
  onTranslate,
  onUpdateParagraph,
  onTriggerAiPage,
  prevPageLastBody = null,
  nextPageFirstBody = null,
  mergingPairKey = null,
  onMergeCrossPage,
  notesMode = false,
  externalNoteInsert,
  onConsumeExternalNoteInsert,
  onNoteDirty,
  onAskCopilot,
}) => {
  const layoutRootRef = useRef<HTMLDivElement>(null);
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
  const insertSeqRef = useRef<number>(0);
  const highlightStampRef = useRef<number>(0);
  const [linkedParaId, setLinkedParaId] = useState<string | null>(null);

  // Resizable layout state (persisted)
  const [pdfPct2Col, setPdfPct2Col] = useState<number>(() => loadNumber(LS_2COL_KEY, 56, 28, 76));
  const [cols3, setCols3] = useState<[number, number, number]>(() => load3Col());
  const [notesStacked, setNotesStacked] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_NOTES_LAYOUT_KEY) === 'stacked';
    } catch {
      return false;
    }
  });
  const [stackedTopPct, setStackedTopPct] = useState<number>(56);
  const [showTransInNotes, setShowTransInNotes] = useState<boolean>(true);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [defaultSize, setDefaultSize] = useState<{ width: number; height: number }>({
    width: 612,
    height: 792,
  });
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [pdfError, setPdfError] = useState('');
  const [scale, setScale] = useState(1.2);
  const [mobilePane, setMobilePane] = useState<'pdf' | 'bilingual' | 'notes'>('pdf');
  const marksByPage = useMemo(() => {
    const grouped = new Map<number, PdfMark[]>();
    for (const mark of marks) {
      const page = grouped.get(mark.page) ?? [];
      page.push(mark);
      grouped.set(mark.page, page);
    }
    return grouped;
  }, [marks]);
  const [selection, setSelection] = useState<{ page: number; quote: string; rects: PdfRect[] } | null>(null);
  const [activeMarkId, setActiveMarkId] = useState<string | null>(null);
  const [activeColor, setActiveColor] = useState<PdfMarkColor>(() => loadMarkColor());
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const lastFocusedMarkNonceRef = useRef<number>(0);
  const [citation, setCitation] = useState<{ page: number; text: string }>();
  const [noteInsertCmd, setNoteInsertCmd] = useState<NoteInsertCommand | null>(null);
  const [snipMode, setSnipMode] = useState(false);
  const [snipBusy, setSnipBusy] = useState(false);
  const [markError, setMarkError] = useState('');
  const [markBusy, setMarkBusy] = useState(false);
  const [selectedSource, setSelectedSource] = useState<{ page: number; text: string }>();
  const [locateNonce, setLocateNonce] = useState(0);
  const [foundSource, setFoundSource] = useState<boolean>();

  // Persist layout changes
  useEffect(() => {
    try { localStorage.setItem(LS_2COL_KEY, String(pdfPct2Col)); } catch {}
  }, [pdfPct2Col]);
  useEffect(() => {
    try { localStorage.setItem(LS_3COL_KEY, JSON.stringify(cols3)); } catch {}
  }, [cols3]);
  useEffect(() => {
    try { localStorage.setItem(LS_NOTES_LAYOUT_KEY, notesStacked ? 'stacked' : 'row'); } catch {}
  }, [notesStacked]);
  useEffect(() => {
    try { localStorage.setItem(LS_MARK_COLOR_KEY, activeColor); } catch {}
  }, [activeColor]);

  // Track narrow viewport so only ONE floating bubble instance is ever mounted
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = () => setIsNarrowViewport(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Escape exits snip mode, selection bubble, or active mark bubble
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (snipMode) setSnipMode(false);
      else if (activeMarkId) setActiveMarkId(null);
      else if (selection) {
        setSelection(null);
        window.getSelection()?.removeAllRanges();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [snipMode, activeMarkId, selection]);

  useEffect(() => {
    if (!notesMode) {
      setSnipMode(false);
      setMobilePane((pane) => (pane === 'notes' ? 'pdf' : pane));
    }
  }, [notesMode]);

  useEffect(() => {
    if (!externalNoteInsert || !notesMode) return;
    setNoteInsertCmd({
      id: ++insertSeqRef.current,
      type: 'markdown',
      page: currentPageRef.current,
      text: externalNoteInsert.markdown,
    });
    setMobilePane('notes');
    onConsumeExternalNoteInsert?.();
  }, [externalNoteInsert, notesMode, onConsumeExternalNoteInsert]);

  // Focus & open floating bubble when jumping to a PDF mark from sidebar index or search
  useEffect(() => {
    if (!focusedMark || focusedMark.nonce === lastFocusedMarkNonceRef.current) return;
    const target = marks.find((m) => m.id === focusedMark.id);
    if (!target) return;
    lastFocusedMarkNonceRef.current = focusedMark.nonce;
    setSelection(null);
    setActiveMarkId(target.id);
    setMobilePane('pdf');
    ignoreObserverUntilRef.current = Date.now() + 600;
    const raf = requestAnimationFrame(() => {
      const scroll = containerRef.current;
      const pageEl = scroll?.querySelector<HTMLElement>(`#pf-pdf-page-${target.page}`);
      if (scroll && pageEl) {
        const yFrac = target.rects[0]?.[1] ?? 0;
        const pageRect = pageEl.getBoundingClientRect();
        const scrollRect = scroll.getBoundingClientRect();
        const targetTop = pageRect.top + yFrac * pageRect.height - scrollRect.top;
        scroll.scrollTo({
          top: Math.max(0, scroll.scrollTop + targetTop - scrollRect.height * 0.28),
          behavior: 'smooth',
        });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [focusedMark, marks]);

  const emitDirectQuote = (page: number, text: string) => {
    setCitation({ page, text });
    if (notesMode) {
      setNoteInsertCmd({ id: ++insertSeqRef.current, type: 'quote', page, text });
    }
    setMobilePane('notes');
  };

  const handleSnipCapture = async (pageNum: number, blob: Blob) => {
    setSnipMode(false);
    setSnipBusy(true);
    setMarkError('');
    try {
      const res = await api.uploadNoteImage(paperId, blob, `page_${pageNum}_snip.png`);
      setNoteInsertCmd({
        id: ++insertSeqRef.current,
        type: 'image',
        page: pageNum,
        src: res.url,
        alt: `第 ${pageNum} 页截图`,
      });
      setMobilePane('notes');
    } catch (err) {
      setMarkError(err instanceof Error ? err.message : '截图上传失败');
    } finally {
      setSnipBusy(false);
    }
  };

  useEffect(() => {
    const check = () => {
      if (snipMode) return;
      const sel = window.getSelection();
      if (!sel?.rangeCount || sel.isCollapsed || !sel.toString().trim()) return;
      const range = sel.getRangeAt(0);
      const element = (node: Node) => (node instanceof Element ? node : node.parentElement);
      const start = element(range.startContainer);
      const end = element(range.endContainer);
      const layer = start?.closest<HTMLElement>('[data-pdf-text]');
      if (layer && containerRef.current?.contains(layer) && end && layer.contains(end)) {
        const rects = rangeRects(range, layer);
        if (rects.length) {
          const selText = sel.toString().trim().slice(0, 8000);
          const selPage = Number(layer.dataset.pdfText);
          setActiveMarkId(null);
          setSelectedSource(undefined);
          setSelection({
            page: selPage,
            quote: selText,
            rects: rects.slice(0, 160),
          });
          // Bidirectional sync: PDF selection -> lightweight highlight & scroll paired translation
          if (selPage === currentPageRef.current && paragraphs.length > 0) {
            const matchedId = findMatchingParagraphId(paragraphs, selText);
            if (matchedId) {
              highlightStampRef.current = Date.now();
              setLinkedParaId(matchedId);
              requestAnimationFrame(() => {
                const targetEl = rightPaneRef.current?.querySelector<HTMLElement>(
                  `[data-paragraph-id="${matchedId}"]`
                );
                if (targetEl) {
                  targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
              });
            }
          }
        }
        return;
      }
      const translated = start?.closest<HTMLElement>('[data-pdf-translation]');
      if (translated && end && translated.contains(end) && rightPaneRef.current?.contains(translated)) {
        const p = paragraphs.find((item) => item.id === translated.dataset.pdfTranslation);
        if (p && (selectedSource?.page !== p.page || selectedSource.text !== p.source_text)) {
          highlightStampRef.current = Date.now();
          setLinkedParaId(null);
          setFoundSource(undefined);
          setSelectedSource({ page: p.page, text: p.source_text });
          setLocateNonce((n) => n + 1);
        }
      }
    };
    document.addEventListener('selectionchange', check);
    document.addEventListener('mouseup', check);
    return () => {
      document.removeEventListener('selectionchange', check);
      document.removeEventListener('mouseup', check);
    };
  }, [paragraphs, selectedSource, snipMode]);

  // Dismiss lightweight bidirectional highlights after a single click interaction
  useEffect(() => {
    if (!selectedSource && !linkedParaId) return;
    const onClickDismiss = () => {
      if (Date.now() - highlightStampRef.current < 280) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
      setSelectedSource(undefined);
      setLinkedParaId(null);
    };
    document.addEventListener('click', onClickDismiss);
    return () => document.removeEventListener('click', onClickDismiss);
  }, [selectedSource, linkedParaId]);

  async function createMarkFromSelection(
    kind: PdfMark['kind'],
    color: PdfMarkColor,
    note = ''
  ) {
    if (!selection || markBusy) return;
    setMarkBusy(true);
    setMarkError('');
    try {
      const live = window.getSelection();
      let activeSel = selection;
      if (live?.rangeCount && !live.isCollapsed && live.toString().trim()) {
        const range = live.getRangeAt(0);
        const el = (n: Node) => (n instanceof Element ? n : n.parentElement);
        const layer = el(range.startContainer)?.closest<HTMLElement>('[data-pdf-text]');
        if (layer && containerRef.current?.contains(layer) && layer.contains(el(range.endContainer))) {
          const rects = rangeRects(range, layer);
          if (rects.length) {
            activeSel = {
              page: Number(layer.dataset.pdfText),
              quote: live.toString().trim().slice(0, 8000),
              rects: rects.slice(0, 160),
            };
          }
        }
      }
      const mark = await api.createPdfMark(paperId, { ...activeSel, kind, color, note });
      onMarksChange((prev) => [...prev, mark]);
      setSelection(null);
      window.getSelection()?.removeAllRanges();
      // If user created a comment with text, keep its bubble closed? Or keep pure highlight sleek
      if (kind === 'comment') {
        setActiveMarkId(mark.id);
      } else {
        setActiveMarkId(null);
      }
    } catch (err) {
      setMarkError(err instanceof Error ? err.message : '无法保存标记');
    } finally {
      setMarkBusy(false);
    }
  }

  async function patchMark(
    id: string,
    patch: Partial<Pick<PdfMark, 'kind' | 'color' | 'note'>>
  ) {
    if (markBusy) return;
    setMarkBusy(true);
    setMarkError('');
    try {
      const updated = await api.updatePdfMark(paperId, id, patch);
      onMarksChange((prev) =>
        prev.map((m) =>
          m.id === id
            ? {
                ...m,
                kind: updated.kind ?? patch.kind ?? m.kind,
                color: updated.color ?? patch.color ?? m.color,
                note: updated.note ?? patch.note ?? m.note,
              }
            : m
        )
      );
    } catch (err) {
      setMarkError(err instanceof Error ? err.message : '无法更新标记');
    } finally {
      setMarkBusy(false);
    }
  }

  async function removeMark(id: string) {
    if (markBusy) return;
    setMarkBusy(true);
    try {
      await api.deletePdfMark(paperId, id);
      onMarksChange((prev) => prev.filter((m) => m.id !== id));
      setActiveMarkId((prev) => (prev === id ? null : prev));
      setMarkError('');
    } catch {
      setMarkError('无法删除标记');
    } finally {
      setMarkBusy(false);
    }
  }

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
                const fit = Math.max(0.35, Math.min(1.85, (availW - 40) / baseVp.width));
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
      if (activeTask) void activeTask.destroy().catch(() => undefined);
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
      if (root.clientHeight === 0 || root.clientWidth === 0) return;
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
    const availW = Math.max(120, containerRef.current.clientWidth - 36);
    setScale(Number(Math.max(0.35, Math.min(2.6, availW / baseVp.width)).toFixed(2)));
  };

  const totalPages = pdfDoc?.numPages || pageCount || 1;

  // Dynamic column resize handlers
  const handleResize2Col = (deltaPx: number) => {
    const w = layoutRootRef.current?.clientWidth || 1000;
    const deltaPct = (deltaPx / w) * 100;
    setPdfPct2Col((p) => Math.max(28, Math.min(76, Number((p + deltaPct).toFixed(2)))));
  };

  const handleResize3ColAB = (deltaPx: number) => {
    const w = layoutRootRef.current?.clientWidth || 1200;
    const deltaPct = (deltaPx / w) * 100;
    setCols3(([a, b, c]) => {
      const nextA = Math.max(18, Math.min(a + b - 16, a + deltaPct));
      const nextB = a + b - nextA;
      return [nextA, nextB, c];
    });
  };

  const handleResize3ColBC = (deltaPx: number) => {
    const w = layoutRootRef.current?.clientWidth || 1200;
    const deltaPct = (deltaPx / w) * 100;
    setCols3(([a, b, c]) => {
      const nextB = Math.max(16, Math.min(b + c - 18, b + deltaPct));
      const nextC = b + c - nextB;
      return [a, nextB, nextC];
    });
  };

  const handleResizeStacked = (deltaPx: number) => {
    const h = layoutRootRef.current?.clientHeight || 800;
    const deltaPct = (deltaPx / h) * 100;
    setStackedTopPct((p) => Math.max(25, Math.min(78, Number((p + deltaPct).toFixed(2)))));
  };

  // Compute desktop inline flex-basis percentages cleanly (never forces CSS grid auto-rows!)
  const pdfPaneStyle: React.CSSProperties = !notesMode
    ? { ['--pf-pane-basis' as string]: `${pdfPct2Col}%` }
    : notesStacked
      ? { ['--pf-pane-basis' as string]: showTransInNotes ? `${pdfPct2Col}%` : '100%' }
      : {
          ['--pf-pane-basis' as string]: showTransInNotes
            ? `${cols3[0]}%`
            : `${(cols3[0] / (cols3[0] + cols3[2])) * 100}%`,
        };

  const transPaneStyle: React.CSSProperties = !notesMode
    ? { ['--pf-pane-basis' as string]: `${100 - pdfPct2Col}%` }
    : notesStacked
      ? { ['--pf-pane-basis' as string]: `${100 - pdfPct2Col}%` }
      : { ['--pf-pane-basis' as string]: `${cols3[1]}%` };

  const notePaneStyle: React.CSSProperties = notesStacked
    ? { height: `${100 - stackedTopPct}%` }
    : {
        ['--pf-pane-basis' as string]: showTransInNotes
          ? `${cols3[2]}%`
          : `${(cols3[2] / (cols3[0] + cols3[2])) * 100}%`,
      };

  const activeMark = useMemo(
    () => (activeMarkId ? marks.find((m) => m.id === activeMarkId) || null : null),
    [activeMarkId, marks]
  );

  const renderAnnotationBubble = (
    anchorPos: ReturnType<typeof computeBubbleAnchor> | null,
    dockedBottom: boolean
  ) => {
    if (activeMark) {
      return (
        <PdfAnnotationBubble
          mode="mark"
          mark={activeMark}
          activeColor={activeColor}
          onChangeActiveColor={setActiveColor}
          busy={markBusy}
          notesMode={notesMode}
          canAskCopilot={Boolean(onAskCopilot)}
          dockedBottom={dockedBottom}
          anchorPos={anchorPos}
          onCreateMark={(kind, color, note) => void createMarkFromSelection(kind, color, note)}
          onUpdateMark={(id, patch) => void patchMark(id, patch)}
          onDeleteMark={(id) => void removeMark(id)}
          onQuoteToNote={(pg, text) => {
            emitDirectQuote(pg, text);
            setActiveMarkId(null);
          }}
          onAskCopilot={(pg, text) => {
            onAskCopilot?.({ text, page: pg, sourceKind: 'pdf', paperTitle });
            setActiveMarkId(null);
          }}
          onClose={() => setActiveMarkId(null)}
        />
      );
    }
    if (selection) {
      return (
        <PdfAnnotationBubble
          mode="selection"
          selection={selection}
          activeColor={activeColor}
          onChangeActiveColor={setActiveColor}
          busy={markBusy}
          notesMode={notesMode}
          canAskCopilot={Boolean(onAskCopilot)}
          dockedBottom={dockedBottom}
          anchorPos={anchorPos}
          onCreateMark={(kind, color, note) => void createMarkFromSelection(kind, color, note)}
          onUpdateMark={(id, patch) => void patchMark(id, patch)}
          onDeleteMark={(id) => void removeMark(id)}
          onQuoteToNote={(pg, text) => {
            const live = window.getSelection();
            const liveText = live && !live.isCollapsed ? live.toString().trim() : '';
            emitDirectQuote(pg, (liveText || text).slice(0, 8000));
            setSelection(null);
            live?.removeAllRanges();
          }}
          onAskCopilot={(pg, text) => {
            const live = window.getSelection();
            const liveText = live && !live.isCollapsed ? live.toString().trim() : '';
            onAskCopilot?.({
              text: (liveText || text).slice(0, 8000),
              page: pg,
              sourceKind: 'pdf',
              paperTitle,
            });
            live?.removeAllRanges();
            setSelection(null);
          }}
          onClose={() => {
            setSelection(null);
            window.getSelection()?.removeAllRanges();
          }}
        />
      );
    }
    return null;
  };

  const pdfPaneEl = (
    <div
      style={pdfPaneStyle}
      className={`${
        mobilePane === 'pdf' ? 'flex' : 'hidden'
      } pf-resizable-pane relative h-full min-h-0 min-w-0 flex-1 flex-col border-r border-[var(--r-border)] bg-slate-200/70 lg:flex lg:flex-none`}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--r-border)] bg-[var(--r-paper)] px-3 py-1.5 text-xs">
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
          {notesMode && (
            <button
              type="button"
              aria-label="从文章截图"
              aria-pressed={snipMode}
              title="框选 PDF 区域并直接截图插入笔记"
              disabled={snipBusy || loadingPdf}
              onClick={() => setSnipMode((v) => !v)}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
                snipMode
                  ? 'bg-teal-600 text-white'
                  : 'text-teal-700 hover:bg-teal-50 disabled:opacity-40'
              }`}
            >
              {snipBusy ? <Loader2 size={13} className="animate-spin" /> : <Scissors size={13} />}
              <span className="hidden xl:inline">{snipMode ? '退出截图' : '截图'}</span>
            </button>
          )}
          <button
            type="button"
            aria-label="缩小 PDF"
            title="缩小 PDF"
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
            aria-label="放大 PDF"
            title="放大 PDF"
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

      {snipMode && (
        <div className="flex h-9 shrink-0 items-center justify-between border-b border-teal-200 bg-teal-50 px-3 text-xs text-teal-800">
          <span>在 PDF 页面上拖动框选区域，松开即自动截图并插入笔记（Esc 退出）</span>
          <button type="button" onClick={() => setSnipMode(false)} className="rounded px-1.5 py-0.5 font-medium hover:bg-teal-100">
            取消
          </button>
        </div>
      )}
      {markError && (
        <p role="alert" className="shrink-0 bg-[var(--r-paper)] px-2 py-1 text-xs text-rose-600">
          {markError}
        </p>
      )}
      <div
        ref={containerRef}
        data-pdf-scroll
        className="min-h-0 flex-1 overflow-auto p-4 text-center"
        onClick={() => {
          const sel = window.getSelection();
          if (sel && !sel.isCollapsed && sel.toString().trim()) return;
          setActiveMarkId(null);
          setSelection(null);
        }}
      >
        {loadingPdf ? (
          <div className="flex h-64 items-center justify-center gap-2 text-xs text-slate-600">
            <Loader2 className="h-4 w-4 animate-spin" />正在加载 PDF 原件...
          </div>
        ) : pdfError ? (
          <div className="p-6 text-xs text-rose-600">{pdfError}</div>
        ) : pdfDoc ? (
          <div className="flex min-w-max flex-col items-center">
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((pg) => {
              const pageBubbleSpec = !isNarrowViewport
                ? activeMark && activeMark.page === pg
                  ? {
                      mode: 'mark' as const,
                      rects: activeMark.rects,
                      render: (pos: ReturnType<typeof computeBubbleAnchor>) =>
                        renderAnnotationBubble(pos, false),
                    }
                  : selection && selection.page === pg
                    ? {
                        mode: 'selection' as const,
                        rects: selection.rects,
                        render: (pos: ReturnType<typeof computeBubbleAnchor>) =>
                          renderAnnotationBubble(pos, false),
                      }
                    : null
                : null;

              return (
                <PdfPageCanvas
                  key={pg}
                  pdfDoc={pdfDoc}
                  pageNum={pg}
                  scale={scale}
                  shouldRender={Math.abs(pg - currentPage) <= 3}
                  defaultSize={defaultSize}
                  marks={marksByPage.get(pg) ?? []}
                  activeMarkId={activeMarkId}
                  onClickMark={(m) => {
                    setSelection(null);
                    setActiveMarkId(m.id);
                  }}
                  onClearInteraction={() => {
                    setActiveMarkId(null);
                    setSelection(null);
                  }}
                  bubbleSpec={pageBubbleSpec}
                  source={selectedSource?.page === pg ? selectedSource.text : undefined}
                  locateNonce={locateNonce}
                  onLocate={setFoundSource}
                  pane={mobilePane}
                  snipMode={snipMode}
                  onSnipCapture={(p, b) => void handleSnipCapture(p, b)}
                />
              );
            })}
          </div>
        ) : null}
      </div>
      {isNarrowViewport && (activeMark || selection) && renderAnnotationBubble(null, true)}
    </div>
  );

  const currFirstBody = useMemo(() => findFirstBodyParagraph(paragraphs), [paragraphs]);
  const currLastBody = useMemo(() => findLastBodyParagraph(paragraphs), [paragraphs]);
  const topBreakDetected = Boolean(
    currentPage > 1 && prevPageLastBody && currFirstBody && looksLikeCrossPageBreak(prevPageLastBody, currFirstBody)
  );
  const bottomBreakDetected = Boolean(
    currentPage < pageCount && currLastBody && nextPageFirstBody && looksLikeCrossPageBreak(currLastBody, nextPageFirstBody)
  );
  const topPairKey = prevPageLastBody && currFirstBody ? `${prevPageLastBody.id}:${currFirstBody.id}` : '';
  const bottomPairKey = currLastBody && nextPageFirstBody ? `${currLastBody.id}:${nextPageFirstBody.id}` : '';

  const transPaneEl = (
    <div
      ref={rightPaneRef}
      style={transPaneStyle}
      className={`${
        mobilePane === 'bilingual' ? 'flex' : 'hidden'
      } pf-resizable-pane h-full min-h-0 w-full min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--r-paper)] p-4 ${
        notesMode && !showTransInNotes ? 'lg:hidden' : 'lg:flex lg:flex-none'
      } safe-bottom`}
    >
      <div className="mb-3 flex shrink-0 items-center justify-between text-xs text-[var(--r-muted)]">
        <span className="font-medium">第 {currentPage} 页 · AI 拆分译文</span>
        <span>{paragraphs.length} 段</span>
      </div>
      {selectedSource?.page === currentPage && foundSource === false && (
        <p className="mb-2 text-xs text-[var(--r-muted)]">未在本页找到唯一对应的 PDF 原文</p>
      )}

      {currentPage > 1 && prevPageLastBody && currFirstBody && onMergeCrossPage && (
        topBreakDetected ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/80 bg-amber-50/90 px-3 py-2 text-xs text-amber-900">
            <span className="inline-flex items-center gap-1.5">
              <Link2 className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              疑似承接第 {currentPage - 1} 页未完段落
            </span>
            <button
              type="button"
              disabled={Boolean(mergingPairKey)}
              onClick={() => onMergeCrossPage(prevPageLastBody, currFirstBody)}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {mergingPairKey === topPairKey ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  合并重译中...
                </>
              ) : (
                '合并到上页并重译'
              )}
            </button>
          </div>
        ) : (
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              disabled={Boolean(mergingPairKey)}
              onClick={() => onMergeCrossPage(prevPageLastBody, currFirstBody)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--r-muted)] hover:bg-black/5 hover:text-[var(--r-accent)] disabled:opacity-50"
              title="将本页首段手动合并到上一页末段并重译"
            >
              {mergingPairKey === topPairKey ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Link2 className="h-3 w-3" />
              )}
              ↳ 手动与第 {currentPage - 1} 页末段合并
            </button>
          </div>
        )
      )}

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
              <div key={p.id}>
                <ParagraphCard
                  paperId={paperId}
                  paperTitle={paperTitle}
                  paragraph={p}
                  prefs={prefs}
                  providers={providers}
                  activeProviderId={activeProviderId}
                  translating={st?.loading}
                  streamingText={st?.text}
                  error={st?.error}
                  searchQuery={searchQuery}
                  highlighted={highlightedParaId === p.id}
                  softHighlighted={linkedParaId === p.id}
                  onTranslate={onTranslate}
                  onUpdateParagraph={onUpdateParagraph}
                  locateTranslation
                  onAskCopilot={onAskCopilot}
                />
                {p.translated_text && (
                  <div className="flex flex-wrap items-center gap-3 px-3 pb-1 text-xs text-[var(--r-accent)]">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 hover:underline"
                      onClick={() => {
                        highlightStampRef.current = Date.now();
                        setLinkedParaId(null);
                        setFoundSource(undefined);
                        setSelectedSource({ page: p.page, text: p.source_text });
                        setLocateNonce((n) => n + 1);
                        setMobilePane('pdf');
                      }}
                    >
                      <LocateFixed size={13} />定位原文
                    </button>
                    {notesMode && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 hover:underline"
                        onClick={() => emitDirectQuote(p.page, p.translated_text)}
                      >
                        <Quote size={13} />引用译文
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {currentPage < pageCount && currLastBody && nextPageFirstBody && onMergeCrossPage && (
        bottomBreakDetected ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/80 bg-amber-50/90 px-3 py-2 text-xs text-amber-900">
            <span className="inline-flex items-center gap-1.5">
              <Link2 className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              末段疑似跨页延续到第 {currentPage + 1} 页
            </span>
            <button
              type="button"
              disabled={Boolean(mergingPairKey)}
              onClick={() => onMergeCrossPage(currLastBody, nextPageFirstBody)}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {mergingPairKey === bottomPairKey ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  合并重译中...
                </>
              ) : (
                '合并下页首段并重译'
              )}
            </button>
          </div>
        ) : (
          <div className="mt-2 flex justify-end">
            <button
              type="button"
              disabled={Boolean(mergingPairKey)}
              onClick={() => onMergeCrossPage(currLastBody, nextPageFirstBody)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--r-muted)] hover:bg-black/5 hover:text-[var(--r-accent)] disabled:opacity-50"
              title="将下一页首段手动合并到本页末段并重译"
            >
              {mergingPairKey === bottomPairKey ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Link2 className="h-3 w-3" />
              )}
              ↳ 手动合并第 {currentPage + 1} 页首段
            </button>
          </div>
        )
      )}
    </div>
  );

  const notePaneEl = notesMode ? (
    <div
      style={notePaneStyle}
      className={`${
        mobilePane === 'notes' ? 'flex' : 'hidden'
      } pf-resizable-pane h-full min-h-0 min-w-0 flex-1 flex-col border-l border-[var(--r-border)] lg:flex ${
        notesStacked ? 'w-full border-l-0 border-t' : 'lg:flex-none'
      }`}
    >
      <Suspense fallback={<p role="status" className="p-3 text-xs">正在加载笔记…</p>}>
        <StudyNoteEditor
          key={paperId}
          paperId={paperId}
          paperTitle={paperTitle}
          citation={citation}
          insertCommand={noteInsertCmd}
          onDirty={onNoteDirty}
        />
      </Suspense>
    </div>
  ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Mobile pane switcher */}
      <div className="flex shrink-0 border-b border-[var(--r-border)] bg-[var(--r-paper)] lg:hidden">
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
        {notesMode && (
          <button
            type="button"
            onClick={() => setMobilePane('notes')}
            className={`flex-1 py-2 text-xs ${
              mobilePane === 'notes'
                ? 'border-b-2 border-[var(--r-accent)] text-[var(--r-accent)]'
                : ''
            }`}
          >
            笔记
          </button>
        )}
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

      {/* Desktop Notes Layout Controls */}
      {notesMode && (
        <div className="hidden shrink-0 items-center justify-between gap-2 border-b border-[var(--r-border)] bg-[var(--r-paper)] px-3 py-1 text-[11px] text-[var(--r-muted)] lg:flex">
          <div className="flex items-center gap-1.5">
            <span>布局：</span>
            <button
              type="button"
              onClick={() => setNotesStacked(false)}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                !notesStacked ? 'bg-teal-600 text-white' : 'bg-black/[0.05] hover:bg-black/[0.09]'
              }`}
            >
              <Columns3 size={12} />横向三栏
            </button>
            <button
              type="button"
              onClick={() => setNotesStacked(true)}
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 ${
                notesStacked ? 'bg-teal-600 text-white' : 'bg-black/[0.05] hover:bg-black/[0.09]'
              }`}
            >
              <Rows2 size={12} />上下分屏
            </button>
            <button
              type="button"
              onClick={() => setShowTransInNotes((v) => !v)}
              className="ml-1 inline-flex items-center gap-1 rounded bg-black/[0.05] px-2 py-0.5 hover:bg-black/[0.09]"
            >
              {showTransInNotes ? <EyeOff size={12} /> : <Eye size={12} />}
              {showTransInNotes ? '隐藏译文栏' : '显示译文栏'}
            </button>
          </div>
          {!notesStacked && showTransInNotes && (
            <div className="flex items-center gap-1">
              <span>比例：</span>
              <button type="button" onClick={() => setCols3([34, 32, 34])} className="rounded bg-black/[0.05] px-2 py-0.5 hover:bg-black/[0.09]">均衡</button>
              <button type="button" onClick={() => setCols3([48, 24, 28])} className="rounded bg-black/[0.05] px-2 py-0.5 hover:bg-black/[0.09]">PDF 优先</button>
              <button type="button" onClick={() => setCols3([32, 22, 46])} className="rounded bg-black/[0.05] px-2 py-0.5 hover:bg-black/[0.09]">笔记优先</button>
            </div>
          )}
        </div>
      )}

      {/* Main Flex Container (NO buggy CSS Grid auto-rows!) */}
      <div
        ref={layoutRootRef}
        className={`flex min-h-0 flex-1 overflow-hidden ${
          notesMode && notesStacked ? 'lg:flex-col' : 'flex-row'
        }`}
      >
        {notesMode && notesStacked ? (
          <>
            <div
              style={{ height: `${stackedTopPct}%` }}
              className="flex min-h-0 w-full flex-row overflow-hidden"
            >
              {pdfPaneEl}
              {showTransInNotes && (
                <>
                  <SplitHandle
                    orientation="vertical"
                    className="hidden lg:block"
                    onResize={handleResize2Col}
                    onReset={() => setPdfPct2Col(56)}
                  />
                  {transPaneEl}
                </>
              )}
            </div>
            <SplitHandle
              orientation="horizontal"
              className="hidden lg:block"
              onResize={handleResizeStacked}
              onReset={() => setStackedTopPct(56)}
            />
            {notePaneEl}
          </>
        ) : (
          <>
            {pdfPaneEl}
            {(!notesMode || showTransInNotes) && (
              <>
                <SplitHandle
                  orientation="vertical"
                  className="hidden lg:block"
                  onResize={notesMode ? handleResize3ColAB : handleResize2Col}
                  onReset={() => (notesMode ? setCols3([38, 28, 34]) : setPdfPct2Col(56))}
                />
                {transPaneEl}
              </>
            )}
            {notesMode && (
              <>
                <SplitHandle
                  orientation="vertical"
                  className="hidden lg:block"
                  onResize={showTransInNotes ? handleResize3ColBC : handleResize3ColAB}
                  onReset={() => setCols3([38, 28, 34])}
                />
                {notePaneEl}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
};
