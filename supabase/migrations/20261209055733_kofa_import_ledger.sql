-- Importer-only metadata. This migration must be applied manually before import.
-- It is not applied automatically by the importer or by application startup.
CREATE TABLE IF NOT EXISTS public.kofa_import_ledger (
  fingerprint CHAR(64) PRIMARY KEY
    CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  source_format TEXT NOT NULL,
  record_counts JSONB NOT NULL,
  file_hashes JSONB NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE public.kofa_import_ledger ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kofa_import_ledger FROM PUBLIC, anon, authenticated;
