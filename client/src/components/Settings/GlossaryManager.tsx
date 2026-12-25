import React, { useEffect, useState } from 'react';
import { Check, Loader2, Plus, Trash2 } from 'lucide-react';
import { api } from '../../api/client';
import type { GlossaryItem, TranslationSettings } from '../../types';

interface GlossaryManagerProps {
  paperId?: string;
}

export const GlossaryManager: React.FC<GlossaryManagerProps> = ({ paperId }) => {
  const [settings, setSettings] = useState<TranslationSettings | null>(null);
  const [targetLang, setTargetLang] = useState('zh-CN');
  const [preset, setPreset] = useState('academic_accurate');
  const [customPrompt, setCustomPrompt] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);

  const [glossary, setGlossary] = useState<GlossaryItem[]>([]);
  const [sourceTerm, setSourceTerm] = useState('');
  const [targetTerm, setTargetTerm] = useState('');
  const [scopePaper, setScopePaper] = useState(false);

  const load = async () => {
    const [s, g] = await Promise.all([api.getSettings(), api.listGlossary(paperId)]);
    setSettings(s);
    setTargetLang(s.target_lang || 'zh-CN');
    setPreset(s.prompt_preset || 'academic_accurate');
    setCustomPrompt(s.custom_prompt || '');
    setGlossary(g);
  };

  useEffect(() => {
    void load();
  }, [paperId]);

  const handleSaveSettings = async () => {
    setSaving(true);
    setSavedFlag(false);
    try {
      await api.saveSettings({
        target_lang: targetLang,
        prompt_preset: preset,
        custom_prompt: customPrompt,
      });
      setSavedFlag(true);
      setTimeout(() => setSavedFlag(false), 2000);
    } finally {
      setSaving(false);
    }
  };

  const handleAddTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceTerm.trim() || !targetTerm.trim()) return;
    await api.addGlossary({
      source_term: sourceTerm.trim(),
      target_term: targetTerm.trim(),
      paper_id: scopePaper && paperId ? paperId : '',
    });
    setSourceTerm('');
    setTargetTerm('');
    setGlossary(await api.listGlossary(paperId));
  };

  const handleDeleteTerm = async (id: string) => {
    await api.deleteGlossary(id);
    setGlossary((prev) => prev.filter((item) => item.id !== id));
  };

  return (
    <div className="space-y-6">
      {/* Prompt & Language */}
      <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
        <h3 className="text-sm font-semibold text-slate-900">翻译风格与提示词</h3>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {settings?.presets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPreset(p.id)}
              className={`rounded-xl border p-3 text-left transition ${
                preset === p.id && !customPrompt.trim()
                  ? 'border-blue-500 bg-blue-50 text-blue-900'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
              }`}
            >
              <div className="text-xs font-semibold">{p.label}</div>
              <div className="mt-0.5 text-[11px] opacity-75">{p.description}</div>
            </button>
          ))}
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-700">目标语言</label>
          <select
            value={targetLang}
            onChange={(e) => setTargetLang(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-blue-500 sm:w-56"
          >
            <option value="zh-CN">简体中文 (zh-CN)</option>
            <option value="zh-TW">繁體中文 (zh-TW)</option>
            <option value="en">English (en)</option>
            <option value="ja">日本語 (ja)</option>
          </select>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-700">
            自定义 System Prompt（留空则使用上方预设）
          </label>
          <textarea
            rows={4}
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            placeholder="例如：你是一名机器人控制领域专家，请将以下段落翻译为简洁准确的中文..."
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-blue-500"
          />
        </div>

        <div className="flex items-center justify-end gap-2">
          {savedFlag && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-600">
              <Check className="h-3.5 w-3.5" />
              已保存
            </span>
          )}
          <button
            type="button"
            onClick={handleSaveSettings}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            保存翻译偏好
          </button>
        </div>
      </div>

      {/* Glossary */}
      <div className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">学术术语表（Glossary）</h3>
          <p className="text-xs text-slate-500">
            段落中出现匹配术语时，会自动注入 AI 提示词，保证全文译名统一。
          </p>
        </div>

        <form onSubmit={handleAddTerm} className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={sourceTerm}
            onChange={(e) => setSourceTerm(e.target.value)}
            placeholder="英文术语 (如 Transformer)"
            className="min-w-[140px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-blue-500"
          />
          <input
            type="text"
            value={targetTerm}
            onChange={(e) => setTargetTerm(e.target.value)}
            placeholder="固定译法 (如 Transformer 架构)"
            className="min-w-[140px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs outline-none focus:border-blue-500"
          />
          {paperId && (
            <label className="flex items-center gap-1 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={scopePaper}
                onChange={(e) => setScopePaper(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              仅本篇
            </label>
          )}
          <button
            type="submit"
            className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5" />
            添加
          </button>
        </form>

        {glossary.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400">
            暂无术语对照条目
          </div>
        ) : (
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
            {glossary.map((g) => (
              <div key={g.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-800">{g.source_term}</span>
                  <span className="text-slate-400">→</span>
                  <span className="text-blue-700">{g.target_term}</span>
                  {g.paper_id && (
                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-700">
                      当前论文
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteTerm(g.id)}
                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
