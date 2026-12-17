import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, apiHelpers } from '../../lib/api';
import { Eye, ChevronLeft, ChevronRight, DollarSign, X, Filter } from 'lucide-react';
import { format } from 'date-fns';
import { useToast } from '../../components/Toast';

const paymentMethods = ['CASH', 'PIX', 'CARD', 'CREDIT', 'DEBIT'];
const paymentLabels: Record<string, string> = {
  CASH: 'Dinheiro',
  PIX: 'PIX',
  CARD: 'Cartão',
  CREDIT: 'Crédito',
  DEBIT: 'Débito',
};

const money = (v: number | null | undefined) =>
  Number(v ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const dateTime = (v?: string | null) => {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : format(d, 'dd/MM/yyyy HH:mm');
};

export function SalesPage() {
  const { toast } = useToast();

  const [filters, setFilters] = useState({ date_from: '', date_to: '', payment_method: '' });
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [saleDetail, setSaleDetail] = useState<any>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['sales', filters, page, pageSize],
    queryFn: () =>
      apiHelpers.listSales({
        limit: pageSize,
        offset: (page - 1) * pageSize,
        date_from: filters.date_from || undefined,
        date_to: filters.date_to || undefined,
        payment_method: filters.payment_method || undefined,
      }),
  });

  const sales = data?.data?.results ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.data?.total ?? sales.length) / pageSize));

  const handleViewDetail = async (saleId: string) => {
    setLoadingDetail(true);
    try {
      const response = await api.get(`/sales/${saleId}`);
      setSaleDetail(response.data);
    } catch {
      toast({ title: 'Erro', message: 'Falha ao carregar detalhes', type: 'error' });
    } finally {
      setLoadingDetail(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          <DollarSign className="w-7 h-7 text-success-600" /> Vendas
        </h1>
        <p className="text-gray-500 mt-1">Histórico e gestão de vendas</p>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="label">Data inicial</label>
              <input
                type="date"
                className="input"
                value={filters.date_from}
                onChange={(e) => { setFilters((p) => ({ ...p, date_from: e.target.value })); setPage(1); }}
              />
            </div>
            <div>
              <label className="label">Data final</label>
              <input
                type="date"
                className="input"
                value={filters.date_to}
                onChange={(e) => { setFilters((p) => ({ ...p, date_to: e.target.value })); setPage(1); }}
              />
            </div>
            <div>
              <label className="label">Forma de pagamento</label>
              <select
                className="input"
                value={filters.payment_method}
                onChange={(e) => { setFilters((p) => ({ ...p, payment_method: e.target.value })); setPage(1); }}
              >
                <option value="">Todas</option>
                {paymentMethods.map((m) => (
                  <option key={m} value={m}>{paymentLabels[m] || m}</option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              <button
                onClick={() => { setFilters({ date_from: '', date_to: '', payment_method: '' }); setPage(1); }}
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
          {isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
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
                      <th>Status</th>
                      <th className="text-right">Total</th>
                      <th className="w-16">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sales.map((sale: any) => (
                      <tr key={sale.id}>
                        <td className="font-mono text-xs">{String(sale.id).slice(0, 8)}</td>
                        <td>{dateTime(sale.date)}</td>
                        <td>{sale.customer_name || 'Consumidor Final'}</td>
                        <td>{sale.operator_name || '—'}</td>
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
                        <td className="text-right font-medium">{money(sale.total)}</td>
                        <td>
                          <button
                            onClick={() => handleViewDetail(sale.id)}
                            className="p-1.5 rounded hover:bg-gray-100 text-gray-600"
                            title="Ver detalhes"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between">
                  <p className="text-sm text-gray-500">Página {page} de {totalPages}</p>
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
                    <p className="font-medium">{saleDetail.operator_name || '—'}</p>
                  </div>
                  <div>
                    <p className="text-gray-500">Pagamento</p>
                    <p className="font-medium">
                      {paymentLabels[saleDetail.payment_method] || saleDetail.payment_method}
                    </p>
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
                            <th className="text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {saleDetail.items.map((item: any) => (
                            <tr key={item.id}>
                              <td>{item.product_name || item.product_id}</td>
                              <td>{item.quantity}</td>
                              <td className="text-right">{money(item.unit_price)}</td>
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
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
