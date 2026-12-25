import React from 'react';

export function renderHighlightedText(text: string, query?: string): React.ReactNode {
  if (!text) return text;
  const q = (query || '').trim();
  if (!q) return text;

  const lowerText = text.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let matchIdx = 0;

  while (cursor < text.length) {
    const pos = lowerText.indexOf(lowerQuery, cursor);
    if (pos === -1) {
      parts.push(text.slice(cursor));
      break;
    }
    if (pos > cursor) {
      parts.push(text.slice(cursor, pos));
    }
    parts.push(
      <mark
        key={`hl-${matchIdx++}`}
        className="rounded-[3px] bg-amber-300/85 px-0.5 text-slate-900"
      >
        {text.slice(pos, pos + q.length)}
      </mark>
    );
    cursor = pos + q.length;
  }

  return parts.length > 0 ? parts : text;
}
