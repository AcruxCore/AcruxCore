import { useRef, useState } from 'react';
import { useAddTextDocument, useUploadDocuments } from '@/api';
import type { KnowledgeBaseKind } from '@/api';
import { cn } from '@/lib/cn';
import { Button, Dialog, DialogFooter, Field, Input, Textarea, useToast } from '@/ui';
import { acceptedFileTypes, partitionFiles } from './knowledge-format';
import { LockNotice } from '@/plan/LockNotice';
import { isFreePlanError } from '@/plan/free-plan-errors';

const DROP_HINT: Record<KnowledgeBaseKind, string> = {
  documents: 'Drop .txt, .md, .pdf or .docx files here (up to 10 MB each)',
  tables: 'Drop .csv or .xlsx files here (up to 10 MB each). Each Excel sheet becomes its own table.',
};

export interface UploadAreaProps {
  kbId: string;
  /** Decides the file types taken; only a documents base offers "Paste text". */
  kind: KnowledgeBaseKind;
}

/**
 * Drag-and-drop or pick files into a base, one request per file. A wrong type or an
 * oversize file is refused here, before anything uploads.
 */
export function UploadArea({ kbId, kind }: UploadAreaProps) {
  const toast = useToast();
  const upload = useUploadDocuments(kbId);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  // The free plan's limit message from the last upload that hit it, shown with the unlock button.
  const [limitMessage, setLimitMessage] = useState<string | null>(null);

  async function send(files: File[]) {
    const { ok, rejected } = partitionFiles(files, kind);
    for (const r of rejected) toast.error(`${r.name}: ${r.reason}`);
    if (ok.length === 0) return;
    try {
      const { added, failed } = await upload.mutateAsync(ok);
      const limited = failed.find((f) => isFreePlanError(f.code));
      setLimitMessage(limited ? limited.message : null);
      for (const f of failed) if (!isFreePlanError(f.code)) toast.error(`${f.name}: ${f.message}`);
      if (added.length > 0) toast.success(added.length === 1 ? `Added ${added[0]!.filename}` : `Added ${added.length} files`);
    } catch (err) {
      toast.error((err as Error).message);
    }
  }

  return (
    <div
      data-testid="kb-dropzone"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void send(Array.from(e.dataTransfer.files));
      }}
      className={cn(
        'flex flex-col items-center gap-3 rounded-xl border border-dashed px-4 py-6 text-center transition-colors',
        dragging ? 'border-accent bg-accent/5' : 'border-line bg-surface',
      )}
    >
      <p className="text-[13px] text-muted">
        {DROP_HINT[kind]}
        {upload.isPending ? ' Uploading…' : ''}
      </p>
      <div className="flex gap-2">
        <Button size="sm" variant="primary" disabled={upload.isPending} onClick={() => inputRef.current?.click()}>
          Choose files
        </Button>
        {kind === 'documents' && (
          <Button size="sm" onClick={() => setPasteOpen(true)}>
            Paste text
          </Button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={acceptedFileTypes(kind)}
        className="hidden"
        data-testid="kb-file-input"
        onChange={(e) => {
          void send(Array.from(e.target.files ?? []));
          e.target.value = '';
        }}
      />
      {limitMessage && <LockNotice reason={limitMessage} />}
      {kind === 'documents' && <PasteDialog kbId={kbId} open={pasteOpen} onOpenChange={setPasteOpen} />}
    </div>
  );
}

function PasteDialog({ kbId, open, onOpenChange }: { kbId: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const toast = useToast();
  const add = useAddTextDocument(kbId);
  const [filename, setFilename] = useState('notes.md');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await add.mutateAsync({ filename: filename.trim(), text });
      toast.success(`Added ${filename.trim()}`);
      setText('');
      onOpenChange(false);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Paste text" description="Saved as a document, like an uploaded file.">
      <form onSubmit={submit} className="flex flex-col gap-4 text-left">
        <Field label="File name" htmlFor="paste-name">
          <Input id="paste-name" value={filename} onChange={(e) => setFilename(e.target.value)} required />
        </Field>
        <Field label="Text" htmlFor="paste-text">
          <Textarea id="paste-text" rows={10} value={text} onChange={(e) => setText(e.target.value)} required />
        </Field>
        {error && <p className="text-[12.5px] text-danger">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={add.isPending || !filename.trim() || !text.trim()}>
            {add.isPending ? 'Adding…' : 'Add document'}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
