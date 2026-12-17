import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiHelpers } from '../../lib/api';
import { format } from 'date-fns';
import {
  BarChart3,
  DollarSign,
  Package,
  ShoppingCart,
  TrendingDown,
  TrendingUp,
  Clock,
  Trophy,
  CreditCard,
  Banknote,
  QrCode,
  Receipt,
} from 'lucide-react';

function todayISO() {
  return format(new Date(), 'yyyy-MM-dd');
}

function monthStartISO() {
  const d = new Date();
  return format(new Date(d.getFullYear(), d.getMonth(), 1), 'yyyy-MM-dd');
}

function money(value: number | undefined | null) {
  return `R$ ${(value ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const paymentLabels: Record<string, string> = {
  CASH: 'Dinheiro',
  PIX: 'PIX',
  CARD: 'Cartão',
  CREDIT: 'Crédito',
  DEBIT: 'Débito',
};

const time = (value?: string | null) => {
  if (!value) return '-';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '-' : format(d, 'dd/MM/yyyy HH:mm');
};

export function ReportsPage() {
  const [dateFrom, setDateFrom] = useState(monthStartISO());
  const [dateTo, setDateTo] = useState(todayISO());

  const summaryQuery = useQuery({
    queryKey: ['reports-sales-summary', dateFrom, dateTo],
    queryFn: () => apiHelpers.salesSummary({ date_from: dateFrom, date_to: dateTo }),
  });

  const inventoryQuery = useQuery({
    queryKey: ['reports-inventory-value'],
    queryFn: apiHelpers.inventoryValue,
  });

  const salesQuery = useQuery({
    queryKey: ['reports-sales', dateFrom, dateTo],
    queryFn: () => apiHelpers.listSales({ limit: 50, date_from: dateFrom, date_to: dateTo }),
  });

  const analyticsQuery = useQuery({
    queryKey: ['reports-analytics', dateFrom, dateTo],
    queryFn: () => apiHelpers.salesAnalytics({ startDate: dateFrom, endDate: dateTo }),
  });

  const dailyQuery = useQuery({
    queryKey: ['reports-daily'],
    queryFn: () => apiHelpers.dailySummary(),
    refetchInterval: 60000,
  });

  const summary = summaryQuery.data?.data ?? {};
  const inventory = inventoryQuery.data?.data ?? {};
  const sales = salesQuery.data?.data?.results ?? [];
  const analytics = analyticsQuery.data?.data ?? {};
  const analyticsSummary = analytics.summary ?? {};
  const paymentCounts = analyticsSummary.paymentMethods ?? {};
  const topProducts: any[] = analytics.topProducts ?? [];
  const daily = dailyQuery.data?.data ?? {};
  const dailySummary = daily.summary ?? {};
  const recentSales: any[] = daily.recentSales ?? [];

  const cards = [
    {
      label: 'Vendas no Período',
      value: String(summary.total_sales ?? 0),
      hint: `${money(summary.total_revenue)} faturado`,
      icon: ShoppingCart,
      color: 'bg-primary-500',
    },
    {
      label: 'Ticket Médio',
      value: money(summary.avg_ticket),
      hint: `Subtotal ${money(summary.total_subtotal)}`,
      icon: TrendingUp,
      color: 'bg-success-500',
    },
    {
      label: 'Descontos Concedidos',
      value: money(summary.total_discount),
      hint: 'Total no período',
      icon: TrendingDown,
      color: 'bg-warning-500',
    },
    {
      label: 'Valor em Estoque',
      value: money(inventory.total_cost),
      hint: `${inventory.product_count ?? 0} produtos / ${inventory.total_items ?? 0} itens`,
      icon: Package,
      color: 'bg-purple-500',
    },
  ];

  const analyticsCards = [
    {
      label: 'Vendas Analisadas',
      value: String(analyticsSummary.totalSales ?? 0),
      hint: `Faturamento ${money(analyticsSummary.totalRevenue)}`,
      icon: BarChart3,
      color: 'bg-primary-500',
    },
    {
      label: 'Venda Média',
      value: money(analyticsSummary.averageSale),
      hint: `Maior ${money(analyticsSummary.maxSale)}`,
      icon: TrendingUp,
      color: 'bg-success-500',
    },
    {
      label: 'Menor Venda',
      value: money(analyticsSummary.minSale),
      hint: 'Menor ticket do período',
      icon: TrendingDown,
      color: 'bg-warning-500',
    },
    {
      label: 'Total do Dia',
      value: money(dailySummary.totalRevenue),
      hint: `${dailySummary.totalSales ?? 0} venda(s) hoje`,
      icon: Clock,
      color: 'bg-blue-500',
    },
  ];

  const paymentBreakdown = [
    { key: 'cash', label: 'Dinheiro', value: paymentCounts.cash ?? 0, icon: Banknote, color: 'bg-success-500' },
    { key: 'pix', label: 'PIX', value: paymentCounts.pix ?? 0, icon: QrCode, color: 'bg-teal-500' },
    { key: 'card', label: 'Cartão', value: paymentCounts.card ?? 0, icon: CreditCard, color: 'bg-blue-500' },
    { key: 'credit', label: 'Crédito', value: paymentCounts.credit ?? 0, icon: CreditCard, color: 'bg-purple-500' },
    { key: 'debit', label: 'Débito', value: paymentCounts.debit ?? 0, icon: Receipt, color: 'bg-orange-500' },
  ];

  const dailyRevenue = [
    { label: 'Dinheiro', value: dailySummary.cashRevenue ?? 0 },
    { label: 'PIX', value: dailySummary.pixRevenue ?? 0 },
    { label: 'Cartão', value: dailySummary.cardRevenue ?? 0 },
    { label: 'Crédito', value: dailySummary.creditRevenue ?? 0 },
    { label: 'Débito', value: dailySummary.debitRevenue ?? 0 },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <BarChart3 className="w-7 h-7 text-primary-600" />
            Relatórios
          </h1>
          <p className="text-gray-500 mt-1">Análise de vendas, descontos e estoque</p>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <div>
            <label className="label" htmlFor="date-from">De</label>
            <input
              id="date-from"
              type="date"
              className="input"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="date-to">Até</label>
            <input
              id="date-to"
              type="date"
              className="input"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <div className="card" key={card.label}>
              <div className="card-body">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-gray-500">{card.label}</p>
                    <p className="text-2xl font-bold text-gray-900 mt-1">{card.value}</p>
                    <p className="text-xs text-gray-500 mt-1">{card.hint}</p>
                  </div>
                  <div className={`w-12 h-12 rounded-xl ${card.color} flex items-center justify-center`}>
                    <Icon className="w-6 h-6 text-white" />
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {analyticsCards.map((card) => {
          const Icon = card.icon;
          return (
            <div className="card" key={card.label}>
              <div className="card-body">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-gray-500">{card.label}</p>
                    <p className="text-2xl font-bold text-gray-900 mt-1">{card.value}</p>
                    <p className="text-xs text-gray-500 mt-1">{card.hint}</p>
                  </div>
                  <div className={`w-12 h-12 rounded-xl ${card.color} flex items-center justify-center`}>
                    <Icon className="w-6 h-6 text-white" />
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="card">
          <div className="card-header">
            <h2 className="text-lg font-semibold text-gray-900">Vendas por Forma de Pagamento</h2>
            <p className="text-sm text-gray-500">Quantidade de vendas no período</p>
          </div>
          <div className="card-body space-y-3">
            {analyticsQuery.isLoading ? (
              <div className="p-6 text-center">
                <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
              </div>
            ) : (
              paymentBreakdown.map((item) => {
                const Icon = item.icon;
                const total = Number(analyticsSummary.totalSales ?? 0);
                const pct = total > 0 ? Math.round((Number(item.value) / total) * 100) : 0;
                return (
                  <div key={item.key} className="flex items-center gap-3">
                    <div className={`w-9 h-9 rounded-lg ${item.color} flex items-center justify-center flex-shrink-0`}>
                      <Icon className="w-5 h-5 text-white" />
                    </div>
                    <div className="flex-1">
                      <div className="flex justify-between text-sm">
                        <span className="font-medium text-gray-700">{item.label}</span>
                        <span className="text-gray-500">
                          {item.value} venda(s) · {pct}%
                        </span>
                      </div>
                      <div className="w-full bg-gray-100 rounded-full h-2 mt-1">
                        <div className={`${item.color} h-2 rounded-full`} style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
              <Clock className="w-5 h-5 text-primary-600" /> Resumo do Dia (Hoje)
            </h2>
            <p className="text-sm text-gray-500">
              {daily.date ? format(new Date(`${daily.date}T12:00:00`), 'dd/MM/yyyy') : '-'}
            </p>
          </div>
          <div className="card-body space-y-4">
            {dailyQuery.isLoading ? (
              <div className="p-6 text-center">
                <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-gray-50 rounded-lg p-3">
                    <p className="text-xs text-gray-500">Vendas</p>
                    <p className="text-xl font-bold text-gray-900">{dailySummary.totalSales ?? 0}</p>
                  </div>
                  <div className="bg-gray-50 rounded-lg p-3">
                    <p className="text-xs text-gray-500">Faturamento</p>
                    <p className="text-xl font-bold text-gray-900">{money(dailySummary.totalRevenue)}</p>
                  </div>
                </div>
                <div className="space-y-2">
                  {dailyRevenue.map((item) => (
                    <div key={item.label} className="flex justify-between text-sm">
                      <span className="text-gray-600">{item.label}</span>
                      <span className="font-medium text-gray-900">{money(item.value)}</span>
                    </div>
                  ))}
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-gray-900 mb-2">Vendas Recentes</h3>
                  {recentSales.length === 0 ? (
                    <p className="text-sm text-gray-500">Nenhuma venda registrada hoje.</p>
                  ) : (
                    <div className="table-container border border-gray-200 rounded-lg max-h-64 overflow-y-auto">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Hora</th>
                            <th>Itens</th>
                            <th>Pagamento</th>
                            <th className="text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {recentSales.map((sale) => (
                            <tr key={sale.id}>
                              <td className="text-xs">{sale.date ? format(new Date(sale.date), 'HH:mm') : '-'}</td>
                              <td>{sale.item_count}</td>
                              <td className="text-xs">{paymentLabels[sale.payment_method] || sale.payment_method}</td>
                              <td className="text-right font-medium">{money(sale.total)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
              <Trophy className="w-5 h-5 text-warning-500" /> Top 10 Produtos Mais Vendidos
            </h2>
            <p className="text-sm text-gray-500">Ranking por quantidade vendida no período</p>
          </div>
          <span className="text-sm text-gray-500">{topProducts.length} produto(s)</span>
        </div>
        <div className="card-body p-0">
          {analyticsQuery.isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
            </div>
          ) : topProducts.length === 0 ? (
            <div className="p-12 text-center">
              <Package className="w-12 h-12 text-gray-300 mx-auto mb-2" />
              <p className="text-gray-500">Nenhum produto vendido no período selecionado</p>
            </div>
          ) : (
            <div className="table-container">
              <table className="table">
                <thead>
                  <tr>
                    <th className="w-12">#</th>
                    <th>Código</th>
                    <th>Produto</th>
                    <th className="text-right">Qtd. Vendida</th>
                    <th className="text-right">Receita</th>
                  </tr>
                </thead>
                <tbody>
                  {topProducts.map((product, index) => (
                    <tr key={`${product.code}-${index}`}>
                      <td>
                        <span
                          className={
                            index === 0
                              ? 'badge badge-warning'
                              : index === 1
                                ? 'badge badge-gray'
                                : 'badge badge-info'
                          }
                        >
                          {index + 1}º
                        </span>
                      </td>
                      <td className="font-mono text-xs">{product.code}</td>
                      <td className="font-medium text-gray-900">{product.name}</td>
                      <td className="text-right">{Number(product.total_quantity ?? 0).toLocaleString('pt-BR')}</td>
                      <td className="text-right font-medium">{money(product.total_revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900">Vendas no Período</h2>
          <span className="text-sm text-gray-500">{sales.length} registro(s)</span>
        </div>
        <div className="card-body p-0">
          {salesQuery.isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
            </div>
          ) : sales.length === 0 ? (
            <div className="p-12 text-center">
              <DollarSign className="w-12 h-12 text-gray-300 mx-auto mb-2" />
              <p className="text-gray-500">Nenhuma venda no período selecionado</p>
            </div>
          ) : (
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
                  </tr>
                </thead>
                <tbody>
                  {sales.map((sale) => (
                    <tr key={sale.id}>
                      <td className="font-mono text-xs">{String(sale.id).slice(0, 8)}</td>
                      <td>{time(sale.date)}</td>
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
                      <td className="text-right font-medium">{money(sale.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
