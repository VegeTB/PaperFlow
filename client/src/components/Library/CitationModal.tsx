import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookMarked,
  Check,
  Copy,
  FileDown,
  Loader2,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { api, triggerBlobDownload } from '../../api/client';
import type { Paper } from '../../types';
import {
  CITATION_STYLES,
  CITATION_STYLE_GROUPS,
  CITATION_STYLE_STORAGE_KEY,
  buildBibtex,
  buildRis,
  copyRichBibliography,
  formatCitation,
  formatCombinedInText,
  loadSavedCitationStyle,
  parseAuthors,
  type CitationStyleGroup,
  type CitationStyleId,
} from '../../utils/citations';

interface CitationModalProps {
  open: boolean;
  initialPapers: Paper[];
  allPapers: Paper[];
  onClose: () => void;
}

type ViewTab = 'formatted' | 'bibtex' | 'ris';
type SortMode = 'manual' | 'author' | 'year_desc' | 'year_asc';

export const CitationModal: React.FC<CitationModalProps> = ({
  open,
  initialPapers,
  allPapers,
  onClose,
}) => {
  const [styleId, setStyleId] = useState<CitationStyleId>(() => loadSavedCitationStyle());
  const [styleGroup, setStyleGroup] = useState<'all' | CitationStyleGroup>('all');
  const [styleQuery, setStyleQuery] = useState('');
  const [tab, setTab] = useState<ViewTab>('formatted');
  const [sortMode, setSortMode] = useState<SortMode>('manual');
  const [includeDoi, setIncludeDoi] = useState(true);
  const [orderedIds, setOrderedIds] = useState<string[]>([]);
  const [addPaperId, setAddPaperId] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [exportingDocx, setExportingDocx] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setOrderedIds(initialPapers.map((p) => p.id));
      setSortMode('manual');
      setTab('formatted');
      setAddPaperId('');
      setError('');
    }
  }, [open, initialPapers]);

  useEffect(() => {
    try {
      localStorage.setItem(CITATION_STYLE_STORAGE_KEY, styleId);
    } catch {
      // ignore
    }
  }, [styleId]);

  const paperMap = useMemo(() => {
    const m = new Map<string, Paper>();
    for (const p of allPapers) m.set(p.id, p);
    for (const p of initialPapers) if (!m.has(p.id)) m.set(p.id, p);
    return m;
  }, [allPapers, initialPapers]);

  const selectedPapers = useMemo(() => {
    const list = orderedIds
      .map((id) => paperMap.get(id))
      .filter((p): p is Paper => Boolean(p));
    if (sortMode === 'manual') return list;
    const copy = [...list];
    if (sortMode === 'author') {
      copy.sort((a, b) => {
        const aa = parseAuthors(a.authors || '')[0]?.family || a.title || '';
        const bb = parseAuthors(b.authors || '')[0]?.family || b.title || '';
        return aa.localeCompare(bb, 'zh-CN');
      });
    } else if (sortMode === 'year_desc') {
      copy.sort((a, b) => (b.year || '').localeCompare(a.year || ''));
    } else if (sortMode === 'year_asc') {
      copy.sort((a, b) => (a.year || '').localeCompare(b.year || ''));
    }
    return copy;
  }, [orderedIds, paperMap, sortMode]);

  const availableToAdd = useMemo(
    () => allPapers.filter((p) => !orderedIds.includes(p.id)),
    [allPapers, orderedIds]
  );

  const formattedItems = useMemo(
    () =>
      selectedPapers.map((p, idx) =>
        formatCitation(p, styleId, idx + 1, { includeDoi })
      ),
    [selectedPapers, styleId, includeDoi]
  );

  const styleMeta = useMemo(
    () => CITATION_STYLES.find((s) => s.id === styleId) || CITATION_STYLES[0],
    [styleId]
  );

  const combinedInText = useMemo(
    () => formatCombinedInText(formattedItems, styleId),
    [formattedItems, styleId]
  );

  const bibtexText = useMemo(() => buildBibtex(selectedPapers), [selectedPapers]);
  const risText = useMemo(() => buildRis(selectedPapers), [selectedPapers]);

  const visibleStyles = useMemo(() => {
    const q = styleQuery.trim().toLowerCase();
    return CITATION_STYLES.filter((s) => {
      if (styleGroup !== 'all' && s.group !== styleGroup) return false;
      if (!q) return true;
      return (
        s.label.toLowerCase().includes(q) ||
        s.shortLabel.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q)
      );
    });
  }, [styleGroup, styleQuery]);

  if (!open) return null;

  const flashCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
  };

  const handleMove = (paperId: string, dir: -1 | 1) => {
    setSortMode('manual');
    const curIds = selectedPapers.map((p) => p.id);
    const idx = curIds.indexOf(paperId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= curIds.length) return;
    [curIds[idx], curIds[target]] = [curIds[target], curIds[idx]];
    setOrderedIds(curIds);
  };

  const handleRemove = (paperId: string) => {
    setOrderedIds((prev) => prev.filter((id) => id !== paperId));
  };

  const handleAddPaper = (id: string) => {
    if (!id || orderedIds.includes(id)) return;
    setOrderedIds((prev) => [...prev, id]);
    setAddPaperId('');
  };

  const handleCopyRichAll = async () => {
    if (formattedItems.length === 0) return;
    try {
      await copyRichBibliography(formattedItems);
      flashCopied('rich');
    } catch {
      setError('复制失败，请检查浏览器剪贴板权限');
    }
  };

  const handleCopyPlain = async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      flashCopied(key);
    } catch {
      setError('复制失败，请手动选中复制');
    }
  };

  const handleExportDocx = async () => {
    if (formattedItems.length === 0 || exportingDocx) return;
    setExportingDocx(true);
    setError('');
    try {
      await api.exportBibliographyDocx({
        styleName: styleMeta.label,
        heading: '参考文献',
        entries: formattedItems.map((it) => ({ segments: it.segments })),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出 Word 失败');
    } finally {
      setExportingDocx(false);
    }
  };

  const handleDownloadCode = (kind: 'bib' | 'ris') => {
    const content = kind === 'bib' ? bibtexText : risText;
    const mime = kind === 'bib' ? 'application/x-bibtex;charset=utf-8' : 'application/x-research-info-systems;charset=utf-8';
    triggerBlobDownload(`paperflow_references.${kind}`, new Blob([content], { type: mime }));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-3 backdrop-blur-xs sm:p-5"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="参考文献格式化与导出"
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-teal-600 text-white">
              <BookMarked size={15} />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-slate-900">
                参考文献格式化与导出
              </h2>
              <p className="truncate text-[11px] text-slate-500">
                {styleMeta.description}
              </p>
            </div>
            <span className="shrink-0 rounded-full bg-teal-100 px-2 py-0.5 text-[11px] font-medium text-teal-800">
              {selectedPapers.length} 篇
            </span>
          </div>
          <button
            type="button"
            aria-label="关闭参考文献窗口"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
          >
            <X size={16} />
          </button>
        </header>

        {/* Style Switcher */}
        <div className="shrink-0 space-y-2 border-b border-slate-200 bg-white px-4 py-2.5 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {CITATION_STYLE_GROUPS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setStyleGroup(g.id)}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                    styleGroup === g.id
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={styleQuery}
              onChange={(e) => setStyleQuery(e.target.value)}
              placeholder="筛选期刊/格式..."
              className="w-36 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] outline-none focus:border-teal-500 focus:bg-white"
            />
          </div>
          <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
            {visibleStyles.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={styleId === s.id}
                title={s.label}
                onClick={() => setStyleId(s.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  styleId === s.id
                    ? 'bg-teal-600 text-white shadow-2xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200/80 hover:text-slate-900'
                }`}
              >
                {s.shortLabel}
              </button>
            ))}
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-2 text-xs sm:px-5">
          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-0.5">
            {(
              [
                { id: 'formatted', label: '格式化文献表' },
                { id: 'bibtex', label: 'BibTeX (.bib)' },
                { id: 'ris', label: 'RIS (.ris)' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  tab === t.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="参考文献排序方式"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700 outline-none focus:border-teal-500"
            >
              <option value="manual">手动顺序</option>
              <option value="author">按作者 A-Z</option>
              <option value="year_desc">年份从新到旧</option>
              <option value="year_asc">年份从旧到新</option>
            </select>

            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600">
              <input
                type="checkbox"
                checked={includeDoi}
                onChange={(e) => setIncludeDoi(e.target.checked)}
                className="rounded border-slate-300 text-teal-600"
              />
              包含 DOI/链接
            </label>

            {availableToAdd.length > 0 && (
              <div className="flex items-center gap-1">
                <select
                  aria-label="添加文献到列表"
                  value={addPaperId}
                  onChange={(e) => {
                    const id = e.target.value;
                    if (id) handleAddPaper(id);
                  }}
                  className="max-w-[165px] rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700 outline-none focus:border-teal-500"
                >
                  <option value="">+ 添加文献…</option>
                  {availableToAdd.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title.slice(0, 32)}
                    </option>
                  ))}
                </select>
                <Plus size={12} className="hidden text-slate-400" />
              </div>
            )}
          </div>
        </div>

        {/* Content Body */}
        <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50/40 p-4 sm:p-5">
          {selectedPapers.length === 0 ? (
            <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white text-xs text-slate-400">
              当前列表为空，可从右上角「+ 添加文献」选择需要引用的论文
            </div>
          ) : tab === 'formatted' ? (
            <div className="space-y-2.5">
              {formattedItems.map((item, idx) => (
                <div
                  key={item.paperId}
                  className="group rounded-xl border border-slate-200 bg-white p-3 transition hover:border-teal-300"
                >
                  <p
                    className="text-[13px] leading-relaxed text-slate-900"
                    style={{
                      paddingLeft: '1.8em',
                      textIndent: '-1.8em',
                      fontFamily: "'Times New Roman', 'SimSun', Georgia, serif",
                    }}
                  >
                    {item.segments.map((seg, si) =>
                      seg.italic ? (
                        <em key={si} className="italic">
                          {seg.text}
                        </em>
                      ) : seg.bold ? (
                        <strong key={si}>{seg.text}</strong>
                      ) : (
                        <React.Fragment key={si}>{seg.text}</React.Fragment>
                      )
                    )}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-1.5 text-[11px]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleCopyPlain(item.inText, `intext-${item.paperId}`)}
                        title="点击复制文中引用标记"
                        className="inline-flex items-center gap-1 rounded bg-teal-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-teal-800 hover:bg-teal-100"
                      >
                        {copiedKey === `intext-${item.paperId}` ? (
                          <>
                            <Check size={10} /> 已复制 {item.inText}
                          </>
                        ) : (
                          <>文中引用：{item.inText}</>
                        )}
                      </button>
                      {item.missingFields.map((mf) => (
                        <span
                          key={mf}
                          className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700"
                        >
                          {mf}
                        </span>
                      ))}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleCopyPlain(item.plainText, `one-${item.paperId}`)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100"
                      >
                        {copiedKey === `one-${item.paperId}` ? (
                          <Check size={11} className="text-emerald-600" />
                        ) : (
                          <Copy size={11} />
                        )}
                        复制本条
                      </button>
                      <button
                        type="button"
                        aria-label="上移"
                        disabled={idx === 0}
                        onClick={() => handleMove(item.paperId, -1)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                      >
                        <ArrowUp size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label="下移"
                        disabled={idx === formattedItems.length - 1}
                        onClick={() => handleMove(item.paperId, 1)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                      >
                        <ArrowDown size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label="移出列表"
                        onClick={() => handleRemove(item.paperId)}
                        className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <textarea
              readOnly
              aria-label={tab === 'bibtex' ? 'BibTeX 内容' : 'RIS 内容'}
              value={tab === 'bibtex' ? bibtexText : risText}
              className="h-80 w-full resize-none rounded-xl border border-slate-200 bg-white p-3 font-mono text-xs leading-relaxed text-slate-800 outline-none"
            />
          )}
        </div>

        {error && (
          <p role="alert" className="shrink-0 border-t border-rose-100 bg-rose-50 px-5 py-1.5 text-xs text-rose-700">
            {error}
          </p>
        )}

        {/* Footer Export Bar */}
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-1.5">
            {tab === 'formatted' ? (
              <>
                <button
                  type="button"
                  disabled={formattedItems.length === 0}
                  onClick={() => void handleCopyRichAll()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3 py-2 text-xs font-medium text-white shadow-xs transition hover:bg-teal-700 disabled:opacity-40"
                >
                  {copiedKey === 'rich' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === 'rich' ? '已复制（可直接粘贴至 Word）' : '复制到 Word（带格式）'}
                </button>
                <button
                  type="button"
                  disabled={formattedItems.length === 0}
                  onClick={() =>
                    void handleCopyPlain(
                      formattedItems.map((it) => it.plainText).join('\n'),
                      'plain'
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  {copiedKey === 'plain' ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
                  复制纯文本
                </button>
                <button
                  type="button"
                  disabled={!combinedInText}
                  onClick={() => void handleCopyPlain(combinedInText, 'combined')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  title={`复制合并文中引用：${combinedInText}`}
                >
                  {copiedKey === 'combined' ? (
                    <Check size={13} className="text-emerald-600" />
                  ) : (
                    <span>{combinedInText}</span>
                  )}
                  <span className="text-slate-500">
                    {copiedKey === 'combined' ? '已复制引用' : '复制引用号'}
                  </span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() =>
                  void handleCopyPlain(tab === 'bibtex' ? bibtexText : risText, 'code')
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3 py-2 text-xs font-medium text-white hover:bg-teal-700"
              >
                {copiedKey === 'code' ? <Check size={14} /> : <Copy size={14} />}
                {copiedKey === 'code' ? '已复制' : `复制 ${tab === 'bibtex' ? 'BibTeX' : 'RIS'}`}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={formattedItems.length === 0 || exportingDocx}
              onClick={() => void handleExportDocx()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-medium text-teal-800 hover:bg-teal-100 disabled:opacity-40"
            >
              {exportingDocx ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <FileDown size={14} />
              )}
              导出 Word (.docx)
            </button>
            <button
              type="button"
              disabled={selectedPapers.length === 0}
              onClick={() => handleDownloadCode('bib')}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              .bib
            </button>
            <button
              type="button"
              disabled={selectedPapers.length === 0}
              onClick={() => handleDownloadCode('ris')}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              .ris
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
