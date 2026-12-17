-- ============================================================================
-- 0003_fix_suppliers_document_check.sql
-- D1's SQLite build rejects the original very long GLOB pattern used to
-- validate CNPJ/CPF on suppliers.document with:
--   "LIKE or GLOB pattern too complex: SQLITE_ERROR"
-- Replace it with an equivalent short check:
--   length IN (11,14) AND only digits.
-- The table is rebuilt via suppliers_new to preserve existing rows.
-- ============================================================================

DROP TRIGGER IF EXISTS trigger_suppliers_updated_at;
DROP INDEX IF EXISTS idx_suppliers_document;
DROP INDEX IF EXISTS idx_suppliers_active;

CREATE TABLE suppliers_new (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    document TEXT NOT NULL UNIQUE CHECK (
        length(document) IN (11, 14) AND document NOT GLOB '*[^0-9]*'
    ),
    email TEXT,
    phone TEXT,
    address TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    fantasy_name TEXT,
    postal_code TEXT,
    city TEXT,
    state TEXT,
    neighborhood TEXT,
    street_complement TEXT,
    street_number TEXT,
    reference_point TEXT,
    cellphone TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO suppliers_new (
    id, name, document, email, phone, address, is_active, created_by,
    created_at, updated_at, fantasy_name, postal_code, city, state,
    neighborhood, street_complement, street_number, reference_point, cellphone
)
SELECT
    id, name, document, email, phone, address, is_active, created_by,
    created_at, updated_at, fantasy_name, postal_code, city, state,
    neighborhood, street_complement, street_number, reference_point, cellphone
FROM suppliers;

DROP TABLE suppliers;
ALTER TABLE suppliers_new RENAME TO suppliers;

CREATE INDEX idx_suppliers_document ON suppliers(document);
CREATE INDEX idx_suppliers_active ON suppliers(is_active);

CREATE TRIGGER trigger_suppliers_updated_at
    AFTER UPDATE ON suppliers
    FOR EACH ROW
    BEGIN
        UPDATE suppliers SET updated_at = datetime('now') WHERE id = OLD.id;
    END;
