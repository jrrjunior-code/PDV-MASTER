-- ============================================================================
-- PDV Master — Master Database Schema (Multi-tenant Control Plane)
-- ============================================================================
-- This database runs on a SEPARATE D1 instance (pdv-master-master)
-- It manages: tenants, global users, routing, billing, audit
-- ============================================================================

-- ============================================================================
-- TENANTS (Stores/Lojas)
-- ============================================================================
CREATE TABLE tenants (
    id TEXT PRIMARY KEY,                    -- UUID v4 (e.g., 'store-001')
    slug TEXT UNIQUE NOT NULL,              -- URL-friendly: 'loja-centro', 'filial-shopping'
    corporate_name TEXT NOT NULL,           -- Razão Social
    fantasy_name TEXT NOT NULL,             -- Nome Fantasia
    cnpj TEXT UNIQUE NOT NULL CHECK (length(REPLACE(REPLACE(REPLACE(cnpj, '.', ''), '-', ''), '/', '')) = 14),
    ie TEXT,                                -- Inscrição Estadual
    im TEXT,                                -- Inscrição Municipal
    tax_regime TEXT NOT NULL CHECK (tax_regime IN ('1','2','3','4')), -- 1=Simples, 2=Simples Excesso, 3=Presumido, 4=Real
    address TEXT NOT NULL,
    city TEXT NOT NULL,
    state TEXT NOT NULL CHECK (length(state) = 2),
    postal_code TEXT CHECK (length(REPLACE(postal_code, '-', '')) = 8),
    phone TEXT,
    email TEXT CHECK (email LIKE '%@%.%'),

    -- Database connection (D1)
    d1_database_id TEXT NOT NULL,           -- Cloudflare D1 database_id (e.g., 'bcfc97c6-...')
    d1_database_name TEXT NOT NULL,         -- D1 database_name (e.g., 'pdv-tenant-loja-centro')
    d1_migrations_dir TEXT DEFAULT 'migrations/tenant',

    -- Branding
    logo_url TEXT,
    primary_color TEXT DEFAULT '#2563eb',   -- hex color
    receipt_footer TEXT,                    -- Texto no rodapé do cupom

    -- Fiscal config (pode sobrescrever defaults)
    fiscal_environment TEXT DEFAULT '2' CHECK (fiscal_environment IN ('1','2')), -- 1=Prod, 2=Homolog
    nfe_series INTEGER DEFAULT 1,
    nfce_series INTEGER DEFAULT 1,
    csc_id TEXT,
    csc_token TEXT,
    acbr_host TEXT,                         -- Host do ACBr Monitor (para túnel)
    acbr_port INTEGER DEFAULT 3434,

    -- Payment
    pix_key TEXT,
    pix_key_type TEXT CHECK (pix_key_type IN ('CPF','CNPJ','EMAIL','PHONE','RANDOM')),

    -- Status
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE','SUSPENDED','PENDING_SETUP')),
    plan TEXT NOT NULL DEFAULT 'STANDARD' CHECK (plan IN ('TRIAL','STANDARD','PRO','ENTERPRISE')),
    trial_ends_at TEXT,                     -- ISO8601

    -- Limits
    max_users INTEGER DEFAULT 10,
    max_products INTEGER DEFAULT 5000,
    max_registers INTEGER DEFAULT 5,

    -- Audit
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,                        -- global user id
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES global_users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES global_users(id) ON DELETE SET NULL
);

CREATE INDEX idx_tenants_cnpj ON tenants(cnpj);
CREATE INDEX idx_tenants_slug ON tenants(slug);
CREATE INDEX idx_tenants_status ON tenants(status);
CREATE INDEX idx_tenants_d1_id ON tenants(d1_database_id);

-- ============================================================================
-- GLOBAL USERS (Platform admins, support, super-admins)
-- These users can access MASTER and any tenant they're assigned to
-- ============================================================================
CREATE TABLE global_users (
    id TEXT PRIMARY KEY,                    -- UUID v4
    name TEXT NOT NULL CHECK (name != ''),
    email TEXT UNIQUE NOT NULL CHECK (email LIKE '%@%.%'),
    password_hash TEXT NOT NULL,            -- PBKDF2
    role TEXT NOT NULL DEFAULT 'SUPPORT' CHECK (role IN ('SUPER_ADMIN','ADMIN','SUPPORT','BILLING','DEVELOPER')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
    must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
    token_version INTEGER NOT NULL DEFAULT 0,

    -- Permissions (JSON array of permission strings)
    permissions TEXT DEFAULT '[]',          -- e.g., '["tenants:read","tenants:write","billing:read"]'

    -- Audit
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (created_by) REFERENCES global_users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES global_users(id) ON DELETE SET NULL
);

CREATE INDEX idx_global_users_email ON global_users(email);
CREATE INDEX idx_global_users_active ON global_users(is_active);

-- ============================================================================
-- TENANT USER ASSIGNMENTS (Link global users to tenants with roles)
-- ============================================================================
CREATE TABLE tenant_user_assignments (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    global_user_id TEXT NOT NULL,
    tenant_role TEXT NOT NULL DEFAULT 'MANAGER' CHECK (tenant_role IN ('OWNER','ADMIN','MANAGER','CASHIER','VIEWER')),
    is_default INTEGER NOT NULL DEFAULT 0,  -- 1 = default tenant for this user
    assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
    assigned_by TEXT,                       -- global_user_id who assigned

    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (global_user_id) REFERENCES global_users(id) ON DELETE CASCADE,
    FOREIGN KEY (assigned_by) REFERENCES global_users(id) ON DELETE SET NULL,

    UNIQUE(tenant_id, global_user_id)
);

CREATE INDEX idx_tua_tenant ON tenant_user_assignments(tenant_id);
CREATE INDEX idx_tua_user ON tenant_user_assignments(global_user_id);

-- ============================================================================
-- TENANT SETTINGS (Overrides for tenant-specific configs)
-- ============================================================================
CREATE TABLE tenant_settings (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,                    -- JSON.stringify()
    description TEXT,
    is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1)),
    is_encrypted INTEGER NOT NULL DEFAULT 0 CHECK (is_encrypted IN (0,1)), -- for secrets

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_by TEXT,
    updated_by TEXT,

    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES global_users(id) ON DELETE SET NULL,
    FOREIGN KEY (updated_by) REFERENCES global_users(id) ON DELETE SET NULL,

    UNIQUE(tenant_id, key)
);

CREATE INDEX idx_ts_tenant ON tenant_settings(tenant_id);

-- ============================================================================
-- BILLING / SUBSCRIPTIONS
-- ============================================================================
CREATE TABLE subscriptions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    plan TEXT NOT NULL CHECK (plan IN ('TRIAL','STANDARD','PRO','ENTERPRISE')),
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAST_DUE','CANCELLED','TRIALING','EXPIRED')),
    billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY' CHECK (billing_cycle IN ('MONTHLY','QUARTERLY','YEARLY')),
    price_cents INTEGER NOT NULL,           -- Price in cents (BRL)
    currency TEXT DEFAULT 'BRL',

    current_period_start TEXT NOT NULL,
    current_period_end TEXT NOT NULL,
    trial_ends_at TEXT,
    cancelled_at TEXT,

    -- Payment provider
    provider TEXT DEFAULT 'STRIPE' CHECK (provider IN ('STRIPE','MERCADO_PAGO','ASAAS','MANUAL')),
    provider_customer_id TEXT,
    provider_subscription_id TEXT,

    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),

    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

CREATE INDEX idx_sub_tenant ON subscriptions(tenant_id);
CREATE INDEX idx_sub_status ON subscriptions(status);

CREATE TABLE invoices (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    subscription_id TEXT,
    number TEXT NOT NULL,                   -- Sequential invoice number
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

CREATE INDEX idx_inv_tenant ON invoices(tenant_id);
CREATE INDEX idx_inv_status ON invoices(status);

-- ============================================================================
-- MASTER AUDIT LOG (Platform-level actions)
-- ============================================================================
CREATE TABLE master_audit_logs (
    id TEXT PRIMARY KEY,
    global_user_id TEXT,
    global_user_role TEXT,
    action TEXT NOT NULL,
    resource_type TEXT,                     -- 'tenant','user','subscription','setting',etc
    resource_id TEXT,
    tenant_id TEXT,                         -- NULL for platform-wide actions
    details TEXT,                           -- JSON
    ip_address TEXT,
    user_agent TEXT,
    timestamp TEXT NOT NULL DEFAULT (datetime('now')),
    severity TEXT DEFAULT 'INFO' CHECK (severity IN ('INFO','WARNING','CRITICAL')),

    FOREIGN KEY (global_user_id) REFERENCES global_users(id) ON DELETE SET NULL,
    FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE SET NULL
);

CREATE INDEX idx_ma_tenant ON master_audit_logs(tenant_id);
CREATE INDEX idx_ma_user ON master_audit_logs(global_user_id);
CREATE INDEX idx_ma_ts ON master_audit_logs(timestamp DESC);

-- ============================================================================
-- TRIGGERS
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

-- ============================================================================
-- SEED DATA (Development only)
-- ============================================================================
-- SUPER_ADMIN (password: Admin@2026! - change in production)
INSERT INTO global_users (id, name, email, password_hash, role, permissions) VALUES
    ('global-0000-0000-0000-000000000001', 'Super Admin', 'superadmin@pdvmaster.com', 'pbkdf2$100000$T9aQ0rAemMDCmVmHhBkUwg==$BOzpmUF08SZFtxSGOxS0QGTaVQ2TRSTMQCl0N8Sdrwo=', 'SUPER_ADMIN', '["*"]');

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
    (1, 'master_schema', 'sha256:master_v1');

-- ============================================================================
-- VIEWS
-- ============================================================================
CREATE VIEW v_tenant_summary AS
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
-- END OF MASTER SCHEMA
-- ============================================================================