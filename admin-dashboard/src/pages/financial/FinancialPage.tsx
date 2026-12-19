import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, apiHelpers } from '../../lib/api';
import { Plus, Edit, Filter, X, TrendingUp, TrendingDown, DollarSign, ChevronLeft, ChevronRight, Trash2, RefreshCw } from 'lucide-react';
import { format } from 'date-fns';
import { useToast } from '../../components/Toast';
import { useLazyQuery } from '../../hooks/useLazyQuery';

const initialFormData = {
  type: 'EXPENSE',
  description: '',
  amount: 0,
  category: '',
  date: format(new Date(), 'yyyy-MM-dd'),
  status: 'PENDING',
  due_date: '',
  notes: '',
};

const money = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dateLabel = (v?: string | null) => {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : format(d, 'dd/MM/yyyy');
};

export function FinancialPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [filters, setFilters] = useState({ type: '', status: '', date_from: '', date_to: '' });
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [showModal, setShowModal] = useState(false);
  const [editingRecord, setEditingRecord] = useState<any>(null);
  const [formData, setFormData] = useState<any>(initialFormData);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // Financial summary (dashboard cards) - lazy
  const { data: summaryData, isPending: summaryPending, trigger: triggerSummary } = useLazyQuery(
    ['financial-summary', filters.date_from, filters.date_to],
    () => apiHelpers.getFinancialSummary({
      date_from: filters.date_from || undefined,
      date_to: filters.date_to || undefined,
    })
  );

  // Financial list - lazy
  const { data, isPending, isError, error, trigger, isIdle } = useLazyQuery(
    ['financial', filters, page, pageSize],
    () =>
      apiHelpers.listFinancial({
        limit: pageSize,
        offset: (page - 1) * pageSize,
        type: filters.type || undefined,
        status: filters.status || undefined,
        date_from: filters.date_from || undefined,
        date_to: filters.date_to || undefined,
      })
  );



  const createMutation = useMutation({
    mutationFn: (payload: any) => api.post('/financial', payload),
    onSuccess: async () => {
      await Promise.all([trigger(), triggerSummary()]);
      closeModal();
      toast({ title: 'Sucesso', message: 'Lançamento criado', type: 'success' });
    },
    onError: (e: any) => toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao criar', type: 'error' }),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: any }) => api.patch(`/financial/${id}`, payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['financial'] });
      queryClient.invalidateQueries({ queryKey: ['financial-summary'] });
      closeModal();
      toast({ title: 'Sucesso', message: 'Lançamento atualizado', type: 'success' });
    },
    onError: (e: any) => toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao atualizar', type: 'error' }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiHelpers.deleteFinancial(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['financial'] });
      queryClient.invalidateQueries({ queryKey: ['financial-summary'] });
      toast({ title: 'Sucesso', message: 'Lançamento excluído', type: 'success' });
    },
    onError: (e: any) => toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao excluir', type: 'error' }),
  });

  const closeModal = () => {
    setShowModal(false);
    setEditingRecord(null);
    setFormData(initialFormData);
    setErrors({});
  };

  const openCreate = () => {
    setEditingRecord(null);
    setFormData(initialFormData);
    setErrors({});
    setShowModal(true);
  };

  const openEdit = (r: any) => {
    setEditingRecord(r);
    setFormData({
      type: r.type,
      description: r.description ?? '',
      amount: Number(r.amount ?? 0),
      category: r.category ?? '',
      date: r.date ? String(r.date).slice(0, 10) : format(new Date(), 'yyyy-MM-dd'),
      status: r.status ?? 'PENDING',
      due_date: r.due_date ? String(r.due_date).slice(0, 10) : '',
      notes: r.notes ?? '',
    });
    setErrors({});
    setShowModal(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (!formData.description?.trim()) errs.description = 'Descrição é obrigatória';
    if (!(Number(formData.amount) > 0)) errs.amount = 'Valor deve ser maior que zero';
    if (!formData.category?.trim()) errs.category = 'Categoria é obrigatória';
    if (!formData.date) errs.date = 'Data é obrigatória';
    setErrors(errs);
    if (Object.keys(errs).length) return;

    const payload = {
      ...formData,
      amount: Number(formData.amount),
      due_date: formData.due_date || null,
      notes: formData.notes || null,
    };

    setSubmitting(true);
    try {
      if (editingRecord) await updateMutation.mutateAsync({ id: editingRecord.id, payload });
      else await createMutation.mutateAsync(payload);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = (id: string) => {
    if (confirm('Tem certeza que deseja excluir este lançamento?')) {
      deleteMutation.mutate(id);
    }
  };

  const results = data?.data?.results ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.data?.total ?? results.length) / pageSize));
  const summary = summaryData?.data;

  // Summary cards
  const income = summary?.income ?? 0;
  const expense = summary?.expense ?? 0;
  const net = summary?.net ?? 0;
  const pending = summary?.pending ?? 0;
  const overdue = summary?.overdue ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <DollarSign className="w-7 h-7 text-primary-600" />
            Financeiro
          </h1>
          <p className="text-gray-500 mt-1">Receitas, despesas e lançamentos</p>
        </div>
        <button onClick={openCreate} className="btn-primary">
          <Plus className="w-4 h-4" /> Novo Lançamento
        </button>
      </div>

      {/* Summary cards from /financial/summary/dashboard */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="card">
          <div className="card-body flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-500">Receitas Totais</p>
              <p className="text-2xl font-bold text-success-600">{money(income)}</p>
            </div>
            <TrendingUp className="w-8 h-8 text-success-500" />
          </div>
        </div>
        <div className="card">
          <div className="card-body flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-500">Despesas Totais</p>
              <p className="text-2xl font-bold text-danger-600">{money(expense)}</p>
            </div>
            <TrendingDown className="w-8 h-8 text-danger-500" />
          </div>
        </div>
        <div className="card">
          <div className="card-body flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-500">Saldo Líquido</p>
              <p className={`text-2xl font-bold ${net >= 0 ? 'text-success-600' : 'text-danger-600'}`}>
                {money(net)}
              </p>
            </div>
            <DollarSign className="w-8 h-8 text-primary-500" />
          </div>
        </div>
        <div className="card">
          <div className="card-body flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-500">Pendentes</p>
              <p className="text-2xl font-bold text-warning-600">{money(pending)}</p>
            </div>
            <TrendingUp className="w-8 h-8 text-warning-500" />
          </div>
        </div>
        <div className="card">
          <div className="card-body flex items-center justify-between">
            <div>
              <p className="text-sm text-gray-500">Vencidos</p>
              <p className="text-2xl font-bold text-danger-600">{money(overdue)}</p>
            </div>
            <TrendingDown className="w-8 h-8 text-danger-500" />
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <select
              className="input"
              value={filters.type}
              onChange={(e) => { setFilters((p) => ({ ...p, type: e.target.value })); setPage(1); }}
            >
              <option value="">Todos os tipos</option>
              <option value="INCOME">Receitas</option>
              <option value="EXPENSE">Despesas</option>
            </select>
            <select
              className="input"
              value={filters.status}
              onChange={(e) => { setFilters((p) => ({ ...p, status: e.target.value })); setPage(1); }}
            >
              <option value="">Todos os status</option>
              <option value="PAID">Pago</option>
              <option value="PENDING">Pendente</option>
              <option value="OVERDUE">Vencido</option>
            </select>
            <input
              type="date"
              className="input"
              value={filters.date_from}
              onChange={(e) => { setFilters((p) => ({ ...p, date_from: e.target.value })); setPage(1); }}
            />
            <input
              type="date"
              className="input"
              value={filters.date_to}
              onChange={(e) => { setFilters((p) => ({ ...p, date_to: e.target.value })); setPage(1); }}
            />
            <button
              onClick={() => { setFilters({ type: '', status: '', date_from: '', date_to: '' }); setPage(1); }}
              className="btn-secondary"
              disabled={!filters.type && !filters.status && !filters.date_from && !filters.date_to}
            >
              <Filter className="w-4 h-4" /> Limpar
            </button>
          </div>
        </div>
        <div className="card-body p-0">
          {isIdle ? (
            <div className="p-8 text-center">
              <DollarSign className="w-16 h-16 text-gray-300 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 mb-2">Dados não carregados</h3>
              <p className="text-gray-500 mb-4">Clique em "Carregar" para buscar os lançamentos.</p>
              <button
                onClick={() => Promise.all([trigger(), triggerSummary()])}
                disabled={isPending || summaryPending}
                className="btn-primary inline-flex items-center gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${isPending || summaryPending ? 'animate-spin' : ''}`} />
                {isPending || summaryPending ? 'Carregando...' : 'Carregar financeiro'}
              </button>
              {isError && (
                <p className="mt-4 text-sm text-danger-600">Erro: {error?.message || 'Falha ao carregar'}</p>
              )}
            </div>
          ) : isPending || summaryPending ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
              <p className="mt-2 text-gray-500">Carregando financeiro...</p>
            </div>
          ) : results.length === 0 ? (
            <div className="p-12 text-center">
              <DollarSign className="w-12 h-12 text-gray-300 mx-auto mb-2" />
              <p className="text-gray-500">Nenhum lançamento encontrado</p>
              <button onClick={openCreate} className="btn-primary mt-4 inline-flex">
                <Plus className="w-4 h-4" /> Criar primeiro
              </button>
            </div>
          ) : (
            <>
              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Data</th>
                      <th>Tipo</th>
                      <th>Descrição</th>
                      <th>Categoria</th>
                      <th>Valor</th>
                      <th>Status</th>
                      <th>Vencimento</th>
                      <th className="w-24">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((r: any) => (
                      <tr key={r.id}>
                        <td>{dateLabel(r.date)}</td>
                        <td>
                          <span className={`badge ${r.type === 'INCOME' ? 'badge-success' : 'badge-danger'}`}>
                            {r.type === 'INCOME' ? 'Receita' : 'Despesa'}
                          </span>
                        </td>
                        <td>{r.description}</td>
                        <td>{r.category || '—'}</td>
                        <td className={`font-medium ${r.type === 'INCOME' ? 'text-success-600' : 'text-danger-600'}`}>
                          {money(Number(r.amount ?? 0))}
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              r.status === 'PAID' ? 'badge-success' : r.status === 'PENDING' ? 'badge-warning' : 'badge-danger'
                            }`}
                          >
                            {r.status === 'PAID' ? 'Pago' : r.status === 'PENDING' ? 'Pendente' : 'Vencido'}
                          </span>
                        </td>
                        <td>{dateLabel(r.due_date)}</td>
                        <td>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => openEdit(r)}
                              className="p-1.5 rounded hover:bg-gray-100 text-gray-600"
                              title="Editar"
                            >
                              <Edit className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleDelete(r.id)}
                              disabled={deleteMutation.isPending}
                              className="p-1.5 rounded hover:bg-red-50 text-red-600"
                              title="Excluir"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between">
                  <p className="text-sm text-gray-500">Página {page} de {totalPages} — Total: {data?.data?.total ?? 0}</p>
                  <div className="flex gap-2">
                    <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="p-2 rounded hover:bg-gray-100 disabled:opacity-50">
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="p-2 rounded hover:bg-gray-100 disabled:opacity-50">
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
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white">
              <h2 className="text-xl font-semibold text-gray-900">{editingRecord ? 'Editar Lançamento' : 'Novo Lançamento'}</h2>
              <button onClick={closeModal} className="p-2 rounded hover:bg-gray-100">
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              <div>
                <label className="label">Tipo *</label>
                <select className="input" value={formData.type} onChange={(e) => setFormData((p: any) => ({ ...p, type: e.target.value }))}>
                  <option value="INCOME">Receita</option>
                  <option value="EXPENSE">Despesa</option>
                </select>
              </div>
              <div>
                <label className="label">Descrição *</label>
                <input
                  className={`input ${errors.description ? 'border-danger-500' : ''}`}
                  value={formData.description}
                  onChange={(e) => setFormData((p: any) => ({ ...p, description: e.target.value }))}
                />
                {errors.description && <p className="mt-1 text-sm text-danger-600">{errors.description}</p>}
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="label">Valor *</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    className={`input ${errors.amount ? 'border-danger-500' : ''}`}
                    value={formData.amount}
                    onChange={(e) => setFormData((p: any) => ({ ...p, amount: e.target.value }))}
                  />
                  {errors.amount && <p className="mt-1 text-sm text-danger-600">{errors.amount}</p>}
                </div>
                <div>
                  <label className="label">Categoria *</label>
                  <input
                    className={`input ${errors.category ? 'border-danger-500' : ''}`}
                    value={formData.category}
                    onChange={(e) => setFormData((p: any) => ({ ...p, category: e.target.value }))}
                  />
                  {errors.category && <p className="mt-1 text-sm text-danger-600">{errors.category}</p>}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="label">Data *</label>
                  <input
                    type="date"
                    className={`input ${errors.date ? 'border-danger-500' : ''}`}
                    value={formData.date}
                    onChange={(e) => setFormData((p: any) => ({ ...p, date: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="label">Status</label>
                  <select className="input" value={formData.status} onChange={(e) => setFormData((p: any) => ({ ...p, status: e.target.value }))}>
                    <option value="PENDING">Pendente</option>
                    <option value="PAID">Pago</option>
                    <option value="OVERDUE">Vencido</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="label">Vencimento</label>
                <input
                  type="date"
                  className="input"
                  value={formData.due_date}
                  onChange={(e) => setFormData((p: any) => ({ ...p, due_date: e.target.value }))}
                />
              </div>
              <div>
                <label className="label">Observações</label>
                <textarea
                  className="input min-h-[80px] resize-y"
                  rows={2}
                  value={formData.notes}
                  onChange={(e) => setFormData((p: any) => ({ ...p, notes: e.target.value }))}
                />
              </div>
              <div className="flex justify-end gap-3 pt-4 border-t">
                <button type="button" onClick={closeModal} className="btn-secondary">Cancelar</button>
                <button type="submit" className="btn-primary" disabled={submitting}>
                  {submitting ? 'Salvando...' : editingRecord ? 'Atualizar' : 'Criar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}