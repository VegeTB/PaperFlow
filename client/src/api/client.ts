import { Capacitor } from '@capacitor/core';
import type { JSONContent } from '@tiptap/react';
import type {
  CopilotSessionDetail,
  CopilotSessionSummary,
  CopilotStoredMessage,
  Folder,
  GlossaryItem,
  PageDetail,
  PageSummary,
  Paper,
  Paragraph,
  PdfMarkColor,
  ProtocolType,
  Provider,
  ReadStatus,
  SearchResponse,
  SearchScope,
  TagCount,
  TranslationJob,
  TranslationSettings,
} from '../types';

export type { PdfMarkColor };

export const DEFAULT_APK_SERVER_URL = (import.meta.env.VITE_DEFAULT_SERVER_URL || '')
  .trim()
  .replace(/\/+$/, '');
const SERVER_URL_KEY = 'paperflow_server_url';
const TOKEN_KEY = 'paperflow_auth_token';

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

export function getServerUrl(): string {
  const saved = (localStorage.getItem(SERVER_URL_KEY) || '').trim().replace(/\/+$/, '');
  if (saved) return saved;
  return isNativeApp() ? DEFAULT_APK_SERVER_URL : '';
}

export function setServerUrl(raw: string): string {
  const clean = (raw || '').trim().replace(/\/+$/, '');
  if (clean) localStorage.setItem(SERVER_URL_KEY, clean);
  else localStorage.removeItem(SERVER_URL_KEY);
  return getServerUrl();
}

export function getAuthToken(): string {
  return (localStorage.getItem(TOKEN_KEY) || '').trim();
}

export function setAuthToken(token: string): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function clearAuthToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export function apiUrl(path: string): string {
  const base = getServerUrl();
  return `${base}${path}`;
}

export function authHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getAuthToken();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(extra || {}),
  };
}

let unauthorizedHandler: (() => void) | null = null;
export function onUnauthorized(handler: () => void): void {
  unauthorizedHandler = handler;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const isForm = options?.body instanceof FormData;
  const headers: Record<string, string> = {
    ...authHeaders(isForm ? undefined : options?.body ? { 'Content-Type': 'application/json' } : undefined),
    ...(options?.headers as Record<string, string> | undefined),
  };

  const res = await fetch(apiUrl(path), {
    credentials: 'include',
    ...options,
    headers,
  });

  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    clearAuthToken();
    unauthorizedHandler?.();
    throw new Error('需要登录验证');
  }

  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) message = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
      else if (data?.error) message = data.error;
    } catch {
      // ignore
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export interface SSEEvent {
  type: 'status' | 'paragraph' | 'delta' | 'done' | 'error' | 'start' | 'progress' | 'step';
  message?: string;
  paragraph?: Paragraph;
  delta?: string;
  text?: string;
  count?: number;
  mode?: string;
  providerId?: string;
  providerName?: string;
  model?: string;
  error?: string;
  current?: number;
  total?: number;
  paperId?: string;
  title?: string;
  status?: string;
  source?: string;
  attached?: number;
  not_found?: number;
  step?: number;
  totalSteps?: number;
  stage?: string;
  progress?: number;
  targetVersion?: string;
  targetTag?: string;
  backupPath?: string;
  pipInstalled?: boolean;
  restarting?: boolean;
  restartMode?: string;
}

export type PdfRect = [number, number, number, number];
export interface PdfMark {
  id: string;
  page: number;
  kind: 'highlight' | 'underline' | 'comment';
  color: PdfMarkColor;
  quote: string;
  note: string;
  rects: PdfRect[];
}

const workspacePath = (id: string, resource: string) => `/api/papers/${encodeURIComponent(id)}/${resource}`;

export async function streamSSE(
  path: string,
  body: Record<string, unknown>,
  onEvent: (ev: SSEEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(apiUrl(path), {
    method: 'POST',
    credentials: 'include',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
    signal,
  });

  if (res.status === 401) {
    clearAuthToken();
    unauthorizedHandler?.();
    throw new Error('需要登录验证');
  }

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      msg = j?.detail || j?.error || msg;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  if (!res.body) throw new Error('服务端未返回流式响应');

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const dispatch = (line: string) => {
    const clean = line.replace(/\r$/, '');
    if (!clean.startsWith('data:')) return;
    const raw = clean.slice(5).trim();
    if (!raw) return;
    try {
      onEvent(JSON.parse(raw) as SSEEvent);
    } catch {
      // ignore malformed chunk
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      dispatch(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    for (const line of buffer.split('\n')) dispatch(line);
  }
}

export async function testServerHealth(targetUrl: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const clean = targetUrl.trim().replace(/\/+$/, '');
  const start = Date.now();
  try {
    const res = await fetch(`${clean}/api/health`, {
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return { ok: false, latencyMs: Date.now() - start, error: `HTTP ${res.status}` };
    const data = await res.json();
    return { ok: Boolean(data?.ok), latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function triggerBlobDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export interface UpdateRuntimeEnv {
  inDocker: boolean;
  isSystemd: boolean;
  canSelfUpdate: boolean;
  restartMode: 'docker' | 'systemd' | 'self_spawn' | 'disabled';
  platform: string;
  githubRepo: string;
  currentVersion: string;
  projectRoot: string;
}

export interface UpdateCheckResponse {
  currentVersion: string;
  latestVersion: string;
  latestTag: string;
  hasUpdate: boolean;
  releaseTitle: string;
  releaseNotes: string;
  publishedAt: string;
  releaseUrl: string;
  assetName: string;
  assetSize: number;
  hasChecksum: boolean;
  env: UpdateRuntimeEnv;
}

export const api = {
  // System health & updates
  getHealth: async () => {
    const res = await fetch(apiUrl('/api/health'), {
      cache: 'no-store',
      credentials: 'include',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as { ok: boolean; version?: string; authRequired?: boolean };
  },
  checkSystemUpdate: (opts?: { force?: boolean; proxyUrl?: string }) => {
    const sp = new URLSearchParams();
    if (opts?.force) sp.set('force', 'true');
    if (opts?.proxyUrl) sp.set('proxyUrl', opts.proxyUrl);
    const qs = sp.toString();
    return request<UpdateCheckResponse>(`/api/system/update/check${qs ? `?${qs}` : ''}`);
  },

  // Auth
  authStatus: () => request<{ authRequired: boolean; authenticated: boolean }>('/api/auth/status'),
  login: async (password: string) => {
    const res = await request<{ ok: boolean; authRequired: boolean; token?: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    if (res.token) setAuthToken(res.token);
    return res;
  },
  logout: async () => {
    clearAuthToken();
    return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }).catch(() => ({ ok: true }));
  },

  // Papers
  listPapers: (params?: { q?: string; folderId?: string; tag?: string; filter?: string; sort?: string }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.folderId) sp.set('folderId', params.folderId);
    if (params?.tag) sp.set('tag', params.tag);
    if (params?.filter) sp.set('filter', params.filter);
    if (params?.sort) sp.set('sort', params.sort);
    const qs = sp.toString();
    return request<Paper[]>(`/api/papers${qs ? `?${qs}` : ''}`);
  },
  getPaper: (id: string) => request<Paper>(`/api/papers/${encodeURIComponent(id)}`),
  uploadPaper: (file: File, folderId?: string) => {
    const fd = new FormData();
    fd.append('file', file);
    if (folderId) fd.append('folderId', folderId);
    return request<Paper>('/api/papers/upload', { method: 'POST', body: fd });
  },
  attachPdf: (paperId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<Paper>(`/api/papers/${encodeURIComponent(paperId)}/attach-pdf`, {
      method: 'POST',
      body: fd,
    });
  },
  autoFetchPdf: (paperId: string, force = false) =>
    request<{ ok: boolean; status: string; source?: string; tried?: number; message: string; paper: Paper }>(
      `/api/papers/${encodeURIComponent(paperId)}/auto-fetch-pdf${force ? '?force=true' : ''}`,
      { method: 'POST' }
    ),
  downloadOriginalPdf: async (id: string, filename = 'paper.pdf') => {
    const res = await fetch(apiUrl(`/api/papers/${encodeURIComponent(id)}/pdf`), {
      credentials: 'include',
      headers: authHeaders(),
    });
    if (!res.ok) throw new Error('下载 PDF 原件失败');
    const blob = await res.blob();
    const safeName = (filename || 'paper.pdf').replace(/[\\/:*?"<>|]/g, '_');
    const finalName = safeName.toLowerCase().endsWith('.pdf') ? safeName : `${safeName}.pdf`;
    triggerBlobDownload(finalName, blob);
  },
  importRis: (params: { file?: File; risText?: string; folderId?: string }) => {
    const fd = new FormData();
    if (params.file) fd.append('file', params.file);
    if (params.risText) fd.append('ris_text', params.risText);
    if (params.folderId) fd.append('folderId', params.folderId);
    return request<{ imported: number; skipped: number; papers: Paper[] }>('/api/papers/import-ris', {
      method: 'POST',
      body: fd,
    });
  },
  importDoi: (doi: string, folderId?: string, downloadOaPdf = true) =>
    request<{ paper: Paper; pdf_status: string }>('/api/papers/import-doi', {
      method: 'POST',
      body: JSON.stringify({ doi, folderId, downloadOaPdf }),
    }),
  importPaperUrl: (url: string, folderId?: string) =>
    request<Paper>('/api/papers/import-url', {
      method: 'POST',
      body: JSON.stringify({ url, folderId }),
    }),
  batchPapers: (paperIds: string[], action: 'add_folder' | 'remove_folder' | 'add_tag' | 'set_read_status' | 'delete', value?: string) =>
    request<{ ok: boolean; affected: number }>('/api/papers/batch', {
      method: 'POST',
      body: JSON.stringify({ paperIds, action, value }),
    }),
  updatePaper: (
    id: string,
    payload: Partial<{
      title: string;
      authors: string;
      year: string;
      venue: string;
      abstract: string;
      doi: string;
      url: string;
      notes: string;
      is_starred: boolean;
      read_status: ReadStatus;
      last_page: number;
      last_paragraph_id: string;
      mark_opened: boolean;
      tags: string[];
      folderIds: string[];
    }>
  ) =>
    request<Paper>(`/api/papers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deletePaper: (id: string) =>
    request<{ ok: boolean }>(`/api/papers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getPdfBytes: async (id: string): Promise<ArrayBuffer> => {
    const res = await fetch(apiUrl(`/api/papers/${encodeURIComponent(id)}/pdf`), {
      credentials: 'include',
      headers: authHeaders(),
    });
    if (!res.ok) throw new Error('无法加载 PDF 原件');
    return await res.arrayBuffer();
  },
  getPages: (id: string) => request<PageSummary[]>(`/api/papers/${encodeURIComponent(id)}/pages`),
  listPdfMarks: (id: string) => request<PdfMark[]>(workspacePath(id, 'pdf-marks')),
  createPdfMark: (id: string, mark: Omit<PdfMark, 'id' | 'color'> & { color?: PdfMarkColor }) =>
    request<PdfMark>(workspacePath(id, 'pdf-marks'), {
      method: 'POST',
      body: JSON.stringify(mark),
    }),
  updatePdfMark: (
    id: string,
    markId: string,
    patch: string | Partial<Pick<PdfMark, 'kind' | 'color' | 'note'>>
  ) =>
    request<PdfMark & { ok: boolean }>(workspacePath(id, `pdf-marks/${encodeURIComponent(markId)}`), {
      method: 'PATCH',
      body: JSON.stringify(typeof patch === 'string' ? { note: patch } : patch),
    }),
  deletePdfMark: (id: string, markId: string) => request<{ ok: boolean }>(workspacePath(id, `pdf-marks/${encodeURIComponent(markId)}`), { method: 'DELETE' }),
  getStudyNote: (id: string) => request<{ document: JSONContent; revision: number }>(workspacePath(id, 'study-note')),
  saveStudyNote: (id: string, document: JSONContent, revision: number) => request<{ revision: number }>(workspacePath(id, 'study-note'), {
    method: 'PUT', body: JSON.stringify({ document, revision }),
  }),
  uploadNoteImage: (id: string, file: Blob, filename = 'image.png') => {
    const fd = new FormData();
    fd.append('file', file, filename);
    return request<{ url: string; filename: string }>(workspacePath(id, 'note-images'), {
      method: 'POST',
      body: fd,
    });
  },
  exportStudyNoteDocx: async (id: string, title = 'paper', document?: JSONContent) => {
    const res = await fetch(apiUrl(workspacePath(id, 'study-note/export-docx')), {
      method: 'POST',
      credentials: 'include',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ document: document ?? null }),
    });
    if (res.status === 401) {
      clearAuthToken();
      unauthorizedHandler?.();
      throw new Error('需要登录验证');
    }
    if (!res.ok) {
      let msg = `导出 Word 失败 (${res.status})`;
      try {
        const j = await res.json();
        if (typeof j?.detail === 'string') msg = j.detail;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const safe = (title || 'paper').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 70) || 'paper';
    triggerBlobDownload(`${safe}_学习笔记.docx`, blob);
  },
  getPageDetail: (id: string, page: number) =>
    request<PageDetail>(`/api/papers/${encodeURIComponent(id)}/pages/${page}`),
  getParagraphs: (id: string) => request<Paragraph[]>(`/api/papers/${encodeURIComponent(id)}/paragraphs`),
  searchPaper: (id: string, q: string, scope: SearchScope = 'all') => {
    const sp = new URLSearchParams({ q, scope });
    return request<SearchResponse>(`/api/papers/${encodeURIComponent(id)}/search?${sp.toString()}`);
  },
  updateParagraph: (
    paperId: string,
    paragraphId: string,
    payload: Partial<{ source_text: string; translated_text: string; note: string; is_bookmarked: boolean }>
  ) =>
    request<Paragraph>(
      `/api/papers/${encodeURIComponent(paperId)}/paragraphs/${encodeURIComponent(paragraphId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),
  mergeCrossPageParagraphs: (
    paperId: string,
    payload: {
      firstParagraphId: string;
      secondParagraphId: string;
      providerId?: string;
      retranslate?: boolean;
    }
  ) =>
    request<{ merged: Paragraph; deletedId: string }>(
      `/api/papers/${encodeURIComponent(paperId)}/paragraphs/merge-cross-page`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  getCrossPageCandidates: (paperId: string) =>
    request<{
      count: number;
      candidates: Array<{
        firstPage: number;
        secondPage: number;
        firstParagraphId: string;
        secondParagraphId: string;
        firstTail: string;
        secondHead: string;
      }>;
    }>(`/api/papers/${encodeURIComponent(paperId)}/paragraphs/cross-page-candidates`),
  fixAllCrossPageParagraphs: (
    paperId: string,
    payload: { providerId?: string; retranslate?: boolean }
  ) =>
    request<{ fixed: number; failed: number; total: number; errors: string[] }>(
      `/api/papers/${encodeURIComponent(paperId)}/paragraphs/fix-all-cross-page`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  extractAiMetadata: (id: string, providerId?: string) =>
    request<Paper>(`/api/papers/${encodeURIComponent(id)}/ai-metadata`, {
      method: 'POST',
      body: JSON.stringify({ providerId }),
    }),
  exportBilingualMarkdown: async (id: string, title = 'paper') => {
    const res = await fetch(apiUrl(`/api/papers/${encodeURIComponent(id)}/export-markdown`), {
      credentials: 'include',
      headers: authHeaders(),
    });
    if (!res.ok) throw new Error('导出失败');
    const text = await res.text();
    const safe = title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
    const filename = `${safe}_双语.md`;
    if (isNativeApp()) {
      try {
        if (typeof navigator.share === 'function') {
          await navigator.share({ title: filename, text });
          return;
        }
      } catch {
        // User canceled or share unsupported; fall back to clipboard
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        alert(`已将双语 Markdown（${filename}）复制到剪贴板，可直接粘贴到笔记软件。`);
        return;
      }
    }
    triggerBlobDownload(filename, new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  },

  // Folders & Tags
  listFolders: () => request<Folder[]>('/api/folders'),
  createFolder: (name: string, color = '#3b82f6') =>
    request<Folder>('/api/folders', { method: 'POST', body: JSON.stringify({ name, color }) }),
  updateFolder: (id: string, payload: { name?: string; color?: string }) =>
    request<Folder>(`/api/folders/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteFolder: (id: string) =>
    request<{ ok: boolean }>(`/api/folders/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listTags: () => request<TagCount[]>('/api/tags'),

  // Providers
  listProviders: () => request<Provider[]>('/api/providers'),
  createProvider: (payload: {
    name: string;
    protocol: ProtocolType;
    base_url: string;
    api_key: string;
    model: string;
    headers_json?: string;
    temperature?: number | null;
    max_tokens?: number;
    is_default?: boolean;
  }) => request<Provider>('/api/providers', { method: 'POST', body: JSON.stringify(payload) }),
  updateProvider: (
    id: string,
    payload: Partial<{
      name: string;
      protocol: ProtocolType;
      base_url: string;
      api_key: string;
      model: string;
      headers_json: string;
      temperature: number | null;
      max_tokens: number;
      is_default: boolean;
    }>
  ) =>
    request<Provider>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteProvider: (id: string) =>
    request<{ ok: boolean }>(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testProvider: (id: string) =>
    request<{ ok: boolean; latencyMs: number; reply?: string; error?: string }>(
      `/api/providers/${encodeURIComponent(id)}/test`,
      { method: 'POST' }
    ),
  testProviderDraft: (payload: {
    id?: string;
    protocol: ProtocolType;
    base_url: string;
    api_key: string;
    model: string;
    headers_json?: string;
  }) =>
    request<{ ok: boolean; latencyMs: number; reply?: string; error?: string }>(
      '/api/providers/test-draft',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  // Settings & Glossary
  getSettings: () => request<TranslationSettings>('/api/settings'),
  saveSettings: (payload: Partial<Pick<TranslationSettings, 'target_lang' | 'prompt_preset' | 'custom_prompt'>>) =>
    request<TranslationSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(payload) }),
  listGlossary: (paperId?: string) => {
    const qs = paperId ? `?paperId=${encodeURIComponent(paperId)}` : '';
    return request<GlossaryItem[]>(`/api/glossary${qs}`);
  },
  addGlossary: (payload: { source_term: string; target_term: string; paper_id?: string }) =>
    request<GlossaryItem>('/api/glossary', { method: 'POST', body: JSON.stringify(payload) }),
  deleteGlossary: (id: string) =>
    request<{ ok: boolean }>(`/api/glossary/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Background Full-Paper Jobs
  startFullTranslateJob: (
    paperId: string,
    payload: {
      providerId?: string;
      mode?: 'split_and_translate' | 'split_only';
      skipExisting?: boolean;
      skipReferences?: boolean;
    }
  ) =>
    request<{ already_running: boolean; already_complete: boolean; job: TranslationJob | null }>(
      `/api/papers/${encodeURIComponent(paperId)}/jobs/full-translate`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  getLatestJob: (paperId: string) =>
    request<{ job: TranslationJob | null }>(`/api/papers/${encodeURIComponent(paperId)}/jobs/latest`),
  cancelPaperJob: (paperId: string) =>
    request<{ ok: boolean; job: TranslationJob | null }>(
      `/api/papers/${encodeURIComponent(paperId)}/jobs/cancel`,
      { method: 'POST' }
    ),
  listActiveJobs: () => request<TranslationJob[]>('/api/jobs/active'),

  // Persistent Copilot Sessions
  listCopilotSessions: (q?: string) =>
    request<{ sessions: CopilotSessionSummary[]; activeSessionId: string | null }>(
      `/api/copilot/sessions${q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`
    ),
  createCopilotSession: (payload?: { title?: string; lastProviderId?: string }) =>
    request<CopilotSessionDetail>('/api/copilot/sessions', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  getCopilotSession: (id: string) =>
    request<CopilotSessionDetail>(`/api/copilot/sessions/${encodeURIComponent(id)}`),
  updateCopilotSession: (
    id: string,
    payload: { title?: string; isPinned?: boolean; lastProviderId?: string; setActive?: boolean }
  ) =>
    request<CopilotSessionSummary>(`/api/copilot/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  syncCopilotSessionMessages: (
    id: string,
    payload: { messages: CopilotStoredMessage[]; title?: string; lastProviderId?: string }
  ) =>
    request<CopilotSessionDetail>(`/api/copilot/sessions/${encodeURIComponent(id)}/messages`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteCopilotSession: (id: string) =>
    request<{ ok: boolean; nextActiveSessionId: string | null }>(
      `/api/copilot/sessions/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  exportBibliographyDocx: async (payload: {
    styleName: string;
    heading?: string;
    entries: { segments: { text: string; italic?: boolean; bold?: boolean }[] }[];
  }) => {
    const res = await fetch(apiUrl('/api/citations/export-docx'), {
      method: 'POST',
      credentials: 'include',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      clearAuthToken();
      unauthorizedHandler?.();
      throw new Error('需要登录验证');
    }
    if (!res.ok) {
      let msg = `导出参考文献 Word 失败 (${res.status})`;
      try {
        const j = await res.json();
        if (typeof j?.detail === 'string') msg = j.detail;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const safeStyle = payload.styleName.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40) || 'citations';
    triggerBlobDownload(`参考文献_${safeStyle}.docx`, blob);
  },
};
