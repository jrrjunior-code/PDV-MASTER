/**
 * TenantService — Provisioning e gerenciamento de tenants (lojas)
 *
 * Responsabilidades:
 * - Criar novo tenant (D1 database + schema + usuário inicial)
 * - Listar/obter/atualizar tenants
 * - Gerenciar assignment de usuários globais a tenants
 * - Aplicar migrations no banco do tenant
 */

import { D1Database } from '@cloudflare/workers-types';

// Use crypto.randomUUID() nativo do Workers runtime
const uuidv4 = () => crypto.randomUUID();

// ============================================================================
// TYPES
// ============================================================================

export interface Tenant {
  id: string;
  slug: string;
  corporate_name: string;
  fantasy_name: string;
  cnpj: string;
  ie?: string;
  im?: string;
  tax_regime: '1' | '2' | '3' | '4';
  address: string;
  city: string;
  state: string;
  postal_code?: string;
  phone?: string;
  email?: string;
  d1_database_id: string;
  d1_database_name: string;
  d1_migrations_dir: string;
  logo_url?: string;
  primary_color: string;
  receipt_footer?: string;
  fiscal_environment: '1' | '2';
  nfe_series: number;
  nfce_series: number;
  csc_id?: string;
  csc_token?: string;
  acbr_host?: string;
  acbr_port: number;
  pix_key?: string;
  pix_key_type?: 'CPF' | 'CNPJ' | 'EMAIL' | 'PHONE' | 'RANDOM';
  status: 'ACTIVE' | 'INACTIVE' | 'SUSPENDED' | 'PENDING_SETUP';
  plan: 'TRIAL' | 'STANDARD' | 'PRO' | 'ENTERPRISE';
  trial_ends_at?: string;
  max_users: number;
  max_products: number;
  max_registers: number;
  created_at: string;
  updated_at: string;
  created_by?: string;
  updated_by?: string;
}

export interface TenantUserAssignment {
  id: string;
  tenant_id: string;
  global_user_id: string;
  tenant_role: 'OWNER' | 'ADMIN' | 'MANAGER' | 'CASHIER' | 'VIEWER';
  is_default: number;
  assigned_at: string;
  assigned_by?: string;
}

export interface CreateTenantInput {
  slug: string;
  corporate_name: string;
  fantasy_name: string;
  cnpj: string;
  ie?: string;
  im?: string;
  tax_regime: '1' | '2' | '3' | '4';
  address: string;
  city: string;
  state: string;
  postal_code?: string;
  phone?: string;
  email?: string;
  // Optional overrides
  logo_url?: string;
  primary_color?: string;
  receipt_footer?: string;
  fiscal_environment?: '1' | '2';
  nfe_series?: number;
  nfce_series?: number;
  csc_id?: string;
  csc_token?: string;
  acbr_host?: string;
  acbr_port?: number;
  pix_key?: string;
  pix_key_type?: 'CPF' | 'CNPJ' | 'EMAIL' | 'PHONE' | 'RANDOM';
  plan?: 'TRIAL' | 'STANDARD' | 'PRO' | 'ENTERPRISE';
  trial_days?: number;
  max_users?: number;
  max_products?: number;
  max_registers?: number;
  // Initial admin user
  admin_name: string;
  admin_email: string;
  admin_password: string;
}

export interface TenantWithAssignment extends Tenant {
  assignment?: TenantUserAssignment;
  user_count?: number;
}

export interface TenantServiceEnv {
  MASTER_DB: D1Database;           // Master database binding
  TENANT_DB?: D1Database;          // Current tenant database (injected per request)
}

// ============================================================================
// TENANT SERVICE
// ============================================================================

export class TenantService {
  private masterDb: D1Database;

  constructor(masterDb: D1Database) {
    this.masterDb = masterDb;
  }

  // ============================================================================
  // TENANT CRUD
  // ============================================================================

  /**
   * Cria um novo tenant: provisiona banco D1, aplica schema, cria admin inicial
   */
  async createTenant(input: CreateTenantInput, createdBy: string): Promise<{ tenant: Tenant; adminUserId: string }> {
    const tenantId = `store-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = new Date().toISOString();
    const trialDays = input.trial_days ?? 14;
    const trialEndsAt = new Date(Date.now() + trialDays * 24 * 60 * 60 * 1000).toISOString();
    const dbName = `pdv-tenant-${input.slug}`;

    // 1. Validar unicidade
    const existing = await this.masterDb.prepare('SELECT id FROM tenants WHERE slug = ? OR cnpj = ?')
      .bind(input.slug, input.cnpj).first();
    if (existing) {
      throw new Error(`Tenant com slug "${input.slug}" ou CNPJ "${input.cnpj}" já existe`);
    }

    // 2. Criar banco D1 via Cloudflare API (requer cf CLI ou API direta)
    // NOTA: Em produção, use a API do Cloudflare ou cf CLI programaticamente
    // Aqui retornamos as informações para provisionamento manual/automatizado
    const d1DatabaseId = `d1-${tenantId}`;
    const d1DatabaseName = dbName;

    // 3. Inserir tenant no master
    await this.masterDb.prepare(`
      INSERT INTO tenants (
        id, slug, corporate_name, fantasy_name, cnpj, ie, im, tax_regime,
        address, city, state, postal_code, phone, email,
        d1_database_id, d1_database_name, d1_migrations_dir,
        logo_url, primary_color, receipt_footer,
        fiscal_environment, nfe_series, nfce_series, csc_id, csc_token,
        acbr_host, acbr_port, pix_key, pix_key_type,
        status, plan, trial_ends_at,
        max_users, max_products, max_registers,
        created_at, updated_at, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      tenantId, input.slug, input.corporate_name, input.fantasy_name, input.cnpj,
      input.ie, input.im, input.tax_regime,
      input.address, input.city, input.state, input.postal_code, input.phone, input.email,
      d1DatabaseId, d1DatabaseName, 'migrations/tenant',
      input.logo_url, input.primary_color ?? '#2563eb', input.receipt_footer,
      input.fiscal_environment ?? '2', input.nfe_series ?? 1, input.nfce_series ?? 1,
      input.csc_id, input.csc_token,
      input.acbr_host, input.acbr_port ?? 3434,
      input.pix_key, input.pix_key_type,
      'PENDING_SETUP', input.plan ?? 'TRIAL', trialEndsAt,
      input.max_users ?? 10, input.max_products ?? 5000, input.max_registers ?? 5,
      now, now, createdBy
    ).run();

    // 4. Criar usuário admin no tenant (será criado no banco do tenant após provisionamento)
    const adminUserId = await this.createTenantAdminUser(tenantId, input.admin_name, input.admin_email, input.admin_password, createdBy);

    // 5. Assignment do creator como OWNER
    await this.masterDb.prepare(`
      INSERT INTO tenant_user_assignments (id, tenant_id, global_user_id, tenant_role, is_default, assigned_at, assigned_by)
      VALUES (?, ?, ?, 'OWNER', 1, ?, ?)
    `).bind(uuidv4(), tenantId, createdBy, now, createdBy).run();

    // 6. Settings default do tenant
    await this.setDefaultTenantSettings(tenantId, {
      company: {
        corporateName: input.corporate_name,
        fantasyName: input.fantasy_name,
        cnpj: input.cnpj,
        ie: input.ie,
        taxRegime: input.tax_regime,
        address: input.address,
        city: input.city,
        state: input.state,
        postalCode: input.postal_code,
        phone: input.phone,
      },
      fiscal: {
        environment: input.fiscal_environment ?? '2',
        nfeSeries: input.nfe_series ?? 1,
        nfceSeries: input.nfce_series ?? 1,
        cscId: input.csc_id,
        cscToken: input.csc_token,
      },
      payment: {
        pixKey: input.pix_key,
        pixKeyType: input.pix_key_type ?? 'CNPJ',
      },
      system: { version: '1.0.0', syncEnabled: true, cacheEnabled: true },
    }, createdBy);

    // 7. Subscription trial
    await this.masterDb.prepare(`
      INSERT INTO subscriptions (id, tenant_id, plan, status, billing_cycle, price_cents, currency, current_period_start, current_period_end, trial_ends_at, provider)
      VALUES (?, ?, ?, 'TRIALING', 'MONTHLY', 0, 'BRL', ?, ?, ?, 'MANUAL')
    `).bind(uuidv4(), tenantId, input.plan ?? 'TRIAL', now, trialEndsAt, trialEndsAt, 'MANUAL').run();

    // 8. Audit log
    await this.logAudit('tenant_created', 'tenant', tenantId, { slug: input.slug, cnpj: input.cnpj }, createdBy);

    const tenant = await this.getTenantById(tenantId);
    if (!tenant) throw new Error('Falha ao buscar tenant recém-criado');

    return { tenant, adminUserId };
  }

  /**
   * Cria usuário admin no banco do tenant (chamado após provisionamento do D1)
   */
  async createTenantAdminUser(tenantId: string, name: string, email: string, password: string, createdBy: string): Promise<string> {
    // O hash será feito pelo tenant auth service
    // Aqui apenas registramos a intenção; a criação real acontece no tenant DB
    const adminId = `admin-${uuidv4()}`;
    // TODO: Implementar chamada para tenant DB após provisionamento
    return adminId;
  }

  /**
   * Settings padrão do tenant
   */
  async setDefaultTenantSettings(tenantId: string, settings: Record<string, any>, createdBy: string): Promise<void> {
    const now = new Date().toISOString();
    for (const [key, value] of Object.entries(settings)) {
      await this.masterDb.prepare(`
        INSERT INTO tenant_settings (id, tenant_id, key, value, description, is_system, created_at, updated_at, created_by)
        VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
      `).bind(uuidv4(), tenantId, key, JSON.stringify(value), `Configuração ${key}`, now, now, createdBy).run();
    }
  }

  // ============================================================================
  // READ OPERATIONS
  // ============================================================================

  async getTenantById(id: string): Promise<Tenant | null> {
    const row = await this.masterDb.prepare('SELECT * FROM tenants WHERE id = ?').bind(id).first();
    return row as Tenant | null;
  }

  async getTenantBySlug(slug: string): Promise<Tenant | null> {
    const row = await this.masterDb.prepare('SELECT * FROM tenants WHERE slug = ?').bind(slug).first();
    return row as Tenant | null;
  }

  async getTenantByCnpj(cnpj: string): Promise<Tenant | null> {
    const cleanCnpj = cnpj.replace(/\D/g, '');
    const row = await this.masterDb.prepare('SELECT * FROM tenants WHERE cnpj = ?').bind(cleanCnpj).first();
    return row as Tenant | null;
  }

  async listTenants(params: {
    limit?: number;
    offset?: number;
    status?: string;
    search?: string;
  } = {}): Promise<{ results: Tenant[]; total: number }> {
    const { limit = 50, offset = 0, status, search } = params;
    let where = 'WHERE 1=1';
    const bindParams: (string | number)[] = [];

    if (status) { where += ' AND status = ?'; bindParams.push(status); }
    if (search) {
      where += ' AND (corporate_name LIKE ? OR fantasy_name LIKE ? OR cnpj LIKE ? OR slug LIKE ?)';
      const term = `%${search}%`;
      bindParams.push(term, term, term, term);
    }

    const safeLimit = Math.min(Math.max(limit, 1), 200);
    const safeOffset = Math.max(offset, 0);

    const rows = await this.masterDb.prepare(
      `SELECT * FROM tenants ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`
    ).bind(...bindParams, safeLimit, safeOffset).all();

    const countRow = await this.masterDb.prepare(
      `SELECT COUNT(*) as total FROM tenants ${where}`
    ).bind(...bindParams).first<{ total: number }>();

    return { results: rows.results as unknown as Tenant[], total: Number(countRow?.total ?? 0) };
  }

  async getTenantWithAssignment(tenantId: string, globalUserId: string): Promise<TenantWithAssignment | null> {
    const tenant = await this.getTenantById(tenantId);
    if (!tenant) return null;

    const assignment = await this.masterDb.prepare(`
      SELECT * FROM tenant_user_assignments WHERE tenant_id = ? AND global_user_id = ?
    `).bind(tenantId, globalUserId).first() as TenantUserAssignment | null;

    const userCountRow = await this.masterDb.prepare(
      'SELECT COUNT(*) as count FROM tenant_user_assignments WHERE tenant_id = ?'
    ).bind(tenantId).first();

    return {
      ...tenant,
      assignment: assignment || undefined,
      user_count: Number(userCountRow?.count ?? 0),
    };
  }

  async getUserTenants(globalUserId: string): Promise<TenantWithAssignment[]> {
    const rows = await this.masterDb.prepare(`
      SELECT t.*, tua.tenant_role, tua.is_default
      FROM tenants t
      JOIN tenant_user_assignments tua ON tua.tenant_id = t.id
      WHERE tua.global_user_id = ? AND t.status != 'DELETED'
      ORDER BY tua.is_default DESC, t.fantasy_name
    `).bind(globalUserId).all();

    return rows.results.map((r: any) => ({
      ...r,
      assignment: { tenant_role: r.tenant_role, is_default: r.is_default } as TenantUserAssignment,
    }));
  }

  // ============================================================================
  // TENANT SETTINGS
  // ============================================================================

  async getTenantSettings(tenantId: string): Promise<Record<string, any>> {
    const rows = await this.masterDb.prepare('SELECT key, value FROM tenant_settings WHERE tenant_id = ?')
      .bind(tenantId).all<{ key: string; value: string }>();
    const result: Record<string, any> = {};
    for (const row of rows.results) {
      try { result[row.key] = JSON.parse(row.value); } catch { result[row.key] = row.value; }
    }
    return result;
  }

  async setTenantSetting(tenantId: string, key: string, value: any, createdBy: string): Promise<void> {
    const now = new Date().toISOString();
    await this.masterDb.prepare(`
      INSERT INTO tenant_settings (id, tenant_id, key, value, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by
    `).bind(uuidv4(), tenantId, key, JSON.stringify(value), now, createdBy).run();
  }

  // ============================================================================
  // USER ASSIGNMENTS
  // ============================================================================

  async assignUserToTenant(
    tenantId: string,
    globalUserId: string,
    tenantRole: 'OWNER' | 'ADMIN' | 'MANAGER' | 'CASHIER' | 'VIEWER',
    assignedBy: string,
    isDefault = 0
  ): Promise<void> {
    const now = new Date().toISOString();
    await this.masterDb.prepare(`
      INSERT INTO tenant_user_assignments (id, tenant_id, global_user_id, tenant_role, is_default, assigned_at, assigned_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, global_user_id) DO UPDATE SET tenant_role = excluded.tenant_role, is_default = excluded.is_default, assigned_at = excluded.assigned_at, assigned_by = excluded.assigned_by
    `).bind(uuidv4(), tenantId, globalUserId, tenantRole, isDefault, now, assignedBy).run();
  }

  async removeUserFromTenant(tenantId: string, globalUserId: string): Promise<void> {
    await this.masterDb.prepare('DELETE FROM tenant_user_assignments WHERE tenant_id = ? AND global_user_id = ?')
      .bind(tenantId, globalUserId).run();
  }

  async updateUserTenantRole(
    tenantId: string,
    globalUserId: string,
    tenantRole: 'OWNER' | 'ADMIN' | 'MANAGER' | 'CASHIER' | 'VIEWER'
  ): Promise<void> {
    await this.masterDb.prepare(
      'UPDATE tenant_user_assignments SET tenant_role = ? WHERE tenant_id = ? AND global_user_id = ?'
    ).bind(tenantRole, tenantId, globalUserId).run();
  }

  // ============================================================================
  // AUDIT LOG
  // ============================================================================

  async logAudit(
    action: string,
    resourceType: string,
    resourceId: string,
    details: Record<string, any>,
    globalUserId: string,
    tenantId?: string,
    severity: 'INFO' | 'WARNING' | 'CRITICAL' = 'INFO'
  ): Promise<void> {
    const ip = 'system'; // Preenchido pelo middleware
    const ua = 'TenantService';
    await this.masterDb.prepare(`
      INSERT INTO master_audit_logs (id, global_user_id, action, resource_type, resource_id, tenant_id, details, ip_address, user_agent, severity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      `audit-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      globalUserId,
      action,
      resourceType,
      resourceId,
      tenantId,
      JSON.stringify(details),
      ip,
      ua,
      severity
    ).run();
  }

  // ============================================================================
  // HELPERS
  // ============================================================================

  async updateTenantStatus(id: string, status: Tenant['status']): Promise<void> {
    await this.masterDb.prepare('UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?')
      .bind(status, new Date().toISOString(), id).run();
  }

  async updateTenantPlan(id: string, plan: Tenant['plan']): Promise<void> {
    await this.masterDb.prepare('UPDATE tenants SET plan = ?, updated_at = ? WHERE id = ?')
      .bind(plan, new Date().toISOString(), id).run();
  }

  async deleteTenant(id: string, deletedBy: string): Promise<void> {
    // Soft delete - marcar como deleted, não remover banco D1
    await this.masterDb.prepare('UPDATE tenants SET status = \'DELETED\', updated_at = ? WHERE id = ?')
      .bind(new Date().toISOString(), id).run();
    await this.logAudit('tenant_deleted', 'tenant', id, {}, deletedBy, id, 'WARNING');
  }
}