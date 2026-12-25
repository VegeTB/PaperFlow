import React from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type {
  DisplayMode,
  ReaderPreferences,
  ReadingTheme,
  TranslationStyle,
} from '../../types';

interface ReaderToolbarProps {
  prefs: ReaderPreferences;
  showStylePanel: boolean;
  onUpdatePrefs: (patch: Partial<ReaderPreferences>) => void;
  onToggleStylePanel: () => void;
  extraRight?: React.ReactNode;
}

export const ReaderToolbar: React.FC<ReaderToolbarProps> = ({
  prefs,
  showStylePanel,
  onUpdatePrefs,
  onToggleStylePanel,
  extraRight,
}) => {
  const displayModes: Array<{ id: DisplayMode; label: string }> = [
    { id: 'bilingual', label: '双语对照' },
    { id: 'translation', label: '仅译文' },
    { id: 'original', label: '仅原文' },
    { id: 'click', label: '点击显译' },
  ];

  const transStyles: Array<{ id: TranslationStyle; label: string }> = [
    { id: 'border', label: '左侧竖线' },
    { id: 'card', label: '淡色卡片' },
    { id: 'underline', label: '虚线下划线' },
    { id: 'muted', label: '柔和副色' },
  ];

  const themes: Array<{ id: ReadingTheme; label: string; dot: string }> = [
    { id: 'light', label: '纯白', dot: 'bg-white border-slate-300' },
    { id: 'sepia', label: '护眼', dot: 'bg-[#f3ead6] border-amber-300' },
    { id: 'dark', label: '夜间', dot: 'bg-slate-800 border-slate-600' },
  ];

  return (
    <div className="border-b border-[var(--r-border)] bg-[var(--r-paper)]/95 px-3 py-2 text-xs backdrop-blur-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center rounded-lg bg-black/[0.05] p-0.5">
          {displayModes.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onUpdatePrefs({ displayMode: m.id })}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                prefs.displayMode === m.id
                  ? 'bg-[var(--r-paper)] text-[var(--r-accent)] shadow-2xs'
                  : 'text-[var(--r-muted)] hover:text-[var(--r-text)]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {extraRight}
          <button
            type="button"
            onClick={onToggleStylePanel}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              showStylePanel
                ? 'border-[var(--r-accent)] bg-[var(--r-trans-bg)] text-[var(--r-accent)]'
                : 'border-[var(--r-border)] text-[var(--r-text)] hover:border-[var(--r-accent)]'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            <span className="hidden sm:inline">样式</span>
          </button>
        </div>
      </div>

      {showStylePanel && (
        <div className="mt-2.5 grid grid-cols-1 gap-3 rounded-xl border border-[var(--r-border)] bg-[var(--r-bg)] p-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-[var(--r-muted)]">译文样式（沉浸流模式）</div>
            <div className="flex flex-wrap gap-1">
              {transStyles.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => onUpdatePrefs({ translationStyle: st.id })}
                  className={`rounded-md border px-2 py-1 text-[11px] ${
                    prefs.translationStyle === st.id
                      ? 'border-[var(--r-accent)] bg-[var(--r-trans-bg)] text-[var(--r-accent)]'
                      : 'border-[var(--r-border)] bg-[var(--r-paper)] text-[var(--r-text)]'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 text-[11px] font-medium text-[var(--r-muted)]">阅读主题</div>
            <div className="flex gap-1.5">
              {themes.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onUpdatePrefs({ theme: t.id })}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] ${
                    prefs.theme === t.id
                      ? 'border-[var(--r-accent)] bg-[var(--r-trans-bg)] text-[var(--r-accent)]'
                      : 'border-[var(--r-border)] bg-[var(--r-paper)] text-[var(--r-text)]'
                  }`}
                >
                  <span className={`h-3 w-3 rounded-full border ${t.dot}`} />
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-[var(--r-muted)]">
              <span>字号与字体</span>
              <span>{prefs.fontSize}px</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={13}
                max={22}
                value={prefs.fontSize}
                onChange={(e) => onUpdatePrefs({ fontSize: Number(e.target.value) })}
                className="flex-1 accent-blue-600"
              />
              <button
                type="button"
                onClick={() => onUpdatePrefs({ font: prefs.font === 'sans' ? 'serif' : 'sans' })}
                className="rounded-md border border-[var(--r-border)] bg-[var(--r-paper)] px-2 py-1 text-[11px] text-[var(--r-text)]"
              >
                {prefs.font === 'serif' ? '衬线' : '无衬线'}
              </button>
            </div>
          </div>

          <div className="flex items-center">
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--r-text)]">
              <input
                type="checkbox"
                checked={prefs.skipReferences}
                onChange={(e) => onUpdatePrefs({ skipReferences: e.target.checked })}
                className="rounded border-slate-300 text-blue-600"
              />
              AI 拆分翻译时跳过参考文献正文
            </label>
          </div>
        </div>
      )}
    </div>
  );
};
