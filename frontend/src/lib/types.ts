export type DocumentStatus = 'processing' | 'ready' | 'failed';

export interface DocumentItem {
  id: string;
  filename: string;
  status: DocumentStatus;
  pages: number | null;
  summary: string | null;
  error: string | null;
  createdAt: number;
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
  score?: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources: CitationSource[];
  notFound: boolean;
  closestMatches?: CitationSource[];
  createdAt?: number;
}
