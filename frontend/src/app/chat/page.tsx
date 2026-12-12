'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { AiSettingsModal } from '@/components/AiSettingsModal';
import { ConfirmModal } from '@/components/ConfirmModal';
import { SessionGate } from '@/components/SessionGate';
import { WorkspaceShell } from '@/components/WorkspaceShell';
import { ChatComposer } from '@/components/chat/ChatComposer';
import { ChatHeader, MobileSourcesButton } from '@/components/chat/ChatHeader';
import { ChatSourceInspectors } from '@/components/chat/ChatSourceInspectors';
import { ConversationView } from '@/components/chat/ConversationView';
import { DocumentScopePicker } from '@/components/chat/DocumentScopePicker';
import { useChatStream } from '@/lib/useChatStream';
import { useChatWorkspace } from '@/lib/useChatWorkspace';
import { useGeminiKey } from '@/lib/useGeminiKey';
import { useUser } from '@/lib/useUser';

function ChatWorkspaceInner() {
  const { user, loading: authLoading, error: authError, retry: retrySession } = useUser();
  const gemini = useGeminiKey(!!user);
  const searchParams = useSearchParams();
  const initialDocParam = searchParams.get('doc');
  const workspace = useChatWorkspace(user, initialDocParam);
  const {
    documents, readyDocs, processingDocs, selectedDocIds, workspaceReady, initialLoading, messages,
    activeSources, activeCitation, setActiveCitation, inspectorTab, setInspectorTab,
    inspectorOpen, setInspectorOpen, mobileInspectorOpen, setMobileInspectorOpen,
    openDocumentScope, toggleDocScope, resetDocScope,
  } = workspace;
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const stream = useChatStream({
    workspaceReady,
    selectedDocIds,
    setMessages: workspace.setMessages,
    onAnswer: workspace.selectAnswer,
    onBadSelection: () => {
      void workspace.refreshDocuments();
      openDocumentScope();
    },
    onClear: () => {
      workspace.clearCitationSelection();
      setClearModalOpen(false);
    },
  });
  const { clearing, sending, confirmClearChat } = stream;

  if (authLoading || !user) {
    return <SessionGate loadingLabel="Loading workspace…" error={authError} onRetry={retrySession} />;
  }

  const activeScopeCount =
    selectedDocIds.length === 0 ? readyDocs.length : selectedDocIds.length;
  const scopePillLabel = !workspaceReady
    ? (initialLoading ? 'Loading documents…' : 'Documents unavailable')
    : readyDocs.length === 0
      ? 'No ready documents'
      : selectedDocIds.length === 0
        ? `All ${readyDocs.length} ${readyDocs.length === 1 ? 'document' : 'documents'}`
        : `${selectedDocIds.length} of ${readyDocs.length} selected`;

  return (
    <WorkspaceShell
      email={user.email}
      onOpenSettings={gemini.openModal}
      needsApiKey={gemini.needsKey}
      sidebarExtra={workspaceReady ? (
        <DocumentScopePicker
          readyDocs={readyDocs}
          processingCount={processingDocs.length}
          selectedDocIds={selectedDocIds}
          toggleDocScope={toggleDocScope}
          resetDocScope={resetDocScope}
        />
      ) : undefined}
      docCount={workspaceReady ? documents.length : undefined}
      documents={documents}
      mobileHeaderTitle="Grounded Q&A"
      mobileHeaderRight={<MobileSourcesButton sourceCount={activeSources.length} open={() => setMobileInspectorOpen(true)} />}
    >
      <div className="flex min-w-0 flex-1 flex-col bg-[var(--bg-canvas)]">
        <ChatHeader
          scopePillLabel={scopePillLabel}
          hasReadyDocs={readyDocs.length > 0}
          hasMessages={messages.length > 0}
          clearing={clearing}
          sending={sending}
          inspectorOpen={inspectorOpen}
          sourceCount={activeSources.length}
          openDocumentScope={openDocumentScope}
          openMobileDocumentScope={() => {
            setInspectorTab('documents');
            setMobileInspectorOpen(true);
          }}
          openClearModal={() => setClearModalOpen(true)}
          toggleSources={() => {
            setInspectorOpen((v) => !v);
            setMobileInspectorOpen((v) => !v);
          }}
        />
        <ConversationView
          needsApiKey={gemini.needsKey}
          onOpenSettings={gemini.openModal}
          workspace={workspace}
          stream={stream}
          activeScopeCount={activeScopeCount}
          readyCount={readyDocs.length}
          processingCount={processingDocs.length}
        />
        <ChatComposer
          input={stream.input}
          setInput={stream.setInput}
          sending={sending}
          workspaceReady={workspaceReady}
          hasReadyDocs={readyDocs.length > 0}
          activeScopeCount={activeScopeCount}
          openDocumentScope={openDocumentScope}
          submitQuestion={stream.submitQuestion}
          stopAnswer={stream.stopAnswer}
        />
      </div>

      <ChatSourceInspectors
        inspectorOpen={inspectorOpen}
        mobileInspectorOpen={mobileInspectorOpen}
        closeInspector={() => setInspectorOpen(false)}
        closeMobileInspector={() => setMobileInspectorOpen(false)}
        panelProps={{
          sources: activeSources,
          activeCitation,
          onSelectCitation: setActiveCitation,
          documents,
          selectedDocIds,
          onToggleDoc: toggleDocScope,
          onResetDocs: resetDocScope,
          activeTab: inspectorTab,
          onTabChange: setInspectorTab,
        }}
      />

      <ConfirmModal
        open={clearModalOpen}
        title="Clear conversation history?"
        description="This permanently deletes all messages in your current chat thread. Your uploaded documents will not be affected."
        confirmLabel="Clear conversation"
        variant="destructive"
        loading={clearing}
        onConfirm={() => void confirmClearChat()}
        onCancel={() => setClearModalOpen(false)}
      />

      <AiSettingsModal
        open={gemini.modalOpen}
        settings={gemini.settings}
        loading={gemini.loading}
        draftKey={gemini.draftKey}
        onDraftKeyChange={gemini.setDraftKey}
        showKey={gemini.showKey}
        onToggleShowKey={() => gemini.setShowKey((v) => !v)}
        saving={gemini.saving}
        savingModel={gemini.savingModel}
        testing={gemini.testing}
        deleting={gemini.deleting}
        confirmDeleteOpen={gemini.confirmDeleteOpen}
        onRequestDelete={() => gemini.setConfirmDeleteOpen(true)}
        onCancelDelete={() => gemini.setConfirmDeleteOpen(false)}
        onConfirmDelete={() => void gemini.confirmDeleteKey()}
        testResult={gemini.testResult}
        error={gemini.error}
        onSaveKey={() => void gemini.saveKey()}
        onSelectModel={(model) => void gemini.selectModel(model)}
        onTestConnection={() => void gemini.runTest()}
        onClose={gemini.closeModal}
      />
    </WorkspaceShell>
  );
}

export default function ChatPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] p-6">
          <div className="flex items-center gap-2.5 text-sm text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
            Loading workspace…
          </div>
        </main>
      }
    >
      <ChatWorkspaceInner />
    </Suspense>
  );
}
