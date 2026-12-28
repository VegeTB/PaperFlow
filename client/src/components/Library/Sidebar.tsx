import React, { useState } from 'react';
import {
  ArrowUpCircle,
  BookOpen,
  Clock,
  Compass,
  FileWarning,
  Folder as FolderIcon,
  FolderPlus,
  Hash,
  Inbox,
  Settings,
  Star,
  Trash2,
  X,
  Circle,
} from 'lucide-react';
import type { Folder, TagCount } from '../../types';

export type LibraryFilter = 'all' | 'recent' | 'starred' | 'unread' | 'reading' | 'done' | 'no_pdf';

interface SidebarProps {
  activeFilter: LibraryFilter;
  activeFolderId: string;
  activeTag: string;
  folders: Folder[];
  tags: TagCount[];
  totalCount: number;
  noPdfCount: number;
  providerCount: number;
  onSelectFilter: (filter: LibraryFilter) => void;
  onSelectFolder: (folderId: string) => void;
  onSelectTag: (tag: string) => void;
  onCreateFolder: (name: string, color: string) => Promise<void>;
  onDeleteFolder: (id: string) => Promise<void>;
  onOpenSettings: () => void;
  onOpenGuide?: () => void;
  onOpenUpdate?: () => void;
  updateBadge?: string;
  onCloseMobile?: () => void;
  width?: number;
}

const FOLDER_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4'];

export const Sidebar: React.FC<SidebarProps> = ({
  activeFilter,
  activeFolderId,
  activeTag,
  folders,
  tags,
  totalCount,
  noPdfCount,
  providerCount,
  onSelectFilter,
  onSelectFolder,
  onSelectTag,
  onCreateFolder,
  onDeleteFolder,
  onOpenSettings,
  onOpenGuide,
  onOpenUpdate,
  updateBadge,
  onCloseMobile,
  width,
}) => {
  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState(FOLDER_COLORS[0]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;
    await onCreateFolder(newFolderName.trim(), newFolderColor);
    setNewFolderName('');
    setAddingFolder(false);
  };

  const navItemClass = (active: boolean) =>
    `relative flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition ${
      active
        ? 'bg-blue-50 text-blue-700 shadow-2xs ring-1 ring-blue-100'
        : 'text-slate-600 hover:bg-white hover:text-slate-900'
    }`;

  return (
    <aside
      style={width ? { width: `${width}px` } : undefined}
      className={`flex h-full ${width ? '' : 'w-60'} shrink-0 flex-col border-r border-slate-200/90 bg-slate-50/90 safe-top safe-bottom`}
    >
      <div className="flex items-center justify-between border-b border-slate-200/80 bg-white/80 px-4 py-3.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-sm shadow-blue-500/20">
            <BookOpen className="h-4.5 w-4.5" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-slate-900">PaperFlow</div>
            <div className="text-[10px] font-medium text-slate-500">1:1 双语学术工作台</div>
          </div>
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-200 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
        <nav className="space-y-0.5">
          <button
            type="button"
            onClick={() => { onSelectFilter('all'); onCloseMobile?.(); }}
            className={navItemClass(activeFilter === 'all' && !activeFolderId && !activeTag)}
          >
            <span className="flex items-center gap-2"><Inbox className="h-4 w-4" />全部文献</span>
            <span className="text-[11px] text-slate-400">{totalCount}</span>
          </button>

          <button
            type="button"
            onClick={() => { onSelectFilter('recent'); onCloseMobile?.(); }}
            className={navItemClass(activeFilter === 'recent' && !activeFolderId && !activeTag)}
          >
            <span className="flex items-center gap-2"><Clock className="h-4 w-4" />最近阅读</span>
          </button>

          <button
            type="button"
            onClick={() => { onSelectFilter('starred'); onCloseMobile?.(); }}
            className={navItemClass(activeFilter === 'starred' && !activeFolderId && !activeTag)}
          >
            <span className="flex items-center gap-2"><Star className="h-4 w-4" />星标收藏</span>
          </button>

          <button
            type="button"
            onClick={() => { onSelectFilter('unread'); onCloseMobile?.(); }}
            className={navItemClass(activeFilter === 'unread' && !activeFolderId && !activeTag)}
          >
            <span className="flex items-center gap-2">
              <Circle className="h-3.5 w-3.5 fill-blue-500 text-blue-500" />未读
            </span>
          </button>

          <button
            type="button"
            onClick={() => { onSelectFilter('reading'); onCloseMobile?.(); }}
            className={navItemClass(activeFilter === 'reading' && !activeFolderId && !activeTag)}
          >
            <span className="flex items-center gap-2">
              <Circle className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />在读
            </span>
          </button>

          <button
            type="button"
            onClick={() => { onSelectFilter('done'); onCloseMobile?.(); }}
            className={navItemClass(activeFilter === 'done' && !activeFolderId && !activeTag)}
          >
            <span className="flex items-center gap-2">
              <Circle className="h-3.5 w-3.5 fill-emerald-500 text-emerald-500" />已读
            </span>
          </button>

          <button
            type="button"
            onClick={() => { onSelectFilter('no_pdf'); onCloseMobile?.(); }}
            className={navItemClass(activeFilter === 'no_pdf' && !activeFolderId && !activeTag)}
          >
            <span className="flex items-center gap-2">
              <FileWarning className="h-4 w-4 text-slate-400" />仅题录（待传 PDF）
            </span>
            {noPdfCount > 0 && (
              <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                {noPdfCount}
              </span>
            )}
          </button>
        </nav>

        {/* Folders */}
        <div>
          <div className="mb-1.5 flex items-center justify-between px-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              分类文件夹
            </span>
            <button
              type="button"
              onClick={() => setAddingFolder((v) => !v)}
              title="新建文件夹"
              className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </div>

          {addingFolder && (
            <form onSubmit={handleAdd} className="mb-2 space-y-2 rounded-lg border border-slate-200 bg-white p-2">
              <input
                type="text"
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="文件夹名称"
                className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-blue-500"
              />
              <div className="flex items-center justify-between">
                <div className="flex gap-1">
                  {FOLDER_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setNewFolderColor(c)}
                      className={`h-4 w-4 rounded-full ${newFolderColor === c ? 'ring-2 ring-slate-400 ring-offset-1' : ''}`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
                <button
                  type="submit"
                  className="rounded bg-blue-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-blue-700"
                >
                  创建
                </button>
              </div>
            </form>
          )}

          {folders.length === 0 ? (
            <p className="px-2.5 py-1 text-[11px] text-slate-400">暂无分类文件夹</p>
          ) : (
            <div className="space-y-0.5">
              {folders.map((f) => (
                <div key={f.id} className="group flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => { onSelectFolder(f.id); onCloseMobile?.(); }}
                    className={`${navItemClass(activeFolderId === f.id)} min-w-0 flex-1`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <FolderIcon className="h-3.5 w-3.5 shrink-0" style={{ color: f.color }} />
                      <span className="truncate">{f.name}</span>
                    </span>
                    <span className="text-[11px] text-slate-400">{f.paper_count}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirm(`删除文件夹「${f.name}」？（不会删除其中的论文）`)) {
                        void onDeleteFolder(f.id);
                      }
                    }}
                    title="删除文件夹"
                    className="hidden rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-500 group-hover:block"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Tags */}
        <div>
          <div className="mb-1.5 px-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            标签
          </div>
          {tags.length === 0 ? (
            <p className="px-2.5 py-1 text-[11px] text-slate-400">暂无标签</p>
          ) : (
            <div className="flex flex-wrap gap-1.5 px-1">
              {tags.map((t) => (
                <button
                  key={t.tag}
                  type="button"
                  onClick={() => { onSelectTag(activeTag === t.tag ? '' : t.tag); onCloseMobile?.(); }}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                    activeTag === t.tag
                      ? 'bg-blue-600 text-white'
                      : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Hash className="h-2.5 w-2.5 opacity-60" />
                  {t.tag}
                  <span className="opacity-60">{t.paper_count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-2 border-t border-slate-200/80 bg-white/80 p-3">
        <button
          type="button"
          onClick={() => { onOpenSettings(); onCloseMobile?.(); }}
          className="flex w-full items-center justify-between rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-800 shadow-2xs transition hover:border-blue-300 hover:bg-blue-50/40"
        >
          <span className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-slate-500" />
            AI 与翻译设置
          </span>
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
              providerCount > 0 ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70' : 'bg-amber-50 text-amber-700 ring-1 ring-amber-200'
            }`}
          >
            {providerCount > 0 ? `${providerCount} 引擎` : '待配置'}
          </span>
        </button>
        <div className="grid grid-cols-2 gap-2">
          {onOpenGuide && (
            <button
              type="button"
              onClick={() => { onOpenGuide(); onCloseMobile?.(); }}
              className="flex items-center justify-center gap-1.5 rounded-xl border border-indigo-200/80 bg-indigo-50/50 px-2.5 py-2.5 text-xs font-semibold text-indigo-700 shadow-2xs transition hover:border-indigo-300 hover:bg-indigo-100/70"
            >
              <Compass className="h-4 w-4 shrink-0 text-indigo-600" />
              <span>使用指南</span>
            </button>
          )}
          {onOpenUpdate && (
            <button
              type="button"
              aria-label="检查更新"
              title={updateBadge ? `发现新版本 v${updateBadge}，点击查看更新说明并热更新` : '检查 GitHub 最新版本并热更新'}
              onClick={() => { onOpenUpdate(); onCloseMobile?.(); }}
              className={`relative flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-xs font-semibold shadow-2xs transition ${
                updateBadge
                  ? 'border-blue-400/90 bg-gradient-to-r from-blue-50 via-indigo-50 to-blue-50 text-blue-700 ring-2 ring-blue-500/20 hover:from-blue-100 hover:to-indigo-100'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50/40'
              } ${onOpenGuide ? '' : 'col-span-2'}`}
            >
              {updateBadge && (
                <span className="absolute -right-1 -top-1 flex h-2.5 w-2.5" aria-hidden="true">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-500 opacity-75" />
                  <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-blue-600 ring-2 ring-white" />
                </span>
              )}
              <ArrowUpCircle className={`h-4 w-4 shrink-0 ${updateBadge ? 'text-blue-600' : 'text-slate-500'}`} />
              <span className="truncate">{updateBadge ? `新 v${updateBadge}` : '检查更新'}</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
};
