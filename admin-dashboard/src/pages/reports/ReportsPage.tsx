import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiHelpers } from '../../lib/api';
import { format } from 'date-fns';
import { BarChart3, DollarSign, Package, ShoppingCart, TrendingDown, TrendingUp } from 'lucide-react';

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

  const summary = summaryQuery.data?.data ?? {};
  const inventory = inventoryQuery.data?.data ?? {};
  const sales = salesQuery.data?.data?.results ?? [];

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
                      <td className="font-mono text-xs">{sale.id.slice(0, 8)}</td>
                      <td>{format(new Date(sale.date), 'dd/MM/yyyy HH:mm')}</td>
                      <td>{sale.customer_name || 'Consumidor Final'}</td>
                      <td>{sale.operator_name || '-'}</td>
                      <td>
                        <span className="badge badge-info">{sale.payment_method}</span>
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
