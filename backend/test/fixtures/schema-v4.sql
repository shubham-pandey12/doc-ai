-- Application schema captured from the v4 database initializer.
CREATE TABLE users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      -- When the user last cleared their chat history: an answer begun earlier is not saved.
      history_cleared_at INTEGER NOT NULL DEFAULT 0
    );

CREATE TABLE meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

CREATE TABLE documents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      stored_path TEXT NOT NULL,
      content_hash TEXT,
      status TEXT NOT NULL CHECK(status IN ('queued', 'processing', 'ready', 'failed')),
      pages INTEGER,
      summary TEXT,
      error TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      chunker_version INTEGER,
      embed_space TEXT,
      doc_type TEXT,
      enrichment TEXT NOT NULL DEFAULT 'none' CHECK(enrichment IN ('none', 'pending', 'running', 'done', 'failed')),
      enrich_attempts INTEGER NOT NULL DEFAULT 0,
      next_enrich_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL DEFAULT 0,
      -- A new version being indexed next to the live one it will replace (see LIVE_NAME_INDEX).
      replaces_id TEXT
    );

CREATE TABLE chunks (
      id INTEGER PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('prose', 'table')),
      heading_path TEXT NOT NULL DEFAULT '',
      page_start INTEGER,
      page_end INTEGER,
      text TEXT NOT NULL
    );

CREATE VIRTUAL TABLE chunks_fts USING fts5(
      text, heading_path, filename, user_id UNINDEXED,
      tokenize = 'porter unicode61'
    );

CREATE TABLE chunk_questions (
      id INTEGER PRIMARY KEY,
      chunk_id INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL
    );

CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      citations_json TEXT,
      created_at INTEGER NOT NULL,
      -- An answer's question (deleting a document removes both).
      reply_to TEXT
    );

CREATE INDEX idx_chunks_user_id ON chunks(user_id);

CREATE INDEX idx_chunks_document_id ON chunks(document_id);

CREATE INDEX idx_documents_user_id ON documents(user_id);

CREATE INDEX idx_documents_queue ON documents(status, next_attempt_at);

CREATE INDEX idx_chunk_questions_chunk_id ON chunk_questions(chunk_id);

CREATE INDEX idx_messages_user_id_created_at ON messages(user_id, created_at);

CREATE TABLE file_deletions (
      path TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

CREATE UNIQUE INDEX idx_documents_live_name ON documents(user_id, filename) WHERE replaces_id IS NULL;

CREATE VIRTUAL TABLE chunks_vec USING vec0(
      user_id TEXT PARTITION KEY,
      embedding FLOAT[1536] distance_metric=cosine
    );

CREATE VIRTUAL TABLE questions_vec USING vec0(
      user_id TEXT PARTITION KEY,
      embedding FLOAT[1536] distance_metric=cosine
    );

CREATE TRIGGER chunks_after_delete AFTER DELETE ON chunks BEGIN
      DELETE FROM chunks_fts WHERE rowid = old.id;
      DELETE FROM chunks_vec WHERE rowid = old.id;
    END;

CREATE TRIGGER chunk_questions_after_delete AFTER DELETE ON chunk_questions BEGIN
      DELETE FROM questions_vec WHERE rowid = old.id;
    END;

PRAGMA user_version = 4;
