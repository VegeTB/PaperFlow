import type { JSONContent } from '@tiptap/react';

type MarkNode = { type: 'bold' | 'italic' | 'strike' | 'code' };

function pushText(out: JSONContent[], text: string, marks: MarkNode[] = []): void {
  if (!text) return;
  const node: JSONContent = { type: 'text', text };
  if (marks.length > 0) {
    // Deduplicate mark types and keep strictly { type } keys for backend _valid_note
    const seen = new Set<string>();
    const unique: MarkNode[] = [];
    for (const m of marks) {
      if (!seen.has(m.type)) {
        seen.add(m.type);
        unique.push({ type: m.type });
      }
    }
    node.marks = unique;
  }
  out.push(node);
}

/**
 * Parses inline Markdown into strictly valid Tiptap text nodes.
 * Supports **bold**, *italic*, ~~strike~~, `code`, and converts [label](url) to plain text
 * since link marks are disabled in StudyNoteEditor and backend _valid_note.
 */
function parseInline(input: string, baseMarks: MarkNode[] = []): JSONContent[] {
  const out: JSONContent[] = [];
  let i = 0;

  while (i < input.length) {
    // Inline code `...`
    if (input[i] === '`') {
      const end = input.indexOf('`', i + 1);
      if (end > i + 1) {
        pushText(out, input.slice(i + 1, end), [...baseMarks, { type: 'code' }]);
        i = end + 1;
        continue;
      }
    }

    // Markdown link [label](url) -> plain text "label (url)"
    if (input[i] === '[') {
      const closeBracket = input.indexOf(']', i + 1);
      if (closeBracket > i + 1 && input[closeBracket + 1] === '(') {
        const closeParen = input.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = input.slice(i + 1, closeBracket);
          const url = input.slice(closeBracket + 2, closeParen).trim();
          const combined = url && url !== label ? `${label} (${url})` : label;
          pushText(out, combined, baseMarks);
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Bold **...** or __...__
    if (input.startsWith('**', i) || input.startsWith('__', i)) {
      const marker = input.slice(i, i + 2);
      const end = input.indexOf(marker, i + 2);
      if (end > i + 2) {
        out.push(...parseInline(input.slice(i + 2, end), [...baseMarks, { type: 'bold' }]));
        i = end + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (input.startsWith('~~', i)) {
      const end = input.indexOf('~~', i + 2);
      if (end > i + 2) {
        out.push(...parseInline(input.slice(i + 2, end), [...baseMarks, { type: 'strike' }]));
        i = end + 2;
        continue;
      }
    }

    // Italic *...* or _..._
    if ((input[i] === '*' && input[i + 1] !== '*') || (input[i] === '_' && input[i + 1] !== '_')) {
      const marker = input[i];
      const end = input.indexOf(marker, i + 1);
      if (end > i + 1) {
        out.push(...parseInline(input.slice(i + 1, end), [...baseMarks, { type: 'italic' }]));
        i = end + 1;
        continue;
      }
    }

    // Plain run until next potential marker
    let next = i + 1;
    while (
      next < input.length &&
      input[next] !== '`' &&
      input[next] !== '[' &&
      input[next] !== '*' &&
      input[next] !== '_' &&
      input[next] !== '~'
    ) {
      next++;
    }
    pushText(out, input.slice(i, next), baseMarks);
    i = next;
  }

  return out;
}

function makeParagraph(text: string): JSONContent {
  const inline = parseInline(text);
  return inline.length > 0 ? { type: 'paragraph', content: inline } : { type: 'paragraph' };
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = trimmed.replace(/^\||\|$/g, '').split('|');
  return cells.length > 0 && cells.every((c) => /^\s*:?-{2,}:?\s*$/.test(c));
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());
}

/**
 * Converts a Markdown string (e.g. a Copilot assistant reply) into strictly valid
 * Tiptap JSONContent nodes matching StudyNoteEditor extensions and backend _valid_note.
 */
export function markdownToTiptapNodes(markdown: string): JSONContent[] {
  const normalized = (markdown || '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const nodes: JSONContent[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block ```lang ... ```
    const fenceMatch = trimmed.match(/^```([\w.+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || null;
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      const codeText = codeLines.join('\n');
      nodes.push({
        type: 'codeBlock',
        attrs: { language: lang },
        content: codeText ? [{ type: 'text', text: codeText }] : [],
      });
      continue;
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      nodes.push({ type: 'horizontalRule' });
      i++;
      continue;
    }

    // Headings (# / ## -> h2, ###..###### -> h3)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length <= 2 ? 2 : 3;
      const inline = parseInline(headingMatch[2].trim());
      nodes.push(
        inline.length > 0
          ? { type: 'heading', attrs: { level }, content: inline }
          : { type: 'heading', attrs: { level } }
      );
      i++;
      continue;
    }

    // GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headerCells = splitTableRow(trimmed);
      const colCount = Math.max(1, headerCells.length);
      const rows: JSONContent[] = [];
      rows.push({
        type: 'tableRow',
        content: Array.from({ length: colCount }, (_, ci) => ({
          type: 'tableHeader',
          content: [makeParagraph(headerCells[ci] || '')],
        })),
      });
      i += 2;
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        const bodyCells = splitTableRow(lines[i]);
        rows.push({
          type: 'tableRow',
          content: Array.from({ length: colCount }, (_, ci) => ({
            type: 'tableCell',
            content: [makeParagraph(bodyCells[ci] || '')],
          })),
        });
        i++;
      }
      nodes.push({ type: 'table', content: rows });
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const quoteContent: JSONContent[] = [];
      for (const ql of quoteLines) {
        if (ql.trim()) quoteContent.push(makeParagraph(ql.trim()));
      }
      nodes.push({
        type: 'blockquote',
        content: quoteContent.length > 0 ? quoteContent : [{ type: 'paragraph' }],
      });
      continue;
    }

    // Bullet list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: JSONContent[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^[-*+]\s+/, '');
        items.push({ type: 'listItem', content: [makeParagraph(itemText)] });
        i++;
      }
      nodes.push({ type: 'bulletList', content: items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: JSONContent[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^\d+\.\s+/, '');
        items.push({ type: 'listItem', content: [makeParagraph(itemText)] });
        i++;
      }
      nodes.push({ type: 'orderedList', content: items });
      continue;
    }

    // Paragraph (join contiguous plain lines)
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length) {
      const nextRaw = lines[i].trim();
      if (
        !nextRaw ||
        nextRaw.startsWith('```') ||
        /^(#{1,6})\s+/.test(nextRaw) ||
        /^(?:---|\*\*\*|___)\s*$/.test(nextRaw) ||
        /^>\s?/.test(nextRaw) ||
        /^[-*+]\s+/.test(nextRaw) ||
        /^\d+\.\s+/.test(nextRaw) ||
        (nextRaw.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(nextRaw);
      i++;
    }
    nodes.push(makeParagraph(paraLines.join('\n')));
  }

  if (nodes.length > 0) {
    nodes.push({ type: 'paragraph' });
  }
  return nodes;
}
