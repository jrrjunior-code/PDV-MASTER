-- ============================================================================
-- PDV Master — Tenant Database Schema (Per-Store Data)
-- ============================================================================
-- This schema runs on EACH tenant's D1 database (pdv-tenant-{slug})
-- Derived from single-tenant schema, WITHOUT global tables
-- ============================================================================

-- ============================================================================
-- USERS (Store-scoped: CASHIER, MANAGER, ADMIN)
-- Note: Global users (SUPER_ADMIN, SUPPORT) are in MASTER DB only
-- ============================================================================
CREATE TABLE users (
    id TEXT PRIMARY KEY,                    -- UUID v4
    name TEXT NOT NULL CHECK (name != ''),
    email TEXT UNIQUE NOT NULL CHECK (email LIKE '%@%.%'),
    password_hash TEXT NOT NULL,            -- PBKDF2
    role TEXT NOT NULL DEFAULT 'CASHIER' CHECK (role IN ('ADMIN','MANAGER','CASHIER')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
    token_version INTEGER NOT NULL DEFAULT 0,

    -- Store-scoped audit
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

-- ============================================================================
-- SETTINGS (Store-specific settings)
-- ============================================================================
CREATE TABLE settings (
    id TEXT PRIMARY KEY,
    key TEXT UNIQUE NOT NULL,
    value TEXT NOT NULL,                    -- JSON.stringify()
    description TEXT,
    is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
    is_encrypted INTEGER NOT NULL DEFAULT 0 CHECK (is_encrypted IN (0,1)),

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

-- ============================================================================
-- PRODUCTS
-- ============================================================================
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
    unit TEXT DEFAULT 'UN',                 -- Free text (not enum anymore)
    barcode TEXT,
    description TEXT,

    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    image_url TEXT,
    supplier_id TEXT,                       -- Reference to suppliers table
    supplier_name TEXT,                     -- Denormalized for display

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE SET NULL
);

-- ============================================================================
-- CUSTOMERS
-- ============================================================================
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
    city TEXT,
    state TEXT CHECK (length(state) = 2),
    postal_code TEXT,
    neighborhood TEXT,
    credit_limit REAL DEFAULT 0 CHECK (credit_limit >= 0),
    current_debt REAL DEFAULT 0 CHECK (current_debt >= 0),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

-- ============================================================================
-- SUPPLIERS
-- ============================================================================
CREATE TABLE suppliers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    document TEXT NOT NULL UNIQUE CHECK (
        length(REPLACE(REPLACE(REPLACE(document, '.', ''), '-', ''), '/', '')) IN (11, 14)
    ),
    email TEXT,
    phone TEXT,
    cellphone TEXT,
    address TEXT,
    postal_code TEXT,
    city TEXT,
    state TEXT CHECK (length(state) = 2),
    neighborhood TEXT,
    street_complement TEXT,
    street_number TEXT,
    reference_point TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    created_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

-- ============================================================================
-- CASH REGISTERS
-- ============================================================================
CREATE TABLE cash_registers (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'CLOSED' CHECK (status IN ('OPEN','CLOSED','COUNTING')),
    opened_at TEXT,                         -- ISO8601
    operator_id TEXT NOT NULL,
    opening_balance REAL NOT NULL DEFAULT 0,
    current_balance REAL NOT NULL DEFAULT 0,
    system_calculated REAL,
    user_counted REAL,
    difference REAL,

    closed_at TEXT,                         -- ISO8601
    final_count REAL,

    created_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ============================================================================
-- SALES
-- ============================================================================
CREATE TABLE sales (
    id TEXT PRIMARY KEY,
    total REAL NOT NULL CHECK (total >= 0),
    subtotal REAL NOT NULL CHECK (subtotal >= 0),
    discount REAL DEFAULT 0 CHECK (discount >= 0),
    payment_method TEXT NOT NULL DEFAULT 'CASH' CHECK (payment_method IN ('CASH','PIX','CARD','CREDIT','DEBIT')),
    customer_id TEXT,
    operator_id TEXT NOT NULL,
    register_id TEXT,

    request_id TEXT,                        -- For idempotency
    request_hash TEXT,
    response_snapshot TEXT,                 -- JSON.stringify()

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

-- ============================================================================
-- SALE ITEMS
-- ============================================================================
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

-- ============================================================================
-- SALE PAYMENTS (Split payments)
-- ============================================================================
CREATE TABLE sale_payments (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL,
    method TEXT NOT NULL CHECK (method IN ('CASH','PIX','CARD','CREDIT','DEBIT')),
    amount REAL NOT NULL CHECK (amount > 0),

    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE
);

-- ============================================================================
-- CASH TRANSACTIONS (Register movements)
-- ============================================================================
CREATE TABLE cash_transactions (
    id TEXT PRIMARY KEY,
    register_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('SALE','ADJUSTMENT','SUPPLY','BLEED','OPENING','CLOSING')),
    amount REAL NOT NULL,
    description TEXT NOT NULL,
    reference_id TEXT,                      -- Sale ID or adjustment ref
    operator_id TEXT NOT NULL,

    date TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (register_id) REFERENCES cash_registers(id) ON DELETE CASCADE,
    FOREIGN KEY (operator_id) REFERENCES users(id) ON DELETE SET NULL
);

-- ============================================================================
-- KARDEX (Stock movement ledger)
-- ============================================================================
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

-- ============================================================================
-- FINANCIAL RECORDS
-- ============================================================================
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

-- ============================================================================
-- NFE RECORDS (Fiscal)
-- ============================================================================
CREATE TABLE nfe_records (
    id TEXT PRIMARY KEY,
    sale_id TEXT NOT NULL,
    access_key TEXT NOT NULL UNIQUE,        -- 44-digit chave de acesso
    nfe_number INTEGER,
    series INTEGER,
    protocol TEXT,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','AUTHORIZED','REJECTED','CANCELLED','OFFLINE')),
    xml_content TEXT,                       -- Full XML
    danfe_path TEXT,                        -- R2 path to DANFE PDF
    qr_code TEXT,                           -- QR Code payload

    emitted_at TEXT,
    authorized_at TEXT,
    cancelled_at TEXT,
    cancellation_protocol TEXT,
    cancellation_justification TEXT,

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE
);

-- ============================================================================
-- SYNC QUEUE (Offline support)
-- ============================================================================
CREATE TABLE sync_queue (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('CREATE','UPDATE','DELETE')),
    collection TEXT NOT NULL,
    data TEXT NOT NULL,                     -- JSON.stringify()
    timestamp INTEGER NOT NULL,             -- Unix milliseconds
    retry_count INTEGER DEFAULT 0,
    last_error TEXT,
    status TEXT DEFAULT 'PENDING' CHECK (status IN ('PENDING','SYNCING','SUCCESS','FAILED')),

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    synced_at TEXT
);

-- ============================================================================
-- AUDIT LOG (Store-scoped)
-- ============================================================================
CREATE TABLE audit_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT,
    user_role TEXT CHECK (user_role IN ('ADMIN','CASHIER','MANAGER')),
    action TEXT NOT NULL,
    resource_type TEXT,
    resource_id TEXT,
    details TEXT,                           -- JSON.stringify()
    ip_address TEXT,
    user_agent TEXT,

    timestamp TEXT NOT NULL DEFAULT (datetime('now')),
    severity TEXT DEFAULT 'INFO' CHECK (severity IN ('INFO','WARNING','CRITICAL')),

    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- ============================================================================
-- INDEXES
-- ============================================================================

-- Products
CREATE INDEX idx_products_code ON products(code);
CREATE INDEX idx_products_active ON products(is_active);
CREATE INDEX idx_products_supplier ON products(supplier_id);

-- Customers
CREATE INDEX idx_customers_document ON customers(document);
CREATE INDEX idx_customers_email ON customers(email);
CREATE INDEX idx_customers_active ON customers(is_active);
CREATE INDEX idx_customers_city ON customers(city);

-- Sales
CREATE INDEX idx_sales_date ON sales(date DESC);
CREATE INDEX idx_sales_customer ON sales(customer_id);
CREATE INDEX idx_sales_operator ON sales(operator_id);
CREATE INDEX idx_sales_register ON sales(register_id);
CREATE INDEX idx_sales_fiscal_status ON sales(fiscal_status);
CREATE UNIQUE INDEX idx_sales_operator_request ON sales(operator_id, request_id) WHERE request_id IS NOT NULL;

-- Sale items
CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX idx_sale_items_product ON sale_items(product_id);

-- Sale payments
CREATE INDEX idx_sale_payments_sale ON sale_payments(sale_id);

-- Cash registers
CREATE INDEX idx_cash_registers_operator ON cash_registers(operator_id);
CREATE INDEX idx_cash_registers_status ON cash_registers(status);

-- Cash transactions
CREATE INDEX idx_cash_transactions_register ON cash_transactions(register_id);
CREATE INDEX idx_cash_transactions_date ON cash_transactions(date DESC);
CREATE INDEX idx_cash_transactions_type ON cash_transactions(type);

-- Kardex
CREATE INDEX idx_kardex_product ON kardex(product_id);
CREATE INDEX idx_kardex_date ON kardex(date DESC);
CREATE INDEX idx_kardex_type ON kardex(type);
CREATE INDEX idx_kardex_sale ON kardex(sale_id);

-- Financial
CREATE INDEX idx_financial_date ON financial_records(date DESC);
CREATE INDEX idx_financial_type_category ON financial_records(type, category);
CREATE INDEX idx_financial_status ON financial_records(status);
CREATE INDEX idx_financial_supplier ON financial_records(supplier_id) WHERE supplier_id IS NOT NULL;

-- Suppliers
CREATE INDEX idx_suppliers_document ON suppliers(document);
CREATE INDEX idx_suppliers_active ON suppliers(is_active);

-- NFE Records
CREATE INDEX idx_nfe_access_key ON nfe_records(access_key);
CREATE INDEX idx_nfe_sale ON nfe_records(sale_id);
CREATE INDEX idx_nfe_status ON nfe_records(status);

-- Sync queue
CREATE INDEX idx_sync_device_status ON sync_queue(device_id, status, timestamp DESC);
CREATE INDEX idx_sync_timestamp ON sync_queue(timestamp DESC);
CREATE INDEX idx_sync_retry ON sync_queue(status, retry_count);
CREATE UNIQUE INDEX uq_sync_queue_item ON sync_queue(device_id, type, collection, json_extract(data, '$.id'));

-- Audit logs
CREATE INDEX idx_audit_timestamp ON audit_logs(timestamp DESC);
CREATE INDEX idx_audit_user ON audit_logs(user_id);
CREATE INDEX idx_audit_resource ON audit_logs(resource_type, resource_id);

-- ============================================================================
-- FTS5 VIRTUAL TABLE FOR PRODUCT SEARCH
-- ============================================================================
CREATE VIRTUAL TABLE products_fts USING fts5(
    name,
    description,
    content=products,
    content_rowid=rowid,
    tokenize='porter unicode61'
);

-- ============================================================================
-- TRIGGERS (Auto-maintained fields)
-- ============================================================================

-- updated_at triggers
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

-- Stock update: kardex INSERT → products.stock = balance_after
CREATE TRIGGER trigger_kardex_stock_update
    AFTER INSERT ON kardex
    FOR EACH ROW
    BEGIN
        UPDATE products SET stock = NEW.balance_after, updated_at = datetime('now')
        WHERE id = NEW.product_id;
    END;

-- Cash register balance: cash_transactions INSERT/DELETE → current_balance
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

-- FTS5 sync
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
-- SCHEMA MIGRATIONS TABLE
-- ============================================================================
CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now')),
    checksum TEXT NOT NULL
);

INSERT OR IGNORE INTO schema_migrations (version, name, checksum) VALUES
    (1, 'tenant_schema_v1', 'sha256:tenant_v1');

-- ============================================================================
-- VIEWS (Convenience)
-- ============================================================================
CREATE VIEW v_active_products AS
SELECT
    id, code, name, price, cost, stock, min_stock,
    unit, tax_group, is_active, supplier_name,
    CASE WHEN stock <= min_stock THEN 1 ELSE 0 END AS low_stock
FROM products
WHERE is_active = 1;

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

CREATE VIEW v_cash_register_state AS
SELECT
    cr.id, cr.status, cr.opened_at, cr.current_balance,
    u.name AS operator_name,
    cr.opening_balance, cr.system_calculated, cr.difference
FROM cash_registers cr
JOIN users u ON cr.operator_id = u.id;

-- ============================================================================
-- END OF TENANT SCHEMA
-- ============================================================================