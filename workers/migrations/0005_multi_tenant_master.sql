-- ============================================================================
-- Migration 0005: Multi-tenant Master Tables + tenant_id on existing tables
-- ============================================================================
-- This migration runs on the MASTER database (pdv-master-prod)
-- It adds: master tables (tenants, global_users, etc.) + tenant_id to existing tables
-- ============================================================================

-- ============================================================================
-- MASTER TABLES
-- ============================================================================

-- Tenants (Stores/Lojas)
CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    corporate_name TEXT NOT NULL,
    fantasy_name TEXT NOT NULL,
    cnpj TEXT UNIQUE NOT NULL CHECK (length(REPLACE(REPLACE(REPLACE(cnpj, '.', ''), '-', ''), '/', '')) = 14),
    ie TEXT,
    im TEXT,
    tax_regime TEXT NOT NULL CHECK (tax_regime IN ('1','2','3','4')),
    address TEXT NOT NULL,
    city TEXT NOT NULL,
    state TEXT NOT NULL CHECK (length(state) = 2),
    postal_code TEXT CHECK (length(REPLACE(postal_code, '-', '')) = 8),
    phone TEXT,
    email TEXT CHECK (email LIKE '%@%.%'),
    d1_database_id TEXT NOT NULL,
    d1_database_name TEXT NOT NULL,
    d1_migrations_dir TEXT DEFAULT 'migrations/tenant',
    logo_url TEXT,
    primary_color TEXT DEFAULT '#2563eb',
    receipt_footer TEXT,
    fiscal_environment TEXT DEFAULT '2' CHECK (fiscal_environment IN ('1','2')),
    nfe_series INTEGER DEFAULT 1,
    nfce_series INTEGER DEFAULT 1,
    csc_id TEXT,
    csc_token TEXT,
    acbr_host TEXT,
    acbr_port INTEGER DEFAULT 3434,
    pix_key TEXT,
    pix_key_type TEXT CHECK (pix_key_type IN ('CPF','CNPJ','EMAIL','PHONE','RANDOM')),
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE','SUSPENDED','PENDING_SETUP')),
    plan TEXT NOT NULL DEFAULT 'STANDARD' CHECK (plan IN ('TRIAL','STANDARD','PRO','ENTERPRISE')),
    trial_ends_at TEXT,
    max_users INTEGER DEFAULT 10,
    max_products INTEGER DEFAULT 5000,
    max_registers INTEGER DEFAULT 5,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_tenants_cnpj ON tenants(cnpj);
CREATE INDEX IF NOT EXISTS idx_tenants_slug ON tenants(slug);
CREATE INDEX IF NOT EXISTS idx_tenants_status ON tenants(status);
CREATE INDEX IF NOT EXISTS idx_tenants_d1_id ON tenants(d1_database_id);

-- Global Users (Platform admins, support, super-admins)
CREATE TABLE IF NOT EXISTS global_users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL CHECK (name != ''),
    email TEXT UNIQUE NOT NULL CHECK (email LIKE '%@%.%'),
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'SUPPORT' CHECK (role IN ('SUPER_ADMIN','ADMIN','SUPPORT','BILLING','DEVELOPER')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
    token_version INTEGER NOT NULL DEFAULT 0,
    permissions TEXT DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_global_users_email ON global_users(email);
CREATE INDEX IF NOT EXISTS idx_global_users_active ON global_users(is_active);

-- Tenant User Assignments
CREATE TABLE IF NOT EXISTS tenant_user_assignments (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    global_user_id TEXT NOT NULL,
    tenant_role TEXT NOT NULL DEFAULT 'MANAGER' CHECK (tenant_role IN ('OWNER','ADMIN','MANAGER','CASHIER','VIEWER')),
    is_default INTEGER NOT NULL DEFAULT 0,
    assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
    assigned_by TEXT,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (global_user_id) REFERENCES global_users(id) ON DELETE CASCADE,
    FOREIGN KEY (assigned_by) REFERENCES global_users(id) ON DELETE SET NULL,
    UNIQUE(tenant_id, global_user_id)
);

CREATE INDEX IF NOT EXISTS idx_tua_tenant ON tenant_user_assignments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tua_user ON tenant_user_assignments(global_user_id);

-- Tenant Settings
CREATE TABLE IF NOT EXISTS tenant_settings (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    description TEXT,
    is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
    is_encrypted INTEGER NOT NULL DEFAULT 0 CHECK (is_encrypted IN (0,1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES global_users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES global_users(id) ON DELETE SET NULL,
    UNIQUE(tenant_id, key)
);

CREATE INDEX IF NOT EXISTS idx_ts_tenant ON tenant_settings(tenant_id);

-- Subscriptions
CREATE TABLE IF NOT EXISTS subscriptions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    plan TEXT NOT NULL CHECK (plan IN ('TRIAL','STANDARD','PRO','ENTERPRISE')),
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAST_DUE','CANCELLED','TRIALING','EXPIRED')),
    billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY' CHECK (billing_cycle IN ('MONTHLY','QUARTERLY','YEARLY')),
    price_cents INTEGER NOT NULL,
    currency TEXT DEFAULT 'BRL',
    current_period_start TEXT NOT NULL,
    current_period_end TEXT NOT NULL,
    trial_ends_at TEXT,
    cancelled_at TEXT,
    provider TEXT DEFAULT 'STRIPE' CHECK (provider IN ('STRIPE','MERCADO_PAGO','ASAAS','MANUAL')),
    provider_customer_id TEXT,
    provider_subscription_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sub_tenant ON subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sub_status ON subscriptions(status);

-- Invoices
CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    subscription_id TEXT,
    number TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','PAID','OVERDUE','VOID','REFUNDED')),
    amount_cents INTEGER NOT NULL,
    tax_cents INTEGER DEFAULT 0,
    total_cents INTEGER NOT NULL,
    currency TEXT DEFAULT 'BRL',
    due_date TEXT NOT NULL,
    paid_at TEXT,
    pdf_url TEXT,
    provider TEXT,
    provider_invoice_id TEXT,
    provider_payment_url TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_inv_tenant ON invoices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_inv_status ON invoices(status);

-- Master Audit Logs
CREATE TABLE IF NOT EXISTS master_audit_logs (
    id TEXT PRIMARY KEY,
    global_user_id TEXT,
    global_user_role TEXT,
    action TEXT NOT NULL,
    resource_type TEXT,
    resource_id TEXT,
    tenant_id TEXT,
    details TEXT,
    ip_address TEXT,
    user_agent TEXT,
    timestamp TEXT NOT NULL DEFAULT (datetime('now')),
    severity TEXT DEFAULT 'INFO' CHECK (severity IN ('INFO','WARNING','CRITICAL')),
    FOREIGN KEY (global_user_id) REFERENCES global_users(id) ON DELETE SET NULL,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_ma_tenant ON master_audit_logs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ma_user ON master_audit_logs(global_user_id);
CREATE INDEX IF NOT EXISTS idx_ma_ts ON master_audit_logs(timestamp DESC);

-- ============================================================================
-- ADD tenant_id TO EXISTING TABLES (INDEXES ONLY - COLUMNS ALREADY EXIST)
-- ============================================================================
-- Columns were added in previous migration attempt. Only create indexes here.

CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id);
CREATE INDEX IF NOT EXISTS idx_settings_tenant ON settings(tenant_id);
CREATE INDEX IF NOT EXISTS idx_products_tenant ON products(tenant_id);
CREATE INDEX IF NOT EXISTS idx_customers_tenant ON customers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_tenant ON suppliers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cash_registers_tenant ON cash_registers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sales_tenant ON sales(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sale_items_tenant ON sale_items(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sale_payments_tenant ON sale_payments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_cash_transactions_tenant ON cash_transactions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_kardex_tenant ON kardex(tenant_id);
CREATE INDEX IF NOT EXISTS idx_financial_records_tenant ON financial_records(tenant_id);
CREATE INDEX IF NOT EXISTS idx_nfe_records_tenant ON nfe_records(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sync_queue_tenant ON sync_queue(tenant_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant ON audit_logs(tenant_id);

-- ============================================================================
-- BACKFILL: Set tenant_id for existing data (use first tenant or create default)
-- ============================================================================

-- Create default tenant for existing data if none exists
INSERT OR IGNORE INTO tenants (id, slug, corporate_name, fantasy_name, cnpj, tax_regime, address, city, state, d1_database_id, d1_database_name, status, plan, created_at, updated_at)
VALUES (
    'tenant-default-001',
    'loja-principal',
    'PDV Master Ltda',
    'PDV Master Supermercados',
    '00000000000000',
    '1',
    'Rua Exemplo, 1000',
    'São Paulo',
    'SP',
    'd1-default',
    'pdv-master-prod',
    'ACTIVE',
    'ENTERPRISE',
    datetime('now'),
    datetime('now')
);

-- Backfill tenant_id for existing data
UPDATE users SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE settings SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE products SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE customers SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE suppliers SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE cash_registers SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE sales SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE sale_items SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE sale_payments SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE cash_transactions SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE kardex SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE financial_records SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE suppliers SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE nfe_records SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE sync_queue SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;
UPDATE audit_logs SET tenant_id = 'tenant-default-001' WHERE tenant_id IS NULL;

-- Make tenant_id NOT NULL after backfill (SQLite doesn't support ALTER COLUMN NOT NULL directly)
-- We'll enforce via application logic and triggers

-- ============================================================================
-- TRIGGERS FOR updated_at ON MASTER TABLES
-- ============================================================================

CREATE TRIGGER trigger_tenants_updated_at
    AFTER UPDATE ON tenants
    FOR EACH ROW
    BEGIN
        UPDATE tenants SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

CREATE TRIGGER trigger_global_users_updated_at
    AFTER UPDATE ON global_users
    FOR EACH ROW
    BEGIN
        UPDATE global_users SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

CREATE TRIGGER trigger_subscriptions_updated_at
    AFTER UPDATE ON subscriptions
    FOR EACH ROW
    BEGIN
        UPDATE subscriptions SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

CREATE TRIGGER trigger_invoices_updated_at
    AFTER UPDATE ON invoices
    FOR EACH ROW
    BEGIN
        UPDATE invoices SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

CREATE TRIGGER trigger_tenant_settings_updated_at
    AFTER UPDATE ON tenant_settings
    FOR EACH ROW
    BEGIN
        UPDATE tenant_settings SET updated_at = datetime('now') WHERE id = OLD.id;
    END;

-- ============================================================================
-- SEED: Default global SUPER_ADMIN (password: Admin@2026! - change in production)
-- ============================================================================

INSERT OR IGNORE INTO global_users (id, name, email, password_hash, role, permissions)
VALUES (
    'global-0000-0000-0000-000000000001',
    'Super Admin',
    'superadmin@pdvmaster.com',
    'pbkdf2$100000$T9aQ0rAemMDCmVmHhBkUwg==$BOzpmUF08SZFtxSGOxS0QGTaVQ2TRSTMQCl0N8Sdrwo=',
    'SUPER_ADMIN',
    '["*"]'
);

-- ============================================================================
-- SCHEMA MIGRATIONS TABLE (if not exists)
-- ============================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now')),
    checksum TEXT NOT NULL
);

INSERT OR IGNORE INTO schema_migrations (version, name, checksum) VALUES
    (5, 'multi_tenant_master', 'sha256:multi_tenant_v1');

-- ============================================================================
-- VIEWS
-- ============================================================================

CREATE VIEW IF NOT EXISTS v_tenant_summary AS
SELECT
    t.id, t.slug, t.corporate_name, t.fantasy_name, t.cnpj,
    t.status, t.plan, t.trial_ends_at,
    s.status AS subscription_status,
    s.current_period_end,
    (SELECT COUNT(*) FROM tenant_user_assignments WHERE tenant_id = t.id) AS user_count,
    t.created_at
FROM tenants t
LEFT JOIN subscriptions s ON s.tenant_id = t.id
WHERE t.status != 'DELETED';

-- ============================================================================
-- END OF MIGRATION 0005
-- ============================================================================