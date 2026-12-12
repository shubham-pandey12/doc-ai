'use client';

import { useCallback, useEffect, useState } from 'react';
import { useToast } from '@/components/ToastProvider';
import {
  deleteGeminiKey,
  getGeminiSettings,
  saveGeminiSettings,
  testGeminiKey,
} from '@/lib/api';
import type { GeminiSettings, GeminiTestResult } from '@/lib/types';

interface UseGeminiKeyOptions {
  onKeySaved?: () => void;
}

export function useGeminiKey(enabled: boolean, options: UseGeminiKeyOptions = {}) {
  const { toast } = useToast();
  const { onKeySaved } = options;

  const [settings, setSettings] = useState<GeminiSettings | null>(null);
  const [loading, setLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [draftKey, setDraftKeyState] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingModel, setSavingModel] = useState(false);
  const [testing, setTesting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [testResult, setTestResult] = useState<GeminiTestResult | null>(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const data = await getGeminiSettings(signal);
      if (!signal?.aborted) setSettings(data);
    } catch {
      // Keep previous settings state if a background fetch fails.
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [enabled, refresh]);

  const setDraftKey = useCallback((value: string) => {
    setDraftKeyState(value);
    setError('');
    setTestResult(null);
  }, []);

  const openModal = useCallback(() => {
    setError('');
    setTestResult(null);
    setConfirmDeleteOpen(false);
    setShowKey(false);
    setModalOpen(true);
    void refresh();
  }, [refresh]);

  const closeModal = useCallback(() => {
    if (saving || deleting) return;
    setModalOpen(false);
    setDraftKeyState('');
    setShowKey(false);
    setConfirmDeleteOpen(false);
    setError('');
    setTestResult(null);
  }, [saving, deleting]);

  const saveKey = useCallback(async () => {
    const trimmed = draftKey.trim();
    if (!trimmed) return;
    setSaving(true);
    setError('');
    setTestResult(null);
    try {
      const updated = await saveGeminiSettings({ apiKey: trimmed });
      setSettings(updated);
      setDraftKeyState('');
      setShowKey(false);
      setConfirmDeleteOpen(false);
      toast('Gemini API key saved.', 'success');
      onKeySaved?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save API key.');
    } finally {
      setSaving(false);
    }
  }, [draftKey, toast, onKeySaved]);

  const selectModel = useCallback(async (model: string) => {
    if (!settings || model === settings.model) return;
    setSavingModel(true);
    setError('');
    try {
      const updated = await saveGeminiSettings({ model });
      setSettings(updated);
      toast(`Model switched to ${updated.model}.`, 'info');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not update model.');
    } finally {
      setSavingModel(false);
    }
  }, [settings, toast]);

  const runTest = useCallback(async () => {
    setTesting(true);
    setError('');
    setTestResult(null);
    try {
      const trimmed = draftKey.trim();
      const result = await testGeminiKey(trimmed || undefined);
      setTestResult(result);
    } catch (err: unknown) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Could not test connection.',
      });
    } finally {
      setTesting(false);
    }
  }, [draftKey]);

  const confirmDeleteKey = useCallback(async () => {
    setDeleting(true);
    setError('');
    setTestResult(null);
    try {
      const updated = await deleteGeminiKey();
      setSettings({
        hasKey: updated.hasKey,
        keyLast4: updated.keyLast4,
        model: updated.model,
        availableModels: updated.availableModels,
        serverKeyAvailable: updated.serverKeyAvailable,
        source: updated.source,
      });
      setDraftKeyState('');
      setConfirmDeleteOpen(false);
      toast('Saved Gemini key removed.', 'info');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not delete API key.');
    } finally {
      setDeleting(false);
    }
  }, [toast]);

  const needsKey = settings !== null && settings.source === 'none';

  return {
    settings,
    loading,
    needsKey,
    modalOpen,
    openModal,
    closeModal,
    draftKey,
    setDraftKey,
    showKey,
    setShowKey,
    saving,
    savingModel,
    testing,
    deleting,
    confirmDeleteOpen,
    setConfirmDeleteOpen,
    testResult,
    error,
    saveKey,
    selectModel,
    runTest,
    confirmDeleteKey,
    refresh,
  };
}
