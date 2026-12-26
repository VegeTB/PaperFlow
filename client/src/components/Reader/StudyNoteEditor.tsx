import React, { useEffect, useRef, useState } from 'react';
import { useEditor, useEditorState, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import {
  Bold,
  FileDown,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  Loader2,
  Quote,
  Redo2,
  Save,
  Table2,
  Trash2,
  Undo2,
} from 'lucide-react';
import { api } from '../../api/client';
import { markdownToTiptapNodes } from '../../utils/markdownToTiptap';

export interface NoteInsertCommand {
  id: number;
  type: 'quote' | 'image' | 'markdown';
  page: number;
  text?: string;
  src?: string;
  alt?: string;
}

export function StudyNoteEditor({
  paperId,
  paperTitle = 'paper',
  citation,
  insertCommand,
  onDirty,
}: {
  paperId: string;
  paperTitle?: string;
  citation?: { page: number; text: string };
  insertCommand?: NoteInsertCommand | null;
  onDirty: (dirty: boolean) => void;
}) {
  const revision = useRef(0);
  const changes = useRef(0);
  const saving = useRef(false);
  const lastInsertIdRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [ready, setReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [status, setStatus] = useState('正在加载笔记…');
  const [attempt, setAttempt] = useState(0);

  const uploadAndInsertImage = async (file: File | Blob, editorInstance: ReturnType<typeof useEditor> | null) => {
    if (!editorInstance || uploadingImg) return;
    setUploadingImg(true);
    setStatus('正在上传图片…');
    try {
      const name = file instanceof File ? file.name : 'pasted-image.png';
      const res = await api.uploadNoteImage(paperId, file, name);
      editorInstance
        .chain()
        .focus()
        .insertContent([
          { type: 'image', attrs: { src: res.url, alt: name } },
          { type: 'paragraph' },
        ])
        .run();
      setStatus('图片已插入（记得保存笔记）');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '图片上传失败');
    } finally {
      setUploadingImg(false);
    }
  };

  const editorRef = useRef<ReturnType<typeof useEditor> | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: false, heading: { levels: [2, 3] } }),
      Image.configure({ inline: false, allowBase64: false }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
    ],
    editable: false,
    editorProps: {
      attributes: {
        class: 'study-note-content',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': '笔记正文',
      },
      handlePaste: (_view, event) => {
        const items = Array.from(event.clipboardData?.items || []);
        const imgItem = items.find((it) => it.type.startsWith('image/'));
        if (!imgItem) return false;
        const blob = imgItem.getAsFile();
        if (!blob) return false;
        event.preventDefault();
        void uploadAndInsertImage(blob, editorRef.current);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = Array.from(event.dataTransfer?.files || []);
        const imgFile = files.find((f) => f.type.startsWith('image/'));
        if (!imgFile) return false;
        event.preventDefault();
        void uploadAndInsertImage(imgFile, editorRef.current);
        return true;
      },
    },
    onUpdate: () => {
      changes.current++;
      setDirty(true);
      onDirty(true);
      setStatus('有未保存的修改');
    },
  });

  editorRef.current = editor;

  const tools = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e?.isActive('bold'),
      italic: e?.isActive('italic'),
      h2: e?.isActive('heading', { level: 2 }),
      h3: e?.isActive('heading', { level: 3 }),
      list: e?.isActive('bulletList'),
      ordered: e?.isActive('orderedList'),
      quote: e?.isActive('blockquote'),
      inTable: e?.isActive('table'),
    }),
  });

  useEffect(() => {
    if (!editor) return;
    let active = true;
    api
      .getStudyNote(paperId)
      .then((note) => {
        if (!active) return;
        editor.commands.setContent(note.document, { emitUpdate: false, errorOnInvalidContent: true });
        revision.current = note.revision;
        editor.setEditable(true, false);
        setReady(true);
        setStatus('已同步');
      })
      .catch((err) => {
        if (active) setStatus(err instanceof Error ? err.message : '无法加载笔记');
      });
    return () => {
      active = false;
    };
  }, [editor, paperId, attempt]);

  // Execute one-click direct insertions from PDF/Translation panes (strictly once per command id)
  useEffect(() => {
    if (!editor || !ready || !insertCommand) return;
    if (insertCommand.id === lastInsertIdRef.current) return;
    lastInsertIdRef.current = insertCommand.id;

    if (insertCommand.type === 'quote' && insertCommand.text) {
      editor
        .chain()
        .focus('end')
        .insertContent([
          {
            type: 'blockquote',
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: `[第 ${insertCommand.page} 页] ${insertCommand.text}`,
                  },
                ],
              },
            ],
          },
          { type: 'paragraph' },
        ])
        .run();
    } else if (insertCommand.type === 'image' && insertCommand.src) {
      editor
        .chain()
        .focus('end')
        .insertContent([
          {
            type: 'image',
            attrs: {
              src: insertCommand.src,
              alt: insertCommand.alt || `第 ${insertCommand.page} 页截图`,
            },
          },
          { type: 'paragraph' },
        ])
        .run();
      setStatus(`已插入第 ${insertCommand.page} 页截图（记得保存）`);
    } else if (insertCommand.type === 'markdown' && insertCommand.text) {
      const nodes = markdownToTiptapNodes(insertCommand.text);
      if (nodes.length > 0) {
        editor.chain().focus('end').insertContent(nodes).run();
        setStatus('已插入 Copilot 回复（记得保存笔记）');
      }
    }
  }, [editor, ready, insertCommand]);

  async function save() {
    if (!editor || !ready || !dirty || saving.current) return;
    saving.current = true;
    const version = changes.current;
    setStatus('正在保存…');
    try {
      const result = await api.saveStudyNote(paperId, editor.getJSON(), revision.current);
      revision.current = result.revision;
      if (version === changes.current) {
        setDirty(false);
        onDirty(false);
        setStatus('已同步');
      } else {
        setStatus('有未保存的修改');
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '保存失败');
    } finally {
      saving.current = false;
    }
  }

  async function exportDocx() {
    if (!editor || !ready || exporting) return;
    setExporting(true);
    try {
      await api.exportStudyNoteDocx(paperId, paperTitle, editor.getJSON());
      setStatus(dirty ? '已导出 Word（笔记仍有未保存修改）' : '已导出 Word (.docx)');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : '导出 Word 失败');
    } finally {
      setExporting(false);
    }
  }

  const title = (name: string) => ({
    title: name,
    'aria-label': name,
    type: 'button' as const,
    disabled: !ready,
  });

  return (
    <section
      aria-label="整理笔记"
      className="flex h-full min-h-0 flex-col bg-[var(--r-paper)]"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          void save();
        }
      }}
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--r-border)] px-3 py-2 text-xs">
        <h2 className="font-semibold text-[var(--r-text)]">整理笔记</h2>
        <div className="flex items-center gap-1.5">
          <button
            {...title('导出 Word (.docx)')}
            disabled={!ready || exporting}
            onClick={() => void exportDocx()}
            className="inline-flex items-center gap-1 rounded border border-[var(--r-border)] bg-[var(--r-paper)] px-2 py-1 text-[11px] font-medium text-[var(--r-text)] hover:border-teal-500 hover:text-teal-700 disabled:opacity-40"
          >
            {exporting ? <Loader2 size={13} className="animate-spin" /> : <FileDown size={13} />}
            导出 Word
          </button>
          <button
            {...title('保存笔记')}
            disabled={!ready || !dirty || saving.current}
            onClick={() => void save()}
            className="inline-flex items-center gap-1 rounded bg-teal-700 px-2 py-1 text-[11px] font-medium text-white hover:bg-teal-800 disabled:opacity-40"
          >
            <Save size={13} />
            保存
          </button>
        </div>
        <div role="status" className="w-full break-words text-[11px] text-[var(--r-muted)]">
          {status}
        </div>
        {!ready && status !== '正在加载笔记…' && (
          <button
            type="button"
            className="text-teal-700 underline"
            onClick={() => {
              setStatus('正在加载笔记…');
              setAttempt((n) => n + 1);
            }}
          >
            重新加载
          </button>
        )}
      </header>

      <div className="study-toolbar flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--r-border)] px-2 py-1.5">
        <button {...title('撤销')} onClick={() => editor?.chain().focus().undo().run()}>
          <Undo2 size={15} />
        </button>
        <button {...title('重做')} onClick={() => editor?.chain().focus().redo().run()}>
          <Redo2 size={15} />
        </button>
        <button
          {...title('二级标题')}
          aria-pressed={!!tools?.h2}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 size={15} />
        </button>
        <button
          {...title('三级标题')}
          aria-pressed={!!tools?.h3}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
        >
          <Heading3 size={15} />
        </button>
        <button
          {...title('加粗')}
          aria-pressed={!!tools?.bold}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          <Bold size={15} />
        </button>
        <button
          {...title('斜体')}
          aria-pressed={!!tools?.italic}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          <Italic size={15} />
        </button>
        <button
          {...title('项目列表')}
          aria-pressed={!!tools?.list}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
        >
          <List size={15} />
        </button>
        <button
          {...title('编号列表')}
          aria-pressed={!!tools?.ordered}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered size={15} />
        </button>
        <button
          {...title('引用块')}
          aria-pressed={!!tools?.quote}
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
        >
          <Quote size={15} />
        </button>
        <button
          {...title('插入图片')}
          disabled={!ready || uploadingImg}
          onClick={() => fileInputRef.current?.click()}
        >
          {uploadingImg ? <Loader2 size={15} className="animate-spin" /> : <ImagePlus size={15} />}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void uploadAndInsertImage(f, editor);
          }}
        />
        <button
          {...title('插入表格')}
          aria-pressed={!!tools?.inTable}
          onClick={() =>
            editor
              ?.chain()
              .focus()
              .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
              .run()
          }
        >
          <Table2 size={15} />
        </button>

        {citation && (
          <button
            {...title('插入选中的引文')}
            onClick={() =>
              editor
                ?.chain()
                .focus('end')
                .insertContent([
                  {
                    type: 'blockquote',
                    content: [
                      {
                        type: 'paragraph',
                        content: [{ type: 'text', text: `[第 ${citation.page} 页] ${citation.text}` }],
                      },
                    ],
                  },
                  { type: 'paragraph' },
                ])
                .run()
            }
            className="ml-auto rounded bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700 hover:bg-teal-100"
          >
            插入引文
          </button>
        )}
      </div>

      {/* Contextual Table Editing Sub-Bar */}
      {tools?.inTable && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--r-border)] bg-teal-50/60 px-2 py-1 text-[11px] text-teal-900">
          <span className="mr-1 font-medium">表格：</span>
          <button type="button" onClick={() => editor?.chain().focus().addRowAfter().run()} className="rounded bg-white px-1.5 py-0.5 shadow-2xs hover:bg-teal-100">+行</button>
          <button type="button" onClick={() => editor?.chain().focus().deleteRow().run()} className="rounded bg-white px-1.5 py-0.5 shadow-2xs hover:bg-teal-100">-行</button>
          <button type="button" onClick={() => editor?.chain().focus().addColumnAfter().run()} className="rounded bg-white px-1.5 py-0.5 shadow-2xs hover:bg-teal-100">+列</button>
          <button type="button" onClick={() => editor?.chain().focus().deleteColumn().run()} className="rounded bg-white px-1.5 py-0.5 shadow-2xs hover:bg-teal-100">-列</button>
          <button type="button" onClick={() => editor?.chain().focus().deleteTable().run()} className="ml-auto inline-flex items-center gap-0.5 rounded bg-white px-1.5 py-0.5 text-rose-600 shadow-2xs hover:bg-rose-50">
            <Trash2 size={11} />删表
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto bg-[var(--r-bg)] p-3">
        <EditorContent editor={editor} />
      </div>
    </section>
  );
}
