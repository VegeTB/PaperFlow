import React, { useEffect, useState } from 'react';
import {
  Bot,
  Highlighter,
  MessageSquare,
  Pencil,
  Plus,
  Quote,
  Trash2,
  Underline,
  X,
} from 'lucide-react';
import type { PdfMark, PdfMarkColor, PdfRect } from '../../api/client';

export interface PdfMarkColorMeta {
  id: PdfMarkColor;
  label: string;
  highlightClass: string;
  underlineClass: string;
  commentClass: string;
  swatchClass: string;
  dotClass: string;
  ringClass: string;
}

export const PDF_MARK_COLORS: PdfMarkColorMeta[] = [
  {
    id: 'amber',
    label: '荧光黄',
    highlightClass: 'bg-amber-300/45 mix-blend-multiply rounded-[2px]',
    underlineClass: 'border-b-2 border-amber-500',
    commentClass: 'bg-amber-300/30 mix-blend-multiply border-b-2 border-dashed border-amber-600 rounded-[2px]',
    swatchClass: 'bg-amber-400',
    dotClass: 'bg-amber-600',
    ringClass: 'ring-amber-600',
  },
  {
    id: 'emerald',
    label: '薄荷绿',
    highlightClass: 'bg-emerald-300/40 mix-blend-multiply rounded-[2px]',
    underlineClass: 'border-b-2 border-emerald-500',
    commentClass: 'bg-emerald-300/28 mix-blend-multiply border-b-2 border-dashed border-emerald-600 rounded-[2px]',
    swatchClass: 'bg-emerald-400',
    dotClass: 'bg-emerald-600',
    ringClass: 'ring-emerald-600',
  },
  {
    id: 'sky',
    label: '天空蓝',
    highlightClass: 'bg-sky-300/42 mix-blend-multiply rounded-[2px]',
    underlineClass: 'border-b-2 border-sky-500',
    commentClass: 'bg-sky-300/28 mix-blend-multiply border-b-2 border-dashed border-sky-600 rounded-[2px]',
    swatchClass: 'bg-sky-400',
    dotClass: 'bg-sky-600',
    ringClass: 'ring-sky-600',
  },
  {
    id: 'rose',
    label: '樱花粉',
    highlightClass: 'bg-rose-300/42 mix-blend-multiply rounded-[2px]',
    underlineClass: 'border-b-2 border-rose-500',
    commentClass: 'bg-rose-300/28 mix-blend-multiply border-b-2 border-dashed border-rose-600 rounded-[2px]',
    swatchClass: 'bg-rose-400',
    dotClass: 'bg-rose-600',
    ringClass: 'ring-rose-600',
  },
  {
    id: 'violet',
    label: '淡紫色',
    highlightClass: 'bg-violet-300/40 mix-blend-multiply rounded-[2px]',
    underlineClass: 'border-b-2 border-violet-500',
    commentClass: 'bg-violet-300/28 mix-blend-multiply border-b-2 border-dashed border-violet-600 rounded-[2px]',
    swatchClass: 'bg-violet-400',
    dotClass: 'bg-violet-600',
    ringClass: 'ring-violet-600',
  },
];

export function getMarkColorMeta(color?: string): PdfMarkColorMeta {
  return PDF_MARK_COLORS.find((c) => c.id === color) || PDF_MARK_COLORS[0];
}

export interface BubbleAnchorPos {
  leftPx: number;
  topPx: number;
  placeBelow: boolean;
}

export function computeBubbleAnchor(
  rects: PdfRect[],
  pageW: number,
  pageH: number
): BubbleAnchorPos {
  if (!rects.length) {
    return { leftPx: pageW / 2, topPx: 40, placeBelow: true };
  }
  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const [x, y, w, h] of rects) {
    if (x < minX) minX = x;
    if (x + w > maxX) maxX = x + w;
    if (y < minY) minY = y;
    if (y + h > maxY) maxY = y + h;
  }
  const rawCenterX = ((minX + maxX) / 2) * pageW;
  const halfMargin = Math.min(185, Math.max(24, pageW / 2));
  const leftPx = Math.max(halfMargin, Math.min(pageW - halfMargin, rawCenterX));
  const placeBelow = minY * pageH < 175;
  const topPx = placeBelow ? maxY * pageH + 10 : minY * pageH - 10;
  return { leftPx, topPx, placeBelow };
}

interface PdfAnnotationBubbleProps {
  mode: 'selection' | 'mark';
  mark?: PdfMark;
  selection?: { page: number; quote: string; rects: PdfRect[] };
  activeColor: PdfMarkColor;
  onChangeActiveColor: (color: PdfMarkColor) => void;
  busy: boolean;
  notesMode: boolean;
  canAskCopilot: boolean;
  dockedBottom?: boolean;
  anchorPos: BubbleAnchorPos | null;
  onCreateMark: (kind: PdfMark['kind'], color: PdfMarkColor, note: string) => void;
  onUpdateMark: (
    markId: string,
    patch: Partial<Pick<PdfMark, 'kind' | 'color' | 'note'>>
  ) => void;
  onDeleteMark: (markId: string) => void;
  onQuoteToNote: (page: number, text: string) => void;
  onAskCopilot: (page: number, text: string) => void;
  onClose: () => void;
}

export const PdfAnnotationBubble: React.FC<PdfAnnotationBubbleProps> = ({
  mode,
  mark,
  selection,
  activeColor,
  onChangeActiveColor,
  busy,
  notesMode,
  canAskCopilot,
  dockedBottom = false,
  anchorPos,
  onCreateMark,
  onUpdateMark,
  onDeleteMark,
  onQuoteToNote,
  onAskCopilot,
  onClose,
}) => {
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');

  // Reset inline editor whenever target switches
  useEffect(() => {
    setEditingNote(false);
    setNoteDraft(mode === 'mark' ? mark?.note || '' : '');
  }, [mode, mark?.id, selection?.page, selection?.quote]);

  // Keep draft synced when mark note updates externally while not editing
  useEffect(() => {
    if (mode === 'mark' && mark && !editingNote) {
      setNoteDraft(mark.note || '');
    }
  }, [mode, mark, editingNote]);

  const currentColor: PdfMarkColor = mode === 'mark' ? (mark?.color || 'amber') : activeColor;
  const pageNum = mode === 'mark' ? mark?.page || 1 : selection?.page || 1;
  const quoteText = mode === 'mark' ? mark?.quote || '' : selection?.quote || '';

  const style: React.CSSProperties | undefined = dockedBottom
    ? undefined
    : anchorPos
      ? {
          left: `${anchorPos.leftPx}px`,
          top: `${anchorPos.topPx}px`,
          transform: anchorPos.placeBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
        }
      : undefined;

  const containerCls = dockedBottom
    ? 'absolute inset-x-2 bottom-3 z-30 mx-auto max-w-[420px] rounded-xl border border-slate-200 bg-white/98 p-2 text-left text-xs text-slate-800 shadow-2xl backdrop-blur-sm'
    : 'absolute z-30 w-max max-w-[min(92vw,370px)] rounded-xl border border-slate-200 bg-white/98 p-2 text-left text-xs text-slate-800 shadow-2xl backdrop-blur-sm';

  const handleMouseDown = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.tagName !== 'TEXTAREA' && target.tagName !== 'INPUT') {
      e.preventDefault();
    }
    e.stopPropagation();
  };

  const handleSaveNote = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = noteDraft.trim();
    if (mode === 'mark' && mark) {
      onUpdateMark(mark.id, { note: trimmed });
      setEditingNote(false);
    } else if (mode === 'selection') {
      onCreateMark('comment', currentColor, trimmed);
    }
  };

  const kindButton = (
    active: boolean,
    label: string,
    title: string,
    onClick: () => void,
    icon: React.ReactNode
  ) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={mode === 'mark' ? active : undefined}
      title={title}
      disabled={busy}
      onClick={onClick}
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition ${
        active
          ? 'bg-teal-100 text-teal-800 ring-1 ring-teal-300'
          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
      } disabled:opacity-40`}
    >
      {icon}
    </button>
  );

  return (
    <div
      role="dialog"
      aria-label={mode === 'mark' ? '批注详情与编辑' : 'PDF 批注工具栏'}
      style={style}
      className={containerCls}
      onMouseDown={handleMouseDown}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Row 1: Actions, Type Switcher & Color Swatches */}
      <div className="flex flex-wrap items-center gap-1">
        {mode === 'selection' ? (
          <>
            {kindButton(
              false,
              '高亮选区',
              '荧光笔高亮（文字底纹）',
              () => onCreateMark('highlight', activeColor, ''),
              <Highlighter size={14} />
            )}
            {kindButton(
              false,
              '下划线标记',
              '下划线标记',
              () => onCreateMark('underline', activeColor, ''),
              <Underline size={14} />
            )}
            {kindButton(
              editingNote,
              '批注选区',
              '添加文本批注',
              () => setEditingNote((v) => !v),
              <MessageSquare size={14} />
            )}
          </>
        ) : mark ? (
          <>
            {kindButton(
              mark.kind === 'highlight',
              '切换为荧光笔',
              '切换为荧光笔（文字底纹）',
              () => onUpdateMark(mark.id, { kind: 'highlight' }),
              <Highlighter size={14} />
            )}
            {kindButton(
              mark.kind === 'underline',
              '切换为下划线',
              '切换为下划线',
              () => onUpdateMark(mark.id, { kind: 'underline' }),
              <Underline size={14} />
            )}
            {kindButton(
              mark.kind === 'comment',
              '切换为批注',
              '切换为文本批注',
              () => {
                onUpdateMark(mark.id, { kind: 'comment' });
                if (!mark.note.trim()) setEditingNote(true);
              },
              <MessageSquare size={14} />
            )}
          </>
        ) : null}

        <span className="mx-0.5 h-4 w-px bg-slate-200" />

        {/* 5 Color Swatches */}
        <div className="flex items-center gap-1" role="group" aria-label="批注颜色">
          {PDF_MARK_COLORS.map((c) => {
            const selected = currentColor === c.id;
            return (
              <button
                key={c.id}
                type="button"
                aria-label={c.label}
                aria-pressed={selected}
                title={c.label}
                disabled={busy}
                onClick={() => {
                  onChangeActiveColor(c.id);
                  if (mode === 'mark' && mark) {
                    onUpdateMark(mark.id, { color: c.id });
                  }
                }}
                className={`h-4 w-4 shrink-0 rounded-full ${c.swatchClass} transition ${
                  selected
                    ? `scale-110 ring-2 ring-offset-1 ${c.ringClass}`
                    : 'opacity-80 hover:scale-105 hover:opacity-100'
                } disabled:opacity-40`}
              />
            );
          })}
        </div>

        <span className="mx-0.5 h-4 w-px bg-slate-200" />

        {notesMode && (
          <button
            type="button"
            aria-label="将选区用作引文"
            title="直接引用到整理笔记"
            onClick={() => onQuoteToNote(pageNum, quoteText)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-teal-700"
          >
            <Quote size={14} />
          </button>
        )}

        {canAskCopilot && (
          <button
            type="button"
            aria-label="用 Copilot 提问选区"
            title="填入 Copilot 提问"
            onClick={() => onAskCopilot(pageNum, quoteText)}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md bg-teal-50 px-1.5 text-[11px] font-medium text-teal-700 hover:bg-teal-100"
          >
            <Bot size={13} />
            <span className="hidden sm:inline">问</span>
          </button>
        )}

        {mode === 'mark' && mark && (
          <button
            type="button"
            aria-label="删除标记"
            title="删除标记"
            disabled={busy}
            onClick={() => onDeleteMark(mark.id)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
          >
            <Trash2 size={14} />
          </button>
        )}

        <button
          type="button"
          aria-label={mode === 'mark' ? '关闭批注气泡' : '取消选区'}
          title={mode === 'mark' ? '关闭' : '取消选区'}
          onClick={onClose}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X size={14} />
        </button>
      </div>

      {/* Row 2: Existing Mark Note Preview or Inline Add/Edit Form */}
      {mode === 'mark' && mark && !editingNote && (
        <div className="mt-2 border-t border-slate-100 pt-1.5">
          {mark.note.trim() ? (
            <div className="flex items-start justify-between gap-2 rounded-lg bg-slate-50 px-2 py-1.5">
              <button
                type="button"
                onClick={() => {
                  setNoteDraft(mark.note);
                  setEditingNote(true);
                }}
                className="min-w-0 flex-1 whitespace-pre-wrap break-words text-left text-[12px] leading-relaxed text-slate-700 hover:text-slate-950"
              >
                {mark.note}
              </button>
              <button
                type="button"
                aria-label="编辑批注"
                title="编辑批注"
                onClick={() => {
                  setNoteDraft(mark.note);
                  setEditingNote(true);
                }}
                className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-teal-700"
              >
                <Pencil size={12} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              aria-label="添加文本注释"
              onClick={() => {
                setNoteDraft('');
                setEditingNote(true);
              }}
              className="inline-flex w-full items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-teal-700 hover:bg-teal-50"
            >
              <Plus size={12} />
              添加文本注释
            </button>
          )}
        </div>
      )}

      {editingNote && (
        <form onSubmit={handleSaveNote} className="mt-2 space-y-1.5 border-t border-slate-100 pt-2">
          <textarea
            aria-label="PDF 批注内容"
            autoFocus
            rows={3}
            maxLength={4000}
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                handleSaveNote();
              } else if (e.key === 'Escape') {
                e.stopPropagation();
                setEditingNote(false);
              }
            }}
            placeholder="输入文本注释（Ctrl+Enter 保存）…"
            className="w-full min-w-[230px] resize-none rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs leading-relaxed text-slate-800 outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500/20"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setEditingNote(false)}
              className="rounded-md px-2 py-1 text-[11px] text-slate-500 hover:bg-slate-100"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-teal-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-teal-700 disabled:opacity-40"
            >
              保存批注
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
