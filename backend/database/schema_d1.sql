-- ============================================================================
-- PDV Master Database Schema — Cloudflare D1 (SQLite) Compatible
-- ============================================================================
-- Generated from PostgreSQL schema. Key transformations:
--   UUID         → TEXT (store as canonical UUID string, e.g. '550e8400-e29b-41d4-a716-446655440000')
--   ENUM         → CHECK (col IN ('VAL1','VAL2',...))
--   TIMESTAMPTZ  → TEXT (ISO8601 UTC, e.g. '2026-12-13T14:30:00.000Z')
--   JSONB        → TEXT (JSON.stringify() output)
--   BOOLEAN      → INTEGER (0 = false, 1 = true)
--   INET         → TEXT
--   Triggers     → MOVED TO WORKER SERVICE LAYER (see comments)
--   RLS          → MOVED TO WORKER MIDDLEWARE (see comments)
--   FTS          → FTS5 virtual table (products_fts)
-- ============================================================================

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- ============================================================================
-- CORE TABLES
-- ============================================================================

-- Users table
CREATE TABLE users (
    id TEXT PRIMARY KEY, -- UUID v4 string
    name TEXT NOT NULL CHECK (name != ''),
    email TEXT UNIQUE NOT NULL CHECK (email LIKE '%@%.%'),
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'CASHIER' CHECK (role IN ('ADMIN','CASHIER','MANAGER')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
    token_version INTEGER NOT NULL DEFAULT 0,

    -- Audit fields (ISO8601 TEXT)
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

-- Settings table (company-wide settings) — JSONB → TEXT
CREATE TABLE settings (
    id TEXT PRIMARY KEY,
    key TEXT UNIQUE NOT NULL,
    value TEXT NOT NULL, -- JSON.stringify() output
    description TEXT,
    is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

-- Products table
CREATE TABLE products (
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

-- Customers table
CREATE TABLE customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL CHECK (name != ''),
    document TEXT CHECK (
        document IS NULL OR
        length(REPLACE(REPLACE(REPLACE(document, '.', ''), '-', ''), '/', '')) IN (11, 14)
    ),
    email TEXT CHECK (email LIKE '%@%.%'),
    phone TEXT,
    address TEXT,
    credit_limit REAL DEFAULT 0 CHECK (credit_limit >= 0),
    current_debt REAL DEFAULT 0 CHECK (current_debt >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    birth_date TEXT,
    postal_code TEXT,
    city TEXT,
    state TEXT,
    neighborhood TEXT,
    street_complement TEXT,
    street_number TEXT,
    reference_point TEXT,
    cellphone TEXT,

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

-- Cash Registers
CREATE TABLE cash_registers (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'CLOSED' CHECK (status IN ('OPEN','CLOSED','COUNTING')),
    opened_at TEXT, -- ISO8601
    operator_id TEXT NOT NULL,
    opening_balance REAL NOT NULL DEFAULT 0,
    current_balance REAL NOT NULL DEFAULT 0,
    system_calculated REAL,
    user_counted REAL,
    difference REAL,

    closed_at TEXT, -- ISO8601
    final_count REAL,

    created_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE CASCADE
);

-- Sales table
CREATE TABLE sales (
    id TEXT PRIMARY KEY,
    total REAL NOT NULL CHECK (total >= 0),
    subtotal REAL NOT NULL CHECK (subtotal >= 0),
    discount REAL DEFAULT 0 CHECK (discount >= 0),
    payment_method TEXT NOT NULL DEFAULT 'CASH' CHECK (payment_method IN ('CASH','PIX','CARD','CREDIT','DEBIT')),
    customer_id TEXT,
    operator_id TEXT NOT NULL,
    register_id TEXT,

    request_id TEXT, -- For idempotency
    request_hash TEXT,
    response_snapshot TEXT, -- JSON.stringify()

    fiscal_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (fiscal_status IN ('PENDING','AUTHORIZED','REJECTED','OFFLINE')),
    access_key TEXT,
    fiscal_protocol TEXT,
    fiscal_xml_path TEXT,

    date TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),

    is_cancelled INTEGER NOT NULL DEFAULT 0 CHECK (is_cancelled IN (0,1)),
    cancellation_reason TEXT,
    notes TEXT,

    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL,
    FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (register_id) REFERENCES cash_registers(id) ON DELETE SET NULL
);

-- Fiscal records (NFC-e emitted via ACBr Monitor)
CREATE TABLE nfe_records (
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

CREATE INDEX idx_nfe_records_sale_id ON nfe_records(sale_id);
CREATE INDEX idx_nfe_records_chave ON nfe_records(chave_acesso);
CREATE INDEX idx_nfe_records_status ON nfe_records(status);

-- Sale items (products in sale)
CREATE TABLE sale_items (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    quantity REAL NOT NULL CHECK (quantity > 0),
    unit_price REAL NOT NULL CHECK (unit_price >= 0),
    discount REAL DEFAULT 0 CHECK (discount >= 0),
    total REAL NOT NULL CHECK (total >= 0),

    created_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,

    UNIQUE(sale_id, product_id)
);

-- Sale payments (split payments per sale)
CREATE TABLE sale_payments (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL,
    method TEXT NOT NULL CHECK (method IN ('CASH','PIX','CARD','CREDIT','DEBIT')),
    amount REAL NOT NULL CHECK (amount > 0),

    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE
);

-- Cash transactions (register movements)
CREATE TABLE cash_transactions (
    id TEXT PRIMARY KEY,
    register_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('SALE','ADJUSTMENT','SUPPLY','BLEED','OPENING','CLOSING')),
    amount REAL NOT NULL,
    description TEXT NOT NULL,
    reference_id TEXT, -- Sale ID or adjustment ref
    operator_id TEXT NOT NULL,

    date TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (register_id) REFERENCES cash_registers(id) ON DELETE CASCADE,
    FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE SET NULL
);

-- Kardex (stock movement ledger)
CREATE TABLE kardex (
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

    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE SET NULL,
    FOREIGN KEY (register_id) REFERENCES cash_registers(id) ON DELETE SET NULL,
    FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE SET NULL
);

-- Financial records (income, expenses)
CREATE TABLE financial_records (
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

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT
);

-- Suppliers table
CREATE TABLE suppliers (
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

-- Sync queue (for offline-online synchronization)
CREATE TABLE sync_queue (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('CREATE','UPDATE','DELETE')),
    collection TEXT NOT NULL,
    data TEXT NOT NULL, -- JSON.stringify()
    timestamp INTEGER NOT NULL, -- Unix milliseconds
    retry_count INTEGER DEFAULT 0,
    last_error TEXT,
    status TEXT DEFAULT 'PENDING' CHECK (status IN ('PENDING','SYNCING','SUCCESS','FAILED')),

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    synced_at TEXT
);

-- Audit log
CREATE TABLE audit_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    user_role TEXT CHECK (user_role IN ('ADMIN','CASHIER','MANAGER')),
    action TEXT NOT NULL,
    resource_type TEXT,
    resource_id TEXT,
    details TEXT, -- JSON.stringify()
    ip_address TEXT,
    user_agent TEXT,

    timestamp TEXT NOT NULL DEFAULT (datetime('now')),
    severity TEXT DEFAULT 'INFO' CHECK (severity IN ('INFO','WARNING','CRITICAL')),

    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- ============================================================================
-- INDEXES
-- ============================================================================

-- Product indexes
CREATE INDEX idx_products_code ON products(code);
CREATE INDEX idx_products_active ON products(is_active);
-- FTS5 virtual table handles search (see below)

-- Customer indexes
CREATE INDEX idx_customers_document ON customers(document);
CREATE INDEX idx_customers_email ON customers(email);
CREATE INDEX idx_customers_active ON customers(is_active);

-- Sale indexes
CREATE INDEX idx_sales_date ON sales(date DESC);
CREATE INDEX idx_sales_customer ON sales(customer_id);
CREATE INDEX idx_sales_operator ON sales(operator_id);
CREATE INDEX idx_sales_register ON sales(register_id);
CREATE INDEX idx_sales_fiscal_status ON sales(fiscal_status);
CREATE UNIQUE INDEX idx_sales_operator_request ON sales(operator_id, request_id) WHERE request_id IS NOT NULL;

-- Sale items indexes
CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX idx_sale_items_product ON sale_items(product_id);

-- Sale payments indexes
CREATE INDEX idx_sale_payments_sale ON sale_payments(sale_id);

-- Cash registers indexes
CREATE INDEX idx_cash_registers_operator ON cash_registers(operator_id);
CREATE INDEX idx_cash_registers_status ON cash_registers(status);

-- Cash transactions indexes
CREATE INDEX idx_cash_transactions_register ON cash_transactions(register_id);
CREATE INDEX idx_cash_transactions_date ON cash_transactions(date DESC);
CREATE INDEX idx_cash_transactions_type ON cash_transactions(type);

-- Kardex indexes
CREATE INDEX idx_kardex_product ON kardex(product_id);
CREATE INDEX idx_kardex_date ON kardex(date DESC);
CREATE INDEX idx_kardex_type ON kardex(type);
CREATE INDEX idx_kardex_sale ON kardex(sale_id);

-- Financial records indexes
CREATE INDEX idx_financial_date ON financial_records(date DESC);
CREATE INDEX idx_financial_type_category ON financial_records(type, category);
CREATE INDEX idx_financial_status ON financial_records(status);
CREATE INDEX idx_financial_supplier ON financial_records(supplier_id) WHERE supplier_id IS NOT NULL;

-- Suppliers indexes
CREATE INDEX idx_suppliers_document ON suppliers(document);
CREATE INDEX idx_suppliers_active ON suppliers(is_active);

-- Sync queue indexes
CREATE INDEX idx_sync_device_status ON sync_queue(device_id, status, timestamp DESC);
CREATE INDEX idx_sync_timestamp ON sync_queue(timestamp DESC);
CREATE INDEX idx_sync_retry ON sync_queue(status, retry_count);
CREATE UNIQUE INDEX uq_sync_queue_item ON sync_queue(device_id, type, collection, json_extract(data, '$.id'));

-- Audit log indexes
CREATE INDEX idx_audit_timestamp ON audit_logs(timestamp DESC);
CREATE INDEX idx_audit_user ON audit_logs(user_id);
CREATE INDEX idx_audit_resource ON audit_logs(resource_type, resource_id);

-- ============================================================================
-- FTS5 VIRTUAL TABLE FOR PRODUCT SEARCH (replaces pg_trgm + to_tsvector)
-- ============================================================================
-- Content table is 'products', content_rowid is implicit rowid
-- We sync via triggers (see TRIGGERS section below)
CREATE VIRTUAL TABLE products_fts USING fts5(
    name,
    description,
    content=products,
    content_rowid=rowid,
    tokenize='porter unicode61'
);

-- ============================================================================
-- TRIGGERS (Application-level logic moved to Worker services)
-- ============================================================================
-- The following triggers REPLACE the PostgreSQL PL/pgSQL triggers.
-- They maintain denormalized fields (updated_at, stock, cash balance)
-- and FTS5 search index sync.
-- ============================================================================

-- 1. Auto-update updated_at on relevant tables
CREATE TRIGGER trigger_users_updated_at
    AFTER UPDATE ON users
    FOR EACH ROW
    BEGIN
        UPDATE users SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

CREATE TRIGGER trigger_products_updated_at
    AFTER UPDATE ON products
    FOR EACH ROW
    BEGIN
        UPDATE products SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

CREATE TRIGGER trigger_customers_updated_at
    AFTER UPDATE ON customers
    FOR EACH ROW
    BEGIN
        UPDATE customers SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

CREATE TRIGGER trigger_financial_updated_at
    AFTER UPDATE ON financial_records
    FOR EACH ROW
    BEGIN
        UPDATE financial_records SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

CREATE TRIGGER trigger_suppliers_updated_at
    AFTER UPDATE ON suppliers
    FOR EACH ROW
    BEGIN
        UPDATE suppliers SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

-- 2. Stock update: kardex INSERT → products.stock = balance_after
-- REPLACES: PostgreSQL trigger `kardex_stock_update`
-- NOTE: This runs in same transaction as the kardex INSERT (D1 is single-threaded)
CREATE TRIGGER trigger_kardex_stock_update
    AFTER INSERT ON kardex
    FOR EACH ROW
    BEGIN
        UPDATE products SET stock = NEW.balance_after, updated_at = datetime('now')
        WHERE id = NEW.product_id;
    END;

-- 3. Cash register balance: cash_transactions INSERT/DELETE → current_balance
-- REPLACES: PostgreSQL trigger `cash_transactions_balance_update`
CREATE TRIGGER trigger_cash_transactions_balance_insert
    AFTER INSERT ON cash_transactions
    FOR EACH ROW
    BEGIN
        UPDATE cash_registers
        SET current_balance = current_balance +
            CASE NEW.type
                WHEN 'SALE'   THEN NEW.amount
                WHEN 'SUPPLY' THEN NEW.amount
                WHEN 'BLEED'  THEN -NEW.amount
                ELSE 0
            END
        WHERE id = NEW.register_id;
    END;

CREATE TRIGGER trigger_cash_transactions_balance_delete
    AFTER DELETE ON cash_transactions
    FOR EACH ROW
    BEGIN
        UPDATE cash_registers
        SET current_balance = current_balance +
            CASE OLD.type
                WHEN 'SALE'   THEN -OLD.amount
                WHEN 'SUPPLY' THEN -OLD.amount
                WHEN 'BLEED'  THEN OLD.amount
                ELSE 0
            END
        WHERE id = OLD.register_id;
    END;

-- 4. FTS5 sync: products changes → products_fts
-- REPLACES: PostgreSQL GIN index on to_tsvector('portuguese', ...)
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
-- INITIAL DATA (Seeds)
-- ============================================================================
-- NOTE: No default users seeded (security). Admin created on first boot by Worker script.

-- Default settings (JSON.stringify() format)
INSERT INTO settings (id, key, value, description, is_system) VALUES
    (lower(hex(randomblob(16))), 'company', '{"corporateName":"Minha Loja LTDA","fantasyName":"PDV Master Supermercados","cnpj":"00.000.000/0001-00","ie":"","taxRegime":"1","address":"Rua Exemplo, 1000 - Centro, São Paulo - SP","phone":"(11) 90000-0000"}', 'Dados da empresa', 0),
    (lower(hex(randomblob(16))), 'fiscal', '{"environment":"2","nfeSeries":1,"nfceSeries":1,"cscId":"000001","cscToken":"TOKEN-DE-HOMOLOGACAO-SEFAZ"}', 'Configurações fiscais NFC-e', 0),
    (lower(hex(randomblob(16))), 'payment', '{"pixKey":"00.000.000/0001-00","pixKeyType":"CNPJ"}', 'Configurações de pagamento', 0),
    (lower(hex(randomblob(16))), 'system', '{"version":"1.0.0","lastMigrate":"2024-01-01T00:00:00Z","syncEnabled":true,"cacheEnabled":true}', 'Configurações do sistema', 1);

-- Sample products (UUIDs fixed for reproducibility)
INSERT INTO products (id, code, name, price, cost, stock, ncm, cest, origin, tax_group, unit, min_stock) VALUES
    ('550e8400-e29b-41d4-a716-446655440000', '7891000100103', 'Arroz Branco 5kg', 29.90, 22.50, 150, '1006.30.21', '17.001.00', '0', 'A', 'UN', 20),
    ('550e8400-e29b-41d4-a716-446655440001', '7891000200201', 'Feijão Carioca 1kg', 8.50, 5.20, 300, '0713.33.99', '17.002.00', '0', 'A', 'UN', 50),
    ('550e8400-e29b-41d4-a716-446655440002', '7894900011517', 'Refrigerante Cola 2L', 10.99, 7.50, 45, '2202.10.00', '03.007.00', '0', 'B', 'UN', 24);

-- Default customer
INSERT INTO customers (id, name, document) VALUES
    (lower(hex(randomblob(16))), 'Cliente Consumidor', '000.000.000-00');

-- Sample financial records
INSERT INTO financial_records (id, type, description, amount, category, status) VALUES
    (lower(hex(randomblob(16))), 'EXPENSE', 'Conta de Energia', 1250.00, 'Utilidades', 'PENDING'),
    (lower(hex(randomblob(16))), 'INCOME', 'Vendas do Dia Anterior', 4500.00, 'Vendas', 'PAID');

-- ============================================================================
-- SCHEMA MIGRATIONS TABLE (for D1 migration runner)
-- ============================================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now')),
    checksum TEXT NOT NULL
);

-- Mark baseline as applied
INSERT OR IGNORE INTO schema_migrations (version, name, checksum) VALUES
    (1, 'baseline', 'sha256:baseline_schema_v1');

-- ============================================================================
-- VIEWS (Convenience)
-- ============================================================================

-- Active products with stock status
CREATE VIEW v_active_products AS
SELECT
    id, code, name, price, cost, stock, min_stock,
    unit, tax_group, is_active,
    CASE WHEN stock <= min_stock THEN 1 ELSE 0 END AS low_stock
FROM products
WHERE is_active = 1;

-- Sales with operator and register names
CREATE VIEW v_sales_detail AS
SELECT
    s.id, s.date, s.total, s.subtotal, s.discount, s.payment_method,
    s.fiscal_status, s.is_cancelled,
    u.name AS operator_name,
    cr.id AS register_id,
    c.name AS customer_name
FROM sales s
JOIN users u ON s.operator_id = u.id
LEFT JOIN cash_registers cr ON s.register_id = cr.id
LEFT JOIN customers c ON s.customer_id = c.id
WHERE s.is_cancelled = 0
ORDER BY s.date DESC;

-- Cash register current state
CREATE VIEW v_cash_register_state AS
SELECT
    cr.id, cr.status, cr.opened_at, cr.current_balance,
    u.name AS operator_name,
    cr.opening_balance, cr.system_calculated, cr.difference
FROM cash_registers cr
JOIN users u ON cr.operator_id = u.id;

-- ============================================================================
-- END OF SCHEMA
-- ============================================================================