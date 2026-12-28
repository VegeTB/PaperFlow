import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpCircle,
  BookText,
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Compass,
  Download,
  NotebookPen,
  Layers,
  Link2,
  Loader2,
  PanelLeft,
  PlayCircle,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Square,
  Star,
  X,
} from 'lucide-react';
import { api, streamSSE, type PdfMark } from '../../api/client';
import {
  DEFAULT_READER_PREFS,
  type PageSummary,
  type Paper,
  type Paragraph,
  type Provider,
  type ReaderPreferences,
  type SearchMatch,
  type SearchScope,
  type TranslationJob,
} from '../../types';
import { ReaderToolbar } from './ReaderToolbar';
import { SplitAlignedView } from './SplitAlignedView';
import { FlowBilingualView } from './FlowBilingualView';
import { PdfSyncView } from './PdfSyncView';
import { ReaderSidebar, type SidebarTab } from './ReaderSidebar';
import { SplitHandle } from '../SplitHandle';
import { renderHighlightedText } from './highlightText';
import type { CopilotContext, CopilotQuote } from '../CopilotDialog';
import {
  findCrossPageCandidates,
  findFirstBodyParagraph,
  findLastBodyParagraph,
  looksLikeCrossPageBreak,
} from '../../utils/crossPage';

const PREFS_KEY = 'paperflow_reader_prefs_v2';

function loadPrefs(): ReaderPreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_READER_PREFS;
    return { ...DEFAULT_READER_PREFS, ...JSON.parse(raw), viewMode: 'pdf_sync' };
  } catch {
    return DEFAULT_READER_PREFS;
  }
}

interface ReaderViewProps {
  paper: Paper;
  providers: Provider[];
  copilotOpen: boolean;
  copilotStreaming: boolean;
  onBack: () => void;
  onOpenSettings: (tab?: 'providers' | 'glossary' | 'server') => void;
  onOpenGuide?: () => void;
  onOpenUpdate?: () => void;
  updateBadge?: string;
  onOpenCopilot: (context: CopilotContext) => void;
  onToggleCopilot: (context: CopilotContext) => void;
  onSyncCopilotContext: (context: CopilotContext) => void;
  onAskCopilotQuote: (quote: CopilotQuote, context?: CopilotContext) => void;
  externalNoteInsert?: { id: number; paperId: string; markdown: string } | null;
  onConsumeExternalNoteInsert?: () => void;
}

const FIELD_BADGES: Record<SearchMatch['field'], { label: string; cls: string }> = {
  source: { label: '原文', cls: 'bg-blue-100 text-blue-700' },
  translation: { label: '译文', cls: 'bg-emerald-100 text-emerald-700' },
  note: { label: '批注', cls: 'bg-amber-100 text-amber-800' },
  raw: { label: '未拆分原文', cls: 'bg-slate-200 text-slate-700' },
  pdf_mark: { label: 'PDF 批注', cls: 'bg-violet-100 text-violet-700' },
};

export const ReaderView: React.FC<ReaderViewProps> = ({
  paper: initialPaper,
  providers,
  copilotOpen,
  copilotStreaming,
  onBack,
  onOpenSettings,
  onOpenGuide,
  onOpenUpdate,
  updateBadge,
  onToggleCopilot,
  onSyncCopilotContext,
  onAskCopilotQuote,
  externalNoteInsert,
  onConsumeExternalNoteInsert,
}) => {
  const [paper, setPaper] = useState<Paper>(initialPaper);
  const [pagesSummary, setPagesSummary] = useState<PageSummary[]>([]);
  const [allParagraphs, setAllParagraphs] = useState<Paragraph[]>([]);
  const [pdfMarks, setPdfMarks] = useState<PdfMark[]>([]);
  const [focusedMark, setFocusedMark] = useState<{ id: string; nonce: number } | null>(null);
  const focusMarkSeqRef = useRef(0);
  const [loadingDoc, setLoadingDoc] = useState(true);

  const [currentPage, setCurrentPage] = useState<number>(initialPaper.last_page || 1);
  const currentPageRef = useRef<number>(currentPage);
  currentPageRef.current = currentPage;
  const [pageJumpNonce, setPageJumpNonce] = useState(0);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const ignoreObserverUntilRef = useRef<number>(0);
  const saveLastPageTimerRef = useRef<number | null>(null);
  const didInitialScrollRef = useRef<boolean>(false);
  const prevViewModeRef = useRef<ReaderPreferences['viewMode'] | null>(null);
  const [mergingPairKey, setMergingPairKey] = useState<string | null>(null);
  const [fixingAllCrossPage, setFixingAllCrossPage] = useState(false);
  const [readerTipDismissed, setReaderTipDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('paperflow_reader_tip_dismissed_v1') === '1';
    } catch {
      return false;
    }
  });

  const [prefs, setPrefs] = useState<ReaderPreferences>(loadPrefs);
  const [notesMode, setNotesMode] = useState(false);
  const [noteDirty, setNoteDirty] = useState(false);
  const noteReturnView = useRef<ReaderPreferences['viewMode']>('pdf_sync');
  const [selectedSnippet, setSelectedSnippet] = useState<CopilotQuote | null>(null);
  const [showStylePanel, setShowStylePanel] = useState(false);

  // Lazy raw text preview cache per page (fetched on user click only)
  const [rawPreviews, setRawPreviews] = useState<Record<number, string>>({});
  const [openRawPages, setOpenRawPages] = useState<Record<number, boolean>>({});
  const [loadingRawPages, setLoadingRawPages] = useState<Record<number, boolean>>({});

  // Sidebar drawer (Outline | Thumbnails | Notes)
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('outline');
  const [readerSidebarW, setReaderSidebarW] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('paperflow_layout_reader_sidebar_w'));
      if (Number.isFinite(v) && v >= 220 && v <= 440) return v;
    } catch {}
    return 288;
  });

  useEffect(() => {
    try { localStorage.setItem('paperflow_layout_reader_sidebar_w', String(readerSidebarW)); } catch {}
  }, [readerSidebarW]);

  // In-paper search state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScope, setSearchScope] = useState<SearchScope>('all');
  const [searchResults, setSearchResults] = useState<SearchMatch[]>([]);
  const [searchTotal, setSearchTotal] = useState(0);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchIdx, setSearchIdx] = useState(0);
  const [showSearchDropdown, setShowSearchDropdown] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Highlight flash for jumped paragraph
  const [highlightedParaId, setHighlightedParaId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  // Batch pages modal
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [batchStart, setBatchStart] = useState(1);
  const [batchEnd, setBatchEnd] = useState(Math.min(3, initialPaper.page_count || 1));

  // Active AI provider
  const defaultProvider = providers.find((p) => p.is_default) || providers[0];
  const [activeProviderId, setActiveProviderId] = useState<string | undefined>(defaultProvider?.id);

  // Streaming AI page split/translate state (strictly user-triggered!)
  const [aiRunning, setAiRunning] = useState(false);
  const [aiStatusMsg, setAiStatusMsg] = useState('');
  const [aiError, setAiError] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  // Persistent server-side background full-paper job
  const [bgJob, setBgJob] = useState<TranslationJob | null>(null);
  const prevCompletedRef = useRef<number>(0);

  // Per-paragraph manual retranslate state
  const [paraStates, setParaStates] = useState<
    Record<string, { loading: boolean; text: string; error?: string }>
  >({});

  useEffect(() => {
    if (!activeProviderId && defaultProvider?.id) setActiveProviderId(defaultProvider.id);
    else if (
      activeProviderId &&
      providers.length > 0 &&
      !providers.some((p) => p.id === activeProviderId)
    ) {
      setActiveProviderId(defaultProvider?.id);
    }
  }, [providers, activeProviderId, defaultProvider?.id]);

  const updatePrefs = useCallback((patch: Partial<ReaderPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const refreshSummariesAndParagraphs = useCallback(async () => {
    const [summaries, paras] = await Promise.all([
      api.getPages(initialPaper.id),
      api.getParagraphs(initialPaper.id),
    ]);
    setPagesSummary(summaries);
    setAllParagraphs(paras);
  }, [initialPaper.id]);

  const scheduleSaveLastPage = useCallback(
    (pageNum: number) => {
      if (saveLastPageTimerRef.current) window.clearTimeout(saveLastPageTimerRef.current);
      saveLastPageTimerRef.current = window.setTimeout(() => {
        void api.updatePaper(initialPaper.id, { last_page: pageNum }).catch(() => undefined);
      }, 650);
    },
    [initialPaper.id]
  );

  // Initial load: all pages summary + all paragraphs (zero AI calls!)
  useEffect(() => {
    didInitialScrollRef.current = false;
    setLoadingDoc(true);
    void api.updatePaper(initialPaper.id, { mark_opened: true }).then(setPaper).catch(() => undefined);
    void api.listPdfMarks(initialPaper.id).then(setPdfMarks).catch(() => setPdfMarks([]));
    void refreshSummariesAndParagraphs().finally(() => setLoadingDoc(false));
    void api
      .getLatestJob(initialPaper.id)
      .then((res) => {
        setBgJob(res.job);
        prevCompletedRef.current = res.job?.completed_pages || 0;
      })
      .catch(() => undefined);

    return () => {
      if (saveLastPageTimerRef.current) window.clearTimeout(saveLastPageTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, [initialPaper.id, refreshSummariesAndParagraphs]);

  // Restore scroll position to paper.last_page once document finishes loading
  useEffect(() => {
    if (loadingDoc || didInitialScrollRef.current) return;
    if (prefs.viewMode === 'pdf_sync') {
      didInitialScrollRef.current = true;
      return;
    }
    const targetPage = Math.max(1, initialPaper.last_page || 1);
    didInitialScrollRef.current = true;
    if (targetPage <= 1) return;

    ignoreObserverUntilRef.current = Date.now() + 500;
    requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      const el = container?.querySelector<HTMLElement>(`#pf-page-${targetPage}`);
      if (container && el) {
        const delta = el.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTo({ top: Math.max(0, container.scrollTop + delta - 12), behavior: 'auto' });
      }
    });
  }, [loadingDoc, initialPaper.last_page, prefs.viewMode]);

  // Poll persistent server-side background job while running (keeps scroll position intact)
  useEffect(() => {
    if (!bgJob || bgJob.status !== 'running') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await api.getLatestJob(paper.id);
        const j = res.job;
        setBgJob(j);
        if (!j) return;
        if (j.completed_pages > prevCompletedRef.current || j.status !== 'running') {
          prevCompletedRef.current = j.completed_pages;
          void refreshSummariesAndParagraphs();
        }
      } catch {
        // ignore transient network blip
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [bgJob?.id, bgJob?.status, paper.id, refreshSummariesAndParagraphs]);

  // Group paragraphs by page
  const paragraphsByPage = useMemo(() => {
    const map = new Map<number, Paragraph[]>();
    for (const p of allParagraphs) {
      const arr = map.get(p.page);
      if (arr) arr.push(p);
      else map.set(p.page, [p]);
    }
    return map;
  }, [allParagraphs]);

  const totalAnnotationsCount = useMemo(
    () =>
      pdfMarks.length +
      allParagraphs.filter((p) => (p.note || '').trim().length > 0 || p.is_bookmarked).length,
    [pdfMarks.length, allParagraphs]
  );

  const crossPageCandidates = useMemo(
    () => findCrossPageCandidates(paragraphsByPage),
    [paragraphsByPage]
  );

  const summaryMap = useMemo(() => {
    const map = new Map<number, PageSummary>();
    for (const s of pagesSummary) map.set(s.page, s);
    return map;
  }, [pagesSummary]);

  const totalPages = Math.max(1, paper.page_count || pagesSummary.length || 1);

  // Keep docked Copilot context synchronized with the active paper and page
  useEffect(() => {
    onSyncCopilotContext({
      label: `${paper.title} · 第 ${currentPage} 页`,
      paperId: paper.id,
      paperTitle: paper.title,
      page: currentPage,
      totalPages,
    });
  }, [paper.id, paper.title, currentPage, totalPages, onSyncCopilotContext]);

  // Capture text selection inside Split/Flow reading panes so user can send it directly to Copilot
  useEffect(() => {
    if (prefs.viewMode === 'pdf_sync') {
      setSelectedSnippet(null);
      return;
    }
    const onSelChange = () => {
      const sel = window.getSelection();
      const raw = sel?.toString().trim() || '';
      if (!sel?.rangeCount || sel.isCollapsed || raw.length < 2) {
        setSelectedSnippet(null);
        return;
      }
      const root = scrollContainerRef.current;
      const node = sel.getRangeAt(0).startContainer;
      const el = node instanceof Element ? node : node.parentElement;
      if (!root || !el || !root.contains(el)) {
        setSelectedSnippet(null);
        return;
      }
      const paraEl = el.closest<HTMLElement>('[data-paragraph-id]');
      const sectionEl = el.closest<HTMLElement>('[data-page-section]');
      const pg = Number(sectionEl?.dataset.pageSection) || currentPageRef.current;
      if (paraEl || sectionEl) {
        setSelectedSnippet({
          text: raw.slice(0, 8000),
          page: pg,
          sourceKind: 'paragraph',
          paperTitle: paper.title,
        });
      }
    };
    document.addEventListener('selectionchange', onSelChange);
    return () => document.removeEventListener('selectionchange', onSelChange);
  }, [prefs.viewMode, paper.title]);

  // Track currentPage smoothly during infinite scroll via monotonic reading anchor line
  useEffect(() => {
    if (loadingDoc || prefs.viewMode === 'pdf_sync') return;
    const root = scrollContainerRef.current;
    if (!root) return;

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
      const nodes = root.querySelectorAll<HTMLElement>('[data-page-section]');
      let bestPage = 1;
      for (const node of nodes) {
        const pg = Number(node.dataset.pageSection);
        if (!pg) continue;
        if (node.getBoundingClientRect().top <= anchorY) {
          bestPage = pg;
        } else {
          break;
        }
      }
      if (bestPage > 0 && bestPage !== currentPageRef.current) {
        setCurrentPage(bestPage);
        scheduleSaveLastPage(bestPage);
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
  }, [loadingDoc, prefs.viewMode, totalPages, scheduleSaveLastPage]);

  // Preserve currentPage scroll position when switching back into split / flow mode
  useEffect(() => {
    const prevMode = prevViewModeRef.current;
    prevViewModeRef.current = prefs.viewMode;
    if (!prevMode || prevMode === prefs.viewMode || loadingDoc) return;
    if (prefs.viewMode === 'pdf_sync') return;
    const targetPage = currentPageRef.current;
    if (targetPage <= 1) return;
    ignoreObserverUntilRef.current = Date.now() + 500;
    requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      const el = container?.querySelector<HTMLElement>(`#pf-page-${targetPage}`);
      if (container && el) {
        const delta = el.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTo({ top: Math.max(0, container.scrollTop + delta - 10), behavior: 'auto' });
      }
    });
  }, [prefs.viewMode, loadingDoc]);

  const flashHighlight = useCallback((paraId: string | null) => {
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    setHighlightedParaId(paraId);
    if (paraId) {
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedParaId((cur) => (cur === paraId ? null : cur));
      }, 3600);
    }
  }, []);

  const handleMergeCrossPage = useCallback(
    async (firstPara: Paragraph, secondPara: Paragraph) => {
      const pairKey = `${firstPara.id}:${secondPara.id}`;
      if (mergingPairKey) return;
      setMergingPairKey(pairKey);
      setAiError('');
      try {
        const res = await api.mergeCrossPageParagraphs(paper.id, {
          firstParagraphId: firstPara.id,
          secondParagraphId: secondPara.id,
          providerId: activeProviderId,
          retranslate: providers.length > 0,
        });
        setAllParagraphs((prev) => {
          const filtered = prev
            .filter((p) => p.id !== res.deletedId)
            .map((p) => (p.id === res.merged.id ? res.merged : p));
          const p2 = secondPara.page;
          let idxCounter = 0;
          return filtered.map((p) => (p.page === p2 ? { ...p, idx: idxCounter++ } : p));
        });
        setPagesSummary((prev) =>
          prev.map((s) =>
            s.page === secondPara.page
              ? { ...s, paragraph_count: Math.max(0, s.paragraph_count - 1) }
              : s
          )
        );
        flashHighlight(res.merged.id);
        setAiStatusMsg(`已合并第 ${firstPara.page}-${secondPara.page} 页跨页段落并更新译文`);
      } catch (err) {
        setAiError(err instanceof Error ? err.message : String(err));
      } finally {
        setMergingPairKey(null);
      }
    },
    [paper.id, activeProviderId, providers.length, mergingPairKey, flashHighlight]
  );

  const handleFixAllCrossPage = useCallback(async () => {
    if (fixingAllCrossPage || aiRunning || mergingPairKey || crossPageCandidates.length === 0) return;
    const count = crossPageCandidates.length;
    const ok = window.confirm(
      `检测到 ${count} 处跨页断段，是否仅对这 ${count} 处执行合并并重译？（不会重译整篇论文）`
    );
    if (!ok) return;
    setFixingAllCrossPage(true);
    setAiError('');
    try {
      const res = await api.fixAllCrossPageParagraphs(paper.id, {
        providerId: activeProviderId,
        retranslate: providers.length > 0,
      });
      await refreshSummariesAndParagraphs();
      if (res.failed > 0) {
        setAiStatusMsg(`已修复 ${res.fixed} 处跨页断段，${res.failed} 处失败`);
        setAiError(res.errors.join('；'));
      } else {
        setAiStatusMsg(`已修复 ${res.fixed} 处跨页断段`);
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingAllCrossPage(false);
    }
  }, [
    fixingAllCrossPage,
    aiRunning,
    mergingPairKey,
    crossPageCandidates.length,
    paper.id,
    activeProviderId,
    providers.length,
    refreshSummariesAndParagraphs,
  ]);

  const jumpToPage = useCallback(
    (pageNum: number, fromScroll = false) => {
      const clamped = Math.max(1, Math.min(totalPages, pageNum));
      setCurrentPage(clamped);
      scheduleSaveLastPage(clamped);
      if (fromScroll) return;

      flashHighlight(null);
      ignoreObserverUntilRef.current = Date.now() + 650;
      setPageJumpNonce((n) => n + 1);

      if (prefs.viewMode !== 'pdf_sync') {
        requestAnimationFrame(() => {
          const container = scrollContainerRef.current;
          const el = container?.querySelector<HTMLElement>(`#pf-page-${clamped}`);
          if (container && el) {
            const delta = el.getBoundingClientRect().top - container.getBoundingClientRect().top;
            container.scrollTo({
              top: Math.max(0, container.scrollTop + delta - 10),
              behavior: 'smooth',
            });
          }
        });
      }
    },
    [totalPages, scheduleSaveLastPage, prefs.viewMode, flashHighlight]
  );

  const jumpToParagraph = useCallback(
    (pageNum: number, paraId: string) => {
      const clamped = Math.max(1, Math.min(totalPages, pageNum));
      ignoreObserverUntilRef.current = Date.now() + 750;
      setCurrentPage(clamped);
      scheduleSaveLastPage(clamped);
      flashHighlight(paraId);

      if (window.innerWidth < 1024) {
        setSidebarOpen(false);
      }

      if (prefs.viewMode === 'pdf_sync') {
        setPageJumpNonce((n) => n + 1);
        return;
      }

      const tryScroll = () => {
        const container = scrollContainerRef.current;
        if (!container) return false;
        const target = container.querySelector<HTMLElement>(
          `[data-paragraph-id="${CSS.escape(paraId)}"]`
        );
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return true;
        }
        const pageEl = container.querySelector<HTMLElement>(`#pf-page-${clamped}`);
        if (pageEl) {
          const delta = pageEl.getBoundingClientRect().top - container.getBoundingClientRect().top;
          container.scrollTo({
            top: Math.max(0, container.scrollTop + delta - 10),
            behavior: 'smooth',
          });
        }
        return false;
      };

      requestAnimationFrame(() => {
        if (!tryScroll()) {
          window.setTimeout(tryScroll, 80);
        }
      });
    },
    [totalPages, scheduleSaveLastPage, prefs.viewMode, flashHighlight]
  );

  // Ctrl+F / Cmd+F opens in-paper search bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 30);
      } else if (e.key === 'Escape' && searchOpen) {
        setSearchOpen(false);
        setShowSearchDropdown(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen]);

  // Debounced server-side paper search
  useEffect(() => {
    const q = searchQuery.trim();
    if (!searchOpen || !q) {
      setSearchResults([]);
      setSearchTotal(0);
      setSearchIdx(0);
      setSearchLoading(false);
      return;
    }

    let cancelled = false;
    setSearchLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchPaper(paper.id, q, searchScope);
        if (cancelled) return;
        setSearchResults(res.matches);
        setSearchTotal(res.total);
        setSearchIdx(0);
        setShowSearchDropdown(true);
      } catch {
        if (!cancelled) {
          setSearchResults([]);
          setSearchTotal(0);
        }
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [paper.id, searchQuery, searchScope, searchOpen]);

  const jumpToPdfMark = useCallback(
    (mark: { id: string; page: number }) => {
      if (prefs.viewMode !== 'pdf_sync') {
        updatePrefs({ viewMode: 'pdf_sync' });
      }
      jumpToPage(mark.page);
      setFocusedMark({ id: mark.id, nonce: ++focusMarkSeqRef.current });
      if (window.innerWidth < 1024) setSidebarOpen(false);
    },
    [prefs.viewMode, updatePrefs, jumpToPage]
  );

  const jumpToSearchMatch = useCallback(
    (match: SearchMatch, idx: number) => {
      setSearchIdx(idx);
      setShowSearchDropdown(false);
      if (match.field === 'pdf_mark' && match.mark_id) {
        jumpToPdfMark({ id: match.mark_id, page: match.page });
      } else if (match.paragraph_id) {
        jumpToParagraph(match.page, match.paragraph_id);
      } else {
        jumpToPage(match.page);
      }
    },
    [jumpToPdfMark, jumpToParagraph, jumpToPage]
  );

  const stepSearchMatch = (dir: 1 | -1) => {
    if (searchResults.length === 0) return;
    const nextIdx = (searchIdx + dir + searchResults.length) % searchResults.length;
    jumpToSearchMatch(searchResults[nextIdx], nextIdx);
  };

  const toggleRawPreview = async (pg: number) => {
    const willOpen = !openRawPages[pg];
    setOpenRawPages((prev) => ({ ...prev, [pg]: willOpen }));
    if (willOpen && rawPreviews[pg] === undefined) {
      setLoadingRawPages((prev) => ({ ...prev, [pg]: true }));
      try {
        const detail = await api.getPageDetail(paper.id, pg);
        setRawPreviews((prev) => ({ ...prev, [pg]: detail.raw_text || '' }));
      } catch {
        setRawPreviews((prev) => ({ ...prev, [pg]: '加载原始文本失败' }));
      } finally {
        setLoadingRawPages((prev) => ({ ...prev, [pg]: false }));
      }
    }
  };

  const handleStartBackgroundFullJob = async () => {
    if (providers.length === 0) {
      onOpenSettings('providers');
      return;
    }
    const maxP = Math.max(1, paper.page_count || pagesSummary.length || 1);
    const doneCount = pagesSummary.filter((s) => s.ai_processed > 0).length;
    const remaining = Math.max(0, maxP - doneCount);

    let skipExisting = true;
    if (remaining === 0) {
      if (!confirm(`本篇 ${maxP} 页均已完成 AI 拆分翻译。是否全部重新后台翻译一遍？`)) return;
      skipExisting = false;
    } else if (
      !confirm(
        `将在服务器后台自动拆分并 1:1 翻译剩余 ${remaining} 页（退出当前页面或关闭网页仍会继续，随时可手动终止）。确定开始？`
      )
    ) {
      return;
    }

    setAiError('');
    try {
      const res = await api.startFullTranslateJob(paper.id, {
        providerId: activeProviderId,
        mode: 'split_and_translate',
        skipExisting,
        skipReferences: prefs.skipReferences,
      });
      setBgJob(res.job);
      prevCompletedRef.current = res.job?.completed_pages || 0;
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancelBackgroundJob = async () => {
    try {
      const res = await api.cancelPaperJob(paper.id);
      setBgJob(res.job);
      void refreshSummariesAndParagraphs();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    }
  };

  const stopAi = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setAiRunning(false);
    setAiStatusMsg('已停止');
    void refreshSummariesAndParagraphs();
  };

  const replacePageParagraphsInState = useCallback((pageNum: number, nextPageParas: Paragraph[]) => {
    setAllParagraphs((prev) => {
      const others = prev.filter((p) => p.page !== pageNum);
      return [...others, ...nextPageParas].sort((a, b) =>
        a.page !== b.page ? a.page - b.page : a.idx - b.idx
      );
    });
    setPagesSummary((prev) =>
      prev.map((s) =>
        s.page === pageNum
          ? {
              ...s,
              ai_processed: 1,
              paragraph_count: nextPageParas.length,
              translated_count: nextPageParas.filter((p) => (p.translated_text || '').trim()).length,
            }
          : s
      )
    );
  }, []);

  const runAiOnSinglePage = async (
    pageNum: number,
    mode: 'split_and_translate' | 'split_only',
    signal: AbortSignal
  ): Promise<boolean> => {
    const incoming: Paragraph[] = [];
    let ok = true;
    await streamSSE(
      `/api/papers/${encodeURIComponent(paper.id)}/pages/${pageNum}/ai-split-translate`,
      {
        providerId: activeProviderId,
        mode,
        skipReferences: prefs.skipReferences,
      },
      (ev) => {
        if (ev.type === 'status') {
          setAiStatusMsg(`第 ${pageNum} 页：${ev.message || '处理中...'}`);
        } else if (ev.type === 'paragraph' && ev.paragraph) {
          incoming.push(ev.paragraph);
          replacePageParagraphsInState(pageNum, [...incoming]);
          setAiStatusMsg(`第 ${pageNum} 页：已生成 ${ev.paragraph.idx + 1} 段（1:1 对齐）`);
        } else if (ev.type === 'error') {
          ok = false;
          setAiError(`第 ${pageNum} 页失败：${ev.error || '未知错误'}`);
          void refreshSummariesAndParagraphs();
        } else if (ev.type === 'done') {
          setAiStatusMsg(`第 ${pageNum} 页完成（共 ${ev.count || 0} 段）`);
        }
      },
      signal
    );
    await refreshSummariesAndParagraphs();
    return ok;
  };

  const handleAiSplitPage = async (
    mode: 'split_and_translate' | 'split_only',
    targetPage?: number
  ) => {
    if (providers.length === 0) {
      onOpenSettings('providers');
      return;
    }
    const pg = targetPage ?? currentPageRef.current;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setAiRunning(true);
    setAiError('');
    setAiStatusMsg(`准备处理第 ${pg} 页...`);

    try {
      await runAiOnSinglePage(pg, mode, ctrl.signal);
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setAiError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setAiRunning(false);
      }
    }
  };

  const handleBatchPages = async (e: React.FormEvent) => {
    e.preventDefault();
    if (providers.length === 0) {
      setShowBatchModal(false);
      onOpenSettings('providers');
      return;
    }
    const start = Math.max(1, Math.min(totalPages, batchStart));
    const end = Math.max(start, Math.min(totalPages, batchEnd));
    setShowBatchModal(false);

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setAiRunning(true);
    setAiError('');

    try {
      for (let pg = start; pg <= end; pg++) {
        if (ctrl.signal.aborted) break;
        jumpToPage(pg);
        setAiStatusMsg(`批量处理 ${pg} / ${end}...`);
        const ok = await runAiOnSinglePage(pg, 'split_and_translate', ctrl.signal);
        if (!ok) break;
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setAiError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setAiRunning(false);
      }
    }
  };

  const handleTranslateOne = async (paragraphId: string, providerId?: string) => {
    if (providers.length === 0) {
      onOpenSettings('providers');
      return;
    }
    setParaStates((prev) => ({ ...prev, [paragraphId]: { loading: true, text: '' } }));
    let acc = '';
    try {
      await streamSSE(
        '/api/translate/paragraph',
        { paperId: paper.id, paragraphId, providerId: providerId || activeProviderId },
        (ev) => {
          if (ev.type === 'delta' && ev.delta) {
            acc += ev.delta;
            setParaStates((prev) => ({ ...prev, [paragraphId]: { loading: true, text: acc } }));
          } else if (ev.type === 'done') {
            const finalText = ev.text || acc;
            setAllParagraphs((prev) =>
              prev.map((p) =>
                p.id === paragraphId
                  ? {
                      ...p,
                      translated_text: finalText,
                      model: ev.model || p.model,
                      provider_id: ev.providerId || p.provider_id,
                    }
                  : p
              )
            );
            setParaStates((prev) => {
              const n = { ...prev };
              delete n[paragraphId];
              return n;
            });
          } else if (ev.type === 'error') {
            setParaStates((prev) => ({
              ...prev,
              [paragraphId]: { loading: false, text: acc, error: ev.error || '翻译失败' },
            }));
          }
        }
      );
    } catch (err) {
      setParaStates((prev) => ({
        ...prev,
        [paragraphId]: {
          loading: false,
          text: acc,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  };

  const handleUpdateParagraph = async (
    paragraphId: string,
    payload: Partial<{ note: string; is_bookmarked: boolean }>
  ) => {
    const updated = await api.updateParagraph(paper.id, paragraphId, payload);
    setAllParagraphs((prev) => prev.map((p) => (p.id === paragraphId ? updated : p)));
  };

  const currentParas = paragraphsByPage.get(currentPage) || [];
  const currentSummary = summaryMap.get(currentPage);
  const isCurrentAiProcessed = Boolean(
    (currentSummary && currentSummary.ai_processed > 0) || currentParas.length > 0
  );

  const activeSearchHighlight = searchOpen ? searchQuery.trim() : '';

  const themeClass =
    prefs.theme === 'sepia'
      ? 'reader-theme-sepia'
      : prefs.theme === 'dark'
        ? 'reader-theme-dark'
        : 'reader-theme-light';

  useEffect(() => {
    if (!noteDirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [noteDirty]);

  const canLeaveNote = () => !noteDirty || window.confirm('笔记尚未保存。放弃本次修改？');
  const switchView = (viewMode: ReaderPreferences['viewMode']) => {
    if (!canLeaveNote()) return;
    setNoteDirty(false);
    setNotesMode(false);
    updatePrefs({ viewMode });
  };
  const toggleNotes = () => {
    if (notesMode) {
      if (!canLeaveNote()) return;
      setNoteDirty(false);
      setNotesMode(false);
      return;
    }
    noteReturnView.current = 'pdf_sync';
    updatePrefs({ viewMode: 'pdf_sync' });
    setSidebarOpen(false);
    setNotesMode(true);
  };

  useEffect(() => {
    if (!externalNoteInsert || externalNoteInsert.paperId !== paper.id) return;
    if (!notesMode) {
      noteReturnView.current = prefs.viewMode;
      updatePrefs({ viewMode: 'pdf_sync' });
      setSidebarOpen(false);
      setNotesMode(true);
    }
  }, [externalNoteInsert, paper.id, notesMode, prefs.viewMode, updatePrefs]);

  return (
    <div className={`${themeClass} flex h-full w-full flex-col bg-[var(--r-bg)] text-[var(--r-text)]`}>
      {/* Top Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--r-border)] bg-[var(--r-paper)] px-3 py-2.5 safe-top">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (!canLeaveNote()) return;
              stopAi();
              onBack();
            }}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[var(--r-border)] bg-black/[0.02] px-2.5 py-1.5 text-xs font-semibold transition hover:bg-black/5"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden sm:inline">文献库</span>
          </button>

          <button
            type="button"
            aria-label="目录与批注索引"
            onClick={() => setSidebarOpen((v) => !v)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition ${
              sidebarOpen
                ? 'border-blue-300 bg-blue-50 text-blue-700'
                : 'border-[var(--r-border)] bg-black/[0.02] text-[var(--r-text)] hover:bg-black/5'
            }`}
            title="展开/收起 大纲·缩略图·批注"
          >
            <PanelLeft className="h-4 w-4" />
            <span className="hidden md:inline">目录</span>
            {totalAnnotationsCount > 0 && (
              <span className="rounded-full bg-blue-600/10 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
                {totalAnnotationsCount}
              </span>
            )}
          </button>

          <div className="h-4 w-px bg-[var(--r-border)]" />
          <h1 className="truncate text-xs font-semibold sm:text-sm">{paper.title}</h1>
          <button
            type="button"
            onClick={async () => {
              const u = await api.updatePaper(paper.id, { is_starred: !paper.is_starred });
              setPaper(u);
            }}
            className="hidden shrink-0 rounded p-1 hover:bg-black/5 sm:inline-flex"
          >
            <Star
              className={`h-4 w-4 ${
                paper.is_starred ? 'fill-amber-400 text-amber-400' : 'text-[var(--r-muted)]'
              }`}
            />
          </button>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {updateBadge && onOpenUpdate && (
            <button
              type="button"
              onClick={onOpenUpdate}
              title={`发现新版本 v${updateBadge}，点击查看更新说明并热更新`}
              className="relative inline-flex items-center gap-1.5 rounded-xl border border-blue-400/90 bg-gradient-to-r from-blue-50 via-indigo-50 to-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 shadow-2xs ring-2 ring-blue-500/15 transition hover:from-blue-100 hover:to-indigo-100"
            >
              <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-500 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-blue-600" />
              </span>
              <ArrowUpCircle className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">新版本 v{updateBadge}</span>
              <span className="sm:hidden">v{updateBadge}</span>
            </button>
          )}
          <button
            type="button"
            title={copilotOpen ? '收起 Copilot' : '打开 Copilot'}
            aria-label="打开 Copilot"
            aria-pressed={copilotOpen}
            onClick={() =>
              onToggleCopilot({
                label: `${paper.title} · 第 ${currentPage} 页`,
                paperId: paper.id,
                paperTitle: paper.title,
                page: currentPage,
                totalPages,
              })
            }
            className={`relative inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              copilotOpen
                ? 'border-teal-600 bg-teal-600 text-white shadow-xs'
                : 'border-teal-200/90 bg-teal-50/90 text-teal-800 hover:bg-teal-100'
            }`}
          >
            <Bot size={15} />
            <span className="hidden md:inline">Copilot</span>
            {copilotStreaming && !copilotOpen && (
              <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" title="回复生成中" />
            )}
          </button>
          <button
            type="button"
            title="整理笔记"
            aria-label="整理笔记"
            aria-pressed={notesMode}
            onClick={toggleNotes}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              notesMode
                ? 'border-teal-400 bg-teal-100 text-teal-900 shadow-2xs'
                : 'border-[var(--r-border)] bg-black/[0.02] text-[var(--r-text)] hover:border-teal-300 hover:bg-teal-50/60'
            }`}
          >
            <NotebookPen size={15} />
            <span className="hidden sm:inline">整理笔记</span>
          </button>
          {/* In-paper search trigger */}
          <button
            type="button"
            onClick={() => {
              setSearchOpen((prev) => {
                const next = !prev;
                if (next) setTimeout(() => searchInputRef.current?.focus(), 30);
                return next;
              });
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              searchOpen
                ? 'border-amber-300 bg-amber-100 text-amber-900'
                : 'border-[var(--r-border)] bg-black/[0.02] text-[var(--r-text)] hover:bg-black/5'
            }`}
            title="检索本文内容或批注 (Ctrl+F)"
          >
            <Search className="h-4 w-4" />
            <span className="hidden lg:inline">检索</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenSettings('glossary')}
            className="hidden rounded-lg p-1.5 text-[var(--r-muted)] hover:bg-black/5 sm:inline-flex"
            title="术语表与提示词"
          >
            <BookText className="h-4 w-4" />
          </button>
          {onOpenGuide && (
            <button
              type="button"
              onClick={onOpenGuide}
              className="hidden rounded-lg p-1.5 text-[var(--r-muted)] hover:bg-black/5 sm:inline-flex"
              title="功能总览与使用指南"
            >
              <Compass className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void api.exportBilingualMarkdown(paper.id, paper.title)}
            className="hidden rounded-lg p-1.5 text-[var(--r-muted)] hover:bg-black/5 sm:inline-flex"
            title="导出双语 Markdown"
          >
            <Download className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => onOpenSettings('providers')}
            className="rounded-lg p-1.5 text-[var(--r-muted)] hover:bg-black/5"
            title="AI 接口设置"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* AI Manual Trigger + Page Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--r-border)] bg-[var(--r-paper)] px-3 py-2 text-xs">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={currentPage <= 1 || aiRunning}
            onClick={() => jumpToPage(currentPage - 1)}
            className="rounded-lg border border-[var(--r-border)] p-1 hover:bg-black/5 disabled:opacity-35"
            title="跳转到上一页顶部"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <select
            value={currentPage}
            disabled={aiRunning}
            onChange={(e) => jumpToPage(Number(e.target.value))}
            className="rounded-lg border border-[var(--r-border)] bg-transparent px-2 py-1 text-xs font-medium outline-none"
          >
            {Array.from({ length: totalPages }, (_, i) => i + 1).map((pg) => {
              const s = summaryMap.get(pg);
              const done = s && s.ai_processed > 0;
              return (
                <option key={pg} value={pg} className="text-slate-900">
                  第 {pg} / {totalPages} 页 {done ? '✓' : ''}
                </option>
              );
            })}
          </select>
          <button
            type="button"
            disabled={currentPage >= totalPages || aiRunning}
            onClick={() => jumpToPage(currentPage + 1)}
            className="rounded-lg border border-[var(--r-border)] p-1 hover:bg-black/5 disabled:opacity-35"
            title="跳转到下一页顶部"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
          <span className="hidden rounded-full bg-black/[0.04] px-2 py-0.5 text-[10px] font-medium text-[var(--r-muted)] sm:inline-flex">
            已译 {pagesSummary.filter((s) => s.ai_processed > 0).length}/{totalPages} 页
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {providers.length > 0 && (
            <select
              value={activeProviderId || ''}
              onChange={(e) => setActiveProviderId(e.target.value)}
              className="max-w-[140px] rounded-lg border border-[var(--r-border)] bg-transparent px-2 py-1 text-[11px] outline-none"
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id} className="text-slate-900">
                  {p.name}
                </option>
              ))}
            </select>
          )}

          {aiRunning ? (
            <button
              type="button"
              onClick={stopAi}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-rose-700"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span className="max-w-[160px] truncate">{aiStatusMsg || 'AI 处理中...'}</span>
              <Square className="h-2.5 w-2.5 fill-white" />
            </button>
          ) : bgJob?.status === 'running' ? (
            <button
              type="button"
              onClick={() => void handleCancelBackgroundJob()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-[11px] font-medium text-white hover:bg-rose-700"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>
                终止后台任务 ({bgJob.completed_pages}/{bgJob.total_pages})
              </span>
              <Square className="h-2.5 w-2.5 fill-white" />
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void handleAiSplitPage('split_and_translate', currentPage)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs shadow-blue-500/20 transition hover:from-blue-700 hover:to-indigo-700"
              >
                {isCurrentAiProcessed ? (
                  <RefreshCw className="h-3.5 w-3.5" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {isCurrentAiProcessed ? `重译第 ${currentPage} 页` : `AI 拆分第 ${currentPage} 页`}
              </button>
              <button
                type="button"
                onClick={() => void handleStartBackgroundFullJob()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-indigo-700"
                title="在服务器后台自动拆分翻译整篇文献，退出页面或关闭网页仍会继续，可随时手动终止"
              >
                <PlayCircle className="h-3.5 w-3.5" />
                后台整篇翻译
              </button>
              {crossPageCandidates.length > 0 && (
                <button
                  type="button"
                  disabled={fixingAllCrossPage || Boolean(mergingPairKey)}
                  onClick={() => void handleFixAllCrossPage()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/90 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 transition hover:bg-amber-100 disabled:opacity-50"
                  title="仅扫描并合并修复检测到的跨页断段并重译，不会重译整篇论文"
                >
                  {fixingAllCrossPage ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Link2 className="h-3.5 w-3.5" />
                  )}
                  {fixingAllCrossPage ? '修复跨页中...' : `修复跨页 (${crossPageCandidates.length})`}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleAiSplitPage('split_only', currentPage)}
                className="hidden rounded-xl border border-[var(--r-border)] px-3 py-2 text-xs font-medium transition hover:border-[var(--r-accent)] hover:text-[var(--r-accent)] sm:inline-flex"
              >
                仅拆分原文
              </button>
              <button
                type="button"
                onClick={() => {
                  setBatchStart(currentPage);
                  setBatchEnd(Math.min(totalPages, currentPage + 2));
                  setShowBatchModal(true);
                }}
                className="hidden items-center gap-1.5 rounded-xl border border-[var(--r-border)] px-3 py-2 text-xs font-medium transition hover:border-[var(--r-accent)] hover:text-[var(--r-accent)] md:inline-flex"
              >
                <Layers className="h-3.5 w-3.5" />
                选页
              </button>
            </>
          )}
        </div>
      </div>

      {/* Dismissible Reader Quick-Tip Strip */}
      {!readerTipDismissed && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--r-border)] bg-gradient-to-r from-blue-50/75 via-indigo-50/50 to-teal-50/50 px-3 py-1.5 text-[11px] text-slate-700">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-md bg-blue-600 px-1.5 py-0.5 text-[10px] font-bold text-white">指引</span>
            <span className="rounded-full border border-blue-200/80 bg-white/85 px-2.5 py-0.5 font-medium">
              选中 PDF → 气泡批注 & 联动译文
            </span>
            <span className="rounded-full border border-indigo-200/80 bg-white/85 px-2.5 py-0.5 font-medium">
              选中译文 → 轻底纹定位原文（点击取消）
            </span>
            <span className="rounded-full border border-teal-200/80 bg-white/85 px-2.5 py-0.5 font-medium">
              整理笔记 → 框选截图 & 导出 Word
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭阅读器提示"
            onClick={() => {
              setReaderTipDismissed(true);
              try {
                localStorage.setItem('paperflow_reader_tip_dismissed_v1', '1');
              } catch {}
            }}
            className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-white/70 hover:text-slate-600"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Expandable In-paper Search Bar */}
      {searchOpen && (
        <div className="relative z-30 border-b border-[var(--r-border)] bg-[var(--r-paper)] px-3 py-2 text-xs shadow-xs">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-2">
            <div className="relative flex min-w-[200px] flex-1 items-center">
              <Search className="absolute left-2.5 h-3.5 w-3.5 text-[var(--r-muted)]" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onFocus={() => {
                  if (searchResults.length > 0) setShowSearchDropdown(true);
                }}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    stepSearchMatch(e.shiftKey ? -1 : 1);
                  }
                }}
                placeholder="检索本文原文、译文、未拆分文本或批注..."
                className="w-full rounded-lg border border-[var(--r-border)] bg-[var(--r-bg)] py-1.5 pl-8 pr-8 text-xs outline-none focus:border-blue-500"
              />
              {searchLoading ? (
                <Loader2 className="absolute right-2.5 h-3.5 w-3.5 animate-spin text-blue-500" />
              ) : searchQuery ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchResults([]);
                    setSearchTotal(0);
                    setShowSearchDropdown(false);
                  }}
                  className="absolute right-2 text-[var(--r-muted)] hover:text-[var(--r-text)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            <div className="flex items-center rounded-lg bg-black/[0.05] p-0.5 text-[11px]">
              {(
                [
                  { id: 'all', label: '全部' },
                  { id: 'text', label: '原文/译文' },
                  { id: 'notes', label: '仅批注' },
                ] as const
              ).map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => setSearchScope(sc.id)}
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    searchScope === sc.id
                      ? 'bg-[var(--r-paper)] text-[var(--r-accent)] shadow-2xs'
                      : 'text-[var(--r-muted)]'
                  }`}
                >
                  {sc.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1">
              <span className="min-w-[48px] text-center text-[11px] text-[var(--r-muted)]">
                {searchQuery.trim()
                  ? searchResults.length > 0
                    ? `${searchIdx + 1} / ${searchTotal}`
                    : searchLoading
                      ? '...'
                      : '0 结果'
                  : ''}
              </span>
              <button
                type="button"
                disabled={searchResults.length === 0}
                onClick={() => stepSearchMatch(-1)}
                className="rounded border border-[var(--r-border)] p-1 hover:bg-black/5 disabled:opacity-35"
                title="上一个匹配"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={searchResults.length === 0}
                onClick={() => stepSearchMatch(1)}
                className="rounded border border-[var(--r-border)] p-1 hover:bg-black/5 disabled:opacity-35"
                title="下一个匹配"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              {searchResults.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowSearchDropdown((v) => !v)}
                  className="rounded border border-[var(--r-border)] px-2 py-1 text-[11px] hover:bg-black/5"
                >
                  {showSearchDropdown ? '收起列表' : '结果列表'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(false);
                  setShowSearchDropdown(false);
                }}
                className="rounded p-1 text-[var(--r-muted)] hover:bg-black/5"
                title="关闭检索"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {showSearchDropdown && searchResults.length > 0 && (
            <div className="mx-auto mt-2 max-h-64 max-w-5xl overflow-y-auto rounded-xl border border-[var(--r-border)] bg-[var(--r-paper)] p-1.5 shadow-lg">
              {searchResults.map((m, idx) => {
                const badge = FIELD_BADGES[m.field];
                const isActive = idx === searchIdx;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => jumpToSearchMatch(m, idx)}
                    className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition ${
                      isActive ? 'bg-blue-50 text-slate-900' : 'hover:bg-black/[0.04]'
                    }`}
                  >
                    <span className="mt-0.5 shrink-0 rounded bg-black/[0.07] px-1.5 py-0.5 font-mono text-[10px] text-[var(--r-muted)]">
                      P{m.page}
                    </span>
                    <span
                      className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${badge.cls}`}
                    >
                      {badge.label}
                    </span>
                    <span className="line-clamp-2 text-xs leading-relaxed text-[var(--r-text)]">
                      {renderHighlightedText(m.snippet, searchQuery)}
                    </span>
                  </button>
                );
              })}
              {searchTotal > searchResults.length && (
                <div className="px-3 py-1.5 text-center text-[10px] text-[var(--r-muted)]">
                  仅展示前 {searchResults.length} 条（共命中 {searchTotal} 条），请输入更具体的关键词缩小范围。
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Display Toolbar */}
      <ReaderToolbar
        prefs={prefs}
        showStylePanel={showStylePanel}
        onUpdatePrefs={updatePrefs}
        onToggleStylePanel={() => setShowStylePanel((v) => !v)}
        extraRight={
          aiStatusMsg && !aiRunning ? (
            <span className="text-[11px] text-[var(--r-muted)]">{aiStatusMsg}</span>
          ) : null
        }
      />

      {providers.length === 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            尚未配置 AI 模型接口，请先添加一个接口后再点击拆分翻译。
          </span>
          <button
            type="button"
            onClick={() => onOpenSettings('providers')}
            className="rounded-lg bg-amber-600 px-3 py-1 font-medium text-white"
          >
            立即配置
          </button>
        </div>
      )}

      {bgJob && bgJob.status === 'running' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50 px-4 py-2 text-xs text-indigo-900">
          <span className="inline-flex items-center gap-2">
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600" />
            <span>
              <strong>后台整篇翻译中</strong>：正在处理第 {bgJob.current_page} 页（已完成{' '}
              {bgJob.completed_pages}/{bgJob.total_pages} 页
              {bgJob.failed_pages > 0 ? `，失败 ${bgJob.failed_pages}` : ''}）· 退出页面或关闭网页仍会继续
            </span>
          </span>
          <button
            type="button"
            onClick={() => void handleCancelBackgroundJob()}
            className="rounded-lg bg-rose-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-rose-700"
          >
            终止任务
          </button>
        </div>
      )}

      {bgJob &&
        bgJob.status !== 'running' &&
        bgJob.status !== 'completed' &&
        bgJob.message &&
        !aiRunning && (
          <div className="flex items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-800">
            <span>上次后台任务：{bgJob.message}</span>
            <button
              type="button"
              onClick={() => setBgJob(null)}
              className="rounded p-0.5 hover:bg-amber-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

      {aiError && (
        <div className="flex items-center justify-between gap-2 border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs text-rose-700">
          <span className="break-all">{aiError}</span>
          <button
            type="button"
            onClick={() => setAiError('')}
            className="rounded p-1 hover:bg-rose-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Main Workspace: Sidebar + Content */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <ReaderSidebar
          open={sidebarOpen}
          activeTab={sidebarTab}
          paperId={paper.id}
          totalPages={totalPages}
          currentPage={currentPage}
          hasPdf={Boolean(paper.has_pdf)}
          pagesSummary={pagesSummary}
          allParagraphs={allParagraphs}
          pdfMarks={pdfMarks}
          onTabChange={setSidebarTab}
          onClose={() => setSidebarOpen(false)}
          onJumpToPage={(pg) => {
            jumpToPage(pg);
            if (window.innerWidth < 1024) setSidebarOpen(false);
          }}
          onJumpToParagraph={jumpToParagraph}
          onJumpToPdfMark={jumpToPdfMark}
          width={readerSidebarW}
        />
        {sidebarOpen && (
          <SplitHandle
            orientation="vertical"
            className="hidden lg:block"
            title="拖动调整目录侧栏宽度（双击恢复默认）"
            onResize={(dx) => setReaderSidebarW((w) => Math.max(220, Math.min(440, w + dx)))}
            onReset={() => setReaderSidebarW(288)}
          />
        )}

        {prefs.viewMode === 'pdf_sync' ? (
          <PdfSyncView
            paperId={paper.id}
            paperTitle={paper.title}
            pageCount={totalPages}
            currentPage={currentPage}
            paragraphs={currentParas}
            aiProcessed={isCurrentAiProcessed}
            prefs={prefs}
            providers={providers}
            activeProviderId={activeProviderId}
            paraStates={paraStates}
            searchQuery={activeSearchHighlight}
            highlightedParaId={highlightedParaId}
            pageJumpNonce={pageJumpNonce}
            marks={pdfMarks}
            onMarksChange={setPdfMarks}
            focusedMark={focusedMark}
            onPageChange={(pg, fromScroll) => jumpToPage(pg, fromScroll)}
            onTranslate={handleTranslateOne}
            onUpdateParagraph={handleUpdateParagraph}
            onTriggerAiPage={() => void handleAiSplitPage('split_and_translate', currentPage)}
            prevPageLastBody={findLastBodyParagraph(paragraphsByPage.get(currentPage - 1) || [])}
            nextPageFirstBody={findFirstBodyParagraph(paragraphsByPage.get(currentPage + 1) || [])}
            mergingPairKey={mergingPairKey}
            onMergeCrossPage={(first, second) => void handleMergeCrossPage(first, second)}
            notesMode={notesMode}
            externalNoteInsert={
              externalNoteInsert && externalNoteInsert.paperId === paper.id
                ? { id: externalNoteInsert.id, markdown: externalNoteInsert.markdown }
                : null
            }
            onConsumeExternalNoteInsert={onConsumeExternalNoteInsert}
            onNoteDirty={setNoteDirty}
            onAskCopilot={(q) =>
              onAskCopilotQuote(q, {
                label: `${paper.title} · 第 ${currentPage} 页`,
                paperId: paper.id,
                paperTitle: paper.title,
                page: currentPage,
                totalPages,
              })
            }
          />
        ) : (
          <div
            ref={scrollContainerRef}
            className="relative min-w-0 flex-1 overflow-y-auto px-3 py-5 sm:px-6 safe-bottom"
          >
            {loadingDoc ? (
              <div className="flex h-64 items-center justify-center gap-2 text-sm text-[var(--r-muted)]">
                <Loader2 className="h-5 w-5 animate-spin" />正在加载文献内容...
              </div>
            ) : (
              <div className="space-y-8">
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((pg) => {
                  const summary = summaryMap.get(pg);
                  const paras = paragraphsByPage.get(pg) || [];
                  const processed = Boolean((summary && summary.ai_processed > 0) || paras.length > 0);
                  const rawOpen = Boolean(openRawPages[pg]);
                  const rawText = rawPreviews[pg];
                  const rawLoading = Boolean(loadingRawPages[pg]);
                  const prevPageParas = pg > 1 ? paragraphsByPage.get(pg - 1) || [] : [];
                  const prevLastPara = findLastBodyParagraph(prevPageParas);
                  const currFirstPara = findFirstBodyParagraph(paras);
                  const showCrossPageMerge =
                    prevLastPara && currFirstPara && looksLikeCrossPageBreak(prevLastPara, currFirstPara);
                  const pairKey = showCrossPageMerge ? `${prevLastPara.id}:${currFirstPara.id}` : '';

                  return (
                    <section
                      key={pg}
                      id={`pf-page-${pg}`}
                      data-page-section={pg}
                      className="scroll-mt-3 space-y-3"
                    >
                      {showCrossPageMerge && prevLastPara && currFirstPara && (
                        <div
                          className={`mx-auto flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300/80 bg-amber-50/85 px-3.5 py-2 text-xs text-amber-900 ${
                            prefs.viewMode === 'split' ? 'max-w-6xl' : 'max-w-3xl'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Link2 className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                            检测到第 {pg - 1} 页与第 {pg} 页可能存在跨页断段，合并后可获得完整连贯译文
                          </span>
                          <button
                            type="button"
                            disabled={Boolean(mergingPairKey) || aiRunning}
                            onClick={() => void handleMergeCrossPage(prevLastPara, currFirstPara)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                          >
                            {mergingPairKey === pairKey ? (
                              <>
                                <Loader2 className="h-3 w-3 animate-spin" />
                                合并重译中...
                              </>
                            ) : (
                              '合并为完整段落并重译'
                            )}
                          </button>
                        </div>
                      )}
                      {/* Inline Page Divider Header */}
                      <div
                        className={`mx-auto flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--r-border)] bg-[var(--r-paper)]/90 px-3.5 py-2 text-xs shadow-2xs backdrop-blur-xs ${
                          prefs.viewMode === 'split' ? 'max-w-6xl' : 'max-w-3xl'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="rounded-md bg-blue-600/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-blue-600">
                            第 {pg} / {totalPages} 页
                          </span>
                          {processed ? (
                            <span className="text-[11px] text-emerald-600">
                              ✓ 已拆分 {paras.length} 段
                            </span>
                          ) : (
                            <span className="text-[11px] text-[var(--r-muted)]">尚未拆分翻译</span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={aiRunning}
                            onClick={() => void handleAiSplitPage('split_and_translate', pg)}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                          >
                            {processed ? (
                              <RefreshCw className="h-3 w-3" />
                            ) : (
                              <Sparkles className="h-3 w-3" />
                            )}
                            {processed ? '重译本页' : 'AI 拆分并翻译本页'}
                          </button>
                          <button
                            type="button"
                            disabled={aiRunning}
                            onClick={() => void handleAiSplitPage('split_only', pg)}
                            className="hidden rounded-lg border border-[var(--r-border)] px-2 py-1 text-[11px] font-medium hover:border-[var(--r-accent)] hover:text-[var(--r-accent)] disabled:opacity-50 sm:inline-flex"
                          >
                            仅拆分
                          </button>
                        </div>
                      </div>

                      {!processed && paras.length === 0 ? (
                        <div
                          className={`mx-auto space-y-3.5 rounded-2xl border border-dashed border-[var(--r-border)] bg-[var(--r-paper)] p-6 text-center shadow-2xs ${
                            prefs.viewMode === 'split' ? 'max-w-6xl' : 'max-w-3xl'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-center gap-1.5 text-[10px] font-medium text-[var(--r-muted)]">
                            <span className="rounded-full bg-black/[0.04] px-2 py-0.5">双栏真实阅读顺序</span>
                            <span className="rounded-full bg-black/[0.04] px-2 py-0.5">严格手动触发 · 零误耗</span>
                            <span className="rounded-full bg-black/[0.04] px-2 py-0.5">支持 AI 与免费翻译源</span>
                          </div>
                          <p className="text-xs leading-relaxed text-[var(--r-muted)]">
                            第 {pg} 页尚未拆分与翻译。点击下方按钮按双栏版面顺序 1:1 拆分并翻译本页，或先展开查看原始提取文本。
                          </p>
                          <div className="flex flex-wrap items-center justify-center gap-2">
                            <button
                              type="button"
                              disabled={aiRunning}
                              onClick={() => void handleAiSplitPage('split_and_translate', pg)}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-2xs hover:bg-blue-700 disabled:opacity-50"
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              AI 拆分并 1:1 翻译本页
                            </button>
                            <button
                              type="button"
                              onClick={() => void toggleRawPreview(pg)}
                              className="rounded-xl border border-[var(--r-border)] px-3.5 py-2 text-xs font-medium text-[var(--r-muted)] hover:border-[var(--r-accent)] hover:text-[var(--r-text)]"
                            >
                              {rawOpen ? '收起原始文本' : '查看 PDF 原始提取文本'}
                            </button>
                          </div>
                          {rawOpen && (
                            <div className="text-left">
                              {rawLoading ? (
                                <div className="flex items-center justify-center gap-1.5 py-3 text-xs text-[var(--r-muted)]">
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  加载中...
                                </div>
                              ) : (
                                <pre className="max-h-60 overflow-y-auto rounded-xl border border-[var(--r-border)] bg-[var(--r-bg)] p-3 text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--r-muted)]">
                                  {renderHighlightedText(
                                    rawText || summary?.raw_preview || '（本页无提取文本）',
                                    activeSearchHighlight
                                  )}
                                </pre>
                              )}
                            </div>
                          )}
                        </div>
                      ) : prefs.viewMode === 'split' ? (
                        <SplitAlignedView
                          paperId={paper.id}
                          paperTitle={paper.title}
                          paragraphs={paras}
                          prefs={prefs}
                          providers={providers}
                          activeProviderId={activeProviderId}
                          paraStates={paraStates}
                          searchQuery={activeSearchHighlight}
                          highlightedParaId={highlightedParaId}
                          onTranslate={handleTranslateOne}
                          onUpdateParagraph={handleUpdateParagraph}
                          onAskCopilot={(q) =>
                            onAskCopilotQuote(q, {
                              label: `${paper.title} · 第 ${q.page || currentPage} 页`,
                              paperId: paper.id,
                              paperTitle: paper.title,
                              page: q.page || currentPage,
                              totalPages,
                            })
                          }
                        />
                      ) : (
                        <FlowBilingualView
                          paperId={paper.id}
                          paperTitle={paper.title}
                          paragraphs={paras}
                          prefs={prefs}
                          providers={providers}
                          activeProviderId={activeProviderId}
                          paraStates={paraStates}
                          searchQuery={activeSearchHighlight}
                          highlightedParaId={highlightedParaId}
                          onTranslate={handleTranslateOne}
                          onUpdateParagraph={handleUpdateParagraph}
                          onAskCopilot={(q) =>
                            onAskCopilotQuote(q, {
                              label: `${paper.title} · 第 ${q.page || currentPage} 页`,
                              paperId: paper.id,
                              paperTitle: paper.title,
                              page: q.page || currentPage,
                              totalPages,
                            })
                          }
                        />
                      )}
                    </section>
                  );
                })}

                <div className="py-6 text-center text-xs text-[var(--r-muted)]">
                  — 已到达文献末尾（共 {totalPages} 页）—
                </div>
              </div>
            )}

            {selectedSnippet && (
              <div className="sticky bottom-3 z-20 flex justify-end pointer-events-none">
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    onAskCopilotQuote(selectedSnippet, {
                      label: `${paper.title} · 第 ${selectedSnippet.page || currentPage} 页`,
                      paperId: paper.id,
                      paperTitle: paper.title,
                      page: selectedSnippet.page || currentPage,
                      totalPages,
                    });
                    window.getSelection()?.removeAllRanges();
                    setSelectedSnippet(null);
                  }}
                  className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-teal-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg transition hover:bg-teal-700"
                >
                  <Bot size={14} />
                  问 Copilot（已选 P{selectedSnippet.page || currentPage}）
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Batch Pages Modal */}
      {showBatchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs">
          <form
            onSubmit={handleBatchPages}
            className="w-full max-w-sm space-y-4 rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">批量 AI 拆分并翻译多页</h3>
              <button
                type="button"
                onClick={() => setShowBatchModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500">
              将按顺序逐页流式调用 AI 拆分并 1:1 翻译，过程中随时可点击顶部红色按钮停止。
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-slate-600">起始页</label>
                <input
                  type="number"
                  min={1}
                  max={totalPages}
                  value={batchStart}
                  onChange={(e) => setBatchStart(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-600">
                  结束页（共 {totalPages} 页）
                </label>
                <input
                  type="number"
                  min={1}
                  max={totalPages}
                  value={batchEnd}
                  onChange={(e) => setBatchEnd(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBatchModal(false)}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs text-slate-600"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                开始批量处理
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
