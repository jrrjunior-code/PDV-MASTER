-- ============================================================================
-- 0004_fiscal_nfe_records.sql
-- Tabela de registros fiscais (NFC-e) usada pelo FiscalService para guardar
-- chave de acesso, numero, serie, protocolo, XML, QR Code e metadados de
-- transicao LC 214/2025 + LC 235/2026.
-- ============================================================================

CREATE TABLE IF NOT EXISTS nfe_records (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL,
    chave_acesso TEXT,
    numero INTEGER NOT NULL DEFAULT 0,
    serie INTEGER NOT NULL DEFAULT 0,
    protocolo TEXT,
    dh_recbto TEXT,
    xml_path TEXT,
    qr_code TEXT,
    status TEXT NOT NULL DEFAULT 'AUTHORIZED' CHECK (status IN ('AUTHORIZED', 'CANCELLED', 'REJECTED', 'OFFLINE')),
    transition_year INTEGER,
    transition_phase TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_nfe_records_sale_id ON nfe_records(sale_id);
CREATE INDEX IF NOT EXISTS idx_nfe_records_chave ON nfe_records(chave_acesso);
CREATE INDEX IF NOT EXISTS idx_nfe_records_status ON nfe_records(status);
