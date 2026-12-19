import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiHelpers, Supplier } from '../../lib/api';
import { Plus, Search, Edit, Trash2, X, Truck, ChevronLeft, ChevronRight, Filter, RefreshCw } from 'lucide-react';
import { format } from 'date-fns';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { useLazyQuery } from '../../hooks/useLazyQuery';

const emptyForm = {
  name: '',
  fantasy_name: '',
  document: '',
  email: '',
  phone: '',
  cellphone: '',
  address: '',
  postal_code: '',
  city: '',
  state: '',
  neighborhood: '',
  street_number: '',
  street_complement: '',
  reference_point: '',
};

type SupplierForm = typeof emptyForm;

const dateTime = (v?: string | null) => {
  if (!v) return '-';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '-' : format(d, 'dd/MM/yyyy HH:mm');
};

const formatDocument = (doc?: string) => {
  const digits = String(doc ?? '').replace(/\D/g, '');
  if (digits.length === 14) {
    return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  }
  if (digits.length === 11) {
    return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  }
  return doc || '-';
};

export function SuppliersPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const canManage = user?.role === 'ADMIN' || user?.role === 'MANAGER';

  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [showInactive, setShowInactive] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [form, setForm] = useState<SupplierForm>(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Lazy query
  const { data, isPending, isError, error, trigger, isIdle } = useLazyQuery(
    ['suppliers', search, page, pageSize, showInactive],
    () =>
      apiHelpers.listSuppliers({
        limit: pageSize,
        offset: (page - 1) * pageSize,
        search: search || undefined,
        include_inactive: showInactive ? '1' : undefined,
      })
  );



  const suppliers = data?.data?.results ?? [];
  const total = data?.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const createMutation = useMutation({
    mutationFn: (payload: SupplierForm) => apiHelpers.createSupplier(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      toast({ title: 'Sucesso', message: 'Fornecedor salvo com sucesso', type: 'success' });
      closeModal();
    },
    onError: (error: any) =>
      toast({ title: 'Erro', message: error?.response?.data?.error || 'Falha ao salvar fornecedor', type: 'error' }),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: SupplierForm }) =>
      apiHelpers.updateSupplier(id, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      toast({ title: 'Sucesso', message: 'Fornecedor atualizado', type: 'success' });
      closeModal();
    },
    onError: (error: any) =>
      toast({ title: 'Erro', message: error?.response?.data?.error || 'Falha ao atualizar fornecedor', type: 'error' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiHelpers.deleteSupplier(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });
      toast({ title: 'Sucesso', message: 'Fornecedor desativado', type: 'success' });
    },
    onError: (error: any) =>
      toast({ title: 'Erro', message: error?.response?.data?.error || 'Falha ao desativar fornecedor', type: 'error' }),
  });

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm);
    setErrors({});
    setShowModal(true);
  };

  const openEdit = (supplier: Supplier) => {
    setEditing(supplier);
    setForm({
      name: supplier.name ?? '',
      fantasy_name: supplier.fantasy_name ?? '',
      document: supplier.document ?? '',
      email: supplier.email ?? '',
      phone: supplier.phone ?? '',
      cellphone: supplier.cellphone ?? '',
      address: supplier.address ?? '',
      postal_code: supplier.postal_code ?? '',
      city: supplier.city ?? '',
      state: supplier.state ?? '',
      neighborhood: supplier.neighborhood ?? '',
      street_number: supplier.street_number ?? '',
      street_complement: supplier.street_complement ?? '',
      reference_point: supplier.reference_point ?? '',
    });
    setErrors({});
    setShowModal(true);
  };

  function closeModal() {
    setShowModal(false);
    setEditing(null);
    setForm(emptyForm);
    setErrors({});
  }

  const validate = () => {
    const next: Record<string, string> = {};
    if (!form.name.trim()) next.name = 'Nome é obrigatório';
    const doc = form.document.replace(/\D/g, '');
    if (!/^(\d{11}|\d{14})$/.test(doc)) next.document = 'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos)';
    if (form.email && form.email.length > 255) next.email = 'E-mail muito longo';
    if (form.phone && form.phone.length > 30) next.phone = 'Telefone muito longo';
    if (form.address && form.address.length > 2000) next.address = 'Endereço muito longo';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;
    const payload = { ...form, name: form.name.trim(), document: form.document.replace(/\D/g, '') };
    try {
      if (editing) {
        await updateMutation.mutateAsync({ id: editing.id, payload });
      } else {
        await createMutation.mutateAsync(payload);
      }
    } catch {
      // Toast já exibido pela mutation
    }
  };

  const handleDelete = (supplier: Supplier) => {
    if (confirm(`Desativar o fornecedor "${supplier.name}"?`)) {
      deleteMutation.mutate(supplier.id);
    }
  };

  const saving = createMutation.isPending || updateMutation.isPending;

  if (!canManage) {
    return (
      <div className="card max-w-lg mx-auto">
        <div className="card-body text-center py-10">
          <Truck className="w-10 h-10 text-gray-300 mx-auto mb-2" />
          <p className="text-gray-600">Acesso restrito a administradores e gerentes.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Truck className="w-7 h-7 text-primary-600" /> Fornecedores
          </h1>
          <p className="text-gray-500 mt-1">Cadastro e gestão de fornecedores</p>
        </div>
        <button onClick={openCreate} className="btn-primary self-start">
          <Plus className="w-4 h-4" /> Novo Fornecedor
        </button>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="flex flex-col sm:flex-row gap-4 sm:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
              <input
                type="text"
                placeholder="Buscar por nome, razão social, documento ou e-mail..."
                className="input pl-10"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
              />
            </div>
            <label className="flex items-center gap-2 text-sm text-gray-600 whitespace-nowrap">
              <input
                type="checkbox"
                checked={showInactive}
                onChange={(e) => {
                  setShowInactive(e.target.checked);
                  setPage(1);
                }}
              />
              Mostrar inativos
            </label>
            {(search || showInactive) && (
              <button
                onClick={() => {
                  setSearch('');
                  setShowInactive(false);
                  setPage(1);
                }}
                className="btn-secondary"
              >
                <Filter className="w-4 h-4" /> Limpar
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-body p-0">
          {isIdle ? (
            <div className="p-8 text-center">
              <Truck className="w-16 h-16 text-gray-300 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 mb-2">Dados não carregados</h3>
              <p className="text-gray-500 mb-4">Clique em "Carregar" para buscar os fornecedores.</p>
              <button
                onClick={() => trigger()}
                disabled={isPending}
                className="btn-primary inline-flex items-center gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${isPending ? 'animate-spin' : ''}`} />
                {isPending ? 'Carregando...' : 'Carregar fornecedores'}
              </button>
              {isError && (
                <p className="mt-4 text-sm text-danger-600">Erro: {error?.message || 'Falha ao carregar'}</p>
              )}
            </div>
          ) : isPending ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
              <p className="mt-2 text-gray-500">Carregando fornecedores...</p>
            </div>
          ) : suppliers.length === 0 ? (
            <div className="p-12 text-center">
              <Truck className="w-12 h-12 text-gray-300 mx-auto mb-2" />
              <p className="text-gray-500">Nenhum fornecedor encontrado</p>
              <button onClick={openCreate} className="btn-primary mt-4 inline-flex">
                <Plus className="w-4 h-4" /> Cadastrar fornecedor
              </button>
            </div>
          ) : (
            <>
              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Nome</th>
                      <th>Documento</th>
                      <th>Contato</th>
                      <th>Cidade/UF</th>
                      <th>Status</th>
                      <th>Atualizado</th>
                      <th className="w-24">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {suppliers.map((supplier) => (
                      <tr key={supplier.id}>
                        <td>
                          <p className="font-medium text-gray-900">{supplier.name}</p>
                          {supplier.fantasy_name && (
                            <p className="text-xs text-gray-500">{supplier.fantasy_name}</p>
                          )}
                        </td>
                        <td className="font-mono text-sm">{formatDocument(supplier.document)}</td>
                        <td>
                          {supplier.email && <p className="text-sm">{supplier.email}</p>}
                          {(supplier.phone || supplier.cellphone) && (
                            <p className="text-xs text-gray-500">{supplier.cellphone || supplier.phone}</p>
                          )}
                          {!supplier.email && !supplier.phone && !supplier.cellphone && (
                            <span className="text-gray-400">-</span>
                          )}
                        </td>
                        <td>
                          {supplier.city || supplier.state
                            ? `${supplier.city || ''}${supplier.city && supplier.state ? '/' : ''}${supplier.state || ''}`
                            : '-'}
                        </td>
                        <td>
                          <span className={supplier.is_active ? 'badge badge-success' : 'badge badge-gray'}>
                            {supplier.is_active ? 'Ativo' : 'Inativo'}
                          </span>
                        </td>
                        <td className="text-sm text-gray-500">{dateTime(supplier.updated_at)}</td>
                        <td>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => openEdit(supplier)}
                              className="p-1.5 rounded hover:bg-gray-100 text-gray-600"
                              title="Editar"
                            >
                              <Edit className="w-4 h-4" />
                            </button>
                            {supplier.is_active ? (
                              <button
                                onClick={() => handleDelete(supplier)}
                                className="p-1.5 rounded hover:bg-gray-100 text-danger-600"
                                title="Desativar"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between">
                  <p className="text-sm text-gray-500">
                    Página {page} de {totalPages} — {total} fornecedor(es)
                  </p>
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

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white z-10">
              <h2 className="text-xl font-semibold text-gray-900">
                {editing ? 'Editar Fornecedor' : 'Novo Fornecedor'}
              </h2>
              <button onClick={closeModal} className="p-2 rounded hover:bg-gray-100">
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="md:col-span-2">
                  <label className="label">Razão Social / Nome *</label>
                  <input
                    className={`input ${errors.name ? 'border-danger-500' : ''}`}
                    value={form.name}
                    onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                    maxLength={200}
                    required
                  />
                  {errors.name && <p className="mt-1 text-sm text-danger-600">{errors.name}</p>}
                </div>
                <div>
                  <label className="label">Nome Fantasia</label>
                  <input
                    className="input"
                    value={form.fantasy_name}
                    onChange={(e) => setForm((p) => ({ ...p, fantasy_name: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="label">CPF/CNPJ *</label>
                  <input
                    className={`input ${errors.document ? 'border-danger-500' : ''}`}
                    placeholder="Somente números (11 ou 14 dígitos)"
                    value={form.document}
                    onChange={(e) => setForm((p) => ({ ...p, document: e.target.value }))}
                    required
                  />
                  {errors.document && <p className="mt-1 text-sm text-danger-600">{errors.document}</p>}
                </div>
                <div>
                  <label className="label">E-mail</label>
                  <input
                    type="email"
                    className={`input ${errors.email ? 'border-danger-500' : ''}`}
                    value={form.email}
                    onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
                    maxLength={255}
                  />
                </div>
                <div>
                  <label className="label">Telefone</label>
                  <input
                    className={`input ${errors.phone ? 'border-danger-500' : ''}`}
                    value={form.phone}
                    onChange={(e) => setForm((p) => ({ ...p, phone: e.target.value }))}
                    maxLength={30}
                  />
                </div>
                <div>
                  <label className="label">Celular</label>
                  <input
                    className="input"
                    value={form.cellphone}
                    onChange={(e) => setForm((p) => ({ ...p, cellphone: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="label">CEP</label>
                  <input
                    className="input"
                    value={form.postal_code}
                    onChange={(e) => setForm((p) => ({ ...p, postal_code: e.target.value }))}
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="label">Endereço</label>
                  <input
                    className={`input ${errors.address ? 'border-danger-500' : ''}`}
                    value={form.address}
                    onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))}
                    maxLength={2000}
                  />
                </div>
                <div>
                  <label className="label">Logradouro / Número</label>
                  <div className="flex gap-2">
                    <input
                      className="input flex-1"
                      placeholder="Rua..."
                      value={form.street_complement}
                      onChange={(e) => setForm((p) => ({ ...p, street_complement: e.target.value }))}
                    />
                    <input
                      className="input w-24"
                      placeholder="Nº"
                      value={form.street_number}
                      onChange={(e) => setForm((p) => ({ ...p, street_number: e.target.value }))}
                    />
                  </div>
                </div>
                <div>
                  <label className="label">Bairro</label>
                  <input
                    className="input"
                    value={form.neighborhood}
                    onChange={(e) => setForm((p) => ({ ...p, neighborhood: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="label">Cidade</label>
                  <input
                    className="input"
                    value={form.city}
                    onChange={(e) => setForm((p) => ({ ...p, city: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="label">UF</label>
                  <input
                    className="input"
                    maxLength={2}
                    placeholder="SP"
                    value={form.state}
                    onChange={(e) => setForm((p) => ({ ...p, state: e.target.value.toUpperCase() }))}
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="label">Ponto de Referência</label>
                  <input
                    className="input"
                    value={form.reference_point}
                    onChange={(e) => setForm((p) => ({ ...p, reference_point: e.target.value }))}
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t">
                <button type="button" onClick={closeModal} className="btn-secondary" disabled={saving}>
                  Cancelar
                </button>
                <button type="submit" className="btn-primary" disabled={saving}>
                  {saving ? 'Salvando...' : editing ? 'Atualizar' : 'Salvar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
