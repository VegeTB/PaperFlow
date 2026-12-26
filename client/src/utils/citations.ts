import type { Paper } from '../types';

export type CitationStyleId =
  | 'gbt7714_numeric'
  | 'gbt7714_author_year'
  | 'ieee'
  | 'apa7'
  | 'nature'
  | 'science'
  | 'mla9'
  | 'chicago'
  | 'vancouver';

export interface CitationStyleMeta {
  id: CitationStyleId;
  label: string;
  shortLabel: string;
  category: 'numeric' | 'author-year';
  description: string;
}

export const CITATION_STYLES: CitationStyleMeta[] = [
  {
    id: 'gbt7714_numeric',
    label: 'GB/T 7714-2015（顺序编码）',
    shortLabel: 'GB/T 顺序',
    category: 'numeric',
    description: '国内毕业论文与中文期刊最常用国标格式',
  },
  {
    id: 'gbt7714_author_year',
    label: 'GB/T 7714-2015（著者-出版年）',
    shortLabel: 'GB/T 年代',
    category: 'author-year',
    description: '国标著者-出版年制，适合社科与综述类论文',
  },
  {
    id: 'ieee',
    label: 'IEEE',
    shortLabel: 'IEEE',
    category: 'numeric',
    description: '电子、计算机与工程类顶会/期刊常用格式',
  },
  {
    id: 'apa7',
    label: 'APA 7th',
    shortLabel: 'APA 7',
    category: 'author-year',
    description: '心理、教育与社科类通用著者-年份格式',
  },
  {
    id: 'nature',
    label: 'Nature',
    shortLabel: 'Nature',
    category: 'numeric',
    description: 'Nature 系列期刊简洁编号引用格式',
  },
  {
    id: 'science',
    label: 'Science',
    shortLabel: 'Science',
    category: 'numeric',
    description: 'Science 系列期刊括号编号格式',
  },
  {
    id: 'mla9',
    label: 'MLA 9th',
    shortLabel: 'MLA 9',
    category: 'author-year',
    description: '人文学科常见引号标题与页码格式',
  },
  {
    id: 'chicago',
    label: 'Chicago (Author-Date)',
    shortLabel: 'Chicago',
    category: 'author-year',
    description: '芝加哥著者-日期学术出版格式',
  },
  {
    id: 'vancouver',
    label: 'Vancouver',
    shortLabel: 'Vancouver',
    category: 'numeric',
    description: '生物医学与临床期刊通用数字引用格式',
  },
];

export const CITATION_STYLE_STORAGE_KEY = 'paperflow_citation_style';

export function loadSavedCitationStyle(): CitationStyleId {
  try {
    const raw = localStorage.getItem(CITATION_STYLE_STORAGE_KEY);
    if (raw && CITATION_STYLES.some((s) => s.id === raw)) {
      return raw as CitationStyleId;
    }
  } catch {
    // ignore
  }
  return 'gbt7714_numeric';
}

export interface CitationSegment {
  text: string;
  italic?: boolean;
  bold?: boolean;
}

export interface FormattedCitation {
  paperId: string;
  index: number;
  segments: CitationSegment[];
  plainText: string;
  inText: string;
  missingFields: string[];
}

export interface ParsedAuthor {
  raw: string;
  isCjk: boolean;
  family: string;
  given: string;
  initials: string[]; // ['A', 'B']
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

function isCjkText(text: string): boolean {
  return CJK_RE.test(text || '');
}

function cleanDoi(doi?: string): string {
  const raw = (doi || '').trim();
  if (!raw) return '';
  return raw.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').trim();
}

function stripTrailingPunct(text: string): string {
  return (text || '').trim().replace(/[.。]+$/, '').trim();
}

function extractYear(year?: string): string {
  const m = (year || '').match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : (year || '').trim();
}

function getGbtDocType(refType?: string, venue?: string): string {
  const rt = (refType || '').toUpperCase();
  if (rt === 'CONF' || rt === 'CPAPER') return '[C]';
  if (rt === 'BOOK' || rt === 'CHAP') return '[M]';
  if (rt === 'THES') return '[D]';
  if (rt === 'ELEC' || rt === 'WEB') return '[EB/OL]';
  if (rt === 'RPRT') return '[R]';
  if (venue && /conference|proceedings|symposium|workshop|cvpr|iccv|eccv|neurips|icml|iclr|acl|emnlp|aaai|会议/i.test(venue)) {
    return '[C]';
  }
  return '[J]';
}

export function parseAuthors(raw: string): ParsedAuthor[] {
  const trimmed = (raw || '').trim();
  if (!trimmed) return [];

  let parts: string[] = [];
  if (/[;；、]/.test(trimmed)) {
    parts = trimmed.split(/[;；、]+/);
  } else if (/\s+(?:and|&)\s+/i.test(trimmed)) {
    parts = trimmed.split(/\s+(?:and|&)\s+/i).flatMap((seg) => {
      // Handle "Smith, A., Jones, B. and Lee, C."
      const commaTokens = seg.split(',').map((s) => s.trim()).filter(Boolean);
      if (commaTokens.length === 2 && !/\s/.test(commaTokens[0])) {
        return [`${commaTokens[0]}, ${commaTokens[1]}`];
      }
      return commaTokens;
    });
  } else if (trimmed.includes(',')) {
    const tokens = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    if (tokens.length === 2 && !isCjkText(trimmed) && !/\s/.test(tokens[0])) {
      // Single Western author in "Last, First" format
      parts = [trimmed];
    } else if (
      tokens.length >= 4 &&
      tokens.length % 2 === 0 &&
      tokens.every((t, i) => (i % 2 === 0 ? !t.includes(' ') : /^[A-Za-z.\-\s]+$/.test(t)))
    ) {
      // Paired "Last1, First1, Last2, First2"
      for (let i = 0; i < tokens.length; i += 2) {
        parts.push(`${tokens[i]}, ${tokens[i + 1]}`);
      }
    } else {
      parts = tokens;
    }
  } else {
    parts = [trimmed];
  }

  return parts
    .map((p) => p.trim().replace(/\s+/g, ' '))
    .filter((p) => p && !/^(?:et al\.?|等)$/i.test(p))
    .map((name) => {
      if (isCjkText(name)) {
        return { raw: name, isCjk: true, family: name, given: '', initials: [] };
      }
      let family = '';
      let given = '';
      if (name.includes(',')) {
        const [f, ...rest] = name.split(',');
        family = f.trim();
        given = rest.join(' ').trim();
      } else {
        const tokens = name.split(/\s+/).filter(Boolean);
        if (tokens.length === 1) {
          family = tokens[0];
        } else {
          family = tokens[tokens.length - 1];
          given = tokens.slice(0, -1).join(' ');
        }
      }
      const initials = given
        .split(/[\s.-]+/)
        .map((t) => t.replace(/[^A-Za-z]/g, ''))
        .filter(Boolean)
        .map((t) => t[0].toUpperCase());
      return { raw: name, isCjk: false, family, given, initials };
    });
}

function fmtGbtAuthor(a: ParsedAuthor): string {
  if (a.isCjk) return a.raw;
  const initStr = a.initials.join(' ');
  return initStr ? `${a.family.toUpperCase()} ${initStr}` : a.family.toUpperCase();
}

function fmtIeeeAuthor(a: ParsedAuthor): string {
  if (a.isCjk) return a.raw;
  const initStr = a.initials.map((c) => `${c}.`).join(' ');
  return initStr ? `${initStr} ${a.family}` : a.family;
}

function fmtApaAuthor(a: ParsedAuthor): string {
  if (a.isCjk) return a.raw;
  const initStr = a.initials.map((c) => `${c}.`).join(' ');
  return initStr ? `${a.family}, ${initStr}` : a.family;
}

function fmtNatureAuthor(a: ParsedAuthor): string {
  if (a.isCjk) return a.raw;
  const initStr = a.initials.map((c) => `${c}.`).join(' ');
  return initStr ? `${a.family}, ${initStr}` : a.family;
}

function fmtVancouverAuthor(a: ParsedAuthor): string {
  if (a.isCjk) return a.raw;
  const initStr = a.initials.join('');
  return initStr ? `${a.family} ${initStr}` : a.family;
}

function fmtFullLastFirst(a: ParsedAuthor): string {
  if (a.isCjk) return a.raw;
  return a.given ? `${a.family}, ${a.given}` : a.family;
}

function fmtFullFirstLast(a: ParsedAuthor): string {
  if (a.isCjk) return a.raw;
  return a.given ? `${a.given} ${a.family}` : a.family;
}

function getInTextAuthorLabel(authors: ParsedAuthor[], isCjk: boolean): string {
  if (authors.length === 0) return 'Anon.';
  if (authors.length === 1) return authors[0].family || authors[0].raw;
  if (authors.length === 2) {
    const a1 = authors[0].family || authors[0].raw;
    const a2 = authors[1].family || authors[1].raw;
    return isCjk ? `${a1}和${a2}` : `${a1} & ${a2}`;
  }
  const first = authors[0].family || authors[0].raw;
  return isCjk ? `${first}等` : `${first} et al.`;
}

function compactSegments(raw: CitationSegment[]): CitationSegment[] {
  const out: CitationSegment[] = [];
  for (const seg of raw) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && Boolean(prev.italic) === Boolean(seg.italic) && Boolean(prev.bold) === Boolean(seg.bold)) {
      prev.text += seg.text;
    } else {
      out.push({
        text: seg.text,
        ...(seg.italic ? { italic: true } : {}),
        ...(seg.bold ? { bold: true } : {}),
      });
    }
  }
  return out;
}

export function formatCitation(
  paper: Paper,
  style: CitationStyleId,
  index: number,
  options?: { includeDoi?: boolean }
): FormattedCitation {
  const includeDoi = options?.includeDoi !== false;
  const authors = parseAuthors(paper.authors || '');
  const title = stripTrailingPunct(paper.title || 'Untitled');
  const venue = stripTrailingPunct(paper.venue || '');
  const year = extractYear(paper.year);
  const doi = cleanDoi(paper.doi);
  const url = (paper.url || '').trim();
  const cjk = isCjkText(title) || authors.some((a) => a.isCjk);

  const missingFields: string[] = [];
  if (authors.length === 0) missingFields.push('缺作者');
  if (!year) missingFields.push('缺年份');
  if (!venue) missingFields.push('缺期刊/会议');

  const segs: CitationSegment[] = [];
  let inText = `[${index}]`;

  if (style === 'gbt7714_numeric' || style === 'gbt7714_author_year') {
    const authList =
      authors.length === 0
        ? ''
        : authors.length <= 3
          ? authors.map(fmtGbtAuthor).join(', ')
          : `${authors.slice(0, 3).map(fmtGbtAuthor).join(', ')}, ${cjk ? '等' : 'et al'}`;
    const docType = getGbtDocType(paper.ref_type, venue);

    if (style === 'gbt7714_numeric') {
      segs.push({ text: `[${index}] ` });
      if (authList) segs.push({ text: `${authList}. ` });
      segs.push({ text: `${title}${docType}. ` });
      if (venue && year) segs.push({ text: `${venue}, ${year}.` });
      else if (venue) segs.push({ text: `${venue}.` });
      else if (year) segs.push({ text: `${year}.` });
      if (includeDoi && doi) segs.push({ text: ` DOI: ${doi}.` });
      else if (includeDoi && !doi && url && docType === '[EB/OL]') segs.push({ text: ` ${url}.` });
      inText = `[${index}]`;
    } else {
      if (authList) segs.push({ text: `${authList}, ` });
      segs.push({ text: `${year || 'n.d.'}. ` });
      segs.push({ text: `${title}${docType}. ` });
      if (venue) segs.push({ text: `${venue}.` });
      if (includeDoi && doi) segs.push({ text: ` DOI: ${doi}.` });
      inText = `(${getInTextAuthorLabel(authors, cjk)}, ${year || 'n.d.'})`;
    }
  } else if (style === 'ieee') {
    const authStr =
      authors.length === 0
        ? ''
        : authors.length <= 6
          ? authors.length === 1
            ? fmtIeeeAuthor(authors[0])
            : authors.length === 2
              ? `${fmtIeeeAuthor(authors[0])} and ${fmtIeeeAuthor(authors[1])}`
              : `${authors.slice(0, -1).map(fmtIeeeAuthor).join(', ')}, and ${fmtIeeeAuthor(authors[authors.length - 1])}`
          : `${fmtIeeeAuthor(authors[0])} et al.`;
    segs.push({ text: `[${index}] ` });
    if (authStr) segs.push({ text: `${authStr}, ` });
    segs.push({ text: `"${title}," ` });
    if (venue) {
      segs.push({ text: venue, italic: true });
      segs.push({ text: year ? `, ${year}.` : '.' });
    } else if (year) {
      segs.push({ text: `${year}.` });
    }
    if (includeDoi && doi) segs.push({ text: ` doi: ${doi}.` });
    inText = `[${index}]`;
  } else if (style === 'apa7') {
    let authStr = '';
    if (authors.length === 1) authStr = fmtApaAuthor(authors[0]);
    else if (authors.length === 2) authStr = `${fmtApaAuthor(authors[0])}, & ${fmtApaAuthor(authors[1])}`;
    else if (authors.length > 2 && authors.length <= 20) {
      authStr = `${authors.slice(0, -1).map(fmtApaAuthor).join(', ')}, & ${fmtApaAuthor(authors[authors.length - 1])}`;
    } else if (authors.length > 20) {
      authStr = `${authors.slice(0, 19).map(fmtApaAuthor).join(', ')}, ... ${fmtApaAuthor(authors[authors.length - 1])}`;
    }
    if (authStr) segs.push({ text: `${authStr} ` });
    segs.push({ text: `(${year || 'n.d.'}). ` });
    segs.push({ text: `${title}.` });
    if (venue) {
      segs.push({ text: ' ' });
      segs.push({ text: venue, italic: true });
      segs.push({ text: '.' });
    }
    if (includeDoi && doi) segs.push({ text: ` https://doi.org/${doi}` });
    else if (includeDoi && !doi && url) segs.push({ text: ` ${url}` });
    inText = `(${getInTextAuthorLabel(authors, cjk)}, ${year || 'n.d.'})`;
  } else if (style === 'nature') {
    const authStr =
      authors.length === 0
        ? ''
        : authors.length <= 5
          ? authors.map(fmtNatureAuthor).join(', ')
          : `${fmtNatureAuthor(authors[0])} et al.`;
    segs.push({ text: `${index}. ` });
    if (authStr) segs.push({ text: `${authStr} ` });
    segs.push({ text: `${title}.` });
    if (venue) {
      segs.push({ text: ' ' });
      segs.push({ text: venue, italic: true });
    }
    if (year) segs.push({ text: ` (${year}).` });
    if (includeDoi && doi) segs.push({ text: ` https://doi.org/${doi}` });
    inText = `[${index}]`;
  } else if (style === 'science') {
    const authStr =
      authors.length === 0
        ? ''
        : authors.length <= 5
          ? authors.map(fmtIeeeAuthor).join(', ')
          : `${fmtIeeeAuthor(authors[0])} et al.`;
    segs.push({ text: `${index}. ` });
    if (authStr) segs.push({ text: `${authStr}, ` });
    segs.push({ text: `${title}.` });
    if (venue) {
      segs.push({ text: ' ' });
      segs.push({ text: venue, italic: true });
    }
    if (year) segs.push({ text: ` (${year})` });
    if (includeDoi && doi) segs.push({ text: `, doi:${doi}` });
    segs.push({ text: '.' });
    inText = `(${index})`;
  } else if (style === 'mla9') {
    let authStr = '';
    if (authors.length === 1) authStr = fmtFullLastFirst(authors[0]);
    else if (authors.length === 2) authStr = `${fmtFullLastFirst(authors[0])}, and ${fmtFullFirstLast(authors[1])}`;
    else if (authors.length >= 3) authStr = `${fmtFullLastFirst(authors[0])}, et al.`;
    if (authStr) segs.push({ text: `${authStr} ` });
    segs.push({ text: `"${title}."` });
    if (venue) {
      segs.push({ text: ' ' });
      segs.push({ text: venue, italic: true });
      segs.push({ text: year ? `, ${year}` : '' });
    } else if (year) {
      segs.push({ text: ` ${year}` });
    }
    if (includeDoi && doi) segs.push({ text: `, https://doi.org/${doi}.` });
    else segs.push({ text: '.' });
    inText = `(${authors[0]?.family || authors[0]?.raw || title.slice(0, 14)})`;
  } else if (style === 'chicago') {
    let authStr = '';
    if (authors.length === 1) authStr = fmtFullLastFirst(authors[0]);
    else if (authors.length === 2) authStr = `${fmtFullLastFirst(authors[0])}, and ${fmtFullFirstLast(authors[1])}`;
    else if (authors.length === 3) {
      authStr = `${fmtFullLastFirst(authors[0])}, ${fmtFullFirstLast(authors[1])}, and ${fmtFullFirstLast(authors[2])}`;
    } else if (authors.length > 3) {
      authStr = `${fmtFullLastFirst(authors[0])}, et al.`;
    }
    if (authStr) segs.push({ text: `${authStr} ` });
    segs.push({ text: `${year || 'n.d.'}. ` });
    segs.push({ text: `"${title}."` });
    if (venue) {
      segs.push({ text: ' ' });
      segs.push({ text: venue, italic: true });
      segs.push({ text: '.' });
    }
    if (includeDoi && doi) segs.push({ text: ` https://doi.org/${doi}.` });
    inText = `(${getInTextAuthorLabel(authors, cjk)} ${year || 'n.d.'})`;
  } else {
    // vancouver
    const authStr =
      authors.length === 0
        ? ''
        : authors.length <= 6
          ? authors.map(fmtVancouverAuthor).join(', ')
          : `${authors.slice(0, 6).map(fmtVancouverAuthor).join(', ')}, et al`;
    segs.push({ text: `${index}. ` });
    if (authStr) segs.push({ text: `${authStr}. ` });
    segs.push({ text: `${title}. ` });
    if (venue) segs.push({ text: `${venue}. ` });
    if (year) segs.push({ text: `${year}.` });
    if (includeDoi && doi) segs.push({ text: ` doi:${doi}.` });
    inText = `(${index})`;
  }

  const normalized = compactSegments(segs);
  const plainText = normalized.map((s) => s.text).join('').trim();
  return { paperId: paper.id, index, segments: normalized, plainText, inText, missingFields };
}

function collapseRuns(nums: number[]): string {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    if (j === i) parts.push(`${sorted[i]}`);
    else if (j === i + 1) parts.push(`${sorted[i]}, ${sorted[j]}`);
    else parts.push(`${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(', ');
}

export function formatCombinedInText(items: FormattedCitation[], style: CitationStyleId): string {
  if (items.length === 0) return '';
  const meta = CITATION_STYLES.find((s) => s.id === style);
  if (meta?.category === 'numeric') {
    const body = collapseRuns(items.map((it) => it.index));
    if (style === 'science' || style === 'vancouver') return `(${body})`;
    return `[${body}]`;
  }
  const inner = items.map((it) => it.inText.replace(/^\(|\)$/g, '')).join('; ');
  return `(${inner})`;
}

function escapeHtml(text: string): string {
  return (text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildBibliographyHtml(items: FormattedCitation[]): string {
  const ps = items.map((item) => {
    const inner = item.segments
      .map((s) => {
        const safe = escapeHtml(s.text);
        if (s.bold && s.italic) return `<b><i>${safe}</i></b>`;
        if (s.bold) return `<b>${safe}</b>`;
        if (s.italic) return `<i>${safe}</i>`;
        return safe;
      })
      .join('');
    return `<p style="margin:0 0 6pt 0;padding-left:2em;text-indent:-2em;font-family:'Times New Roman','SimSun',serif;font-size:10.5pt;line-height:1.5;">${inner}</p>`;
  });
  return `<div>${ps.join('\n')}</div>`;
}

export async function copyRichBibliography(items: FormattedCitation[]): Promise<'rich' | 'plain'> {
  const plain = items.map((it) => it.plainText).join('\n');
  const html = buildBibliographyHtml(items);
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        }),
      ]);
      return 'rich';
    }
  } catch {
    // fall through to plain clipboard write
  }
  await navigator.clipboard.writeText(plain);
  return 'plain';
}

function makeBibKey(paper: Paper, idx: number, used: Set<string>): string {
  const first = parseAuthors(paper.authors || '')[0];
  const rawLast = (first?.family || 'paper').replace(/[^A-Za-z0-9]/g, '').toLowerCase() || 'paper';
  const yr = extractYear(paper.year) || 'nd';
  let key = `${rawLast}${yr}`;
  if (used.has(key)) {
    key = `${rawLast}${yr}_${idx + 1}`;
  }
  used.add(key);
  return key;
}

export function buildBibtex(papers: Paper[]): string {
  const used = new Set<string>();
  return papers
    .map((p, idx) => {
      const key = makeBibKey(p, idx, used);
      const isConf =
        (p.ref_type || '').toUpperCase() === 'CONF' ||
        /conference|proceedings|cvpr|iccv|eccv|neurips|icml|iclr|acl|emnlp|aaai/i.test(p.venue || '');
      const entryType = isConf ? 'inproceedings' : 'article';
      const fields: string[] = [`  title = {${(p.title || '').trim()}}`];
      const authors = parseAuthors(p.authors || '');
      if (authors.length > 0) {
        fields.push(`  author = {${authors.map((a) => a.raw).join(' and ')}}`);
      }
      if (p.venue?.trim()) {
        fields.push(`  ${isConf ? 'booktitle' : 'journal'} = {${p.venue.trim()}}`);
      }
      const yr = extractYear(p.year);
      if (yr) fields.push(`  year = {${yr}}`);
      const doi = cleanDoi(p.doi);
      if (doi) fields.push(`  doi = {${doi}}`);
      if (p.url?.trim()) fields.push(`  url = {${p.url.trim()}}`);
      return `@${entryType}{${key},\n${fields.join(',\n')}\n}`;
    })
    .join('\n\n');
}

export function buildRis(papers: Paper[]): string {
  return papers
    .map((p) => {
      const lines: string[] = [`TY  - ${(p.ref_type || 'JOUR').toUpperCase()}`];
      if (p.title?.trim()) lines.push(`TI  - ${p.title.trim()}`);
      for (const a of parseAuthors(p.authors || '')) {
        lines.push(`AU  - ${a.raw}`);
      }
      const yr = extractYear(p.year);
      if (yr) lines.push(`PY  - ${yr}`);
      if (p.venue?.trim()) lines.push(`JO  - ${p.venue.trim()}`);
      const doi = cleanDoi(p.doi);
      if (doi) lines.push(`DO  - ${doi}`);
      if (p.url?.trim()) lines.push(`UR  - ${p.url.trim()}`);
      if (p.abstract?.trim()) lines.push(`AB  - ${p.abstract.trim().replace(/\s+/g, ' ')}`);
      lines.push('ER  - ');
      return lines.join('\n');
    })
    .join('\n\n');
}
