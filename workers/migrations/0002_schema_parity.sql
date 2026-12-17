-- ============================================================================
-- 0002_schema_parity.sql
-- Schema parity with the legacy Supabase (PostgreSQL) database so that the
-- data migrated from Supabase fits D1 without loss.
--
-- Changes:
--   1. customers: add the address/contact/date columns present in Supabase.
--   2. suppliers: add the address/contact columns present in Supabase.
--   3. products:
--        - unit is free text (PostgreSQL migration 0005 dropped the enum);
--        - add supplier_name and image_name columns present in Supabase;
--        - rebuild table to remove the old unit CHECK constraint.
--      The table is rebuilt via products_new to preserve existing rows.
-- ============================================================================

-- 1. customers ---------------------------------------------------------------
ALTER TABLE customers ADD COLUMN birth_date TEXT;
ALTER TABLE customers ADD COLUMN postal_code TEXT;
ALTER TABLE customers ADD COLUMN city TEXT;
ALTER TABLE customers ADD COLUMN state TEXT;
ALTER TABLE customers ADD COLUMN neighborhood TEXT;
ALTER TABLE customers ADD COLUMN street_complement TEXT;
ALTER TABLE customers ADD COLUMN street_number TEXT;
ALTER TABLE customers ADD COLUMN reference_point TEXT;
ALTER TABLE customers ADD COLUMN cellphone TEXT;

-- 2. suppliers ---------------------------------------------------------------
ALTER TABLE suppliers ADD COLUMN fantasy_name TEXT;
ALTER TABLE suppliers ADD COLUMN postal_code TEXT;
ALTER TABLE suppliers ADD COLUMN city TEXT;
ALTER TABLE suppliers ADD COLUMN state TEXT;
ALTER TABLE suppliers ADD COLUMN neighborhood TEXT;
ALTER TABLE suppliers ADD COLUMN street_complement TEXT;
ALTER TABLE suppliers ADD COLUMN street_number TEXT;
ALTER TABLE suppliers ADD COLUMN reference_point TEXT;
ALTER TABLE suppliers ADD COLUMN cellphone TEXT;

-- 3. products ----------------------------------------------------------------
-- Drop objects that depend on products before rebuilding the table.
DROP TRIGGER IF EXISTS trigger_products_updated_at;
DROP TRIGGER IF EXISTS trigger_products_fts_insert;
DROP TRIGGER IF EXISTS trigger_products_fts_update;
DROP TRIGGER IF EXISTS trigger_products_fts_delete;
DROP TRIGGER IF EXISTS trigger_kardex_stock_update;
DROP VIEW IF EXISTS v_active_products;
DROP TABLE IF EXISTS products_fts;

CREATE TABLE products_new (
    id TEXT PRIMARY KEY,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL CHECK (name != ''),
    price REAL NOT NULL CHECK (price >= 0),
    cost REAL NOT NULL DEFAULT 0 CHECK (cost >= 0),
    stock REAL NOT NULL DEFAULT 0 CHECK (stock >= 0),
    min_stock REAL DEFAULT 0 CHECK (min_stock >= 0),
    ncm TEXT CHECK (ncm GLOB '[0-9][0-9][0-9][0-9].[0-9][0-9].[0-9][0-9]'),
    cest TEXT CHECK (cest GLOB '[0-9][0-9].[0-9][0-9][0-9].[0-9][0-9]'),
    origin TEXT DEFAULT '0' CHECK (origin IN ('0','1','2')),
    tax_group TEXT CHECK (tax_group IN ('A','B','C')),
    unit TEXT DEFAULT 'UN',
    barcode TEXT,
    description TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    image_url TEXT,
    supplier_name TEXT,
    image_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO products_new (
    id, code, name, price, cost, stock, min_stock, ncm, cest, origin,
    tax_group, unit, barcode, description, is_active, image_url,
    created_at, updated_at, created_by, updated_by
)
SELECT
    id, code, name, price, cost, stock, min_stock, ncm, cest, origin,
    tax_group, unit, barcode, description, is_active, image_url,
    created_at, updated_at, created_by, updated_by
FROM products;

DROP TABLE products;
ALTER TABLE products_new RENAME TO products;

CREATE INDEX idx_products_code ON products(code);
CREATE INDEX idx_products_active ON products(is_active);

CREATE VIRTUAL TABLE products_fts USING fts5(
    name,
    description,
    content=products,
    content_rowid=rowid,
    tokenize='porter unicode61'
);

CREATE TRIGGER trigger_products_updated_at
    AFTER UPDATE ON products
    FOR EACH ROW
    BEGIN
        UPDATE products SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

CREATE TRIGGER trigger_products_fts_insert
    AFTER INSERT ON products
    FOR EACH ROW
    BEGIN
        INSERT INTO products_fts(rowid, name, description)
        VALUES (NEW.rowid, NEW.name, COALESCE(NEW.description, ''));
    END;

CREATE TRIGGER trigger_products_fts_update
    AFTER UPDATE ON products
    FOR EACH ROW
    BEGIN
        UPDATE products_fts
        SET name = NEW.name, description = COALESCE(NEW.description, '')
        WHERE rowid = NEW.rowid;
    END;

CREATE TRIGGER trigger_products_fts_delete
    AFTER DELETE ON products
    FOR EACH ROW
    BEGIN
        DELETE FROM products_fts WHERE rowid = OLD.rowid;
    END;

CREATE TRIGGER trigger_kardex_stock_update
    AFTER INSERT ON kardex
    FOR EACH ROW
    BEGIN
        UPDATE products SET stock = NEW.balance_after, updated_at = datetime('now')
        WHERE id = NEW.product_id;
    END;

CREATE VIEW v_active_products AS
SELECT
    id, code, name, price, cost, stock, min_stock,
    unit, tax_group, is_active,
    CASE WHEN stock <= min_stock THEN 1 ELSE 0 END AS low_stock
FROM products
WHERE is_active = 1;

INSERT INTO products_fts(products_fts) VALUES('rebuild');
