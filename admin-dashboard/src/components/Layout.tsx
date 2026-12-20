import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import {
  LayoutDashboard,
  Package,
  Tag,
  BookOpen,
  ShoppingCart,
  Store,
  Truck,
  Users,
  Receipt,
  CreditCard,
  FileText,
  Settings,
  UserCog,
  Building2,
  LogOut,
  KeyRound,
  Menu,
  ChevronDown,
  Bell,
  Moon,
  Sun,
} from 'lucide-react';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useToast } from './Toast';

const STAFF_ROLES = ['ADMIN', 'MANAGER'];

const navigation = [
  { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard, roles: STAFF_ROLES },
  { name: 'Frente de Caixa', href: '/pos', icon: Store },
  { name: 'Produtos', href: '/products', icon: Package, roles: STAFF_ROLES },
  { name: 'Etiquetas', href: '/etiquetas', icon: Tag, roles: STAFF_ROLES },
  { name: 'Kardex', href: '/kardex', icon: BookOpen, roles: STAFF_ROLES },
  { name: 'Vendas', href: '/sales', icon: ShoppingCart, roles: STAFF_ROLES },
  { name: 'Clientes', href: '/customers', icon: Users, roles: STAFF_ROLES },
  { name: 'Caixa', href: '/cash-register', icon: Receipt, roles: STAFF_ROLES },
  { name: 'Financeiro', href: '/financial', icon: CreditCard, roles: STAFF_ROLES },
  { name: 'Fornecedores', href: '/suppliers', icon: Truck, roles: STAFF_ROLES },
  { name: 'Relatórios', href: '/reports', icon: FileText, roles: STAFF_ROLES },
  { name: 'Configurações', href: '/settings', icon: Settings, roles: STAFF_ROLES },
  { name: 'Usuários', href: '/users', icon: UserCog, adminOnly: true },
  { name: 'Lojas (Tenants)', href: '/tenants', icon: Building2, superAdminOnly: true },
];

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const queryClient = useQueryClient();
  const isSuperAdmin = Boolean(user?.is_global && user?.role === 'SUPER_ADMIN');
  const [activeTenantId, setActiveTenantId] = useState<string>(() => localStorage.getItem('active_tenant_id') || '');

  const { data: tenantsData } = useQuery({
    queryKey: ['layout-tenants'],
    queryFn: async () => {
      const res = await api.get<{ results: Array<{ id: string; fantasy_name?: string; corporate_name?: string; status?: string }> }>('/tenants?limit=100');
      return res.data.results ?? [];
    },
    enabled: isSuperAdmin,
    staleTime: 60_000,
  });

  const handleTenantChange = (tenantId: string) => {
    setActiveTenantId(tenantId);
    if (tenantId) {
      localStorage.setItem('active_tenant_id', tenantId);
    } else {
      localStorage.removeItem('active_tenant_id');
    }
    queryClient.invalidateQueries();
    toast({
      title: 'Loja selecionada',
      message: tenantId ? 'Contexto alterado para a loja selecionada.' : 'Usando loja padrão do usuário.',
      type: 'info',
    });
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login');
    toast({ title: 'Desconectado', message: 'Você foi desconectado com sucesso', type: 'success' });
  };

  const filteredNavigation = navigation.filter((item) => {
    if (item.superAdminOnly && !(user?.is_global && user?.role === 'SUPER_ADMIN')) return false;
    if (item.adminOnly && user?.role !== 'ADMIN') return false;
    if (item.roles && !item.roles.includes(user?.role ?? '')) return false;
    return true;
  });

  const activeItem = filteredNavigation.find(
    (item) => location.pathname === item.href || location.pathname.startsWith(`${item.href}/`)
  );

  return (
    <div className="min-h-screen bg-gray-50 flex">
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      <aside className={`fixed inset-y-0 left-0 z-50 w-64 bg-white border-r border-gray-200 transform transition-transform duration-200 lg:translate-x-0 ${sidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex flex-col h-full">
          <div className="p-4 border-b border-gray-200">
            <NavLink to="/dashboard" className="flex items-center gap-2">
              <div className="w-8 h-8 bg-primary-600 rounded-lg flex items-center justify-center">
                <ShoppingCart className="w-5 h-5 text-white" />
              </div>
              <span className="text-xl font-bold text-gray-900">PDV Master</span>
            </NavLink>
          </div>

          <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
            {filteredNavigation.map((item) => (
              <NavLink
                key={item.name}
                to={item.href}
                className={({ isActive }) =>
                  `sidebar-link ${isActive ? 'active' : ''}`
                }
                onClick={() => setSidebarOpen(false)}
              >
                <item.icon className="w-5 h-5 flex-shrink-0" />
                {item.name}
              </NavLink>
            ))}
          </nav>

          <div className="p-4 border-t border-gray-200">
            <div className="flex items-center gap-3 px-3 py-2">
              <div className="w-8 h-8 rounded-full bg-primary-100 flex items-center justify-center">
                <UserCog className="w-5 h-5 text-primary-600" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-gray-900 truncate">{user?.name}</p>
                <p className="text-xs text-gray-500 capitalize">{user?.role === 'SUPER_ADMIN' ? 'Super Admin' : user?.role?.toLowerCase()}</p>
              </div>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0 lg:ml-64">
        <header className="sticky top-0 z-30 bg-white border-b border-gray-200 shadow-sm">
          <div className="flex items-center justify-between h-16 px-4 sm:px-6">
            <div className="flex items-center gap-4">
              <button
                className="lg:hidden p-2 rounded-lg hover:bg-gray-100"
                onClick={() => setSidebarOpen(true)}
              >
                <Menu className="w-6 h-6 text-gray-600" />
              </button>

              <div className="hidden sm:block">
                <h1 className="text-lg font-semibold text-gray-900">
                  {activeItem?.name || 'PDV Master'}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-3">
              {isSuperAdmin && tenantsData && tenantsData.length > 0 && (
                <div className="hidden md:flex items-center gap-1.5">
                  <Building2 className="w-4 h-4 text-gray-500" />
                  <select
                    aria-label="Selecionar loja ativa"
                    value={activeTenantId}
                    onChange={(e) => handleTenantChange(e.target.value)}
                    className="text-sm border border-gray-200 rounded-lg px-2.5 py-1.5 bg-gray-50 text-gray-700 focus:outline-none focus:ring-2 focus:ring-primary-500 max-w-[200px]"
                  >
                    <option value="">Loja padrão</option>
                    {tenantsData
                      .filter((t) => t.status === 'ACTIVE' || t.status === 'PENDING_SETUP')
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.fantasy_name || t.corporate_name || t.id}
                        </option>
                      ))}
                  </select>
                </div>
              )}

              <button
                className="p-2 rounded-lg hover:bg-gray-100"
                onClick={() => setDarkMode(!darkMode)}
              >
                {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
              </button>

              <button className="relative p-2 rounded-lg hover:bg-gray-100">
                <Bell className="w-5 h-5 text-gray-600" />
                <span className="absolute top-1 right-1 w-2 h-2 bg-danger-500 rounded-full" />
              </button>

              <div className="relative">
                <button
                  className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-gray-100"
                  onClick={() => setUserMenuOpen(!userMenuOpen)}
                >
                  <div className="w-8 h-8 rounded-full bg-primary-100 flex items-center justify-center">
                    <UserCog className="w-5 h-5 text-primary-600" />
                  </div>
                  <span className="hidden sm:block text-sm font-medium text-gray-700">{user?.name}</span>
                  <ChevronDown className="w-4 h-4 text-gray-500 hidden sm:block" />
                </button>

                {userMenuOpen && (
                  <div className="absolute right-0 mt-2 w-48 bg-white rounded-lg shadow-lg border border-gray-200 py-1 z-50">
                    <div className="px-4 py-2 border-b border-gray-100">
                      <p className="text-sm font-medium text-gray-900">{user?.name}</p>
                      <p className="text-xs text-gray-500">{user?.email}</p>
                    </div>
                    <button
                      onClick={() => {
                        setUserMenuOpen(false);
                        navigate('/change-password');
                      }}
                      className="w-full flex items-center gap-2 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
                    >
                      <KeyRound className="w-4 h-4" />
                      Alterar senha
                    </button>
                    <button
                      onClick={handleLogout}
                      className="w-full flex items-center gap-2 px-4 py-2 text-sm text-danger-600 hover:bg-gray-50"
                    >
                      <LogOut className="w-4 h-4" />
                      Sair
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 overflow-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
