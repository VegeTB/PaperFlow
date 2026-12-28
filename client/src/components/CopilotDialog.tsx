import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  Copy,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  NotebookPen,
  Pencil,
  Pin,
  Plus,
  Quote,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { api, streamSSE } from '../api/client';
import {
  isMtProtocol,
  type CopilotQuoteData,
  type CopilotSessionSummary,
  type CopilotStoredMessage,
  type Provider,
} from '../types';
import { CopilotMarkdown } from './CopilotMarkdown';

export type CopilotQuote = CopilotQuoteData;

export interface CopilotContext {
  label: string;
  paperId?: string;
  paperTitle?: string;
  page?: number;
  totalPages?: number;
  libraryIds?: string[];
}

type ContextMode = 'current_page' | 'page_range' | 'full_paper' | 'library' | 'none';

interface UndoSnapshot {
  messages: CopilotStoredMessage[];
  draft: string;
  quote: CopilotQuote | null;
}

const LEGACY_SESSION_KEY = 'paperflow_copilot_session_v1';

function readAndClearLegacyMessages(): CopilotStoredMessage[] {
  try {
    const raw = sessionStorage.getItem(LEGACY_SESSION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    sessionStorage.removeItem(LEGACY_SESSION_KEY);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is CopilotStoredMessage =>
          m &&
          typeof m === 'object' &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string' &&
          m.content.trim().length > 0
      )
      .slice(-40)
      .map((m, idx) => ({
        ...m,
        id: typeof m.id === 'string' && m.id ? m.id : `legacy-${idx}-${Date.now()}`,
      }));
  } catch {
    return [];
  }
}

function deriveAutoTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.slice(0, 28) || '新会话';
}

function formatShortTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function sortSessionSummaries(list: CopilotSessionSummary[]): CopilotSessionSummary[] {
  return [...list].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
    return (b.updatedAt || '').localeCompare(a.updatedAt || '');
  });
}

function parsePageCountPreview(spec: string, totalPages: number): number {
  if (!spec.trim() || totalPages < 1) return 0;
  const set = new Set<number>();
  for (const part of spec.trim().split(/[,，;；\s]+/)) {
    if (!part) continue;
    const m = part.match(/^(\d+)(?:\s*[-–~至]\s*(\d+))?$/);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    for (let p = Math.max(1, lo); p <= Math.min(totalPages, hi); p++) {
      set.add(p);
      if (set.size >= 120) break;
    }
  }
  return set.size;
}

const SOURCE_KIND_LABELS: Record<string, string> = {
  pdf: 'PDF 原文',
  source: '原文',
  translation: '译文',
  paragraph: '段落对照',
};

export function CopilotDialog({
  open,
  width,
  context,
  providers,
  pendingQuote,
  onClearPendingQuote,
  onRestorePendingQuote,
  onInsertReplyToNote,
  onClose,
  onSettings,
  onStreamingChange,
}: {
  open: boolean;
  width?: number;
  context: CopilotContext | null;
  providers: Provider[];
  pendingQuote: CopilotQuote | null;
  onClearPendingQuote: () => void;
  onRestorePendingQuote?: (quote: CopilotQuote | null) => void;
  onInsertReplyToNote?: (markdown: string) => void;
  onClose: () => void;
  onSettings: () => void;
  onStreamingChange?: (streaming: boolean) => void;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const lastModelIdRef = useRef<string>('');
  const syncGenRef = useRef<number>(0);
  const activeSessionIdRef = useRef<string | null>(null);

  const [sessions, setSessions] = useState<CopilotSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [sessionDrawerOpen, setSessionDrawerOpen] = useState(false);
  const [sessionQuery, setSessionQuery] = useState('');
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');

  const [messages, setMessages] = useState<CopilotStoredMessage[]>([]);
  const [undoStack, setUndoStack] = useState<UndoSnapshot[]>([]);
  const [draft, setDraft] = useState('');
  const [providerId, setProviderId] = useState('');
  const [wide, setWide] = useState(false);

  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [insertedMsgId, setInsertedMsgId] = useState<string | null>(null);

  // Paper vs library context controls
  const [paperMode, setPaperMode] = useState<'current_page' | 'page_range' | 'full_paper' | 'none'>(
    'current_page'
  );
  const [libraryInclude, setLibraryInclude] = useState(true);
  const [pageRangeInput, setPageRangeInput] = useState('1-3');
  const lastRangePaperRef = useRef<string>('');

  const [busy, setBusy] = useState(false);
  const [awaitingFirstToken, setAwaitingFirstToken] = useState(false);
  const [error, setError] = useState('');
  const [switchedModelHint, setSwitchedModelHint] = useState('');

  activeSessionIdRef.current = activeSessionId;

  const hasPaper = Boolean(context?.paperId);
  const totalPages = Math.max(1, context?.totalPages || context?.page || 1);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) || null,
    [sessions, activeSessionId]
  );

  const upsertSessionSummary = useCallback((summary: CopilotSessionSummary) => {
    setSessions((prev) => {
      const rest = prev.filter((s) => s.id !== summary.id);
      return sortSessionSummaries([summary, ...rest]);
    });
  }, []);

  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());

  const persistMessages = useCallback(
    (
      sessionId: string,
      nextMsgs: CopilotStoredMessage[],
      autoTitle?: string,
      provId?: string
    ): Promise<void> => {
      const task = persistQueueRef.current.then(async () => {
        try {
          const detail = await api.syncCopilotSessionMessages(sessionId, {
            messages: nextMsgs,
            title: autoTitle,
            lastProviderId: provId,
          });
          const { messages: _ignored, ...summary } = detail;
          upsertSessionSummary(summary);
        } catch (err) {
          setError((prev) => prev || (err instanceof Error ? err.message : '会话保存失败'));
        }
      });
      persistQueueRef.current = task.catch(() => {});
      return task;
    },
    [upsertSessionSummary]
  );

  const aiProviders = useMemo(
    () => providers.filter((p) => !p.protocol || !isMtProtocol(p.protocol)),
    [providers]
  );

  const applyLoadedProvider = useCallback(
    (savedProviderId: string | undefined) => {
      if (!savedProviderId) return;
      if (aiProviders.some((p) => p.id === savedProviderId)) {
        setProviderId(savedProviderId);
        lastModelIdRef.current = savedProviderId;
      }
    },
    [aiProviders]
  );

  // Initial load from server SQLite (with one-time legacy sessionStorage migration)
  useEffect(() => {
    if (!open || sessionsLoaded) return;
    let active = true;
    setSessionLoading(true);
    api
      .listCopilotSessions()
      .then(async (res) => {
        if (!active) return;
        setSessions(sortSessionSummaries(res.sessions));
        if (res.activeSessionId) {
          const detail = await api.getCopilotSession(res.activeSessionId);
          if (!active) return;
          setActiveSessionId(detail.id);
          activeSessionIdRef.current = detail.id;
          setMessages(detail.messages || []);
          applyLoadedProvider(detail.lastProviderId);
        } else if (res.sessions.length === 0) {
          const legacy = readAndClearLegacyMessages();
          if (legacy.length > 0) {
            const firstUser = legacy.find((m) => m.role === 'user');
            const created = await api.createCopilotSession({
              title: firstUser ? deriveAutoTitle(firstUser.content) : '迁移会话',
            });
            const synced = await api.syncCopilotSessionMessages(created.id, {
              messages: legacy,
              title: firstUser ? deriveAutoTitle(firstUser.content) : undefined,
            });
            if (!active) return;
            const { messages: _ignored, ...summary } = synced;
            setSessions([summary]);
            setActiveSessionId(synced.id);
            activeSessionIdRef.current = synced.id;
            setMessages(synced.messages || []);
          }
        }
        setSessionsLoaded(true);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : '无法加载历史会话');
          setSessionsLoaded(true);
        }
      })
      .finally(() => {
        if (active) setSessionLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, sessionsLoaded, applyLoadedProvider]);

  // Debounced server search when drawer is open
  useEffect(() => {
    if (!sessionDrawerOpen || !sessionsLoaded) return;
    const timer = window.setTimeout(() => {
      api
        .listCopilotSessions(sessionQuery)
        .then((res) => setSessions(sortSessionSummaries(res.sessions)))
        .catch(() => undefined);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [sessionQuery, sessionDrawerOpen, sessionsLoaded]);

  useEffect(() => {
    if (context?.paperId && context.paperId !== lastRangePaperRef.current) {
      lastRangePaperRef.current = context.paperId;
      const start = Math.max(1, context.page || 1);
      const end = Math.min(totalPages, start + 2);
      setPageRangeInput(start === end ? `${start}` : `${start}-${end}`);
    }
  }, [context?.paperId, context?.page, totalPages]);

  useEffect(() => {
    if (open && pendingQuote) {
      const id = window.setTimeout(() => textareaRef.current?.focus(), 60);
      return () => window.clearTimeout(id);
    }
  }, [open, pendingQuote]);

  useEffect(() => {
    onStreamingChange?.(busy);
  }, [busy, onStreamingChange]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  useEffect(() => {
    if (open) {
      bottomRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [messages, awaitingFirstToken, open]);

  const activeProvider = useMemo(() => {
    if (providerId) return aiProviders.find((p) => p.id === providerId) || aiProviders[0];
    return aiProviders.find((p) => p.is_default) || aiProviders[0];
  }, [aiProviders, providerId]);

  const handleModelChange = (nextId: string) => {
    const prevId = lastModelIdRef.current || activeProvider?.id || '';
    setProviderId(nextId);
    lastModelIdRef.current = nextId;
    if (activeSessionIdRef.current) {
      void api
        .updateCopilotSession(activeSessionIdRef.current, { lastProviderId: nextId })
        .catch(() => undefined);
    }
    if (messages.length > 0 && prevId !== nextId) {
      const target =
        aiProviders.find((p) => p.id === nextId) || aiProviders.find((p) => p.is_default) || aiProviders[0];
      setSwitchedModelHint(
        `已切换至 ${target?.name || '默认模型'}，已保留全部 ${messages.length} 条会话上下文`
      );
      window.setTimeout(() => setSwitchedModelHint(''), 4000);
    }
  };

  const handleNewSession = async () => {
    if (busy || sessionLoading) return;
    syncGenRef.current++;
    setSessionLoading(true);
    setError('');
    setSwitchedModelHint('');
    try {
      const created = await api.createCopilotSession({
        title: '新会话',
        lastProviderId: providerId || '',
      });
      const { messages: _ignored, ...summary } = created;
      upsertSessionSummary(summary);
      setActiveSessionId(created.id);
      activeSessionIdRef.current = created.id;
      setMessages([]);
      setUndoStack([]);
      setSessionDrawerOpen(false);
      setSessionQuery('');
      window.setTimeout(() => textareaRef.current?.focus(), 40);
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建会话失败');
    } finally {
      setSessionLoading(false);
    }
  };

  const handleSwitchSession = async (targetId: string) => {
    if (busy || sessionLoading) return;
    if (targetId === activeSessionIdRef.current) {
      setSessionDrawerOpen(false);
      return;
    }
    syncGenRef.current++;
    setSessionLoading(true);
    setError('');
    setSwitchedModelHint('');
    try {
      const detail = await api.getCopilotSession(targetId);
      await api.updateCopilotSession(targetId, { setActive: true });
      const { messages: _ignored, ...summary } = detail;
      upsertSessionSummary(summary);
      setActiveSessionId(detail.id);
      activeSessionIdRef.current = detail.id;
      setMessages(detail.messages || []);
      setUndoStack([]);
      applyLoadedProvider(detail.lastProviderId);
      setSessionDrawerOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换会话失败');
    } finally {
      setSessionLoading(false);
    }
  };

  const handleTogglePin = async (session: CopilotSessionSummary) => {
    try {
      const updated = await api.updateCopilotSession(session.id, {
        isPinned: !session.isPinned,
      });
      upsertSessionSummary(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : '置顶操作失败');
    }
  };

  const handleCommitRename = async (sessionId: string) => {
    const clean = editingTitle.trim();
    setEditingSessionId(null);
    if (!clean) return;
    try {
      const updated = await api.updateCopilotSession(sessionId, { title: clean });
      upsertSessionSummary(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    if (busy && sessionId === activeSessionIdRef.current) return;
    syncGenRef.current++;
    try {
      const res = await api.deleteCopilotSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      if (sessionId === activeSessionIdRef.current) {
        setUndoStack([]);
        if (res.nextActiveSessionId) {
          const detail = await api.getCopilotSession(res.nextActiveSessionId);
          setActiveSessionId(detail.id);
          activeSessionIdRef.current = detail.id;
          setMessages(detail.messages || []);
          applyLoadedProvider(detail.lastProviderId);
        } else {
          setActiveSessionId(null);
          activeSessionIdRef.current = null;
          setMessages([]);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除会话失败');
    }
  };

  const rangeCount = useMemo(
    () => parsePageCountPreview(pageRangeInput, totalPages),
    [pageRangeInput, totalPages]
  );

  const effectiveMode: ContextMode = hasPaper
    ? paperMode
    : libraryInclude
      ? 'library'
      : 'none';

  const contextSummaryBadge = useMemo(() => {
    if (effectiveMode === 'none') return '仅对话（未附上下文）';
    if (effectiveMode === 'current_page' && context?.paperId) {
      return `${context.paperTitle || '当前论文'} · 第 ${context.page || 1} 页`;
    }
    if (effectiveMode === 'page_range' && context?.paperId) {
      return `${context.paperTitle || '当前论文'} · 页码 ${pageRangeInput || context.page || 1}`;
    }
    if (effectiveMode === 'full_paper' && context?.paperId) {
      return `${context.paperTitle || '当前论文'} · 整篇（${totalPages} 页）`;
    }
    return `文献库 · ${Math.min(context?.libraryIds?.length || 0, 40)} 篇及文件夹`;
  }, [effectiveMode, context, pageRangeInput, totalPages]);

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    syncGenRef.current++;
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
    const snap = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setMessages(snap.messages);
    setDraft(snap.draft);
    if (onRestorePendingQuote) {
      onRestorePendingQuote(snap.quote);
    }
    setBusy(false);
    setAwaitingFirstToken(false);
    setError('');
    if (activeSessionIdRef.current) {
      void persistMessages(activeSessionIdRef.current, snap.messages, undefined, providerId);
    }
    window.setTimeout(() => textareaRef.current?.focus(), 40);
  };

  const handleClear = () => {
    if (messages.length === 0) return;
    syncGenRef.current++;
    setUndoStack((prev) => [
      ...prev.slice(-19),
      { messages: [...messages], draft, quote: pendingQuote },
    ]);
    setMessages([]);
    setError('');
    setSwitchedModelHint('');
    if (activeSessionIdRef.current) {
      void persistMessages(activeSessionIdRef.current, [], undefined, providerId);
    }
  };

  const handleCopyMessage = async (id: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMsgId(id);
      window.setTimeout(() => setCopiedMsgId((prev) => (prev === id ? null : prev)), 1600);
    } catch {
      // ignore clipboard denial
    }
  };

  const handleInsertToNote = (id: string, content: string) => {
    if (!onInsertReplyToNote) return;
    onInsertReplyToNote(content);
    setInsertedMsgId(id);
    window.setTimeout(() => setInsertedMsgId((prev) => (prev === id ? null : prev)), 1800);
  };

  const latestUserIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return i;
    }
    return -1;
  }, [messages]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!draft.trim() || controllerRef.current || !aiProviders.length) return;
    if (hasPaper && paperMode === 'page_range' && rangeCount === 0) {
      setError('请输入有效的页码范围（例如 1-3 或 1, 3, 5-6）');
      return;
    }

    const quoteToSend = pendingQuote ? { ...pendingQuote } : undefined;
    const rawDraft = draft;
    const autoTitle = deriveAutoTitle(rawDraft);
    const question: CopilotStoredMessage = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'user',
      content: rawDraft.trim(),
      contextBadge: contextSummaryBadge,
      quote: quoteToSend,
      paperId: hasPaper ? context?.paperId : undefined,
      paperTitle: hasPaper ? context?.paperTitle : undefined,
      createdAt: new Date().toISOString(),
    };

    // Push snapshot for one-click Undo (abort + revert + restore draft & quote)
    setUndoStack((prev) => [
      ...prev.slice(-19),
      { messages: [...messages], draft: rawDraft, quote: pendingQuote },
    ]);

    const history = [...messages, question];

    const outgoing: { role: 'user' | 'assistant'; content: string }[] = [];
    let totalChars = 0;
    for (const msg of history.slice(-40).reverse()) {
      if (!msg.content.trim()) continue;
      let content = msg.content.trim();
      if (msg.id !== question.id && msg.quote?.text) {
        const qHead = msg.quote.page ? `[引用 P${msg.quote.page}] ` : '[引用] ';
        content = `${qHead}${msg.quote.text.slice(0, 600)}\n${content}`;
      }
      content = content.slice(0, 12_000);
      if (totalChars + content.length > 56_000) break;
      totalChars += content.length;
      outgoing.unshift({ role: msg.role, content });
    }

    const assistantId = `${Date.now()}-a-${Math.random().toString(36).slice(2, 7)}`;
    const modelLabel = activeProvider?.name || activeProvider?.model || '默认模型';
    const ctrl = new AbortController();
    controllerRef.current = ctrl;
    const myGen = ++syncGenRef.current;

    setBusy(true);
    setAwaitingFirstToken(true);
    setError('');
    setDraft('');
    onClearPendingQuote();
    setMessages(history);

    let sid = activeSessionIdRef.current;
    try {
      if (!sid) {
        const created = await api.createCopilotSession({
          title: autoTitle,
          lastProviderId: providerId || '',
        });
        sid = created.id;
        const { messages: _ignored, ...summary } = created;
        upsertSessionSummary(summary);
        if (myGen !== syncGenRef.current) return;
        activeSessionIdRef.current = sid;
        setActiveSessionId(sid);
      }
      void persistMessages(sid, history, autoTitle, providerId);
    } catch (err) {
      if (myGen === syncGenRef.current) {
        setError(err instanceof Error ? err.message : '会话创建失败');
      }
    }
    if (myGen !== syncGenRef.current) return;

    let reply = '';
    let finished = false;
    try {
      await streamSSE(
        '/api/copilot/chat',
        {
          paperId: hasPaper ? context?.paperId : undefined,
          page: hasPaper ? context?.page : undefined,
          libraryIds: !hasPaper ? context?.libraryIds?.slice(0, 40) : undefined,
          providerId: providerId || undefined,
          includeContext: effectiveMode !== 'none',
          contextMode: effectiveMode,
          pageRange: hasPaper && paperMode === 'page_range' ? pageRangeInput.trim() : undefined,
          quote: quoteToSend,
          messages: outgoing,
        },
        (ev) => {
          if (myGen !== syncGenRef.current) return;
          if (ev.type === 'delta' && ev.delta) {
            if (!reply) setAwaitingFirstToken(false);
            reply += ev.delta;
            setMessages([
              ...history,
              {
                id: assistantId,
                role: 'assistant',
                content: reply,
                modelBadge: modelLabel,
                paperId: hasPaper ? context?.paperId : undefined,
                paperTitle: hasPaper ? context?.paperTitle : undefined,
              },
            ]);
          } else if (ev.type === 'done') {
            finished = true;
          } else if (ev.type === 'error') {
            setError(ev.error || '模型请求失败');
          }
        },
        ctrl.signal
      );
      if (myGen === syncGenRef.current && (!finished || !reply.trim())) {
        setError((prev) => prev || '回复未完成，请重试。');
      }
    } catch (err) {
      if (!ctrl.signal.aborted && myGen === syncGenRef.current) {
        setError(err instanceof Error ? err.message : '请求失败');
      }
    } finally {
      if (myGen === syncGenRef.current) {
        controllerRef.current = null;
        setBusy(false);
        setAwaitingFirstToken(false);
        if (sid) {
          const finalMessages: CopilotStoredMessage[] = reply.trim()
            ? [
                ...history,
                {
                  id: assistantId,
                  role: 'assistant',
                  content: reply,
                  modelBadge: modelLabel,
                  paperId: hasPaper ? context?.paperId : undefined,
                  paperTitle: hasPaper ? context?.paperTitle : undefined,
                  createdAt: new Date().toISOString(),
                },
              ]
            : history;
          await persistMessages(sid, finalMessages, autoTitle, providerId);
        }
      }
    }
  }

  const quickPrompts = hasPaper
    ? pendingQuote
      ? ['解释这段的核心含义与推理逻辑', '结合全文上下文解释这里的术语', '将这段凝练为一条可记笔记的要点']
      : paperMode === 'full_paper'
        ? ['梳理整篇论文的问题、方法与核心贡献', '列出实验设计、指标与主要结论', '指出本文的局限性与可借鉴点']
        : ['概括本页的主要观点', '解释本页的方法与术语', '把本页整理成结构化学习笔记']
    : ['建议如何给这些文献建立清晰分类', '按主题与难度推荐阅读顺序', '找出这些文献间的共同主线'];

  const panelWidthStyle = width
    ? ({ width: `${width}px` } as React.CSSProperties)
    : undefined;
  const fallbackWidthClass = width
    ? ''
    : wide
      ? 'lg:w-[460px] xl:w-[500px]'
      : 'lg:w-[350px] xl:w-[390px]';

  if (!open) return null;

  return (
    <aside
      aria-labelledby="copilot-title"
      style={panelWidthStyle}
      className={`fixed inset-y-0 right-0 z-40 flex h-full w-[min(94vw,400px)] shrink-0 flex-col border-l border-slate-200 bg-white text-slate-900 shadow-2xl lg:static lg:z-auto lg:max-w-none lg:shadow-none ${fallbackWidthClass}`}
    >
      {/* Header */}
      <header className="flex shrink-0 items-center gap-1.5 border-b border-slate-200 bg-slate-50/80 px-3 py-2.5 safe-top">
        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-teal-600 text-white">
          <Bot size={14} />
        </div>
        <div className="min-w-0 flex-1">
          <h2 id="copilot-title" className="truncate text-sm font-semibold text-slate-900">
            Copilot
          </h2>
        </div>
        <select
          aria-label="Copilot 模型"
          value={providerId}
          onChange={(e) => handleModelChange(e.target.value)}
          className="max-w-[126px] rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-slate-700 outline-none focus:border-teal-500"
        >
          <option value="">默认 AI 模型</option>
          {aiProviders.map((p) => (
            <option value={p.id} key={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-label="撤销上一条指令"
          title="撤销上一条指令（恢复提问与引用）"
          disabled={undoStack.length === 0}
          onClick={handleUndo}
          className="rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-teal-700 disabled:opacity-35"
        >
          <Undo2 size={14} />
        </button>
        {!width && (
          <button
            type="button"
            title={wide ? '收窄侧栏' : '加宽侧栏'}
            aria-label={wide ? '收窄 Copilot' : '加宽 Copilot'}
            onClick={() => setWide((v) => !v)}
            className="hidden rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800 lg:inline-flex"
          >
            {wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        )}
        <button
          type="button"
          aria-label="清空对话"
          title="清空当前会话消息（可用撤销恢复）"
          disabled={busy || messages.length === 0}
          onClick={handleClear}
          className="rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-rose-600 disabled:opacity-35"
        >
          <Trash2 size={14} />
        </button>
        <button
          type="button"
          aria-label="关闭 Copilot"
          title="收起 Copilot（会话已自动保存）"
          onClick={onClose}
          className="rounded p-1 text-slate-500 hover:bg-slate-200/70 hover:text-slate-800"
        >
          <X size={16} />
        </button>
      </header>

      {/* Session Switcher Bar */}
      <div className="shrink-0 border-b border-slate-200 bg-white px-2.5 py-1.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label="切换历史会话"
            aria-expanded={sessionDrawerOpen}
            onClick={() => setSessionDrawerOpen((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-left text-[11px] font-medium text-slate-700 transition hover:border-teal-400 hover:bg-teal-50/40"
          >
            <History size={12} className="shrink-0 text-teal-600" />
            {activeSession?.isPinned && <Pin size={10} className="shrink-0 text-amber-600" />}
            <span className="min-w-0 flex-1 truncate">
              {activeSession?.title || (sessionLoading ? '正在加载会话…' : '新会话')}
            </span>
            {messages.length > 0 && (
              <span className="shrink-0 rounded bg-slate-200/80 px-1 py-0.2 text-[9px] text-slate-600">
                {messages.length}
              </span>
            )}
            <ChevronDown
              size={12}
              className={`shrink-0 text-slate-400 transition ${sessionDrawerOpen ? 'rotate-180' : ''}`}
            />
          </button>
          <button
            type="button"
            aria-label="新建会话"
            disabled={busy || sessionLoading}
            onClick={() => void handleNewSession()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-teal-200 bg-teal-50 px-2 py-1 text-[11px] font-medium text-teal-700 transition hover:bg-teal-100 disabled:opacity-45"
          >
            <Plus size={12} />
            新建
          </button>
        </div>

        {/* Inline History Session Drawer */}
        {sessionDrawerOpen && (
          <div
            role="region"
            aria-label="历史会话列表"
            className="mt-2 space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2"
          >
            <div className="relative">
              <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                aria-label="搜索历史会话"
                value={sessionQuery}
                onChange={(e) => setSessionQuery(e.target.value)}
                placeholder="搜索会话标题、论文或对话内容…"
                className="w-full rounded border border-slate-200 bg-white py-1 pl-6 pr-2 text-[11px] outline-none focus:border-teal-500"
              />
            </div>
            <div className="max-h-56 space-y-1 overflow-y-auto pr-0.5">
              {sessions.length === 0 ? (
                <p className="py-3 text-center text-[11px] text-slate-400">
                  {sessionQuery.trim() ? '未找到匹配的会话' : '暂无历史会话'}
                </p>
              ) : (
                sessions.map((s) => {
                  const isCurrent = s.id === activeSessionId;
                  const isEditing = editingSessionId === s.id;
                  return (
                    <div
                      key={s.id}
                      className={`group rounded-md border px-2 py-1.5 text-[11px] transition ${
                        isCurrent
                          ? 'border-teal-300 bg-teal-50/70'
                          : 'border-slate-200/80 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-1">
                        {isEditing ? (
                          <input
                            type="text"
                            autoFocus
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onBlur={() => void handleCommitRename(s.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleCommitRename(s.id);
                              } else if (e.key === 'Escape') {
                                setEditingSessionId(null);
                              }
                            }}
                            className="min-w-0 flex-1 rounded border border-teal-400 bg-white px-1 py-0.5 text-[11px] outline-none"
                          />
                        ) : (
                          <button
                            type="button"
                            disabled={busy || sessionLoading}
                            onClick={() => void handleSwitchSession(s.id)}
                            className="flex min-w-0 flex-1 items-center gap-1 text-left"
                          >
                            {s.isPinned && <Pin size={10} className="shrink-0 text-amber-600" />}
                            <span className="truncate font-medium text-slate-800">{s.title}</span>
                          </button>
                        )}
                        <span className="shrink-0 text-[9px] text-slate-400">
                          {formatShortTime(s.updatedAt)}
                        </span>
                        <button
                          type="button"
                          title={s.isPinned ? '取消置顶' : '置顶会话'}
                          aria-label={s.isPinned ? '取消置顶' : '置顶会话'}
                          onClick={() => void handleTogglePin(s)}
                          className={`rounded p-0.5 hover:bg-slate-200/70 ${
                            s.isPinned ? 'text-amber-600' : 'text-slate-400 hover:text-slate-700'
                          }`}
                        >
                          <Pin size={10} />
                        </button>
                        <button
                          type="button"
                          title="重命名会话"
                          aria-label="重命名会话"
                          onClick={() => {
                            setEditingSessionId(s.id);
                            setEditingTitle(s.title);
                          }}
                          className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                        >
                          <Pencil size={10} />
                        </button>
                        <button
                          type="button"
                          title="删除会话"
                          aria-label="删除会话"
                          disabled={busy && isCurrent}
                          onClick={() => void handleDeleteSession(s.id)}
                          className="rounded p-0.5 text-slate-400 hover:bg-rose-100 hover:text-rose-600 disabled:opacity-35"
                        >
                          <Trash2 size={10} />
                        </button>
                      </div>
                      {s.preview && (
                        <div className="mt-0.5 truncate text-[10px] text-slate-500">
                          {s.preview}
                        </div>
                      )}
                      {s.relatedPapers.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {s.relatedPapers.slice(0, 2).map((rp) => (
                            <span
                              key={rp.id}
                              className="max-w-[140px] truncate rounded bg-slate-100 px-1 py-0.2 text-[9px] text-slate-600"
                              title={rp.title}
                            >
                              {rp.title}
                            </span>
                          ))}
                          {s.relatedPapers.length > 2 && (
                            <span className="text-[9px] text-slate-400">
                              +{s.relatedPapers.length - 2}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {/* Dynamic Context Scope Controls */}
      <div className="shrink-0 space-y-1.5 border-b border-slate-200 bg-white px-3 py-2 text-[11px]">
        {hasPaper ? (
          <>
            <div className="flex flex-wrap items-center gap-1">
              {(
                [
                  { id: 'current_page', label: `当前页 (P${context?.page || 1})` },
                  { id: 'page_range', label: '选定页' },
                  { id: 'full_paper', label: `整篇 (${totalPages}页)` },
                  { id: 'none', label: '仅对话' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setPaperMode(tab.id)}
                  className={`rounded-md px-2 py-1 font-medium transition ${
                    paperMode === tab.id
                      ? 'bg-teal-600 text-white shadow-2xs'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            {paperMode === 'page_range' && (
              <div className="flex items-center gap-2 pt-0.5">
                <span className="shrink-0 text-slate-500">页码：</span>
                <input
                  type="text"
                  value={pageRangeInput}
                  onChange={(e) => setPageRangeInput(e.target.value)}
                  placeholder="例如 1-3 或 1,3,5-6"
                  aria-label="Copilot 选定页码范围"
                  className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-0.5 text-[11px] outline-none focus:border-teal-500"
                />
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    rangeCount > 0 ? 'bg-teal-50 text-teal-700' : 'bg-rose-50 text-rose-600'
                  }`}
                >
                  {rangeCount > 0 ? `共 ${rangeCount} 页` : '无效'}
                </span>
              </div>
            )}
            <div className="truncate text-[10px] text-slate-400" title={context?.paperTitle}>
              {context?.paperTitle}
            </div>
          </>
        ) : (
          <label className="flex cursor-pointer items-center gap-2 text-slate-600">
            <input
              type="checkbox"
              checked={libraryInclude}
              onChange={(e) => setLibraryInclude(e.target.checked)}
              className="rounded border-slate-300 text-teal-600"
            />
            <span className="truncate" title={context?.label}>
              发送上下文：{context?.label || '当前文献库'}
            </span>
          </label>
        )}

        {switchedModelHint && (
          <div className="rounded-md bg-indigo-50 px-2 py-1 text-[10px] font-medium text-indigo-700">
            {switchedModelHint}
          </div>
        )}
      </div>

      {/* Unified Conversation Thread */}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-slate-50/40 p-3">
        {sessionLoading && messages.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
            <Loader2 size={14} className="animate-spin" />
            正在恢复上次会话…
          </div>
        ) : messages.length === 0 ? (
          <div className="space-y-3 pt-2">
            <div className="rounded-xl border border-dashed border-slate-200 bg-white p-3.5 text-xs leading-relaxed text-slate-500">
              <div className="mb-1 flex items-center gap-1.5 font-medium text-slate-700">
                <Sparkles size={13} className="text-teal-600" />
                跨设备记忆 · 多会话切换
              </div>
              <p>
                对话已自动同步到服务端数据库，关闭网页或切换电脑/平板都能回到上次进度。你可以点击上方「新建」开启干净话题，或把任意回复一键插入当前整理笔记。
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {quickPrompts.map((text) => (
                <button
                  type="button"
                  key={text}
                  onClick={() => {
                    setDraft(text);
                    textareaRef.current?.focus();
                  }}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-left text-[11px] text-slate-700 transition hover:border-teal-400 hover:bg-teal-50/50"
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m, idx) => {
            const isStreamingThis = busy && m.role === 'assistant' && idx === messages.length - 1;
            return (
              <div
                key={m.id}
                className={`rounded-xl px-3 py-2.5 text-[13px] leading-relaxed shadow-2xs ${
                  m.role === 'user'
                    ? 'ml-5 border border-teal-200/70 bg-teal-50/90 text-slate-900'
                    : 'mr-2 border border-slate-200 bg-white text-slate-800'
                }`}
              >
                <div className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-500">
                  <span className="font-semibold text-slate-600">
                    {m.role === 'user' ? '你' : 'Copilot'}
                  </span>
                  <div className="flex items-center gap-1">
                    {m.role === 'assistant' && m.modelBadge && (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] text-slate-500">
                        {m.modelBadge}
                      </span>
                    )}
                    {m.role === 'user' && m.contextBadge && (
                      <span
                        className="max-w-[160px] truncate rounded bg-white/80 px-1.5 py-0.5 text-[9px] text-teal-700"
                        title={m.contextBadge}
                      >
                        {m.contextBadge}
                      </span>
                    )}
                    {m.role === 'user' && idx === latestUserIndex && undoStack.length > 0 && (
                      <button
                        type="button"
                        onClick={handleUndo}
                        title="撤回此条并恢复到输入框重新编辑"
                        className="inline-flex items-center gap-0.5 rounded bg-white/90 px-1.5 py-0.5 text-[9px] font-medium text-slate-600 hover:bg-teal-100 hover:text-teal-800"
                      >
                        <RotateCcw size={9} />
                        撤回重编
                      </button>
                    )}
                  </div>
                </div>
                {m.quote && (
                  <div className="mb-2 rounded-lg border-l-2 border-amber-400 bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-slate-700">
                    <div className="mb-0.5 flex items-center gap-1 font-medium text-amber-800">
                      <Quote size={10} />
                      <span>
                        {m.quote.page ? `P${m.quote.page} · ` : ''}
                        {SOURCE_KIND_LABELS[m.quote.sourceKind || ''] || '引用文段'}
                      </span>
                    </div>
                    <div className="line-clamp-4 whitespace-pre-wrap break-words">
                      {m.quote.text}
                    </div>
                  </div>
                )}
                {m.role === 'assistant' ? (
                  <CopilotMarkdown content={m.content} />
                ) : (
                  <div className="whitespace-pre-wrap break-words">{m.content}</div>
                )}
                {isStreamingThis && (
                  <div className="mt-1.5 flex items-center gap-1 text-[10px] text-teal-600">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-teal-500" />
                    <span>正在生成回复…</span>
                  </div>
                )}
                {m.role === 'assistant' && !isStreamingThis && (
                  <div className="mt-2 flex items-center justify-end gap-1 border-t border-slate-100 pt-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyMessage(m.id, m.content)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      {copiedMsgId === m.id ? <Check size={11} className="text-emerald-600" /> : <Copy size={11} />}
                      {copiedMsgId === m.id ? '已复制' : '复制'}
                    </button>
                    {hasPaper && onInsertReplyToNote && (
                      <button
                        type="button"
                        aria-label="插入到当前整理笔记"
                        onClick={() => handleInsertToNote(m.id, m.content)}
                        className="inline-flex items-center gap-1 rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-medium text-teal-700 hover:bg-teal-100"
                      >
                        {insertedMsgId === m.id ? (
                          <Check size={11} className="text-emerald-600" />
                        ) : (
                          <NotebookPen size={11} />
                        )}
                        {insertedMsgId === m.id ? '已插入' : '插入笔记'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}

        {/* Waiting / Thinking Animation before first token arrives */}
        {awaitingFirstToken && (
          <div
            role="status"
            aria-label="Copilot 正在思考"
            className="mr-3 flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-xs text-slate-600 shadow-2xs"
          >
            <div className="flex items-center gap-1">
              <span className="copilot-dot h-2 w-2 rounded-full bg-teal-500" style={{ animationDelay: '0ms' }} />
              <span className="copilot-dot h-2 w-2 rounded-full bg-teal-500" style={{ animationDelay: '160ms' }} />
              <span className="copilot-dot h-2 w-2 rounded-full bg-teal-500" style={{ animationDelay: '320ms' }} />
            </div>
            <span className="text-[11px] text-slate-500">
              {activeProvider?.name || 'Copilot'} 正在思考…
            </span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {error && (
        <p role="alert" className="shrink-0 border-t border-rose-100 bg-rose-50 px-3 py-1.5 text-xs text-rose-700">
          {error}
        </p>
      )}
      {!aiProviders.length && (
        <button
          type="button"
          onClick={onSettings}
          className="shrink-0 border-t border-amber-100 bg-amber-50 px-3 py-2 text-left text-xs font-medium text-teal-700 hover:bg-amber-100/70"
        >
          尚未配置 AI 大模型接口（传统翻译引擎不支持对话），点击前往设置 →
        </button>
      )}

      {/* Composer with optional Pending Quote Chip */}
      <form
        onSubmit={send}
        className="shrink-0 space-y-2 border-t border-slate-200 bg-white p-2.5 safe-bottom"
      >
        {pendingQuote && (
          <div className="rounded-lg border border-amber-300/80 bg-amber-50/80 px-2.5 py-1.5 text-[11px] text-slate-800">
            <div className="mb-0.5 flex items-center justify-between gap-2 text-amber-800">
              <span className="inline-flex min-w-0 items-center gap-1 font-medium">
                <Quote size={11} className="shrink-0" />
                <span className="truncate">
                  已引用：{pendingQuote.page ? `第 ${pendingQuote.page} 页 · ` : ''}
                  {SOURCE_KIND_LABELS[pendingQuote.sourceKind || ''] || '选中文段'}
                </span>
              </span>
              <button
                type="button"
                aria-label="移除引用文段"
                onClick={onClearPendingQuote}
                className="rounded p-0.5 hover:bg-amber-200/70"
              >
                <X size={12} />
              </button>
            </div>
            <p className="line-clamp-3 whitespace-pre-wrap break-words text-slate-700">
              {pendingQuote.text}
            </p>
          </div>
        )}

        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            aria-label="向 Copilot 提问"
            placeholder={
              pendingQuote
                ? '输入你想对这段文字提出的问题…'
                : '向 Copilot 提问（Enter 发送，Shift+Enter 换行）…'
            }
            rows={2}
            maxLength={12000}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!busy && draft.trim() && aiProviders.length) {
                  void send(e as unknown as FormEvent);
                }
              }
            }}
            className="min-w-0 flex-1 resize-none rounded-lg border border-slate-300 px-2.5 py-2 text-xs leading-relaxed outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500/20"
          />
          {busy ? (
            <button
              type="button"
              title="停止回复"
              aria-label="停止回复"
              onClick={() => controllerRef.current?.abort()}
              className="shrink-0 rounded-lg bg-rose-600 p-2.5 text-white hover:bg-rose-700"
            >
              <Square size={15} className="fill-white" />
            </button>
          ) : (
            <button
              type="submit"
              title="发送"
              aria-label="发送"
              disabled={!draft.trim() || !aiProviders.length}
              className="shrink-0 rounded-lg bg-teal-600 p-2.5 text-white transition hover:bg-teal-700 disabled:opacity-40"
            >
              <Send size={15} />
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
