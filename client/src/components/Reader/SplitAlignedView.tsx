import React, { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Bot,
  Check,
  ChevronDown,
  Copy,
  Languages,
  Loader2,
  MessageSquare,
  RefreshCw,
  Sparkles,
  AlertCircle,
} from 'lucide-react';
import { streamSSE } from '../../api/client';
import type { Paragraph, Provider, ReaderPreferences } from '../../types';
import { renderHighlightedText } from './highlightText';
import { MarkdownTableView, parseMarkdownTable } from './MarkdownTableView';
import { SplitHandle } from '../SplitHandle';

import type { CopilotQuote } from '../CopilotDialog';

interface SplitRowProps {
  paperId: string;
  paperTitle?: string;
  paragraph: Paragraph;
  prefs: ReaderPreferences;
  providers: Provider[];
  activeProviderId?: string;
  translating?: boolean;
  streamingText?: string;
  error?: string;
  searchQuery?: string;
  highlighted?: boolean;
  onTranslate: (paragraphId: string, providerId?: string) => void;
  onUpdateParagraph: (
    paragraphId: string,
    payload: Partial<{ note: string; is_bookmarked: boolean }>
  ) => Promise<void>;
  onAskCopilot?: (quote: CopilotQuote) => void;
}

const SplitRow: React.FC<SplitRowProps> = ({
  paperId,
  paperTitle,
  paragraph,
  prefs,
  providers,
  activeProviderId,
  translating,
  streamingText,
  error,
  searchQuery,
  highlighted,
  onTranslate,
  onUpdateParagraph,
  onAskCopilot,
}) => {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [showNote, setShowNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(paragraph.note || '');
  const [explainOpen, setExplainOpen] = useState(false);
  const [explainText, setExplainText] = useState('');
  const [explainLoading, setExplainLoading] = useState(false);

  const transText = translating ? streamingText || '' : paragraph.translated_text || '';
  const hasTrans = Boolean(transText.trim());
  const isMeta = paragraph.kind === 'metadata';
  const fontClass = prefs.font === 'serif' ? 'font-reading-serif' : '';
  const sourceTable =
    paragraph.kind === 'table' || (paragraph.source_text || '').includes('|')
      ? parseMarkdownTable(paragraph.source_text || '')
      : null;
  const transTable =
    hasTrans && (paragraph.kind === 'table' || transText.includes('|'))
      ? parseMarkdownTable(transText)
      : null;

  const kindClass =
    paragraph.kind === 'title'
      ? 'text-lg font-bold leading-snug'
      : paragraph.kind === 'heading'
        ? 'text-[1.05em] font-semibold leading-snug'
        : paragraph.kind === 'caption'
          ? 'text-[0.88em] italic text-[var(--r-muted)]'
          : paragraph.kind === 'reference' || paragraph.kind === 'metadata'
            ? 'text-[0.82em] text-[var(--r-muted)]'
            : '';

  const showTransContent =
    prefs.displayMode !== 'click' || revealed || translating;

  const handleExplain = async () => {
    if (explainOpen && explainText) {
      setExplainOpen(false);
      return;
    }
    setExplainOpen(true);
    if (explainText || explainLoading) return;
    setExplainLoading(true);
    let acc = '';
    try {
      await streamSSE(
        '/api/translate/explain',
        { paperId, paragraphId: paragraph.id, providerId: activeProviderId },
        (ev) => {
          if (ev.type === 'delta' && ev.delta) { acc += ev.delta; setExplainText(acc); }
          else if (ev.type === 'done' && ev.text && !acc) { acc = ev.text; setExplainText(acc); }
          else if (ev.type === 'error') setExplainText(`解读失败：${ev.error || '未知错误'}`);
        }
      );
    } catch (err) {
      setExplainText(`解读失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExplainLoading(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(transText || paragraph.source_text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore
    }
  };

  const gridCols =
    prefs.displayMode === 'original' || prefs.displayMode === 'translation'
      ? 'grid-cols-1'
      : 'grid-cols-1 md:grid-cols-[var(--pf-split-cols,1fr_1fr)]';

  return (
    <div
      data-paragraph-id={paragraph.id}
      className={`group scroll-mt-24 rounded-xl border bg-[var(--r-paper)] transition duration-300 ${
        highlighted
          ? 'border-amber-400 ring-2 ring-amber-400/70 shadow-md'
          : 'border-[var(--r-border)] hover:border-[var(--r-accent)]/40'
      } ${paragraph.kind === 'abstract' && !highlighted ? 'ring-1 ring-[var(--r-accent)]/20' : ''}`}
      style={{ fontSize: `${prefs.fontSize}px`, lineHeight: prefs.lineHeight }}
    >
      <div className={`grid ${gridCols} divide-y divide-[var(--r-border)] md:divide-x md:divide-y-0`}>
        {/* Left: AI-reconstructed clean source paragraph */}
        {prefs.displayMode !== 'translation' && (
          <div className={`p-3.5 sm:p-4 select-text ${fontClass} ${kindClass} text-[var(--r-text)]`}>
            {paragraph.kind === 'abstract' && (
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--r-accent)]">
                Abstract · 摘要
              </div>
            )}
            {isMeta && (
              <div className="mb-1 inline-flex items-center rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                期刊 / 作者信息 · 原文保留
              </div>
            )}
            {sourceTable ? (
              <MarkdownTableView table={sourceTable} searchQuery={searchQuery} />
            ) : (
              <div className="whitespace-pre-wrap">
                {renderHighlightedText(paragraph.source_text, searchQuery)}
              </div>
            )}
          </div>
        )}

        {/* Right: 1:1 paired translation */}
        {prefs.displayMode !== 'original' && (
          <div className="p-3.5 sm:p-4 bg-[var(--r-trans-bg)]/45 select-text">
            {!showTransContent ? (
              <button
                type="button"
                onClick={() => setRevealed(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-dashed border-[var(--r-border)] px-3 py-1.5 text-xs text-[var(--r-muted)] hover:border-[var(--r-accent)] hover:text-[var(--r-accent)]"
              >
                <Languages className="h-3.5 w-3.5" />
                点击显示译文
              </button>
            ) : hasTrans || translating ? (
              <div className={`${translating ? 'streaming-cursor' : ''} ${kindClass} ${transTable ? '' : 'whitespace-pre-wrap'} text-[var(--r-trans-text)]`}>
                {transTable ? (
                  <MarkdownTableView table={transTable} searchQuery={searchQuery} />
                ) : (
                  renderHighlightedText(transText, searchQuery)
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-[var(--r-muted)]">
                <span>
                  {paragraph.kind === 'reference'
                    ? '参考文献（默认跳过翻译）'
                    : isMeta
                      ? '期刊 / 作者信息（整块保留不翻译）'
                      : '尚未翻译此段'}
                </span>
                <button
                  type="button"
                  onClick={() => onTranslate(paragraph.id)}
                  className="rounded-md border border-[var(--r-border)] bg-[var(--r-paper)] px-2 py-0.5 text-[11px] font-medium text-[var(--r-accent)] hover:border-[var(--r-accent)]"
                >
                  翻译此段
                </button>
              </div>
            )}
            {error && (
              <div className="mt-1.5 flex items-center gap-1.5 text-xs text-rose-500">
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                <span className="break-all">{error}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Inline AI Explain */}
      {explainOpen && (
        <div className="border-t border-[var(--r-border)] bg-indigo-50/70 px-4 py-2.5 text-xs leading-relaxed text-indigo-950">
          <div className="mb-1 flex items-center justify-between font-semibold text-indigo-700">
            <span className="inline-flex items-center gap-1"><Sparkles className="h-3.5 w-3.5" />AI 难点解读</span>
            <button type="button" onClick={() => setExplainOpen(false)} className="text-[11px] font-normal text-indigo-500">收起</button>
          </div>
          {explainLoading && !explainText ? <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" /> : <div className="whitespace-pre-wrap">{explainText}</div>}
        </div>
      )}

      {/* Inline Note */}
      {(paragraph.note || showNote) && (
        <div className="border-t border-[var(--r-border)] bg-amber-50/70 px-4 py-2 text-xs text-amber-950">
          {showNote ? (
            <div className="space-y-2">
              <textarea rows={2} value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} placeholder="写下你的批注..." className="w-full rounded border border-amber-300 bg-white px-2 py-1 text-xs text-slate-900 outline-none" />
              <div className="flex justify-end gap-1.5">
                <button type="button" onClick={() => { setNoteDraft(paragraph.note || ''); setShowNote(false); }} className="rounded px-2 py-1 text-[11px] text-slate-600">取消</button>
                <button
                  type="button"
                  onClick={async () => {
                    await onUpdateParagraph(paragraph.id, { note: noteDraft });
                    if (!noteDraft.trim()) setShowNote(false);
                  }}
                  className="rounded bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white"
                >
                  保存批注
                </button>
              </div>
            </div>
          ) : (
            <div onClick={() => { setNoteDraft(paragraph.note); setShowNote(true); }} className="cursor-pointer whitespace-pre-wrap">
              <span className="font-semibold text-amber-700">批注：</span>
              {renderHighlightedText(paragraph.note, searchQuery)}
            </div>
          )}
        </div>
      )}

      {/* Subtle Bottom Action Strip */}
      <div className="flex flex-wrap items-center gap-1 border-t border-[var(--r-border)]/60 bg-black/[0.015] px-3 py-1 text-[11px] text-[var(--r-muted)]">
        <span className="mr-1 rounded bg-black/[0.05] px-1.5 py-0.2 text-[10px] font-mono">
          ¶{paragraph.idx + 1}
        </span>
        <button
          type="button"
          onClick={() => onTranslate(paragraph.id)}
          disabled={translating}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 hover:text-[var(--r-accent)] disabled:opacity-50"
        >
          {translating ? <Loader2 className="h-3 w-3 animate-spin" /> : hasTrans ? <RefreshCw className="h-3 w-3" /> : <Languages className="h-3 w-3" />}
          {hasTrans ? '重译' : '翻译'}
        </button>

        {providers.length > 1 && (
          <div className="relative">
            <button type="button" onClick={() => setShowModelMenu((v) => !v)} className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-black/5 hover:text-[var(--r-accent)]">
              换模型<ChevronDown className="h-3 w-3" />
            </button>
            {showModelMenu && (
              <div className="absolute left-0 bottom-full z-20 mb-1 min-w-[165px] rounded-xl border border-slate-200 bg-white p-1 text-slate-800 shadow-lg">
                {providers.map((p) => (
                  <button key={p.id} type="button" onClick={() => { setShowModelMenu(false); onTranslate(paragraph.id, p.id); }} className="flex w-full flex-col items-start rounded-lg px-2.5 py-1.5 text-left text-[11px] hover:bg-blue-50">
                    <span className="font-medium text-slate-900">{p.name}</span>
                    <span className="text-[10px] text-slate-500">{p.model}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <button type="button" onClick={() => void handleExplain()} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 hover:text-indigo-600">
          <Sparkles className="h-3 w-3" />解读
        </button>
        {onAskCopilot && (
          <button
            type="button"
            onClick={() => {
              const snippet = paragraph.translated_text
                ? `${paragraph.source_text}\n译文：${paragraph.translated_text}`
                : paragraph.source_text;
              onAskCopilot({
                text: snippet.slice(0, 8000),
                page: paragraph.page,
                sourceKind: 'paragraph',
                paperTitle,
              });
            }}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-teal-700 hover:bg-teal-50"
          >
            <Bot className="h-3 w-3" />问 Copilot
          </button>
        )}
        <button type="button" onClick={() => void handleCopy()} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5">
          {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
          {copied ? '已复制' : '复制'}
        </button>
        <button type="button" onClick={() => { setNoteDraft(paragraph.note || ''); setShowNote((v) => !v); }} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-black/5 hover:text-amber-600">
          <MessageSquare className="h-3 w-3" />批注
        </button>
        <button type="button" onClick={() => void onUpdateParagraph(paragraph.id, { is_bookmarked: !paragraph.is_bookmarked })} className={`inline-flex items-center rounded px-1.5 py-0.5 hover:bg-black/5 ${paragraph.is_bookmarked ? 'text-amber-500' : ''}`}>
          <Bookmark className={`h-3 w-3 ${paragraph.is_bookmarked ? 'fill-amber-400' : ''}`} />
        </button>

        {paragraph.model && (
          <span className="ml-auto hidden text-[10px] opacity-60 sm:inline">{paragraph.model}</span>
        )}
      </div>
    </div>
  );
};

interface SplitAlignedViewProps {
  paperId: string;
  paperTitle?: string;
  paragraphs: Paragraph[];
  prefs: ReaderPreferences;
  providers: Provider[];
  activeProviderId?: string;
  paraStates: Record<string, { loading: boolean; text: string; error?: string }>;
  searchQuery?: string;
  highlightedParaId?: string | null;
  onTranslate: (paragraphId: string, providerId?: string) => void;
  onUpdateParagraph: (
    paragraphId: string,
    payload: Partial<{ note: string; is_bookmarked: boolean }>
  ) => Promise<void>;
  onAskCopilot?: (quote: CopilotQuote) => void;
}

export const SplitAlignedView: React.FC<SplitAlignedViewProps> = ({
  paperId,
  paperTitle,
  paragraphs,
  prefs,
  providers,
  activeProviderId,
  paraStates,
  searchQuery,
  highlightedParaId,
  onTranslate,
  onUpdateParagraph,
  onAskCopilot,
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const [leftPct, setLeftPct] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('paperflow_layout_split_ratio'));
      if (Number.isFinite(v) && v >= 28 && v <= 72) return v;
    } catch {}
    return 50;
  });

  useEffect(() => {
    try { localStorage.setItem('paperflow_layout_split_ratio', String(leftPct)); } catch {}
  }, [leftPct]);

  return (
    <div
      ref={rootRef}
      style={{ ['--pf-split-cols' as string]: `${leftPct}% ${100 - leftPct}%` }}
      className="mx-auto w-full max-w-6xl space-y-3"
    >
      {prefs.displayMode === 'bilingual' && (
        <div className="hidden items-center px-2 text-[11px] font-semibold text-[var(--r-muted)] md:flex">
          <span style={{ width: `${leftPct}%` }} className="shrink-0 truncate pr-2">
            原文（AI 按阅读顺序重组 · {Math.round(leftPct)}%）
          </span>
          <SplitHandle
            orientation="vertical"
            className="h-4"
            title="拖动调整原文 / 译文分屏比例（双击恢复 50:50）"
            onResize={(dx) => {
              const totalW = rootRef.current?.clientWidth || 900;
              const deltaPct = (dx / totalW) * 100;
              setLeftPct((p) => Math.max(28, Math.min(72, Number((p + deltaPct).toFixed(1)))));
            }}
            onReset={() => setLeftPct(50)}
          />
          <span className="min-w-0 flex-1 truncate pl-2">
            中文译文（1:1 对应对齐 · {Math.round(100 - leftPct)}%）
          </span>
        </div>
      )}
      {paragraphs.map((p) => {
        const st = paraStates[p.id];
        return (
          <SplitRow
            key={p.id}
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
            onTranslate={onTranslate}
            onUpdateParagraph={onUpdateParagraph}
            onAskCopilot={onAskCopilot}
          />
        );
      })}
    </div>
  );
};
