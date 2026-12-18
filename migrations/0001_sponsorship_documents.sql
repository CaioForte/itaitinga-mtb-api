-- Anexos múltiplos dos recebimentos de patrocínio.
-- Aplicar no D1 de produção antes de publicar a versão do Worker que usa esta tabela.
CREATE TABLE IF NOT EXISTS sponsorship_documents (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  receipt_id TEXT NOT NULL,
  drive_file_id TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  mime_type TEXT,
  file_size INTEGER NOT NULL DEFAULT 0,
  drive_url TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sponsorship_documents_receipt
  ON sponsorship_documents (event_id, receipt_id, created_at);
CREATE INDEX IF NOT EXISTS idx_sponsorship_documents_drive_file
  ON sponsorship_documents (event_id, drive_file_id);
