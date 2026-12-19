import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, apiHelpers } from '../../lib/api';
import { Plus, Search, Edit, User, X, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { useToast } from '../../components/Toast';
import { useLazyQuery } from '../../hooks/useLazyQuery';

const initialFormData = {
  name: '', document: '', email: '', phone: '', address: '',
  credit_limit: 0
};

export function CustomersPage() {
  const { toast } = useToast();

  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [showModal, setShowModal] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<any>(null);
  const [formData, setFormData] = useState(initialFormData);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // Lazy query
  const { data, isPending, isError, error, trigger, isIdle } = useLazyQuery(
    ['customers', search, page, pageSize],
    () => apiHelpers.listCustomers({ search: search || undefined, limit: pageSize, offset: (page - 1) * pageSize })
  );

  const createMutation = useMutation({
    mutationFn: (data: any) => api.post('/customers', data),
    onSuccess: async () => { await trigger(); closeModal(); toast({ title: 'Sucesso', message: 'Cliente criado', type: 'success' }); },
    onError: (error: any) => toast({ title: 'Erro', message: error.response?.data?.error || 'Falha ao criar', type: 'error' })
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.patch(`/customers/${id}`, data),
    onSuccess: async () => { await trigger(); closeModal(); toast({ title: 'Sucesso', message: 'Cliente atualizado', type: 'success' }); },
    onError: (error: any) => toast({ title: 'Erro', message: error.response?.data?.error || 'Falha ao atualizar', type: 'error' })
  });

  const handleOpenCreate = () => { setEditingCustomer(null); setFormData(initialFormData); setFormErrors({}); setShowModal(true); };
  const handleOpenEdit = (customer: any) => { setEditingCustomer(customer); setFormData({ ...customer }); setFormErrors({}); setShowModal(true); };
  const closeModal = () => { setShowModal(false); setEditingCustomer(null); setFormData(initialFormData); setFormErrors({}); };

  const validateForm = () => {
    const errors: Record<string, string> = {};
    if (!formData.name.trim()) errors.name = 'Nome é obrigatório';
    if (formData.document) {
      const digits = formData.document.replace(/\D/g, '');
      if (digits.length !== 11 && digits.length !== 14) errors.document = 'CPF (11 dígitos) ou CNPJ (14 dígitos) inválido';
    }
    if (formData.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) errors.email = 'E-mail inválido';
    if (formData.credit_limit < 0) errors.credit_limit = 'Limite deve ser positivo';
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm()) return;
    setSubmitting(true);
    try {
      if (editingCustomer) await updateMutation.mutateAsync({ id: editingCustomer.id, data: formData });
      else await createMutation.mutateAsync(formData);
    } finally { setSubmitting(false); }
  };

  const totalPages = Math.ceil((data?.data?.total ?? data?.data?.results?.length ?? 0) / pageSize);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2"><User className="w-7 h-7 text-primary-600" /> Clientes</h1>
          <p className="text-gray-500 mt-1">Cadastro e gestão de clientes</p>
        </div>
        <button onClick={handleOpenCreate} className="btn-primary"><Plus className="w-4 h-4" /> Novo Cliente</button>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="flex flex-col sm:flex-row gap-4 mb-4">
            <div className="relative flex-1"><Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
              <input type="text" placeholder="Buscar por nome, CPF/CNPJ ou e-mail..." className="input pl-10" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} />
            </div>
            <select className="input w-auto" value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}>
              <option value={10}>10 por página</option>
              <option value={20}>20 por página</option>
              <option value={50}>50 por página</option>
            </select>
          </div>
        </div>
        <div className="card-body p-0">
          {isIdle ? (
            <div className="p-8 text-center">
              <User className="w-16 h-16 text-gray-300 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 mb-2">Dados não carregados</h3>
              <p className="text-gray-500 mb-4">Clique em "Carregar" para buscar os clientes.</p>
              <button
                onClick={() => trigger()}
                disabled={isPending}
                className="btn-primary inline-flex items-center gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${isPending ? 'animate-spin' : ''}`} />
                {isPending ? 'Carregando...' : 'Carregar clientes'}
              </button>
              {isError && (
                <p className="mt-4 text-sm text-danger-600">Erro: {error?.message || 'Falha ao carregar'}</p>
              )}
            </div>
          ) : isPending ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
              <p className="mt-2 text-gray-500">Carregando clientes...</p>
            </div>
          ) : (
            <>
              <div className="table-container">
                <table className="table">
                  <thead><tr><th>Nome</th><th>Documento</th><th>E-mail</th><th>Telefone</th><th>Limite Crédito</th><th>Dívida Atual</th><th>Status</th><th className="w-20">Ações</th></tr></thead>
                  <tbody>
                    {data?.data?.results?.length === 0 ? (
                      <tr><td colSpan={8} className="text-center py-12"><User className="w-12 h-12 text-gray-300 mx-auto mb-2" /><p className="text-gray-500">Nenhum cliente encontrado</p>
                        <button onClick={handleOpenCreate} className="btn-primary mt-4 inline-flex"><Plus className="w-4 h-4" /> Cadastrar primeiro cliente</button></td></tr>
                    ) : (
                      data?.data?.results?.map((customer: any) => (
                        <tr key={customer.id}>
                          <td className="font-medium">{customer.name}</td>
                          <td className="font-mono text-sm">{customer.document || '—'}</td>
                          <td>{customer.email || '—'}</td>
                          <td>{customer.phone || '—'}</td>
                          <td>R$ {customer.credit_limit?.toFixed(2) ?? '0,00'}</td>
                          <td className={customer.current_debt > 0 ? 'text-danger-600 font-medium' : ''}>R$ {customer.current_debt?.toFixed(2) ?? '0,00'}</td>
                          <td><span className={customer.is_active ? 'badge badge-success' : 'badge badge-gray'}>{customer.is_active ? 'Ativo' : 'Inativo'}</span></td>
                          <td><button onClick={() => handleOpenEdit(customer)} className="p-1.5 rounded hover:bg-gray-100 text-gray-600" title="Editar"><Edit className="w-4 h-4" /></button></td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between"><p className="text-sm text-gray-500">Página {page} de {totalPages}</p><div className="flex gap-2"><button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="p-2 rounded hover:bg-gray-100 disabled:opacity-50"><ChevronLeft className="w-4 h-4" /></button><button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="p-2 rounded hover:bg-gray-100 disabled:opacity-50"><ChevronRight className="w-4 h-4" /></button></div></div>}
            </>
          )}
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white"><h2 className="text-xl font-semibold text-gray-900">{editingCustomer ? 'Editar Cliente' : 'Novo Cliente'}</h2><button onClick={closeModal} className="p-2 rounded hover:bg-gray-100"><X className="w-5 h-5 text-gray-500" /></button></div>
            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              <div><label className="label">Nome *</label><input className={`input ${formErrors.name ? 'border-danger-500' : ''}`} value={formData.name} onChange={e => setFormData(prev => ({ ...prev, name: e.target.value }))} required />{formErrors.name && <p className="mt-1 text-sm text-danger-600">{formErrors.name}</p>}</div>
              <div><label className="label">CPF/CNPJ</label><input className={`input ${formErrors.document ? 'border-danger-500' : ''}`} placeholder="000.000.000-00 ou 00.000.000/0001-00" value={formData.document} onChange={e => setFormData(prev => ({ ...prev, document: e.target.value }))} />{formErrors.document && <p className="mt-1 text-sm text-danger-600">{formErrors.document}</p>}</div>
              <div><label className="label">E-mail</label><input type="email" className={`input ${formErrors.email ? 'border-danger-500' : ''}`} placeholder="cliente@email.com" value={formData.email} onChange={e => setFormData(prev => ({ ...prev, email: e.target.value }))} />{formErrors.email && <p className="mt-1 text-sm text-danger-600">{formErrors.email}</p>}</div>
              <div><label className="label">Telefone</label><input className="input" placeholder="(11) 99999-9999" value={formData.phone} onChange={e => setFormData(prev => ({ ...prev, phone: e.target.value }))} /></div>
              <div><label className="label">Endereço</label><textarea className="input min-h-[80px] resize-y" rows={2} value={formData.address} onChange={e => setFormData(prev => ({ ...prev, address: e.target.value }))} /></div>
              <div><label className="label">Limite de Crédito</label><input type="number" step="0.01" min="0" className={`input ${formErrors.credit_limit ? 'border-danger-500' : ''}`} value={formData.credit_limit} onChange={e => setFormData(prev => ({ ...prev, credit_limit: parseFloat(e.target.value) || 0 }))} />{formErrors.credit_limit && <p className="mt-1 text-sm text-danger-600">{formErrors.credit_limit}</p>}</div>
              <div className="flex justify-end gap-3 pt-4 border-t"><button type="button" onClick={closeModal} className="btn-secondary">Cancelar</button><button type="submit" className="btn-primary" disabled={submitting}>{submitting ? 'Salvando...' : editingCustomer ? 'Atualizar' : 'Criar'}</button></div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}