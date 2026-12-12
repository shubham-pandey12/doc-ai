import { useState, type ChangeEvent, type DragEvent, type RefObject } from 'react';
import { motion } from 'framer-motion';
import { CloudUpload, Loader2 } from 'lucide-react';

interface UploadDropzoneProps {
  fileInputRef: RefObject<HTMLInputElement | null>;
  uploading: boolean;
  uploadsDisabled: boolean;
  handleSelectedFile: (files: File[]) => void;
}

export function UploadDropzone({ fileInputRef, uploading, uploadsDisabled, handleSelectedFile }: UploadDropzoneProps) {
  const [dragging, setDragging] = useState(false);

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) handleSelectedFile(files);
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    if (!uploadsDisabled) setDragging(true);
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    if (uploadsDisabled) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) handleSelectedFile(files);
  }

  return (
    <motion.div
      animate={{ scale: dragging ? 1.01 : 1 }}
      transition={{ type: 'spring', stiffness: 400, damping: 28 }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-9 text-center transition-colors ${
        dragging
          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/80 shadow-sm'
          : 'border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent)]/60'
      }`}
    >
      <input
        ref={fileInputRef}
        id="document-upload"
        name="documents"
        type="file"
        multiple
        accept=".pdf,.txt,.md"
        onChange={handleFileChange}
        disabled={uploading || uploadsDisabled}
        className="hidden"
      />

      <motion.span
        animate={{ y: dragging ? -4 : 0 }}
        transition={{ type: 'spring', stiffness: 360, damping: 20 }}
        className="flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--accent)] ring-1 ring-[var(--border-default)]"
      >
        {uploading ? (
          <Loader2 className="h-5 w-5 animate-spin" />
        ) : (
          <CloudUpload className="h-5 w-5" />
        )}
      </motion.span>

      <p className="mt-3.5 text-sm font-semibold text-[var(--text-primary)]">
        {uploadsDisabled
          ? 'Uploads are disabled until AI keys are configured'
          : uploading
            ? 'Uploading document…'
            : dragging
              ? 'Drop your files to start indexing'
              : 'Drag and drop files here, or browse'}
      </p>
      <p className="mt-1 text-xs text-[var(--text-muted)]">
        Private per-user workspace indexing with verifiable page and section citations
      </p>

      <div className="mt-3.5 flex flex-wrap items-center justify-center gap-1.5">
        {['PDF', 'TXT', 'MD', 'Max 25 MB'].map((tag) => (
          <span
            key={tag}
            className="rounded-full border border-[var(--border-default)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
          >
            {tag}
          </span>
        ))}
      </div>

      <motion.button
        type="button"
        whileTap={{ scale: 0.97 }}
        disabled={uploading || uploadsDisabled}
        onClick={() => fileInputRef.current?.click()}
        className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {uploading ? 'Uploading…' : 'Choose file'}
      </motion.button>
    </motion.div>
  );
}
