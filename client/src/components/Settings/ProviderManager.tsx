import React, { useState } from 'react';
import {
  Check,
  Loader2,
  Pencil,
  Plus,
  Star,
  Trash2,
  Zap,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { api } from '../../api/client';
import { isMtProtocol, type ProtocolType, type Provider } from '../../types';

interface ProviderManagerProps {
  providers: Provider[];
  onRefresh: () => Promise<void>;
}

const PROTOCOL_LABELS: Record<ProtocolType, string> = {
  openai_responses: 'OpenAI Responses',
  openai_chat: 'OpenAI Chat 兼容',
  anthropic: 'Anthropic Messages',
  gemini: 'Google Gemini',
  google_translate: 'Google 翻译',
  bing_translate: 'Bing 微软翻译',
  baidu_translate: '百度翻译 API',
  youdao_translate: '有道智云翻译',
  mymemory_translate: 'MyMemory 翻译',
  deepl_translate: 'DeepL 翻译',
  libre_translate: 'LibreTranslate',
};

interface Template {
  label: string;
  protocol: ProtocolType;
  base_url: string;
  model: string;
  hint: string;
}

const AI_TEMPLATES: Template[] = [
  {
    label: 'OpenAI Responses',
    protocol: 'openai_responses',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
    hint: 'POST /responses（支持官方及兼容中转站）',
  },
  {
    label: 'Anthropic Messages',
    protocol: 'anthropic',
    base_url: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    hint: 'POST /v1/messages（支持 Claude 官方及中转）',
  },
  {
    label: 'Chat 兼容 / 中转 / DeepSeek',
    protocol: 'openai_chat',
    base_url: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    hint: '兼容 OneAPI / NewAPI / OpenRouter / Ollama',
  },
  {
    label: 'Google Gemini',
    protocol: 'gemini',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
    hint: '原生 streamGenerateContent?alt=sse',
  },
];

const MT_TEMPLATES: Template[] = [
  {
    label: 'Google 翻译（免密钥）',
    protocol: 'google_translate',
    base_url: 'https://translate.googleapis.com/translate_a/single',
    model: 'google-free',
    hint: '免 API Key，权威稳定，需服务器可访问 Google',
  },
  {
    label: 'Bing 微软翻译（免密钥）',
    protocol: 'bing_translate',
    base_url: 'https://api-edge.cognitive.microsofttranslator.com',
    model: 'bing-edge-free',
    hint: '默认免密钥直连 Edge 通道；填入 Key 自动切 Azure 官方',
  },
  {
    label: 'MyMemory 翻译（免密钥）',
    protocol: 'mymemory_translate',
    base_url: 'https://api.mymemory.translated.net/get',
    model: 'mymemory-free',
    hint: '开源翻译记忆库，免 Key 每日 5000 字（填邮箱提升至 5 万）',
  },
  {
    label: 'DeepL Free（高质量）',
    protocol: 'deepl_translate',
    base_url: 'https://api-free.deepl.com/v2/translate',
    model: 'deepl-free',
    hint: '免费计划 50 万字符/月，学术语感极佳',
  },
  {
    label: '百度翻译开放平台',
    protocol: 'baidu_translate',
    base_url: 'https://fanyi-api.baidu.com/api/trans/vip/translate',
    model: '',
    hint: '国内直连极快，个人免费 100 万字符/月（填 APP ID + 密钥）',
  },
  {
    label: '有道智云翻译',
    protocol: 'youdao_translate',
    base_url: 'https://openapi.youdao.com/api',
    model: '',
    hint: '国内直连稳定（填应用 ID appKey + 应用密钥 appSecret）',
  },
  {
    label: 'LibreTranslate（开源）',
    protocol: 'libre_translate',
    base_url: 'https://libretranslate.com/translate',
    model: 'libretranslate',
    hint: '开源可自建翻译引擎，无厂商锁定',
  },
];

const ALL_TEMPLATES: Template[] = [...AI_TEMPLATES, ...MT_TEMPLATES];

interface FormState {
  id?: string;
  name: string;
  protocol: ProtocolType;
  base_url: string;
  api_key: string;
  model: string;
  headers_json: string;
  temperature: string;
  max_tokens: string;
  is_default: boolean;
}

const EMPTY_FORM: FormState = {
  name: '',
  protocol: 'openai_responses',
  base_url: 'https://api.openai.com/v1',
  api_key: '',
  model: 'gpt-4.1-mini',
  headers_json: '{}',
  temperature: '0.3',
  max_tokens: '2048',
  is_default: true,
};

export const ProviderManager: React.FC<ProviderManagerProps> = ({ providers, onRefresh }) => {
  const [editing, setEditing] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [formError, setFormError] = useState('');

  const startNew = (tpl?: Template) => {
    setFormError('');
    setEditing({
      ...EMPTY_FORM,
      name: tpl ? tpl.label : '',
      protocol: tpl ? tpl.protocol : 'openai_responses',
      base_url: tpl ? tpl.base_url : 'https://api.openai.com/v1',
      model: tpl ? tpl.model : 'gpt-4.1-mini',
      is_default: providers.length === 0,
    });
  };

  const startEdit = (p: Provider) => {
    setFormError('');
    setEditing({
      id: p.id,
      name: p.name,
      protocol: p.protocol,
      base_url: p.base_url,
      api_key: '',
      model: p.model,
      headers_json: p.headers_json || '{}',
      temperature: p.temperature !== null && p.temperature !== undefined ? String(p.temperature) : '0.3',
      max_tokens: String(p.max_tokens || 2048),
      is_default: p.is_default,
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const isMt = isMtProtocol(editing.protocol);
    if (!editing.name.trim() || !editing.base_url.trim()) {
      setFormError('请填写显示名称和接口地址');
      return;
    }
    if ((editing.protocol === 'baidu_translate' || editing.protocol === 'youdao_translate') && !editing.model.trim()) {
      setFormError(editing.protocol === 'baidu_translate' ? '请填写百度翻译 APP ID' : '请填写有道应用 ID (appKey)');
      return;
    }
    if (!isMt && !editing.model.trim()) {
      setFormError('请填写模型 ID');
      return;
    }
    if (
      !editing.id &&
      (editing.protocol === 'baidu_translate' ||
        editing.protocol === 'youdao_translate' ||
        editing.protocol === 'deepl_translate') &&
      !editing.api_key.trim()
    ) {
      setFormError('请填写密钥 / Auth Key');
      return;
    }
    if (editing.headers_json.trim()) {
      try {
        const parsed = JSON.parse(editing.headers_json);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error();
        }
      } catch {
        setFormError('自定义 Headers 必须是合法 JSON 对象，例如 {"X-Foo": "bar"}');
        return;
      }
    }
    setSaving(true);
    setFormError('');
    try {
      const payload = {
        name: editing.name.trim(),
        protocol: editing.protocol,
        base_url: editing.base_url.trim(),
        api_key: editing.api_key.trim(),
        model: editing.model.trim(),
        headers_json: editing.headers_json.trim() || '{}',
        temperature: editing.temperature === '' ? null : Number(editing.temperature),
        max_tokens: Number(editing.max_tokens) || 2048,
        is_default: editing.is_default,
      };
      if (editing.id) {
        await api.updateProvider(editing.id, payload);
      } else {
        await api.createProvider(payload);
      }
      await onRefresh();
      setEditing(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleTestDraft = async () => {
    if (!editing) return;
    setTestingId('__draft__');
    setTestResult((prev) => {
      const n = { ...prev };
      delete n.__draft__;
      return n;
    });
    try {
      const r = await api.testProviderDraft({
        id: editing.id,
        protocol: editing.protocol,
        base_url: editing.base_url.trim(),
        api_key: editing.api_key.trim(),
        model: editing.model.trim(),
        headers_json: editing.headers_json.trim() || '{}',
      });
      setTestResult((prev) => ({
        ...prev,
        __draft__: r.ok
          ? { ok: true, msg: `连通成功 (${r.latencyMs}ms) · 回复: ${r.reply}` }
          : { ok: false, msg: r.error || '连通失败' },
      }));
    } catch (err) {
      setTestResult((prev) => ({
        ...prev,
        __draft__: { ok: false, msg: err instanceof Error ? err.message : '测试失败' },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleTestSaved = async (p: Provider) => {
    setTestingId(p.id);
    try {
      const r = await api.testProvider(p.id);
      setTestResult((prev) => ({
        ...prev,
        [p.id]: r.ok
          ? { ok: true, msg: `成功 (${r.latencyMs}ms): ${r.reply}` }
          : { ok: false, msg: r.error || '失败' },
      }));
    } catch (err) {
      setTestResult((prev) => ({
        ...prev,
        [p.id]: { ok: false, msg: err instanceof Error ? err.message : '测试失败' },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleSetDefault = async (p: Provider) => {
    await api.updateProvider(p.id, { is_default: true });
    await onRefresh();
  };

  const handleDelete = async (p: Provider) => {
    if (!confirm(`确定删除模型配置「${p.name}」吗？`)) return;
    await api.deleteProvider(p.id);
    await onRefresh();
  };

  return (
    <div className="space-y-5">
      {!editing && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">已配置的翻译与 AI 接口</h3>
              <p className="text-xs text-slate-500">
                支持 AI 大模型（用于智能拆分/高质量翻译/Copilot）及 7 种非 AI 传统翻译引擎（免费或官方 API，零 Token 成本）。
              </p>
            </div>
            <button
              type="button"
              onClick={() => startNew()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-700"
            >
              <Plus className="h-3.5 w-3.5" />
              添加接口
            </button>
          </div>

          <div className="space-y-3">
            <div>
              <h4 className="mb-1.5 text-[11px] font-semibold text-slate-500">AI 大模型接口（翻译 + 拆分 + Copilot）</h4>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {AI_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => startNew(tpl)}
                    className="flex flex-col items-start rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-3 text-left transition hover:border-blue-400 hover:bg-blue-50/50"
                  >
                    <span className="text-xs font-semibold text-slate-800">+ {tpl.label}</span>
                    <span className="mt-0.5 text-[11px] text-slate-500">{tpl.hint}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <h4 className="mb-1.5 text-[11px] font-semibold text-teal-700">非 AI 传统翻译引擎（免费 / 官方 API，省 Token）</h4>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {MT_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => startNew(tpl)}
                    className="flex flex-col items-start rounded-xl border border-dashed border-teal-300 bg-teal-50/40 p-3 text-left transition hover:border-teal-500 hover:bg-teal-50"
                  >
                    <span className="text-xs font-semibold text-teal-900">+ {tpl.label}</span>
                    <span className="mt-0.5 text-[11px] text-slate-500">{tpl.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {providers.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
              尚未添加任何 AI 模型接口。点击上方模板快速添加一个即可开始沉浸式翻译。
            </div>
          ) : (
            <div className="space-y-2.5">
              {providers.map((p) => {
                const tr = testResult[p.id];
                return (
                  <div
                    key={p.id}
                    className={`rounded-xl border p-3.5 transition ${
                      p.is_default ? 'border-blue-300 bg-blue-50/30' : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                              isMtProtocol(p.protocol)
                                ? 'bg-teal-100 text-teal-800'
                                : 'bg-indigo-100 text-indigo-700'
                            }`}
                          >
                            {isMtProtocol(p.protocol) ? '非AI翻译' : 'AI'}
                          </span>
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                            {PROTOCOL_LABELS[p.protocol]}
                          </span>
                          {p.is_default && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                              <Star className="h-3 w-3 fill-blue-600 text-blue-600" />
                              默认
                            </span>
                          )}
                        </div>
                        <div className="mt-1 truncate text-xs text-slate-500">
                          模型: <code className="text-slate-700">{p.model}</code> · 地址:{' '}
                          <span className="text-slate-600">{p.base_url}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          Key: {p.has_api_key ? p.api_key_masked : '未设置（本地 Ollama 可留空）'}
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        {!p.is_default && (
                          <button
                            type="button"
                            onClick={() => handleSetDefault(p)}
                            title="设为默认"
                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
                          >
                            设为默认
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleTestSaved(p)}
                          disabled={testingId === p.id}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                        >
                          {testingId === p.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Zap className="h-3.5 w-3.5 text-amber-500" />
                          )}
                          测试
                        </button>
                        <button
                          type="button"
                          onClick={() => startEdit(p)}
                          title="编辑"
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(p)}
                          title="删除"
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {tr && (
                      <div
                        className={`mt-2 flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-xs ${
                          tr.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                        }`}
                      >
                        {tr.ok ? (
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="break-all">{tr.msg}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {editing && (
        <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-slate-200 bg-slate-50/50 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              {editing.id ? '编辑 AI 模型接口' : '新增 AI 模型接口'}
            </h3>
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="text-xs text-slate-500 hover:text-slate-800"
            >
              返回列表
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">显示名称</label>
              <input
                type="text"
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="如：我的 Claude 中转 / GPT-4.1 Mini"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">协议 / 翻译引擎</label>
              <select
                value={editing.protocol}
                onChange={(e) => {
                  const protocol = e.target.value as ProtocolType;
                  const tpl = ALL_TEMPLATES.find((t) => t.protocol === protocol);
                  setEditing({
                    ...editing,
                    protocol,
                    ...(tpl && !editing.id ? { base_url: tpl.base_url, model: tpl.model } : {}),
                  });
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500"
              >
                <optgroup label="AI 大模型接口">
                  <option value="openai_responses">OpenAI Responses (/responses)</option>
                  <option value="openai_chat">OpenAI Chat 兼容 (/chat/completions)</option>
                  <option value="anthropic">Anthropic Messages (/v1/messages)</option>
                  <option value="gemini">Google Gemini (streamGenerateContent)</option>
                </optgroup>
                <optgroup label="非 AI 传统翻译引擎">
                  <option value="google_translate">Google 翻译（免密钥）</option>
                  <option value="bing_translate">Bing 微软翻译（免密钥 / 可填 Azure Key）</option>
                  <option value="mymemory_translate">MyMemory 翻译（免密钥 / 可填邮箱）</option>
                  <option value="deepl_translate">DeepL 翻译（Auth Key）</option>
                  <option value="baidu_translate">百度翻译开放平台（APP ID + 密钥）</option>
                  <option value="youdao_translate">有道智云翻译（appKey + appSecret）</option>
                  <option value="libre_translate">LibreTranslate（开源引擎）</option>
                </optgroup>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Base URL（无需手动加末尾路径，自动补全并避免重复）
            </label>
            <input
              type="text"
              value={editing.base_url}
              onChange={(e) => setEditing({ ...editing, base_url: e.target.value })}
              placeholder="https://api.openai.com/v1"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs outline-none focus:border-blue-500"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {editing.protocol === 'baidu_translate'
                  ? '密钥 Secret Key'
                  : editing.protocol === 'youdao_translate'
                    ? '应用密钥 (appSecret)'
                    : editing.protocol === 'deepl_translate'
                      ? 'DeepL Auth Key'
                      : isMtProtocol(editing.protocol)
                        ? 'API Key（免费通道可留空）'
                        : 'API Key'}
                {editing.id ? '（留空则保留原 Key）' : ''}
              </label>
              <input
                type="password"
                value={editing.api_key}
                onChange={(e) => setEditing({ ...editing, api_key: e.target.value })}
                placeholder={
                  editing.id
                    ? '留空不修改'
                    : editing.protocol === 'google_translate' || editing.protocol === 'bing_translate' || editing.protocol === 'mymemory_translate'
                      ? '免密钥可直接留空'
                      : 'sk-...'
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                {editing.protocol === 'baidu_translate'
                  ? '百度翻译 APP ID'
                  : editing.protocol === 'youdao_translate'
                    ? '有道应用 ID (appKey)'
                    : editing.protocol === 'mymemory_translate'
                      ? '标识 / 联系邮箱（填邮箱额度提升至 5 万字/天）'
                      : isMtProtocol(editing.protocol)
                        ? '引擎标识'
                        : '模型 ID'}
              </label>
              <input
                type="text"
                value={editing.model}
                onChange={(e) => setEditing({ ...editing, model: e.target.value })}
                placeholder={
                  editing.protocol === 'baidu_translate'
                    ? '例如 2024xxxxxxxx'
                    : editing.protocol === 'youdao_translate'
                      ? '应用 ID'
                      : editing.protocol === 'mymemory_translate'
                        ? 'mymemory-free 或 your@email.com'
                        : isMtProtocol(editing.protocol)
                          ? '默认即可'
                          : 'gpt-4.1-mini / claude-sonnet-4-20250514'
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {!isMtProtocol(editing.protocol) && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Temperature</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="2"
                    value={editing.temperature}
                    onChange={(e) => setEditing({ ...editing, temperature: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Max Tokens</label>
                  <input
                    type="number"
                    step="256"
                    min="128"
                    max="16384"
                    value={editing.max_tokens}
                    onChange={(e) => setEditing({ ...editing, max_tokens: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs outline-none focus:border-blue-500"
                  />
                </div>
              </>
            )}
            <label className={`flex items-center gap-2 text-xs text-slate-700 ${isMtProtocol(editing.protocol) ? 'col-span-2 pt-1' : 'col-span-2 pt-5 sm:col-span-1'}`}>
              <input
                type="checkbox"
                checked={editing.is_default}
                onChange={(e) => setEditing({ ...editing, is_default: e.target.checked })}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              设为默认接口
            </label>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              自定义 HTTP Headers（可选，JSON 格式）
            </label>
            <textarea
              rows={2}
              value={editing.headers_json}
              onChange={(e) => setEditing({ ...editing, headers_json: e.target.value })}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs outline-none focus:border-blue-500"
            />
          </div>

          {testResult.__draft__ && (
            <div
              className={`flex items-start gap-1.5 rounded-lg px-3 py-2 text-xs ${
                testResult.__draft__.ok
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-rose-50 text-rose-700'
              }`}
            >
              {testResult.__draft__.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span className="break-all">{testResult.__draft__.msg}</span>
            </div>
          )}

          {formError && <p className="text-xs text-rose-600">{formError}</p>}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={handleTestDraft}
              disabled={testingId === '__draft__'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {testingId === '__draft__' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5 text-amber-500" />
              )}
              测试连通性
            </button>
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              保存配置
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
