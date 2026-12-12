type DocumentStatus = 'processing' | 'ready' | 'failed';

export interface DocumentItem {
  id: string;
  filename: string;
  status: DocumentStatus;
  pages: number | null;
  error: string | null;
  createdAt: number;
  /** A new version being indexed: the live document with this id stays in use until it is ready. */
  replacesId?: string | null;
}

export interface CitationSource {
  n: number;
  documentId: string;
  filename: string;
  page: number | null;
  pageEnd?: number | null;
  section?: string;
  excerpt: string | null;
  deleted?: boolean;
  /** The document was replaced by a newer version after this answer. */
  outdated?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources: CitationSource[];
  /** Suggested next questions the documents can answer. */
  followUps?: string[];
  createdAt?: number;
}

export type GeminiKeySource = 'user' | 'server' | 'none';

export interface GeminiSettings {
  hasKey: boolean;
  keyLast4: string | null;
  model: string;
  availableModels: string[];
  serverKeyAvailable: boolean;
  source: GeminiKeySource;
}

export interface GeminiTestResult {
  ok: boolean;
  message: string;
}
