-- ============================================================================
-- Migration 0006: Tenant-scoped unique constraints
-- ============================================================================
-- Converts global UNIQUE constraints to per-tenant composite UNIQUE:
--   settings(tenant_id, key)
--   products(tenant_id, code)
--   suppliers(tenant_id, document)
--
-- Because SQLite cannot drop column/table constraints in place, the tables are
-- rebuilt (rename old -> create new -> copy -> rebuild dependent child tables
-- -> drop old) so foreign keys never point to a missing table.
-- Rowids are preserved so the external-content FTS5 index remains aligned
-- (and is recreated/rebuilt explicitly).
--
-- Must be executed as a single transactional batch.
-- ============================================================================

-- ============================================================================
-- 1. SETTINGS
-- ============================================================================
CREATE TABLE settings_new (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    description TEXT,
    is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,
    tenant_id TEXT NOT NULL DEFAULT 'tenant-default-001',

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE(tenant_id, key)
);

INSERT INTO settings_new (
    id, key, value, description, is_system,
    created_at, updated_at, created_by, updated_by, tenant_id
)
SELECT
    id, key, value, description, is_system,
    created_at, updated_at, created_by, updated_by, tenant_id
FROM settings;

DROP TABLE settings;
ALTER TABLE settings_new RENAME TO settings;

CREATE INDEX idx_settings_tenant ON settings(tenant_id);

-- ============================================================================
-- 2. PRODUCTS + dependent child tables (sale_items, kardex)
-- ============================================================================
DROP TRIGGER IF EXISTS trigger_products_updated_at;
DROP TRIGGER IF EXISTS trigger_products_fts_insert;
DROP TRIGGER IF EXISTS trigger_products_fts_update;
DROP TRIGGER IF EXISTS trigger_products_fts_delete;
DROP TRIGGER IF EXISTS trigger_kardex_stock_update;
DROP TABLE IF EXISTS products_fts;
DROP VIEW IF EXISTS v_active_products;

ALTER TABLE products RENAME TO products_old;

CREATE TABLE products (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL,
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
    tenant_id TEXT NOT NULL DEFAULT 'tenant-default-001',

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE(tenant_id, code)
);

INSERT INTO products (
    rowid, id, code, name, price, cost, stock, min_stock, ncm, cest, origin,
    tax_group, unit, barcode, description, is_active, image_url, supplier_name,
    image_name, created_at, updated_at, created_by, updated_by, tenant_id
)
SELECT
    rowid, id, code, name, price, cost, stock, min_stock, ncm, cest, origin,
    tax_group, unit, barcode, description, is_active, image_url, supplier_name,
    image_name, created_at, updated_at, created_by, updated_by, tenant_id
FROM products_old;

-- Rebuild sale_items so its FK points to the new products table
CREATE TABLE sale_items_new (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    quantity REAL NOT NULL CHECK (quantity > 0),
    unit_price REAL NOT NULL CHECK (unit_price >= 0),
    discount REAL DEFAULT 0 CHECK (discount >= 0),
    total REAL NOT NULL CHECK (total >= 0),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    tenant_id TEXT,

    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,

    UNIQUE(sale_id, product_id)
);

INSERT INTO sale_items_new (
    rowid, id, sale_id, product_id, quantity, unit_price, discount, total, created_at, tenant_id
)
SELECT
    rowid, id, sale_id, product_id, quantity, unit_price, discount, total, created_at, tenant_id
FROM sale_items;

DROP TABLE sale_items;
ALTER TABLE sale_items_new RENAME TO sale_items;

CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX idx_sale_items_product ON sale_items(product_id);
CREATE INDEX idx_sale_items_tenant ON sale_items(tenant_id);

-- Rebuild kardex so its FK points to the new products table
CREATE TABLE kardex_new (
    id TEXT PRIMARY KEY,
    product_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('SALE','ADJUSTMENT','SUPPLY','BLEED','OPENING','CLOSING')),
    quantity REAL NOT NULL,
    balance_after REAL NOT NULL,
    sale_id TEXT,
    register_id TEXT,
    reference_doc TEXT,
    description TEXT NOT NULL,
    operator_id TEXT,
    date TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    tenant_id TEXT,

    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE SET NULL,
    FOREIGN KEY (register_id) REFERENCES cash_registers(id) ON DELETE SET NULL,
    FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE SET NULL
);

INSERT INTO kardex_new (
    rowid, id, product_id, type, quantity, balance_after, sale_id, register_id,
    reference_doc, description, operator_id, date, created_at, tenant_id
)
SELECT
    rowid, id, product_id, type, quantity, balance_after, sale_id, register_id,
    reference_doc, description, operator_id, date, created_at, tenant_id
FROM kardex;

DROP TABLE kardex;
ALTER TABLE kardex_new RENAME TO kardex;

CREATE INDEX idx_kardex_product ON kardex(product_id);
CREATE INDEX idx_kardex_date ON kardex(date DESC);
CREATE INDEX idx_kardex_type ON kardex(type);
CREATE INDEX idx_kardex_sale ON kardex(sale_id);
CREATE INDEX idx_kardex_tenant ON kardex(tenant_id);

CREATE TRIGGER trigger_kardex_stock_update
    AFTER INSERT ON kardex
    FOR EACH ROW
    BEGIN
        UPDATE products SET stock = NEW.balance_after, updated_at = datetime('now')
        WHERE id = NEW.product_id;
    END;

DROP TABLE products_old;

CREATE INDEX idx_products_code ON products(code);
CREATE INDEX idx_products_active ON products(is_active);
CREATE INDEX idx_products_tenant ON products(tenant_id);

CREATE VIEW v_active_products AS
SELECT
    id, code, name, price, cost, stock, min_stock,
    unit, tax_group, is_active,
    CASE WHEN stock <= min_stock THEN 1 ELSE 0 END AS low_stock
FROM products
WHERE is_active = 1;

CREATE VIRTUAL TABLE products_fts USING fts5(
    name,
    description,
    content=products,
    content_rowid=rowid,
    tokenize='porter unicode61'
);

INSERT INTO products_fts(products_fts) VALUES('rebuild');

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

-- ============================================================================
-- 3. SUPPLIERS + dependent child table (financial_records)
-- ============================================================================
DROP TRIGGER IF EXISTS trigger_suppliers_updated_at;
DROP TRIGGER IF EXISTS trigger_financial_updated_at;

ALTER TABLE suppliers RENAME TO suppliers_old;

CREATE TABLE suppliers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    document TEXT NOT NULL CHECK (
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
    tenant_id TEXT NOT NULL DEFAULT 'tenant-default-001',

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE(tenant_id, document)
);

INSERT INTO suppliers (
    id, name, document, email, phone, address, is_active, created_by,
    created_at, updated_at, fantasy_name, postal_code, city, state,
    neighborhood, street_complement, street_number, reference_point, cellphone,
    tenant_id
)
SELECT
    id, name, document, email, phone, address, is_active, created_by,
    created_at, updated_at, fantasy_name, postal_code, city, state,
    neighborhood, street_complement, street_number, reference_point, cellphone,
    tenant_id
FROM suppliers_old;

-- Rebuild financial_records so its FK points to the new suppliers table
CREATE TABLE financial_records_new (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('INCOME','EXPENSE')),
    description TEXT NOT NULL CHECK (description != ''),
    amount REAL NOT NULL CHECK (amount > 0),
    category TEXT NOT NULL,
    date TEXT NOT NULL DEFAULT (datetime('now')),
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PAID','PENDING','OVERDUE')),
    due_date TEXT,
    reference_id TEXT,
    supplier_id TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,
    tenant_id TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT
);

INSERT INTO financial_records_new (
    rowid, id, type, description, amount, category, date, status, due_date,
    reference_id, supplier_id, notes, created_at, updated_at, created_by,
    updated_by, tenant_id
)
SELECT
    rowid, id, type, description, amount, category, date, status, due_date,
    reference_id, supplier_id, notes, created_at, updated_at, created_by,
    updated_by, tenant_id
FROM financial_records;

DROP TABLE financial_records;
ALTER TABLE financial_records_new RENAME TO financial_records;

CREATE INDEX idx_financial_date ON financial_records(date DESC);
CREATE INDEX idx_financial_type_category ON financial_records(type, category);
CREATE INDEX idx_financial_status ON financial_records(status);
CREATE INDEX idx_financial_supplier ON financial_records(supplier_id) WHERE supplier_id IS NOT NULL;
CREATE INDEX idx_financial_records_tenant ON financial_records(tenant_id);

CREATE TRIGGER trigger_financial_updated_at
    AFTER UPDATE ON financial_records
    FOR EACH ROW
    BEGIN
        UPDATE financial_records SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

DROP TABLE suppliers_old;

CREATE INDEX idx_suppliers_document ON suppliers(document);
CREATE INDEX idx_suppliers_active ON suppliers(is_active);
CREATE INDEX idx_suppliers_tenant ON suppliers(tenant_id);

CREATE TRIGGER trigger_suppliers_updated_at
    AFTER UPDATE ON suppliers
    FOR EACH ROW
    BEGIN
        UPDATE suppliers SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

-- ============================================================================
-- 4. SCHEMA MIGRATIONS REGISTER
-- ============================================================================
INSERT OR IGNORE INTO schema_migrations (version, name, checksum) VALUES
    (6, 'tenant_scoped_uniques', 'sha256:tenant_scoped_uniques_v1');

-- ============================================================================
-- END OF MIGRATION 0006
-- ============================================================================
