export type AiProtocolType = 'openai_responses' | 'openai_chat' | 'anthropic' | 'gemini';
export type MtProtocolType =
  | 'google_translate'
  | 'bing_translate'
  | 'baidu_translate'
  | 'youdao_translate'
  | 'mymemory_translate'
  | 'deepl_translate'
  | 'libre_translate';
export type ProtocolType = AiProtocolType | MtProtocolType;

export const MT_PROTOCOLS: ReadonlySet<ProtocolType> = new Set<ProtocolType>([
  'google_translate',
  'bing_translate',
  'baidu_translate',
  'youdao_translate',
  'mymemory_translate',
  'deepl_translate',
  'libre_translate',
]);

export function isMtProtocol(protocol: ProtocolType): boolean {
  return MT_PROTOCOLS.has(protocol);
}

export type ParagraphKind =
  | 'title'
  | 'heading'
  | 'abstract'
  | 'caption'
  | 'reference'
  | 'metadata'
  | 'table'
  | 'paragraph';

export type ReadStatus = 'unread' | 'reading' | 'done';
export type DisplayMode = 'bilingual' | 'translation' | 'original' | 'click';
export type TranslationStyle = 'border' | 'card' | 'underline' | 'muted';
export type ReadingTheme = 'light' | 'sepia' | 'dark';
export type ReadingFont = 'sans' | 'serif';
export type ReaderViewMode = 'split' | 'flow' | 'pdf_sync';

export interface Folder {
  id: string;
  name: string;
  parent_id?: string;
  color: string;
  created_at: string;
  paper_count: number;
}

export interface TagCount {
  tag: string;
  paper_count: number;
}

export interface Paper {
  id: string;
  title: string;
  authors: string;
  year: string;
  venue: string;
  abstract: string;
  doi: string;
  arxiv_id: string;
  url: string;
  ref_type: string;
  filename: string;
  file_size: number;
  has_pdf: number;
  page_count: number;
  is_starred: number;
  read_status: ReadStatus;
  is_scanned: number;
  notes: string;
  last_page: number;
  last_paragraph_id: string;
  created_at: string;
  updated_at: string;
  last_opened_at: string | null;
  folders: Folder[];
  tags: string[];
  ai_pages_count: number;
  paragraph_count: number;
  translated_count: number;
}

export interface PageSummary {
  page: number;
  ai_processed: number;
  ai_provider_id: string;
  ai_model: string;
  raw_preview: string;
  paragraph_count: number;
  translated_count: number;
}

export interface Paragraph {
  id: string;
  paper_id: string;
  page: number;
  idx: number;
  kind: ParagraphKind;
  source_text: string;
  translated_text: string;
  text_hash: string;
  provider_id: string;
  model: string;
  note: string;
  is_bookmarked: number;
  created_at: string;
  updated_at: string;
}

export interface PageDetail {
  page: number;
  raw_text: string;
  ai_processed: boolean;
  ai_provider_id: string;
  ai_model: string;
  updated_at: string | null;
  paragraphs: Paragraph[];
}

export interface Provider {
  id: string;
  name: string;
  protocol: ProtocolType;
  base_url: string;
  api_key_masked: string;
  has_api_key: boolean;
  model: string;
  headers_json: string;
  temperature: number | null;
  max_tokens: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface PromptPreset {
  id: string;
  label: string;
  description: string;
  system: string;
}

export interface TranslationSettings {
  target_lang: string;
  prompt_preset: string;
  custom_prompt: string;
  presets: PromptPreset[];
}

export interface TranslationJob {
  id: string;
  paper_id: string;
  paper_title?: string;
  status: 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
  mode: 'split_and_translate' | 'split_only';
  provider_id: string;
  model: string;
  skip_existing: number;
  skip_references: number;
  total_pages: number;
  completed_pages: number;
  failed_pages: number;
  current_page: number;
  message: string;
  error: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface GlossaryItem {
  id: string;
  paper_id: string;
  source_term: string;
  target_term: string;
  created_at: string;
}

export type SearchScope = 'all' | 'text' | 'notes';
export type PdfMarkColor = 'amber' | 'emerald' | 'sky' | 'rose' | 'violet';

export interface SearchMatch {
  id: string;
  page: number;
  paragraph_id: string;
  mark_id?: string;
  idx: number;
  field: 'source' | 'translation' | 'note' | 'raw' | 'pdf_mark';
  snippet: string;
}

export interface SearchResponse {
  query: string;
  scope: SearchScope;
  total: number;
  matches: SearchMatch[];
}

export interface ReaderPreferences {
  displayMode: DisplayMode;
  translationStyle: TranslationStyle;
  theme: ReadingTheme;
  font: ReadingFont;
  fontSize: number;
  lineHeight: number;
  skipReferences: boolean;
  viewMode: ReaderViewMode;
}

export const DEFAULT_READER_PREFS: ReaderPreferences = {
  displayMode: 'bilingual',
  translationStyle: 'border',
  theme: 'light',
  font: 'sans',
  fontSize: 15,
  lineHeight: 1.72,
  skipReferences: true,
  viewMode: 'pdf_sync',
};

export interface CopilotRelatedPaper {
  id: string;
  title: string;
}

export interface CopilotQuoteData {
  text: string;
  page?: number;
  sourceKind?: 'pdf' | 'source' | 'translation' | 'paragraph';
  paperTitle?: string;
}

export interface CopilotStoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  contextBadge?: string;
  modelBadge?: string;
  quote?: CopilotQuoteData;
  paperId?: string;
  paperTitle?: string;
  createdAt?: string;
}

export interface CopilotSessionSummary {
  id: string;
  title: string;
  isPinned: boolean;
  lastProviderId: string;
  relatedPapers: CopilotRelatedPaper[];
  messageCount: number;
  preview: string;
  createdAt: string;
  updatedAt: string;
}

export interface CopilotSessionDetail extends CopilotSessionSummary {
  messages: CopilotStoredMessage[];
}
