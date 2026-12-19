import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { Layout } from './components/Layout';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ToastProvider } from './components/Toast';
import { LoginPage } from './pages/auth/LoginPage';
import { ChangePasswordPage } from './pages/auth/ChangePasswordPage';
import { DashboardPage } from './pages/dashboard/DashboardPage';
import { PosPage } from './pages/pos/PosPage';
import { ProductsPage } from './pages/products/ProductsPage';
import { LabelsPage } from './pages/products/LabelsPage';
import { KardexPage } from './pages/products/KardexPage';
import { SalesPage } from './pages/sales/SalesPage';
import { CustomersPage } from './pages/customers/CustomersPage';
import { SuppliersPage } from './pages/suppliers/SuppliersPage';
import { CashRegisterPage } from './pages/cash/CashRegisterPage';
import { FinancialPage } from './pages/financial/FinancialPage';
import { ReportsPage } from './pages/reports/ReportsPage';
import { SettingsPage } from './pages/settings/SettingsPage';
import { UsersPage } from './pages/users/UsersPage';
import { TenantsPage } from './pages/tenants/TenantsPage';
import './index.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, isAuthenticated, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-4 border-primary-500 border-t-transparent" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (user?.must_change_password && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />;
  }

  return <>{children}</>;
}

function RoleHome() {
  const { user } = useAuth();
  return <Navigate to={user?.role === 'CASHIER' ? '/pos' : '/dashboard'} replace />;
}

function StaffRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (user?.role === 'CASHIER') {
    return <Navigate to="/pos" replace />;
  }
  return <>{children}</>;
}

function SuperAdminRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (!user?.is_global || user.role !== 'SUPER_ADMIN') {
    return <Navigate to="/dashboard" replace />;
  }
  return <>{children}</>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <ToastProvider>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/change-password" element={<ProtectedRoute><ChangePasswordPage /></ProtectedRoute>} />
              <Route path="pos" element={<ProtectedRoute><PosPage /></ProtectedRoute>} />
              <Route element={<ProtectedRoute><Layout /></ProtectedRoute>}>
                <Route path="/" element={<RoleHome />} />
                <Route path="dashboard" element={<StaffRoute><DashboardPage /></StaffRoute>} />
                <Route path="products" element={<StaffRoute><ProductsPage /></StaffRoute>} />
                <Route path="etiquetas" element={<StaffRoute><LabelsPage /></StaffRoute>} />
                <Route path="kardex" element={<StaffRoute><KardexPage /></StaffRoute>} />
                <Route path="sales" element={<StaffRoute><SalesPage /></StaffRoute>} />
                <Route path="customers" element={<StaffRoute><CustomersPage /></StaffRoute>} />
                <Route path="suppliers" element={<StaffRoute><SuppliersPage /></StaffRoute>} />
                <Route path="cash-register" element={<StaffRoute><CashRegisterPage /></StaffRoute>} />
                <Route path="financial" element={<StaffRoute><FinancialPage /></StaffRoute>} />
                <Route path="reports" element={<StaffRoute><ReportsPage /></StaffRoute>} />
                <Route path="settings" element={<StaffRoute><SettingsPage /></StaffRoute>} />
                <Route path="users" element={<StaffRoute><UsersPage /></StaffRoute>} />
                <Route path="tenants" element={<SuperAdminRoute><TenantsPage /></SuperAdminRoute>} />
              </Route>
              <Route path="*" element={<RoleHome />} />
            </Routes>
          </ToastProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;