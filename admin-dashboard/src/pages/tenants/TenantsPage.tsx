import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useToast } from '../../components/Toast';
import {
  Building2,
  Plus,
  Search,
  X,
  Edit,
  Users,
  Settings as SettingsIcon,
  FileText,
  History,
  Power,
  Trash2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Save,
  UserPlus,
  Eye,
} from 'lucide-react';

const statusLabels: Record<string, string> = {
  ACTIVE: 'Ativa',
  INACTIVE: 'Inativa',
  SUSPENDED: 'Suspensa',
  PENDING_SETUP: 'Configuração Pendente',
};

const statusColors: Record<string, string> = {
  ACTIVE: 'badge badge-success',
  INACTIVE: 'badge badge-gray',
  SUSPENDED: 'badge badge-danger',
  PENDING_SETUP: 'badge badge-warning',
};

const planLabels: Record<string, string> = {
  TRIAL: 'Trial',
  STANDARD: 'Standard',
  PRO: 'Pro',
  ENTERPRISE: 'Enterprise',
};

const taxRegimeOptions = [
  { value: '1', label: '1 - Simples Nacional' },
  { value: '2', label: '2 - Simples Nacional (excesso)' },
  { value: '3', label: '3 - Regime Normal' },
  { value: '4', label: '4 - MEI' },
];

const tenantRoles = ['OWNER', 'ADMIN', 'MANAGER', 'CASHIER', 'VIEWER'] as const;
const tenantRoleLabels: Record<string, string> = {
  OWNER: 'Proprietário',
  ADMIN: 'Administrador',
  MANAGER: 'Gerente',
  CASHIER: 'Caixa',
  VIEWER: 'Visualizador',
};

const emptyTenantForm = {
  slug: '',
  corporate_name: '',
  fantasy_name: '',
  cnpj: '',
  ie: '',
  im: '',
  tax_regime: '1',
  address: '',
  city: '',
  state: '',
  postal_code: '',
  phone: '',
  email: '',
  plan: 'TRIAL',
  trial_days: 14,
  max_users: 10,
  max_products: 5000,
  max_registers: 5,
  fiscal_environment: '2',
  pix_key: '',
  pix_key_type: 'CNPJ',
  admin_name: '',
  admin_email: '',
  admin_password: '',
};

const onlyDigits = (value: string) => String(value ?? '').replace(/\D/g, '');

const formatCnpj = (value: string) => {
  const digits = onlyDigits(value);
  if (digits.length !== 14) return value || '—';
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`;
};

const formatDate = (value?: string | null) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString('pt-BR');
};

const formatDateTime = (value?: string | null) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('pt-BR');
};

const formatMoney = (cents?: number | null) =>
  `R$ ${((Number(cents) || 0) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`;

export function TenantsPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState<any>({ ...emptyTenantForm });
  const [createErrors, setCreateErrors] = useState<Record<string, string>>({});
  const [detailTenantId, setDetailTenantId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['tenants', search, statusFilter, page],
    queryFn: () =>
      api.get('/tenants', {
        params: {
          search: search || undefined,
          status: statusFilter || undefined,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        },
      }),
  });

  const createMutation = useMutation({
    mutationFn: (payload: any) => api.post('/tenants', payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tenants'] });
      setShowCreate(false);
      setCreateForm({ ...emptyTenantForm });
      setCreateErrors({});
      toast({ title: 'Sucesso', message: 'Loja criada com sucesso', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao criar loja', type: 'error' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/tenants/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tenants'] });
      toast({ title: 'Sucesso', message: 'Loja desativada', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao desativar loja', type: 'error' }),
  });

  const activateMutation = useMutation({
    mutationFn: (id: string) => api.patch(`/tenants/${id}`, { status: 'ACTIVE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tenants'] });
      toast({ title: 'Sucesso', message: 'Loja ativada', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao ativar loja', type: 'error' }),
  });

  const validateCreate = () => {
    const errs: Record<string, string> = {};
    if (!createForm.slug.trim()) errs.slug = 'Slug é obrigatório';
    else if (!/^[a-z0-9][a-z0-9-]*$/.test(createForm.slug.trim()))
      errs.slug = 'Use apenas letras minúsculas, números e hífen';
    if (!createForm.corporate_name.trim()) errs.corporate_name = 'Razão social é obrigatória';
    if (!createForm.fantasy_name.trim()) errs.fantasy_name = 'Nome fantasia é obrigatório';
    if (onlyDigits(createForm.cnpj).length !== 14) errs.cnpj = 'CNPJ deve ter 14 dígitos';
    if (!createForm.tax_regime) errs.tax_regime = 'Regime tributário é obrigatório';
    if (!createForm.address.trim()) errs.address = 'Endereço é obrigatório';
    if (!createForm.city.trim()) errs.city = 'Cidade é obrigatória';
    if (!createForm.state.trim()) errs.state = 'UF é obrigatória';
    if (!createForm.admin_name.trim()) errs.admin_name = 'Nome do admin é obrigatório';
    if (!createForm.admin_email.trim()) errs.admin_email = 'E-mail do admin é obrigatório';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(createForm.admin_email.trim()))
      errs.admin_email = 'E-mail inválido';
    if (!createForm.admin_password) errs.admin_password = 'Senha do admin é obrigatória';
    else if (createForm.admin_password.length < 6)
      errs.admin_password = 'Senha deve ter pelo menos 6 caracteres';
    setCreateErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateCreate()) return;
    const payload = {
      ...createForm,
      slug: createForm.slug.trim(),
      corporate_name: createForm.corporate_name.trim(),
      fantasy_name: createForm.fantasy_name.trim(),
      cnpj: onlyDigits(createForm.cnpj),
      state: createForm.state.trim().toUpperCase(),
      tax_regime: String(createForm.tax_regime),
      fiscal_environment: String(createForm.fiscal_environment),
      trial_days: Number(createForm.trial_days) || 14,
      max_users: Number(createForm.max_users) || 10,
      max_products: Number(createForm.max_products) || 5000,
      max_registers: Number(createForm.max_registers) || 5,
      pix_key: createForm.pix_key || undefined,
      pix_key_type: createForm.pix_key_type || undefined,
    };
    await createMutation.mutateAsync(payload).catch(() => undefined);
  };

  const handleDeactivate = (tenant: any) => {
    if (!window.confirm(`Desativar a loja "${tenant.fantasy_name}"? O acesso será bloqueado.`)) return;
    deleteMutation.mutate(tenant.id);
  };

  const handleActivate = (tenant: any) => {
    activateMutation.mutate(tenant.id);
  };

  const tenants = data?.data?.results ?? [];
  const total = Number(data?.data?.total ?? tenants.length);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Building2 className="w-7 h-7 text-primary-600" /> Lojas (Tenants)
          </h1>
          <p className="text-gray-500 mt-1">
            Gerencie as lojas cadastradas na plataforma, planos, usuários e configurações
          </p>
        </div>
        <button onClick={() => { setCreateErrors({}); setCreateForm({ ...emptyTenantForm }); setShowCreate(true); }} className="btn-primary">
          <Plus className="w-4 h-4" /> Nova Loja
        </button>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2 relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
              <input
                type="text"
                placeholder="Buscar por nome, razão social, CNPJ ou slug..."
                className="input pl-10"
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              />
            </div>
            <select
              className="input"
              value={statusFilter}
              onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            >
              <option value="">Todos os status</option>
              {Object.entries(statusLabels).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="card-body p-0">
          {isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
            </div>
          ) : tenants.length === 0 ? (
            <div className="p-12 text-center">
              <Building2 className="w-12 h-12 text-gray-300 mx-auto mb-2" />
              <p className="text-gray-500">Nenhuma loja encontrada</p>
            </div>
          ) : (
            <>
              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Loja</th>
                      <th>CNPJ</th>
                      <th>Plano</th>
                      <th>Status</th>
                      <th>Cidade / UF</th>
                      <th>Criada em</th>
                      <th className="w-28">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tenants.map((tenant: any) => (
                      <tr key={tenant.id}>
                        <td>
                          <p className="font-medium text-gray-900">{tenant.fantasy_name}</p>
                          <p className="text-xs text-gray-500">{tenant.corporate_name}</p>
                          <p className="text-xs text-gray-400">slug: {tenant.slug}</p>
                        </td>
                        <td className="whitespace-nowrap">{formatCnpj(tenant.cnpj)}</td>
                        <td>
                          <span className="badge badge-info">{planLabels[tenant.plan] || tenant.plan}</span>
                        </td>
                        <td>
                          <span className={statusColors[tenant.status] || 'badge badge-gray'}>
                            {statusLabels[tenant.status] || tenant.status}
                          </span>
                        </td>
                        <td>{[tenant.city, tenant.state].filter(Boolean).join(' / ') || '—'}</td>
                        <td className="whitespace-nowrap">{formatDate(tenant.created_at)}</td>
                        <td>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => setDetailTenantId(tenant.id)}
                              className="p-1.5 rounded hover:bg-gray-100 text-primary-600"
                              title="Ver detalhes"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => setDetailTenantId(tenant.id)}
                              className="p-1.5 rounded hover:bg-gray-100 text-gray-600"
                              title="Editar"
                            >
                              <Edit className="w-4 h-4" />
                            </button>
                            {tenant.status === 'ACTIVE' ? (
                              <button
                                onClick={() => handleDeactivate(tenant)}
                                className="p-1.5 rounded hover:bg-gray-100 text-red-600"
                                title="Desativar"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            ) : (
                              <button
                                onClick={() => handleActivate(tenant)}
                                className="p-1.5 rounded hover:bg-gray-100 text-green-600"
                                title="Ativar"
                              >
                                <Power className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between">
                  <p className="text-sm text-gray-500">Página {page} de {totalPages} ({total} lojas)</p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      disabled={page === 1}
                      className="p-2 rounded hover:bg-gray-100 disabled:opacity-50"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      disabled={page === totalPages}
                      className="p-2 rounded hover:bg-gray-100 disabled:opacity-50"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white z-10">
              <h2 className="text-xl font-semibold text-gray-900">Nova Loja</h2>
              <button onClick={() => setShowCreate(false)} className="p-2 rounded hover:bg-gray-100">
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="p-6 space-y-6">
              <div>
                <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide mb-3">Dados da empresa</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="sm:col-span-1">
                    <label className="label">Slug *</label>
                    <input
                      className={`input ${createErrors.slug ? 'border-danger-500' : ''}`}
                      value={createForm.slug}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, slug: e.target.value.toLowerCase() }))}
                      placeholder="minha-loja"
                    />
                    {createErrors.slug && <p className="mt-1 text-sm text-danger-600">{createErrors.slug}</p>}
                  </div>
                  <div className="sm:col-span-2">
                    <label className="label">CNPJ *</label>
                    <input
                      className={`input ${createErrors.cnpj ? 'border-danger-500' : ''}`}
                      value={createForm.cnpj}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, cnpj: e.target.value }))}
                      placeholder="00.000.000/0000-00"
                    />
                    {createErrors.cnpj && <p className="mt-1 text-sm text-danger-600">{createErrors.cnpj}</p>}
                  </div>
                  <div className="sm:col-span-2">
                    <label className="label">Razão social *</label>
                    <input
                      className={`input ${createErrors.corporate_name ? 'border-danger-500' : ''}`}
                      value={createForm.corporate_name}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, corporate_name: e.target.value }))}
                    />
                    {createErrors.corporate_name && <p className="mt-1 text-sm text-danger-600">{createErrors.corporate_name}</p>}
                  </div>
                  <div>
                    <label className="label">Nome fantasia *</label>
                    <input
                      className={`input ${createErrors.fantasy_name ? 'border-danger-500' : ''}`}
                      value={createForm.fantasy_name}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, fantasy_name: e.target.value }))}
                    />
                    {createErrors.fantasy_name && <p className="mt-1 text-sm text-danger-600">{createErrors.fantasy_name}</p>}
                  </div>
                  <div>
                    <label className="label">Regime tributário *</label>
                    <select
                      className="input"
                      value={createForm.tax_regime}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, tax_regime: e.target.value }))}
                    >
                      {taxRegimeOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="label">IE</label>
                    <input
                      className="input"
                      value={createForm.ie}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, ie: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="label">IM</label>
                    <input
                      className="input"
                      value={createForm.im}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, im: e.target.value }))}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="label">Endereço *</label>
                    <input
                      className={`input ${createErrors.address ? 'border-danger-500' : ''}`}
                      value={createForm.address}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, address: e.target.value }))}
                    />
                    {createErrors.address && <p className="mt-1 text-sm text-danger-600">{createErrors.address}</p>}
                  </div>
                  <div>
                    <label className="label">Cidade *</label>
                    <input
                      className={`input ${createErrors.city ? 'border-danger-500' : ''}`}
                      value={createForm.city}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, city: e.target.value }))}
                    />
                    {createErrors.city && <p className="mt-1 text-sm text-danger-600">{createErrors.city}</p>}
                  </div>
                  <div>
                    <label className="label">UF *</label>
                    <input
                      className={`input ${createErrors.state ? 'border-danger-500' : ''}`}
                      value={createForm.state}
                      maxLength={2}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, state: e.target.value.toUpperCase() }))}
                    />
                    {createErrors.state && <p className="mt-1 text-sm text-danger-600">{createErrors.state}</p>}
                  </div>
                  <div>
                    <label className="label">CEP</label>
                    <input
                      className="input"
                      value={createForm.postal_code}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, postal_code: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="label">Telefone</label>
                    <input
                      className="input"
                      value={createForm.phone}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, phone: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="label">E-mail</label>
                    <input
                      type="email"
                      className="input"
                      value={createForm.email}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, email: e.target.value }))}
                    />
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide mb-3">Plano e limites</h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                  <div>
                    <label className="label">Plano</label>
                    <select
                      className="input"
                      value={createForm.plan}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, plan: e.target.value }))}
                    >
                      {Object.entries(planLabels).map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="label">Dias de trial</label>
                    <input
                      type="number"
                      className="input"
                      value={createForm.trial_days}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, trial_days: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="label">Máx. usuários</label>
                    <input
                      type="number"
                      className="input"
                      value={createForm.max_users}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, max_users: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="label">Máx. produtos</label>
                    <input
                      type="number"
                      className="input"
                      value={createForm.max_products}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, max_products: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="label">Máx. caixas</label>
                    <input
                      type="number"
                      className="input"
                      value={createForm.max_registers}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, max_registers: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="label">Ambiente fiscal</label>
                    <select
                      className="input"
                      value={createForm.fiscal_environment}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, fiscal_environment: e.target.value }))}
                    >
                      <option value="2">Homologação</option>
                      <option value="1">Produção</option>
                    </select>
                  </div>
                  <div>
                    <label className="label">Chave PIX</label>
                    <input
                      className="input"
                      value={createForm.pix_key}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, pix_key: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="label">Tipo chave PIX</label>
                    <select
                      className="input"
                      value={createForm.pix_key_type}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, pix_key_type: e.target.value }))}
                    >
                      <option value="CNPJ">CNPJ</option>
                      <option value="CPF">CPF</option>
                      <option value="EMAIL">E-mail</option>
                      <option value="PHONE">Telefone</option>
                      <option value="RANDOM">Aleatória</option>
                    </select>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-gray-700 uppercase tracking-wide mb-3">Usuário administrador</h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="label">Nome *</label>
                    <input
                      className={`input ${createErrors.admin_name ? 'border-danger-500' : ''}`}
                      value={createForm.admin_name}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, admin_name: e.target.value }))}
                    />
                    {createErrors.admin_name && <p className="mt-1 text-sm text-danger-600">{createErrors.admin_name}</p>}
                  </div>
                  <div>
                    <label className="label">E-mail *</label>
                    <input
                      type="email"
                      className={`input ${createErrors.admin_email ? 'border-danger-500' : ''}`}
                      value={createForm.admin_email}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, admin_email: e.target.value }))}
                    />
                    {createErrors.admin_email && <p className="mt-1 text-sm text-danger-600">{createErrors.admin_email}</p>}
                  </div>
                  <div>
                    <label className="label">Senha *</label>
                    <input
                      type="password"
                      className={`input ${createErrors.admin_password ? 'border-danger-500' : ''}`}
                      value={createForm.admin_password}
                      onChange={(e) => setCreateForm((p: any) => ({ ...p, admin_password: e.target.value }))}
                      placeholder="Mínimo 6 caracteres"
                    />
                    {createErrors.admin_password && <p className="mt-1 text-sm text-danger-600">{createErrors.admin_password}</p>}
                  </div>
                </div>
                <p className="mt-2 text-xs text-gray-500">
                  O admin deverá trocar a senha no primeiro acesso.
                </p>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t">
                <button type="button" onClick={() => setShowCreate(false)} className="btn-secondary">Cancelar</button>
                <button type="submit" className="btn-primary" disabled={createMutation.isPending}>
                  {createMutation.isPending ? 'Criando...' : 'Criar Loja'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {detailTenantId && (
        <TenantDetailDrawer tenantId={detailTenantId} onClose={() => setDetailTenantId(null)} />
      )}
    </div>
  );
}

type DrawerTab = 'dados' | 'usuarios' | 'config' | 'financeiro' | 'auditoria';

function TenantDetailDrawer({ tenantId, onClose }: { tenantId: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [tab, setTab] = useState<DrawerTab>('dados');

  // ---- Dados ----
  const tenantQuery = useQuery({
    queryKey: ['tenant', tenantId],
    queryFn: () => api.get(`/tenants/${tenantId}`),
  });
  const tenant = tenantQuery.data?.data;
  const [dados, setDados] = useState<any>(null);

  useEffect(() => {
    if (tenant) {
      setDados({
        slug: tenant.slug ?? '',
        corporate_name: tenant.corporate_name ?? '',
        fantasy_name: tenant.fantasy_name ?? '',
        status: tenant.status ?? 'PENDING_SETUP',
        plan: tenant.plan ?? 'TRIAL',
        tax_regime: String(tenant.tax_regime ?? '1'),
        ie: tenant.ie ?? '',
        im: tenant.im ?? '',
        address: tenant.address ?? '',
        city: tenant.city ?? '',
        state: tenant.state ?? '',
        postal_code: tenant.postal_code ?? '',
        phone: tenant.phone ?? '',
        email: tenant.email ?? '',
        fiscal_environment: String(tenant.fiscal_environment ?? '2'),
        pix_key: tenant.pix_key ?? '',
        pix_key_type: tenant.pix_key_type ?? 'CNPJ',
        max_users: tenant.max_users ?? 10,
        max_products: tenant.max_products ?? 5000,
        max_registers: tenant.max_registers ?? 5,
        acbr_host: tenant.acbr_host ?? '',
        acbr_port: tenant.acbr_port ?? 3434,
      });
    }
  }, [tenant]);

  const saveTenantMutation = useMutation({
    mutationFn: (payload: any) => api.patch(`/tenants/${tenantId}`, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tenants'] });
      queryClient.invalidateQueries({ queryKey: ['tenant', tenantId] });
      toast({ title: 'Sucesso', message: 'Loja atualizada', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao atualizar loja', type: 'error' }),
  });

  const handleSaveTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dados) return;
    if (!dados.corporate_name?.trim() || !dados.fantasy_name?.trim()) {
      toast({ title: 'Erro', message: 'Razão social e nome fantasia são obrigatórios', type: 'error' });
      return;
    }
    if (!dados.address?.trim() || !dados.city?.trim() || !dados.state?.trim()) {
      toast({ title: 'Erro', message: 'Endereço, cidade e UF são obrigatórios', type: 'error' });
      return;
    }
    saveTenantMutation.mutate({
      ...dados,
      tax_regime: String(dados.tax_regime),
      fiscal_environment: String(dados.fiscal_environment),
      max_users: Number(dados.max_users) || 10,
      max_products: Number(dados.max_products) || 5000,
      max_registers: Number(dados.max_registers) || 5,
      acbr_port: Number(dados.acbr_port) || 3434,
      ie: dados.ie || null,
      im: dados.im || null,
      postal_code: dados.postal_code || null,
      phone: dados.phone || null,
      email: dados.email || null,
      pix_key: dados.pix_key || null,
      pix_key_type: dados.pix_key_type || null,
      acbr_host: dados.acbr_host || null,
    });
  };

  // ---- Usuários ----
  const usersQuery = useQuery({
    queryKey: ['tenant-users', tenantId],
    queryFn: () => api.get(`/tenants/${tenantId}/users`),
    enabled: tab === 'usuarios',
  });
  const globalUsersQuery = useQuery({
    queryKey: ['global-users'],
    queryFn: () => api.get('/tenants/global-users'),
    enabled: tab === 'usuarios',
  });
  const [assignForm, setAssignForm] = useState({ global_user_id: '', tenant_role: 'MANAGER', is_default: false });

  const assignMutation = useMutation({
    mutationFn: (payload: any) => api.post(`/tenants/${tenantId}/users`, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tenant-users', tenantId] });
      setAssignForm({ global_user_id: '', tenant_role: 'MANAGER', is_default: false });
      toast({ title: 'Sucesso', message: 'Usuário atribuído à loja', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao atribuir usuário', type: 'error' }),
  });

  const removeUserMutation = useMutation({
    mutationFn: (globalUserId: string) => api.delete(`/tenants/${tenantId}/users/${globalUserId}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tenant-users', tenantId] });
      toast({ title: 'Sucesso', message: 'Usuário removido da loja', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao remover usuário', type: 'error' }),
  });

  const handleAssign = () => {
    if (!assignForm.global_user_id) {
      toast({ title: 'Erro', message: 'Selecione um usuário global', type: 'error' });
      return;
    }
    assignMutation.mutate({ ...assignForm, is_default: Boolean(assignForm.is_default) });
  };

  // ---- Configurações ----
  const settingsQuery = useQuery({
    queryKey: ['tenant-settings', tenantId],
    queryFn: () => api.get(`/tenants/${tenantId}/settings`),
    enabled: tab === 'config',
  });
  const [settingDrafts, setSettingDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (settingsQuery.data?.data) {
      const drafts: Record<string, string> = {};
      for (const [key, value] of Object.entries(settingsQuery.data.data)) {
        drafts[key] = JSON.stringify(value, null, 2);
      }
      setSettingDrafts(drafts);
    }
  }, [settingsQuery.data]);

  const saveSettingMutation = useMutation({
    mutationFn: ({ key, value }: { key: string; value: any }) =>
      api.patch(`/tenants/${tenantId}/settings/${encodeURIComponent(key)}`, { value }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['tenant-settings', tenantId] });
      toast({ title: 'Sucesso', message: 'Configuração salva', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao salvar configuração', type: 'error' }),
  });

  const handleSaveSetting = (key: string) => {
    try {
      const parsed = JSON.parse(settingDrafts[key]);
      saveSettingMutation.mutate({ key, value: parsed });
    } catch {
      toast({ title: 'Erro', message: `JSON inválido em "${key}"`, type: 'error' });
    }
  };

  // ---- Financeiro ----
  const subscriptionsQuery = useQuery({
    queryKey: ['tenant-subscriptions', tenantId],
    queryFn: () => api.get(`/tenants/${tenantId}/subscriptions`),
    enabled: tab === 'financeiro',
  });
  const invoicesQuery = useQuery({
    queryKey: ['tenant-invoices', tenantId],
    queryFn: () => api.get(`/tenants/${tenantId}/invoices`),
    enabled: tab === 'financeiro',
  });

  // ---- Auditoria ----
  const auditQuery = useQuery({
    queryKey: ['tenant-audit', tenantId],
    queryFn: () => api.get(`/tenants/${tenantId}/audit`, { params: { limit: 50, offset: 0 } }),
    enabled: tab === 'auditoria',
  });

  const tabs: Array<{ id: DrawerTab; label: string; icon: any }> = [
    { id: 'dados', label: 'Dados', icon: Edit },
    { id: 'usuarios', label: 'Usuários', icon: Users },
    { id: 'config', label: 'Configurações', icon: SettingsIcon },
    { id: 'financeiro', label: 'Financeiro', icon: CreditCard },
    { id: 'auditoria', label: 'Auditoria', icon: History },
  ];

  const assignments = usersQuery.data?.data?.results ?? [];
  const globalUsers = globalUsersQuery.data?.data?.results ?? [];
  const settings = settingsQuery.data?.data ?? {};
  const subscriptions = subscriptionsQuery.data?.data?.results ?? [];
  const invoices = invoicesQuery.data?.data?.results ?? [];
  const auditLogs = auditQuery.data?.data?.results ?? [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <div className="relative bg-white w-full max-w-3xl h-full shadow-2xl flex flex-col">
        <div className="p-5 border-b border-gray-200 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
              <Building2 className="w-5 h-5 text-primary-600" />
              {tenant?.fantasy_name || 'Detalhes da loja'}
            </h2>
            {tenant && (
              <p className="text-sm text-gray-500 mt-1">
                {tenant.corporate_name} · {formatCnpj(tenant.cnpj)} ·{' '}
                <span className={statusColors[tenant.status] || 'badge badge-gray'}>
                  {statusLabels[tenant.status] || tenant.status}
                </span>
              </p>
            )}
          </div>
          <button onClick={onClose} className="p-2 rounded hover:bg-gray-100 flex-shrink-0">
            <X className="w-5 h-5 text-gray-500" />
          </button>
        </div>

        <div className="px-5 border-b border-gray-200 flex gap-1 overflow-x-auto">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 px-3 py-3 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
                tab === t.id
                  ? 'border-primary-600 text-primary-700'
                  : 'border-transparent text-gray-500 hover:text-gray-800'
              }`}
            >
              <t.icon className="w-4 h-4" />
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {tenantQuery.isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
            </div>
          ) : (
            <>
              {tab === 'dados' && dados && (
                <form onSubmit={handleSaveTenant} className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="label">Razão social *</label>
                      <input
                        className="input"
                        value={dados.corporate_name}
                        onChange={(e) => setDados((p: any) => ({ ...p, corporate_name: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">Nome fantasia *</label>
                      <input
                        className="input"
                        value={dados.fantasy_name}
                        onChange={(e) => setDados((p: any) => ({ ...p, fantasy_name: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">Slug</label>
                      <input
                        className="input"
                        value={dados.slug}
                        onChange={(e) => setDados((p: any) => ({ ...p, slug: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">CNPJ</label>
                      <input className="input bg-gray-50" value={formatCnpj(tenant?.cnpj ?? '')} readOnly />
                    </div>
                    <div>
                      <label className="label">Status</label>
                      <select
                        className="input"
                        value={dados.status}
                        onChange={(e) => setDados((p: any) => ({ ...p, status: e.target.value }))}
                      >
                        {Object.entries(statusLabels).map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="label">Plano</label>
                      <select
                        className="input"
                        value={dados.plan}
                        onChange={(e) => setDados((p: any) => ({ ...p, plan: e.target.value }))}
                      >
                        {Object.entries(planLabels).map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="label">Regime tributário</label>
                      <select
                        className="input"
                        value={dados.tax_regime}
                        onChange={(e) => setDados((p: any) => ({ ...p, tax_regime: e.target.value }))}
                      >
                        {taxRegimeOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="label">Ambiente fiscal</label>
                      <select
                        className="input"
                        value={dados.fiscal_environment}
                        onChange={(e) => setDados((p: any) => ({ ...p, fiscal_environment: e.target.value }))}
                      >
                        <option value="2">Homologação</option>
                        <option value="1">Produção</option>
                      </select>
                    </div>
                    <div>
                      <label className="label">IE</label>
                      <input
                        className="input"
                        value={dados.ie}
                        onChange={(e) => setDados((p: any) => ({ ...p, ie: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">IM</label>
                      <input
                        className="input"
                        value={dados.im}
                        onChange={(e) => setDados((p: any) => ({ ...p, im: e.target.value }))}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="label">Endereço *</label>
                      <input
                        className="input"
                        value={dados.address}
                        onChange={(e) => setDados((p: any) => ({ ...p, address: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">Cidade *</label>
                      <input
                        className="input"
                        value={dados.city}
                        onChange={(e) => setDados((p: any) => ({ ...p, city: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">UF *</label>
                      <input
                        className="input"
                        maxLength={2}
                        value={dados.state}
                        onChange={(e) => setDados((p: any) => ({ ...p, state: e.target.value.toUpperCase() }))}
                      />
                    </div>
                    <div>
                      <label className="label">CEP</label>
                      <input
                        className="input"
                        value={dados.postal_code}
                        onChange={(e) => setDados((p: any) => ({ ...p, postal_code: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">Telefone</label>
                      <input
                        className="input"
                        value={dados.phone}
                        onChange={(e) => setDados((p: any) => ({ ...p, phone: e.target.value }))}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="label">E-mail</label>
                      <input
                        type="email"
                        className="input"
                        value={dados.email}
                        onChange={(e) => setDados((p: any) => ({ ...p, email: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">Chave PIX</label>
                      <input
                        className="input"
                        value={dados.pix_key}
                        onChange={(e) => setDados((p: any) => ({ ...p, pix_key: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">Tipo chave PIX</label>
                      <select
                        className="input"
                        value={dados.pix_key_type}
                        onChange={(e) => setDados((p: any) => ({ ...p, pix_key_type: e.target.value }))}
                      >
                        <option value="CNPJ">CNPJ</option>
                        <option value="CPF">CPF</option>
                        <option value="EMAIL">E-mail</option>
                        <option value="PHONE">Telefone</option>
                        <option value="RANDOM">Aleatória</option>
                      </select>
                    </div>
                    <div>
                      <label className="label">Máx. usuários</label>
                      <input
                        type="number"
                        className="input"
                        value={dados.max_users}
                        onChange={(e) => setDados((p: any) => ({ ...p, max_users: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">Máx. produtos</label>
                      <input
                        type="number"
                        className="input"
                        value={dados.max_products}
                        onChange={(e) => setDados((p: any) => ({ ...p, max_products: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">Máx. caixas</label>
                      <input
                        type="number"
                        className="input"
                        value={dados.max_registers}
                        onChange={(e) => setDados((p: any) => ({ ...p, max_registers: e.target.value }))}
                      />
                    </div>
                    <div>
                      <label className="label">Host ACBr</label>
                      <input
                        className="input"
                        value={dados.acbr_host}
                        onChange={(e) => setDados((p: any) => ({ ...p, acbr_host: e.target.value }))}
                        placeholder="localhost"
                      />
                    </div>
                    <div>
                      <label className="label">Porta ACBr</label>
                      <input
                        type="number"
                        className="input"
                        value={dados.acbr_port}
                        onChange={(e) => setDados((p: any) => ({ ...p, acbr_port: e.target.value }))}
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-3 pt-4 border-t sticky bottom-0 bg-white">
                    <button type="button" onClick={onClose} className="btn-secondary">Fechar</button>
                    <button type="submit" className="btn-primary" disabled={saveTenantMutation.isPending}>
                      <Save className="w-4 h-4" />
                      {saveTenantMutation.isPending ? 'Salvando...' : 'Salvar alterações'}
                    </button>
                  </div>
                </form>
              )}

              {tab === 'usuarios' && (
                <div className="space-y-5">
                  <div className="card">
                    <div className="card-header">
                      <h3 className="font-semibold text-gray-800 flex items-center gap-2">
                        <UserPlus className="w-4 h-4" /> Atribuir usuário global
                      </h3>
                    </div>
                    <div className="card-body space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="sm:col-span-2">
                          <label className="label">Usuário global</label>
                          <select
                            className="input"
                            value={assignForm.global_user_id}
                            onChange={(e) => setAssignForm((p) => ({ ...p, global_user_id: e.target.value }))}
                          >
                            <option value="">Selecione...</option>
                            {globalUsers.map((gu: any) => (
                              <option key={gu.id} value={gu.id}>
                                {gu.name} ({gu.email}) — {gu.role}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="label">Papel na loja</label>
                          <select
                            className="input"
                            value={assignForm.tenant_role}
                            onChange={(e) => setAssignForm((p) => ({ ...p, tenant_role: e.target.value }))}
                          >
                            {tenantRoles.map((role) => (
                              <option key={role} value={role}>{tenantRoleLabels[role]}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 text-sm text-gray-700">
                          <input
                            type="checkbox"
                            checked={assignForm.is_default}
                            onChange={(e) => setAssignForm((p) => ({ ...p, is_default: e.target.checked }))}
                          />
                          Loja padrão deste usuário
                        </label>
                        <button
                          onClick={handleAssign}
                          className="btn-primary"
                          disabled={assignMutation.isPending}
                        >
                          <UserPlus className="w-4 h-4" />
                          {assignMutation.isPending ? 'Atribuindo...' : 'Atribuir'}
                        </button>
                      </div>
                    </div>
                  </div>

                  <div>
                    <h3 className="font-semibold text-gray-800 mb-2 flex items-center gap-2">
                      <Users className="w-4 h-4" /> Usuários atribuídos
                    </h3>
                    {usersQuery.isLoading ? (
                      <div className="p-6 text-center">
                        <div className="animate-spin rounded-full h-6 w-6 border-4 border-primary-500 border-t-transparent mx-auto" />
                      </div>
                    ) : assignments.length === 0 ? (
                      <p className="text-sm text-gray-500 p-4 bg-gray-50 rounded-lg">
                        Nenhum usuário global atribuído a esta loja.
                      </p>
                    ) : (
                      <div className="table-container border border-gray-200 rounded-lg">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>Usuário</th>
                              <th>Papel global</th>
                              <th>Papel na loja</th>
                              <th>Padrão</th>
                              <th className="w-16">Ações</th>
                            </tr>
                          </thead>
                          <tbody>
                            {assignments.map((a: any) => (
                              <tr key={a.id}>
                                <td>
                                  <p className="font-medium">{a.name}</p>
                                  <p className="text-xs text-gray-500">{a.email}</p>
                                </td>
                                <td><span className="badge badge-gray">{a.global_role}</span></td>
                                <td><span className="badge badge-info">{tenantRoleLabels[a.tenant_role] || a.tenant_role}</span></td>
                                <td>{a.is_default ? <span className="badge badge-success">Sim</span> : <span className="badge badge-gray">Não</span>}</td>
                                <td>
                                  <button
                                    onClick={() => removeUserMutation.mutate(a.global_user_id)}
                                    className="p-1.5 rounded hover:bg-gray-100 text-red-600"
                                    title="Remover"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {tab === 'config' && (
                <div className="space-y-4">
                  {settingsQuery.isLoading ? (
                    <div className="p-8 text-center">
                      <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
                    </div>
                  ) : Object.keys(settings).length === 0 ? (
                    <p className="text-sm text-gray-500 p-4 bg-gray-50 rounded-lg">
                      Nenhuma configuração cadastrada para esta loja.
                    </p>
                  ) : (
                    Object.keys(settings).map((key) => (
                      <div key={key} className="border border-gray-200 rounded-lg overflow-hidden">
                        <div className="px-4 py-2 bg-gray-50 border-b border-gray-200 flex items-center justify-between">
                          <span className="font-semibold text-gray-700">{key}</span>
                          <button
                            onClick={() => handleSaveSetting(key)}
                            className="btn-secondary py-1 px-3 text-xs"
                            disabled={saveSettingMutation.isPending}
                          >
                            <Save className="w-3 h-3" /> Salvar
                          </button>
                        </div>
                        <textarea
                          className="w-full p-3 font-mono text-xs text-gray-800 focus:outline-none resize-y min-h-[120px]"
                          value={settingDrafts[key] ?? ''}
                          onChange={(e) => setSettingDrafts((p) => ({ ...p, [key]: e.target.value }))}
                          spellCheck={false}
                        />
                      </div>
                    ))
                  )}
                </div>
              )}

              {tab === 'financeiro' && (
                <div className="space-y-6">
                  <div>
                    <h3 className="font-semibold text-gray-800 mb-2 flex items-center gap-2">
                      <CreditCard className="w-4 h-4" /> Assinaturas
                    </h3>
                    {subscriptionsQuery.isLoading ? (
                      <div className="p-6 text-center">
                        <div className="animate-spin rounded-full h-6 w-6 border-4 border-primary-500 border-t-transparent mx-auto" />
                      </div>
                    ) : subscriptions.length === 0 ? (
                      <p className="text-sm text-gray-500 p-4 bg-gray-50 rounded-lg">Nenhuma assinatura registrada.</p>
                    ) : (
                      <div className="space-y-3">
                        {subscriptions.map((sub: any) => (
                          <div key={sub.id} className="border border-gray-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <p className="font-medium text-gray-900">
                                {planLabels[sub.plan] || sub.plan} · {formatMoney(sub.price_cents)}
                              </p>
                              <p className="text-xs text-gray-500">
                                Ciclo {sub.billing_cycle} · Período atual até {formatDate(sub.current_period_end)}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <span className="badge badge-info">{sub.status}</span>
                              {sub.trial_ends_at && (
                                <span className="text-xs text-gray-500">Trial até {formatDate(sub.trial_ends_at)}</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div>
                    <h3 className="font-semibold text-gray-800 mb-2 flex items-center gap-2">
                      <FileText className="w-4 h-4" /> Faturas
                    </h3>
                    {invoicesQuery.isLoading ? (
                      <div className="p-6 text-center">
                        <div className="animate-spin rounded-full h-6 w-6 border-4 border-primary-500 border-t-transparent mx-auto" />
                      </div>
                    ) : invoices.length === 0 ? (
                      <p className="text-sm text-gray-500 p-4 bg-gray-50 rounded-lg">Nenhuma fatura emitida.</p>
                    ) : (
                      <div className="table-container border border-gray-200 rounded-lg">
                        <table className="table">
                          <thead>
                            <tr>
                              <th>Referência</th>
                              <th>Valor</th>
                              <th>Status</th>
                              <th>Vencimento</th>
                            </tr>
                          </thead>
                          <tbody>
                            {invoices.map((inv: any) => (
                              <tr key={inv.id}>
                                <td>{inv.reference ?? inv.id}</td>
                                <td>{formatMoney(inv.amount_cents)}</td>
                                <td><span className="badge badge-info">{inv.status}</span></td>
                                <td>{formatDate(inv.due_date)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {tab === 'auditoria' && (
                <div>
                  {auditQuery.isLoading ? (
                    <div className="p-8 text-center">
                      <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
                    </div>
                  ) : auditLogs.length === 0 ? (
                    <p className="text-sm text-gray-500 p-4 bg-gray-50 rounded-lg">
                      Nenhum registro de auditoria para esta loja.
                    </p>
                  ) : (
                    <div className="table-container border border-gray-200 rounded-lg">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Data</th>
                            <th>Ação</th>
                            <th>Recurso</th>
                            <th>Severidade</th>
                            <th>Detalhes</th>
                          </tr>
                        </thead>
                        <tbody>
                          {auditLogs.map((log: any) => (
                            <tr key={log.id}>
                              <td className="whitespace-nowrap text-xs">{formatDateTime(log.timestamp)}</td>
                              <td className="font-medium">{log.action}</td>
                              <td>{log.resource_type}</td>
                              <td><span className="badge badge-gray">{log.severity}</span></td>
                              <td className="text-xs text-gray-500 max-w-xs truncate" title={String(log.details ?? '')}>
                                {String(log.details ?? '—')}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
