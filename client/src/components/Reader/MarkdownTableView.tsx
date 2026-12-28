import React from 'react';
import { renderHighlightedText } from './highlightText';

export interface ParsedMarkdownTable {
  headers: string[];
  rows: string[][];
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

export function parseMarkdownTable(text: string): ParsedMarkdownTable | null {
  const lines = (text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;
  if (!lines[0].includes('|')) return null;
  const sepClean = lines[1].replace(/\|/g, '').replace(/\s+/g, '');
  if (!sepClean || !/^[:\-]+$/.test(sepClean) || !sepClean.includes('-')) return null;

  const headers = splitRow(lines[0]);
  if (headers.length < 2) return null;
  const colCount = headers.length;
  const rows = lines.slice(2).map((line) => {
    const raw = splitRow(line);
    if (raw.length < colCount) {
      return [...raw, ...Array(colCount - raw.length).fill('')];
    }
    return raw.slice(0, colCount);
  });
  return { headers, rows };
}

interface MarkdownTableViewProps {
  table: ParsedMarkdownTable;
  searchQuery?: string;
}

export const MarkdownTableView: React.FC<MarkdownTableViewProps> = ({ table, searchQuery }) => {
  return (
    <div className="my-1 overflow-x-auto rounded-lg border border-[var(--r-border)] bg-[var(--r-paper)]">
      <table className="w-full border-collapse text-left text-[0.86em] leading-snug">
        <thead>
          <tr className="bg-[var(--r-trans-bg)]/85">
            {table.headers.map((h, ci) => (
              <th
                key={ci}
                className="border-b border-r border-[var(--r-border)] px-2.5 py-1.5 font-semibold text-[var(--r-text)] last:border-r-0"
              >
                {renderHighlightedText(h, searchQuery)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, ri) => (
            <tr
              key={ri}
              className="border-b border-[var(--r-border)]/70 last:border-b-0 hover:bg-black/[0.02]"
            >
              {row.map((cell, ci) => (
                <td
                  key={ci}
                  className="border-r border-[var(--r-border)]/60 px-2.5 py-1.5 align-top text-[var(--r-text)] last:border-r-0"
                >
                  {renderHighlightedText(cell, searchQuery)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
