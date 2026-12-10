import { config } from '../config.js';
import { db } from '../db.js';
import { embedQuery } from '../ingest/embed.js';

export interface RetrievedPassage {
  chunkId: string;
  documentId: string;
  filename: string;
  page: number | null;
  text: string;
  score: number;
}

export interface RetrievalResult {
  top: RetrievedPassage[];
  bestScore: number;
  belowThreshold: boolean;
  closestMatches: RetrievedPassage[];
}

interface ChunkQueryRow {
  chunk_id: string;
  document_id: string;
  filename: string;
  page: number | null;
  text: string;
  embedding: Uint8Array;
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const av = a[i]!;
    const bv = b[i]!;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }

  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export async function retrievePassages(
  userId: string,
  queryText: string,
  documentIds?: string[],
): Promise<RetrievalResult> {
  const queryEmbedding = await embedQuery(queryText);

  let sql = `
    SELECT
      chunks.id AS chunk_id,
      chunks.document_id AS document_id,
      documents.filename AS filename,
      chunks.page AS page,
      chunks.text AS text,
      chunks.embedding AS embedding
    FROM chunks
    INNER JOIN documents ON documents.id = chunks.document_id
    WHERE chunks.user_id = ?
      AND documents.user_id = ?
      AND documents.status = 'ready'
  `;

  const params: string[] = [userId, userId];

  if (documentIds && documentIds.length > 0) {
    const placeholders = documentIds.map(() => '?').join(', ');
    sql += ` AND documents.id IN (${placeholders})`;
    params.push(...documentIds);
  }

  const rows = db.prepare(sql).all(...params) as unknown as ChunkQueryRow[];

  const scored: RetrievedPassage[] = rows.map((row) => {
    const vec = new Float32Array(
      row.embedding.buffer,
      row.embedding.byteOffset,
      Math.floor(row.embedding.byteLength / 4),
    );
    return {
      chunkId: row.chunk_id,
      documentId: row.document_id,
      filename: row.filename,
      page: row.page,
      text: row.text,
      score: cosineSimilarity(queryEmbedding, vec),
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const top = scored.slice(0, 6);
  const bestScore = top[0]?.score ?? 0;
  const belowThreshold = top.length === 0 || bestScore < config.MIN_SCORE;
  const closestMatches = top.slice(0, 3);

  console.log(
    `[chat] retrieval user=${userId} candidates=${rows.length} topScores=[${top
      .slice(0, 3)
      .map((p) => p.score.toFixed(3))
      .join(', ')}] minScore=${config.MIN_SCORE} belowThreshold=${belowThreshold}`,
  );

  return { top, bestScore, belowThreshold, closestMatches };
}
