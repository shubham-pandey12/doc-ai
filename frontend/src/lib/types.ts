export type DocumentStatus = 'processing' | 'ready' | 'failed';

export interface DocumentItem {
  id: string;
  filename: string;
  status: DocumentStatus;
  pages: number | null;
  summary: string | null;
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
  score?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources: CitationSource[];
  notFound: boolean;
  closestMatches?: CitationSource[];
  /** Suggested next questions the documents can answer. */
  followUps?: string[];
  createdAt?: number;
  /** Streaming draft, not yet verified: replaced by the final answer. */
  draft?: boolean;
}
