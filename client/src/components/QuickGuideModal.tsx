import React from 'react';
import {
  ArrowUpCircle,
  BookMarked,
  Bot,
  CloudDownload,
  Columns2,
  Compass,
  Highlighter,
  Keyboard,
  Languages,
  NotebookPen,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';

interface QuickGuideModalProps {
  open: boolean;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenUpdate: () => void;
}

const SECTIONS = [
  {
    title: '多渠道文献库 & OA PDF 补全',
    icon: BookMarked,
    color: 'text-blue-600 bg-blue-50 border-blue-200',
    items: [
      '支持拖拽上传 PDF、批量导入 RIS（兼容 GB18030 / UTF-8）、DOI 或 arXiv 编号/直链导入',
      '支持分类文件夹、标签、星标、阅读状态（未读/在读/已读）与多选批量管理',
      '一键自动检索 Europe PMC、NCBI PMC 官方开放存储、OpenAlex 与 Unpaywall 补全合法 OA PDF',
      '内置 9 种期刊/国标参考文献格式，一键复制带斜体与悬挂缩进的引文，导出 .docx / .bib / .ris',
    ],
  },
  {
    title: '双栏 1:1 智能拆分 & 双轨翻译',
    icon: Languages,
    color: 'text-indigo-600 bg-indigo-50 border-indigo-200',
    items: [
      '按双栏真实阅读顺序拆分段落，彻底避免横向读串；严格手动触发，导入或翻页绝不误耗 Token',
      '支持 AI 大模型（OpenAI Responses / Chat、Anthropic、Gemini 及中转站）精译',
      '同时内置 7 种非 AI 传统翻译引擎（Google、Bing、MyMemory、DeepL、百度、有道、LibreTranslate）',
      '支持后台整篇翻译任务（关闭网页仍继续，随时可终止），自动检测跨页断段并提供「修复跨页 (N)」一键合并',
    ],
  },
  {
    title: '高清 PDF 气泡批注 & 整理笔记导出 Word',
    icon: Highlighter,
    color: 'text-amber-600 bg-amber-50 border-amber-200',
    items: [
      '原版 PDF 零压缩直出与 HiDPI 超采样渲染，支持「1:1 分屏」「沉浸流」「原版 PDF」三种无极滚动模式',
      '选中文本或直接点击已有批注弹出 5 色气泡工具栏（纯文字底纹荧光笔 / 下划线 / 批注 / 引用 / 问 Copilot）',
      '左侧目录栏统一整合大纲、缩略图与批注索引，配合顶部文内检索直达目标段落',
      '「整理笔记」内置 Tiptap 富文本工作台，支持粘贴/上传图片、PDF 框选截图、插入表格与导出 .docx',
    ],
  },
  {
    title: '跨设备多会话 Copilot & 应用内热更新',
    icon: Bot,
    color: 'text-teal-600 bg-teal-50 border-teal-200',
    items: [
      '常驻非阻塞右侧分栏，不影响翻页、批注和写笔记；切换模型仍保持同一会话上下文',
      '会话云端持久化记忆，刷新网页或切换电脑/平板自动回到上次工作；支持新建、搜索、置顶、重命名与删除',
      '支持 Markdown 渲染、首字等待动画、撤销重编、自由切换上下文范围（当前页/选定页/整篇/文献库）并一键插入笔记',
      '左下角「检查更新」可手动检测 GitHub Releases 新版本，自动备份数据库后一键热更新',
    ],
  },
];

const SHORTCUTS = [
  { key: '双击文献', desc: '打开双语阅读器' },
  { key: 'Ctrl + F', desc: '检索本文原文/译文/批注' },
  { key: 'Ctrl + S', desc: '立即保存整理笔记' },
  { key: '拖拽分栏线', desc: '自由调宽（双击复位）' },
];

export const QuickGuideModal: React.FC<QuickGuideModalProps> = ({
  open,
  onClose,
  onOpenSettings,
  onOpenUpdate,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-3 backdrop-blur-xs sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="功能总览与使用指南"
        className="pf-fade-in flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-gradient-to-r from-blue-50/80 via-white to-teal-50/60 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-sm">
              <Compass className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">PaperFlow 功能总览与使用指南</h2>
              <p className="text-xs text-slate-500">一站式学术文献管理 · 1:1 双语精读 · 笔记与 Copilot 工作台</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭使用指南"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-3.5 overflow-y-auto p-4 sm:p-5">
          {/* Quick workflow ribbon */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <div className="flex items-start gap-2.5 rounded-xl border border-blue-100 bg-blue-50/60 p-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">1</span>
              <div className="text-xs">
                <div className="font-semibold text-slate-900">配置翻译引擎</div>
                <p className="mt-0.5 text-[11px] text-slate-600">填入 AI 接口，或直接选用免密钥 Google / Bing 翻译。</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-xl border border-indigo-100 bg-indigo-50/60 p-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">2</span>
              <div className="text-xs">
                <div className="font-semibold text-slate-900">导入或补全文献</div>
                <p className="mt-0.5 text-[11px] text-slate-600">拖入 PDF / RIS，或用 DOI 导入并自动抓取合法 OA PDF。</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5 rounded-xl border border-teal-100 bg-teal-50/60 p-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-600 text-xs font-bold text-white">3</span>
              <div className="text-xs">
                <div className="font-semibold text-slate-900">按需精读与沉淀</div>
                <p className="mt-0.5 text-[11px] text-slate-600">手动触发拆分翻译，气泡批注、问 Copilot、整理笔记导 Word。</p>
              </div>
            </div>
          </div>

          {/* 4 Capability Cards */}
          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
            {SECTIONS.map((sec) => {
              const Icon = sec.icon;
              return (
                <div
                  key={sec.title}
                  className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 transition hover:border-slate-300 hover:bg-white"
                >
                  <div className="mb-2.5 flex items-center gap-2.5">
                    <div className={`flex h-8 w-8 items-center justify-center rounded-lg border ${sec.color}`}>
                      <Icon className="h-4 w-4" />
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900">{sec.title}</h3>
                  </div>
                  <ul className="space-y-1.5 text-xs leading-relaxed text-slate-600">
                    {sec.items.map((item, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>

          {/* Shortcuts & Safety */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                <Keyboard className="h-3.5 w-3.5 text-slate-500" />
                常用操作技巧
              </div>
              <div className="grid grid-cols-2 gap-2">
                {SHORTCUTS.map((s) => (
                  <div key={s.key} className="flex flex-col rounded-lg bg-slate-50 px-2.5 py-1.5">
                    <span className="font-mono text-[11px] font-semibold text-slate-800">{s.key}</span>
                    <span className="text-[10px] text-slate-500">{s.desc}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="flex flex-col justify-between rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5 text-xs text-emerald-900">
              <div>
                <div className="mb-1.5 flex items-center gap-1.5 font-semibold">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  设计原则与隐私承诺
                </div>
                <p className="text-[11px] leading-relaxed text-emerald-800">
                  所有 AI 翻译、整篇任务、跨页合并与 Copilot 提问均为<strong>严格手动触发</strong>；数据保存在你自己的本机或服务器上，支持随时导出 Markdown / Word / BibTeX / RIS。
                </p>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5 text-[10px]">
                <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-emerald-700 ring-1 ring-emerald-200">
                  <CloudDownload className="h-3 w-3" />合法 OA PDF
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-emerald-700 ring-1 ring-emerald-200">
                  <Columns2 className="h-3 w-3" />可拖拽分栏
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-emerald-700 ring-1 ring-emerald-200">
                  <NotebookPen className="h-3 w-3" />Word 导出
                </span>
                <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-emerald-700 ring-1 ring-emerald-200">
                  <Sparkles className="h-3 w-3" />零误耗 Token
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <Settings className="h-3.5 w-3.5" />
              去配置翻译引擎
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenUpdate();
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
            >
              <ArrowUpCircle className="h-3.5 w-3.5" />
              检查更新
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
          >
            我知道了
          </button>
        </div>
      </div>
    </div>
  );
};
