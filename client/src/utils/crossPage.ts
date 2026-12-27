import type { Paragraph } from '../types';

const CJK_CHAR_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const ABBREV_END_RE =
  /(?:^|[\s(（\[])(?:fig|figs|eq|eqs|ref|refs|sec|tab|no|vs|al|e\.g|i\.e|et\s+al|dr|prof|mr|mrs|ms|cf|approx)\.$/i;
const HEADING_LIKE_START_RE =
  /^(?:\d+(?:\.\d+)*\s+[A-Z\u4e00-\u9fff]|(?:Figure|Fig\.|Table|Algorithm|Theorem|Lemma|Definition|Section|Sec\.)\s*\d+|(?:图|表|算法|定理|引理|定义)\s*\d+)/;
const SENTENCE_END_CHARS = '.!?。！？:：;；';
const CLOSING_WRAP_CHARS = '"\'”’」』）】)]';
const CN_NON_TERMINAL_END = '，、；：,;';
const CN_OPENING_START = '（《“「『(';

function hasTrueSentenceEnd(text: string): boolean {
  const s = (text || '').trim();
  if (!s) return false;
  if (ABBREV_END_RE.test(s)) return false;
  const last = s[s.length - 1];
  if (SENTENCE_END_CHARS.includes(last)) return true;
  if (CLOSING_WRAP_CHARS.includes(last)) {
    let i = s.length - 1;
    while (i >= 0 && CLOSING_WRAP_CHARS.includes(s[i])) {
      i -= 1;
    }
    return i >= 0 && SENTENCE_END_CHARS.includes(s[i]);
  }
  return false;
}

export function looksLikeCrossPageBreak(
  prevPara: Paragraph | null | undefined,
  nextPara: Paragraph | null | undefined
): boolean {
  if (!prevPara || !nextPara) return false;
  if ((prevPara.kind || 'paragraph') !== 'paragraph') return false;
  if ((nextPara.kind || 'paragraph') !== 'paragraph') return false;
  const a = (prevPara.source_text || '').trim();
  const b = (nextPara.source_text || '').trim();
  if (!a || !b) return false;

  const last = a[a.length - 1];
  const first = b[0];

  // 1. Hyphenated word split across page boundary
  if ((last === '-' || last === '\u2010') && /^[A-Za-z]/.test(b)) {
    return true;
  }

  // 2. Explicit lowercase / continuation punctuation start on next page
  if (/^[a-z,;)]/.test(b)) {
    return true;
  }

  // 3. Chinese continuation
  if (
    (CJK_CHAR_RE.test(last) || CN_NON_TERMINAL_END.includes(last)) &&
    (CJK_CHAR_RE.test(first) || CN_OPENING_START.includes(first))
  ) {
    return true;
  }

  // 4. Missing true sentence-ending punctuation (bare `]` / `)` like `[12]` or `(Fig. 2)` is NOT terminal)
  if (!hasTrueSentenceEnd(a) && !HEADING_LIKE_START_RE.test(b)) {
    return true;
  }

  return false;
}

export function findFirstBodyParagraph(paras: Paragraph[]): Paragraph | null {
  for (const p of paras) {
    if ((p.kind || 'paragraph') === 'paragraph' && (p.source_text || '').trim()) {
      return p;
    }
  }
  return null;
}

export function findLastBodyParagraph(paras: Paragraph[]): Paragraph | null {
  for (let i = paras.length - 1; i >= 0; i -= 1) {
    const p = paras[i];
    if ((p.kind || 'paragraph') === 'paragraph' && (p.source_text || '').trim()) {
      return p;
    }
  }
  return null;
}

export function findCrossPageCandidates(
  paragraphsByPage: Map<number, Paragraph[]>
): Array<{ first: Paragraph; second: Paragraph }> {
  const pages = Array.from(paragraphsByPage.keys()).sort((a, b) => a - b);
  const candidates: Array<{ first: Paragraph; second: Paragraph }> = [];
  for (const pg of pages) {
    const nextParas = paragraphsByPage.get(pg + 1);
    if (!nextParas || nextParas.length === 0) continue;
    const currParas = paragraphsByPage.get(pg) || [];
    const first = findLastBodyParagraph(currParas);
    const second = findFirstBodyParagraph(nextParas);
    if (first && second && looksLikeCrossPageBreak(first, second)) {
      candidates.push({ first, second });
    }
  }
  return candidates;
}
