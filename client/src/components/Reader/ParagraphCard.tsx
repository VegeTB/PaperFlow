import React, { useState } from 'react';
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

import type { CopilotQuote } from '../CopilotDialog';

interface ParagraphCardProps {
  locateTranslation?: boolean;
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
  softHighlighted?: boolean;
  onTranslate: (paragraphId: string, providerId?: string) => void;
  onUpdateParagraph: (
    paragraphId: string,
    payload: Partial<{ source_text: string; translated_text: string; note: string; is_bookmarked: boolean }>
  ) => Promise<void>;
  onAskCopilot?: (quote: CopilotQuote) => void;
}

export const ParagraphCard: React.FC<ParagraphCardProps> = ({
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
  softHighlighted,
  locateTranslation,
  onTranslate,
  onUpdateParagraph,
  onAskCopilot,
}) => {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [showNote, setShowNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(paragraph.note || '');
  const [savingNote, setSavingNote] = useState(false);

  const [explainOpen, setExplainOpen] = useState(false);
  const [explainText, setExplainText] = useState('');
  const [explainLoading, setExplainLoading] = useState(false);

  const displayTranslation = translating ? streamingText || '' : paragraph.translated_text || '';
  const hasTranslation = Boolean(displayTranslation.trim());
  const isRef = paragraph.kind === 'reference';
  const isMeta = paragraph.kind === 'metadata';
  const sourceTable =
    paragraph.kind === 'table' || (paragraph.source_text || '').includes('|')
      ? parseMarkdownTable(paragraph.source_text || '')
      : null;
  const transTable =
    hasTranslation && (paragraph.kind === 'table' || displayTranslation.includes('|'))
      ? parseMarkdownTable(displayTranslation)
      : null;

  const showOriginal = prefs.displayMode !== 'translation' || !hasTranslation;
  const showTrans =
    prefs.displayMode === 'bilingual' ||
    prefs.displayMode === 'translation' ||
    (prefs.displayMode === 'click' && (revealed || translating));

  const getTransStyleClass = (): string => {
    switch (prefs.translationStyle) {
      case 'card':
        return 'rounded-xl px-3.5 py-2.5 bg-[var(--r-trans-bg)] text-[var(--r-trans-text)]';
      case 'underline':
        return 'border-b border-dashed border-[var(--r-accent)]/60 pb-1.5 text-[var(--r-trans-text)]';
      case 'muted':
        return 'text-[var(--r-muted)]';
      case 'border':
      default:
        return 'border-l-[3px] border-[var(--r-accent)]/70 pl-3.5 py-0.5 text-[var(--r-trans-text)]';
    }
  };

  const getOriginalTypography = (): string => {
    if (paragraph.kind === 'title') return 'text-lg sm:text-xl font-bold tracking-tight leading-snug';
    if (paragraph.kind === 'heading') return 'text-base font-semibold leading-snug';
    if (paragraph.kind === 'caption') return 'text-[0.9em] italic text-[var(--r-muted)]';
    if (paragraph.kind === 'reference') return 'text-[0.84em] text-[var(--r-muted)]';
    if (paragraph.kind === 'metadata') return 'text-[0.84em] text-[var(--r-muted)]';
    return '';
  };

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
          if (ev.type === 'delta' && ev.delta) {
            acc += ev.delta;
            setExplainText(acc);
          } else if (ev.type === 'done' && ev.text && !acc) {
            acc = ev.text;
            setExplainText(acc);
          } else if (ev.type === 'error') {
            setExplainText(`解读失败：${ev.error || '未知错误'}`);
          }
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
      await navigator.clipboard.writeText(displayTranslation || paragraph.source_text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore
    }
  };

  const handleSaveNote = async () => {
    setSavingNote(true);
    try {
      await onUpdateParagraph(paragraph.id, { note: noteDraft });
      if (!noteDraft.trim()) setShowNote(false);
    } finally {
      setSavingNote(false);
    }
  };

  const fontClass = prefs.font === 'serif' ? 'font-reading-serif' : '';

  return (
    <article
      data-paragraph-id={paragraph.id}
      data-soft-highlight={softHighlighted ? '1' : undefined}
      className={`group relative scroll-mt-24 rounded-xl px-3 py-2.5 transition duration-300 ${
        highlighted
          ? 'bg-amber-50/70 ring-2 ring-amber-400/80 shadow-sm'
          : softHighlighted
            ? 'bg-sky-100/55 ring-1 ring-sky-300/70'
            : 'hover:bg-black/[0.025]'
      } ${
        paragraph.kind === 'abstract' && !highlighted && !softHighlighted
          ? 'rounded-2xl border border-[var(--r-border)] bg-[var(--r-paper)] p-4 shadow-2xs'
          : ''
      }`}
      style={{ fontSize: `${prefs.fontSize}px`, lineHeight: prefs.lineHeight }}
      onClick={() => {
        if (prefs.displayMode === 'click' && !window.getSelection()?.toString()) setRevealed((v) => !v);
      }}
    >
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

      {showOriginal && (
        <div className={`${fontClass} ${getOriginalTypography()} text-[var(--r-text)] select-text`}>
          {sourceTable ? (
            <MarkdownTableView table={sourceTable} searchQuery={searchQuery} />
          ) : (
            renderHighlightedText(paragraph.source_text, searchQuery)
          )}
        </div>
      )}

      {prefs.displayMode === 'click' && !revealed && !translating && !isMeta && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setRevealed(true);
          }}
          className="mt-1 inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-[var(--r-muted)] hover:bg-black/5 hover:text-[var(--r-accent)]"
        >
          <Languages className="h-3 w-3" />
          {hasTranslation ? '点击显示译文' : '尚未翻译（点下方按钮翻译）'}
        </button>
      )}

      {showTrans && (hasTranslation || translating || error) && (
        <div className={`mt-2 ${getTransStyleClass()}`}>
          {(displayTranslation || translating) && (
            <div data-pdf-translation={locateTranslation ? paragraph.id : undefined} className={`${translating ? 'streaming-cursor' : ''} select-text text-[0.95em] ${transTable ? '' : 'whitespace-pre-wrap'}`}>
              {transTable ? (
                <MarkdownTableView table={transTable} searchQuery={searchQuery} />
              ) : (
                renderHighlightedText(displayTranslation, searchQuery)
              )}
            </div>
          )}
          {error && (
            <div className="mt-1 flex items-center gap-1.5 text-xs text-rose-500">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="break-all">{error}</span>
            </div>
          )}
        </div>
      )}

      {explainOpen && (
        <div onClick={(e) => e.stopPropagation()} className="mt-2 rounded-xl border border-indigo-200/70 bg-indigo-50/70 px-3 py-2 text-xs leading-relaxed text-indigo-950">
          <div className="mb-1 flex items-center justify-between font-semibold text-indigo-700">
            <span className="inline-flex items-center gap-1"><Sparkles className="h-3.5 w-3.5" />AI 难点解读</span>
            <button type="button" onClick={() => setExplainOpen(false)} className="text-[11px] font-normal text-indigo-500">收起</button>
          </div>
          {explainLoading && !explainText ? <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" /> : <div className="whitespace-pre-wrap">{explainText}</div>}
        </div>
      )}

      {(paragraph.note || showNote) && (
        <div onClick={(e) => e.stopPropagation()} className="mt-2 rounded-lg border border-amber-300/60 bg-amber-50/70 px-3 py-2 text-xs text-amber-950">
          {showNote ? (
            <div className="space-y-2">
              <textarea rows={2} value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} placeholder="写下你的批注..." className="w-full rounded border border-amber-300 bg-white px-2 py-1 text-xs text-slate-900 outline-none" />
              <div className="flex justify-end gap-1.5">
                <button type="button" onClick={() => { setNoteDraft(paragraph.note || ''); setShowNote(false); }} className="rounded px-2 py-1 text-[11px] text-slate-600">取消</button>
                <button type="button" onClick={() => void handleSaveNote()} disabled={savingNote} className="rounded bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white">
                  {savingNote ? '保存中...' : '保存批注'}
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

      <div
        onClick={(e) => e.stopPropagation()}
        className={`mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-[var(--r-muted)] transition-opacity ${
          paragraph.is_bookmarked || showModelMenu || error
            ? 'opacity-100'
            : 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100'
        }`}
      >
        <button
          type="button"
          onClick={() => onTranslate(paragraph.id)}
          disabled={translating}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-black/5 hover:text-[var(--r-accent)] disabled:opacity-50"
        >
          {translating ? <Loader2 className="h-3 w-3 animate-spin" /> : hasTranslation ? <RefreshCw className="h-3 w-3" /> : <Languages className="h-3 w-3" />}
          {hasTranslation ? '重译' : isRef ? '翻译参考' : '翻译'}
        </button>

        {providers.length > 1 && (
          <div className="relative">
            <button type="button" onClick={() => setShowModelMenu((v) => !v)} className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-1 hover:bg-black/5 hover:text-[var(--r-accent)]">
              换模型<ChevronDown className="h-3 w-3" />
            </button>
            {showModelMenu && (
              <div className="absolute left-0 top-full z-20 mt-1 min-w-[165px] rounded-xl border border-slate-200 bg-white p-1 text-slate-800 shadow-lg">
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

        <button type="button" onClick={() => void handleExplain()} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-black/5 hover:text-indigo-600">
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
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-teal-700 hover:bg-teal-50"
          >
            <Bot className="h-3 w-3" />问 Copilot
          </button>
        )}
        <button type="button" onClick={() => void handleCopy()} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-black/5">
          {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
          {copied ? '已复制' : '复制'}
        </button>
        <button type="button" onClick={() => { setNoteDraft(paragraph.note || ''); setShowNote((v) => !v); }} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-black/5 hover:text-amber-600">
          <MessageSquare className="h-3 w-3" />批注
        </button>
        <button type="button" onClick={() => void onUpdateParagraph(paragraph.id, { is_bookmarked: !paragraph.is_bookmarked })} className={`inline-flex items-center rounded-md px-1.5 py-1 hover:bg-black/5 ${paragraph.is_bookmarked ? 'text-amber-500' : ''}`}>
          <Bookmark className={`h-3 w-3 ${paragraph.is_bookmarked ? 'fill-amber-400' : ''}`} />
        </button>
        {paragraph.model && (
          <span className="ml-auto hidden rounded bg-black/[0.04] px-1.5 py-0.5 text-[10px] opacity-70 sm:inline">
            {paragraph.model}
          </span>
        )}
      </div>
    </article>
  );
};
