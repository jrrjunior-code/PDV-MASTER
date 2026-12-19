import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { apiHelpers, Sale } from '../../lib/api';
import { Eye, ChevronLeft, ChevronRight, DollarSign, X, Filter, Ban, Store, AlertTriangle, RefreshCw } from 'lucide-react';
import { format } from 'date-fns';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { useLazyQuery } from '../../hooks/useLazyQuery';

const paymentMethods = ['CASH', 'PIX', 'CARD', 'CREDIT', 'DEBIT'];
const paymentLabels: Record<string, string> = {
  CASH: 'Dinheiro',
  PIX: 'PIX',
  CARD: 'Cartão',
  CREDIT: 'Crédito',
  DEBIT: 'Débito',
};

const fiscalLabels: Record<string, string> = {
  PENDING: 'Pendente',
  AUTHORIZED: 'Autorizada',
  REJECTED: 'Rejeitada',
  OFFLINE: 'Offline',
};

const money = (v: number | null | undefined) =>
  Number(v ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const dateTime = (v?: string | null) => {
  if (!v) return '-';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '-' : format(d, 'dd/MM/yyyy HH:mm');
};

export function SalesPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canCancel = user?.role === 'ADMIN' || user?.role === 'MANAGER';

  const [filters, setFilters] = useState({ date_from: '', date_to: '', payment_method: '', status: '' });
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [saleDetail, setSaleDetail] = useState<any>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Sale | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState('');
  const [cancelling, setCancelling] = useState(false);

  // Lazy query for sales list
  const { data, isPending, isError, error, trigger, isIdle } = useLazyQuery(
    ['sales', filters, page, pageSize],
    () =>
      apiHelpers.listSales({
        limit: pageSize,
        offset: (page - 1) * pageSize,
        date_from: filters.date_from || undefined,
        date_to: filters.date_to || undefined,
        payment_method: filters.payment_method || undefined,
        status: filters.status || undefined,
      })
  );



  const sales = data?.data?.results ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.data?.total ?? sales.length) / pageSize));

  const handleViewDetail = async (saleId: string) => {
    setLoadingDetail(true);
    setSaleDetail(null);
    try {
      const response = await apiHelpers.getSale(saleId);
      setSaleDetail(response.data);
    } catch (error: any) {
      toast({
        title: 'Erro',
        message: error?.response?.data?.error || 'Falha ao carregar detalhes',
        type: 'error',
      });
    } finally {
      setLoadingDetail(false);
    }
  };

  const openCancelModal = (sale: Sale) => {
    setCancelTarget(sale);
    setCancelReason('');
    setCancelError('');
  };

  const closeCancelModal = () => {
    if (cancelling) return;
    setCancelTarget(null);
    setCancelReason('');
    setCancelError('');
  };

  const handleCancelSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    const reason = cancelReason.trim();
    if (reason.length < 5 || reason.length > 200) {
      setCancelError('Informe o motivo do cancelamento (5 a 200 caracteres).');
      return;
    }
    setCancelling(true);
    setCancelError('');
    try {
      await apiHelpers.cancelSale(cancelTarget.id, reason);
      toast({
        title: 'Venda cancelada',
        message: 'Estoque e caixa foram estornados com sucesso.',
        type: 'success',
      });
      queryClient.invalidateQueries({ queryKey: ['sales'] });
      queryClient.invalidateQueries({ queryKey: ['reports-sales'] });
      queryClient.invalidateQueries({ queryKey: ['reports-sales-summary'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['pos-register'] });
      if (saleDetail?.id === cancelTarget.id) {
        setSaleDetail((prev: any) =>
          prev ? { ...prev, is_cancelled: 1, cancellation_reason: reason } : prev
        );
      }
      setCancelTarget(null);
      setCancelReason('');
    } catch (error: any) {
      const message = error?.response?.data?.error || 'Falha ao cancelar a venda.';
      setCancelError(message);
      toast({ title: 'Cancelamento não realizado', message, type: 'error' });
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <DollarSign className="w-7 h-7 text-success-600" /> Vendas
          </h1>
          <p className="text-gray-500 mt-1">Histórico e gestão de vendas</p>
        </div>
        <Link to="/pos" className="btn-primary self-start">
          <Store className="w-4 h-4" /> Abrir Frente de Caixa
        </Link>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className="label">Data inicial</label>
              <input
                type="date"
                className="input"
                value={filters.date_from}
                onChange={(e) => {
                  setFilters((p) => ({ ...p, date_from: e.target.value }));
                  setPage(1);
                }}
              />
            </div>
            <div>
              <label className="label">Data final</label>
              <input
                type="date"
                className="input"
                value={filters.date_to}
                onChange={(e) => {
                  setFilters((p) => ({ ...p, date_to: e.target.value }));
                  setPage(1);
                }}
              />
            </div>
            <div>
              <label className="label">Forma de pagamento</label>
              <select
                className="input"
                value={filters.payment_method}
                onChange={(e) => {
                  setFilters((p) => ({ ...p, payment_method: e.target.value }));
                  setPage(1);
                }}
              >
                <option value="">Todas</option>
                {paymentMethods.map((m) => (
                  <option key={m} value={m}>{paymentLabels[m] || m}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Situação</label>
              <select
                className="input"
                value={filters.status}
                onChange={(e) => {
                  setFilters((p) => ({ ...p, status: e.target.value }));
                  setPage(1);
                }}
              >
                <option value="">Todas</option>
                <option value="active">Finalizadas</option>
                <option value="cancelled">Canceladas</option>
              </select>
            </div>
            <div className="flex items-end">
              <button
                onClick={() => {
                  setFilters({ date_from: '', date_to: '', payment_method: '', status: '' });
                  setPage(1);
                }}
                className="btn-secondary w-full justify-center"
                disabled={!Object.values(filters).some((v) => v)}
              >
                <Filter className="w-4 h-4" /> Limpar
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-body p-0">
          {isIdle ? (
            <div className="p-8 text-center">
              <DollarSign className="w-16 h-16 text-gray-300 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 mb-2">Dados não carregados</h3>
              <p className="text-gray-500 mb-4">Clique em "Carregar" para buscar as vendas.</p>
              <button
                onClick={() => trigger()}
                disabled={isPending}
                className="btn-primary inline-flex items-center gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${isPending ? 'animate-spin' : ''}`} />
                {isPending ? 'Carregando...' : 'Carregar vendas'}
              </button>
              {isError && (
                <p className="mt-4 text-sm text-danger-600">Erro: {error?.message || 'Falha ao carregar'}</p>
              )}
            </div>
          ) : isPending ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
              <p className="mt-2 text-gray-500">Carregando vendas...</p>
            </div>
          ) : sales.length === 0 ? (
            <div className="p-12 text-center">
              <DollarSign className="w-12 h-12 text-gray-300 mx-auto mb-2" />
              <p className="text-gray-500">Nenhuma venda encontrada</p>
            </div>
          ) : (
            <>
              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Data</th>
                      <th>Cliente</th>
                      <th>Operador</th>
                      <th>Pagamento</th>
                      <th>Situação</th>
                      <th>Fiscal</th>
                      <th className="text-right">Total</th>
                      <th className="w-20">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sales.map((sale) => (
                      <tr key={sale.id} className={sale.is_cancelled ? 'bg-gray-50' : ''}>
                        <td className="font-mono text-xs">{String(sale.id).slice(0, 8)}</td>
                        <td>{dateTime(sale.date)}</td>
                        <td>{sale.customer_name || 'Consumidor Final'}</td>
                        <td>{sale.operator_name || '-'}</td>
                        <td>
                          <span className="badge badge-info">
                            {paymentLabels[sale.payment_method] || sale.payment_method}
                          </span>
                        </td>
                        <td>
                          <span className={sale.is_cancelled ? 'badge badge-danger' : 'badge badge-success'}>
                            {sale.is_cancelled ? 'Cancelada' : 'Finalizada'}
                          </span>
                        </td>
                        <td>
                          <span
                            className={
                              sale.fiscal_status === 'AUTHORIZED'
                                ? 'badge badge-success'
                                : sale.fiscal_status === 'REJECTED'
                                  ? 'badge badge-danger'
                                  : 'badge badge-warning'
                            }
                          >
                            {fiscalLabels[sale.fiscal_status] || sale.fiscal_status || 'Pendente'}
                          </span>
                        </td>
                        <td className="text-right font-medium">{money(sale.total)}</td>
                        <td>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => handleViewDetail(sale.id)}
                              className="p-1.5 rounded hover:bg-gray-100 text-gray-600"
                              title="Ver detalhes"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {canCancel && !sale.is_cancelled && (
                              <button
                                onClick={() => openCancelModal(sale)}
                                className="p-1.5 rounded hover:bg-danger-50 text-danger-600"
                                title="Cancelar venda"
                              >
                                <Ban className="w-4 h-4" />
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
                  <p className="text-sm text-gray-500">
                    Página {page} de {totalPages} — {data?.data?.total ?? 0} venda(s)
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

      {(saleDetail || loadingDetail) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white">
              <h2 className="text-xl font-semibold text-gray-900">Detalhes da Venda</h2>
              <button onClick={() => setSaleDetail(null)} className="p-2 rounded hover:bg-gray-100">
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>
            {loadingDetail || !saleDetail ? (
              <div className="p-8 text-center">
                <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
              </div>
            ) : (
              <div className="p-6 space-y-5">
                {saleDetail.is_cancelled ? (
                  <div className="flex items-start gap-2 bg-danger-50 border border-danger-200 text-danger-700 rounded-lg p-3 text-sm">
                    <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                    <div>
                      <p className="font-medium">Venda cancelada</p>
                      {saleDetail.cancellation_reason && (
                        <p className="text-xs mt-0.5">Motivo: {saleDetail.cancellation_reason}</p>
                      )}
                    </div>
                  </div>
                ) : null}

                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <p className="text-gray-500">Data</p>
                    <p className="font-medium">{dateTime(saleDetail.date)}</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Cliente</p>
                    <p className="font-medium">{saleDetail.customer_name || 'Consumidor Final'}</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Operador</p>
                    <p className="font-medium">{saleDetail.operator_name || '-'}</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Pagamento</p>
                    <p className="font-medium">
                      {paymentLabels[saleDetail.payment_method] || saleDetail.payment_method}
                    </p>
                  </div>
                  <div>
                    <p className="text-gray-500">Status fiscal</p>
                    <p className="font-medium">
                      {fiscalLabels[saleDetail.fiscal_status] || saleDetail.fiscal_status || 'Pendente'}
                    </p>
                  </div>
                  <div>
                    <p className="text-gray-500">Código</p>
                    <p className="font-mono text-xs pt-1">{saleDetail.id}</p>
                  </div>
                </div>

                <div>
                  <h3 className="font-semibold text-gray-900 mb-2">Itens</h3>
                  {saleDetail.items?.length ? (
                    <div className="table-container">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Produto</th>
                            <th>Qtd.</th>
                            <th className="text-right">Preço</th>
                            <th className="text-right">Desconto</th>
                            <th className="text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {saleDetail.items.map((item: any) => (
                            <tr key={item.id}>
                              <td>
                                <p>{item.product_name || item.product_id}</p>
                                {item.product_code && (
                                  <p className="text-xs text-gray-500">{item.product_code}</p>
                                )}
                              </td>
                              <td>{item.quantity}</td>
                              <td className="text-right">{money(item.unit_price)}</td>
                              <td className="text-right text-danger-600">
                                {Number(item.discount ?? 0) > 0 ? `- ${money(item.discount)}` : '-'}
                              </td>
                              <td className="text-right font-medium">{money(item.total)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="text-sm text-gray-500">Sem itens registrados</p>
                  )}
                </div>

                {saleDetail.payments?.length > 0 && (
                  <div>
                    <h3 className="font-semibold text-gray-900 mb-2">Pagamentos</h3>
                    <ul className="text-sm space-y-1">
                      {saleDetail.payments.map((p: any) => (
                        <li key={p.id} className="flex justify-between">
                          <span>{paymentLabels[p.method] || p.method}</span>
                          <span className="font-medium">{money(p.amount)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="border-t pt-4 space-y-1 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-500">Subtotal</span>
                    <span>{money(saleDetail.subtotal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Desconto</span>
                    <span>- {money(saleDetail.discount)}</span>
                  </div>
                  <div className="flex justify-between text-lg font-bold text-gray-900 pt-2">
                    <span>Total</span>
                    <span>{money(saleDetail.total)}</span>
                  </div>
                </div>

                {saleDetail.notes && (
                  <div>
                    <h3 className="font-semibold text-gray-900 mb-1">Observações</h3>
                    <p className="text-sm text-gray-600">{saleDetail.notes}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {cancelTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg">
            <div className="p-6 border-b border-gray-200 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                <Ban className="w-5 h-5 text-danger-600" /> Cancelar Venda
              </h2>
              <button onClick={closeCancelModal} className="p-2 rounded hover:bg-gray-100" disabled={cancelling}>
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>
            <form onSubmit={handleCancelSale} className="p-6 space-y-4">
              <div className="bg-danger-50 border border-danger-200 text-danger-700 rounded-lg p-3 text-sm space-y-1">
                <p className="font-medium">
                  Venda #{String(cancelTarget.id).slice(0, 8)} — {money(cancelTarget.total)}
                </p>
                <p className="text-xs">
                  O cancelamento devolve os itens ao estoque (Kardex) e estorna o valor em dinheiro do caixa.
                  Esta ação não pode ser desfeita.
                </p>
              </div>
              <div>
                <label className="label">Motivo do cancelamento *</label>
                <textarea
                  className={`input min-h-[90px] resize-y ${cancelError ? 'border-danger-500' : ''}`}
                  value={cancelReason}
                  onChange={(e) => {
                    setCancelReason(e.target.value);
                    setCancelError('');
                  }}
                  maxLength={200}
                  placeholder="Informe o motivo (mínimo 5 caracteres)..."
                  autoFocus
                  disabled={cancelling}
                />
                <div className="flex justify-between mt-1">
                  {cancelError ? (
                    <p className="text-sm text-danger-600">{cancelError}</p>
                  ) : (
                    <span />
                  )}
                  <span className="text-xs text-gray-500">{cancelReason.length}/200</span>
                </div>
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={closeCancelModal} className="btn-secondary" disabled={cancelling}>
                  Voltar
                </button>
                <button type="submit" className="btn-danger" disabled={cancelling}>
                  {cancelling ? 'Cancelando...' : 'Confirmar cancelamento'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
