'use client';

import { useEffect, useRef, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  PlugZap,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { GeminiSettings, GeminiTestResult } from '@/lib/types';

interface AiSettingsModalProps {
  open: boolean;
  settings: GeminiSettings | null;
  loading: boolean;
  draftKey: string;
  onDraftKeyChange: (value: string) => void;
  showKey: boolean;
  onToggleShowKey: () => void;
  saving: boolean;
  savingModel: boolean;
  testing: boolean;
  deleting: boolean;
  confirmDeleteOpen: boolean;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  testResult: GeminiTestResult | null;
  error: string;
  onSaveKey: () => void;
  onSelectModel: (model: string) => void;
  onTestConnection: () => void;
  onClose: () => void;
}

const SPRING = { type: 'spring' as const, stiffness: 380, damping: 32 };
const COLLAPSE = { duration: 0.22, ease: [0.22, 1, 0.36, 1] as const };

function GeminiMark() {
  return (
    <motion.span
      whileHover={{ scale: 1.05, rotate: 6 }}
      transition={{ type: 'spring', stiffness: 420, damping: 24 }}
      aria-hidden="true"
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--accent-border)] bg-gradient-to-br from-[var(--accent-soft)] to-white text-[var(--accent)] shadow-2xs"
    >
      <svg viewBox="0 0 24 24" className="h-5 w-5 fill-current">
        <path d="M12 2c.7 5.2 4.8 9.3 10 10-5.2.7-9.3 4.8-10 10-.7-5.2-4.8-9.3-10-10 5.2-.7 9.3-4.8 10-10Z" />
      </svg>
    </motion.span>
  );
}

function sourceStatusText(settings: GeminiSettings | null): string {
  if (!settings) return 'Checking key status…';
  if (settings.source === 'user') return 'Using your key';
  if (settings.source === 'server') return 'Using the server key';
  return 'No key set';
}

export function AiSettingsModal({
  open,
  settings,
  loading,
  draftKey,
  onDraftKeyChange,
  showKey,
  onToggleShowKey,
  saving,
  savingModel,
  testing,
  deleting,
  confirmDeleteOpen,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  testResult,
  error,
  onSaveKey,
  onSelectModel,
  onTestConnection,
  onClose,
}: AiSettingsModalProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement as HTMLElement | null;
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      clearTimeout(timer);
      const opener = openerRef.current;
      setTimeout(() => {
        if (opener?.isConnected) opener.focus();
        else document.querySelector<HTMLElement>('main')?.focus({ preventScroll: true });
      }, 0);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !saving && !deleting) {
        onClose();
        return;
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusable = [
          ...panelRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ];
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        const inside = panelRef.current.contains(document.activeElement);
        if (e.shiftKey && (document.activeElement === first || !inside)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !inside)) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, saving, deleting, onClose]);

  const busy = saving || deleting;
  const canSave = draftKey.trim().length > 0 && !busy;
  const canTest = !testing && !busy && (draftKey.trim().length > 0 || settings?.source !== 'none');
  const placeholder =
    settings?.hasKey && settings.keyLast4
      ? `••••••••${settings.keyLast4}`
      : 'Paste your Gemini API key';

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (canSave) onSaveKey();
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="ai-settings-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1c1917]/45 p-4 backdrop-blur-[3px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ai-settings-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) onClose();
          }}
        >
          <motion.div
            key="ai-settings-panel"
            ref={panelRef}
            initial={{ opacity: 0, scale: 0.95, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={SPRING}
            className="w-full max-w-[520px] overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xl shadow-black/10"
          >
            {/* Modal header */}
            <div className="flex items-start justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-5 py-4 sm:px-6">
              <div>
                <h2
                  id="ai-settings-title"
                  className="font-serif text-[21px] font-medium leading-tight tracking-tight text-[var(--text-primary)]"
                >
                  AI settings
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
                  Connect your Google Gemini API key for document indexing and grounded Q&amp;A.
                </p>
              </div>
              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                onClick={onClose}
                disabled={busy}
                aria-label="Close AI settings"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-[var(--text-muted)] transition-colors hover:border-[var(--border-default)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </motion.button>
            </div>

            {/* Modal body */}
            <div className="p-5 sm:p-6">
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.04, duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)]/55 p-4 shadow-2xs sm:p-5"
              >
                {/* Row 1: Gemini icon, name, GET KEY link */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <GeminiMark />
                    <div>
                      <p className="text-[15px] font-semibold leading-snug text-[var(--text-primary)]">
                        Gemini
                      </p>
                      <p className="text-xs text-[var(--text-muted)]">
                        Google AI Studio · Embeddings &amp; answers
                      </p>
                    </div>
                  </div>
                  <a
                    href="https://aistudio.google.com/app/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group inline-flex items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-semibold tracking-wider text-[var(--accent-text)] shadow-2xs transition-all hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)] active:scale-[0.97]"
                  >
                    GET KEY
                    <ArrowUpRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                  </a>
                </div>

                {/* Row 2: Masked key input joined with Save + Trash button */}
                <form onSubmit={handleSubmit} className="mt-4 flex items-stretch gap-2">
                  <div className="flex min-w-0 flex-1 items-stretch overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] shadow-2xs transition-all focus-within:border-[var(--accent)] focus-within:ring-2 focus-within:ring-[var(--accent-border)]/70">
                    <span className="flex items-center pl-3 text-[var(--text-muted)]">
                      <KeyRound className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <input
                      ref={inputRef}
                      type={showKey ? 'text' : 'password'}
                      value={draftKey}
                      onChange={(e) => onDraftKeyChange(e.target.value)}
                      placeholder={placeholder}
                      autoComplete="off"
                      spellCheck={false}
                      aria-label="Gemini API key"
                      disabled={busy}
                      className="h-10 min-w-0 flex-1 bg-transparent px-2.5 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none disabled:opacity-60 sm:text-[13px]"
                    />
                    <button
                      type="button"
                      onClick={onToggleShowKey}
                      aria-label={showKey ? 'Hide API key' : 'Show API key'}
                      title={showKey ? 'Hide API key' : 'Show API key'}
                      className="flex h-10 w-9 shrink-0 items-center justify-center text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
                    >
                      {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                    <motion.button
                      type="submit"
                      whileTap={canSave ? { scale: 0.96 } : undefined}
                      disabled={!canSave}
                      className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 border-l border-[var(--border-default)] bg-[var(--accent)] px-4 text-xs font-semibold text-white transition-colors hover:bg-[var(--accent-hover)] disabled:border-[var(--border-subtle)] disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-muted)]"
                    >
                      {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      {saving ? 'Saving…' : 'Save'}
                    </motion.button>
                  </div>

                  <motion.button
                    type="button"
                    whileTap={settings?.hasKey && !busy ? { scale: 0.94 } : undefined}
                    onClick={onRequestDelete}
                    disabled={!settings?.hasKey || busy}
                    aria-label="Delete saved Gemini key"
                    title={settings?.hasKey ? 'Delete saved key' : 'No saved key to delete'}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] shadow-2xs transition-colors hover:border-[var(--status-failed-border)] hover:bg-[var(--status-failed-bg)] hover:text-[var(--status-failed-text)] disabled:opacity-40"
                  >
                    <Trash2 className="h-4 w-4" />
                  </motion.button>
                </form>

                {/* Animated inline delete confirmation */}
                <AnimatePresence initial={false}>
                  {confirmDeleteOpen && (
                    <motion.div
                      key="confirm-delete-bar"
                      initial={{ opacity: 0, height: 0, marginTop: 0 }}
                      animate={{ opacity: 1, height: 'auto', marginTop: 12 }}
                      exit={{ opacity: 0, height: 0, marginTop: 0 }}
                      transition={COLLAPSE}
                      className="overflow-hidden"
                    >
                      <div
                        role="alertdialog"
                        aria-label="Confirm key deletion"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-3.5 py-2.5 text-xs text-[var(--status-failed-text)]"
                      >
                        <span className="font-medium">Delete your saved Gemini key?</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={onCancelDelete}
                            disabled={deleting}
                            className="rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1 font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                          >
                            Cancel
                          </button>
                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.96 }}
                            onClick={onConfirmDelete}
                            disabled={deleting}
                            className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50"
                          >
                            {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                            Delete
                          </motion.button>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Row 3: Test Connection + Models dropdown */}
                <div className="mt-4 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <motion.button
                    type="button"
                    whileTap={canTest ? { scale: 0.97 } : undefined}
                    onClick={onTestConnection}
                    disabled={!canTest}
                    className="inline-flex h-9 items-center justify-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] shadow-2xs transition-all hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/50 disabled:opacity-50"
                  >
                    {testing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                    ) : (
                      <PlugZap className="h-3.5 w-3.5 text-[var(--accent)]" />
                    )}
                    {testing ? 'Testing…' : 'Test Connection'}
                  </motion.button>

                  <div className="flex items-center gap-2">
                    <label
                      htmlFor="gemini-model-select"
                      className="shrink-0 text-xs font-medium text-[var(--text-secondary)]"
                    >
                      Models
                    </label>
                    <div className="relative min-w-0 flex-1 sm:w-52 sm:flex-none">
                      <select
                        id="gemini-model-select"
                        value={settings?.model ?? ''}
                        onChange={(e) => onSelectModel(e.target.value)}
                        disabled={!settings || savingModel || busy}
                        aria-label="Gemini model"
                        className="h-9 w-full appearance-none rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] pl-3 pr-8 text-xs font-medium text-[var(--text-primary)] shadow-2xs transition-colors hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)]/70 disabled:opacity-50"
                      >
                        {(settings?.availableModels ?? []).map((model) => (
                          <option key={model} value={model}>
                            {model}
                          </option>
                        ))}
                      </select>
                      <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-[var(--text-muted)]">
                        {savingModel ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Animated validation / request error */}
                <AnimatePresence initial={false}>
                  {error && (
                    <motion.div
                      key="settings-error"
                      initial={{ opacity: 0, height: 0, marginTop: 0 }}
                      animate={{ opacity: 1, height: 'auto', marginTop: 12 }}
                      exit={{ opacity: 0, height: 0, marginTop: 0 }}
                      transition={COLLAPSE}
                      className="overflow-hidden"
                    >
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-xl border border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] px-3.5 py-2.5 text-xs text-[var(--status-failed-text)]"
                      >
                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{error}</span>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Animated test connection result */}
                <AnimatePresence mode="wait" initial={false}>
                  {testResult && (
                    <motion.div
                      key={testResult.ok ? 'test-ok' : 'test-err'}
                      initial={{ opacity: 0, height: 0, marginTop: 0 }}
                      animate={{ opacity: 1, height: 'auto', marginTop: 12 }}
                      exit={{ opacity: 0, height: 0, marginTop: 0 }}
                      transition={COLLAPSE}
                      className="overflow-hidden"
                    >
                      <div
                        role="status"
                        className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                          testResult.ok
                            ? 'border-[var(--status-ready-border)] bg-[var(--status-ready-bg)] text-[var(--status-ready-text)]'
                            : 'border-[var(--status-failed-border)] bg-[var(--status-failed-bg)] text-[var(--status-failed-text)]'
                        }`}
                      >
                        {testResult.ok ? (
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        )}
                        <span className="font-medium leading-relaxed">{testResult.message}</span>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Single clean status footer */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3 text-xs">
                  <div className="flex items-center gap-2 font-medium text-[var(--text-secondary)]">
                    <span className="relative flex h-2 w-2" aria-hidden="true">
                      {settings?.source === 'user' && (
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                      )}
                      <span
                        className={`relative inline-flex h-2 w-2 rounded-full ${
                          settings?.source === 'user'
                            ? 'bg-emerald-600'
                            : settings?.source === 'server'
                              ? 'bg-[var(--accent)]'
                              : 'bg-amber-500'
                        }`}
                      />
                    </span>
                    <span>{loading && !settings ? 'Checking key status…' : sourceStatusText(settings)}</span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Encrypted at rest
                  </span>
                </div>
              </motion.div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
