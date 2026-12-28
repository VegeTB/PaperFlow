import type { PdfRect } from '../../api/client';
import type { Paragraph } from '../../types';

export function rangeRects(range: Range, page: HTMLElement): PdfRect[] {
  const bounds = page.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return [];
  return Array.from(range.getClientRects()).flatMap((rect) => {
    const x = Math.max(0, (rect.left - bounds.left) / bounds.width);
    const y = Math.max(0, (rect.top - bounds.top) / bounds.height);
    const w = Math.min(1, (rect.right - bounds.left) / bounds.width) - x;
    const h = Math.min(1, (rect.bottom - bounds.top) / bounds.height) - y;
    return w > 0.0002 && h > 0.0002 ? [[x, y, w, h] as PdfRect] : [];
  }).filter((rect, _, all) => !all.some((other) => other !== rect && other[2] > rect[2] + 0.001 &&
    other[0] <= rect[0] && other[1] <= rect[1] + 0.001 && other[0] + other[2] >= rect[0] + rect[2] && other[1] + other[3] >= rect[1] + rect[3] - 0.001));
}

const compact = (text: string) => text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function buildBigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < s.length - 1; i += 1) {
    out.add(s.slice(i, i + 2));
  }
  return out;
}

export function findMatchingParagraphId(
  paragraphs: Paragraph[],
  selectedText: string
): string | null {
  const needle = compact(selectedText);
  if (needle.length < 3 || paragraphs.length === 0) return null;

  // 1. Exact compact substring containment (prefer shortest matching paragraph)
  let bestContain: { id: string; len: number } | null = null;
  for (const p of paragraphs) {
    const hay = compact(p.source_text || '');
    if (!hay) continue;
    if (hay.includes(needle) || (hay.length >= 8 && needle.includes(hay))) {
      const dist = Math.abs(hay.length - needle.length);
      if (!bestContain || dist < bestContain.len) {
        bestContain = { id: p.id, len: dist };
      }
    }
  }
  if (bestContain) return bestContain.id;

  // 2. Fallback: bigram recall for slightly divergent PDF text-layer vs reconstructed source
  if (needle.length < 8) return null;
  const nGrams = buildBigrams(needle);
  if (nGrams.size === 0) return null;
  let bestScore = 0;
  let bestId: string | null = null;
  for (const p of paragraphs) {
    const hay = compact(p.source_text || '');
    if (hay.length < 4) continue;
    const hGrams = buildBigrams(hay);
    let hits = 0;
    nGrams.forEach((g) => {
      if (hGrams.has(g)) hits += 1;
    });
    const score = hits / nGrams.size;
    if (score >= 0.45 && score > bestScore) {
      bestScore = score;
      bestId = p.id;
    }
  }
  return bestId;
}

export function findPdfSource(layer: HTMLElement, source: string): PdfRect[] {
  let pageText = '';
  const positions: { node: Text; offset: number; length: number }[] = [];
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    let offset = 0;
    for (const char of node.data) {
      const part = compact(char);
      pageText += part;
      for (let i = 0; i < part.length; i++) positions.push({ node, offset, length: char.length });
      offset += char.length;
    }
  }
  const target = compact(source);
  // A unique leading excerpt can locate a paragraph merged across adjacent pages.
  for (const needle of [target, ...(target.length > 100 ? [target.slice(0, 85)] : [])]) {
    if (needle.length < 4) continue;
    const index = pageText.indexOf(needle);
    if (index < 0 || pageText.indexOf(needle, index + 1) !== -1) continue;
    const start = positions[index];
    const end = positions[index + needle.length - 1];
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset + end.length);
    return rangeRects(range, layer);
  }
  return [];
}
