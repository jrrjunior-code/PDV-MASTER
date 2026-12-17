import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { apiHelpers } from '../../lib/api';
import { Package, ShoppingCart, Users, CreditCard, AlertTriangle, DollarSign } from 'lucide-react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';

interface StatCardProps {
  title: string;
  value: string | number;
  icon: React.ComponentType<{ className?: string }>;
  color: string;
  hint?: string;
}

function StatCard({ title, value, icon: Icon, color, hint }: StatCardProps) {
  return (
    <div className="card">
      <div className="card-body">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-gray-500">{title}</p>
            <p className="text-3xl font-bold text-gray-900 mt-1">{value}</p>
            {hint && <p className="text-sm text-gray-500 mt-1">{hint}</p>}
          </div>
          <div className={`w-12 h-12 rounded-xl ${color} flex items-center justify-center`}>
            <Icon className="w-6 h-6 text-white" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function DashboardPage() {
  const navigate = useNavigate();
  const today = format(new Date(), 'yyyy-MM-dd');

  const { data: products } = useQuery({
    queryKey: ['dashboard-products'],
    queryFn: () => apiHelpers.listProducts({ limit: 100 }),
  });
  const { data: salesSummary } = useQuery({
    queryKey: ['dashboard-sales-summary', today],
    queryFn: () => apiHelpers.salesSummary({ date_from: today }),
  });
  const { data: customers } = useQuery({
    queryKey: ['dashboard-customers'],
    queryFn: () => apiHelpers.listCustomers({ limit: 100 }),
  });
  const { data: inventory } = useQuery({
    queryKey: ['dashboard-inventory-value'],
    queryFn: apiHelpers.inventoryValue,
  });
  const { data: recentSales } = useQuery({
    queryKey: ['dashboard-recent-sales'],
    queryFn: () => apiHelpers.listSales({ limit: 5 }),
  });

  const productList = products?.data?.results ?? [];
  const lowStockCount = productList.filter((p: any) => Number(p.stock) <= Number(p.min_stock) && p.is_active).length;
  const summary = salesSummary?.data ?? {};
  const inventoryData = inventory?.data ?? {};
  const sales = recentSales?.data?.results ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-gray-500 mt-1">Visão geral do seu negócio</p>
        </div>
        <div className="text-right">
          <p className="text-sm text-gray-500">Hoje</p>
          <p className="text-lg font-medium text-gray-900">
            {format(new Date(), "EEEE, d 'de' MMMM 'de' yyyy", { locale: ptBR })}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          title="Produtos Cadastrados"
          value={products?.data?.total ?? productList.length}
          icon={Package}
          color="bg-primary-500"
          hint={lowStockCount > 0 ? `${lowStockCount} com estoque baixo` : undefined}
        />
        <StatCard
          title="Vendas Hoje"
          value={summary.total_sales ?? 0}
          icon={ShoppingCart}
          color="bg-success-500"
          hint={`R$ ${Number(summary.total_revenue ?? 0).toFixed(2)} faturado`}
        />
        <StatCard
          title="Clientes Ativos"
          value={(customers?.data?.results ?? []).filter((c: any) => c.is_active).length}
          icon={Users}
          color="bg-warning-500"
        />
        <StatCard
          title="Valor em Estoque"
          value={`R$ ${Number(inventoryData.total_cost ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`}
          icon={DollarSign}
          color="bg-purple-500"
          hint={`${inventoryData.product_count ?? 0} produtos ativos`}
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {lowStockCount > 0 && (
          <div className="card lg:col-span-1">
            <div className="card-header flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-warning-500" />
              <h2 className="text-lg font-semibold text-gray-900">Estoque Baixo</h2>
            </div>
            <div className="card-body">
              <p className="text-gray-600 mb-4">{lowStockCount} produto(s) abaixo do estoque mínimo</p>
              <button onClick={() => navigate('/products')} className="btn-primary text-sm w-full justify-center">
                Ver Produtos
              </button>
            </div>
          </div>
        )}

        <div className={`card ${lowStockCount > 0 ? 'lg:col-span-2' : 'lg:col-span-3'}`}>
          <div className="card-header">
            <h2 className="text-lg font-semibold text-gray-900">Ações Rápidas</h2>
          </div>
          <div className="card-body">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <button onClick={() => navigate('/products')} className="btn-secondary flex flex-col items-center gap-2 py-4">
                <Package className="w-6 h-6" />
                <span>Novo Produto</span>
              </button>
              <button onClick={() => navigate('/sales')} className="btn-secondary flex flex-col items-center gap-2 py-4">
                <ShoppingCart className="w-6 h-6" />
                <span>Vendas</span>
              </button>
              <button onClick={() => navigate('/customers')} className="btn-secondary flex flex-col items-center gap-2 py-4">
                <Users className="w-6 h-6" />
                <span>Novo Cliente</span>
              </button>
              <button onClick={() => navigate('/cash-register')} className="btn-secondary flex flex-col items-center gap-2 py-4">
                <CreditCard className="w-6 h-6" />
                <span>Abrir Caixa</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900">Vendas Recentes</h2>
          <button onClick={() => navigate('/sales')} className="text-sm text-primary-600 hover:underline">
            Ver todas
          </button>
        </div>
        <div className="card-body p-0">
          {sales.length === 0 ? (
            <div className="p-12 text-center">
              <CreditCard className="w-12 h-12 text-gray-300 mx-auto mb-2" />
              <p className="text-gray-500">Nenhuma venda registrada</p>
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
                    <th>Total</th>
                    <th>Pagamento</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {sales.map((sale: any) => (
                    <tr key={sale.id}>
                      <td className="font-mono text-xs">{String(sale.id).slice(0, 8)}...</td>
                      <td>{format(new Date(sale.date), 'dd/MM/yyyy HH:mm', { locale: ptBR })}</td>
                      <td>{sale.customer_name || 'Consumidor Final'}</td>
                      <td>{sale.operator_name || '—'}</td>
                      <td className="font-medium">R$ {Number(sale.total ?? 0).toFixed(2)}</td>
                      <td>
                        <span className="badge badge-info">{sale.payment_method}</span>
                      </td>
                      <td>
                        <span className={sale.is_cancelled ? 'badge badge-danger' : 'badge badge-success'}>
                          {sale.is_cancelled ? 'Cancelada' : 'Finalizada'}
                        </span>
                      </td>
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
